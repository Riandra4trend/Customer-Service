from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import client_ip, get_principal
from app.config import get_settings
from app.core.actor import Actor
from app.core.errors import AppError
from app.core.ratelimit import rate_limiter
from app.core.rbac import permissions_for
from app.core.security import Principal, burn_password_check, create_access_token, verify_password
from app.db.session import get_db
from app.models import User
from app.services.audit import audit

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginIn(BaseModel):
    email: str = Field(max_length=255)
    password: str = Field(max_length=200)


@router.post("/login")
async def login(body: LoginIn, request: Request, db: AsyncSession = Depends(get_db)):
    s = get_settings()
    email = body.email.strip().lower()
    await rate_limiter.enforce(f"login:{client_ip(request)}:{email}", s.rate_limit_login_per_minute)
    user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if user is None:
        burn_password_check()  # equal timing for unknown accounts
        raise AppError(401, "invalid_credentials", "Invalid email or password")
    if not verify_password(body.password, user.password_hash) or not user.is_active:
        await audit(db, Actor(type="system", id=user.id, role=user.role), "auth.login_failed", entity_type="user",
                    entity_id=user.id, result="denied")
        await db.commit()
        raise AppError(401, "invalid_credentials", "Invalid email or password")
    user.last_login_at = datetime.now(UTC)
    token, exp = create_access_token(user_id=user.id, role=user.role, name=user.name, customer_id=user.customer_id)
    await audit(db, Actor(type="customer" if user.customer_id else "agent", id=user.id, role=user.role),
                "auth.login", entity_type="user", entity_id=user.id)
    return {"access_token": token, "token_type": "bearer", "expires_at": exp.isoformat(), "user": _me(user)}


def _me(user: User) -> dict:
    return {"id": user.id, "email": user.email, "name": user.name, "role": user.role,
            "customer_id": user.customer_id, "permissions": sorted(p.value for p in permissions_for(user.role))}


@router.get("/me")
async def me(principal: Principal = Depends(get_principal), db: AsyncSession = Depends(get_db)):
    user = await db.get(User, principal.user_id)
    if user is None or not user.is_active:
        raise AppError(401, "unauthorized", "Account disabled")
    return _me(user)


@router.get("/demo-accounts")
async def demo_accounts():
    """Development convenience for the login screen. Disabled outside development."""
    s = get_settings()
    if s.app_env == "production" or not s.seed_demo_data:
        raise AppError(404, "not_found", "Not found")
    from app.seed.data import DEMO_PASSWORD, DEMO_USERS

    return {"password": DEMO_PASSWORD, "accounts": [
        {"email": u["email"], "name": u["name"], "role": u["role"], "note": u.get("note")} for u in DEMO_USERS]}
