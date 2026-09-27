from __future__ import annotations

from collections.abc import Callable

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.actor import Actor
from app.core.errors import AppError, forbidden
from app.core.rbac import Perm
from app.core.security import AuthError, Principal, decode_access_token

_bearer = HTTPBearer(auto_error=False)


async def get_principal(creds: HTTPAuthorizationCredentials | None = Depends(_bearer)) -> Principal:
    if creds is None or creds.scheme.lower() != "bearer":
        raise AppError(401, "unauthorized", "Authentication required")
    try:
        return decode_access_token(creds.credentials)
    except AuthError as exc:
        raise AppError(401, "unauthorized", str(exc)) from exc


def require(perm: Perm) -> Callable[..., Principal]:
    async def dep(principal: Principal = Depends(get_principal)) -> Principal:
        if not principal.can(perm):
            raise forbidden(f"Missing permission: {perm.value}")
        return principal

    return dep


async def require_customer(principal: Principal = Depends(get_principal)) -> Principal:
    if not principal.is_customer or not principal.customer_id or not principal.can(Perm.CHAT_USE):
        raise forbidden("Customer account required")
    return principal


async def require_staff(principal: Principal = Depends(get_principal)) -> Principal:
    if not principal.is_staff:
        raise forbidden("Staff account required")
    return principal


def actor_of(principal: Principal) -> Actor:
    return Actor.from_principal(principal)


def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    return (fwd.split(",")[0].strip() if fwd else (request.client.host if request.client else "unknown"))[:60]
