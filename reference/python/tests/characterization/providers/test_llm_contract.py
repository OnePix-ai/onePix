import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from pixelle_video.services.llm_service import LLMService

from ..support.provider_trace import redact_provider_value

FIXTURES = Path(__file__).parents[2] / "fixtures" / "providers"


class FakeCompletions:
    def __init__(self, payload: dict, error: Exception | None = None) -> None:
        self.payload = payload
        self.error = error
        self.calls: list[dict] = []

    async def create(self, **kwargs):
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        message = SimpleNamespace(content=self.payload["choices"][0]["message"]["content"])
        return SimpleNamespace(choices=[SimpleNamespace(message=message)])


def make_client(payload: dict, error: Exception | None = None):
    completions = FakeCompletions(payload, error=error)
    client = SimpleNamespace(
        base_url="https://fixture.invalid/v1",
        chat=SimpleNamespace(completions=completions),
    )
    return client, completions


@pytest.mark.asyncio
async def test_llm_maps_prompt_model_sampling_and_provider_options(monkeypatch):
    payload = json.loads((FIXTURES / "llm-success.json").read_text(encoding="utf-8"))
    client, completions = make_client(payload)
    service = LLMService({})
    monkeypatch.setattr(service, "_create_client", lambda **kwargs: client)

    result = await service(
        "Fixture prompt",
        api_key="fixture-secret",
        base_url="https://fixture.invalid/v1",
        model="fixture-model",
        temperature=0.25,
        max_tokens=321,
        top_p=0.9,
    )

    assert result == "Fixture response"
    assert completions.calls == [
        {
            "model": "fixture-model",
            "messages": [{"role": "user", "content": "Fixture prompt"}],
            "temperature": 0.25,
            "max_tokens": 321,
            "top_p": 0.9,
        }
    ]


@pytest.mark.asyncio
async def test_llm_propagates_provider_timeout_identity(monkeypatch):
    payload = json.loads((FIXTURES / "llm-success.json").read_text(encoding="utf-8"))
    error = TimeoutError("fixture timeout")
    client, _ = make_client(payload, error=error)
    service = LLMService({})
    monkeypatch.setattr(service, "_create_client", lambda **kwargs: client)

    with pytest.raises(TimeoutError) as raised:
        await service("Fixture prompt", model="fixture-model")

    assert raised.value is error


def test_provider_trace_redacts_credentials_and_signed_urls():
    assert redact_provider_value(
        {
            "Authorization": "Bearer secret",
            "api_key": "secret",
            "nested": {"url": "https://fixture.invalid/video.mp4?token=secret&expires=1"},
        }
    ) == {
        "Authorization": "$REDACTED",
        "api_key": "$REDACTED",
        "nested": {"url": "https://fixture.invalid/video.mp4?$REDACTED"},
    }
