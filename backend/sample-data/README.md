# Sample data pack

Dummy knowledge, T&C, transaction and CRM data for trying the platform end to end, for both services of the super
app: **Belanja** (marketplace: stores, parcels, couriers, 7-day complaints) and **Makanan** (food delivery:
restaurants, drivers, 24-hour complaints). Everything here is fictional. The full guide is
`data/panduan-uji-coba.pdf` (Indonesian): logins, where to click in the customer app (Beranda, Belanja, Makanan,
Pesanan, Komplain, Bantuan), the API fallback, and what should happen in every scenario.

| Folder | Contents | How it gets in |
|---|---|---|
| `knowledge/` | 7 knowledge / T&C PDFs for the agent (6 public, 1 internal agent handbook) | Loaded by `app.seed.sample_data` through the real ingestion + approval pipeline |
| `cms-tests/` | Terms v4.1 (versioning), a planted prompt injection, a scanned PDF (OCR) | Upload by hand in the CMS |
| `data/` | Test playbook (`panduan-uji-coba.pdf`), transaction sheet (`data-transaksi.pdf`), CRM sheet (`data-crm.pdf`) | Reading only. The agent reads orders from the database, so don't upload these |
| `source/` | Markdown sources of the knowledge and CMS-test PDFs | Edit, then rebuild |

The base pack (`app/seed/data.py`, `food_data.py`, `catalog_data.py`: 4 customers, 13 stores, 10 restaurants,
203 products and dishes, 38 orders) is loaded automatically on first start. This pack (`app/seed/sample_data.py`)
adds 6 customers, a store with 7 products, 34 orders over both services, payments, refunds, vouchers, CRM cases
with chat history (CS-SMP001..006) and the knowledge PDFs. `sample_data.SCENARIOS` is the machine-readable
playbook (C01-C43 Belanja, F01-F17 Makanan, each with an `outcome`); the same module feeds the loader, the data
sheets, the scenario runner and the tests.

```bash
cd backend
uv run python -m app.seed.sample_data --reset              # wipe the dev DB, load base demo data + this pack
uv run python scripts/run_sample_scenarios.py --offline    # play + check every scenario on a throw-away DB
                                                            # (exit code 0 = all outcomes as expected; without
                                                            #  --offline it uses Gemini from .env)
uv run python scripts/run_sample_scenarios.py --only C25,F02   # a few scenarios, full transcripts
uv run python scripts/run_sample_scenarios.py --dev-db     # or: wipe the dev DB and play every chat, CRM and CMS
                                                            # scenario into it (fills CRM, CMS, Ops)
uv run pytest -q                                           # the whole backend suite, offline (every scenario too)
uv run pytest tests/test_scenarios.py -q                   # only the playbook scenarios
uv run python scripts/make_sample_pdfs.py                  # rebuild all PDFs (checks headings and text layers)
```

Several seeds are relative to loading time: a food order turns severely late about 55 minutes after loading (F01),
ORD-40002's 60-minute cancellation grace ends about 58 minutes after loading (C37) and the 24-hour food complaint
windows close about 23 hours after loading. Reload with `--reset` before a demo.

Every account's password is `Demo123!`.
