import json
from pathlib import Path
from types import SimpleNamespace

from pixelle_video.services.api_services import vlm_dashscope
from pixelle_video.services.api_services.vlm_dashscope import QwenVLClient

from ..support.provider_trace import ProviderTraceCapture, provider_trace_entries
from ..support.trace import TraceRecorder

FIXTURES = Path(__file__).parents[2] / "fixtures" / "providers"


def test_dashscope_vision_preserves_text_image_video_content_order(monkeypatch, tmp_path):
    fixture = json.loads((FIXTURES / "vision-success.json").read_text(encoding="utf-8"))
    recorder = TraceRecorder.for_root(tmp_path)
    capture = ProviderTraceCapture(
        recorder, capability="vision", provider="dashscope", operation="chat"
    )

    class FakeConversation:
        @classmethod
        def call(cls, **kwargs):
            capture.request["sdk_call"] = kwargs
            return SimpleNamespace(
                status_code=fixture["status_code"],
                output=SimpleNamespace(
                    choices=[
                        SimpleNamespace(
                            message=SimpleNamespace(content=[fixture["content"]])
                        )
                    ]
                ),
            )

    monkeypatch.setattr(vlm_dashscope, "dashscope", SimpleNamespace(api_key=None))
    monkeypatch.setattr(vlm_dashscope, "MultiModalConversation", FakeConversation)
    result = QwenVLClient(api_key="fixture-secret").chat(
        text="describe motion",
        images=["data:image/png;base64,fixture-image"],
        videos=["data:video/mp4;base64,fixture-video"],
        model="qwen3.5-vl-plus",
        parameters={"temperature": 0.2},
    )
    capture.succeed(result)

    assert result == fixture["content"]["text"]
    trace = provider_trace_entries(recorder)[0]
    assert trace["request"] == {
        "sdk_call": {
            "api_key": "$REDACTED",
            "enable_thinking": False,
            "model": "qwen3.5-vl-plus",
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"text": "describe motion"},
                        {"image": "$MEDIA"},
                        {"video": "$MEDIA"},
                    ],
                }
            ],
            "temperature": 0.2,
        }
    }
    assert trace["polling"] == []
    assert trace["result"] == "fixture vision result"
