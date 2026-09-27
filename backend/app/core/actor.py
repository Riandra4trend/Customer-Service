"""Who is acting. Tools, services and audit records all take an ``Actor``."""

from __future__ import annotations

from dataclasses import dataclass

from app.core.rbac import Perm, permissions_for
from app.core.security import Principal


@dataclass(frozen=True)
class Actor:
    type: str  # customer | ai | agent | system
    id: str | None
    role: str | None = None
    name: str | None = None
    # For customers and for the AI acting on a customer's behalf: the only customer whose data is visible.
    customer_id: str | None = None

    @classmethod
    def from_principal(cls, p: Principal) -> Actor:
        return cls(type=p.actor_type, id=p.user_id, role=p.role, name=p.name, customer_id=p.customer_id)

    @classmethod
    def ai_for(cls, customer_id: str) -> Actor:
        return cls(type="ai", id="ai-agent", role="AI_AGENT", name="AI Assistant", customer_id=customer_id)

    @classmethod
    def system(cls) -> Actor:
        return cls(type="system", id="system", role="SYSTEM", name="System")

    @property
    def is_staff(self) -> bool:
        return self.type == "agent"

    def can(self, perm: Perm) -> bool:
        return self.is_staff and self.role is not None and perm in permissions_for(self.role)
