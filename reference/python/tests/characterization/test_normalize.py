from datetime import datetime
from pathlib import Path

import pytest

from .support.normalize import NormalizationContext, normalize_value


def test_normalize_value_replaces_runtime_values_and_sorts_keys(tmp_path: Path):
    context = NormalizationContext(
        root=tmp_path,
        task_ids=frozenset({"20260711_120000_ab12"}),
        float_digits=6,
    )
    value = {
        "z": 1.23456789,
        "path": str(tmp_path / "output" / "20260711_120000_ab12" / "final.mp4"),
        "created_at": "2026-07-11T12:00:00.123456",
        "nested": [{"task_id": "20260711_120000_ab12"}],
    }

    assert normalize_value(value, context) == {
        "created_at": "$DATETIME",
        "nested": [{"task_id": "$TASK"}],
        "path": "$ROOT/output/$TASK/final.mp4",
        "z": 1.234568,
    }


def test_normalize_value_handles_json_compatible_runtime_types(tmp_path: Path):
    context = NormalizationContext(root=tmp_path, task_ids=frozenset())

    assert normalize_value(Path("frames/01.png"), context) == "frames/01.png"
    assert normalize_value((True, 2, 3.25), context) == [True, 2, 3.25]
    assert normalize_value(datetime(2026, 7, 11, 12, 0), context) == "$DATETIME"
    assert normalize_value("unchanged prose", context) == "unchanged prose"


def test_normalize_value_rejects_values_that_cannot_enter_json(tmp_path: Path):
    context = NormalizationContext(root=tmp_path, task_ids=frozenset())

    with pytest.raises(TypeError, match="Unsupported Golden value: set"):
        normalize_value({"not-json"}, context)


def test_normalize_value_rejects_non_string_mapping_keys(tmp_path: Path):
    context = NormalizationContext(root=tmp_path, task_ids=frozenset())

    with pytest.raises(TypeError, match="Golden mappings require string keys"):
        normalize_value({1: "value"}, context)
