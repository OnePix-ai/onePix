from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any


SCENARIO_IDS = {
    "digital-human.character",
    "digital-human.custom",
    "digital-human.product",
}
SECURITY_MODEL = {
    "provider_paths": "branch_specific",
    "publication": "mutable_output_paths",
    "resource_identity": "filesystem_paths",
    "role_input": "path_lists",
    "product_operations": "combined_generation",
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--work-root", required=True)
    return parser.parse_args()


def require_fixture(value: Any, scenario_catalog: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError("M6B Digital Human input fixture is invalid")
    scenario_id = value.get("scenario_id")
    task_id = value.get("task_id")
    mode = value.get("mode")
    if (
        value.get("schema_version") != 1
        or scenario_id not in SCENARIO_IDS
        or scenario_catalog.get(scenario_id, {}).get("pipeline") != "digital_human"
        or mode not in {"custom", "product"}
        or not isinstance(task_id, str)
        or value.get("character", {}).get("task_id") != task_id
        or not isinstance(value.get("script"), str)
        or not isinstance(value.get("product_name"), str)
        or not isinstance(value.get("user_direction"), str)
    ):
        raise ValueError("M6B Digital Human input fixture is invalid")
    product_owned = value.get("product", {}).get("task_id") == task_id
    if (mode == "product") != product_owned:
        raise ValueError("M6B Digital Human role fixture is invalid")
    if (scenario_id == "digital-human.product") != (mode == "product"):
        raise ValueError("M6B Digital Human mode fixture is invalid")
    return value


def build_run(fixture: dict[str, Any]) -> dict[str, Any]:
    product = fixture["mode"] == "product"
    resolved_script = (
        f"Introducing {fixture['product_name'].strip()}."
        if product and not fixture["script"].strip()
        else fixture["script"].strip()
    )
    operations = (
        ["text.generate", "image.generate", "speech.synthesize", "video.generate"]
        if product
        else ["speech.synthesize", "video.generate"]
    )
    return {
        "audit": {
            "network_calls": 0,
            "operations": operations,
            "paid_provider_calls": 0,
        },
        "implementation": "python",
        "input": {
            "mode": fixture["mode"],
            "product_name": fixture["product_name"],
            "script": fixture["script"],
        },
        "output": {
            "artifacts": {
                "narration": "audio/narration.wav",
                "presenter": "images/presenter.png",
                "video": "video/final.mp4",
            },
            "mode": fixture["mode"],
            "pipeline": "digital-human@1.0.0",
            "presenter_source": "composed" if product else "character",
            "resolved_script": resolved_script,
            "warnings": [],
        },
        "scenario_id": fixture["scenario_id"],
        "schema_version": 1,
        "security_model": SECURITY_MODEL,
        "trace": [
            {"operations": ["workspace.prepare"], "stage": "setup_environment"},
            {
                "operations": ["text.generate" if product else "script.supplied"],
                "stage": "resolve_script",
            },
            {
                "operations": ["image.generate" if product else "character.materialize"],
                "stage": "compose_presenter",
            },
            {"operations": ["speech.synthesize"], "stage": "synthesize_speech"},
            {"operations": ["video.generate"], "stage": "generate_talking_video"},
            {"operations": ["persistence.metadata"], "stage": "finalize"},
        ],
    }


def main() -> None:
    args = parse_args()
    script_path = Path(__file__).resolve()
    repository_root = script_path.parents[2]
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
