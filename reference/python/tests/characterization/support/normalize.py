from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, datetime
from math import isfinite
from pathlib import Path
from typing import TypeAlias

JsonScalar: TypeAlias = None | bool | int | float | str
JsonValue: TypeAlias = JsonScalar | list["JsonValue"] | dict[str, "JsonValue"]

ISO_DATETIME = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$"
)


@dataclass(frozen=True)
class NormalizationContext:
    root: Path
    task_ids: frozenset[str]
    float_digits: int = 6


def normalize_value(value: object, context: NormalizationContext) -> JsonValue:
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        if not isfinite(value):
            raise TypeError("Golden floats must be finite")
        return round(value, context.float_digits)
    if isinstance(value, (datetime, date)):
        return "$DATETIME"
    if isinstance(value, Path):
        return _normalize_string(value.as_posix(), context, path_like=True)
    if isinstance(value, str):
        return _normalize_string(value, context, path_like=_looks_like_path(value, context))
    if isinstance(value, Mapping):
        if not all(isinstance(key, str) for key in value):
            raise TypeError("Golden mappings require string keys")
        return {
            key: normalize_value(value[key], context)
            for key in sorted(value)
        }
    if isinstance(value, (tuple, list)):
        return [normalize_value(item, context) for item in value]
    raise TypeError(f"Unsupported Golden value: {type(value).__name__}")


def _looks_like_path(value: str, context: NormalizationContext) -> bool:
    root = context.root.resolve()
    return (
        "/" in value
        or "\\" in value
        or value == str(root)
        or value == root.as_posix()
    )


def _normalize_string(
    value: str,
    context: NormalizationContext,
    *,
    path_like: bool,
) -> str:
    if ISO_DATETIME.fullmatch(value):
        return "$DATETIME"

    normalized = value.replace("\\", "/") if path_like else value
    if normalized in context.task_ids:
        return "$TASK"
    if path_like:
        normalized = "/".join(
            "$TASK" if segment in context.task_ids else segment
            for segment in normalized.split("/")
        )

    root = context.root.resolve().as_posix().rstrip("/")
    if normalized == root:
        return "$ROOT"
    if normalized.startswith(f"{root}/"):
        return normalized.replace(root, "$ROOT", 1)
    return normalized
