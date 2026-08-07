from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any


SCENARIO_ID = "action-transfer.duration-limit"
SELECTION = {"model_id": "fixture-action-transfer", "provider_id": "fixture"}
SECURITY_MODEL = {
    "capability_catalog": "configured_action_transfer_ability",
    "duration_source": "caller_supplied_duration",
    "publication": "mutable_output_paths",
    "recovery": "process_local_generation",
    "resource_identity": "filesystem_paths",
    "resource_selection": "pipeline_path_parameters",
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--work-root", required=True)
    return parser.parse_args()


def require_fixture(value: Any, scenario_catalog: dict[str, Any]) -> dict[str, Any]:
    scenario = scenario_catalog.get(SCENARIO_ID, {})
    if not isinstance(value, dict):
        raise ValueError("M6D Action Transfer input fixture is invalid")
    task_id = value.get("task_id")
    character_image = value.get("character_image")
    reference_video = value.get("reference_video")
    if (
        value.get("schema_version") != 1
        or value.get("scenario_id") != SCENARIO_ID
        or scenario.get("pipeline") != "action_transfer"
        or scenario.get("input") != "fixtures/assets/reference.mp4"
        or scenario.get("params", {}).get("character") != "fixtures/assets/character.png"
        or scenario.get("params", {}).get("duration") != 30.9
        or "video" not in scenario.get("expected_capabilities", [])
        or value.get("reference_duration_seconds") != 30.9
        or not isinstance(task_id, str)
        or not isinstance(character_image, dict)
        or not isinstance(reference_video, dict)
        or character_image.get("task_id") != task_id
        or reference_video.get("task_id") != task_id
        or character_image.get("id") == reference_video.get("id")
        or not isinstance(value.get("prompt"), str)
        or not value["prompt"].strip()
        or value.get("selection") != SELECTION
    ):
        raise ValueError("M6D Action Transfer input fixture is invalid")
    return value


def build_run(fixture: dict[str, Any]) -> dict[str, Any]:
    prompt = fixture["prompt"].strip()
    video_generate = {
        "capability": "action_transfer",
        "operation": "video.generate",
        "provider_duration_seconds": 10,
        "reference_window_seconds": 30,
        "resource_ids": [
            "resource:reference-video",
            "resource:character-image",
        ],
        "roles": ["first_clip", "reference_image"],
        "selection": SELECTION,
    }
    return {
        "audit": {
            "network_calls": 0,
            "paid_provider_calls": 0,
            "video_generate": video_generate,
        },
        "implementation": "python",
        "input": {
            "character_image": "resource:character-image",
            "declared_reference_duration_seconds": 30.9,
            "prompt": prompt,
            "reference_video": "resource:reference-video",
            "selection": SELECTION,
        },
        "output": {
            "character_image": "resource:character-image",
            "pipeline": "action-transfer@1.0.0",
            "prompt": prompt,
            "provider_duration_seconds": 10,
            "reference_video": "resource:reference-video",
            "reference_window_seconds": 30,
            "selection": SELECTION,
            "source": "direct",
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
                    "inputs.inspect:resource:character-image:resource:reference-video:30",
                ],
                "stage": "setup_environment",
            },
            {
                "operations": ["capability.resolve:action_transfer:10"],
                "stage": "resolve_capability",
            },
            {
                "operations": [
                    "video.generate:resource:reference-video:resource:character-image:10"
                ],
                "stage": "generate_video",
            },
            {"operations": ["video.publish"], "stage": "verify_and_publish"},
            {"operations": ["persistence.metadata"], "stage": "finalize"},
        ],
    }


def main() -> None:
    args = parse_args()
    repository_root = Path(__file__).resolve().parents[2]
    catalog_path = (
        repository_root
        / "reference"
        / "python"
        / "tests"
        / "fixtures"
        / "scenarios.json"
    )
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
