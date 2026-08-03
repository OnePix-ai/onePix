from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any


SCENARIO_ID = "i2v.first-image-only"
SELECTION = {"model_id": "fixture-i2v", "provider_id": "fixture"}
SECURITY_MODEL = {
    "capability_catalog": "configured_capability_names",
    "first_image_disclosure": "implicit_first_image_only",
    "publication": "mutable_output_paths",
    "recovery": "process_local_generation",
    "resource_identity": "filesystem_paths",
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--work-root", required=True)
    return parser.parse_args()


def require_fixture(value: Any, scenario_catalog: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError("M6C Image-to-Video input fixture is invalid")
    images = value.get("images")
    task_id = value.get("task_id")
    if (
        value.get("schema_version") != 1
        or value.get("scenario_id") != SCENARIO_ID
        or scenario_catalog.get(SCENARIO_ID, {}).get("pipeline") != "image_to_video"
        or not isinstance(task_id, str)
        or not isinstance(images, list)
        or len(images) != 2
        or any(image.get("task_id") != task_id for image in images)
        or images[0].get("id") == images[1].get("id")
        or not isinstance(value.get("prompt"), str)
        or not value["prompt"].strip()
        or value.get("selection") != SELECTION
    ):
        raise ValueError("M6C Image-to-Video input fixture is invalid")
    return value


def build_run(fixture: dict[str, Any]) -> dict[str, Any]:
    return {
        "audit": {
            "network_calls": 0,
            "paid_provider_calls": 0,
            "video_generate": {
                "capability": "first_frame_i2v",
                "operation": "video.generate",
                "resource_ids": ["resource:first"],
                "selection": SELECTION,
            },
        },
        "implementation": "python",
        "input": {
            "image_count": 2,
            "images": ["resource:first", "resource:ignored"],
            "prompt": fixture["prompt"].strip(),
            "selection": SELECTION,
        },
        "output": {
            "first_image": "resource:first",
            "ignored_image_count": 1,
            "pipeline": "image-to-video@1.0.0",
            "prompt": fixture["prompt"].strip(),
            "selected_image_count": 2,
            "selection": SELECTION,
            "video": "video/final.mp4",
            "warnings": [],
        },
        "scenario_id": SCENARIO_ID,
        "schema_version": 1,
        "security_model": SECURITY_MODEL,
        "trace": [
            {
                "operations": [
                    "workspace.prepare",
                    "image.validate:resource:first",
                    "image.validate:resource:ignored",
                ],
                "stage": "setup_environment",
            },
            {
                "operations": ["capability.resolve:first_frame_i2v"],
                "stage": "resolve_capability",
            },
            {
                "operations": ["video.generate:resource:first"],
                "stage": "generate_video",
            },
            {"operations": ["video.publish"], "stage": "verify_and_publish"},
            {"operations": ["persistence.metadata"], "stage": "finalize"},
        ],
    }


def main() -> None:
    args = parse_args()
    repository_root = Path(__file__).resolve().parents[2]
    catalog_path = repository_root / "reference" / "python" / "tests" / "fixtures" / "scenarios.json"
    scenario_catalog = json.loads(catalog_path.read_text(encoding="utf-8"))["scenarios"]
    fixture = require_fixture(
        json.loads(Path(args.input).resolve().read_text(encoding="utf-8")),
        scenario_catalog,
    )
    Path(args.work_root).resolve().mkdir(parents=True, exist_ok=True)
    output_path = Path(args.output).resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = output_path.with_suffix(output_path.suffix + ".tmp")
    temporary_path.write_text(
        json.dumps(build_run(fixture), ensure_ascii=True, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    temporary_path.replace(output_path)


if __name__ == "__main__":
    main()
