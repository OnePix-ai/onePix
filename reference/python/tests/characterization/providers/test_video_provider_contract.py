import json
from pathlib import Path

import pytest
import requests

from pixelle_video.services.api_services import video_seedance
from pixelle_video.services.api_services.video_seedance import SeedanceVideoClient

from ..support.provider_trace import redact_provider_value

FIXTURES = Path(__file__).parents[2] / "fixtures" / "providers"


class FakeResponse:
    def __init__(self, payload: dict, status_code: int = 200) -> None:
        self.payload = payload
        self.status_code = status_code
        self.ok = 200 <= status_code < 300
        self.text = json.dumps(payload)

    def json(self):
        return self.payload

    def raise_for_status(self):
        if not self.ok:
            raise requests.HTTPError(f"fixture HTTP {self.status_code}")


def test_seedance_submit_maps_exact_http_request(monkeypatch):
    calls: list[dict] = []

    def fake_post(url, **kwargs):
        calls.append({"url": url, **kwargs})
        return FakeResponse({"id": "task-fixture"})

    monkeypatch.setattr(video_seedance.requests, "post", fake_post)
    client = SeedanceVideoClient(
        api_key="fixture-secret",
        base_url="https://fixture.invalid/api/v3",
        local_proxy="http://fixture-proxy.invalid:8080",
        timeout=45,
    )

    task_id = client._submit_task(
        "Fixture motion",
        None,
        "fixture-video-model",
        7,
        ratio="16:9",
        resolution="1080p",
        seed=42,
        watermark=False,
        generate_audio=True,
    )

    assert task_id == "task-fixture"
    assert redact_provider_value(calls) == [
        {
            "url": "https://fixture.invalid/api/v3/contents/generations/tasks",
            "headers": {
                "Authorization": "$REDACTED",
                "Content-Type": "application/json",
            },
            "json": {
                "model": "fixture-video-model",
                "content": [{"type": "text", "text": "Fixture motion"}],
                "duration": 7,
                "ratio": "16:9",
                "resolution": "1080p",
                "seed": 42,
                "watermark": False,
                "generate_audio": True,
            },
            "timeout": 45,
            "proxies": {
                "http": "http://fixture-proxy.invalid:8080",
                "https": "http://fixture-proxy.invalid:8080",
            },
        }
    ]


@pytest.mark.parametrize("status_code", [401, 429, 500])
def test_seedance_submit_propagates_http_errors(status_code, monkeypatch):
    monkeypatch.setattr(
        video_seedance.requests,
        "post",
        lambda *args, **kwargs: FakeResponse({"message": "fixture error"}, status_code),
    )
    client = SeedanceVideoClient(api_key="fixture-secret", base_url="https://fixture.invalid")

    with pytest.raises(requests.HTTPError, match=f"fixture HTTP {status_code}"):
        client._submit_task("Fixture", None, "fixture-model", 5)


def test_seedance_poll_records_processing_then_success(monkeypatch):
    fixture = json.loads((FIXTURES / "video-success.json").read_text(encoding="utf-8"))
    responses = iter(FakeResponse(payload) for payload in fixture["poll"])
    calls: list[str] = []

    def fake_get(url, **kwargs):
        calls.append(url)
        return next(responses)

    monkeypatch.setattr(video_seedance.requests, "get", fake_get)
    monkeypatch.setattr(video_seedance.time, "sleep", lambda seconds: None)
    client = SeedanceVideoClient(api_key="fixture-secret", base_url="https://fixture.invalid")

    result = client._poll_until_done("task-fixture", max_polls=2, interval=0)

    assert result == "https://fixture.invalid/video.mp4"
    assert calls == [
        "https://fixture.invalid/contents/generations/tasks/task-fixture",
        "https://fixture.invalid/contents/generations/tasks/task-fixture",
    ]


def test_seedance_poll_maps_failed_and_timeout_states(monkeypatch):
    client = SeedanceVideoClient(api_key="fixture-secret", base_url="https://fixture.invalid")
    monkeypatch.setattr(video_seedance.time, "sleep", lambda seconds: None)
    monkeypatch.setattr(
        video_seedance.requests,
        "get",
        lambda *args, **kwargs: FakeResponse(
            {"status": "failed", "error": {"message": "fixture rejected"}}
        ),
    )
    with pytest.raises(RuntimeError, match="fixture rejected"):
        client._poll_until_done("task-fixture", max_polls=1, interval=0)

    monkeypatch.setattr(
        video_seedance.requests,
        "get",
        lambda *args, **kwargs: FakeResponse({"status": "processing"}),
    )
    with pytest.raises(TimeoutError, match="task-fixture"):
        client._poll_until_done("task-fixture", max_polls=2, interval=0)
