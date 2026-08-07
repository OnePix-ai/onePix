# ruff: noqa: E402
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import math
import os
import random
import re
import shutil
import sys
from contextlib import ExitStack
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qsl, urlsplit

REFERENCE_ROOT = Path(__file__).resolve().parents[2]
if str(REFERENCE_ROOT) not in sys.path:
    sys.path.insert(0, str(REFERENCE_ROOT))

# Direct CLI execution needs the reference tests package before support imports.
from tests.characterization.support.fakes import (
    FakeContentGenerators,
    FakeCore,
    FakeFrameProcessor,
    FakePersistenceService,
    FakeVideoService,
)
from tests.characterization.support.normalize import (
    JsonValue,
    NormalizationContext,
    normalize_value,
)
from tests.characterization.support.trace import TraceRecorder

from pixelle_video.models.progress import ProgressEvent
from pixelle_video.pipelines.standard import StandardPipeline
from pixelle_video.services.persistence import PersistenceService
from pixelle_video.utils.content_generators import split_narration_script
from pixelle_video.utils.os_util import get_resource_path
from web.utils.batch_manager import SimpleBatchManager

SCENARIO_CATALOG = REFERENCE_ROOT / "tests" / "fixtures" / "scenarios.json"
MEDIA_FIXTURE_MANIFEST = REFERENCE_ROOT / "tests" / "fixtures" / "media" / "manifest.json"
LEGACY_FIXTURE = REFERENCE_ROOT / "tests" / "fixtures" / "legacy-history" / "v1"
TASK_ID = "20260711_120000_ab12"
LEGACY_TASK_ID = "20250102_030405_abcd"
M4_REFERENCE_SCENARIOS = tuple(
    sorted(
        {
            "batch.continue-after-failure",
            "error.cancel",
            "standard.bgm.loop",
            "standard.bgm.none",
            "standard.bgm.truncate",
            "standard.fixed.empty",
            "standard.fixed.line",
            "standard.fixed.paragraph",
            "standard.fixed.sentence",
            "standard.generate.single",
            "standard.persistence-warning",
            "standard.runninghub.concurrent",
            "template.image.landscape",
            "template.static.portrait",
            "template.video.square",
        }
    )
)
REPRESENTATIVE_SCENARIOS = tuple(
    sorted(
        {
            *M4_REFERENCE_SCENARIOS,
            "history.legacy-v1",
            "resource.custom-override",
        }
    )
)
REQUIRED_FIELDS = (
    "schema_version",
    "implementation",
    "scenario_id",
    "input",
    "trace",
    "progress_events",
    "storyboard",
    "metadata",
    "artifacts",
    "media_probes",
)
SHA256 = re.compile(r"^[0-9a-f]{64}$")
WINDOWS_ABSOLUTE = re.compile(r"^[A-Za-z]:[/\\]")
WINDOWS_EMBEDDED_ABSOLUTE = re.compile(r"(?i)(?<![A-Za-z0-9_])[A-Za-z]:[\\/](?:[^\\/\s]+[\\/])+[^\s]*")
URL_PATTERN = re.compile(r"https?://[^\s<>'\"]+")
POSIX_EMBEDDED_ABSOLUTE = re.compile(r"(?<![\w$])/(?![/\$])[^\s,;)}\]]+")
SECRET_ASSIGNMENT = re.compile(
    r"(?i)\b(?:api[_-]?key|api[_-]?token|access[_-]?token|refresh[_-]?token|"
    r"proxy[_-]?password|password|secret(?:[_-]?key)?|token)\s*[=:]\s*\S+"
)
SECRET_KEYS = frozenset(
    {
        "access-key",
        "access-token",
        "api-key",
        "api-token",
        "authorization",
        "password",
        "proxy-password",
        "refresh-token",
        "secret",
        "secret-key",
        "signature",
        "token",
        "x-goog-credential",
        "x-goog-signature",
    }
)
PROBE_FORMAT_FIELDS = frozenset({"duration", "format_name"})
PROBE_STREAM_FIELDS = frozenset(
    {
        "channels",
        "codec_name",
        "codec_type",
        "height",
        "r_frame_rate",
        "sample_rate",
        "width",
    }
)


def _validate_normalized_path(value: object, field: str) -> None:
    if not isinstance(value, str) or not value:
        raise ValueError(f"{field} must be a string")
    if value.startswith(("/", "\\")) or WINDOWS_ABSOLUTE.match(value):
        raise ValueError(f"{field} must be a normalized path")
    if "\\" in value or ".." in Path(value).parts:
        raise ValueError(f"{field} must be a normalized path")


def _validate_json_value(value: object, pointer: str = "") -> None:
    if value is None or isinstance(value, (bool, int, str)):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"manifest values must be finite: {pointer or '/'}")
        return
    if isinstance(value, list):
        for index, item in enumerate(value):
            _validate_json_value(item, f"{pointer}/{index}")
        return
    if isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str):
                raise ValueError(f"manifest object keys must be strings: {pointer or '/'}")
            _validate_json_value(item, f"{pointer}/{key}")
        return
    raise ValueError(f"manifest contains a non-JSON value at {pointer or '/'}")


def _validate_probe(probe: object, field: str) -> None:
    if not isinstance(probe, dict):
        raise ValueError(f"{field} must be an object")
    if set(probe) != {"format", "streams"}:
        raise ValueError(f"{field} must contain only format and streams")
    format_data = probe["format"]
    if not isinstance(format_data, dict) or set(format_data) != PROBE_FORMAT_FIELDS:
        raise ValueError(f"{field}.format must contain duration and format_name")
    duration = format_data["duration"]
    if type(duration) not in (int, float) or not math.isfinite(float(duration)):
        raise ValueError(f"{field}.format.duration must be finite")
    if duration < 0:
        raise ValueError(f"{field}.format.duration must be non-negative")
    if not isinstance(format_data["format_name"], str) or not format_data["format_name"]:
        raise ValueError(f"{field}.format.format_name must be a non-empty string")

    streams = probe["streams"]
    if not isinstance(streams, list):
        raise ValueError(f"{field}.streams must be a list")
    for index, stream in enumerate(streams):
        stream_field = f"{field}.streams[{index}]"
        if not isinstance(stream, dict):
            raise ValueError(f"{stream_field} must be an object")
        unknown = set(stream) - PROBE_STREAM_FIELDS
        if unknown:
            raise ValueError(f"{stream_field} has unknown fields: {sorted(unknown)}")
        for numeric_field in ("width", "height", "channels"):
            if numeric_field in stream and (
                type(stream[numeric_field]) is not int or stream[numeric_field] <= 0
            ):
                raise ValueError(f"{stream_field}.{numeric_field} must be a positive integer")
        for string_field in ("codec_type", "codec_name", "r_frame_rate", "sample_rate"):
            if string_field in stream and (
                not isinstance(stream[string_field], str) or not stream[string_field]
            ):
                raise ValueError(f"{stream_field}.{string_field} must be a non-empty string")
        for required_field in ("codec_type", "codec_name"):
            if required_field not in stream:
                raise ValueError(f"{stream_field}.{required_field} is required")
    codec_types = [stream["codec_type"] for stream in streams]
    if codec_types != sorted(codec_types):
        raise ValueError(f"{field}.stream order must be normalized by codec_type")
def validate_manifest(value: object) -> dict[str, JsonValue]:
    _validate_json_value(value)
    if not isinstance(value, dict):
        raise ValueError("manifest must be an object")
    for field in REQUIRED_FIELDS:
        if field not in value:
            raise ValueError(f"manifest field is required: {field}")
    if value["schema_version"] != 1:
        raise ValueError("schema_version must be 1")
    if not isinstance(value["implementation"], str) or not value["implementation"]:
        raise ValueError("implementation must be a non-empty string")
    if not isinstance(value["scenario_id"], str) or not value["scenario_id"]:
        raise ValueError("scenario_id must be a non-empty string")
    for field in ("trace", "progress_events", "artifacts", "media_probes"):
        if not isinstance(value[field], list):
            raise ValueError(f"{field} must be a list")
    for field in ("input", "storyboard", "metadata"):
        if not isinstance(value[field], dict):
            raise ValueError(f"{field} must be an object")
    for index, artifact in enumerate(value["artifacts"]):
        if not isinstance(artifact, dict):
            raise ValueError(f"artifacts[{index}] must be an object")
        for field in ("path", "kind", "size", "sha256"):
            if field not in artifact:
                raise ValueError(f"artifacts[{index}].{field} is required")
        _validate_normalized_path(artifact["path"], f"artifacts[{index}].path")
        if not isinstance(artifact["kind"], str) or not artifact["kind"]:
            raise ValueError(f"artifacts[{index}].kind must be a string")
        if type(artifact["size"]) is not int or artifact["size"] < 0:
            raise ValueError(f"artifacts[{index}].size must be non-negative")
        if not isinstance(artifact["sha256"], str) or not SHA256.fullmatch(artifact["sha256"]):
            raise ValueError(f"artifacts[{index}].sha256 must be lowercase SHA-256")
    for index, media_probe in enumerate(value["media_probes"]):
        if not isinstance(media_probe, dict):
            raise ValueError(f"media_probes[{index}] must be an object")
        for field in ("path", "probe"):
            if field not in media_probe:
                raise ValueError(f"media_probes[{index}].{field} is required")
        _validate_normalized_path(media_probe["path"], f"media_probes[{index}].path")
        _validate_probe(media_probe["probe"], f"media_probes[{index}].probe")
    return value


def _load_scenarios() -> dict[str, dict[str, JsonValue]]:
    catalog = json.loads(SCENARIO_CATALOG.read_text(encoding="utf-8"))
    if catalog.get("schema_version") != 1 or not isinstance(catalog.get("scenarios"), dict):
        raise ValueError("scenario catalog schema_version 1 is required")
    return catalog["scenarios"]


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _progress_callback(recorder: TraceRecorder):
    def callback(event: ProgressEvent) -> None:
        recorder.record(
            kind="progress",
            name=event.event_type,
            args={
                "action": event.action,
                "extra_info": event.extra_info,
                "frame_current": event.frame_current,
                "frame_total": event.frame_total,
                "progress": event.progress,
                "step": event.step,
            },
        )

    return callback


class _FrozenDatetime:
    @classmethod
    def now(cls) -> datetime:
        return datetime(2026, 7, 11, 12, 0, 0)


class _CancellingFrameProcessor(FakeFrameProcessor):
    async def __call__(self, **kwargs):
        frame = kwargs["frame"]
        error = asyncio.CancelledError("fixture cancellation")
        self.recorder.record(
            kind="service",
            name="frame_processor.cancel",
            args={"frame_index": frame.index},
            error=error,
        )
        raise error


async def _run_standard(
    scenario_id: str,
    scenario: dict[str, JsonValue],
    output_dir: Path,
    seed: int,
) -> tuple[list[dict], list[dict], dict, dict, list[dict], list[dict]]:
    recorder = TraceRecorder.for_root(output_dir, task_ids=frozenset({TASK_ID}))
    if scenario["mode"] == "fixed":
        narrations = await split_narration_script(
            str(scenario["input"]),
            split_mode=str(scenario["params"].get("split_mode", "paragraph")),
        )
    else:
        narrations = ["Fixture generated narration"]
    prompts = [f"Fixture visual {index + 1}" for index in range(len(narrations))]
    content = FakeContentGenerators(
        recorder,
        narrations=narrations,
        title="Fixture title",
        image_prompts=prompts,
    )
    is_parallel = scenario_id == "standard.runninghub.concurrent"
    is_persistence_warning = scenario_id == "standard.persistence-warning"
    processor_type = _CancellingFrameProcessor if scenario_id == "error.cancel" else FakeFrameProcessor
    processor = processor_type(
        recorder,
        durations={index: float(index + 1) for index in range(len(narrations))},
        delays={0: 0.02, 1: 0.0} if is_parallel else None,
    )
    persistence = FakePersistenceService(
        recorder,
        storyboard_error=OSError("disk full") if is_persistence_warning else None,
    )
    core = FakeCore(recorder, frame_processor=processor, persistence=persistence)
    pipeline = StandardPipeline(core)
    video = FakeVideoService(recorder, output_bytes=b"onepix-reference-video\n")
    task_dir = output_dir / TASK_ID
    final_path = task_dir / "final.mp4"

    def create_task_output_dir() -> tuple[str, str]:
        task_dir.mkdir(parents=True, exist_ok=True)
        recorder.record(
            kind="boundary",
            name="create_task_output_dir",
            args={},
            result={"task_dir": task_dir, "task_id": TASK_ID},
        )
        return str(task_dir), TASK_ID

    def get_task_final_video_path(task_id: str) -> str:
        recorder.record(
            kind="boundary",
            name="get_task_final_video_path",
            args={"task_id": task_id},
            result=final_path,
        )
        return str(final_path)

    params = dict(scenario["params"])
    params.update(
        {
            "mode": scenario["mode"],
            "media_width": 1080,
            "media_height": 1920,
            "media_workflow": params.get(
                "media_workflow",
                "selfhost/image_fixture.json",
            ),
            "frame_template": params.get(
                "frame_template",
                "1080x1920/image_default.html",
            ),
        }
    )
    requested_bgm_mode = params.get("bgm_mode")
    if requested_bgm_mode == "truncate":
        params["bgm_mode"] = "once"
    elif requested_bgm_mode == "none":
        params["bgm_mode"] = "loop"
        params["bgm_path"] = None
    runninghub_concurrent_limit = int(
        params.get("runninghub_concurrent_limit", 1)
    )
    status = "completed"
    result = None
    from pixelle_video.config import config_manager

    with ExitStack() as stack:
        stack.enter_context(
            patch("pixelle_video.pipelines.standard.create_task_output_dir", create_task_output_dir)
        )
        stack.enter_context(
            patch(
                "pixelle_video.pipelines.standard.get_task_final_video_path",
                get_task_final_video_path,
            )
        )
        stack.enter_context(
            patch(
                "pixelle_video.pipelines.standard.generate_narrations_from_topic",
                content.narrations_from_topic,
            )
        )
        stack.enter_context(
            patch("pixelle_video.pipelines.standard.split_narration_script", content.split_script)
        )
        stack.enter_context(patch("pixelle_video.pipelines.standard.generate_title", content.title))
        stack.enter_context(
            patch(
                "pixelle_video.pipelines.standard.generate_image_prompts",
                content.image_prompts,
            )
        )
        stack.enter_context(patch("pixelle_video.pipelines.standard.VideoService", lambda: video))
        stack.enter_context(patch("pixelle_video.pipelines.standard.datetime", _FrozenDatetime))
        stack.enter_context(
            patch.object(
                config_manager.config.comfyui,
                "runninghub_concurrent_limit",
                runninghub_concurrent_limit,
            )
        )
        try:
            result = await pipeline(
                str(scenario["input"]),
                progress_callback=_progress_callback(recorder),
                **params,
            )
        except asyncio.CancelledError:
            status = "cancelled"

    trace = [asdict(record) for record in recorder.records if record.kind != "progress"]
    for record in trace:
        if record["name"] != "video.concat_videos":
            continue
        args = record["args"]
        if args["bgm_path"] is None:
            args["bgm_mode"] = "none"
        elif args["bgm_mode"] == "once":
            args["bgm_mode"] = "truncate"
    progress = [
        {"sequence": record.sequence, "event_type": record.name, **record.args}
        for record in recorder.records
        if record.kind == "progress"
    ]
    if result is None:
        storyboard: dict = {}
        metadata = {"status": status, "pipeline": "standard", "mode": scenario["mode"], "seed": seed}
        artifacts: list[dict] = []
    else:
        storyboard = asdict(result.storyboard)
        metadata = {
            "status": status,
            "pipeline": "standard",
            "mode": scenario["mode"],
            "seed": seed,
            "duration": result.duration,
            "file_size": result.file_size,
            "n_frames": len(result.storyboard.frames),
        }
        artifacts = [
            {
                "path": str(final_path),
                "kind": "fixture-output",
                "size": final_path.stat().st_size,
                "sha256": _sha256(final_path),
            }
        ]

    media_manifest = json.loads(MEDIA_FIXTURE_MANIFEST.read_text(encoding="utf-8"))
    media = next(record for record in media_manifest["files"] if record["path"] == "input.mp4")
    media_probes = [
        {
            "path": "tests/fixtures/media/input.mp4",
            "probe": media["probe"],
        }
    ]
    return trace, progress, storyboard, metadata, artifacts, media_probes


async def _run_batch(
    scenario: dict[str, JsonValue],
    output_dir: Path,
    seed: int,
) -> tuple[list[dict], list[dict], dict, dict, list[dict], list[dict]]:
    recorder = TraceRecorder.for_root(output_dir)

    class FakePixelle:
        async def generate_video(self, **params):
            topic = params["text"]
            recorder.record(
                kind="batch",
                name="batch.generate.start",
                args={"topic": topic},
            )
            if topic == "fixture failure":
                raise RuntimeError("fixture failure")
            recorder.record(
                kind="batch",
                name="batch.generate.complete",
                args={"topic": topic},
            )
            return SimpleNamespace(
                video_path=str(output_dir / f"task-{topic}" / "final.mp4")
            )

    topics = scenario["input"]
    if not isinstance(topics, list) or not all(
        isinstance(topic, str) for topic in topics
    ):
        raise ValueError("batch scenario input must be a list of topics")
    result = await asyncio.to_thread(
        SimpleBatchManager().execute_batch,
        FakePixelle(),
        topics,
        {"title_prefix": "Batch"},
    )
    results = [
        {
            "index": item["index"],
            "status": item["status"],
            "topic": item["topic"],
        }
        for item in result["results"]
    ]
    errors = [
        {
            "index": item["index"],
            "status": item["status"],
            "topic": item["topic"],
        }
        for item in result["errors"]
    ]
    return (
        [asdict(record) for record in recorder.records],
        [],
        {},
        {
            "failed_count": result["failed_count"],
            "pipeline": "batch",
            "results": results,
            "errors": errors,
            "seed": seed,
            "status": "completed",
            "success_count": result["success_count"],
            "total_count": result["total_count"],
        },
        [],
        [],
    )


def _run_resource(
    scenario: dict[str, JsonValue],
    output_dir: Path,
    seed: int,
) -> tuple[list[dict], list[dict], dict, dict, list[dict], list[dict]]:
    recorder = TraceRecorder.for_root(output_dir)
    root = output_dir / "resource-root"
    default = root / "templates" / "1080x1920" / "image_default.html"
    custom = root / "data" / "templates" / "1080x1920" / "image_default.html"
    default.parent.mkdir(parents=True, exist_ok=True)
    custom.parent.mkdir(parents=True, exist_ok=True)
    default.write_text("default fixture", encoding="utf-8")
    custom.write_text("custom fixture", encoding="utf-8")
    previous_cwd = Path.cwd()
    try:
        os.chdir(root)
        with patch.dict(os.environ, {"PIXELLE_VIDEO_ROOT": str(root)}):
            resolved = Path(get_resource_path("templates", "1080x1920", "image_default.html"))
    finally:
        os.chdir(previous_cwd)
    recorder.record(
        kind="resource",
        name="get_resource_path",
        args={"path": scenario["input"], "custom_root": scenario["params"]["custom_root"]},
        result=resolved,
    )
    return (
        [asdict(record) for record in recorder.records],
        [],
        {},
        {"status": "completed", "pipeline": "resource", "seed": seed, "resolved_source": "custom"},
        [
            {
                "path": str(resolved),
                "kind": "template",
                "size": resolved.stat().st_size,
                "sha256": _sha256(resolved),
            }
        ],
        [],
    )


async def _run_history(
    output_dir: Path,
    seed: int,
) -> tuple[list[dict], list[dict], dict, dict, list[dict], list[dict]]:
    recorder = TraceRecorder.for_root(output_dir, task_ids=frozenset({LEGACY_TASK_ID}))
    history_root = output_dir / "history"
    shutil.copytree(LEGACY_FIXTURE, history_root / LEGACY_TASK_ID, dirs_exist_ok=True)
    service = PersistenceService(str(history_root))
    metadata = await service.load_task_metadata(LEGACY_TASK_ID)
    recorder.record(
        kind="persistence",
        name="load_task_metadata",
        args={"task_id": LEGACY_TASK_ID},
        result=metadata,
    )
    storyboard = await service.load_storyboard(LEGACY_TASK_ID)
    recorder.record(
        kind="persistence",
        name="load_storyboard",
        args={"task_id": LEGACY_TASK_ID},
        result=storyboard and asdict(storyboard),
    )
    if metadata is None or storyboard is None:
        raise ValueError("legacy fixture did not load")
    return (
        [asdict(record) for record in recorder.records],
        [],
        asdict(storyboard),
        {"status": "completed", "pipeline": "history", "seed": seed, "task": metadata},
        [],
        [],
    )


async def _build_manifest(
    scenario_id: str,
    scenario: dict[str, JsonValue],
    output_dir: Path,
    seed: int,
) -> dict[str, JsonValue]:
    random.seed(seed)
    if scenario_id == "batch.continue-after-failure":
        values = await _run_batch(scenario, output_dir, seed)
    elif scenario_id == "resource.custom-override":
        values = _run_resource(scenario, output_dir, seed)
    elif scenario_id == "history.legacy-v1":
        values = await _run_history(output_dir, seed)
    else:
        values = await _run_standard(scenario_id, scenario, output_dir, seed)
    trace, progress, storyboard, metadata, artifacts, media_probes = values
    context = NormalizationContext(
        root=output_dir,
        task_ids=frozenset({TASK_ID, LEGACY_TASK_ID}),
    )
    normalized = normalize_value(
        {
            "schema_version": 1,
            "implementation": "python-0.3.0",
            "scenario_id": scenario_id,
            "input": scenario,
            "trace": trace,
            "progress_events": progress,
            "storyboard": storyboard,
            "metadata": metadata,
            "artifacts": artifacts,
            "media_probes": media_probes,
        },
        context,
    )
    if not isinstance(normalized, dict):
        raise TypeError("normalized manifest must be an object")
    return validate_manifest(normalized)


def _assert_safe_manifest(manifest: dict[str, JsonValue]) -> None:
    def is_secret_key(key: str) -> bool:
        camel_split = re.sub(r"([a-z0-9])([A-Z])", r"\1-\2", key.strip())
        normalized = re.sub(r"[^a-z0-9]+", "-", camel_split.lower()).strip("-")
        compact = normalized.replace("-", "")
        return (
            normalized in SECRET_KEYS
            or normalized.startswith("x-amz-")
            or normalized.endswith(("-password", "-secret", "-token"))
            or any(
                marker in compact
                for marker in (
                    "accesstoken",
                    "apikey",
                    "apitoken",
                    "authorization",
                    "credential",
                    "proxypassword",
                    "refreshtoken",
                    "secretkey",
                    "signature",
                )
            )
        )

    def visit(value: JsonValue, pointer: str = "") -> None:
        if isinstance(value, dict):
            for key, child in value.items():
                if is_secret_key(key):
                    raise ValueError(f"manifest contains forbidden secret field: {pointer}/{key}")
                visit(child, f"{pointer}/{key}")
        elif isinstance(value, list):
            for index, child in enumerate(value):
                visit(child, f"{pointer}/{index}")
        elif isinstance(value, str):
            lowered = value.lower()
            if "bearer " in lowered:
                raise ValueError(f"manifest contains forbidden bearer token: {pointer}")
            if value.startswith(("/", "\\")) or WINDOWS_ABSOLUTE.match(value):
                raise ValueError(f"manifest contains absolute path: {pointer}")
            for url in URL_PATTERN.findall(value):
                parsed = urlsplit(url)
                if parsed.username is not None or parsed.password is not None:
                    raise ValueError(f"manifest contains URL credentials: {pointer}")
                if any(is_secret_key(key) for key, _ in parse_qsl(parsed.query, keep_blank_values=True)):
                    raise ValueError(f"manifest contains forbidden secret URL query: {pointer}")
                fragment_pairs = parse_qsl(parsed.fragment, keep_blank_values=True)
                if any(is_secret_key(key) for key, _ in fragment_pairs) or SECRET_ASSIGNMENT.search(
                    parsed.fragment
                ):
                    raise ValueError(f"manifest contains forbidden secret URL fragment: {pointer}")
            without_urls = URL_PATTERN.sub("", value)
            if POSIX_EMBEDDED_ABSOLUTE.search(without_urls) or WINDOWS_EMBEDDED_ABSOLUTE.search(
                without_urls
            ):
                raise ValueError(f"manifest contains embedded absolute path: {pointer}")
            if SECRET_ASSIGNMENT.search(without_urls):
                raise ValueError(f"manifest contains forbidden embedded secret: {pointer}")

    _validate_json_value(manifest)
    visit(manifest)


def run_scenario(scenario_id: str, output_dir: Path, seed: int) -> Path:
    scenarios = _load_scenarios()
    if scenario_id not in scenarios:
        raise KeyError(scenario_id)
    if scenario_id not in REPRESENTATIVE_SCENARIOS:
        raise ValueError(f"scenario is not enabled for the M0 reference runner: {scenario_id}")
    output_dir = output_dir.expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    manifest = asyncio.run(_build_manifest(scenario_id, scenarios[scenario_id], output_dir, seed))
    _assert_safe_manifest(manifest)
    target = output_dir / f"{scenario_id}.json"
    temporary = target.with_suffix(target.suffix + ".tmp")
    payload = json.dumps(manifest, ensure_ascii=True, indent=2, sort_keys=True) + "\n"
    temporary.write_text(payload, encoding="utf-8")
    temporary.replace(target)
    return target


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run an offline Python reference scenario")
    parser.add_argument("--scenario", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--seed", type=int, default=1)
    args = parser.parse_args(argv)
    try:
        path = run_scenario(args.scenario, args.output, args.seed)
    except (KeyError, TypeError, ValueError) as error:
        print(f"invalid input: {error}", file=sys.stderr)
        return 2
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    print(json.dumps({"path": str(path), "sha256": digest}, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
