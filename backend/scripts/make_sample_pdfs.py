"""Builds the PDFs in ``sample-data/`` (knowledge, T&C, CMS test files and dummy data sheets).

Knowledge PDFs are rendered from the Markdown sources in ``sample-data/source/`` and then read back
through the real extractor (``app.rag.extract``) to check that every section heading is detected, so
the files chunk cleanly when they are uploaded. The data sheets are rendered from
``app.seed.data`` + ``app.seed.sample_data``, the same records the loader writes to the database.

Run: uv run python scripts/make_sample_pdfs.py                 # everything
     uv run python scripts/make_sample_pdfs.py --only sk-kompensasi,panduan-uji-coba
"""

from __future__ import annotations

import argparse
import asyncio
import io
import re
import sys
from dataclasses import dataclass
from pathlib import Path

from fpdf import FPDF

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
SAMPLE_DIR = BACKEND / "sample-data"
SOURCE_DIR = SAMPLE_DIR / "source"

# Markdown source → PDF. ``scan`` renders the pages as images only (no text layer) to exercise OCR.
MARKDOWN_DOCS = [
    ("knowledge", "panduan-akun-dan-keamanan", False),
    ("knowledge", "panduan-pesanan-dan-pengiriman", False),
    ("knowledge", "panduan-pembayaran-dan-saldo", False),
    ("knowledge", "sk-program-loyalitas", False),
    ("knowledge", "sk-layanan-customer-service", False),
    ("knowledge", "sk-kompensasi", False),
    ("knowledge", "panduan-kerja-agen-cs", False),
    ("cms-tests", "syarat-layanan-v4.1", False),
    ("cms-tests", "uji-injeksi-prompt", False),
    ("cms-tests", "scan-jadwal-libur-akhir-tahun", True),
]
DATA_DOCS = ["panduan-uji-coba", "data-transaksi", "data-crm"]

_ASCII = {"\u2013": "-", "\u2014": "-", "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"',
          "\u2026": "...", "\u2022": "-", "\u00a0": " ", "\u2192": "->", "\u2264": "<=", "\u2265": ">="}


def clean(text: str) -> str:
    """Core PDF fonts are latin-1 only; normalise typographic characters and fail loudly on the rest."""
    for k, v in _ASCII.items():
        text = text.replace(k, v)
    try:
        text.encode("latin-1")
    except UnicodeEncodeError as exc:
        raise SystemExit(f"non latin-1 character {text[exc.start:exc.end]!r} in: {text[:80]!r}") from exc
    return text


# ------------------------------------------------------------------------------------------------
# Markdown subset → blocks
# ------------------------------------------------------------------------------------------------
@dataclass
class MdBlock:
    kind: str  # title | h2 | h3 | meta | p | li
    text: str


_ITEM = re.compile(r"^(-|\d+\))\s+")


def parse_md(text: str) -> list[MdBlock]:
    blocks: list[MdBlock] = []
    para: list[str] = []

    def flush() -> None:
        if para:
            joined = " ".join(p.strip() for p in para)
            kind = "meta" if not any(b.kind in ("p", "h2", "h3", "li") for b in blocks) and \
                joined.startswith(("Versi", "Version", "Dokumen internal", "Dokumen uji")) else "p"
            blocks.append(MdBlock(kind, joined))
            para.clear()

    for raw in text.splitlines():
        line = raw.rstrip()
        if not line.strip():
            flush()
            continue
        if line.startswith("### "):
            flush()
            blocks.append(MdBlock("h3", line[4:].strip()))
        elif line.startswith("## "):
            flush()
            blocks.append(MdBlock("h2", line[3:].strip()))
        elif line.startswith("# "):
            flush()
            blocks.append(MdBlock("title", line[2:].strip()))
        elif _ITEM.match(line):
            flush()
            blocks.append(MdBlock("li", line.strip()))
        elif blocks and blocks[-1].kind == "li" and not para and raw.startswith("  "):
            blocks[-1].text += " " + line.strip()  # wrapped list item continuation
        else:
            para.append(line)
    flush()
    return blocks


# ------------------------------------------------------------------------------------------------
# Rendering
# ------------------------------------------------------------------------------------------------
INK, MUTED, ACCENT = (33, 37, 41), (108, 117, 125), (13, 110, 110)


class DocPDF(FPDF):
    def __init__(self, title: str, *, footer_text: str | None = None, orientation: str = "P") -> None:
        super().__init__(orientation=orientation, format="A4")
        self.footer_text = footer_text
        self.set_margins(20, 18, 20)
        self.set_auto_page_break(auto=True, margin=18)
        self.set_title(clean(title))
        self.set_author("Tim Customer Service (data dummy)")
        self.set_creator("scripts/make_sample_pdfs.py")

    def footer(self) -> None:  # knowledge PDFs have no footer: it would leak into extracted chunks
        if not self.footer_text:
            return
        self.set_y(-12)
        self.set_font("Helvetica", "", 8)
        self.set_text_color(*MUTED)
        self.cell(0, 5, clean(f"{self.footer_text}  |  Page {self.page_no()}/{{nb}}"), align="C")
        self.set_text_color(*INK)

    def keep_with_next(self, needed_mm: float) -> None:
        if self.get_y() + needed_mm > self.page_break_trigger:
            self.add_page()

    def para(self, text: str, size: float = 10.5, style: str = "", color=INK, h: float = 5.4) -> None:
        self.set_font("Helvetica", style, size)
        self.set_text_color(*color)
        self.multi_cell(0, h, clean(text), new_x="LMARGIN", new_y="NEXT")
        self.set_text_color(*INK)


def render_markdown(md: str) -> tuple[bytes, list[MdBlock]]:
    blocks = parse_md(md)
    title = next((b.text for b in blocks if b.kind == "title"), "Dokumen")
    pdf = DocPDF(title)
    pdf.add_page()
    for b in blocks:
        if b.kind == "title":
            pdf.para(b.text, size=18, style="B", color=ACCENT, h=8.5)
            pdf.ln(1)
        elif b.kind == "meta":
            pdf.para(b.text, size=9.5, style="I", color=MUTED, h=5)
            pdf.ln(3)
        elif b.kind == "h2":
            pdf.keep_with_next(24)
            pdf.ln(3)
            pdf.para(b.text, size=13, style="B", color=ACCENT, h=7)
            pdf.ln(1)
        elif b.kind == "h3":
            pdf.keep_with_next(20)
            pdf.ln(1.5)
            pdf.para(b.text, size=11.5, style="B", h=6)
            pdf.ln(0.5)
        elif b.kind == "li":  # hanging indent: marker, then the wrapped text in its own column
            marker, _, rest = b.text.partition(" ")
            pdf.set_font("Helvetica", "", 10.5)
            pdf.set_x(pdf.l_margin + 3)
            pdf.cell(6, 5.4, clean(marker))
            pdf.multi_cell(pdf.epw - 9, 5.4, clean(rest), align="L", new_x="LMARGIN", new_y="NEXT")
            pdf.ln(0.8)
        else:
            pdf.para(b.text)
            pdf.ln(2)
    return bytes(pdf.output()), blocks


def rasterize(pdf_bytes: bytes) -> bytes:
    """Re-encode every page as an image (a 'scanned' PDF with no text layer)."""
    import pypdfium2 as pdfium
    from PIL import ImageFilter

    src = pdfium.PdfDocument(pdf_bytes)
    out = FPDF(format="A4")
    out.set_title("Dokumen hasil pindai")
    try:
        for i in range(len(src)):
            img = src[i].render(scale=2.2).to_pil().convert("L").filter(ImageFilter.GaussianBlur(0.4))
            buf = io.BytesIO()
            img.save(buf, format="PNG", optimize=True)
            out.add_page()
            out.image(buf, x=0, y=0, w=out.w, h=out.h)
    finally:
        src.close()
    return bytes(out.output())


# ------------------------------------------------------------------------------------------------
# Self-check through the real ingestion extractor
# ------------------------------------------------------------------------------------------------
def check_extraction(name: str, pdf_bytes: bytes, blocks: list[MdBlock], *, scanned: bool) -> list[str]:
    from app.llm.ocr import NoOCR
    from app.rag.chunking import chunk_blocks
    from app.rag.extract import MIN_TEXT_CHARS_PER_PAGE, extract_pdf

    doc = asyncio.run(extract_pdf(pdf_bytes, NoOCR()))
    problems: list[str] = []
    if scanned:
        if any(b.kind != "heading" and b.text.strip() for b in doc.blocks):
            problems.append("scanned PDF still has a text layer")
        return problems
    expected = [(2 if b.kind == "h2" else 3, clean(b.text)) for b in blocks if b.kind in ("h2", "h3")]
    found = [(b.level, b.text) for b in doc.blocks if b.kind == "heading"]
    if found != expected:
        missing = [e for e in expected if e not in found]
        extra = [f for f in found if f not in expected]
        if missing:
            problems.append(f"headings not detected: {missing}")
        if extra:
            problems.append(f"body lines misread as headings: {extra}")
        if not missing and not extra:
            problems.append("heading order differs from the source")
    import pypdfium2 as pdfium

    pdf = pdfium.PdfDocument(pdf_bytes)
    for i in range(len(pdf)):
        tp = pdf[i].get_textpage()
        if len(tp.get_text_range().strip()) < MIN_TEXT_CHARS_PER_PAGE:
            problems.append(f"page {i + 1} has almost no text (would be sent to OCR)")
        tp.close()
    pdf.close()
    chunks = chunk_blocks(doc.blocks)
    if len(chunks) < 3:
        problems.append(f"only {len(chunks)} chunks")
    return problems


def build_markdown_docs(only: set[str] | None) -> bool:
    ok = True
    for folder, name, scanned in MARKDOWN_DOCS:
        if only and name not in only:
            continue
        src = SOURCE_DIR / f"{name}.md"
        if not src.exists():
            print(f"skip  {name}: {src.relative_to(BACKEND)} not found")
            continue
        data, blocks = render_markdown(src.read_text(encoding="utf-8"))
        if scanned:
            data = rasterize(data)
        problems = check_extraction(name, data, blocks, scanned=scanned)
        out = SAMPLE_DIR / folder / f"{name}.pdf"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(data)
        status = "FAIL" if problems else "ok  "
        print(f"{status}  {out.relative_to(BACKEND)} ({len(data) // 1024} KB)")
        for p in problems:
            print(f"      - {p}")
        ok = ok and not problems
    return ok


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", help="comma-separated document names (without .pdf)")
    args = parser.parse_args()
    only = {n.strip() for n in args.only.split(",")} if args.only else None
    ok = build_markdown_docs(only)
    if only is None or only & set(DATA_DOCS):
        # playbook + data sheets (Indonesian); every page is checked for a text layer
        from sample_data_sheets import build_data_docs

        ok = build_data_docs(SAMPLE_DIR / "data", only) and ok
    if not ok:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
