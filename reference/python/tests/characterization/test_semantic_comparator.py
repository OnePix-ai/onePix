import copy
import json
from pathlib import Path

import pytest
from scripts.characterization.compare_reference import (
    ComparisonRules,
    compare_manifests,
    main,
)

from .test_reference_manifest import valid_manifest


def test_comparator_ignores_mapping_order_but_preserves_list_order():
    reference = valid_manifest()
    candidate = {key: reference[key] for key in reversed(reference)}

    assert compare_manifests(reference, candidate, ComparisonRules.empty()) == []

    candidate = valid_manifest()
    candidate["trace"] = [{"name": "second"}, {"name": "first"}]
    reference["trace"] = [{"name": "first"}, {"name": "second"}]
    differences = compare_manifests(reference, candidate, ComparisonRules.empty())
    assert differences[0].pointer == "/trace/0/name"


def test_comparator_applies_only_path_specific_float_tolerance():
    reference = valid_manifest()
    candidate = valid_manifest()
    reference["media_probes"] = [
        {
            "path": "tests/fixtures/media/input.mp4",
            "probe": {
                "format": {"duration": 1.0, "format_name": "mov,mp4"},
                "streams": [],
            },
        }
    ]
    candidate["media_probes"] = [
        {
            "path": "tests/fixtures/media/input.mp4",
            "probe": {
                "format": {"duration": 1.15, "format_name": "mov,mp4"},
                "streams": [],
            },
        }
    ]
    rules = ComparisonRules(
        float_tolerances={"/media_probes/0/probe/format/duration": 0.2},
        unordered_paths=frozenset(),
        allowlist_paths=frozenset(),
    )

    assert compare_manifests(reference, candidate, rules) == []

    candidate["metadata"] = {"duration": 1.15}
    reference["metadata"] = {"duration": 1.0}
    differences = compare_manifests(reference, candidate, rules)
    assert differences[0].pointer == "/metadata/duration"


def test_comparator_allowlist_is_explicit_and_unknown_paths_fail_closed():
    reference = valid_manifest()
    candidate = valid_manifest()
    reference["metadata"] = {"legacy_bug": "reference"}
    candidate["metadata"] = {"legacy_bug": "candidate"}
    rules = ComparisonRules(
        float_tolerances={},
        unordered_paths=frozenset(),
        allowlist_paths=frozenset({"/metadata/legacy_bug"}),
    )

    assert compare_manifests(reference, candidate, rules) == []

    invalid_rules = ComparisonRules(
        float_tolerances={},
        unordered_paths=frozenset(),
        allowlist_paths=frozenset({"/metadata/not-present"}),
    )
    with pytest.raises(ValueError, match="allowlist"):
        compare_manifests(reference, candidate, invalid_rules)


def test_comparator_can_ignore_only_declared_concurrent_collection_order():
    reference = valid_manifest()
    candidate = valid_manifest()
    reference["trace"] = [
        {"frame": 0, "events": [{"name": "start"}, {"name": "complete"}]},
        {"frame": 1, "events": [{"name": "start"}, {"name": "complete"}]},
    ]
    candidate["trace"] = list(reversed(copy.deepcopy(reference["trace"])))
    rules = ComparisonRules(
        float_tolerances={},
        unordered_paths=frozenset({"/trace"}),
        allowlist_paths=frozenset(),
    )

    assert compare_manifests(reference, candidate, rules) == []

    candidate["trace"][0]["events"].reverse()
    differences = compare_manifests(reference, candidate, rules)
    assert differences
    assert differences[0].pointer.endswith("/events/0/name")


def test_flat_trace_unordered_rule_is_frame_scoped_and_preserves_global_order():
    reference = valid_manifest()
    candidate = valid_manifest()
    reference["trace"] = [
        {"kind": "boundary", "name": "setup", "args": {}},
        {"kind": "service", "name": "start", "args": {"frame_index": 0}},
        {"kind": "service", "name": "start", "args": {"frame_index": 1}},
        {"kind": "service", "name": "complete", "args": {"frame_index": 1}},
        {"kind": "service", "name": "complete", "args": {"frame_index": 0}},
        {"kind": "boundary", "name": "concat", "args": {}},
    ]
    candidate["trace"] = [
        {"kind": "boundary", "name": "setup", "args": {}},
        {"kind": "service", "name": "start", "args": {"frame_index": 1}},
        {"kind": "service", "name": "start", "args": {"frame_index": 0}},
        {"kind": "service", "name": "complete", "args": {"frame_index": 0}},
        {"kind": "service", "name": "complete", "args": {"frame_index": 1}},
        {"kind": "boundary", "name": "concat", "args": {}},
    ]
    rules = ComparisonRules(
        float_tolerances={},
        unordered_paths=frozenset({"/trace"}),
        allowlist_paths=frozenset(),
    )

    assert compare_manifests(reference, candidate, rules) == []

    candidate["trace"][1], candidate["trace"][3] = (
        candidate["trace"][3],
        candidate["trace"][1],
    )
    assert compare_manifests(reference, candidate, rules)

    candidate["trace"] = [candidate["trace"][-1], *candidate["trace"][:-1]]
    assert compare_manifests(reference, candidate, rules)


def test_comparator_reports_json_pointer_reference_candidate_and_reason():
    reference = valid_manifest()
    candidate = valid_manifest()
    candidate["scenario_id"] = "different"

    differences = compare_manifests(reference, candidate, ComparisonRules.empty())

    assert len(differences) == 1
    difference = differences[0]
    assert difference.pointer == "/scenario_id"
    assert difference.reference == "standard.fixed.line"
    assert difference.candidate == "different"
    assert difference.reason == "values differ"


def test_comparator_does_not_treat_booleans_as_tolerated_numbers():
    reference = valid_manifest()
    candidate = valid_manifest()
    reference["metadata"] = {"duration": True}
    candidate["metadata"] = {"duration": 1.0}
    rules = ComparisonRules(
        float_tolerances={"/metadata/duration": 1.0},
        unordered_paths=frozenset(),
        allowlist_paths=frozenset(),
    )

    with pytest.raises(ValueError, match="must resolve to numbers"):
        compare_manifests(reference, candidate, rules)

    reference["metadata"] = {"duration": 1}
    assert compare_manifests(reference, candidate, rules) == []


def test_comparator_cli_returns_zero_one_and_two(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
):
    reference_path = tmp_path / "reference.json"
    candidate_path = tmp_path / "candidate.json"
    reference_path.write_text(json.dumps(valid_manifest()), encoding="utf-8")
    candidate_path.write_text(json.dumps(valid_manifest()), encoding="utf-8")

    assert main([str(reference_path), str(candidate_path)]) == 0

    candidate = valid_manifest()
    candidate["scenario_id"] = "different"
    candidate_path.write_text(json.dumps(candidate), encoding="utf-8")
    assert main([str(reference_path), str(candidate_path)]) == 1
    assert '"pointer": "/scenario_id"' in capsys.readouterr().out

    candidate_path.write_text("not json", encoding="utf-8")
    assert main([str(reference_path), str(candidate_path)]) == 2
    assert "invalid input" in capsys.readouterr().err.lower()
