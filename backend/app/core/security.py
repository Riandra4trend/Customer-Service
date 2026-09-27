"""Password hashing and JWT access tokens."""

from __future__ import annotations

import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

import bcrypt
import jwt

from app.config import get_settings
from app.core.rbac import STAFF_ROLES, Perm, Role, permissions_for

ALGORITHM = "HS256"


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode()[:72], bcrypt.gensalt(rounds=12)).decode()


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode()[:72], password_hash.encode())
    except ValueError:
        return False


# Constant-time dummy check so unknown emails cost the same as wrong passwords.
_DUMMY_HASH = bcrypt.hashpw(b"not-a-real-password", bcrypt.gensalt(rounds=12)).decode()


def burn_password_check() -> None:
    verify_password("x", _DUMMY_HASH)


@dataclass(frozen=True)
class Principal:
    """The authenticated caller. ``customer_id`` is set only for CUSTOMER principals."""

    user_id: str
    role: str
    name: str
    customer_id: str | None = None
    permissions: frozenset[Perm] = field(default_factory=frozenset)

    @property
    def is_staff(self) -> bool:
        return self.role in STAFF_ROLES

    @property
    def is_customer(self) -> bool:
        return self.role == Role.CUSTOMER

    def can(self, perm: Perm) -> bool:
        return perm in self.permissions

    @property
    def actor_type(self) -> str:
        return "customer" if self.is_customer else "agent"


def create_access_token(*, user_id: str, role: str, name: str, customer_id: str | None) -> tuple[str, datetime]:
    s = get_settings()
    now = datetime.now(UTC)
    exp = now + timedelta(minutes=s.jwt_access_ttl_minutes)
    payload = {
        "sub": user_id,
        "role": role,
        "name": name,
        "cid": customer_id,
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
        "jti": secrets.token_hex(8),
        "typ": "access",
    }
    return jwt.encode(payload, s.jwt_secret.get_secret_value(), algorithm=ALGORITHM), exp


class AuthError(Exception):
    pass


def decode_access_token(token: str) -> Principal:
    s = get_settings()
    try:
        payload = jwt.decode(
            token, s.jwt_secret.get_secret_value(), algorithms=[ALGORITHM], options={"require": ["exp", "sub"]}
        )
    except jwt.PyJWTError as exc:
        raise AuthError("invalid or expired token") from exc
    if payload.get("typ") != "access":
        raise AuthError("wrong token type")
    role = payload.get("role", "")
    return Principal(
        user_id=payload["sub"],
        role=role,
        name=payload.get("name", ""),
        customer_id=payload.get("cid"),
        permissions=permissions_for(role),
    )
