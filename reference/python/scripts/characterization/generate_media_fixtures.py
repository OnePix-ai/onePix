from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
from pathlib import Path

if __package__:
    from .probe_media import probe_media
else:
    from probe_media import probe_media

MEDIA_FILES = ("input.mp4", "segment-1.mp4", "segment-2.mp4", "bgm.wav")


def _run(command: list[str]) -> None:
    subprocess.run(command, check=True, capture_output=True, text=True, timeout=60)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _video_command(
    ffmpeg: str,
    output: Path,
    *,
    color: str,
    frequency: int,
    duration: float,
) -> list[str]:
    return [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        f"color=c={color}:s=640x360:r=30:d={duration}",
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency={frequency}:sample_rate=48000:duration={duration}",
        "-shortest",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "30",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "96k",
        "-metadata",
        "creation_time=1970-01-01T00:00:00Z",
        "-movflags",
        "+faststart",
        "-y",
        str(output),
    ]


def generate_media_fixtures(
    output_dir: Path,
    *,
    ffmpeg: str = "ffmpeg",
    ffprobe: str = "ffprobe",
    force: bool = False,
) -> dict[str, object]:
    output_dir = output_dir.resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    existing = [name for name in (*MEDIA_FILES, "manifest.json") if (output_dir / name).exists()]
    if existing and not force:
        raise FileExistsError(f"Refusing to overwrite media fixtures: {', '.join(existing)}")
    if force:
        for name in existing:
            (output_dir / name).unlink()

    commands = [
        _video_command(ffmpeg, output_dir / "input.mp4", color="0x335577", frequency=440, duration=1.0),
        _video_command(ffmpeg, output_dir / "segment-1.mp4", color="0x663344", frequency=330, duration=0.5),
        _video_command(ffmpeg, output_dir / "segment-2.mp4", color="0x336644", frequency=550, duration=0.5),
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=220:sample_rate=48000:duration=0.4",
            "-c:a",
            "pcm_s16le",
            "-y",
            str(output_dir / "bgm.wav"),
        ],
    ]
    for command in commands:
        _run(command)

    version = subprocess.run(
        [ffmpeg, "-version"],
        check=True,
        capture_output=True,
        text=True,
        timeout=10,
    ).stdout.splitlines()[0]
    files = []
    for name in MEDIA_FILES:
        path = output_dir / name
        files.append(
            {
                "path": name,
                "size": path.stat().st_size,
                "sha256": _sha256(path),
                "probe": probe_media(path, ffprobe=ffprobe),
            }
        )
    root = output_dir.as_posix()
    manifest: dict[str, object] = {
        "schema_version": 1,
        "ffmpeg_version": version,
        "commands": [
            [part.replace(root, "$OUTPUT") for part in command]
            for command in commands
        ],
        "files": files,
    }
    (output_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=True, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate deterministic media fixtures")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--ffprobe", default="ffprobe")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    manifest = generate_media_fixtures(
        args.output,
        ffmpeg=args.ffmpeg,
        ffprobe=args.ffprobe,
        force=args.force,
    )
    print(json.dumps(manifest, ensure_ascii=True, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
