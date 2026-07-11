import math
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


@pytest.mark.parametrize("value", [math.nan, math.inf, -math.inf])
def test_normalize_value_rejects_non_finite_floats(tmp_path: Path, value: float):
    context = NormalizationContext(root=tmp_path, task_ids=frozenset())

    with pytest.raises(TypeError, match="Golden floats must be finite"):
        normalize_value(value, context)


def test_normalize_value_replaces_task_ids_only_as_complete_path_segments(
    tmp_path: Path,
):
    task_id = "20260711_120000_ab12"
    context = NormalizationContext(root=tmp_path, task_ids=frozenset({task_id}))

    assert normalize_value(task_id, context) == "$TASK"
    assert normalize_value(f"output/{task_id}/final.mp4", context) == "output/$TASK/final.mp4"
    assert normalize_value(f"task {task_id} completed", context) == f"task {task_id} completed"
    assert normalize_value(f"output/{task_id}-retry/final.mp4", context) == (
        f"output/{task_id}-retry/final.mp4"
    )


def test_normalize_value_rejects_non_string_mapping_keys(tmp_path: Path):
    context = NormalizationContext(root=tmp_path, task_ids=frozenset())

    with pytest.raises(TypeError, match="Golden mappings require string keys"):
        normalize_value({1: "value"}, context)
