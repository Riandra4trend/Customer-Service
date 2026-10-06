# Customer Service Platform

AI customer service with Gemini, RAG over a knowledge base, and agentic workflows for orders, refunds,
cancellations and vouchers, plus a CRM for human agents, a CMS for knowledge and an Ops dashboard. How it fits
together: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

> **Frontend:** the React app lives in `frontend/` (customer chat, CRM, CMS and Ops consoles); see
> [Frontend](#frontend). Every feature can also be used through the API (Swagger UI at `/api/docs`).

## Quick start

Needs Python 3.12+ and [uv](https://docs.astral.sh/uv/getting-started/installation/). A Gemini API key is
optional: without one the platform runs offline with deterministic replies and local embeddings.

```bash
cd backend
uv sync                                                  # install dependencies into backend/.venv
cp .env.example .env                                     # optional: put GEMINI_API_KEY=... in .env
uv run python scripts/run_sample_scenarios.py --dev-db   # load all data + knowledge, play every scenario
uv run uvicorn app.main:app --reload                     # API on http://localhost:8000
```

Open http://localhost:8000/api/docs, run `POST /api/auth/login` with `admin@cs.local` / `Demo123!`, copy the
`access_token` and press **Authorize**.

## Loading the data and the knowledge

| Layer | Contents | How it gets in |
|---|---|---|
| Base demo data | 4 customers, 14 orders, vouchers, 8 knowledge documents (refund policy v3.0 and v3.1, delivery, cancellation, voucher T&C, payment FAQ, general FAQ, terms of service v4.0, internal dispute SOP) | Automatically on the first server start with an empty database (`SEED_DEMO_DATA=true`), or by either command below |
| Sample pack (`backend/sample-data/`) | 6 more customers, 16 orders, payments, refunds, CRM cases with chat history, 7 knowledge PDFs (guides, T&C, internal agent handbook) | Either command below |
| CMS test files (`sample-data/cms-tests/`) | Terms of service v4.1, a PDF with a planted prompt injection, a scanned PDF | Uploaded by hand in the CMS, or by `--dev-db` |

Pick one. Both wipe the dev database (`backend/data/cs.db`), so stop the server first:

- `uv run python -m app.seed.sample_data --reset` loads base + sample pack: 15 knowledge documents published
  and every scenario still untouched. Choose this to try the scenarios yourself.
- `uv run python scripts/run_sample_scenarios.py --dev-db` loads the same, then plays every customer chat,
  CRM and CMS scenario into the database: 17 documents (terms v4.1 published, v4.0 superseded, the
  injection test with its flagged section, the scanned PDF), a full CRM queue, the audit log and the Ops
  dashboard. Choose this to look around. Add `--offline` to skip Gemini.

Good to know:

- Load the data with the same `.env` the server uses. Knowledge is searched with the embedding model it was
  indexed with, so after adding or removing `GEMINI_API_KEY`, reload or re-index once
  (`POST /api/cms/reindex-all` as `km@cs.local`).
- The scanned PDF needs OCR (a Gemini key). Without one it ends as `FAILED: No extractable text`, which is the
  expected result.
- Times are relative to loading: SLA timers, "late order" and the 5-minute cancellation grace all start then.
  Reload to refresh them.
- Don't upload `sample-data/data/*.pdf` to the CMS. Those are reference sheets; the agent reads orders from
  the database.

## Logins

Every account's password is `Demo123!`.

| Staff | Role |
|---|---|
| `admin@cs.local` | Admin: everything, Ops dashboard and audit log |
| `km@cs.local` | Knowledge manager: upload, submit and publish in the CMS |
| `supervisor@cs.local` | Approves documents and refunds above the agent limit, sees risk data and full PII |
| `agent@cs.local`, `agent2@cs.local` | CRM agents |
| `viewer@cs.local` | Read-only |

Customers (`@example.com`): `budi`, `siti`, `andi`, `maya` (base) and `rudi`, `dewi`, `fajar`, `kevin`, `hendra`,
`putri` (sample pack). What to type as each of them, and what should happen, is in the test playbook
`backend/sample-data/data/panduan-uji-coba.pdf`.

## Using the API

| Area | Endpoints |
|---|---|
| Customer chat | `POST /api/chat/session` with `{"new": true}`, then `POST /api/chat/message` with `{"conversation_id", "client_message_id", "content", "wait": true}`; `GET /api/chat/orders`; WebSocket `/ws/customer-service` |
| CRM | `GET /api/crm/queue`, `GET /api/crm/conversations/{id}`, `POST .../takeover`, `POST .../assist`, `GET /api/crm/customers/{id}`, `GET /api/crm/refunds/pending`; WebSocket `/ws/staff` |
| CMS | `GET /api/cms/documents`, `POST /api/cms/documents` (upload), `POST /api/cms/versions/{id}/submit\|approve\|publish`, `GET /api/cms/versions/{id}/chunks`, `POST /api/cms/search` |
| Ops | `GET /api/ops/metrics?hours=24`, `GET /api/ops/audit`, `GET /api/ops/tools`, `GET /api/ops/system` |

## Frontend

React 19 + TypeScript + Vite in `frontend/` (design direction: [frontend/DESIGN.md](frontend/DESIGN.md)). Needs
Node 24; pnpm is used through `npx`, so nothing has to be installed globally.

```bash
cd frontend
npx pnpm@10 install                                          # dependencies (pnpm-lock.yaml)
BACKEND_URL=http://localhost:8000 npx pnpm@10 dev            # http://localhost:5173, proxies /api, /ws, /health, /ready
```

Vite proxies the API and the WebSockets to `BACKEND_URL` (default `http://localhost:8000`), so the browser
stays same-origin. Sign in at `/login`; in development the page lists the demo accounts (password `Demo123!`).
Customers land on the chat at `/`, staff on `/crm`, `/cms` or `/ops` depending on their role.

| Command (in `frontend/`) | What it does |
|---|---|
| `npx pnpm@10 run typecheck` / `lint` | TypeScript (strict) and ESLint (typescript-eslint, react-hooks, jsx-a11y) |
| `npx pnpm@10 run test` | Unit and component tests (Vitest + Testing Library) |
| `npx pnpm@10 run build` | Production build into `frontend/dist` |
| `BACKEND_URL=http://localhost:8000 npx pnpm@10 run e2e` | Playwright end-to-end tests against a running backend with the demo data (uses the installed Google Chrome; starts Vite itself unless one is already running on :5173) |

The e2e suite signs in with the demo accounts, so load the data first (see above). Before the tests it checks
that the backend answers and that the web server on :5173 proxies to it, and warms up the dev server.
Options: `E2E_WORKERS` sets the Playwright worker count (default 2 on Windows, 3 elsewhere, because every
login writes to the SQLite database); `E2E_SERVER=preview` runs against a production build (`vite build` +
`vite preview` with the same proxy), the steadiest choice when several suites run at once;
`E2E_SHOTS_ROOT=<dir>` stores the suites' screenshots under `<dir>/<area>/`. In development,
`/__dev/ui` shows the shared dialogs, menus, toasts and the realtime connection on one page.

## Tests

```bash
cd backend
uv run pytest                                              # full suite, offline
uv run python scripts/run_sample_scenarios.py --offline    # play every scenario on a throw-away database
```
