"""CRM queue refinements: the optional, AND-ed filters of ``GET /api/crm/queue`` and their facet counts.

The legacy ``filter`` view and ``q`` narrow the base set in SQL; these refinements are applied in Python over the
base set (bounded by the period and a scan cap), which also yields the facet counts the filter UI shows next to
every option. Unknown values raise 400 ``invalid_filter`` so a stale link or a client bug never silently shows
the wrong list.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any

from app.agent.intents import Intent
from app.core.errors import AppError
from app.models import Case, CaseStatus, Conversation
from app.services.cases import PRIORITY_ORDER, QUEUES, SLA_STATES

PRIORITIES = tuple(PRIORITY_ORDER)
CASE_STATUSES = (CaseStatus.OPEN, CaseStatus.ASSIGNED, CaseStatus.PENDING_CUSTOMER, CaseStatus.RESOLVED,
                 CaseStatus.CLOSED, "NONE")
VERTICALS = ("MARKET", "FOOD", "NONE")
ASSIGNEE_KEYWORDS = ("me", "unassigned")
_USER_ID = re.compile(r"^usr_[A-Za-z0-9]{1,36}$")
_CASE_PREFIX = re.compile(r"^cs[-\s]*", re.IGNORECASE)
DEFAULT_DAYS, MAX_DAYS = 14, 90
FACETS = ("queue", "priority", "sla", "assignee", "case_status", "intent", "vertical")


def _invalid(param: str, message: str, **details: Any) -> AppError:
    return AppError(400, "invalid_filter", message, {"param": param, **details})


def _csv(value: str | None) -> list[str]:
    return [part.strip() for part in (value or "").split(",") if part.strip()]


def _choose(param: str, value: str | None, allowed: Sequence[str], *, upper: bool = False) -> frozenset[str]:
    values = [v.upper() if upper else v.lower() for v in _csv(value)]
    unknown = [v for v in values if v not in allowed]
    if unknown:
        raise _invalid(param, f"Unknown {param} value(s): {', '.join(unknown)}", invalid=unknown,
                       allowed=list(allowed))
    return frozenset(values)


@dataclass(frozen=True)
class Refinements:
    queues: frozenset[str] = frozenset()
    priorities: frozenset[str] = frozenset()
    sla: frozenset[str] = frozenset()
    assignees: frozenset[str] = frozenset()
    case_statuses: frozenset[str] = frozenset()
    intents: frozenset[str] = frozenset()
    verticals: frozenset[str] = frozenset()
    days: int = DEFAULT_DAYS

    def applied(self) -> dict[str, Any]:
        return {"queue": sorted(self.queues), "priority": sorted(self.priorities, key=PRIORITIES.index),
                "sla": sorted(self.sla), "assignee": sorted(self.assignees),
                "case_status": sorted(self.case_statuses), "intent": sorted(self.intents),
                "vertical": sorted(self.verticals), "days": self.days}


def parse_refinements(*, queue: str | None = None, priority: str | None = None, sla: str | None = None,
                      assignee: str | None = None, case_status: str | None = None, intent: str | None = None,
                      vertical: str | None = None, days: str | int | None = None) -> Refinements:
    """CSV params → Refinements. Raises 400 ``invalid_filter`` (details: param, invalid, allowed)."""
    assignees = []
    for raw in _csv(assignee):
        value = raw.lower() if raw.lower() in ASSIGNEE_KEYWORDS else raw
        if value not in ASSIGNEE_KEYWORDS and not _USER_ID.match(value):
            raise _invalid("assignee", f"Unknown assignee: {raw}", invalid=[raw],
                           allowed=[*ASSIGNEE_KEYWORDS, "usr_<id>"])
        assignees.append(value)
    if days is None or (isinstance(days, str) and not days.strip()):
        period = DEFAULT_DAYS
    else:
        try:
            period = int(days)
        except (TypeError, ValueError):
            period = 0
        if not 1 <= period <= MAX_DAYS:
            raise _invalid("days", f"days must be a whole number from 1 to {MAX_DAYS}", invalid=[str(days)])
    return Refinements(
        queues=_choose("queue", queue, QUEUES), priorities=_choose("priority", priority, PRIORITIES),
        sla=_choose("sla", sla, SLA_STATES), assignees=frozenset(assignees),
        case_statuses=_choose("case_status", case_status, CASE_STATUSES, upper=True),
        intents=_choose("intent", intent, [i.value for i in Intent], upper=True),
        verticals=_choose("vertical", vertical, VERTICALS, upper=True), days=period,
    )


def like(text: str) -> str:
    """Case-insensitive substring pattern with LIKE wildcards escaped (use ``escape="\\\\"``)."""
    escaped = text.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def case_reference_text(q: str) -> str:
    """'CS-SMP001', 'cs smp001' and 'SMP001' all search the reference body 'SMP001'."""
    return _CASE_PREFIX.sub("", q.strip()) or q.strip()


@dataclass
class QueueRow:
    """What the refinements look at for one conversation of the base set."""

    conversation: Conversation
    case: Case | None  # latest case of the conversation (any status)
    active_case: Case | None  # the latest case when it is still active
    priority: str
    sla: str
    vertical: str | None  # vertical of the case's / conversation's order; None when no order is involved

    def assigned_to(self, user_id: str | None) -> bool:
        if not user_id:
            return False
        return self.conversation.assigned_agent_id == user_id or bool(
            self.active_case and self.active_case.assigned_agent_id == user_id)

    @property
    def unassigned(self) -> bool:
        return self.active_case is not None and self.active_case.assigned_agent_id is None

    @property
    def assignee(self) -> str | None:
        if self.active_case is not None and self.active_case.assigned_agent_id:
            return self.active_case.assigned_agent_id
        return self.conversation.assigned_agent_id


def matches(row: QueueRow, ref: Refinements, me: str | None) -> bool:
    if ref.queues and not (row.case is not None and row.case.queue in ref.queues):
        return False
    if ref.priorities and row.priority not in ref.priorities:
        return False
    if ref.sla and row.sla not in ref.sla:
        return False
    if ref.assignees and not any(
            (a == "unassigned" and row.unassigned) or row.assigned_to(me if a == "me" else a) for a in ref.assignees):
        return False
    if ref.case_statuses and (row.case.status if row.case is not None else "NONE") not in ref.case_statuses:
        return False
    if ref.intents and (row.conversation.primary_intent or "") not in ref.intents:
        return False
    return not ref.verticals or (row.vertical or "NONE") in ref.verticals


def facets(rows: Iterable[QueueRow], me: str | None) -> dict[str, dict[str, int]]:
    """Option counts per refinement over ``rows`` (the base set: view + q + period, before refinements)."""
    counters: dict[str, Counter[str]] = {name: Counter() for name in FACETS}
    for row in rows:
        if row.case is not None:
            counters["queue"][row.case.queue] += 1
        counters["priority"][row.priority] += 1
        counters["sla"][row.sla] += 1
        if row.unassigned:
            counters["assignee"]["unassigned"] += 1
        elif row.assignee:
            counters["assignee"][row.assignee] += 1
        if row.assigned_to(me):
            counters["assignee"]["me"] += 1
        counters["case_status"][row.case.status if row.case is not None else "NONE"] += 1
        if row.conversation.primary_intent:
            counters["intent"][row.conversation.primary_intent] += 1
        counters["vertical"][row.vertical or "NONE"] += 1
    return {name: dict(counter.most_common()) for name, counter in counters.items()}
