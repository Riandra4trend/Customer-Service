# Sample data pack

Dummy knowledge, T&C, transaction and CRM data for trying the platform end to end. Everything here is
fictional. The full guide is `data/panduan-uji-coba.pdf`, which lists the logins, what to type and what
should happen.

| Folder | Contents | How it gets in |
|---|---|---|
| `knowledge/` | 7 knowledge / T&C PDFs for the agent (6 public, 1 internal agent handbook) | Loaded by `app.seed.sample_data` through the real ingestion + approval pipeline |
| `cms-tests/` | Terms v4.1 (versioning), a planted prompt injection, a scanned PDF (OCR) | Upload by hand in the CMS |
| `data/` | Test playbook, transaction sheet, CRM sheet | Reading only. The agent reads orders from the database, so don't upload these |
| `source/` | Markdown sources of the knowledge and CMS-test PDFs | Edit, then rebuild |

The 6 new customers, 16 orders, payments, refunds, vouchers, cases and chat history are defined in
`app/seed/sample_data.py`. The same module feeds the loader, the data sheets and the scenario runner.

```bash
cd backend
uv run python -m app.seed.sample_data --reset     # wipe the dev DB, load base demo data + this pack
uv run python scripts/run_sample_scenarios.py     # play every scenario on a throw-away DB (--offline: no Gemini)
uv run python scripts/run_sample_scenarios.py --dev-db   # or: wipe the dev DB, load both packs and play every
                                                          # chat, CRM and CMS scenario into it (fills CRM, CMS, Ops)
uv run pytest tests/test_sample_data.py -v        # assert every scenario outcome
uv run python scripts/make_sample_pdfs.py         # rebuild all PDFs (checks headings survive extraction)
```

Every account's password is `Demo123!`.
