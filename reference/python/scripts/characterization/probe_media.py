from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

FORMAT_FIELDS = ("format_name",)
STREAM_FIELDS = (
    "codec_type",
    "codec_name",
    "width",
    "height",
    "r_frame_rate",
    "sample_rate",
    "channels",
)


def normalize_probe(raw: dict[str, object]) -> dict[str, object]:
    format_data = raw.get("format")
    if not isinstance(format_data, dict) or "duration" not in format_data:
        raise ValueError("ffprobe format.duration is required")
    if "format_name" not in format_data:
        raise ValueError("ffprobe format.format_name is required")

    normalized_format: dict[str, object] = {
        "duration": round(float(format_data["duration"]), 3),
    }
    for field in FORMAT_FIELDS:
        normalized_format[field] = format_data[field]

    streams = raw.get("streams", [])
    if not isinstance(streams, list):
        raise ValueError("ffprobe streams must be a list")

    sorted_streams = sorted(
        (stream for stream in streams if isinstance(stream, dict)),
        key=lambda stream: (str(stream.get("codec_type", "")), int(stream.get("index", 0))),
    )
    normalized_streams = [
        {
            field: stream[field]
            for field in STREAM_FIELDS
            if field in stream
        }
        for stream in sorted_streams
    ]
    return {"format": normalized_format, "streams": normalized_streams}


def probe_media(path: Path, ffprobe: str = "ffprobe") -> dict[str, object]:
    completed = subprocess.run(
        [
            ffprobe,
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
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=30,
    )
    return normalize_probe(json.loads(completed.stdout))


def main() -> int:
    parser = argparse.ArgumentParser(description="Print a normalized ffprobe media summary")
    parser.add_argument("path", type=Path)
    parser.add_argument("--ffprobe", default="ffprobe")
    args = parser.parse_args()
    print(json.dumps(probe_media(args.path, ffprobe=args.ffprobe), indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
