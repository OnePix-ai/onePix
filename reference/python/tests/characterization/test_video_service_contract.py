import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from scripts.characterization.generate_media_fixtures import generate_media_fixtures
from scripts.characterization.probe_media import normalize_probe, probe_media

from pixelle_video.services.video import VideoService


def test_normalize_probe_keeps_only_stable_media_semantics():
    raw = {
        "format": {
            "duration": "1.23456",
            "filename": "/machine/path/input.mp4",
            "format_name": "mov,mp4,m4a,3gp,3g2,mj2",
            "tags": {"encoder": "machine-specific"},
        },
        "streams": [
            {
                "index": 1,
                "codec_type": "audio",
                "codec_name": "aac",
                "sample_rate": "48000",
                "channels": 1,
                "duration": "1.1",
                "tags": {"language": "und"},
            },
            {
                "index": 0,
                "codec_type": "video",
                "codec_name": "h264",
                "width": 640,
                "height": 360,
                "r_frame_rate": "30/1",
                "pix_fmt": "yuv420p",
            },
        ],
    }

    assert normalize_probe(raw) == {
        "format": {
            "duration": 1.235,
            "format_name": "mov,mp4,m4a,3gp,3g2,mj2",
        },
        "streams": [
            {
                "channels": 1,
                "codec_name": "aac",
                "codec_type": "audio",
                "sample_rate": "48000",
            },
            {
                "codec_name": "h264",
                "codec_type": "video",
                "height": 360,
                "r_frame_rate": "30/1",
                "width": 640,
            },
        ],
    }


def test_probe_media_invokes_ffprobe_without_a_shell(tmp_path: Path, monkeypatch):
    media_path = tmp_path / "input.mp4"
    media_path.write_bytes(b"fixture")
    calls: list[dict] = []

    def fake_run(command, **kwargs):
        calls.append({"command": command, **kwargs})
        return SimpleNamespace(
            stdout=json.dumps(
                {
                    "format": {"duration": "1", "format_name": "mov,mp4"},
                    "streams": [],
                }
            )
        )

    monkeypatch.setattr("scripts.characterization.probe_media.subprocess.run", fake_run)

    assert probe_media(media_path, ffprobe="fixture-ffprobe") == {
        "format": {"duration": 1.0, "format_name": "mov,mp4"},
        "streams": [],
    }
    assert calls == [
        {
            "command": [
                "fixture-ffprobe",
                "-v",
                "error",
                "-show_entries",
                (
                    "format=duration,format_name:"
                    "stream=index,codec_type,codec_name,width,height,r_frame_rate,"
                    "sample_rate,channels"
                ),
                "-of",
                "json",
                str(media_path),
            ],
            "check": True,
            "capture_output": True,
            "text": True,
            "timeout": 30,
        }
    ]


def test_normalize_probe_rejects_missing_required_format_fields():
    with pytest.raises(ValueError, match="duration"):
        normalize_probe({"format": {"format_name": "mov"}, "streams": []})


@pytest.fixture(scope="module")
def generated_media(tmp_path_factory):
    output_dir = tmp_path_factory.mktemp("media-fixtures")
    manifest = generate_media_fixtures(output_dir, force=True)
    return output_dir, manifest


def test_generate_media_fixtures_creates_decodable_versioned_manifest(generated_media):
    output_dir, manifest = generated_media

    assert manifest["schema_version"] == 1
    assert {record["path"] for record in manifest["files"]} == {
        "bgm.wav",
        "input.mp4",
        "segment-1.mp4",
        "segment-2.mp4",
    }
    for record in manifest["files"]:
        assert (output_dir / record["path"]).is_file()
        assert record["size"] > 0
        assert len(record["sha256"]) == 64
        assert record["probe"]["format"]["duration"] > 0

    input_probe = probe_media(output_dir / "input.mp4")
    video = next(stream for stream in input_probe["streams"] if stream["codec_type"] == "video")
    audio = next(stream for stream in input_probe["streams"] if stream["codec_type"] == "audio")
    assert (video["width"], video["height"], video["r_frame_rate"]) == (640, 360, "30/1")
    assert (audio["sample_rate"], audio["channels"]) == ("48000", 1)


def test_generate_media_fixtures_refuses_implicit_overwrite(generated_media):
    output_dir, _ = generated_media

    with pytest.raises(FileExistsError, match="Refusing to overwrite media fixtures"):
        generate_media_fixtures(output_dir)


def test_video_service_rejects_empty_input(tmp_path: Path):
    with pytest.raises(ValueError, match="Videos list cannot be empty"):
        VideoService().concat_videos([], str(tmp_path / "empty.mp4"))


def test_video_service_single_input_is_copied_byte_for_byte(generated_media, tmp_path: Path):
    output_dir, _ = generated_media
    source = output_dir / "segment-1.mp4"
    target = tmp_path / "single.mp4"

    result = VideoService().concat_videos([str(source)], str(target))

    assert result == str(target)
    assert target.read_bytes() == source.read_bytes()


def test_video_service_concatenates_multiple_segments(generated_media, tmp_path: Path):
    output_dir, _ = generated_media
    target = tmp_path / "concat.mp4"

    result = VideoService().concat_videos(
        [str(output_dir / "segment-1.mp4"), str(output_dir / "segment-2.mp4")],
        str(target),
    )

    assert result == str(target)
    summary = probe_media(target)
    assert abs(summary["format"]["duration"] - 1.0) <= 0.2
    assert [stream["codec_type"] for stream in summary["streams"]] == ["audio", "video"]


@pytest.mark.parametrize("mode", ["once", "loop"])
def test_video_service_adds_bgm_for_both_current_modes(
    mode,
    generated_media,
    tmp_path: Path,
):
    output_dir, _ = generated_media
    target = tmp_path / f"bgm-{mode}.mp4"

    result = VideoService().concat_videos(
        [str(output_dir / "segment-1.mp4"), str(output_dir / "segment-2.mp4")],
        str(target),
        bgm_path=str(output_dir / "bgm.wav"),
        bgm_volume=0.2,
        bgm_mode=mode,
    )

    assert result == str(target)
    summary = probe_media(target)
    assert abs(summary["format"]["duration"] - 1.0) <= 0.2
    assert [stream["codec_type"] for stream in summary["streams"]] == ["audio", "video"]


def test_video_service_maps_invalid_media_to_runtime_error(tmp_path: Path):
    first = tmp_path / "first.mp4"
    second = tmp_path / "second.mp4"
    first.write_text("not media", encoding="utf-8")
    second.write_text("not media", encoding="utf-8")

    with pytest.raises(RuntimeError, match="Failed to concatenate videos"):
        VideoService().concat_videos([str(first), str(second)], str(tmp_path / "bad.mp4"))
