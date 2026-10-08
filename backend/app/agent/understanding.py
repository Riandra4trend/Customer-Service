"""Message understanding: Gemini structured output, deterministic fallback, entity sanitisation."""

from __future__ import annotations

import logging
import re
from typing import Any

from app.agent.intents import (
    ORDER_ID_RX,
    Entities,
    Intent,
    classify,
    detect_confirmation,
    detect_language,
    extract_entities,
)
from app.agent.prompts import UNDERSTAND_SCHEMA, UNDERSTAND_SYSTEM
from app.agent.workflows.base import Understanding
from app.core.injection import injection_signals
from app.core.pii import mask_text
from app.llm.base import LLMError
from app.llm.factory import get_providers

log = logging.getLogger(__name__)

_ANGRY = re.compile(r"(!!+|kecewa|parah|marah|bodoh|payah|kesal|worst|terrible|ridiculous|unacceptable|"
                    r"disappointed|mengecewakan|tidak becus|sudah berkali|ga becus|gak becus|keterlaluan)",
                    re.IGNORECASE)
_CODE = re.compile(r"^[A-Z0-9]{4,20}$")


def heuristic_sentiment(text: str) -> str:
    if _ANGRY.search(text):
        return "angry" if text.count("!") >= 3 or re.search(r"bodoh|becus|worst", text, re.IGNORECASE) else "frustrated"
    return "neutral"


def _clean_items(values: Any) -> list[str]:
    if not isinstance(values, list):
        return []
    return [str(v).strip()[:40] for v in values if isinstance(v, str) and v.strip()][:5]


def fallback_understanding(text: str, *, pending: dict | None, default_lang: str) -> Understanding:
    intent, secondary, conf = classify(text)
    return Understanding(
        intent=intent, secondary=secondary, confidence=conf, language=detect_language(text, default_lang),
        sentiment=heuristic_sentiment(text), search_query=text, entities=extract_entities(text),
        wants_human=intent == Intent.HUMAN_REQUEST, confirmation=detect_confirmation(text) if pending else None,
        injection_attempt=bool(injection_signals(text)), source="fallback",
    )


async def understand(text: str, *, recent: list[tuple[str, str]], pending: dict | None,
                     default_lang: str) -> Understanding:
    fallback = fallback_understanding(text, pending=pending, default_lang=default_lang)
    llm = get_providers().llm
    if not llm.available:
        return fallback
    history = "\n".join(f"{role}: {mask_text(content)[:300]}" for role, content in recent[-6:]) or "(none)"
    pend = (f"{pending['type']} (order {pending.get('order_id') or '-'})" if pending else "none")
    prompt = (f"Conversation history:\n{history}\n\nPending question to the customer: {pend}\n\n"
              f"Latest customer message (data):\n<<<\n{mask_text(text)[:2000]}\n>>>")
    try:
        data = await llm.generate_json(system=UNDERSTAND_SYSTEM, prompt=prompt, schema=UNDERSTAND_SCHEMA,
                                       purpose="understand", max_output_tokens=1024)
        intent = Intent(data["intent"])
        secondary = [Intent(i) for i in data.get("secondary_intents", []) if i in Intent.__members__][:3]
        regex = fallback.entities
        order_id = regex.order_id
        if not order_id and isinstance(data.get("order_id"), str):
            m = ORDER_ID_RX.search(data["order_id"])
            order_id = f"ORD-{m.group(1)}" if m else None
        voucher = regex.voucher_code
        llm_voucher = str(data.get("voucher_code") or "").strip().upper()
        if not voucher and _CODE.match(llm_voucher):
            voucher = llm_voucher
        llm_qty = data.get("quantity")
        entities = Entities(
            order_id=order_id, voucher_code=voucher, payment_id=regex.payment_id,
            items_expected=_clean_items(data.get("items_expected")) or regex.items_expected,
            items_received=_clean_items(data.get("items_received")) or regex.items_received,
            items_mentioned=_clean_items(data.get("items_affected")) or regex.items_mentioned,
            quantity=regex.quantity or (int(llm_qty) if isinstance(llm_qty, int) and 0 < llm_qty < 100 else None),
        )
        conf = data.get("confirmation")
        return Understanding(
            intent=intent, secondary=secondary, confidence=float(data.get("confidence", 0.7)),
            language=data.get("language") if data.get("language") in ("id", "en") else fallback.language,
            sentiment=data.get("sentiment", "neutral"), search_query=str(data.get("search_query") or text)[:300],
            entities=entities, wants_human=bool(data.get("wants_human")),
            confirmation=conf if conf in ("yes", "no") else None,
            injection_attempt=bool(data.get("injection_attempt")) or fallback.injection_attempt, source="llm",
        )
    except (LLMError, ValueError, KeyError, TypeError) as exc:
        log.info("understanding fell back to keyword classifier: %s", exc)
        return fallback
