"""FastAPI application: REST + WebSocket, middleware, lifecycle of background workers."""

from __future__ import annotations

import inspect
import logging
import secrets
import time
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from sqlalchemy import text

import app.agent.tools.definitions  # noqa: F401  (registers tools)
from app.api import auth, chat, cms, crm, ops, shop, ws
from app.api.deps import client_ip
from app.config import get_settings
from app.core import metrics
from app.core.errors import AppError
from app.core.logging import configure_logging, request_id_var
from app.core.ratelimit import rate_limiter
from app.db.base import Base
from app.db.session import dispose_engine, get_engine, init_engine, session_scope
from app.llm.factory import Providers, get_providers
from app.realtime.bus import bus
from app.services.audit import client_ip_var
from app.services.ingestion_worker import ingestion_worker

log = logging.getLogger("app")

SERVICE_ID = "cs-platform"


async def _llm_health(providers: Providers) -> dict[str, Any]:
    """``llm_model`` / ``llm_status`` for /ready: the provider's own health report (startup model validation)
    when it offers one, else what the configured provider says about itself. Never raises."""
    llm = providers.llm
    model, error = llm.model, None
    status = "disabled" if llm.name == "local" else "available" if llm.available else "unavailable"
    try:
        from app.llm.factory import get_llm_health  # type: ignore[attr-defined]
    except ImportError:
        return {"llm_model": model, "llm_status": status}
    try:
        health = get_llm_health()
        if inspect.isawaitable(health):
            health = await health
        if isinstance(health, dict):
            model = health.get("model") or health.get("llm_model") or model
            status = health.get("status") or health.get("llm_status") or status
            error = health.get("error") or health.get("detail")
        elif health is not None:
            model = getattr(health, "model", None) or model
            status = getattr(health, "status", None) or status
            error = getattr(health, "error", None)
    except Exception:  # health reporting must never break readiness
        log.exception("llm health check failed")
        status = "unknown"
    out: dict[str, Any] = {"llm_model": model, "llm_status": status}
    if error:
        out["llm_error"] = str(error)[:300]
    return out


@asynccontextmanager
async def lifespan(app: FastAPI):
    s = get_settings()
    configure_logging(s.log_level, s.log_json)
    problems = s.validate_for_production()
    if problems:
        raise RuntimeError("Refusing to start: " + "; ".join(problems))
    init_engine()
    if s.auto_create_schema:
        import app.models  # noqa: F401

        async with get_engine().begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
    providers = get_providers()
    await bus.start(s.redis_url)
    if s.redis_url and bus._redis is not None:
        rate_limiter.attach_redis(bus._redis)
    if s.seed_demo_data:
        from app.seed.seed import seed_all

        await seed_all()
    await ingestion_worker.start()
    from app.agent.runtime import processor

    await processor.recover()
    log.info("ready: llm=%s model=%s embeddings=%s", providers.llm.name, providers.llm.model,
             providers.embedder.model_id)
    yield
    await ingestion_worker.stop()
    await processor.wait_all()
    await bus.stop()
    await providers.llm.aclose()
    await dispose_engine()


def create_app() -> FastAPI:
    s = get_settings()
    app = FastAPI(title=s.app_name, version="0.1.0", lifespan=lifespan,
                  docs_url="/api/docs" if s.app_env != "production" else None, openapi_url="/api/openapi.json")

    app.add_middleware(CORSMiddleware, allow_origins=s.cors_origins, allow_credentials=True,
                       allow_methods=["GET", "POST", "PATCH", "DELETE"], allow_headers=["Authorization", "Content-Type"])

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        rid = request.headers.get("x-request-id") or secrets.token_hex(8)
        request_id_var.set(rid[:40])
        client_ip_var.set(client_ip(request))
        started = time.perf_counter()
        response = await call_next(request)
        route = request.scope.get("route")
        metrics.HTTP_LATENCY.labels(request.method, getattr(route, "path", "unmatched"), response.status_code).observe(
            time.perf_counter() - started)
        response.headers["X-Request-ID"] = rid[:40]
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = response.headers.get("Cache-Control", "no-store")
        return response

    @app.exception_handler(AppError)
    async def app_error(_: Request, exc: AppError):
        return JSONResponse(status_code=exc.status,
                            content={"error": {"code": exc.code, "message": exc.message, "details": exc.details}})

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError):
        errors = [{"loc": list(e.get("loc", [])), "msg": e.get("msg")} for e in exc.errors()]
        return JSONResponse(status_code=422, content={"error": {"code": "validation_error",
                                                                "message": "Invalid request", "details": errors}})

    @app.exception_handler(Exception)
    async def unhandled(_: Request, exc: Exception):
        log.exception("unhandled error")
        return JSONResponse(status_code=500, content={"error": {"code": "internal_error",
                                                                "message": "Something went wrong",
                                                                "request_id": request_id_var.get()}})

    for r in (auth.router, chat.router, shop.router, crm.router, cms.router, cms.public_router, ops.router,
              ws.router):
        app.include_router(r)

    @app.get("/health", include_in_schema=False)
    async def health():
        # "service" lets dev tooling (the Vite proxy check) tell this backend from other apps on the port
        return {"status": "ok", "service": SERVICE_ID}

    @app.get("/ready", include_in_schema=False)
    async def ready():
        async with session_scope() as db:
            await db.execute(text("SELECT 1"))
        p = get_providers()
        return {"status": "ready", "llm": p.llm.name, "embeddings": p.embedder.model_id, **await _llm_health(p)}

    @app.get("/metrics", include_in_schema=False)
    async def prom():
        return PlainTextResponse(generate_latest(), media_type=CONTENT_TYPE_LATEST)

    return app


app = create_app()
