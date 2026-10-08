# Customer Service Platform

AI customer service for a super app with two services: **Belanja** (a Shopee/Tokopedia-like marketplace) and
**Makanan** (GoFood/GrabFood/ShopeeFood-like food delivery). Customers browse, order and pay, follow their orders,
file item-level complaints and get refunds from an AI assistant (Gemini + RAG over a versioned knowledge base +
policy-checked tools), or a human agent. Staff work in a CRM, a CMS for the knowledge base and an Ops dashboard.
How it fits together: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

> **Presenting the demo?** Follow [PANDUAN-DEMO.md](PANDUAN-DEMO.md) (Bahasa Indonesia): start-up on Windows,
> accounts, and every demo flow with exact clicks and the expected result.

## Features

| Area | What you can do |
|---|---|
| Belanja | Catalog with 14 stores (Official Store / Star Seller), search, variants, multi-store cart, checkout per store with courier choice, vouchers, e-wallet / card / virtual account / COD, resi tracking, 7-day complaints |
| Makanan | 10 restaurants with menus, options and add-ons (spice level, extras, notes), one-restaurant cart, delivery fee by distance, driver tracking with ETA, 24-hour complaints (quality 12 h), late-order escalation |
| Orders | Pesanan with Semua / Belanja / Makanan switch and status tabs, order detail, "Bayar sekarang (simulasi)", a simulator that moves new orders (paid, packed or cooking, on the way, arrived) and a "Lanjutkan status (demo)" button, complaint wizard with photos, Komplain page |
| AI assistant (Bantuan) | Order status, refunds per item and quantity (photo rule, AI limit, high-value and risk checks), not received, cancellations with confirmation, double charges, voucher diagnosis, cited answers from the knowledge base, handoff to a human with queue position, return to AI, CSAT |
| CRM | Queue with filters (view, queue, priority, SLA, service, assignee, case status), take over and reply, AI-suggested replies with internal sources, refund / cancel / compensation tools within the agent limit, supervisor approvals, customer and order panels with masked PII |
| CMS | Document library, versions with review (four eyes) and publishing, chunk viewer, retrieval test, prompt-injection detection, OCR for scans (with Gemini), policy rule sets per service |
| Ops | Live metrics (conversations, AI turns, latency, CSAT, Belanja vs Makanan, refunds, tools, knowledge searches) and the audit log |

## Quick start (Windows PowerShell)

Needs Python 3.12+, [uv](https://docs.astral.sh/uv/getting-started/installation/) and Node 24 (pnpm runs through
`npx`). Port 8000 is often taken by another app, so the backend runs on **8001** and the frontend on **5173**.

```powershell
cd backend
uv sync                                          # dependencies into backend/.venv
Copy-Item .env.example .env                      # first time only; then edit .env (see below)
uv run python -m app.seed.sample_data --reset    # load the demo data (server stopped)
uv run uvicorn app.main:app --reload --port 8001
```

```powershell
cd frontend
npx pnpm@10 install
$env:BACKEND_URL = "http://127.0.0.1:8001"; npx pnpm@10 dev    # http://localhost:5173
```

Open http://localhost:5173 and sign in; every account's password is `Demo123!` (the login page lists them). The
API is also documented at http://127.0.0.1:8001/api/docs.

Recommended `backend/.env` keys (every setting has a default in `app/config.py`; see `.env.example`):

| Key | Value | Why |
|---|---|---|
| `GEMINI_API_KEY` | optional | With a key Gemini writes the replies and OCRs scanned PDFs. Without one (or when the free-tier quota runs out) the deterministic offline agent answers; every flow still works |
| `GEMINI_MODEL` | `gemini-3.6-flash` | |
| `EMBEDDING_PROVIDER` | `fastembed` | Free local multilingual embeddings (the first run downloads ~1.1 GB); `local` = fast keyword-grade hashing, no download |

## Demo data

`uv run python -m app.seed.sample_data --reset` wipes the dev database (`backend/data/cs.db`) and loads both packs
through the real ingestion and approval pipeline. Stop the server first.

| Pack | Contents |
|---|---|
| Base (`app/seed/data.py`, `catalog_data.py`, `food_data.py`) | 4 customers (Budi is the showcase for both services), 13 stores and 10 restaurants with 200+ products and dishes, couriers and drivers, 38 orders, vouchers, 13 knowledge documents |
| Sample pack (`app/seed/sample_data.py`, `sample-data/`) | 6 more customers, a store, 34 orders, payments, refunds, CRM cases with chat history (CS-SMP001..006), 7 knowledge PDFs |
| CMS test files (`sample-data/cms-tests/`) | Terms of service v4.1 (versioning), a PDF with a planted prompt injection, a scanned PDF (needs OCR) — upload them by hand |

- Times are relative to loading (SLA timers, late orders, the 5- and 60-minute cancellation windows, complaint
  windows): reset right before a demo.
- `sample_data.SCENARIOS` is the machine-readable playbook (C01-C43 Belanja, F01-F17 Makanan); the readable version
  is `backend/sample-data/data/panduan-uji-coba.pdf`.
- `uv run python scripts/run_sample_scenarios.py --dev-db` instead loads the data and plays every scenario into it
  (full CRM queue, audit log and Ops numbers).
- Knowledge is searched with the embedding model it was indexed with; after changing `EMBEDDING_PROVIDER` the
  server embeds the missing chunks in the background (or reset the data).

## Logins

| Staff | Role |
|---|---|
| `admin@cs.local` | Admin: everything, Ops dashboard and audit log |
| `km@cs.local` | Knowledge manager: upload, submit and publish in the CMS |
| `supervisor@cs.local` | Approves documents and refunds above the agent limit (up to Rp10.000.000), sees risk data and full PII |
| `agent@cs.local`, `agent2@cs.local` | CRM agents (refunds up to Rp500.000) |
| `viewer@cs.local` | Read-only |

Customers (`@example.com`): `budi`, `siti`, `andi`, `maya` (base) and `rudi`, `dewi`, `fajar`, `kevin`, `hendra`,
`putri` (sample pack). What each one is good for: [PANDUAN-DEMO.md](PANDUAN-DEMO.md#2-akun-demo).

## Tests

```powershell
cd backend
uv run pytest -q                                            # full suite, offline
uv run python scripts/run_sample_scenarios.py --offline     # every scenario on a throw-away database
uv run ruff check app tests scripts

cd ../frontend
npx pnpm@10 run typecheck; npx pnpm@10 run lint; npx pnpm@10 run test; npx pnpm@10 run build
$env:BACKEND_URL = "http://127.0.0.1:8001"; npx pnpm@10 run e2e   # Playwright (installed Chrome) against a running
                                                                   # backend with freshly loaded demo data
```

The e2e suite starts Vite itself unless one already runs on :5173 (`E2E_BASE_URL` points it elsewhere) and checks
first that the web server proxies to a live backend. `E2E_WORKERS` sets the worker count (default 2 on Windows);
`E2E_SERVER=preview` runs against a production build. In development, `/__dev/ui` shows the shared UI components.
