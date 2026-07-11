import hashlib
import json
import math
import subprocess
import sys
from array import array
from pathlib import Path
from types import SimpleNamespace

import pytest
from scripts.characterization.generate_media_fixtures import generate_media_fixtures
from scripts.characterization.probe_media import normalize_probe, probe_media

from pixelle_video.services.video import VideoService

MEDIA_FIXTURES = Path(__file__).parents[1] / "fixtures" / "media"


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _video_stream(summary: dict[str, object]) -> dict[str, object]:
    return next(
        stream
        for stream in summary["streams"]
        if stream["codec_type"] == "video"
    )


def _assert_fixture_video_contract(summary: dict[str, object]) -> None:
    video = _video_stream(summary)
    assert (video["width"], video["height"], video["r_frame_rate"]) == (
        640,
        360,
        "30/1",
    )


def _audio_tone_power(
    path: Path,
    *,
    start: float,
    duration: float,
    frequency: float,
) -> float:
    sample_rate = 48_000
    completed = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            str(start),
            "-t",
            str(duration),
            "-i",
            str(path),
            "-map",
            "0:a:0",
            "-ac",
            "1",
            "-ar",
            str(sample_rate),
            "-f",
            "f32le",
            "pipe:1",
        ],
        check=True,
        capture_output=True,
        timeout=30,
    )
    samples = array("f")
    samples.frombytes(completed.stdout)
    assert samples

    angular_step = 2 * math.pi * frequency / sample_rate
    cosine = sum(
        sample * math.cos(angular_step * index)
        for index, sample in enumerate(samples)
    )
    sine = sum(
        sample * math.sin(angular_step * index)
        for index, sample in enumerate(samples)
    )
    return (cosine * cosine + sine * sine) / (len(samples) * len(samples))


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


def test_normalize_probe_orders_secondary_same_codec_streams_by_index():
    raw = {
        "format": {"duration": "1", "format_name": "matroska"},
        "streams": [
            {
                "index": 4,
                "codec_type": "audio",
                "codec_name": "aac",
                "sample_rate": "48000",
                "channels": 2,
            },
            {
                "index": 2,
                "codec_type": "audio",
                "codec_name": "aac",
                "sample_rate": "44100",
                "channels": 1,
            },
        ],
    }

    assert normalize_probe(raw)["streams"] == [
        {
            "channels": 1,
            "codec_name": "aac",
            "codec_type": "audio",
            "sample_rate": "44100",
        },
        {
            "channels": 2,
            "codec_name": "aac",
            "codec_type": "audio",
            "sample_rate": "48000",
        },
    ]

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


def test_generate_media_fixtures_supports_direct_script_invocation(tmp_path: Path):
    script = (
        Path(__file__).parents[2]
        / "scripts"
        / "characterization"
        / "generate_media_fixtures.py"
    )
    output_dir = tmp_path / "cli-media"

    completed = subprocess.run(
        [sys.executable, str(script), "--output", str(output_dir), "--force"],
        check=True,
        capture_output=True,
        text=True,
        timeout=90,
    )

    manifest = json.loads(completed.stdout)
    assert manifest["schema_version"] == 1
    assert [command[-1] for command in manifest["commands"]] == [
        "$OUTPUT/input.mp4",
        "$OUTPUT/segment-1.mp4",
        "$OUTPUT/segment-2.mp4",
        "$OUTPUT/bgm.wav",
    ]
    assert output_dir.as_posix() not in completed.stdout
    assert output_dir.resolve().as_posix() not in completed.stdout
    assert (output_dir / "manifest.json").is_file()


def test_generate_media_fixtures_is_deterministic_across_symlinked_output_roots(
    tmp_path: Path,
):
    output_dirs = []
    for suffix in ("a", "b"):
        real_parent = tmp_path / f"real-{suffix}"
        real_parent.mkdir()
        alias_parent = tmp_path / f"alias-{suffix}"
        alias_parent.symlink_to(real_parent, target_is_directory=True)
        output_dirs.append(alias_parent / "media")

    manifests = [
        generate_media_fixtures(output_dir, force=True)
        for output_dir in output_dirs
    ]

    assert manifests[0] == manifests[1]
    assert (output_dirs[0] / "manifest.json").read_bytes() == (
        output_dirs[1] / "manifest.json"
    ).read_bytes()
    for output_dir, manifest in zip(output_dirs, manifests, strict=True):
        serialized = json.dumps(manifest, sort_keys=True)
        assert [command[-1] for command in manifest["commands"]] == [
            "$OUTPUT/input.mp4",
            "$OUTPUT/segment-1.mp4",
            "$OUTPUT/segment-2.mp4",
            "$OUTPUT/bgm.wav",
        ]
        assert output_dir.as_posix() not in serialized
        assert output_dir.resolve().as_posix() not in serialized


def test_committed_media_fixtures_match_versioned_manifest():
    manifest = json.loads((MEDIA_FIXTURES / "manifest.json").read_text(encoding="utf-8"))

    assert manifest["schema_version"] == 1
    for record in manifest["files"]:
        fixture = MEDIA_FIXTURES / record["path"]
        assert fixture.stat().st_size == record["size"]
        assert _sha256(fixture) == record["sha256"]
        assert probe_media(fixture) == record["probe"]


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
    _assert_fixture_video_contract(summary)


def test_video_service_replaces_existing_output(generated_media, tmp_path: Path):
    output_dir, _ = generated_media
    target = tmp_path / "existing.mp4"
    target.write_bytes(b"old output")

    result = VideoService().concat_videos(
        [str(output_dir / "segment-1.mp4"), str(output_dir / "segment-2.mp4")],
        str(target),
    )

    assert result == str(target)
    assert target.read_bytes() != b"old output"
    _assert_fixture_video_contract(probe_media(target))


def test_video_service_maps_missing_input_to_runtime_error(generated_media, tmp_path: Path):
    output_dir, _ = generated_media

    with pytest.raises(RuntimeError, match="Failed to concatenate videos"):
        VideoService().concat_videos(
            [str(tmp_path / "missing.mp4"), str(output_dir / "segment-1.mp4")],
            str(tmp_path / "missing-input.mp4"),
        )


def test_video_service_distinguishes_once_and_loop_bgm_modes(generated_media, tmp_path: Path):
    output_dir, _ = generated_media
    targets = {mode: tmp_path / f"bgm-{mode}.mp4" for mode in ("once", "loop")}

    for mode, target in targets.items():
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
        _assert_fixture_video_contract(summary)

    once_tail_power = _audio_tone_power(
        targets["once"], start=0.65, duration=0.25, frequency=220
    )
    loop_tail_power = _audio_tone_power(
        targets["loop"], start=0.65, duration=0.25, frequency=220
    )
    assert loop_tail_power > once_tail_power * 10


def test_video_service_maps_invalid_media_to_runtime_error(tmp_path: Path):
    first = tmp_path / "first.mp4"
    second = tmp_path / "second.mp4"
    first.write_text("not media", encoding="utf-8")
    second.write_text("not media", encoding="utf-8")

    with pytest.raises(RuntimeError, match="Failed to concatenate videos"):
        VideoService().concat_videos([str(first), str(second)], str(tmp_path / "bad.mp4"))
