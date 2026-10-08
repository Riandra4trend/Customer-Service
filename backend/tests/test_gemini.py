"""GeminiProvider against fake google-genai responses, plus Gemini-driven end-to-end turns."""

from __future__ import annotations

import pytest
from google.genai import errors as genai_errors
from google.genai import types

from app.llm.base import ChatMessage, LLMError, LLMResponse, LLMTimeout, ToolResultMessage, ToolSpec, Usage
from app.llm.gemini import GeminiProvider
from app.llm.usage import start_tracking, stop_tracking
from app.models import AgentRun, Case, Refund

from .conftest import BUDI, db_rows, reply_of, tool_call


def _resp(parts: list[types.Part], prompt=120, out=30, thoughts=10, finish="STOP") -> types.GenerateContentResponse:
    return types.GenerateContentResponse(
        candidates=[types.Candidate(content=types.Content(role="model", parts=parts), finish_reason=finish)],
        usage_metadata=types.GenerateContentResponseUsageMetadata(
            prompt_token_count=prompt, candidates_token_count=out, thoughts_token_count=thoughts),
    )


class FakeModels:
    def __init__(self):
        self.response = None
        self.stream_chunks: list = []
        self.error: Exception | None = None
        self.last: dict | None = None

    async def generate_content(self, *, model, contents, config):
        self.last = {"model": model, "contents": contents, "config": config}
        if self.error:
            raise self.error
        return self.response

    async def generate_content_stream(self, *, model, contents, config):
        self.last = {"model": model, "contents": contents, "config": config}
        if self.error:
            raise self.error

        async def gen():
            for c in self.stream_chunks:
                yield c
        return gen()


@pytest.fixture
def gemini() -> tuple[GeminiProvider, FakeModels]:
    p = GeminiProvider(api_key="test", model="gemini-test", fast_model="gemini-test-lite", timeout_s=5)
    fake = FakeModels()

    class _Aio:
        models = fake

        async def aclose(self):
            return None

    p.client = type("C", (), {"aio": _Aio()})()
    return p, fake


async def test_function_calls_parsed_thoughts_skipped_usage_tracked(gemini):
    p, fake = gemini
    fake.response = _resp([
        types.Part(text="internal reasoning", thought=True),
        types.Part(function_call=types.FunctionCall(name="get_order_status", args={"order_id": "ORD-1"}, id="c1")),
    ])
    tracker, token = start_tracking()
    try:
        out = await p.generate(system="sys", messages=[ChatMessage(role="user", text="hi")],
                               tools=[ToolSpec("get_order_status", "d", {"type": "object", "properties": {}})],
                               purpose="agent_loop")
    finally:
        stop_tracking(token)
    assert out.text == "" and out.tool_calls[0].name == "get_order_status"
    assert out.tool_calls[0].args == {"order_id": "ORD-1"} and out.tool_calls[0].id == "c1"
    assert out.usage == Usage(input_tokens=120, output_tokens=40)  # thoughts are billed as output
    assert tracker.calls == 1 and tracker.input_tokens == 120 and tracker.est_cost_usd > 0
    cfg = fake.last["config"]
    assert cfg.automatic_function_calling.disable is True  # we execute tools ourselves
    # mode AUTO without a name list: the live API rejects allowed_function_names unless the mode is ANY; the
    # declared tools are the allow-list and the runtime refuses anything else
    fcc = cfg.tool_config.function_calling_config
    assert fcc.mode == types.FunctionCallingConfigMode.AUTO and fcc.allowed_function_names is None
    assert [d.name for t in cfg.tools for d in t.function_declarations] == ["get_order_status"]
    assert cfg.system_instruction == "sys"


async def test_raw_model_content_round_trips_for_thought_signatures(gemini):
    p, fake = gemini
    raw = types.Content(role="model", parts=[types.Part(
        function_call=types.FunctionCall(name="x", args={}), thought_signature=b"sig")])
    fake.response = _resp([types.Part(text="done")])
    msgs = [ChatMessage(role="user", text="q"), ChatMessage(role="model", raw=raw),
            ChatMessage(role="tool", tool_results=[ToolResultMessage("x", {"status": "success"}, "c1")])]
    await p.generate(system="s", messages=msgs, purpose="agent_loop")
    contents = fake.last["contents"]
    assert contents[1] is raw and contents[1].parts[0].thought_signature == b"sig"
    assert contents[2].parts[0].function_response.name == "x"


async def test_json_mode_and_fast_model(gemini):
    p, fake = gemini
    fake.response = _resp([types.Part(text='```json\n{"intent": "FAQ"}\n```')])
    data = await p.generate_json(system="s", prompt="p", schema={"type": "object"}, purpose="understand")
    assert data == {"intent": "FAQ"}
    assert fake.last["model"] == "gemini-test-lite" and fake.last["config"].response_mime_type == "application/json"


async def test_errors_are_translated_and_breaker_opens(gemini):
    p, fake = gemini
    fake.error = genai_errors.ServerError(503, {"error": {"message": "overloaded"}})
    with pytest.raises(LLMError) as exc:
        await p.generate(system="s", messages=[ChatMessage(role="user", text="x")])
    assert exc.value.retryable
    fake.error = TimeoutError()
    with pytest.raises(LLMTimeout):
        await p.generate(system="s", messages=[ChatMessage(role="user", text="x")])
    for _ in range(3):
        with pytest.raises(LLMError):
            await p.generate(system="s", messages=[ChatMessage(role="user", text="x")])
    fake.error = None
    with pytest.raises(LLMError) as exc:  # circuit open: fails fast without calling the API
        await p.generate(system="s", messages=[ChatMessage(role="user", text="x")])
    assert exc.value.kind == "unavailable"


async def test_blocked_response_raises(gemini):
    p, fake = gemini
    fake.response = types.GenerateContentResponse(
        candidates=[], prompt_feedback=types.GenerateContentResponsePromptFeedback(block_reason="SAFETY"))
    with pytest.raises(LLMError) as exc:
        await p.generate(system="s", messages=[ChatMessage(role="user", text="x")])
    assert exc.value.kind == "blocked"


async def test_streaming_yields_text_and_usage(gemini):
    p, fake = gemini
    fake.stream_chunks = [
        types.GenerateContentResponse(candidates=[types.Candidate(content=types.Content(
            role="model", parts=[types.Part(text="thinking", thought=True), types.Part(text="Hal")]))]),
        _resp([types.Part(text="o!")], prompt=50, out=5, thoughts=0),
    ]
    chunks = [c async for c in p.stream(system="s", messages=[ChatMessage(role="user", text="x")])]
    assert "".join(c.delta for c in chunks) == "Halo!"
    assert chunks[-1].usage == Usage(50, 5)


# ------------------------------------------------------------------------------------------------
# Gemini-driven turns (scripted model)
# ------------------------------------------------------------------------------------------------
def understood(intent: str, **extra):
    base = {"intent": intent, "secondary_intents": [], "confidence": 0.9, "language": "id", "sentiment": "neutral",
            "search_query": "", "wants_human": False, "confirmation": "none", "injection_attempt": False}
    return base | extra


async def test_e2e_scenario_with_gemini(api, llm):
    """Gemini understands, the policy engine decides and refunds, Gemini only explains the verified outcome."""
    llm.on("understand", understood("MISSING_ITEM", secondary_intents=["REFUND_REQUEST"], order_id="ORD-10002",
                                    items_affected=["Kaus Kaki Sport isi 3"], search_query="barang kurang refund"))
    prompts: list[str] = []

    def respond(system, messages):
        prompts.append(messages[0].text)
        return "Refund sebesar Rp35.000 sudah berhasil diproses ke dompet digital Anda [S1]."

    llm.on("respond", respond)
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "kaus kakinya ga ada di paket, minta refund dong"))
    assert r["content"].startswith("Refund sebesar Rp35.000 sudah berhasil diproses")
    assert prompts and "VERIFIED" in prompts[0] and "SUCCEEDED" in prompts[0]  # model only sees verified outcome
    refund = (await db_rows(Refund, Refund.order_id == "ORD-10002"))[0]
    assert refund.status == "COMPLETED" and refund.amount == 35_000
    run = (await db_rows(AgentRun, AgentRun.conversation_id == s["conversation"]["id"]))[0]
    assert run.llm_provider == "gemini" and not run.used_fallback and run.intent == "MISSING_ITEM"


async def test_gemini_cannot_skip_the_not_received_confirmation(api, llm):
    """Even when Gemini is sure, a typed 'not received' on a delivered order is confirmed before money moves."""
    llm.on("understand", understood("ORDER_NOT_RECEIVED", order_id="ORD-10003"))
    llm.on("respond", "Baik, mohon konfirmasi dulu ya.")
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "Paket ORD-10003 tidak saya terima"))
    assert any(a["action"]["type"] == "confirm" for a in r["suggested_actions"])
    assert not await db_rows(Refund, Refund.order_id == "ORD-10003")


async def test_agent_loop_uses_tools_then_answers(api, llm):
    llm.on("understand", understood("OTHER"))
    steps = iter([
        [tool_call("list_recent_orders", limit=3)],
        [tool_call("get_delivery_tracking", order_id="ORD-11001")],
        LLMResponse(text="Driver Joko sedang mengantar pesanan ORD-11001 Anda.", tool_calls=[], usage=Usage(),
                    model="x"),
    ])
    llm.on("agent_loop", lambda **_: next(steps))
    s = await api.session(BUDI)
    r = reply_of(await api.say(BUDI, s["conversation"]["id"], "pesanan yang tadi gimana ya?"))
    assert r["content"] == "Driver Joko sedang mengantar pesanan ORD-11001 Anda."
    tool_results = [m for c in llm.calls if c["purpose"] == "agent_loop" for m in c["messages"] if m.role == "tool"]
    tracking = tool_results[-1].tool_results[0].result["result"]
    assert tracking["driver"]["name"].startswith("Joko") and "phone" not in str(tracking["driver"])


async def test_agent_loop_handoff_request_escalates(api, llm):
    llm.on("understand", understood("OTHER"))
    steps = iter([[tool_call("handoff_to_human", reason="policy_conflict", priority="high", queue="complaints")],
                  LLMResponse(text="Baik, saya teruskan ke tim kami.", tool_calls=[], usage=Usage(), model="x")])
    llm.on("agent_loop", lambda **_: next(steps))
    s = await api.session(BUDI)
    res = await api.say(BUDI, s["conversation"]["id"], "Toko ini selalu curang takarannya")
    assert res["conversation"]["status"] == "WAITING_FOR_AGENT"
    case = (await db_rows(Case, Case.conversation_id == s["conversation"]["id"]))[0]
    assert case.queue == "complaints" and case.priority == "high" and case.reference in reply_of(res)["content"]
