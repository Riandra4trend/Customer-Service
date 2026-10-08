"""Risk engine — separate from the LLM.

The full assessment (score, signals) is visible only to staff with ``risk:view``. The AI and the
customer only ever see ``requires_review`` and a neutral message.

Weights are tuned for marketplace basket sizes: a shopper with a normal history keeps getting instant
refunds for a few honest claims, while repeated "package not received" claims, a high claim rate, an
account under review or strong proof of delivery send the claim to a human (high risk: fraud review).

Claim-history signals are counted within the claimed order's vertical (``customer_stats(..., vertical=)``):
meals are ordered far more often than parcels and claimed for small amounts, so food claims do not make a
regular shopper's parcel claims look suspicious (and vice versa). Account signals stay account-wide.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.domain import commerce
from app.models import Customer, Order, OrderStatus

NEUTRAL_MESSAGE = "Additional review required."

HIGH_AMOUNT = 1_000_000  # a single claim at or above this adds weight
HIGH_CLAIMS_30D_AMOUNT = 1_500_000  # claim refunds in the last 30 days above this add weight
PROOF_DISTANCE_M = 60  # delivery photo taken within this distance of the address = strong proof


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
    stats = await commerce.customer_stats(db, customer, vertical=commerce.order_vertical(order))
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
    if stats.disputes_90d >= 5:
        add(0.5, f"disputes_90d={stats.disputes_90d}")
    elif stats.disputes_90d >= 3:
        add(0.25, f"disputes_90d={stats.disputes_90d}")
    if stats.not_received_90d >= 2:
        add(0.35, f"not_received_claims_90d={stats.not_received_90d}")
    claim_rate = stats.disputes_90d / max(stats.orders_90d, 1)
    if stats.disputes_90d >= 2 and claim_rate >= 0.5:
        add(0.2, f"claim_rate_90d={claim_rate:.2f}")
    if stats.claims_30d_amount > HIGH_CLAIMS_30D_AMOUNT:
        add(0.2, f"claims_30d_amount={stats.claims_30d_amount}")
    if stats.account_age_days < 7:
        add(0.15, f"account_age_days={stats.account_age_days}")
    if stats.failed_payments_7d >= 3:
        add(0.1, f"failed_payments_7d={stats.failed_payments_7d}")
    if amount >= HIGH_AMOUNT:
        add(0.15, f"amount={amount}")

    if reason_code == "NOT_RECEIVED" and order.status == OrderStatus.DELIVERED:
        ev = await commerce.get_delivery_evidence(db, order.id)
        if ev is not None:
            strong = ev.photo_available and (ev.distance_from_address_m or 0) <= PROOF_DISTANCE_M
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
