"""Intent → explicit workflow. Anything unmapped goes to the bounded Gemini tool-calling loop."""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from app.agent.intents import Intent
from app.agent.workflows import orders, payments, support
from app.agent.workflows.base import Outcome, TurnContext

Workflow = Callable[[TurnContext], Awaitable[Outcome]]

WORKFLOWS: dict[Intent, Workflow] = {
    Intent.FAQ: support.faq,
    Intent.ORDER_STATUS: orders.order_status,
    Intent.ORDER_NOT_RECEIVED: orders.order_not_received,
    Intent.WRONG_ITEM: orders.item_issue,
    Intent.MISSING_ITEM: orders.item_issue,
    Intent.DAMAGED_ITEM: orders.item_issue,
    Intent.NOT_AS_DESCRIBED: orders.item_issue,
    Intent.REFUND_REQUEST: orders.refund_request,
    Intent.REFUND_STATUS: orders.refund_status,
    Intent.CANCEL_ORDER: orders.cancel_order,
    Intent.DUPLICATE_PAYMENT: payments.duplicate_payment,
    Intent.VOUCHER_ISSUE: payments.voucher_issue,
    Intent.COMPLAINT_ESCALATION: support.complaint,
    Intent.HUMAN_REQUEST: support.human_request,
    Intent.ACCOUNT_SECURITY: support.account_security,
    Intent.SAFETY_LEGAL: support.safety_legal,
    Intent.GREETING: support.greeting,
    Intent.THANKS: support.thanks,
    Intent.OTHER: support.general,
}


def workflow_for(intent: Intent) -> Workflow:
    return WORKFLOWS.get(intent, support.general)
