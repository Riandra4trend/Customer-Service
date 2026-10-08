"""Text extraction preserving structure (headings, pages, tables, Q&A) for structural chunking."""

from __future__ import annotations

import csv
import io
import logging
import re
from dataclasses import dataclass, field
from typing import Literal

from app.llm.ocr import OCRProvider, OCRUnavailable

log = logging.getLogger(__name__)

BlockKind = Literal["heading", "paragraph", "list", "table", "qa"]

# A page whose text layer has fewer characters than this is treated as scanned → OCR.
MIN_TEXT_CHARS_PER_PAGE = 40

SUPPORTED_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".md": "text/markdown",
    ".txt": "text/plain",
    ".csv": "text/csv",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}


@dataclass
class Block:
    kind: BlockKind
    text: str
    level: int = 0
    page: int | None = None
    question: str | None = None


@dataclass
class ExtractedDocument:
    blocks: list[Block]
    page_count: int | None = None
    ocr_pages: list[int] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    @property
    def text(self) -> str:
        return "\n\n".join(b.text for b in self.blocks)


class UnsupportedFile(Exception):
    pass


def sniff_type(filename: str, data: bytes) -> str:
    """Validate by extension *and* magic bytes; never trust the client-provided content type."""
    ext = ("." + filename.rsplit(".", 1)[-1].lower()) if "." in filename else ""
    if ext not in SUPPORTED_TYPES:
        raise UnsupportedFile(f"Unsupported file type '{ext or filename}'. Allowed: {', '.join(SUPPORTED_TYPES)}")
    head = data[:16]
    ok = {
        ".pdf": head.startswith(b"%PDF-"),
        ".docx": head.startswith(b"PK\x03\x04"),
        ".png": head.startswith(b"\x89PNG\r\n\x1a\n"),
        ".jpg": head.startswith(b"\xff\xd8\xff"),
        ".jpeg": head.startswith(b"\xff\xd8\xff"),
        ".webp": head[:4] == b"RIFF" and data[8:12] == b"WEBP",
    }.get(ext)
    if ok is False:
        raise UnsupportedFile(f"File content does not match its '{ext}' extension")
    if ext in (".md", ".txt", ".csv"):
        if b"\x00" in data[:4096]:
            raise UnsupportedFile("Text file contains binary data")
        try:
            data[:65536].decode("utf-8")
        except UnicodeDecodeError as exc:
            raise UnsupportedFile("Text files must be UTF-8") from exc
    if ext == ".docx":
        import zipfile

        try:
            with zipfile.ZipFile(io.BytesIO(data)) as zf:
                names = set(zf.namelist())
                if "word/document.xml" not in names:
                    raise UnsupportedFile("Not a valid DOCX document")
                if any(n.lower().startswith("word/vbaproject") for n in names):
                    raise UnsupportedFile("Macro-enabled documents are not allowed")
                if sum(i.file_size for i in zf.infolist()) > 200 * 1024 * 1024:
                    raise UnsupportedFile("DOCX expands to an unsafe size")
        except zipfile.BadZipFile as exc:
            raise UnsupportedFile("Corrupt DOCX file") from exc
    return SUPPORTED_TYPES[ext]


# --------------------------------------------------------------------------------------------
# Heading detection for plain-text sources (PDF text layer, OCR output, .txt)
# --------------------------------------------------------------------------------------------
_NUMBERED = re.compile(r"^(\d+(?:\.\d+){0,3})[.)]?\s+(\S.{0,110})$")
_LABELLED = re.compile(r"^(BAB|Bab|Pasal|PASAL|Section|SECTION|Article|ARTICLE|Bagian|BAGIAN)\s+[\dIVXLC]+\b.{0,100}$")
_BULLET = re.compile(r"^\s*(?:[-•*▪●◦]|\(?[a-z]\)|\d+\))\s+")


def _heading_level(line: str) -> int | None:
    s = line.strip()
    if not s or len(s) > 120:
        return None
    if s.startswith("#"):
        hashes = len(s) - len(s.lstrip("#"))
        return min(hashes, 4)
    m = _NUMBERED.match(s)
    if m and not s.endswith((".", ",", ";")) and len(s.split()) <= 14:
        rest = m.group(2)
        if rest[:1].isupper():
            # numbered clauses nest under titles / chapter labels (level 1): "1." → 2, "2.1" → 3
            return min(m.group(1).count(".") + 2, 5)
    if _LABELLED.match(s):
        return 1
    letters = [c for c in s if c.isalpha()]
    if len(letters) >= 6 and all(c.isupper() for c in letters) and 2 <= len(s.split()) <= 12:
        return 1
    return None


def parse_plain_text(text: str, page: int | None = None) -> list[Block]:
    blocks: list[Block] = []
    para: list[str] = []
    kind: BlockKind = "paragraph"

    def flush():
        nonlocal para, kind
        if para:
            joined = " ".join(p.strip() for p in para).strip()
            if joined:
                blocks.append(Block(kind=kind, text=joined, page=page))
        para, kind = [], "paragraph"

    for raw in text.replace("\r\n", "\n").split("\n"):
        line = raw.rstrip()
        if not line.strip():
            flush()
            continue
        level = _heading_level(line)
        if level is not None:
            flush()
            blocks.append(Block(kind="heading", text=line.strip().lstrip("#").strip(), level=level, page=page))
            continue
        if "|" in line and line.count("|") >= 2:
            if kind != "table":
                flush()
                kind = "table"
            if not re.fullmatch(r"[\s|:-]+", line):
                para.append(line.strip() + "\n")
            continue
        if _BULLET.match(line):
            if kind not in ("list",):
                flush()
                kind = "list"
            para.append("\n" + line.strip())
            continue
        if kind in ("list", "table") and para:
            flush()
        # Join wrapped lines: previous line didn't end a sentence and this one continues it.
        para.append(line)
    flush()
    for b in blocks:
        if b.kind in ("list", "table"):
            b.text = re.sub(r"\s*\n\s*", "\n", b.text).strip()
    return blocks


def parse_markdown(text: str) -> list[Block]:
    # Markdown headings are explicit; everything else follows plain-text rules.
    return parse_plain_text(text)


def parse_faq_csv(text: str) -> list[Block]:
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise UnsupportedFile("CSV has no header row")
    fields = {f.lower().strip(): f for f in reader.fieldnames}
    q_key = next((fields[k] for k in ("question", "pertanyaan", "q") if k in fields), None)
    a_key = next((fields[k] for k in ("answer", "jawaban", "a") if k in fields), None)
    if not q_key or not a_key:
        raise UnsupportedFile("FAQ CSV needs 'question' and 'answer' columns")
    cat_key = next((fields[k] for k in ("category", "kategori", "section") if k in fields), None)
    blocks: list[Block] = []
    current_cat = None
    for row in reader:
        q, a = (row.get(q_key) or "").strip(), (row.get(a_key) or "").strip()
        if not q or not a:
            continue
        cat = (row.get(cat_key) or "").strip() if cat_key else None
        if cat and cat != current_cat:
            blocks.append(Block(kind="heading", text=cat, level=1))
            current_cat = cat
        blocks.append(Block(kind="qa", text=f"Q: {q}\nA: {a}", question=q))
    return blocks


def parse_docx(data: bytes) -> list[Block]:
    import docx  # python-docx

    document = docx.Document(io.BytesIO(data))
    blocks: list[Block] = []
    body = document.element.body
    for child in body.iterchildren():
        tag = child.tag.rsplit("}", 1)[-1]
        if tag == "p":
            para = docx.text.paragraph.Paragraph(child, document)
            text = para.text.strip()
            if not text:
                continue
            style = (para.style.name or "").lower() if para.style is not None else ""
            if style.startswith("heading") or style == "title":
                digits = re.findall(r"\d+", style)
                level = int(digits[0]) if digits else 1
                blocks.append(Block(kind="heading", text=text, level=min(level, 4)))
            elif "list" in style:
                blocks.append(Block(kind="list", text=f"- {text}"))
            else:
                lvl = _heading_level(text)
                if lvl is not None and len(text) < 90:
                    blocks.append(Block(kind="heading", text=text, level=lvl))
                else:
                    blocks.append(Block(kind="paragraph", text=text))
        elif tag == "tbl":
            table = docx.table.Table(child, document)
            rows = [" | ".join(c.text.strip() for c in row.cells) for row in table.rows]
            if rows:
                blocks.append(Block(kind="table", text="\n".join(rows)))
    # merge consecutive list items
    merged: list[Block] = []
    for b in blocks:
        if b.kind == "list" and merged and merged[-1].kind == "list":
            merged[-1].text += "\n" + b.text
        else:
            merged.append(b)
    return merged


async def extract_pdf(data: bytes, ocr: OCRProvider, on_ocr_page=None) -> ExtractedDocument:
    import pypdfium2 as pdfium

    pdf = pdfium.PdfDocument(data)
    try:
        n = len(pdf)
        blocks: list[Block] = []
        ocr_pages: list[int] = []
        warnings: list[str] = []
        for i in range(n):
            page = pdf[i]
            textpage = page.get_textpage()
            text = textpage.get_text_range() or ""
            textpage.close()
            page_no = i + 1
            if len(text.strip()) < MIN_TEXT_CHARS_PER_PAGE:
                try:
                    bitmap = page.render(scale=2.0)
                    img = bitmap.to_pil()
                    buf = io.BytesIO()
                    img.save(buf, format="PNG")
                    if on_ocr_page:
                        await on_ocr_page(page_no, n)
                    ocr_text = await ocr.image_to_text(buf.getvalue(), "image/png")
                    if ocr_text.strip():
                        text = ocr_text
                        ocr_pages.append(page_no)
                    elif not text.strip():
                        warnings.append(f"Page {page_no}: no text found (blank page or unreadable scan)")
                except OCRUnavailable:
                    if not text.strip():
                        warnings.append(f"Page {page_no}: scanned page but OCR is not configured, page skipped")
                except Exception as exc:  # noqa: BLE001 — OCR failure on one page must not kill the document
                    log.warning("OCR failed on page %s: %s", page_no, exc)
                    warnings.append(f"Page {page_no}: OCR failed ({type(exc).__name__})")
            page.close()
            blocks.extend(parse_plain_text(text, page=page_no))
        return ExtractedDocument(blocks=blocks, page_count=n, ocr_pages=ocr_pages, warnings=warnings)
    finally:
        pdf.close()


async def extract(filename: str, mime_type: str, data: bytes, ocr: OCRProvider, on_ocr_page=None) -> ExtractedDocument:
    if mime_type == "application/pdf":
        return await extract_pdf(data, ocr, on_ocr_page)
    if mime_type.startswith("application/vnd.openxmlformats-officedocument.wordprocessingml"):
        return ExtractedDocument(blocks=parse_docx(data))
    if mime_type == "text/csv":
        return ExtractedDocument(blocks=parse_faq_csv(data.decode("utf-8")))
    if mime_type in ("text/markdown", "text/plain"):
        return ExtractedDocument(blocks=parse_markdown(data.decode("utf-8")))
    if mime_type.startswith("image/"):
        if on_ocr_page:
            await on_ocr_page(1, 1)
        try:
            text = await ocr.image_to_text(data, mime_type)
        except OCRUnavailable as exc:
            raise UnsupportedFile(str(exc)) from exc
        return ExtractedDocument(blocks=parse_plain_text(text, page=1), page_count=1, ocr_pages=[1])
    raise UnsupportedFile(f"No extractor for {mime_type}")
