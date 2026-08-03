# ruff: noqa: E402
from __future__ import annotations

import argparse
import asyncio
import json
import socket
import subprocess
import sys
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

REFERENCE_ROOT = Path(__file__).resolve().parents[2]
if str(REFERENCE_ROOT) not in sys.path:
    sys.path.insert(0, str(REFERENCE_ROOT))

from pixelle_video.pipelines.asset_based import (
    AssetBasedPipeline,
    SceneScript,
    VideoScript,
)

STAGE_ORDER = (
    "setup_environment",
    "determine_title",
    "generate_content",
    "plan_visuals",
    "initialize_storyboard",
    "produce_assets",
    "post_production",
    "finalize",
)
SECURITY_MODEL = {
    "audio_concat": "shell_file_list",
    "missing_resource": "skip_or_warn",
    "provider_selection": "source_and_workflow_paths",
    "scene_asset_reference": "absolute_path",
    "tail_frame_reference": "mutable_task_path",
}


def _require_fixture(value: object) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError("M6A AssetBased input fixture is invalid")
    if (
        value.get("schema_version") != 1
        or value.get("scenario_id") != "asset.mixed"
        or not isinstance(value.get("task_id"), str)
        or not isinstance(value.get("assets"), list)
        or len(value["assets"]) != 2
        or not isinstance(value.get("script"), list)
        or len(value["script"]) != 3
    ):
        raise ValueError("M6A AssetBased input fixture is invalid")
    return value


class _Recorder:
    def __init__(self) -> None:
        self.active_stage: str | None = None
        self.operations = {stage: [] for stage in STAGE_ORDER}
        self.stages: list[str] = []

    def enter(self, stage: str) -> None:
        index = len(self.stages)
        if index >= len(STAGE_ORDER) or stage != STAGE_ORDER[index]:
            raise RuntimeError("Python AssetBased stage order changed")
        self.stages.append(stage)
        self.active_stage = stage

    def record(self, operation: dict[str, Any]) -> None:
        if self.active_stage is None:
            raise RuntimeError("Characterization operation requires an active stage")
        self.operations[self.active_stage].append(operation)


class _TracingAssetBasedPipeline(AssetBasedPipeline):
    def __init__(self, core: Any, recorder: _Recorder) -> None:
        super().__init__(core)
        self.recorder = recorder

    async def setup_environment(self, context):
        self.recorder.enter("setup_environment")
        return await super().setup_environment(context)

    async def determine_title(self, context):
        self.recorder.enter("determine_title")
        return await super().determine_title(context)

    async def generate_content(self, context):
        self.recorder.enter("generate_content")
        return await super().generate_content(context)

    async def plan_visuals(self, context):
        self.recorder.enter("plan_visuals")
        return await super().plan_visuals(context)

    async def initialize_storyboard(self, context):
        self.recorder.enter("initialize_storyboard")
        return await super().initialize_storyboard(context)

    async def produce_assets(self, context):
        self.recorder.enter("produce_assets")
        return await super().produce_assets(context)

    async def post_production(self, context):
        self.recorder.enter("post_production")
        return await super().post_production(context)

    async def finalize(self, context):
        self.recorder.enter("finalize")
        return await super().finalize(context)


class _FixtureLlm:
    def __init__(self, fixture: dict[str, Any], paths: dict[str, str], recorder: _Recorder) -> None:
        self.fixture = fixture
        self.paths = paths
        self.recorder = recorder

    async def __call__(self, **_kwargs):
        self.recorder.record({
            "name": "content.script",
            "scene_count": len(self.fixture["script"]),
        })
        scenes = []
        for scene in self.fixture["script"]:
            reference = scene["asset_reference"]
            if reference == self.fixture["assets"][0]["resource"]["id"]:
                reference = self.paths[self.fixture["assets"][0]["asset_id"]]
            scenes.append(SceneScript(
                asset_path=reference,
                duration=scene["duration_seconds"],
                narrations=scene["narrations"],
                scene_number=scene["scene_number"],
            ))
        return VideoScript(scenes=scenes)


class _FixtureTts:
    def __init__(self, recorder: _Recorder) -> None:
        self.recorder = recorder

    async def __call__(self, *, text: str, output_path: str, **_kwargs) -> None:
        Path(output_path).write_bytes(b"fixture-audio\n")
        self.recorder.record({
            "duration_seconds": 1,
            "name": "speech.synthesize",
            "text": text,
        })


class _FixtureFrameProcessor:
    def __init__(
        self,
        fixture: dict[str, Any],
        path_to_asset_id: dict[str, str],
        recorder: _Recorder,
    ) -> None:
        self.fixture = fixture
        self.path_to_asset_id = path_to_asset_id
        self.recorder = recorder

    async def __call__(self, *, frame, **_kwargs):
        visual_path = frame.video_path if frame.media_type == "video" else frame.image_path
        self.recorder.record({
            "asset_id": self.path_to_asset_id[visual_path],
            "frame_index": frame.index,
            "kind": frame.media_type,
            "name": "visual.materialize",
        })
        segment = Path(frame.audio_path).parent / f"{frame.index + 1:02d}_segment.mp4"
        segment.write_bytes(b"fixture-segment\n")
        frame.video_segment_path = str(segment)
        self.recorder.record({
            "duration_seconds": frame.duration,
            "frame_index": frame.index,
            "name": "scene.compose",
        })
        return frame


class _FixtureVideo:
    def __init__(self, recorder: _Recorder, duration: float) -> None:
        self.recorder = recorder
        self.duration = duration

    def concat_videos(self, *, videos, output, bgm_mode, **_kwargs):
        Path(output).write_bytes(b"fixture-video\n")
        self.recorder.record({
            "duration_seconds": self.duration,
            "name": "video.concat",
            "segment_count": len(videos),
        })
        self.recorder.record({"mode": "none" if not _kwargs.get("bgm_path") else bgm_mode, "name": "bgm.apply"})
        return output


class _FixturePersistence:
    def __init__(self, recorder: _Recorder) -> None:
        self.recorder = recorder

    async def save_task_metadata(self, _task_id: str, _metadata: dict) -> None:
        self.recorder.record({"name": "persistence.metadata", "outcome": "saved"})

    async def save_storyboard(self, _task_id: str, _storyboard) -> None:
        self.recorder.record({"name": "persistence.storyboard", "outcome": "warning"})
        raise OSError("fixture storyboard persistence failure")


def _resolution(reference: str, fixture: dict[str, Any]) -> dict[str, str]:
    for asset in fixture["assets"]:
        if reference == asset["resource"]["id"]:
            return {"asset_id": asset["asset_id"], "resolution": "exact"}
    for asset in fixture["assets"]:
        if reference == asset["display_name"]:
            return {"asset_id": asset["asset_id"], "resolution": "display_name"}
    return {"asset_id": fixture["assets"][0]["asset_id"], "resolution": "fallback"}


def _normalized_input(fixture: dict[str, Any]) -> dict[str, Any]:
    return {
        "assets": [
            {
                "asset_id": asset["asset_id"],
                "display_name": asset["display_name"],
                "kind": asset["kind"],
            }
            for asset in fixture["assets"]
        ],
        "intent": fixture["intent"],
        "target_duration_seconds": fixture["target_duration_seconds"],
        "title": fixture["title"],
    }


async def run_asset_reference_characterization(value: object) -> dict[str, Any]:
    fixture = _require_fixture(value)
    recorder = _Recorder()
    network_calls = 0

    def blocked_network(*_args, **_kwargs):
        nonlocal network_calls
        network_calls += 1
        raise RuntimeError("M6A offline characterization blocked network access")

    with TemporaryDirectory(prefix="onepix-m6a-python-") as temporary:
        root = Path(temporary)
        task_dir = root / fixture["task_id"]
        task_dir.mkdir(parents=True)
        paths: dict[str, str] = {}
        path_to_asset_id: dict[str, str] = {}
        for asset in fixture["assets"]:
            path = root / asset["display_name"]
            path.write_bytes(f"fixture-{asset['kind']}\n".encode())
            paths[asset["asset_id"]] = str(path)
            path_to_asset_id[str(path)] = asset["asset_id"]

        async def image_analysis(path: str, **_kwargs) -> str:
            asset_id = path_to_asset_id[path]
            description = fixture["descriptions"][asset_id]
            recorder.record({
                "asset_id": asset_id,
                "description": description,
                "name": "analysis.image",
            })
            return description

        async def video_analysis(path: str, **_kwargs) -> str:
            asset_id = path_to_asset_id[path]
            recorder.record({
                "asset_id": asset_id,
                "description": fixture["descriptions"][asset_id],
                "name": "analysis.video.fallback",
            })
            raise RuntimeError("fixture video analysis failure")

        def create_task_output_dir() -> tuple[str, str]:
            recorder.record({"name": "workspace.prepare"})
            return str(task_dir), fixture["task_id"]

        def get_task_final_video_path(_task_id: str) -> str:
            return str(task_dir / "final.mp4")

        def fake_subprocess_run(command, **_kwargs):
            executable = Path(command[0]).name
            if executable == "ffprobe":
                duration = 2 if str(command[-1]).endswith("_audio.mp3") else 1
                return subprocess.CompletedProcess(command, 0, f"{duration}\n", "")
            if executable == "ffmpeg" and "concat" in command:
                output = Path(command[-1])
                output.write_bytes(b"fixture-concatenated-audio\n")
                recorder.record({
                    "duration_seconds": 2,
                    "input_count": 2,
                    "name": "audio.concat",
                })
                return subprocess.CompletedProcess(command, 0, b"", b"")
            raise AssertionError(f"Unexpected subprocess command: {command}")

        core = SimpleNamespace(
            config={"llm": {"base_url": "fixture://local", "model": "fixture"}},
            frame_processor=_FixtureFrameProcessor(fixture, path_to_asset_id, recorder),
            image_analysis=image_analysis,
            llm=_FixtureLlm(fixture, paths, recorder),
            media=SimpleNamespace(name="offline-fixture-media"),
            persistence=_FixturePersistence(recorder),
            tts=_FixtureTts(recorder),
            video=_FixtureVideo(recorder, 4),
            video_analysis=video_analysis,
        )
        pipeline = _TracingAssetBasedPipeline(core, recorder)
        with ExitStack() as stack:
            stack.enter_context(patch(
                "pixelle_video.pipelines.asset_based.create_task_output_dir",
                create_task_output_dir,
            ))
            stack.enter_context(patch(
                "pixelle_video.pipelines.asset_based.get_task_final_video_path",
                get_task_final_video_path,
            ))
            stack.enter_context(patch("subprocess.run", fake_subprocess_run))
            stack.enter_context(patch.object(socket.socket, "connect", blocked_network))
            stack.enter_context(patch("socket.create_connection", blocked_network))
            context = await pipeline(
                assets=[paths[asset["asset_id"]] for asset in fixture["assets"]],
                bgm_mode="none",
                duration=fixture["target_duration_seconds"],
                intent=fixture["intent"],
                source="runninghub",
                video_title=fixture["title"],
            )

        resolved_assets = [
            path_to_asset_id[scene["matched_asset"]]
            for scene in context.matched_scenes
        ]
        analyzed_assets = [
            {
                "asset_id": path_to_asset_id[path],
                "description": metadata["description"],
                "kind": metadata["type"],
            }
            for path, metadata in context.asset_index.items()
        ]
        frames = [
            {
                "asset_id": resolved_assets[index],
                "duration_seconds": frame.duration,
                "index": frame.index,
                "media_type": frame.media_type,
                "narration": frame.narration,
            }
            for index, frame in enumerate(context.storyboard.frames)
        ]
        recorder.operations["plan_visuals"] = [
            {
                "name": "scene.match",
                "scene_number": scene["scene_number"],
                **_resolution(scene["asset_reference"], fixture),
            }
            for scene in fixture["script"]
        ]
        recorder.operations["initialize_storyboard"] = [{
            "frame_count": len(frames),
            "height": context.config.media_height,
            "name": "storyboard.initialize",
            "width": context.config.media_width,
        }]
        output = {
            "analyzed_assets": analyzed_assets,
            "duration_seconds": context.storyboard.total_duration,
            "frame_count": len(frames),
            "pipeline": "asset-based@1.0.0",
            "resolved_assets": resolved_assets,
            "storyboard": {
                "canvas": {
                    "height": context.config.media_height,
                    "width": context.config.media_width,
                },
                "frames": frames,
                "template": "1080x1920/asset_default.html",
                "total_duration_seconds": context.storyboard.total_duration,
            },
            "title": context.title,
            "warnings": ["storyboard"],
        }
        return {
            "implementation": "python",
            "input": _normalized_input(fixture),
            "output": output,
            "safety": {"network_calls": network_calls, "paid_provider_calls": 0},
            "scenario_id": fixture["scenario_id"],
            "schema_version": 1,
            "security_model": SECURITY_MODEL,
            "trace": [
                {"operations": recorder.operations[stage], "stage": stage}
                for stage in recorder.stages
            ],
        }


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    return parser.parse_args()


def main() -> int:
    args = _parse_args()
    fixture = json.loads(args.input.read_text(encoding="utf-8"))
    result = asyncio.run(run_asset_reference_characterization(fixture))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix(f"{args.output.suffix}.tmp")
    temporary.write_text(
        json.dumps(result, ensure_ascii=True, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    temporary.replace(args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
