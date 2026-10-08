"""Tool framework: declaration, argument validation, authorization, idempotency, audit, metrics.

The LLM can only *request* a tool by name. ``ToolExecutor.execute`` decides whether the actor may
run it, validates arguments against the declared schema, runs it inside a savepoint (a failed
financial action leaves no partial state), records a ``tool_calls`` row, and audits every
non-read tool and every denied attempt.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import metrics
from app.core.actor import Actor
from app.core.pii import mask_structure
from app.core.rbac import Perm
from app.models import ToolCall
from app.services.audit import audit

log = logging.getLogger(__name__)


class ToolDenied(Exception):
    """The actor may not do this (authorization / ownership)."""


class ToolRejected(Exception):
    """A business rule said no. Not an error — ``data`` explains the decision."""

    def __init__(self, message: str, data: dict[str, Any] | None = None):
        super().__init__(message)
        self.data = data or {}


class ToolFailure(Exception):
    """Operational failure (downstream outage). ``retryable`` only when the tool is idempotent."""

    def __init__(self, message: str, *, retryable: bool = False):
        super().__init__(message)
        self.retryable = retryable


@dataclass
class ToolContext:
    db: AsyncSession
    actor: Actor
    conversation_id: str | None = None
    run_id: str | None = None
    case_id: str | None = None
    # Set by the runtime ONLY when the customer explicitly confirmed a pending action this turn.
    confirmed_action: dict[str, Any] | None = None
    has_photo_evidence: bool = False
    language: str = "id"
    on_event: Callable[[str, dict[str, Any]], Awaitable[None]] | None = None
    # Staff-only side channel (e.g. full risk assessment). Never returned to the LLM.
    internal: dict[str, Any] = field(default_factory=dict)
    handoff_request: dict[str, Any] | None = None


@dataclass
class ToolResult:
    tool: str
    status: str  # success | duplicate | rejected | denied | error
    data: dict[str, Any] = field(default_factory=dict)
    error: str | None = None
    call_id: str | None = None
    latency_ms: int = 0
    retryable: bool = False

    @property
    def ok(self) -> bool:
        return self.status in ("success", "duplicate")

    def for_llm(self) -> dict[str, Any]:
        out: dict[str, Any] = {"status": self.status}
        if self.data:
            out["result"] = self.data
        if self.error:
            out["error"] = self.error
        return out


@dataclass
class Tool:
    name: str
    description: str
    parameters: dict[str, Any]
    output: dict[str, Any]
    risk: str  # read | write | financial
    actors: frozenset[str]  # which actor types may call it: ai / agent
    handler: Callable[[ToolContext, dict[str, Any]], Awaitable[dict[str, Any]]]
    permission: Perm | None = None  # required for agent actors
    idempotency: str = "n/a (read-only)"
    llm_exposed: bool = False
    display: dict[str, str] = field(default_factory=dict)
    key_fn: Callable[[ToolContext, dict[str, Any]], str | None] | None = None

    def describe(self) -> dict[str, Any]:
        return {
            "name": self.name, "description": self.description, "input_schema": self.parameters,
            "output_schema": self.output, "risk_level": self.risk, "actors": sorted(self.actors),
            "permission": self.permission.value if self.permission else None,
            "idempotency": self.idempotency, "audited": self.risk != "read", "llm_exposed": self.llm_exposed,
        }


REGISTRY: dict[str, Tool] = {}


def register(tool: Tool) -> Tool:
    REGISTRY[tool.name] = tool
    return tool


# ------------------------------------------------------------------------------------------------
# Argument validation (a strict subset of JSON Schema — exactly what our declarations use)
# ------------------------------------------------------------------------------------------------
class ArgumentError(ValueError):
    pass


_TYPES = {"string": str, "integer": int, "number": (int, float), "boolean": bool, "array": list, "object": dict}


def validate_args(schema: dict[str, Any], args: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(args, dict):
        raise ArgumentError("arguments must be an object")
    props: dict[str, Any] = schema.get("properties", {})
    unknown = set(args) - set(props)
    if unknown:
        raise ArgumentError(f"unknown argument(s): {', '.join(sorted(unknown))}")
    for req in schema.get("required", []):
        if args.get(req) in (None, ""):
            raise ArgumentError(f"missing required argument '{req}'")
    clean: dict[str, Any] = {}
    for key, value in args.items():
        if value is None:
            continue
        spec = props[key]
        typ = spec.get("type", "string")
        if typ == "integer" and isinstance(value, float) and value.is_integer():
            value = int(value)
        if typ == "integer" and isinstance(value, str) and value.strip().isdigit():
            value = int(value.strip())
        if not isinstance(value, _TYPES[typ]) or (typ in ("integer", "number") and isinstance(value, bool)):
            raise ArgumentError(f"'{key}' must be {typ}")
        if typ == "string":
            value = value.strip()[: spec.get("maxLength", 500)]
        if "enum" in spec and value not in spec["enum"]:
            raise ArgumentError(f"'{key}' must be one of {spec['enum']}")
        if typ == "array":
            item_spec = spec.get("items", {})
            item_type = item_spec.get("type", "string")
            if not all(isinstance(v, _TYPES[item_type]) and not (item_type == "integer" and isinstance(v, bool))
                       for v in value):
                raise ArgumentError(f"'{key}' items must be {item_type}")
            value = value[: spec.get("maxItems", 20)]
            if item_type == "object" and "properties" in item_spec:
                try:
                    value = [validate_args(item_spec, v) for v in value]
                except ArgumentError as exc:
                    raise ArgumentError(f"'{key}' item: {exc}") from exc
            elif item_type == "string":
                value = [v.strip()[: item_spec.get("maxLength", 500)] for v in value]
        if typ in ("integer", "number"):
            if "minimum" in spec and value < spec["minimum"]:
                raise ArgumentError(f"'{key}' must be >= {spec['minimum']}")
            if "maximum" in spec and value > spec["maximum"]:
                raise ArgumentError(f"'{key}' must be <= {spec['maximum']}")
        clean[key] = value
    return clean


# ------------------------------------------------------------------------------------------------
# Executor
# ------------------------------------------------------------------------------------------------
class ToolExecutor:
    async def execute(self, name: str, args: dict[str, Any] | None, ctx: ToolContext) -> ToolResult:
        started = time.perf_counter()
        tool = REGISTRY.get(name)
        args = dict(args or {})
        if tool is None:
            return await self._finish(ctx, None, name, args, ToolResult(name, "denied", error="Unknown tool"), started)

        # 1. authorization -------------------------------------------------------------------
        denial = self._authorize(tool, ctx.actor)
        if denial:
            return await self._finish(ctx, tool, name, args, ToolResult(name, "denied", error=denial), started)

        # 2. arguments ------------------------------------------------------------------------
        try:
            clean = validate_args(tool.parameters, args)
        except ArgumentError as exc:
            return await self._finish(ctx, tool, name, args, ToolResult(name, "error", error=str(exc)), started)

        # 3. idempotency (financial tools) ----------------------------------------------------
        key = tool.key_fn(ctx, clean) if tool.key_fn else None
        if key:
            prior = (await ctx.db.execute(select(ToolCall).where(
                ToolCall.tool_name == name, ToolCall.idempotency_key == key, ToolCall.status == "success")
                .limit(1))).scalar_one_or_none()
            if prior is not None:
                res = ToolResult(name, "duplicate", data=dict(prior.result or {}) | {"idempotent_replay": True})
                return await self._finish(ctx, tool, name, clean, res, started, key=key)

        if ctx.on_event:
            await ctx.on_event("tool.started", {"tool": name, "display": tool.display})

        # 4. run in a savepoint -----------------------------------------------------------------
        try:
            async with ctx.db.begin_nested():
                data = await tool.handler(ctx, clean)
            res = ToolResult(name, "success", data=data)
        except ToolDenied as exc:
            res = ToolResult(name, "denied", error=str(exc))
        except ToolRejected as exc:
            res = ToolResult(name, "rejected", data=exc.data, error=str(exc))
        except ToolFailure as exc:
            res = ToolResult(name, "error", error=str(exc), retryable=exc.retryable)
        except Exception as exc:
            log.exception("tool %s crashed", name)
            res = ToolResult(name, "error", error=f"Internal error ({type(exc).__name__})")
        return await self._finish(ctx, tool, name, clean, res, started, key=key)

    @staticmethod
    def _authorize(tool: Tool, actor: Actor) -> str | None:
        if actor.type not in tool.actors:
            return f"Actor type '{actor.type}' may not use {tool.name}"
        if actor.type == "agent" and tool.permission and not actor.can(tool.permission):
            return f"Missing permission {tool.permission.value}"
        if actor.type == "ai" and not actor.customer_id:
            return "AI actor is not bound to a customer"
        return None

    async def _finish(self, ctx: ToolContext, tool: Tool | None, name: str, args: dict[str, Any],
                      res: ToolResult, started: float, key: str | None = None) -> ToolResult:
        res.latency_ms = int((time.perf_counter() - started) * 1000)
        risk = tool.risk if tool else "unknown"
        row = ToolCall(
            run_id=ctx.run_id, conversation_id=ctx.conversation_id, tool_name=name[:60], actor_type=ctx.actor.type,
            actor_id=ctx.actor.id, risk_level=risk, arguments=mask_structure(args), status=res.status,
            result=mask_structure(res.data) if res.data else None, error=res.error,
            idempotency_key=key, latency_ms=res.latency_ms,
        )
        ctx.db.add(row)
        await ctx.db.flush()
        res.call_id = row.id
        metrics.TOOL_CALLS.labels(name[:60], res.status).inc()
        metrics.TOOL_LATENCY.labels(name[:60]).observe(res.latency_ms / 1000)
        if res.status == "denied" or risk not in ("read",):
            fin = res.data.get("_audit", {}) if res.data else {}
            await audit(
                ctx.db, ctx.actor, f"tool.{name}"[:60], entity_type="tool_call", entity_id=row.id,
                conversation_id=ctx.conversation_id, case_id=ctx.case_id, order_id=args.get("order_id") or
                fin.get("order_id"), amount=fin.get("amount"), reason=fin.get("reason") or res.error,
                policy_version=fin.get("policy_version"),
                authorization={"actor_type": ctx.actor.type, "role": ctx.actor.role,
                               "permission": tool.permission.value if tool and tool.permission else None,
                               "decision": "denied" if res.status == "denied" else "allowed",
                               "limit": fin.get("limit")},
                result={"success": "success", "duplicate": "duplicate", "denied": "denied",
                        "rejected": "rejected"}.get(res.status, "failed"),
                idempotency_key=key or fin.get("idempotency_key"), details={"args": args},
            )
        if res.data and "_audit" in res.data:
            res.data = {k: v for k, v in res.data.items() if k != "_audit"}
        if ctx.on_event and tool is not None and res.status != "denied":
            await ctx.on_event("tool.completed", {"tool": name, "status": res.status, "display": tool.display})
        return res


executor = ToolExecutor()
