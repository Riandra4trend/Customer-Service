"""Prometheus metrics (scraped at /metrics). Business metrics are aggregated from DB tables."""

from prometheus_client import Counter, Gauge, Histogram

HTTP_LATENCY = Histogram(
    "cs_http_request_seconds", "HTTP request latency", ["method", "route", "status"],
    buckets=(0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10),
)
WS_CONNECTIONS = Gauge("cs_ws_connections", "Open WebSocket connections", ["channel"])
WS_MESSAGES = Counter("cs_ws_messages_total", "WebSocket messages received", ["channel", "type"])
LLM_LATENCY = Histogram(
    "cs_llm_seconds", "LLM call latency", ["provider", "purpose", "status"],
    buckets=(0.1, 0.25, 0.5, 1, 2, 4, 8, 15, 30),
)
LLM_TOKENS = Counter("cs_llm_tokens_total", "LLM tokens", ["provider", "direction"])
LLM_ERRORS = Counter("cs_llm_errors_total", "LLM errors", ["provider", "kind"])
TOOL_CALLS = Counter("cs_tool_calls_total", "Tool calls", ["tool", "status"])
TOOL_LATENCY = Histogram("cs_tool_seconds", "Tool latency", ["tool"], buckets=(0.005, 0.02, 0.05, 0.1, 0.5, 1, 5))
RETRIEVAL_LATENCY = Histogram(
    "cs_retrieval_seconds", "Retrieval latency", buckets=(0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2)
)
RETRIEVAL_FAILURES = Counter("cs_retrieval_failures_total", "Retrieval failures")
AGENT_TURNS = Counter("cs_agent_turns_total", "Agent turns by outcome", ["outcome"])
AGENT_TURN_LATENCY = Histogram(
    "cs_agent_turn_seconds", "End-to-end AI turn latency", buckets=(0.25, 0.5, 1, 2, 4, 8, 15, 30, 60)
)
ESCALATIONS = Counter("cs_escalations_total", "Escalations to humans", ["queue", "reason"])
INGESTION_JOBS = Counter("cs_ingestion_jobs_total", "Ingestion jobs", ["status"])
