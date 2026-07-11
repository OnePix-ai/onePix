import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from pixelle_video.services.api_services import image_dashscope
from pixelle_video.services.api_services.image_dashscope import DashScopeClient

from ..support.provider_trace import redact_provider_value

FIXTURES = Path(__file__).parents[2] / "fixtures" / "providers"


class FakeImageGeneration:
    calls: list[dict] = []
    response = None

    @classmethod
    def call(cls, **kwargs):
        cls.calls.append(kwargs)
        return cls.response


def install_response(monkeypatch, payload: dict):
    FakeImageGeneration.calls = []
    FakeImageGeneration.response = SimpleNamespace(
        status_code=payload["status_code"],
        output=payload.get("output"),
        code=payload.get("code", "FixtureError"),
        message=payload.get("message", "fixture error"),
    )
    monkeypatch.setattr(image_dashscope, "ImageGeneration", FakeImageGeneration)


def test_dashscope_image_maps_exact_request_and_preserves_remote_url(monkeypatch):
    payload = json.loads((FIXTURES / "image-success.json").read_text(encoding="utf-8"))
    install_response(monkeypatch, payload)
    client = DashScopeClient(api_key="fixture-secret", base_url="https://fixture.invalid")

    result = client.generate_image(
        prompt="Fixture image",
        model="fixture-image-model",
        size="1280*720",
        n=2,
    )

    assert result == ["https://fixture.invalid/image.png"]
    assert redact_provider_value(FakeImageGeneration.calls) == [
        {
            "api_key": "$REDACTED",
            "messages": [{"role": "user", "content": [{"text": "Fixture image"}]}],
            "model": "fixture-image-model",
            "n": 2,
            "size": "1280*720",
            "watermark": False,
        }
    ]


@pytest.mark.parametrize("fixture_name", ["error-auth.json", "error-rate-limit.json"])
def test_dashscope_image_maps_non_success_status_to_runtime_error(
    fixture_name,
    monkeypatch,
):
    payload = json.loads((FIXTURES / fixture_name).read_text(encoding="utf-8"))
    install_response(monkeypatch, payload)
    client = DashScopeClient(api_key="fixture-secret")

    with pytest.raises(RuntimeError, match=f"status={payload['status_code']}"):
        client.generate_image(prompt="Fixture image")
