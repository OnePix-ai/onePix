import json
from pathlib import Path
from types import SimpleNamespace

import pytest
import requests

from pixelle_video.services.api_services import video_seedance
from pixelle_video.services.api_services.video_seedance import SeedanceVideoClient
from pixelle_video.services.api_services import video_dashscope, video_kling
from pixelle_video.services.api_services.video_client import VideoClient
from pixelle_video.services.api_services.video_dashscope import DashscopeVideoClient
from pixelle_video.services.api_services.video_kling import KlingVideoClient

from ..support.provider_trace import ProviderTraceCapture, provider_trace_entries
from ..support.trace import TraceRecorder

FIXTURES = Path(__file__).parents[2] / "fixtures" / "providers"


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


class FakeResponse:
    def __init__(
        self,
        payload: dict,
        status_code: int = 200,
        *,
        chunks: tuple[bytes, ...] = (),
    ) -> None:
        self.payload = payload
        self.status_code = status_code
        self.ok = 200 <= status_code < 300
        self.text = json.dumps(payload)
        self.chunks = chunks
        self.iter_content_chunk_size = None

    def json(self):
        return self.payload

    def raise_for_status(self):
        if not self.ok:
            raise requests.HTTPError(f"fixture HTTP {self.status_code}")

    def iter_content(self, chunk_size: int):
        self.iter_content_chunk_size = chunk_size
        yield from self.chunks


def make_capture(tmp_path, operation: str) -> tuple[TraceRecorder, ProviderTraceCapture]:
    recorder = TraceRecorder.for_root(tmp_path)
    return recorder, ProviderTraceCapture(
        recorder,
        capability="video",
        provider="seedance",
        operation=operation,
    )


def test_seedance_public_generate_video_records_submit_poll_download_boundaries(
    monkeypatch,
    tmp_path,
):
    fixture = load_fixture("video-success.json")
    recorder, capture = make_capture(tmp_path, "generate_video")
    client = SeedanceVideoClient(
        api_key="fixture-secret",
        base_url="https://fixture.invalid/api/v3",
        local_proxy="http://proxy-user:proxy-pass@fixture-proxy.invalid:8080",
    )
    save_path = tmp_path / "video" / "result.mp4"
    download_response = FakeResponse({}, chunks=(b"fixture-", b"", b"video"))

    def fake_submit(prompt, image_path, model, duration, **kwargs):
        capture.request["submit"] = {
            "prompt": prompt,
            "image_path": image_path,
            "model": model,
            "duration": duration,
            "options": kwargs,
            "response": fixture["submit"],
        }
        return fixture["submit"]["id"]

    def fake_poll(task_id):
        capture.polling.extend(
            {"task_id": task_id, **payload} for payload in fixture["poll"]
        )
        return fixture["poll"][-1]["content"]["video_url"]

    def fake_get(url, **kwargs):
        capture.request["download"] = {"method": "GET", "url": url, **kwargs}
        return download_response

    monkeypatch.setattr(client, "_submit_task", fake_submit)
    monkeypatch.setattr(client, "_poll_until_done", fake_poll)
    monkeypatch.setattr(video_seedance.requests, "get", fake_get)

    result = client.generate_video(
        prompt="Fixture motion",
        image_path=None,
        save_path=str(save_path),
        model="fixture-video-model",
        duration=7,
        ratio="16:9",
    )
    capture.request["download"]["iter_content_chunk_size"] = (
        download_response.iter_content_chunk_size
    )
    capture.succeed({"local_path": str(save_path), "remote_url": result})

    assert result == "https://fixture.invalid/video.mp4"
    assert download_response.iter_content_chunk_size == 8192
    assert save_path.read_bytes() == b"fixture-video"
    assert provider_trace_entries(recorder) == [
        {
            "capability": "video",
            "provider": "seedance",
            "operation": "generate_video",
            "request": {
                "download": {
                    "method": "GET",
                    "url": "https://fixture.invalid/video.mp4",
                    "stream": True,
                    "timeout": 120,
                    "proxies": {
                        "http": "http://$REDACTED@fixture-proxy.invalid:8080",
                        "https": "http://$REDACTED@fixture-proxy.invalid:8080",
                    },
                    "iter_content_chunk_size": 8192,
                },
                "submit": {
                    "prompt": "Fixture motion",
                    "image_path": None,
                    "model": "fixture-video-model",
                    "duration": 7,
                    "options": {"ratio": "16:9"},
                    "response": {"id": "task-fixture"},
                },
            },
            "polling": [
                {"task_id": "task-fixture", "status": "processing"},
                {
                    "task_id": "task-fixture",
                    "status": "succeeded",
                    "content": {"video_url": "https://fixture.invalid/video.mp4"},
                },
            ],
            "result": {
                "local_path": "$ROOT/video/result.mp4",
                "remote_url": "https://fixture.invalid/video.mp4",
            },
        }
    ]


def test_seedance_download_records_http_error_and_does_not_write_output(monkeypatch, tmp_path):
    recorder, capture = make_capture(tmp_path, "download")
    save_path = tmp_path / "video" / "failed.mp4"

    def fake_get(url, **kwargs):
        capture.request.update(
            {
                "method": "GET",
                "url": url,
                "save_path": str(save_path),
                **kwargs,
            }
        )
        return FakeResponse({"message": "fixture download error"}, status_code=500)

    monkeypatch.setattr(video_seedance.requests, "get", fake_get)
    client = SeedanceVideoClient(
        api_key="fixture-secret",
        base_url="https://fixture.invalid/api/v3",
    )

    with pytest.raises(requests.HTTPError, match="fixture HTTP 500") as raised:
        client._download_video("https://fixture.invalid/video.mp4", str(save_path))
    capture.fail(raised.value)

    assert not save_path.exists()
    assert provider_trace_entries(recorder) == [
        {
            "capability": "video",
            "provider": "seedance",
            "operation": "download",
            "request": {
                "method": "GET",
                "url": "https://fixture.invalid/video.mp4",
                "save_path": "$ROOT/video/failed.mp4",
                "stream": True,
                "timeout": 120,
                "proxies": None,
            },
            "polling": [],
            "error": "HTTPError: fixture HTTP 500",
        }
    ]


def test_seedance_submit_consumes_fixture_and_records_exact_http_request(monkeypatch, tmp_path):
    fixture = load_fixture("video-success.json")
    recorder, capture = make_capture(tmp_path, "submit")

    def fake_post(url, **kwargs):
        capture.request.update({"method": "POST", "url": url, **kwargs})
        return FakeResponse(fixture["submit"])

    monkeypatch.setattr(video_seedance.requests, "post", fake_post)
    client = SeedanceVideoClient(
        api_key="fixture-secret",
        base_url="https://fixture.invalid/api/v3",
        local_proxy="http://proxy-user:proxy-pass@fixture-proxy.invalid:8080",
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
    capture.succeed(task_id)

    assert provider_trace_entries(recorder) == [
        {
            "capability": "video",
            "provider": "seedance",
            "operation": "submit",
            "request": {
                "method": "POST",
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
                    "http": "http://$REDACTED@fixture-proxy.invalid:8080",
                    "https": "http://$REDACTED@fixture-proxy.invalid:8080",
                },
            },
            "polling": [],
            "result": "task-fixture",
        }
    ]


@pytest.mark.parametrize("status_code", [401, 429, 500])
def test_seedance_submit_records_auth_rate_limit_and_server_errors(
    status_code,
    monkeypatch,
    tmp_path,
):
    recorder, capture = make_capture(tmp_path, "submit")

    def fake_post(url, **kwargs):
        capture.request.update({"method": "POST", "url": url, **kwargs})
        return FakeResponse({"message": "fixture error"}, status_code)

    monkeypatch.setattr(video_seedance.requests, "post", fake_post)
    client = SeedanceVideoClient(api_key="fixture-secret", base_url="https://fixture.invalid")

    with pytest.raises(requests.HTTPError, match=f"fixture HTTP {status_code}") as raised:
        client._submit_task("Fixture", None, "fixture-model", 5)
    capture.fail(raised.value)

    entry = provider_trace_entries(recorder)[0]
    assert entry["request"]["headers"]["Authorization"] == "$REDACTED"
    assert entry["error"] == f"HTTPError: fixture HTTP {status_code}"


def test_seedance_submit_records_timeout_identity(monkeypatch, tmp_path):
    recorder, capture = make_capture(tmp_path, "submit")
    timeout = requests.Timeout("fixture submit timeout")

    def fake_post(url, **kwargs):
        capture.request.update({"method": "POST", "url": url, **kwargs})
        raise timeout

    monkeypatch.setattr(video_seedance.requests, "post", fake_post)
    client = SeedanceVideoClient(api_key="fixture-secret", base_url="https://fixture.invalid")

    with pytest.raises(requests.Timeout) as raised:
        client._submit_task("Fixture", None, "fixture-model", 5)
    capture.fail(raised.value)

    assert raised.value is timeout
    assert provider_trace_entries(recorder)[0]["error"] == "Timeout: fixture submit timeout"


def test_seedance_submit_records_malformed_payload_without_task_id(monkeypatch, tmp_path):
    recorder, capture = make_capture(tmp_path, "submit")

    def fake_post(url, **kwargs):
        capture.request.update({"method": "POST", "url": url, **kwargs})
        return FakeResponse({"unexpected": "payload"})

    monkeypatch.setattr(video_seedance.requests, "post", fake_post)
    client = SeedanceVideoClient(api_key="fixture-secret", base_url="https://fixture.invalid")

    with pytest.raises(RuntimeError, match="未返回任务 ID") as raised:
        client._submit_task("Fixture", None, "fixture-model", 5)
    capture.fail(raised.value)

    assert "未返回任务 ID" in provider_trace_entries(recorder)[0]["error"]


def run_poll(
    monkeypatch,
    tmp_path,
    payloads: list[dict],
    *,
    max_polls: int,
    interval: int,
) -> tuple[TraceRecorder, ProviderTraceCapture, SeedanceVideoClient]:
    recorder, capture = make_capture(tmp_path, "poll")
    responses = iter(payloads)

    def fake_get(url, **kwargs):
        payload = next(responses)
        capture.polling.append(
            {"request": {"method": "GET", "url": url, **kwargs}, "response": payload}
        )
        return FakeResponse(payload)

    def fake_sleep(seconds):
        capture.polling[-1]["sleep"] = seconds

    monkeypatch.setattr(video_seedance.requests, "get", fake_get)
    monkeypatch.setattr(video_seedance.time, "sleep", fake_sleep)
    client = SeedanceVideoClient(
        api_key="fixture-secret",
        base_url="https://fixture.invalid/api/v3",
        local_proxy="http://proxy-user:proxy-pass@fixture-proxy.invalid:8080",
    )
    capture.request.update(
        {"task_id": "task-fixture", "max_polls": max_polls, "interval": interval}
    )
    return recorder, capture, client


def test_seedance_poll_records_headers_timeout_proxies_and_sleep_sequence(monkeypatch, tmp_path):
    fixture = load_fixture("video-success.json")
    recorder, capture, client = run_poll(
        monkeypatch,
        tmp_path,
        fixture["poll"],
        max_polls=2,
        interval=3,
    )

    result = client._poll_until_done("task-fixture", max_polls=2, interval=3)
    capture.succeed(result)

    entry = provider_trace_entries(recorder)[0]
    assert result == "https://fixture.invalid/video.mp4"
    assert [poll.get("sleep") for poll in entry["polling"]] == [3, None]
    assert entry["polling"][0]["request"] == {
        "method": "GET",
        "url": "https://fixture.invalid/api/v3/contents/generations/tasks/task-fixture",
        "headers": {
            "Authorization": "$REDACTED",
            "Content-Type": "application/json",
        },
        "timeout": 30,
        "proxies": {
            "http": "http://$REDACTED@fixture-proxy.invalid:8080",
            "https": "http://$REDACTED@fixture-proxy.invalid:8080",
        },
    }


@pytest.mark.parametrize("status", ["failed", "expired"])
def test_seedance_poll_records_terminal_failures(status, monkeypatch, tmp_path):
    recorder, capture, client = run_poll(
        monkeypatch,
        tmp_path,
        [{"status": status, "error": {"message": "fixture rejected"}}],
        max_polls=1,
        interval=0,
    )

    with pytest.raises(RuntimeError, match="fixture rejected") as raised:
        client._poll_until_done("task-fixture", max_polls=1, interval=0)
    capture.fail(raised.value)

    assert status in provider_trace_entries(recorder)[0]["error"]


def test_seedance_poll_records_malformed_success_without_video_url(monkeypatch, tmp_path):
    recorder, capture, client = run_poll(
        monkeypatch,
        tmp_path,
        [{"status": "succeeded", "content": {}}],
        max_polls=1,
        interval=0,
    )

    with pytest.raises(RuntimeError, match="未返回视频 URL") as raised:
        client._poll_until_done("task-fixture", max_polls=1, interval=0)
    capture.fail(raised.value)

    assert "未返回视频 URL" in provider_trace_entries(recorder)[0]["error"]


def test_seedance_processing_reaches_timeout_after_repeated_polling(monkeypatch, tmp_path):
    recorder, capture, client = run_poll(
        monkeypatch,
        tmp_path,
        [{"status": "processing"}, {"status": "processing"}],
        max_polls=2,
        interval=2,
    )

    with pytest.raises(TimeoutError, match="task-fixture") as raised:
        client._poll_until_done("task-fixture", max_polls=2, interval=2)
    capture.fail(raised.value)

    entry = provider_trace_entries(recorder)[0]
    assert [poll["response"]["status"] for poll in entry["polling"]] == [
        "processing",
        "processing",
    ]
    assert [poll["sleep"] for poll in entry["polling"]] == [2, 2]
    assert entry["error"].startswith("TimeoutError:")


def test_seedance_cancelled_is_repolled_then_times_out_not_immediately_cancelled(
    monkeypatch,
    tmp_path,
):
    recorder, capture, client = run_poll(
        monkeypatch,
        tmp_path,
        [{"status": "cancelled"}, {"status": "cancelled"}],
        max_polls=2,
        interval=4,
    )

    with pytest.raises(TimeoutError, match="task-fixture") as raised:
        client._poll_until_done("task-fixture", max_polls=2, interval=4)
    capture.fail(raised.value)

    entry = provider_trace_entries(recorder)[0]
    assert [poll["response"]["status"] for poll in entry["polling"]] == [
        "cancelled",
        "cancelled",
    ]
    assert [poll["sleep"] for poll in entry["polling"]] == [4, 4]
    assert entry["error"].startswith("TimeoutError:")


def test_dashscope_video_routes_model_families_and_records_async_task_statuses(
    monkeypatch, tmp_path
):
    fixture = load_fixture("dashscope-video-success.json")
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder, capability="video", provider="dashscope", operation="generate_video"
    )

    class FakeVideoSynthesis:
        @classmethod
        def call(cls, **kwargs):
            capture.request.setdefault("calls", []).append(kwargs)
            return SimpleNamespace(status_code=200, code="OK", message="", output=fixture["submitted"])

        @classmethod
        def wait(cls, **kwargs):
            capture.polling.append({"status": fixture["submitted"]["task_status"]})
            capture.polling.append({"status": fixture["completed"]["task_status"]})
            return SimpleNamespace(status_code=200, code="OK", message="", output=fixture["completed"])

    class FakeDownload:
        status_code = 200

        @staticmethod
        def iter_content(chunk_size):
            yield b"video"

    monkeypatch.setattr(video_dashscope, "VideoSynthesis", FakeVideoSynthesis)
    monkeypatch.setattr(video_dashscope.requests, "get", lambda *args, **kwargs: FakeDownload())
    monkeypatch.setattr(video_dashscope.os.path, "exists", lambda _: True)
    client = DashscopeVideoClient(api_key="fixture-secret")
    output = tmp_path / "video.mp4"
    result = client.generate_video(
        prompt="motion", image_path="data:image/png;base64,input", save_path=str(output),
        model="wan2.7-i2v", duration=5, last_image_path="data:image/png;base64,last",
        audio_path="data:audio/wav;base64,audio",
    )
    capture.succeed(result)

    trace = provider_trace_entries(recorder)[0]
    assert trace["request"]["calls"] == [{
        "api_key": "$REDACTED", "model": "wan2.7-i2v", "prompt": "motion",
        "media": [
            {"type": "first_frame", "url": "$MEDIA"},
            {"type": "last_frame", "url": "$MEDIA"},
            {"type": "driving_audio", "url": "$MEDIA"},
        ], "duration": 5, "watermark": False,
    }]
    assert trace["polling"] == [{"status": "submitted"}, {"status": "succeeded"}]
    assert trace["result"] == "https://fixture.invalid/video.mp4?$REDACTED"


@pytest.mark.parametrize(
    ("model", "kwargs", "expected"),
    [
        ("wan2.7-t2v", {}, {"prompt": "motion", "duration": 5, "watermark": False}),
        (
            "wan2.7-r2v-2026-06-12",
            {
                "image_path": "data:image/png;base64,input",
                "reference_image_paths": ["data:image/png;base64,reference"],
                "reference_video_paths": ["data:video/mp4;base64,reference-video"],
                "reference_audio_path": "data:audio/wav;base64,voice",
            },
            {
                "media": [
                    {"type": "reference_image", "url": "$MEDIA", "reference_voice": "$MEDIA"},
                    {"type": "reference_image", "url": "$MEDIA"},
                    {"type": "reference_video", "url": "$MEDIA"},
                ]
            },
        ),
        (
            "wan2.7-videoedit",
            {
                "first_clip_path": "data:video/mp4;base64,clip",
                "reference_image_path": "data:image/png;base64,reference",
            },
            {"media": [{"type": "video", "url": "$MEDIA"}, {"type": "reference_image", "url": "$MEDIA"}]},
        ),
        (
            "wan2.6-i2v",
            {"image_path": "data:image/png;base64,input", "shot_type": "single"},
            {"img_url": "$MEDIA", "shot_type": "single"},
        ),
    ],
)
def test_dashscope_video_model_families_build_exact_input_shapes(
    monkeypatch, tmp_path, model, kwargs, expected
):
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder, capability="video", provider="dashscope", operation="submit"
    )

    class FakeVideoSynthesis:
        @classmethod
        def call(cls, **call_kwargs):
            capture.request["sdk_call"] = call_kwargs
            return SimpleNamespace(
                status_code=200,
                code="OK",
                message="",
                output={"video_url": "https://fixture.invalid/video.mp4"},
            )

    class FakeDownload:
        status_code = 200

        @staticmethod
        def iter_content(chunk_size):
            yield b"video"

    monkeypatch.setattr(video_dashscope, "VideoSynthesis", FakeVideoSynthesis)
    monkeypatch.setattr(video_dashscope.requests, "get", lambda *args, **kwargs: FakeDownload())
    monkeypatch.setattr(video_dashscope.os.path, "exists", lambda _: True)
    client = DashscopeVideoClient(api_key="fixture-secret")
    call_kwargs = {
        "prompt": "motion",
        "image_path": None,
        "save_path": str(tmp_path / "video.mp4"),
        "model": model,
        "duration": 5,
        **kwargs,
    }
    result = client.generate_video(**call_kwargs)
    capture.succeed(result)

    request = provider_trace_entries(recorder)[0]["request"]["sdk_call"]
    assert request["api_key"] == "$REDACTED"
    assert request["model"] == model
    assert request["prompt"] == "motion"
    assert request["duration"] == 5
    assert request["watermark"] is False
    assert {key: request[key] for key in expected} == expected


def test_provider_trace_redacts_audio_data_urls(tmp_path):
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder, capability="video", provider="dashscope", operation="submit"
    )
    capture.request["audio"] = "data:audio/wav;base64,fixture-audio"
    capture.succeed({"audio": "data:audio/wav;base64,fixture-audio"})

    trace = provider_trace_entries(recorder)[0]
    assert trace["request"]["audio"] == "$MEDIA"
    assert trace["result"] == {"audio": "$MEDIA"}


def test_kling_records_jwt_claims_image_request_and_polling_statuses(
    monkeypatch, tmp_path
):
    fixture = load_fixture("kling-video-success.json")
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder, capability="video", provider="kling", operation="submit"
    )

    class FakeResponse:
        ok = True
        status_code = 200
        text = ""

        @staticmethod
        def json():
            return fixture["submit"]

    class FakeSession:
        def post(self, url, **kwargs):
            capture.request.update(
                {"endpoint": url.split(".invalid")[-1], **kwargs["json"]}
            )
            return FakeResponse()

    monkeypatch.setattr(video_kling, "_build_session", lambda max_retries=3: FakeSession())
    monkeypatch.setattr(video_kling.time, "time", lambda: 1_720_000_000)
    monkeypatch.setattr(video_kling.jwt, "encode", lambda payload, key, algorithm: capture.request.update({"jwt": payload}) or "fixture-jwt")
    monkeypatch.setattr(KlingVideoClient, "_encode_image", staticmethod(lambda _: "data:image/png;base64,input"))
    monkeypatch.setattr(video_kling.os.path, "exists", lambda _: True)
    client = KlingVideoClient(access_key="fixture-access", secret_key="fixture-secret", base_url="https://fixture.invalid")
    statuses = iter(fixture["poll"])
    monkeypatch.setattr(video_kling.time, "sleep", lambda _: None)
    monkeypatch.setattr(
        client,
        "_query_task",
        lambda task_id, endpoint: capture.polling.append(
            {"status": (status := next(statuses))["task_status"]}
        ) or status,
    )
    monkeypatch.setattr(client, "_download_video", lambda url, path: None)
    result = client.generate_video("camera move", "image.png", str(tmp_path / "video.mp4"), duration=5, sound="on")
    capture.succeed(result)

    trace = provider_trace_entries(recorder)[0]
    assert trace["request"] == {
        "endpoint": "/v1/videos/image2video", "model_name": "kling-v3", "mode": "pro",
        "duration": "5", "sound": "on", "prompt": "camera move", "image": "$MEDIA",
        "jwt": {"iss": "$REDACTED", "iat": 1720000000, "exp": 1720001800, "nbf": 1719999995},
    }
    assert trace["polling"] == [
        {"status": "submitted"}, {"status": "processing"}, {"status": "succeed"},
    ]
    assert trace["result"] == "https://fixture.invalid/video.mp4?$REDACTED"


@pytest.mark.parametrize(
    ("model", "duration", "sound", "mode", "expected"),
    [
        ("kling-v3", "1", "on", "pro", {"endpoint": "/v1/videos/text2video", "duration": "3", "mode": "pro", "sound": "on", "aspect_ratio": "9:16"}),
        ("kling-v2-6", "9", "on", "std", {"endpoint": "/v1/videos/text2video", "duration": "10", "mode": "pro", "sound": "on", "aspect_ratio": "9:16"}),
        ("kling-v2-5-turbo", "9", "on", "std", {"endpoint": "/v1/videos/text2video", "duration": "10", "mode": "std", "aspect_ratio": "9:16"}),
    ],
)
def test_kling_text_endpoint_clamps_duration_and_applies_model_sound_rules(
    monkeypatch, tmp_path, model, duration, sound, mode, expected
):
    fixture = load_fixture("kling-video-success.json")
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder, capability="video", provider="kling", operation="submit"
    )

    class FakeResponse:
        ok = True
        status_code = 200

        @staticmethod
        def json():
            return fixture["submit"]

    class FakeSession:
        def post(self, url, **kwargs):
            capture.request.update({"endpoint": url.split(".invalid")[-1], **kwargs["json"]})
            return FakeResponse()

    monkeypatch.setattr(video_kling, "_build_session", lambda max_retries=3: FakeSession())
    monkeypatch.setattr(video_kling.jwt, "encode", lambda *args, **kwargs: "fixture-jwt")
    client = KlingVideoClient(access_key="fixture-access", secret_key="fixture-secret", base_url="https://fixture.invalid")
    task_id = client._submit_task(None, prompt="camera move", model_name=model, duration=duration, sound=sound, mode=mode, aspect_ratio="9:16")
    capture.succeed(task_id)

    request = provider_trace_entries(recorder)[0]["request"]
    for key, value in expected.items():
        assert request[key] == value
    assert request["model_name"] == model
    assert request["prompt"] == "camera move"


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        ("kling-v3", "kling"),
        ("doubao-seedance-2-0", "seedance"),
        ("wan2.7-i2v", "dashscope"),
    ],
)
def test_video_client_routes_models_to_exact_direct_media_client(monkeypatch, model, expected):
    calls = []

    class FakeDashscope:
        def generate_video(self, **kwargs):
            calls.append(("dashscope", kwargs))
            return "https://fixture.invalid/dashscope.mp4"

    class FakeKling:
        def generate_video(self, **kwargs):
            calls.append(("kling", kwargs))
            return "https://fixture.invalid/kling.mp4"

    class FakeSeedance:
        def generate_video(self, **kwargs):
            calls.append(("seedance", kwargs))
            return "https://fixture.invalid/seedance.mp4"

    client = VideoClient(dashscope_api_key="dash", kling_access_key="access", kling_secret_key="secret", ark_api_key="ark")
    client._dashscope_client = FakeDashscope()
    client._kling_client = FakeKling()
    client._seedance_client = FakeSeedance()
    assert client.generate_video("route", None, "output.mp4", model=model) == f"https://fixture.invalid/{expected}.mp4"
    assert calls[0][0] == expected
    assert calls[0][1]["model"] == model
