# Architecture Map

Repository inspection (start of build): the repository was empty — no frontend, backend,
database, vector store, RAG, auth, WebSocket, CRM, CMS, tests or deployment config existed.
Everything below is new. Nothing was rewritten or discarded.

## Principle

```
Gemini  = understand / reason / phrase         (replaceable: app/llm/base.py LLMProvider)
Backend = source of truth for orders, money, policy, risk, authorization
Humans  = escalation layer for anything ambiguous, sensitive or high-risk
```

The LLM never touches the database. It can only *request* a tool; the tool executor
authorizes the actor, checks ownership, re-runs policy + risk for financial tools,
enforces idempotency and writes the audit log.

## Runtime layout

```
frontend/ (React + Vite + TS)
  /            Customer chat      ── WS /ws/customer-service
  /crm         Agent workspace    ── WS /ws/staff  (topics: crm, conversation:<id>)
  /cms         Knowledge manager  ── WS /ws/staff  (topic: cms)
  /ops         Operations metrics ── REST /api/ops/*

backend/app/
  api/          REST routers (auth, chat, crm, cms, ops) + WebSocket gateways
  realtime/     event bus (in-memory | Redis pub/sub), connection registry
  services/     conversations, escalation/cases, audit, assist, knowledge, metrics
  agent/        runtime (turn loop), understanding, workflows, context builder,
                responder (streaming), guards, fallback templates, tools
  domain/       commerce gateway (orders/payments/refunds), policy engine, risk engine
  rag/          extraction (PDF/DOCX/MD/CSV/images + OCR), structural chunking,
                embedding, vector index (numpy | pgvector), BM25, hybrid retriever, reranker
  llm/          LLMProvider (Gemini | local deterministic), embeddings, OCR
  models/       SQLAlchemy models (portable SQLite ⇄ Postgres)
  core/         config, security (JWT, bcrypt), RBAC matrix, rate limiting, PII masking
```

## Customer turn (app/agent/runtime.py)

```
WS message.send ─► persist (dedupe on client_message_id) ─► ack
      └─► ConversationProcessor (DB lease per conversation → ordered, single-flight)
            1. guards        deterministic: human request, legal/safety, account takeover, injection
            2. understand    Gemini JSON: intent, entities, language, search query (fallback: keyword classifier)
            3. workflow      explicit per intent: tools → RAG → policy engine → risk engine → decision
            4. act           financial tools only via executor (authz + policy + risk + idempotency + audit)
            5. escalate      case + deterministic summary (claims vs verified facts) → CRM event
            6. respond       Gemini streaming over structured context (fallback: templates)
            7. verify        response guard: no success claims without a confirmed tool result
```

## Knowledge lifecycle

```
upload ─► validate (size, magic bytes) ─► store ─► extract (OCR if no text layer) ─► classify/summary
       ─► structural chunks ─► embeddings ─► index            processing_status: UPLOADED → … → READY
DRAFT ─► IN_REVIEW ─► APPROVED ─► PUBLISHED (supersedes previous; effective window)   lifecycle_status
Retrieval only sees: PUBLISHED ∧ READY ∧ effective(now) ∧ audience allowed ∧ embedding model matches.
```

## Data stores

| Concern | Dev / test | Production |
|---|---|---|
| Relational | SQLite (aiosqlite, WAL) | PostgreSQL |
| Vectors | numpy index loaded per knowledge revision | pgvector (`knowledge_vectors`, HNSW) |
| Keyword | in-process BM25 per knowledge revision | same (swap for OpenSearch at scale) |
| Event bus | in-memory | Redis pub/sub |
| Files | local `storage/` | mounted volume / object store |
