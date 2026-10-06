"""Import every model so ``Base.metadata`` is complete (Alembic + create_all rely on this)."""

from app.models.audit import AgentRun, AssistEvent, AuditLog, RetrievalLog, ToolCall
from app.models.cases import Case, CaseAssignment, CaseNote, CaseStatus
from app.models.commerce import (
    ITEM_CATEGORIES,
    Compensation,
    Courier,
    Customer,
    DeliveryEvidence,
    Merchant,
    Order,
    OrderEvent,
    OrderEventType,
    OrderItem,
    OrderStatus,
    Payment,
    PolicyRuleSet,
    Refund,
    Voucher,
    VoucherAttempt,
)
from app.models.conversation import (
    Attachment,
    Conversation,
    ConversationEvent,
    ConversationStatus,
    Message,
    MessageState,
)
from app.models.knowledge import (
    Document,
    DocumentChunk,
    DocumentEmbedding,
    DocumentVersion,
    IngestionJob,
    KnowledgeCategory,
    Lifecycle,
    ProcessingStatus,
    SystemState,
)
from app.models.users import User

__all__ = [
    "ITEM_CATEGORIES", "AgentRun", "AssistEvent", "Attachment", "AuditLog", "Case", "CaseAssignment", "CaseNote",
    "CaseStatus", "Compensation", "Conversation", "ConversationEvent", "ConversationStatus", "Courier", "Customer",
    "DeliveryEvidence", "Document", "DocumentChunk", "DocumentEmbedding", "DocumentVersion", "IngestionJob",
    "KnowledgeCategory", "Lifecycle", "Merchant", "Message", "MessageState", "Order", "OrderEvent", "OrderEventType",
    "OrderItem", "OrderStatus", "Payment", "PolicyRuleSet", "ProcessingStatus", "Refund", "RetrievalLog",
    "SystemState", "ToolCall", "User", "Voucher", "VoucherAttempt",
]
