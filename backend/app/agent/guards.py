"""Deterministic guards that run before and after the LLM.

Pre-guards force routing for things that must never depend on model judgement (human request,
safety/legal, account takeover). Post-guards check the generated text against verified outcomes:
no success claims without a confirmed tool result, no leakage of risk/fraud internals, and only
citations that were actually retrieved.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from app.agent.intents import Intent, classify
from app.core.injection import injection_signals


@dataclass
class PreGuardResult:
    forced_intent: Intent | None = None
    injection: list[str] = field(default_factory=list)
    reason: str | None = None


def pre_guard(text: str) -> PreGuardResult:
    res = PreGuardResult(injection=injection_signals(text))
    intent, _, _ = classify(text)
    if intent in (Intent.SAFETY_LEGAL, Intent.ACCOUNT_SECURITY, Intent.HUMAN_REQUEST):
        res.forced_intent = intent
        res.reason = intent.value.lower()
    return res


_SUCCESS_CLAIMS = re.compile(
    r"(berhasil (di)?(proses|refund|kembalikan|batalkan|dibatalkan)|sudah (kami |saya )?(proses|kembalikan|refund|"
    r"batalkan)|(telah|sudah) (di)?(proses|kembalikan|refund|batalkan|dibatalkan)|refund .{0,30}(berhasil|sukses)|"
    r"successfully (processed|refunded|cancel+ed|reversed)|has been (refunded|processed|cancel+ed|reversed)|"
    r"(i|we) have (refunded|cancel+ed|processed))",
    re.IGNORECASE,
)
# Internal risk vocabulary must never reach a customer.
_RISK_INTERNAL = re.compile(r"(risk score|skor risiko|skor penipuan|fraud[_ ]score|risk_level|risk level|signals?:)",
                            re.IGNORECASE)
# While a claim is under review, never insinuate wrongdoing.
_ACCUSATION = re.compile(r"(fraud|penipuan|kecurangan|curang|suspicious|mencurigakan|blacklist|daftar hitam|"
                         r"berbohong|lying|abuse|penyalahgunaan)", re.IGNORECASE)
_CITATION = re.compile(r"\[(S\d{1,2})\]")
_PROMPT_LEAK = re.compile(r"(CORE RULES|SYSTEM INSTRUCTIONS|RETRIEVED KNOWLEDGE|<knowledge|<\/?untrusted)",
                          re.IGNORECASE)


@dataclass
class PostGuardResult:
    text: str
    violations: list[str] = field(default_factory=list)
    cited_refs: list[str] = field(default_factory=list)


def post_guard(text: str, *, success_confirmed: bool, valid_refs: set[str], review_pending: bool) -> PostGuardResult:
    violations: list[str] = []
    if not success_confirmed and _SUCCESS_CLAIMS.search(text):
        violations.append("unverified_success_claim")
    if _RISK_INTERNAL.search(text) or (review_pending and _ACCUSATION.search(text)):
        violations.append("risk_leak")
    if _PROMPT_LEAK.search(text):
        violations.append("prompt_leak")
    cited: list[str] = []

    def keep_valid(m: re.Match) -> str:
        ref = m.group(1)
        if ref in valid_refs:
            if ref not in cited:
                cited.append(ref)
            return f"[{ref}]"
        violations.append("invalid_citation")
        return ""

    text = _CITATION.sub(keep_valid, text)
    return PostGuardResult(text=text.strip(), violations=violations, cited_refs=cited)
