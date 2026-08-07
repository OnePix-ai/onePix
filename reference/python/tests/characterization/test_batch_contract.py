from types import SimpleNamespace

from web.utils.batch_manager import SimpleBatchManager


def test_batch_is_serial_and_continues_after_failure():
    calls = []

    class FakePixelle:
        async def generate_video(self, **params):
            calls.append(("start", params["text"]))
            if params["text"] == "fixture failure":
                raise RuntimeError("fixture failure")
            calls.append(("complete", params["text"]))
            return SimpleNamespace(
                video_path=f"output/{params['text']}/final.mp4"
            )

    result = SimpleBatchManager().execute_batch(
        FakePixelle(),
        ["first", "fixture failure", "third"],
        {"title_prefix": "Batch"},
    )

    assert calls == [
        ("start", "first"),
        ("complete", "first"),
        ("start", "fixture failure"),
        ("start", "third"),
        ("complete", "third"),
    ]
    assert [item["index"] for item in result["results"]] == [1, 3]
    assert [item["index"] for item in result["errors"]] == [2]
