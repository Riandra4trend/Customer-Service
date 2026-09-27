"""Risk engine — separate from the LLM.

The full assessment (score, signals) is visible only to staff with ``risk:view``. The AI and the
customer only ever see ``requires_review`` and a neutral message.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.domain import commerce
from app.models import Customer, Order

NEUTRAL_MESSAGE = "Additional review required."


@dataclass
class RiskAssessment:
    level: str  # low | medium | high
    score: float
    requires_review: bool
    signals: list[str] = field(default_factory=list)
    queue: str = "refund"

    def for_llm(self) -> dict[str, Any]:
        """The ONLY view the language model gets."""
        return {"requires_review": self.requires_review, "customer_message": NEUTRAL_MESSAGE
                if self.requires_review else None}

    def for_staff(self) -> dict[str, Any]:
        return asdict(self)


async def assess_refund_risk(
    db: AsyncSession, *, customer: Customer, order: Order, reason_code: str, amount: int,
) -> RiskAssessment:
    stats = await commerce.customer_stats(db, customer)
    score = 0.0
    signals: list[str] = []

    def add(weight: float, signal: str) -> None:
        nonlocal score
        score += weight
        signals.append(signal)

    if customer.account_status != "ACTIVE":
        add(0.6, f"account_status={customer.account_status}")
    if stats.open_fraud_reviews:
        add(0.4, "open_fraud_review_case")
    if stats.disputes_90d >= 4:
        add(0.5, f"disputes_90d={stats.disputes_90d}")
    elif stats.disputes_90d >= 2:
        add(0.35, f"disputes_90d={stats.disputes_90d}")
    if stats.refunds_30d_amount > 200_000:
        add(0.2, f"refunds_30d_amount={stats.refunds_30d_amount}")
    if stats.account_age_days < 7:
        add(0.15, f"account_age_days={stats.account_age_days}")
    if stats.failed_payments_7d >= 3:
        add(0.1, f"failed_payments_7d={stats.failed_payments_7d}")
    if amount >= 300_000:
        add(0.15, f"amount={amount}")

    if reason_code == "NOT_RECEIVED" and order.status == "DELIVERED":
        ev = await commerce.get_delivery_evidence(db, order.id)
        if ev is not None:
            strong = ev.photo_available and (ev.distance_from_address_m or 0) <= 60
            if strong:
                add(0.35, f"delivery_photo_at_{ev.distance_from_address_m}m")
            elif ev.photo_available:
                add(0.15, "delivery_photo_available")
            if ev.recipient_confirmed:
                add(0.25, "recipient_confirmed")

    level = "high" if score >= 0.6 else "medium" if score >= 0.3 else "low"
    queue = "fraud_review" if level == "high" else ("delivery" if reason_code == "NOT_RECEIVED" else "refund")
    return RiskAssessment(level=level, score=round(score, 2), requires_review=level != "low", signals=signals,
                          queue=queue)
