import hashlib
import json
import math
from pathlib import Path

import pytest
import scripts.characterization.run_reference as reference_runner
from scripts.characterization.compare_reference import ComparisonRules, compare_manifests
from scripts.characterization.run_reference import (
    M4_REFERENCE_SCENARIOS,
    REPRESENTATIVE_SCENARIOS,
    _assert_safe_manifest,
    run_scenario,
    validate_manifest,
)

REFERENCE_ROOT = Path(__file__).resolve().parents[2]
GOLDEN_ROOT = REFERENCE_ROOT / "tests" / "golden" / "reference"


def valid_manifest() -> dict:
    return {
        "schema_version": 1,
        "implementation": "python-0.3.0",
        "scenario_id": "standard.fixed.line",
        "input": {},
        "trace": [],
        "progress_events": [],
        "storyboard": {},
        "metadata": {},
        "artifacts": [
            {
                "path": "$ROOT/output/$TASK/final.mp4",
                "kind": "video",
                "size": 1024,
                "sha256": "a" * 64,
            }
        ],
        "media_probes": [],
    }


def test_validate_manifest_accepts_version_one_contract():
    manifest = valid_manifest()

    assert validate_manifest(manifest) == manifest


@pytest.mark.parametrize(
    "field",
    [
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
    ],
)
def test_validate_manifest_rejects_missing_required_field(field: str):
    manifest = valid_manifest()
    del manifest[field]

    with pytest.raises(ValueError, match=field):
        validate_manifest(manifest)


def test_validate_manifest_rejects_unknown_version_and_invalid_artifact():
    manifest = valid_manifest()
    manifest["schema_version"] = 2
    with pytest.raises(ValueError, match="schema_version"):
        validate_manifest(manifest)

    manifest = valid_manifest()
    manifest["implementation"] = ""
    with pytest.raises(ValueError, match="implementation"):
        validate_manifest(manifest)

    manifest = valid_manifest()
    manifest["artifacts"][0]["sha256"] = "not-a-hash"
    with pytest.raises(ValueError, match="sha256"):
        validate_manifest(manifest)

    manifest = valid_manifest()
    manifest["artifacts"][0]["path"] = "/tmp/leaked.mp4"
    with pytest.raises(ValueError, match="normalized"):
        validate_manifest(manifest)


def test_validate_manifest_accepts_other_nonempty_implementation_identifiers():
    manifest = valid_manifest()
    manifest["implementation"] = "typescript-0.3.0"

    assert validate_manifest(manifest) == manifest


def test_validate_manifest_requires_normalized_media_probe_contract():
    manifest = valid_manifest()
    manifest["media_probes"] = [
        {
            "path": "tests/fixtures/media/input.mp4",
            "probe": {
                "format": {"duration": 1.0, "format_name": "mov,mp4"},
                "streams": [],
            },
        }
    ]
    assert validate_manifest(manifest) == manifest

    del manifest["media_probes"][0]["probe"]
    with pytest.raises(ValueError, match="media_probes.*probe"):
        validate_manifest(manifest)


@pytest.mark.parametrize(
    ("mutation", "message"),
    [
        (lambda probe: probe["format"].update(duration=math.nan), "finite"),
        (lambda probe: probe["format"].update(duration=-1.0), "duration"),
        (lambda probe: probe["format"].update(format_name=1), "format_name"),
        (lambda probe: probe.update(streams=["not-an-object"]), "streams"),
        (lambda probe: probe.update(streams=[{"codec_type": "video", "width": True}]), "width"),
        (lambda probe: probe.update(streams=[{"codec_type": 1}]), "codec_type"),
    ],
)
def test_validate_manifest_rejects_malformed_probe_fields(mutation, message: str):
    manifest = valid_manifest()
    probe = {
        "format": {"duration": 1.0, "format_name": "mov,mp4"},
        "streams": [{"codec_type": "video", "codec_name": "h264", "width": 640}],
    }
    manifest["media_probes"] = [
        {"path": "tests/fixtures/media/input.mp4", "probe": probe}
    ]
    mutation(probe)

    with pytest.raises(ValueError, match=message):
        validate_manifest(manifest)


def test_validate_manifest_rejects_non_normalized_probe_stream_order():
    manifest = valid_manifest()
    manifest["media_probes"] = [
        {
            "path": "tests/fixtures/media/input.mp4",
            "probe": {
                "format": {"duration": 1.0, "format_name": "mov,mp4"},
                "streams": [
                    {"codec_type": "video", "codec_name": "h264"},
                    {"codec_type": "audio", "codec_name": "aac"},
                ],
            },
        }
    ]

    with pytest.raises(ValueError, match="stream order"):
        validate_manifest(manifest)


@pytest.mark.parametrize("value", [math.nan, math.inf, -math.inf])
def test_validate_manifest_rejects_non_finite_values_anywhere(value: float):
    manifest = valid_manifest()
    manifest["metadata"] = {"value": value}

    with pytest.raises(ValueError, match="finite"):
        validate_manifest(manifest)


def test_run_scenario_rejects_unknown_scenario(tmp_path: Path):
    with pytest.raises(KeyError, match="unknown.scenario"):
        run_scenario("unknown.scenario", tmp_path, seed=1)


def test_run_scenario_writes_atomic_normalized_manifest(tmp_path: Path):
    path = run_scenario("standard.fixed.line", tmp_path, seed=1)
    manifest = json.loads(path.read_text(encoding="utf-8"))

    assert path == tmp_path / "standard.fixed.line.json"
    assert validate_manifest(manifest) == manifest
    assert manifest["implementation"] == "python-0.3.0"
    serialized = path.read_text(encoding="utf-8").lower()
    assert "/users/" not in serialized
    assert "authorization" not in serialized
    assert "api_key" not in serialized
    assert not list(tmp_path.glob("*.tmp"))


def test_run_scenario_canonicalizes_symlinked_output_root(tmp_path: Path):
    alias = tmp_path / "alias"
    real = tmp_path / "real"
    real.mkdir()
    alias.symlink_to(real, target_is_directory=True)

    path = run_scenario("standard.fixed.line", alias, seed=1)

    assert path.parent == real.resolve()
    payload = path.read_text(encoding="utf-8")
    assert str(alias) not in payload
    assert str(real.resolve()) not in payload


@pytest.mark.parametrize(
    "unsafe",
    [
        {"api_token": "fixture-secret"},
        {"openai_api_key": "fixture-secret"},
        {"apiKey": "fixture-secret"},
        {"secret": "fixture-secret"},
        {"nested": {"refresh-token": "fixture-secret"}},
        {"value": "https://user:password@fixture.invalid/path"},
        {"value": "https://fixture.invalid/path?proxy_password=fixture-secret"},
        {"value": "https://fixture.invalid/path?openai_api_key=fixture-secret"},
        {"value": "https://fixture.invalid/path?X-Amz-Signature=fixture-secret"},
        {"value": "https://fixture.invalid/path#apiKey=fixture-secret"},
        {"value": "request failed at /private/tmp/onepix/output.json"},
        {"value": "path:/Users/fixture/onePix/output.json"},
        {"value": "request failed at /tmp"},
        {"value": r"request failed at C:\Users\fixture\output.json"},
        {"value": "api_token=fixture-secret"},
    ],
)
def test_safe_manifest_rejects_structured_and_embedded_runtime_leaks(unsafe: dict):
    manifest = valid_manifest()
    manifest["metadata"] = unsafe

    with pytest.raises(ValueError, match="forbidden|absolute|credential|secret"):
        _assert_safe_manifest(manifest)


def test_safe_manifest_accepts_normalized_placeholders_and_unsigned_urls():
    manifest = valid_manifest()
    manifest["metadata"] = {
        "path": "$ROOT/$TASK/final.mp4",
        "created_at": "$DATETIME",
        "url": "https://fixture.invalid/path?safe=1",
    }

    _assert_safe_manifest(manifest)


def test_runner_cli_returns_two_when_generated_manifest_leaks_secret(
    monkeypatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
):
    async def leaked_manifest(*args, **kwargs):
        manifest = valid_manifest()
        manifest["metadata"] = {"openai_api_key": "fixture-secret"}
        return manifest

    monkeypatch.setattr(reference_runner, "_build_manifest", leaked_manifest)

    assert (
        reference_runner.main(
            [
                "--scenario",
                "standard.fixed.line",
                "--output",
                str(tmp_path),
                "--seed",
                "1",
            ]
        )
        == 2
    )
    assert "forbidden secret" in capsys.readouterr().err
    assert not (tmp_path / "standard.fixed.line.json").exists()


@pytest.mark.parametrize("scenario_id", REPRESENTATIVE_SCENARIOS)
def test_representative_scenarios_are_deterministic_and_semantically_valid(
    scenario_id: str,
    tmp_path: Path,
):
    first = run_scenario(scenario_id, tmp_path / "first", seed=7)
    second = run_scenario(scenario_id, tmp_path / "second", seed=7)

    first_manifest = json.loads(first.read_text(encoding="utf-8"))
    second_manifest = json.loads(second.read_text(encoding="utf-8"))
    assert compare_manifests(first_manifest, second_manifest, ComparisonRules.empty()) == []
    assert first.read_bytes() == second.read_bytes()
    assert first_manifest["scenario_id"] == scenario_id
    assert first_manifest["trace"]
    assert str(tmp_path) not in first.read_text(encoding="utf-8")


def test_reference_runner_uses_real_characterized_boundaries(tmp_path: Path):
    standard = json.loads(
        run_scenario("standard.fixed.line", tmp_path / "standard", seed=1).read_text()
    )
    resource = json.loads(
        run_scenario("resource.custom-override", tmp_path / "resource", seed=1).read_text()
    )
    history = json.loads(
        run_scenario("history.legacy-v1", tmp_path / "history", seed=1).read_text()
    )
    cancelled = json.loads(
        run_scenario("error.cancel", tmp_path / "cancel", seed=1).read_text()
    )

    assert "create_task_output_dir" in [record["name"] for record in standard["trace"]]
    assert "split_script" in [record["name"] for record in standard["trace"]]
    assert "get_resource_path" in [record["name"] for record in resource["trace"]]
    assert resource["metadata"]["resolved_source"] == "custom"
    assert "load_storyboard" in [record["name"] for record in history["trace"]]
    assert history["storyboard"]["frames"][0]["image_prompt"] is None
    assert cancelled["metadata"]["status"] == "cancelled"
    assert cancelled["trace"][-1]["error"] == "CancelledError: fixture cancellation"


def test_runninghub_reference_records_parallel_completion_and_stable_frames(
    tmp_path: Path,
):
    manifest = json.loads(
        run_scenario(
            "standard.runninghub.concurrent",
            tmp_path,
            seed=1,
        ).read_text(encoding="utf-8")
    )

    frame_calls = [
        (record["name"], record["args"]["frame_index"])
        for record in manifest["trace"]
        if record["name"] in {"frame_processor.start", "frame_processor.complete"}
    ]
    assert frame_calls == [
        ("frame_processor.start", 0),
        ("frame_processor.start", 1),
        ("frame_processor.complete", 1),
        ("frame_processor.complete", 0),
    ]
    assert [frame["index"] for frame in manifest["storyboard"]["frames"]] == [0, 1]


@pytest.mark.parametrize(
    ("scenario_id", "expected_mode", "expected_path"),
    [
        ("standard.bgm.loop", "loop", "tests/fixtures/media/bgm.wav"),
        ("standard.bgm.truncate", "truncate", "tests/fixtures/media/bgm.wav"),
        ("standard.bgm.none", "none", None),
    ],
)
def test_bgm_reference_normalizes_legacy_modes(
    scenario_id: str,
    expected_mode: str,
    expected_path: str | None,
    tmp_path: Path,
):
    manifest = json.loads(
        run_scenario(scenario_id, tmp_path, seed=1).read_text(encoding="utf-8")
    )
    concat = next(
        record for record in manifest["trace"] if record["name"] == "video.concat_videos"
    )

    assert concat["args"]["bgm_mode"] == expected_mode
    assert concat["args"]["bgm_path"] == expected_path


def test_persistence_warning_reference_keeps_success_and_redacted_trace(
    tmp_path: Path,
):
    manifest = json.loads(
        run_scenario(
            "standard.persistence-warning",
            tmp_path,
            seed=1,
        ).read_text(encoding="utf-8")
    )
    persistence = [
        record
        for record in manifest["trace"]
        if record["kind"] == "persistence"
    ]

    assert manifest["metadata"]["status"] == "completed"
    assert [record["name"] for record in persistence] == [
        "save_task_metadata",
        "save_storyboard",
    ]
    assert persistence[0]["error"] is None
    assert persistence[1]["error"] == "OSError: disk full"


def test_batch_reference_is_ordered_and_omits_tracebacks(tmp_path: Path):
    path = run_scenario("batch.continue-after-failure", tmp_path, seed=1)
    manifest = json.loads(path.read_text(encoding="utf-8"))

    assert [
        (record["name"], record["args"]["topic"])
        for record in manifest["trace"]
    ] == [
        ("batch.generate.start", "first"),
        ("batch.generate.complete", "first"),
        ("batch.generate.start", "fixture failure"),
        ("batch.generate.start", "third"),
        ("batch.generate.complete", "third"),
    ]
    assert manifest["metadata"] == {
        "failed_count": 1,
        "pipeline": "batch",
        "results": [
            {"index": 1, "status": "success", "topic": "first"},
            {"index": 3, "status": "success", "topic": "third"},
        ],
        "errors": [
            {"index": 2, "status": "failed", "topic": "fixture failure"},
        ],
        "seed": 1,
        "status": "completed",
        "success_count": 2,
        "total_count": 3,
    }
    assert "traceback" not in path.read_text(encoding="utf-8")


def test_committed_golden_index_covers_and_hashes_all_representative_scenarios():
    index = json.loads((GOLDEN_ROOT / "manifest.json").read_text(encoding="utf-8"))

    assert index["schema_version"] == 1
    assert list(index["scenarios"]) == list(REPRESENTATIVE_SCENARIOS)
    assert set(M4_REFERENCE_SCENARIOS).issubset(index["scenarios"])
    for scenario_id, record in index["scenarios"].items():
        path = GOLDEN_ROOT / record["path"]
        assert path.name == f"{scenario_id}.json"
        assert hashlib.sha256(path.read_bytes()).hexdigest() == record["sha256"]
        assert validate_manifest(json.loads(path.read_text(encoding="utf-8")))
