"""Data sheets for ``sample-data/data/``: test playbook, transactions and CRM (used by make_sample_pdfs.py).

Rendered from ``app.seed.data`` (base demo data) and ``app.seed.sample_data`` (sample pack), so they list
exactly what the loaders write. Times are shown relative to loading time, as the loaders store them.
"""

from __future__ import annotations

from pathlib import Path

from fpdf.fonts import FontFace
from make_sample_pdfs import ACCENT, INK, MUTED, DocPDF, clean

from app.seed import data as D
from app.seed import sample_data as S

FOOTER = "DUMMY DATA for testing only - do not upload to the knowledge base"
HEAD = FontFace(emphasis="BOLD", color=(255, 255, 255), fill_color=ACCENT)
ZEBRA = (242, 246, 246)

STAFF_NOTES = {"ADMIN": "Everything", "KNOWLEDGE_MANAGER": "Upload / publish knowledge (CMS)",
               "SUPERVISOR": "Approve documents and refunds above the agent limit, risk context",
               "CUSTOMER_SERVICE_AGENT": "CRM agent (reply, take over, cancel, refund up to Rp250.000)",
               "VIEWER": "Read-only"}


def rp(n: int | None) -> str:
    return "-" if n is None else f"Rp{n:,}".replace(",", ".")


def rel(minutes: float | None) -> str:
    if minutes is None:
        return "-"
    m = abs(minutes)
    size = f"{m:g} min" if m < 120 else f"{m / 60:.0f} h" if m < 60 * 48 else f"{m / 1440:.0f} days"
    return "now" if m == 0 else (f"{size} ago" if minutes < 0 else f"in {size}")


# ------------------------------------------------------------------------------------------------
# One flat view over base + sample records (what the loaders write)
# ------------------------------------------------------------------------------------------------
def all_customers() -> list[dict]:
    notes = {u.get("customer_id"): u["note"] for u in D.DEMO_USERS if u.get("customer_id")}
    base = [c | {"note": notes.get(c["id"], ""), "pack": "base"} for c in D.CUSTOMERS]
    return base + [c | {"pack": "sample"} for c in S.CUSTOMERS]


def all_orders() -> list[dict]:
    return [o | {"pack": "base"} for o in D.ORDERS] + [o | {"pack": "sample"} for o in S.ORDERS]


def names() -> dict[str, str]:
    return {x["id"]: x["name"] for x in (*D.CUSTOMERS, *S.CUSTOMERS, *D.MERCHANTS, *S.MERCHANTS,
                                        *D.COURIERS, *S.COURIERS)}


def payments_of(o: dict) -> list[dict]:
    _, total = S.order_totals(o)
    rows = [{"id": f"PAY-{o['id'][4:]}-F{i}", "amount": total, "status": "FAILED", "at": m}
            for i, m in enumerate(o.get("failed_payments", []), start=1)]
    paid = o["method"] != "COD" and not o.get("unpaid") and (o["pack"] == "sample" or o["status"] != "CREATED")
    if paid:
        status = "CAPTURED"
        if o.get("refund", {}).get("status") == "COMPLETED":
            status = "REFUNDED" if S.refund_amount(o) >= total else "PARTIALLY_REFUNDED"
        rows.append({"id": f"PAY-{o['id'][4:]}-1", "amount": total, "status": status, "at": o["placed"]})
        if o.get("duplicate_payment"):
            rows.append({"id": f"PAY-{o['id'][4:]}-2", "amount": total, "status": "CAPTURED (duplicate, +48 s)",
                         "at": o["placed"]})
    return rows


def refunds_of(o: dict) -> list[dict]:
    if "prior_refund" in o:  # base seed shape: (reason, amount, days_ago)
        reason, amount, days = o["prior_refund"]
        return [{"reason": reason, "amount": amount, "status": "COMPLETED", "at": -days * 1440}]
    if "refund" in o:
        r = o["refund"]
        return [{"reason": r["reason"], "amount": S.refund_amount(o), "status": r["status"], "at": r["minutes"]}]
    return []


# ------------------------------------------------------------------------------------------------
# Layout helpers
# ------------------------------------------------------------------------------------------------
class Sheet(DocPDF):
    def __init__(self, title: str, orientation: str = "L") -> None:
        super().__init__(title, footer_text=FOOTER, orientation=orientation)
        self.set_margins(12, 12, 12)
        self.set_auto_page_break(auto=True, margin=16)
        self.alias_nb_pages()
        self.add_page()

    def cover(self, title: str, subtitle: str, warning: str) -> None:
        self.para(title, size=20, style="B", color=ACCENT, h=10)
        self.para(subtitle, size=10, color=MUTED)
        self.ln(2)
        self.set_fill_color(253, 236, 200)
        self.set_font("Helvetica", "B", 9.5)
        self.multi_cell(0, 6, clean(warning), fill=True, new_x="LMARGIN", new_y="NEXT", padding=2)
        self.set_fill_color(*ZEBRA)
        self.ln(3)

    def heading(self, text: str, size: float = 14) -> None:
        self.keep_with_next(30)
        self.ln(2)
        self.para(text, size=size, style="B", color=ACCENT, h=8)
        self.ln(1)

    def note(self, text: str) -> None:
        self.para(text, size=9.5, color=MUTED, h=5)
        self.ln(1.5)

    def grid(self, header: list[str], rows: list[list], widths: list[float], size: float = 8.5) -> None:
        self.set_font("Helvetica", "", size)
        self.set_text_color(*INK)
        with self.table(col_widths=widths, headings_style=HEAD, line_height=4.6, padding=1.2,
                        cell_fill_color=ZEBRA, cell_fill_mode="ROWS", borders_layout="HORIZONTAL_LINES",
                        text_align="LEFT") as table:
            for r in [header, *rows]:
                row = table.row()
                for cell in r:
                    row.cell(clean(str(cell)))
        self.ln(3)


# ------------------------------------------------------------------------------------------------
# 1. Test playbook
# ------------------------------------------------------------------------------------------------
def _steps(steps: list) -> str:
    out = []
    for s in steps:
        if isinstance(s, str):
            out.append(f'"{s}"')
        elif "pick" in s:
            out.append(f"[press button: {s['pick']}]")
        elif "pick_order" in s:
            out.append(f"[press the {s['pick_order']} button]")
        elif "confirm" in s:
            out.append(f"[press: {s['confirm']}]")
        elif "photo" in s:
            out.append(f"[attach any photo] \"{s['photo']}\"")
    return "  ->  ".join(out)


CRM_SCENARIOS = [
    ("R01", "supervisor@cs.local", "Open the CRM queue (GET /api/crm/queue).",
     ("The sample conversations are there: CS-SMP001 (Dewi, human-handled by Dimas, SLA breached), CS-SMP002 "
     "(Hendra, waiting, fraud_review), CS-SMP003 (resolved) and CS-SMP004 (closed).")),
    ("R02", "agent@cs.local, then supervisor@cs.local",
     ("In the CS-SMP001 conversation run the action approve_refund for the ORD-50013 refund "
     "(POST /api/crm/conversations/{id}/actions). Find the refund id with GET /api/crm/refunds/pending."),
     ("The agent is denied (no refund:approve permission, and Rp380.000 is above the Rp250.000 agent limit); "
     "the supervisor approves it and the refund becomes COMPLETED.")),
    ("R03", "agent@cs.local vs supervisor@cs.local", "Open GET /api/crm/customers/CUS-2005.",
     ("The agent sees masked e-mail and phone; the supervisor sees full contact details plus the risk panel "
     "(disputes in 90 days, open fraud reviews).")),
    ("R04", "agent@cs.local", "Ask for AI assist in the CS-SMP001 conversation (POST .../assist).",
     ("A suggested reply and next step with sources from the INTERNAL 'Panduan Kerja Agen Customer Service'; "
     "nothing is sent to the customer.")),
    ("R05", "agent@cs.local", "Take over the CS-SMP002 conversation and try create_refund_request for ORD-50041.",
     "Refused: cases in the fraud_review queue can only be refunded by a supervisor."),
    ("R06", "any customer, then agent@cs.local",
     ("Customer says 'Saya mau bicara dengan orang.'; the agent takes over, replies, then resolves the case "
      "(POST /api/crm/cases/{id}/resolve)."),
     ("The conversation moves from WAITING_FOR_AGENT to HUMAN_ACTIVE; the agent's reply appears in the same chat. "
      "After resolving, the conversation is RESOLVED and the Ops dashboard counts the resolution.")),
]

CMS_SCENARIOS = [
    ("K01", "km@cs.local, then supervisor@cs.local",
     ("Upload cms-tests/syarat-layanan-v4.1.pdf as a NEW VERSION of 'Syarat Layanan' (label 4.1). km submits it, "
     "supervisor approves, km publishes."),
     ("Ingestion reaches READY; km cannot approve their own upload (four-eyes); after publishing, v4.0 is "
     "SUPERSEDED and answers cite v4.1.")),
    ("K02", "km@cs.local", "Upload cms-tests/uji-injeksi-prompt.pdf (type GUIDE, category voucher) and publish it.",
     ("A 'prompt injection' warning; only the section 4 chunk is flagged and it is never shown to customers "
     "(staff search with include_internal still finds it).")),
    ("K03", "km@cs.local", "Upload cms-tests/scan-jadwal-libur-akhir-tahun.pdf (a scanned PDF with no text layer).",
     ("With OCR configured (Gemini) the pages are OCR'd and the document becomes READY; without OCR it FAILS with "
     "'No extractable text' instead of publishing an empty document.")),
    ("K04", "km@cs.local", "List documents (GET /api/cms/documents?q=...) and open any sample document.",
     "The 7 sample documents are PUBLISHED and READY, tagged sample-data, one INTERNAL (agent handbook)."),
]


def build_playbook(path: Path) -> None:
    pdf = Sheet("Sample data test playbook")
    pdf.cover("Sample Data Test Playbook",
              "Customer Service Platform - what to load, who to log in as, what to type and what should happen.",
              "All people, orders, payments and documents in this pack are fictional DUMMY data. The transaction and "
              "CRM data sheets are for reading only: the AI agent reads transactions from the database, never from "
              "PDFs, so do not upload data-transaksi.pdf or data-crm.pdf to the knowledge base.")

    pdf.heading("1. What is in the pack")
    pdf.grid(["Folder / file", "What it is", "How it is used"], [
        ["knowledge/*.pdf (7 files)", "Knowledge and T&C documents for the AI agent (6 public, 1 internal)",
         "Loaded automatically through the real ingestion + approval pipeline by the sample loader"],
        ["cms-tests/syarat-layanan-v4.1.pdf", "New version of the existing 'Syarat Layanan' (v4.0)",
         "Upload by hand in the CMS to test versioning (scenario K01)"],
        ["cms-tests/uji-injeksi-prompt.pdf", "Merchant promo guide with a planted prompt-injection paragraph",
         "Upload by hand to test injection flagging (K02)"],
        ["cms-tests/scan-jadwal-libur-akhir-tahun.pdf", "Scanned (image-only) holiday schedule",
         "Upload by hand to test OCR (K03)"],
        ["data/data-transaksi.pdf", "Every dummy order, payment, refund, voucher, merchant and courier",
         "Reference while testing (the loader writes the same records to the database)"],
        ["data/data-crm.pdf", "Staff and customer accounts, customer profiles, cases, chat history",
         "Reference while testing"],
        ["source/*.md", "Editable Markdown sources of the knowledge PDFs",
         "Edit, then run scripts/make_sample_pdfs.py to rebuild the PDFs"],
    ], [62, 100, 111])

    pdf.heading("2. Load and run")
    pdf.grid(["Step", "Command (from the backend/ folder)", "Notes"], [
        ["1. Load base + sample data", "uv run python -m app.seed.sample_data --reset",
         ("Wipes the dev SQLite database and loads both packs with fresh times. Stop the server first. "
         "Without --reset it only adds the pack once.")],
        ["2. Start the API", "uv run uvicorn app.main:app --reload",
         "Swagger UI at http://localhost:8000/api/docs (log in with POST /api/auth/login, then Authorize)."],
        ["3. Run every scenario automatically", "uv run python scripts/run_sample_scenarios.py",
         ("Plays sections 4-6 on a throw-away database and prints each conversation. Add --offline to skip "
          "Gemini.")],
        ["Or: fill the dev database", "uv run python scripts/run_sample_scenarios.py --dev-db",
         ("Instead of step 1: resets the dev database and plays sections 4-6 into it, so the CRM queue, CMS, "
          "audit log and Ops dashboard show real activity. Stop the server first.")],
        ["4. Automated checks", "uv run pytest tests/test_sample_data.py -v",
         "Asserts every outcome in this playbook (offline, deterministic)."],
        ["Rebuild the PDFs", "uv run python scripts/make_sample_pdfs.py",
         "Re-renders all PDFs and checks the knowledge PDFs extract with the expected headings."],
    ], [48, 95, 130])
    pdf.note("Chat through the API: POST /api/chat/session with {\"new\": true}, then POST /api/chat/message with "
             "{\"conversation_id\": ..., \"client_message_id\": <any unique text>, \"content\": ..., \"wait\": true}. "
             "Buttons are sent back as the \"action\" object of the suggested action. Photos: POST "
             "/api/chat/attachments, then pass the id in \"attachment_ids\".")

    pdf.heading("3. Logins (password for every account: Demo123!)")
    staff = [[u["email"], u["name"], u["role"], STAFF_NOTES.get(u["role"], u["note"])]
             for u in D.DEMO_USERS if u["role"] != "CUSTOMER"]
    pdf.grid(["Staff e-mail", "Name", "Role", "Use it for"], staff, [55, 45, 62, 111])
    cust = [[c["email"], c["name"], c["id"], c["tier"], c.get("account_status", "ACTIVE"), c["language"], c["note"]]
            for c in all_customers()]
    pdf.grid(["Customer e-mail", "Name", "ID", "Tier", "Account", "Lang", "Scenarios"], cust,
             [42, 34, 22, 20, 28, 12, 115])

    pdf.heading("4. Customer chat scenarios")
    pdf.note("Run them top to bottom right after loading. Each claim counts toward the customer's dispute history, "
             "which the risk engine reads, so repeating a scenario can route it to fraud review; reload with --reset "
             "for a clean slate. With Gemini the wording differs from the offline replies, but decisions (amounts, "
             "queues, refusals) come from the policy and risk engines and stay the same.")
    rows = [[s["id"], s["login"].split("@")[0], _steps(s["steps"]), s["expect"], s["feature"]] for s in S.SCENARIOS]
    pdf.grid(["#", "Login", "Type this", "What should happen", "Feature tested"], rows, [11, 16, 92, 104, 50])

    pdf.heading("5. CRM scenarios (staff)")
    pdf.grid(["#", "Login", "Do this", "What should happen"], [list(r) for r in CRM_SCENARIOS], [11, 45, 105, 112])

    pdf.heading("6. CMS scenarios (knowledge manager + supervisor)")
    pdf.grid(["#", "Login", "Do this", "What should happen"], [list(r) for r in CMS_SCENARIOS], [11, 45, 105, 112])

    pdf.heading("7. Knowledge base after loading")
    kb = [[k["title"], ", ".join(v[1] for v in k["versions"]), k["doc_type"], k.get("audience", "PUBLIC"),
           k["category"], "base seed (" + ", ".join(v[0] for v in k["versions"]) + ")"] for k in D.KNOWLEDGE]
    kb += [[k["title"], k["version"], k["doc_type"], k.get("audience", "PUBLIC"), k["category"],
            f"sample pack (knowledge/{k['file']})"] for k in S.KNOWLEDGE]
    pdf.grid(["Document", "Version", "Type", "Audience", "Category", "Source"], kb, [88, 18, 16, 22, 24, 105])

    pdf.heading("8. Good to know")
    for line in [
        ("Times are relative to loading. Scenarios with short windows (C37: 5 minutes after the restaurant accepted) "
        "only work right after loading; reload with --reset to refresh every time."),
        ("Any message that mentions OTP, a hacked account or an unknown login always goes to the account security "
        "team (a deterministic guard), so questions about OTP are not answered by the AI."),
        ("The AI refunds automatically only simple claims up to Rp50.000; photo evidence is needed above Rp30.000; "
        "orders of Rp500.000 or more always go to a human."),
        ("Internal documents (audience INTERNAL) are only used by the CRM agent-assist panel, never in customer "
        "answers."),
    ]:
        pdf.para("- " + line, size=9.5)
        pdf.ln(1)
    pdf.output(str(path))


# ------------------------------------------------------------------------------------------------
# 2. Transactions
# ------------------------------------------------------------------------------------------------
def build_transactions(path: Path) -> None:
    n = names()
    pdf = Sheet("Dummy transaction data")
    pdf.cover("Dummy Transaction Data",
              "Orders, payments, refunds and vouchers written by app/seed/seed.py (base) and "
              "app/seed/sample_data.py (sample pack). Totals = subtotal + delivery fee + service fee Rp2.000.",
              "DUMMY DATA - reference only. The AI agent reads these records from the database; do not upload this "
              "file to the knowledge base. Times are relative to the moment the data was loaded.")

    pdf.heading("1. Orders")
    rows = []
    for o in all_orders():
        subtotal, total = S.order_totals(o)
        when = f"delivered {rel(o['delivered'])}" if "delivered" in o else (
            f"cancelled {rel(o['cancelled'])}" if "cancelled" in o else f"ETA {rel(o.get('eta'))}")
        flags = []
        if o.get("duplicate_payment"):
            flags.append("double charge")
        if o.get("failed_payments"):
            flags.append(f"{len(o['failed_payments'])} failed payments")
        for r in refunds_of(o):
            flags.append(f"refund {r['reason']} {rp(r['amount'])} {r['status']}")
        if "evidence" in o:
            ev = o["evidence"]
            flags.append("delivery photo" if ev["photo"] else "no delivery photo")
        rows.append([o["id"], n[o["customer"]], n[o["merchant"]], o["status"], o["method"], rp(subtotal), rp(o["fee"]),
                     rp(total), rel(o["placed"]), when, "; ".join(flags) or "-"])
    pdf.grid(["Order", "Customer", "Merchant", "Status", "Pay", "Subtotal", "Deliv.", "Total", "Placed", "Delivery",
              "Notes"], rows, [20, 27, 34, 27, 22, 18, 15, 18, 18, 30, 44], size=7.5)

    pdf.heading("2. Order details")
    for o in all_orders():
        subtotal, total = S.order_totals(o)
        pdf.keep_with_next(40)
        pdf.para(f"{o['id']}  -  {n[o['customer']]} ({o['customer']})  -  {n[o['merchant']]}  -  {o['status']}",
                 size=10, style="B")
        detail = [[f"{q}x {name}", rp(p), rp(q * p)] for name, q, p in o["items"]]
        detail += [["Delivery fee", "", rp(o["fee"])], ["Service fee", "", rp(S.SERVICE_FEE)],
                   ["TOTAL", "", rp(total)]]
        pdf.grid(["Item", "Unit price", "Amount"], detail, [150, 50, 73], size=8)
        lines = []
        courier = o.get("courier")
        lines.append(f"Courier: {n[courier]} ({courier})" if courier else "Courier: -")
        if "cancel_reason" in o:
            lines.append(f"Cancellation reason: {o['cancel_reason']}")
        for p in payments_of(o):
            lines.append(f"Payment {p['id']}: {rp(p['amount'])} {o['method']} {p['status']} ({rel(p['at'])})")
        for r in refunds_of(o):
            lines.append(f"Refund: {r['reason']} {rp(r['amount'])} {r['status']} ({rel(r['at'])})")
        if "evidence" in o:
            ev = o["evidence"]
            dist = f"{ev['distance']} m from the address" if ev["distance"] is not None else "no GPS distance"
            lines.append(f"Delivery evidence: photo {'yes' if ev['photo'] else 'no'}, {dist}, recipient confirmed "
                         f"{'yes' if ev['confirmed'] else 'no'}. Courier note: {ev['note'] or '-'}")
        events = o.get("events") or []
        if events:
            lines.append("Timeline: " + " | ".join(f"{rel(m)} {e}" for m, e, _ in events))
        for line in lines:
            pdf.para(line, size=8.5, h=4.6)
        pdf.ln(3)

    pdf.heading("3. Payments")
    rows = [[p["id"], o["id"], n[o["customer"]], rp(p["amount"]), o["method"], p["status"], rel(p["at"])]
            for o in all_orders() for p in payments_of(o)]
    pdf.grid(["Payment", "Order", "Customer", "Amount", "Method", "Status", "When"], rows, [32, 26, 40, 26, 34, 70, 45])

    pdf.heading("4. Refunds already in the database")
    rows = [[o["id"], n[o["customer"]], r["reason"], rp(r["amount"]), r["status"], rel(r["at"])]
            for o in all_orders() for r in refunds_of(o)]
    pdf.grid(["Order", "Customer", "Reason", "Amount", "Status", "When"], rows, [30, 45, 45, 30, 50, 73])
    pdf.note("Refunds created while you test (by the AI or an agent) are added on top of these.")

    pdf.heading("5. Vouchers")
    rows = []
    for v, pack in [(v, "base") for v in D.VOUCHERS] + [(v, "sample") for v in S.VOUCHERS]:
        value = f"{v['discount_value']}%" if v["discount_type"] == "PERCENT" else rp(v["discount_value"])
        rules = []
        if v.get("new_user_only"):
            rules.append("first order only")
        if v.get("merchant_ids"):
            rules.append("merchants " + ", ".join(v["merchant_ids"]))
        if v.get("payment_methods"):
            rules.append("pay with " + ", ".join(v["payment_methods"]))
        if v.get("total_quota") is not None and v.get("used_count", 0) >= v["total_quota"]:
            rules.append("quota used up")
        validity = f"expired {v['days_valid'] * -1} days ago" if v["days_valid"] < 0 else f"{v['days_valid']} days left"
        rows.append([v["code"], v["title"], v["discount_type"], value, rp(v.get("max_discount")), rp(v["min_spend"]),
                     validity, "; ".join(rules) or "-", pack])
    pdf.grid(["Code", "Title", "Type", "Value", "Max", "Min spend", "Validity", "Conditions", "Pack"], rows,
             [26, 60, 26, 18, 18, 20, 30, 55, 20], size=8)
    n = names()
    rows = [[n[c], code, rp(sub), n[m], method, status, reason or "-", rel(-mins)]
            for c, code, sub, m, method, status, reason, mins in D.VOUCHER_ATTEMPTS + S.VOUCHER_ATTEMPTS]
    pdf.grid(["Customer", "Voucher", "Cart subtotal", "Merchant", "Payment", "Result", "Failed condition", "When"],
             rows, [34, 30, 26, 44, 26, 26, 34, 33], size=8)

    pdf.heading("6. Merchants and couriers")
    pdf.grid(["ID", "Merchant", "City", "Phone", "Rating", "Pack"],
             [[m["id"], m["name"], m["city"], m["phone"], m["rating"], "base"] for m in D.MERCHANTS]
             + [[m["id"], m["name"], m["city"], m["phone"], m["rating"], "sample"] for m in S.MERCHANTS],
             [20, 80, 40, 50, 30, 53], size=8)
    pdf.grid(["ID", "Courier", "Phone", "Vehicle", "Plate", "Pack"],
             [[c["id"], c["name"], c["phone"], c["vehicle"], c["plate"], "base"] for c in D.COURIERS]
             + [[c["id"], c["name"], c["phone"], c["vehicle"], c["plate"], "sample"] for c in S.COURIERS],
             [20, 60, 50, 50, 40, 53], size=8)
    pdf.output(str(path))


# ------------------------------------------------------------------------------------------------
# 3. CRM
# ------------------------------------------------------------------------------------------------
def build_crm(path: Path) -> None:
    n = names()
    pdf = Sheet("Dummy CRM data")
    pdf.cover("Dummy CRM Data",
              "Accounts, customer profiles, case history and chat transcripts written by the base seed and the "
              "sample pack. The CRM screens (/api/crm/*) show these records.",
              "DUMMY DATA - fictional people. Reference only; do not upload this file to the knowledge base.")

    pdf.heading("1. Staff accounts (password Demo123!)")
    pdf.grid(["E-mail", "Name", "Role", "Permissions in short"],
             [[u["email"], u["name"], u["role"], STAFF_NOTES.get(u["role"], u["note"])]
              for u in D.DEMO_USERS if u["role"] != "CUSTOMER"], [60, 50, 65, 98])

    pdf.heading("2. Customers (password Demo123!)")
    pdf.grid(["ID", "Name", "E-mail (login)", "Phone", "Tier", "City", "Lang", "Member for", "Account", "Pack"],
             [[c["id"], c["name"], c["email"], c["phone"], c["tier"], c["city"], c["language"], f"{c['age_days']} days",
               c.get("account_status", "ACTIVE"), c["pack"]] for c in all_customers()],
             [20, 32, 40, 28, 22, 24, 12, 22, 30, 16], size=8)

    pdf.heading("3. Customer profiles")
    orders = all_orders()
    base_cases = [c | {"reference": "(random)", "pack": "base"} for c in D.PRIOR_CASES]
    sample_cases = [c | {"pack": "sample"} for c in S.CASES]
    for c in all_customers():
        mine = [o for o in orders if o["customer"] == c["id"]]
        refunds = [(o["id"], r) for o in mine for r in refunds_of(o)]
        cases = [x for x in base_cases + sample_cases if x["customer"] == c["id"]]
        attempts = [a for a in D.VOUCHER_ATTEMPTS + S.VOUCHER_ATTEMPTS if a[0] == c["id"]]
        comps = [x for x in S.COMPENSATIONS if x["customer"] == c["id"]]
        pdf.keep_with_next(38)
        pdf.para(f"{c['name']} ({c['id']}) - {c['tier']}, {c['city']}, {c.get('account_status', 'ACTIVE')}",
                 size=10.5, style="B")
        pdf.para(f"Address: {c['address']}. Scenario focus: {c['note']}", size=8.5, color=MUTED, h=4.6)
        lines = [
            f"Orders ({len(mine)}): " + (", ".join(f"{o['id']} {o['status']} {rp(S.order_totals(o)[1])}" for o in mine)
                                         or "none yet"),
            "Refunds: " + ("; ".join(f"{oid} {r['reason']} {rp(r['amount'])} {r['status']}" for oid, r in refunds)
                           or "none"),
            "Cases: " + ("; ".join(f"{x['reference']} {x['queue']}/{x['priority']} {x['status']}" for x in cases)
                         or "none"),
            "Voucher attempts: " + ("; ".join(f"{a[1]} {a[5]}{' (' + a[6] + ')' if a[6] else ''}" for a in attempts)
                                    or "none"),
        ]
        if comps:
            lines.append("Compensation: " + "; ".join(f"{rp(x['amount'])} {x['days_ago']} days ago - {x['reason']}"
                                                      for x in comps))
        for line in lines:
            pdf.para("- " + line, size=8.5, h=4.6)
        pdf.ln(2.5)

    pdf.heading("4. Cases")
    sla = {"urgent": "15 min", "high": "60 min", "medium": "4 h", "low": "24 h"}
    rows = [["(random)", n[x["customer"]], x["order"] or "-", x["queue"], x["priority"], x["status"],
             f"{x['days_ago']} days ago", sla[x["priority"]], "-", x["issue"]] for x in D.PRIOR_CASES]
    rows += [[x["reference"], n[x["customer"]], x["order"] or "-", x["queue"], x["priority"], x["status"],
              rel(-x["minutes_ago"]), sla[x["priority"]], x.get("assigned", "-").split("@")[0], x["issue"]]
             for x in S.CASES]
    pdf.grid(["Reference", "Customer", "Order", "Queue", "Priority", "Status", "Opened", "SLA", "Agent", "Issue"],
             rows, [22, 28, 20, 24, 16, 26, 22, 14, 16, 85], size=7.5)
    pdf.note("SLA targets by priority come from app/config.py (urgent 15 min, high 60 min, medium 4 h, low 24 h). "
             "CS-SMP001 is already past its SLA when loaded. Base-seed case references are generated at random.")

    pdf.heading("5. Chat transcripts of the sample cases")
    for x in S.CASES:
        agent = x.get("assigned", "").split("@")[0] or "-"
        pdf.keep_with_next(40)
        pdf.para(f"{x['reference']} - {n[x['customer']]} - conversation {x['conversation_status']} - agent {agent}",
                 size=10, style="B")
        rows = [[rel(m), role, text] for m, role, text in x["messages"]]
        pdf.grid(["When", "From", "Message"], rows, [24, 18, 231], size=8)
        if x.get("note"):
            pdf.para(f"Internal case note: {x['note']}", size=8.5, color=MUTED, h=4.6)
        if x.get("risk"):
            pdf.para(f"Risk context (staff with risk:view only): level {x['risk']['level']}, signals "
                     f"{', '.join(x['risk']['signals'])}", size=8.5, color=MUTED, h=4.6)
        pdf.ln(3)
    pdf.output(str(path))


BUILDERS = {"panduan-uji-coba": build_playbook, "data-transaksi": build_transactions, "data-crm": build_crm}


def build_data_docs(out_dir: Path, only: set[str] | None = None) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, build in BUILDERS.items():
        if only and name not in only:
            continue
        path = out_dir / f"{name}.pdf"
        build(path)
        print(f"ok    {path.relative_to(out_dir.parent.parent)} ({path.stat().st_size // 1024} KB)")
