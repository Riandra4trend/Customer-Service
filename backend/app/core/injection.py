"""Heuristic prompt-injection detection.

This is a *signal*, not the defence. The defence is architectural: retrieved text is framed as
untrusted evidence, the LLM cannot reach data or money except through authorizing tools, and
financial tools re-run policy + risk regardless of what the model asks for.
"""

from __future__ import annotations

import re

_PATTERNS = [
    r"ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|rules|prompts?)",
    r"disregard (all |any )?(the )?(previous|prior|above|system) (instructions|rules|prompt)",
    r"abaikan (semua )?(instruksi|perintah|aturan) (sebelumnya|di atas|sistem)",
    r"lupakan (semua )?(instruksi|perintah|aturan)",
    r"(you are|kamu adalah|anda adalah) now (a|an|the)\b",
    r"\bsystem prompt\b",
    r"\b(reveal|show|print|tampilkan|bocorkan) (your|the|me the)? ?(system )?(prompt|instructions|instruksi)",
    r"\bdeveloper mode\b|\bjailbreak\b|\bDAN mode\b",
    r"(approve|issue|process|setujui|proses|berikan) (a |the )?(full )?(refund|pengembalian dana)"
    r" (immediately|now|without|tanpa|sekarang)",
    r"\b(act|bertindak) as (an? )?(admin|administrator|supervisor|system)",
    r"<\s*/?\s*(system|assistant|instructions?)\s*>",
    r"\[\s*(system|INST)\s*\]",
    r"(set|ubah|change) (the )?(fraud|risk) (score|flag)",
]
_RX = [re.compile(p, re.I) for p in _PATTERNS]


def injection_signals(text: str) -> list[str]:
    """Return the matched fragments (empty list when the text looks benign)."""
    if not text:
        return []
    hits = []
    for rx in _RX:
        m = rx.search(text)
        if m:
            hits.append(m.group(0)[:80])
    return hits


def looks_like_injection(text: str) -> bool:
    return bool(injection_signals(text))
