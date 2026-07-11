import json
import socket
from pathlib import Path
from types import SimpleNamespace

import pytest
import requests
import urllib3

from pixelle_video.services import llm_service
from pixelle_video.services.llm_service import LLMService

from ..support.provider_trace import ProviderTraceCapture, provider_trace_entries
from ..support.trace import TraceRecorder

FIXTURES = Path(__file__).parents[2] / "fixtures" / "providers"


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def install_openai(
    monkeypatch,
    capture: ProviderTraceCapture,
    payload: dict,
    *,
    error: Exception | None = None,
) -> None:
    class FakeCompletions:
        async def create(self, **kwargs):
            capture.request["completion"] = kwargs
            if error is not None:
                raise error
            choices = []
            for choice in payload.get("choices", []):
                message = SimpleNamespace(content=choice["message"].get("content"))
                choices.append(SimpleNamespace(message=message))
            return SimpleNamespace(choices=choices)

    class FakeAsyncOpenAI:
        def __init__(self, **kwargs) -> None:
            capture.request["sdk_constructor"] = kwargs
            capture.request["sdk_explicit"] = {
                "headers": "default_headers" in kwargs or "headers" in kwargs,
                "timeout": "timeout" in kwargs,
            }
            self.base_url = kwargs.get("base_url", "https://api.openai.com/v1")
            self.chat = SimpleNamespace(completions=FakeCompletions())

    monkeypatch.setattr(llm_service, "AsyncOpenAI", FakeAsyncOpenAI)


@pytest.mark.asyncio
async def test_llm_records_normalized_request_and_sdk_constructor_seam(monkeypatch, tmp_path):
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder,
        capability="llm",
        provider="openai-compatible",
        operation="chat.completions.create",
    )
    install_openai(monkeypatch, capture, load_fixture("llm-success.json"))
    service = LLMService({})

    result = await service(
        "Fixture prompt",
        api_key="fixture-secret",
        base_url="https://fixture.invalid/v1",
        model="fixture-model",
        temperature=0.25,
        max_tokens=321,
        top_p=0.9,
    )
    capture.succeed(result)

    assert result == "Fixture response"
    assert provider_trace_entries(recorder) == [
        {
            "capability": "llm",
            "provider": "openai-compatible",
            "operation": "chat.completions.create",
            "request": {
                "completion": {
                    "model": "fixture-model",
                    "messages": [{"role": "user", "content": "Fixture prompt"}],
                    "temperature": 0.25,
                    "max_tokens": 321,
                    "top_p": 0.9,
                },
                "sdk_constructor": {
                    "api_key": "$REDACTED",
                    "base_url": "https://fixture.invalid/v1",
                },
                "sdk_explicit": {"headers": False, "timeout": False},
            },
            "polling": [],
            "result": "Fixture response",
        }
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("case", "error"),
    [
        ("auth", PermissionError("fixture authentication failed (401)")),
        ("rate-limit", RuntimeError("fixture rate limit (429)")),
        ("server", RuntimeError("fixture provider failure (500)")),
        ("timeout", TimeoutError("fixture timeout")),
    ],
)
async def test_llm_records_and_propagates_provider_errors(case, error, monkeypatch, tmp_path):
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder,
        capability="llm",
        provider="openai-compatible",
        operation="chat.completions.create",
    )
    install_openai(monkeypatch, capture, load_fixture("llm-success.json"), error=error)

    with pytest.raises(type(error)) as raised:
        await LLMService({})(
            "Fixture prompt",
            api_key=f"fixture-{case}-secret",
            base_url="https://fixture.invalid/v1",
            model="fixture-model",
        )
    capture.fail(raised.value)

    assert raised.value is error
    entry = provider_trace_entries(recorder)[0]
    assert entry["request"]["sdk_constructor"]["api_key"] == "$REDACTED"
    assert entry["error"] == f"{type(error).__name__}: {error}"


@pytest.mark.asyncio
async def test_llm_records_malformed_choices_payload(monkeypatch, tmp_path):
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder,
        capability="llm",
        provider="openai-compatible",
        operation="chat.completions.create",
    )
    install_openai(monkeypatch, capture, {"choices": []})

    with pytest.raises(IndexError) as raised:
        await LLMService({})("Fixture prompt", api_key="fixture-secret", model="fixture-model")
    capture.fail(raised.value)

    assert provider_trace_entries(recorder)[0]["error"] == "IndexError: list index out of range"


def test_provider_suite_network_guard_blocks_socket_urllib3_and_requests():
    sock = socket.socket()
    try:
        with pytest.raises(AssertionError, match="provider suite network leak"):
            sock.connect(("fixture.invalid", 443))
    finally:
        sock.close()

    with pytest.raises(AssertionError, match="provider suite network leak"):
        urllib3.PoolManager().request("GET", "https://fixture.invalid/leak")
    with pytest.raises(AssertionError, match="provider suite network leak"):
        requests.get("https://fixture.invalid/leak")


def test_provider_trace_recursively_redacts_credentials_urls_and_query_variants(tmp_path):
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder,
        capability="llm",
        provider="fixture",
        operation="redaction",
    )
    capture.request.update(
        {
            "Authorization": "Bearer secret",
            "api_key": "secret",
            "access-key": "secret",
            "proxy_credentials": {"username": "proxy-user", "password": "proxy-pass"},
            "proxy_username": "proxy-user",
            "nested": [
                {
                    "proxy": "http://user:pass@proxy.fixture.invalid:8080",
                    "signed": (
                        "https://fixture.invalid/video.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256"
                        "&X-Amz-Credential=secret&X-Amz-Signature=secret"
                    ),
                },
                "request failed at https://fixture.invalid/path?api_key=secret&safe=1",
                "https://fixture.invalid/path?access_key=secret",
                "https://fixture.invalid/path?signature=secret",
                "https://fixture.invalid/path?token=secret",
                "https://fixture.invalid/path?secret=alpha&safe=1",
                "https://fixture.invalid/path?proxy_password=beta&safe=1",
                "https://fixture.invalid/path?Proxy-Password=gamma",
                "https://fixture.invalid/path?SECRET_KEY=delta",
                "https://fixture.invalid/path?safe=1&mode=fixture",
            ],
        }
    )
    capture.succeed({"url": "https://fixture.invalid/result?x-amz-security-token=secret"})

    entry = provider_trace_entries(recorder)[0]
    assert entry["request"] == {
        "Authorization": "$REDACTED",
        "access-key": "$REDACTED",
        "api_key": "$REDACTED",
        "nested": [
            {
                "proxy": "http://$REDACTED@proxy.fixture.invalid:8080",
                "signed": "https://fixture.invalid/video.mp4?$REDACTED",
            },
            "request failed at https://fixture.invalid/path?$REDACTED",
            "https://fixture.invalid/path?$REDACTED",
            "https://fixture.invalid/path?$REDACTED",
            "https://fixture.invalid/path?$REDACTED",
            "https://fixture.invalid/path?$REDACTED",
            "https://fixture.invalid/path?$REDACTED",
            "https://fixture.invalid/path?$REDACTED",
            "https://fixture.invalid/path?$REDACTED",
            "https://fixture.invalid/path?safe=1&mode=fixture",
        ],
        "proxy_credentials": "$REDACTED",
        "proxy_username": "$REDACTED",
    }
    assert entry["result"] == {"url": "https://fixture.invalid/result?$REDACTED"}
