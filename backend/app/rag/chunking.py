"""Structural chunking: chunks follow the document's heading tree, never cut mid-sentence.

Each chunk keeps its heading, full section path and page span so answers can cite
"Refund Policy v3.1 · 2.1 Refund Eligibility · p. 2".
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.rag.extract import Block
from app.rag.text import estimate_tokens

_SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(])")


@dataclass
class Chunk:
    text: str
    heading: str | None
    section_path: str | None
    page_start: int | None
    page_end: int | None
    token_count: int
    kind: str = "section"


def _split_sentences(text: str) -> list[str]:
    parts = [p.strip() for p in _SENTENCE.split(text) if p.strip()]
    return parts or [text]


def _split_long(text: str, target: int) -> list[str]:
    """Split one oversized block on sentence boundaries (lines for lists/tables)."""
    units = text.split("\n") if "\n" in text else _split_sentences(text)
    pieces, cur, cur_tok = [], [], 0
    for u in units:
        t = estimate_tokens(u)
        if cur and cur_tok + t > target:
            pieces.append(("\n" if "\n" in text else " ").join(cur))
            # one-unit overlap keeps continuity between pieces of the same section
            cur, cur_tok = [cur[-1]], estimate_tokens(cur[-1])
        cur.append(u)
        cur_tok += t
    if cur:
        pieces.append(("\n" if "\n" in text else " ").join(cur))
    return pieces


def chunk_blocks(blocks: list[Block], *, target_tokens: int = 380, max_tokens: int = 600) -> list[Chunk]:
    chunks: list[Chunk] = []
    stack: list[tuple[int, str]] = []  # (level, heading)
    buf: list[Block] = []

    def section_path() -> str | None:
        return " > ".join(h for _, h in stack) or None

    def current_heading() -> str | None:
        return stack[-1][1] if stack else None

    def emit(text: str, pages: list[int], kind: str = "section", heading: str | None = None) -> None:
        text = text.strip()
        if not text:
            return
        chunks.append(Chunk(
            text=text,
            heading=heading if heading is not None else current_heading(),
            section_path=section_path(),
            page_start=min(pages) if pages else None,
            page_end=max(pages) if pages else None,
            token_count=estimate_tokens(text),
            kind=kind,
        ))

    def flush() -> None:
        nonlocal buf
        if not buf:
            return
        pages = [b.page for b in buf if b.page is not None]
        text = "\n\n".join(b.text for b in buf)
        if estimate_tokens(text) <= max_tokens:
            emit(text, pages)
        else:
            for piece in _split_long(text.replace("\n\n", "\n") if len(buf) > 1 else text, target_tokens):
                emit(piece, pages)
        buf = []

    for block in blocks:
        if block.kind == "heading":
            flush()
            while stack and stack[-1][0] >= block.level:
                stack.pop()
            stack.append((block.level or 1, block.text.strip()[:250]))
            continue
        if block.kind == "qa":
            flush()
            emit(block.text, [block.page] if block.page else [], kind="qa", heading=block.question)
            continue
        size = sum(estimate_tokens(b.text) for b in buf)
        if buf and size + estimate_tokens(block.text) > target_tokens:
            flush()
        buf.append(block)
    flush()

    # Merge tiny trailing fragments into the previous chunk of the same section.
    merged: list[Chunk] = []
    for c in chunks:
        if (merged and c.kind == "section" and merged[-1].kind == "section" and c.token_count < 30
                and merged[-1].section_path == c.section_path
                and merged[-1].token_count + c.token_count <= max_tokens):
            prev = merged[-1]
            prev.text = f"{prev.text}\n\n{c.text}"
            prev.token_count += c.token_count
            prev.page_end = c.page_end or prev.page_end
        else:
            merged.append(c)
    return merged
