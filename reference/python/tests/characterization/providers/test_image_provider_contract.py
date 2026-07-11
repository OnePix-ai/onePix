import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from pixelle_video.services.api_services import image_dashscope
from pixelle_video.services.api_services.image_dashscope import DashScopeClient

from ..support.provider_trace import ProviderTraceCapture, provider_trace_entries
from ..support.trace import TraceRecorder

FIXTURES = Path(__file__).parents[2] / "fixtures" / "providers"


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def install_image_generation(
    monkeypatch,
    capture: ProviderTraceCapture,
    payload: dict,
    *,
    error: Exception | None = None,
) -> None:
    sdk_state = SimpleNamespace(api_key=None, base_http_api_url=None)

    class FakeImageGeneration:
        @classmethod
        def call(cls, **kwargs):
            capture.request["sdk_call"] = kwargs
            capture.request["sdk_seam"] = {
                "base_url_global": sdk_state.base_http_api_url,
                "base_url_explicit": "base_url" in kwargs,
                "headers_explicit": "headers" in kwargs,
                "timeout_explicit": "timeout" in kwargs,
            }
            if error is not None:
                raise error
            return SimpleNamespace(
                status_code=payload["status_code"],
                output=payload.get("output"),
                code=payload.get("code", "FixtureError"),
                message=payload.get("message", "fixture error"),
            )

    monkeypatch.setattr(image_dashscope, "dashscope", sdk_state)
    monkeypatch.setattr(image_dashscope, "ImageGeneration", FakeImageGeneration)


def test_dashscope_public_generate_records_sdk_limitations_and_exact_local_output(
    monkeypatch,
    tmp_path,
):
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder,
        capability="image",
        provider="dashscope",
        operation="generate_image",
    )
    fixture = load_fixture("image-success.json")
    install_image_generation(monkeypatch, capture, fixture)
    monkeypatch.setattr(image_dashscope.time, "time", lambda: 1_720_000_000)
    monkeypatch.setattr(
        image_dashscope.uuid,
        "uuid4",
        lambda: SimpleNamespace(hex="abcdef1234567890"),
    )
    client = DashScopeClient(api_key="fixture-secret", base_url="https://fixture.invalid/api")
    save_dir = tmp_path / "images"

    def fake_download(url: str, path: str) -> bool:
        capture.request.setdefault("downloads", []).append({"url": url, "path": path})
        Path(path).write_bytes(b"fixture-image")
        return True

    monkeypatch.setattr(client.image_processor, "download_image", fake_download)
    result = client.generate_image(
        prompt="Fixture image",
        model="fixture-image-model",
        size="1280*720",
        n=2,
        session_id="fixture-session",
        save_dir=str(save_dir),
    )
    remote_urls = [item["url"] for item in fixture["output"]["results"]]
    capture.succeed({"local_paths": result, "remote_urls": remote_urls})

    expected_path = save_dir / "ds_fixture-session_1720000000_0_abcdef.png"
    assert result == [str(expected_path)]
    assert expected_path.read_bytes() == b"fixture-image"
    assert provider_trace_entries(recorder) == [
        {
            "capability": "image",
            "provider": "dashscope",
            "operation": "generate_image",
            "request": {
                "downloads": [
                    {
                        "url": "https://fixture.invalid/image.png",
                        "path": "$ROOT/images/ds_fixture-session_1720000000_0_abcdef.png",
                    }
                ],
                "sdk_call": {
                    "api_key": "$REDACTED",
                    "messages": [
                        {"role": "user", "content": [{"text": "Fixture image"}]}
                    ],
                    "model": "fixture-image-model",
                    "n": 2,
                    "size": "1280*720",
                    "watermark": False,
                },
                "sdk_seam": {
                    "base_url_global": "https://fixture.invalid/api",
                    "base_url_explicit": False,
                    "headers_explicit": False,
                    "timeout_explicit": False,
                },
            },
            "polling": [],
            "result": {
                "local_paths": ["$ROOT/images/ds_fixture-session_1720000000_0_abcdef.png"],
                "remote_urls": ["https://fixture.invalid/image.png"],
            },
        }
    ]


def test_dashscope_public_generate_returns_actual_remote_urls_without_save_dir(
    monkeypatch,
    tmp_path,
):
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder,
        capability="image",
        provider="dashscope",
        operation="generate_image",
    )
    fixture = load_fixture("image-success.json")
    install_image_generation(monkeypatch, capture, fixture)
    client = DashScopeClient(
        api_key="fixture-secret",
        base_url="https://fixture.invalid/api",
    )
    monkeypatch.setattr(
        client.image_processor,
        "download_image",
        lambda *args, **kwargs: pytest.fail("remote URL branch must not download"),
    )

    result = client.generate_image(
        prompt="Fixture remote image",
        model="fixture-image-model",
        size="1024*1024",
    )
    capture.succeed(result)

    assert result == ["https://fixture.invalid/image.png"]
    assert provider_trace_entries(recorder) == [
        {
            "capability": "image",
            "provider": "dashscope",
            "operation": "generate_image",
            "request": {
                "sdk_call": {
                    "api_key": "$REDACTED",
                    "messages": [
                        {
                            "role": "user",
                            "content": [{"text": "Fixture remote image"}],
                        }
                    ],
                    "model": "fixture-image-model",
                    "n": 1,
                    "size": "1024*1024",
                    "watermark": False,
                },
                "sdk_seam": {
                    "base_url_global": "https://fixture.invalid/api",
                    "base_url_explicit": False,
                    "headers_explicit": False,
                    "timeout_explicit": False,
                },
            },
            "polling": [],
            "result": ["https://fixture.invalid/image.png"],
        }
    ]


@pytest.mark.parametrize(
    ("fixture_name", "status_code"),
    [("error-auth.json", 401), ("error-rate-limit.json", 429), ("error-server.json", 500)],
)
def test_dashscope_records_auth_rate_limit_and_server_errors(
    fixture_name,
    status_code,
    monkeypatch,
    tmp_path,
):
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder,
        capability="image",
        provider="dashscope",
        operation="generate_image",
    )
    install_image_generation(monkeypatch, capture, load_fixture(fixture_name))
    client = DashScopeClient(api_key="fixture-secret")

    with pytest.raises(RuntimeError, match=f"status={status_code}") as raised:
        client.generate_image(prompt="Fixture image")
    capture.fail(raised.value)

    entry = provider_trace_entries(recorder)[0]
    assert entry["request"]["sdk_call"]["api_key"] == "$REDACTED"
    assert f"status={status_code}" in entry["error"]


def test_dashscope_records_provider_timeout(monkeypatch, tmp_path):
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder,
        capability="image",
        provider="dashscope",
        operation="generate_image",
    )
    timeout = TimeoutError("fixture image timeout")
    install_image_generation(
        monkeypatch,
        capture,
        load_fixture("image-success.json"),
        error=timeout,
    )

    with pytest.raises(TimeoutError) as raised:
        DashScopeClient(api_key="fixture-secret").generate_image(prompt="Fixture image")
    capture.fail(raised.value)

    assert raised.value is timeout
    assert provider_trace_entries(recorder)[0]["error"] == "TimeoutError: fixture image timeout"


def test_dashscope_records_malformed_success_without_image_urls(monkeypatch, tmp_path):
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder,
        capability="image",
        provider="dashscope",
        operation="generate_image",
    )
    install_image_generation(
        monkeypatch,
        capture,
        {"status_code": 200, "output": {"results": []}},
    )

    with pytest.raises(RuntimeError, match="returned no image URLs") as raised:
        DashScopeClient(api_key="fixture-secret").generate_image(prompt="Fixture image")
    capture.fail(raised.value)

    assert "returned no image URLs" in provider_trace_entries(recorder)[0]["error"]
