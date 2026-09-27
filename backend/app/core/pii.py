"""PII detection and masking for logs, LLM context and under-privileged staff views."""

from __future__ import annotations

import re
from typing import Any

_EMAIL = re.compile(r"\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b")
_PHONE = re.compile(r"(?<!\d)(\+?62|0)8\d{1,2}[\s-]?\d{3,4}[\s-]?\d{3,5}(?!\d)")
_CARD = re.compile(r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)")
_NIK = re.compile(r"(?<!\d)\d{16}(?!\d)")


def _luhn_ok(digits: str) -> bool:
    total, alt = 0, False
    for ch in reversed(digits):
        d = int(ch)
        if alt:
            d *= 2
            if d > 9:
                d -= 9
        total += d
        alt = not alt
    return total % 10 == 0


def mask_email(email: str | None) -> str | None:
    if not email or "@" not in email:
        return email
    local, domain = email.split("@", 1)
    return f"{local[:1]}***@{domain}"


def mask_phone(phone: str | None) -> str | None:
    if not phone:
        return phone
    digits = re.sub(r"\D", "", phone)
    if len(digits) < 6:
        return "***"
    return f"{phone[:4]}****{digits[-3:]}"


def redact_payment_cards(text: str) -> str:
    """Card numbers must never be stored (PCI). Applied to customer messages before persistence."""

    def repl(m: re.Match) -> str:
        digits = re.sub(r"\D", "", m.group(0))
        if 13 <= len(digits) <= 19 and _luhn_ok(digits):
            return f"[CARD •••• {digits[-4:]}]"
        return m.group(0)

    return _CARD.sub(repl, text)


def mask_text(text: str) -> str:
    """Mask emails, phone numbers, card numbers and national IDs inside free text."""
    if not text:
        return text
    text = redact_payment_cards(text)
    text = _EMAIL.sub(lambda m: f"{m.group(1)}***@{m.group(2)}", text)
    text = _PHONE.sub(lambda m: mask_phone(m.group(0)) or "***", text)
    text = _NIK.sub("[ID REDACTED]", text)
    return text


def mask_structure(value: Any, *, keys: frozenset[str] = frozenset({"email", "phone"})) -> Any:
    """Recursively mask known-PII keys and free-text strings (for audit/tool logs)."""
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            if k in keys and isinstance(v, str):
                out[k] = mask_email(v) if k == "email" else mask_phone(v)
            else:
                out[k] = mask_structure(v, keys=keys)
        return out
    if isinstance(value, list):
        return [mask_structure(v, keys=keys) for v in value]
    if isinstance(value, str):
        return mask_text(value)
    return value
