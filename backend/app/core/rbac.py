"""Role-based access control.

The permission matrix is code, not data: changes go through code review and cannot be escalated by a
compromised admin session at runtime. Refund limits per role are enforced by the tool executor.
"""

from __future__ import annotations

from enum import StrEnum

from app.config import get_settings


class Role(StrEnum):
    ADMIN = "ADMIN"
    KNOWLEDGE_MANAGER = "KNOWLEDGE_MANAGER"
    SUPERVISOR = "SUPERVISOR"
    CUSTOMER_SERVICE_AGENT = "CUSTOMER_SERVICE_AGENT"
    VIEWER = "VIEWER"
    CUSTOMER = "CUSTOMER"


class Perm(StrEnum):
    CHAT_USE = "chat:use"

    KNOWLEDGE_READ = "knowledge:read"
    KNOWLEDGE_UPLOAD = "knowledge:upload"
    KNOWLEDGE_EDIT = "knowledge:edit"
    KNOWLEDGE_APPROVE = "knowledge:approve"
    KNOWLEDGE_PUBLISH = "knowledge:publish"
    KNOWLEDGE_ARCHIVE = "knowledge:archive"
    KNOWLEDGE_REINDEX = "knowledge:reindex"
    POLICY_RULES_MANAGE = "policy_rules:manage"

    CRM_READ = "crm:read"
    CRM_REPLY = "crm:reply"
    CRM_TAKEOVER = "crm:takeover"
    CRM_ASSIGN = "crm:assign"
    CASE_RESOLVE = "case:resolve"

    CUSTOMER_READ = "customer:read"
    CUSTOMER_PII = "customer:pii"
    ORDER_READ = "order:read"
    ORDER_CANCEL = "order:cancel"
    REFUND_CREATE = "refund:create"
    REFUND_APPROVE = "refund:approve"
    COMPENSATION_APPROVE = "compensation:approve"
    CLAIM_DECIDE = "claim:decide"
    RISK_VIEW = "risk:view"

    AUDIT_READ = "audit:read"
    METRICS_READ = "metrics:read"
    USERS_MANAGE = "users:manage"


_AGENT = {
    Perm.KNOWLEDGE_READ, Perm.CRM_READ, Perm.CRM_REPLY, Perm.CRM_TAKEOVER, Perm.CASE_RESOLVE,
    Perm.CUSTOMER_READ, Perm.ORDER_READ, Perm.ORDER_CANCEL, Perm.REFUND_CREATE,
}
_SUPERVISOR = _AGENT | {
    Perm.KNOWLEDGE_APPROVE, Perm.CRM_ASSIGN, Perm.CUSTOMER_PII, Perm.REFUND_APPROVE,
    Perm.COMPENSATION_APPROVE, Perm.CLAIM_DECIDE, Perm.RISK_VIEW, Perm.AUDIT_READ, Perm.METRICS_READ,
}
_KNOWLEDGE_MANAGER = {
    Perm.KNOWLEDGE_READ, Perm.KNOWLEDGE_UPLOAD, Perm.KNOWLEDGE_EDIT, Perm.KNOWLEDGE_PUBLISH,
    Perm.KNOWLEDGE_ARCHIVE, Perm.KNOWLEDGE_REINDEX, Perm.POLICY_RULES_MANAGE,
}

ROLE_PERMISSIONS: dict[Role, frozenset[Perm]] = {
    Role.ADMIN: frozenset(Perm) - {Perm.CHAT_USE},
    Role.KNOWLEDGE_MANAGER: frozenset(_KNOWLEDGE_MANAGER),
    Role.SUPERVISOR: frozenset(_SUPERVISOR),
    Role.CUSTOMER_SERVICE_AGENT: frozenset(_AGENT),
    Role.VIEWER: frozenset({Perm.KNOWLEDGE_READ, Perm.CRM_READ, Perm.CUSTOMER_READ, Perm.ORDER_READ}),
    Role.CUSTOMER: frozenset({Perm.CHAT_USE}),
}

STAFF_ROLES = frozenset(r for r in Role if r is not Role.CUSTOMER)


def permissions_for(role: str) -> frozenset[Perm]:
    try:
        return ROLE_PERMISSIONS[Role(role)]
    except ValueError:
        return frozenset()


def has_permission(role: str, perm: Perm) -> bool:
    return perm in permissions_for(role)


def refund_limit_for(role: str) -> int:
    """Maximum refund amount (IDR) a staff role may execute without a second approval."""
    s = get_settings()
    limits = {
        Role.ADMIN: s.supervisor_refund_limit,
        Role.SUPERVISOR: s.supervisor_refund_limit,
        Role.CUSTOMER_SERVICE_AGENT: s.agent_refund_limit,
    }
    try:
        return limits.get(Role(role), 0)
    except ValueError:
        return 0
