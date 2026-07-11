from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from pathlib import Path

try:
    from .run_reference import validate_manifest
except ImportError:  # Direct script execution.
    from run_reference import validate_manifest


@dataclass(frozen=True)
class ComparisonRules:
    float_tolerances: dict[str, float]
    unordered_paths: frozenset[str]
    allowlist_paths: frozenset[str]

    @classmethod
    def empty(cls) -> "ComparisonRules":
        return cls(float_tolerances={}, unordered_paths=frozenset(), allowlist_paths=frozenset())


@dataclass(frozen=True)
class Difference:
    pointer: str
    reference: object
    candidate: object
    reason: str


def _escape_pointer(value: str) -> str:
    return value.replace("~", "~0").replace("/", "~1")


def _join_pointer(pointer: str, value: str | int) -> str:
    return f"{pointer}/{_escape_pointer(str(value))}"


def _resolve_pointer(value: object, pointer: str) -> object:
    if pointer == "":
        return value
    current = value
    for raw_segment in pointer.removeprefix("/").split("/"):
        segment = raw_segment.replace("~1", "/").replace("~0", "~")
        if isinstance(current, dict) and segment in current:
            current = current[segment]
        elif isinstance(current, list) and segment.isdigit() and int(segment) < len(current):
            current = current[int(segment)]
        else:
            raise ValueError(f"comparison rule points to missing path: {pointer}")
    return current


def _validate_rules(reference: object, candidate: object, rules: ComparisonRules) -> None:
    for pointer in rules.allowlist_paths:
        try:
            _resolve_pointer(reference, pointer)
            _resolve_pointer(candidate, pointer)
        except ValueError as error:
            raise ValueError(f"allowlist path is invalid: {pointer}") from error
    for pointer in rules.unordered_paths:
        reference_value = _resolve_pointer(reference, pointer)
        candidate_value = _resolve_pointer(candidate, pointer)
        if not isinstance(reference_value, list) or not isinstance(candidate_value, list):
            raise ValueError(f"unordered path must resolve to lists: {pointer}")
    for pointer, tolerance in rules.float_tolerances.items():
        if tolerance < 0:
            raise ValueError(f"float tolerance must be non-negative: {pointer}")
        reference_value = _resolve_pointer(reference, pointer)
        candidate_value = _resolve_pointer(candidate, pointer)
        if type(reference_value) not in (int, float) or type(candidate_value) not in (
            int,
            float,
        ):
            raise ValueError(f"float tolerance path must resolve to numbers: {pointer}")


def _canonical(value: object) -> str:
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":"))


def _frame_scope(value: object) -> str | None:
    if not isinstance(value, dict):
        return None
    for field in ("frame", "frame_index"):
        if field in value and type(value[field]) in (int, str):
            return str(value[field])
    args = value.get("args")
    if isinstance(args, dict):
        for field in ("frame_index", "frame_current"):
            if field in args and type(args[field]) in (int, str):
                return str(args[field])
    return None


def _without_global_sequence(value: object) -> object:
    if not isinstance(value, dict) or "sequence" not in value:
        return value
    return {key: item for key, item in value.items() if key != "sequence"}


def _frame_scoped_segments(values: list[object]) -> tuple[list[object], bool]:
    segments: list[object] = []
    frames: dict[str, list[object]] = {}
    found_frame = False

    def flush_frames() -> None:
        nonlocal frames
        if frames:
            segments.append({"concurrent_frames": frames})
            frames = {}

    for value in values:
        frame = _frame_scope(value)
        if frame is None:
            flush_frames()
            segments.append({"global": value})
            continue
        found_frame = True
        frames.setdefault(frame, []).append(_without_global_sequence(value))
    flush_frames()
    return segments, found_frame


def compare_value(
    pointer: str,
    reference: object,
    candidate: object,
    rules: ComparisonRules,
) -> list[Difference]:
    if pointer in rules.allowlist_paths:
        return []
    if (
        pointer in rules.float_tolerances
        and type(reference) in (int, float)
        and type(candidate) in (int, float)
    ):
        if abs(float(reference) - float(candidate)) <= rules.float_tolerances[pointer]:
            return []
        return [Difference(pointer, reference, candidate, "float tolerance exceeded")]
    if type(reference) is not type(candidate):
        return [Difference(pointer, reference, candidate, "types differ")]
    if isinstance(reference, dict):
        differences: list[Difference] = []
        reference_keys = set(reference)
        candidate_keys = set(candidate)
        for key in sorted(reference_keys | candidate_keys):
            child_pointer = _join_pointer(pointer, key)
            if key not in reference:
                differences.append(Difference(child_pointer, None, candidate[key], "unexpected key"))
            elif key not in candidate:
                differences.append(Difference(child_pointer, reference[key], None, "missing key"))
            else:
                differences.extend(
                    compare_value(child_pointer, reference[key], candidate[key], rules)
                )
        return differences
    if isinstance(reference, list):
        reference_items = reference
        candidate_items = candidate
        if pointer in rules.unordered_paths:
            reference_segments, reference_is_frame_scoped = _frame_scoped_segments(reference)
            candidate_segments, candidate_is_frame_scoped = _frame_scoped_segments(candidate)
            if reference_is_frame_scoped or candidate_is_frame_scoped:
                return compare_value(
                    f"{pointer}/@segments",
                    reference_segments,
                    candidate_segments,
                    rules,
                )
            reference_items = sorted(reference, key=_canonical)
            candidate_items = sorted(candidate, key=_canonical)
        if len(reference_items) != len(candidate_items):
            return [Difference(pointer, reference, candidate, "list lengths differ")]
        differences = []
        for index, (reference_item, candidate_item) in enumerate(
            zip(reference_items, candidate_items, strict=True)
        ):
            differences.extend(
                compare_value(_join_pointer(pointer, index), reference_item, candidate_item, rules)
            )
        return differences
    if reference != candidate:
        return [Difference(pointer, reference, candidate, "values differ")]
    return []


def compare_manifests(
    reference: object,
    candidate: object,
    rules: ComparisonRules,
) -> list[Difference]:
    validate_manifest(reference)
    validate_manifest(candidate)
    _validate_rules(reference, candidate, rules)
    return compare_value("", reference, candidate, rules)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Compare normalized onePix reference manifests")
    parser.add_argument("reference", type=Path)
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args(argv)
    try:
        reference = json.loads(args.reference.read_text(encoding="utf-8"))
        candidate = json.loads(args.candidate.read_text(encoding="utf-8"))
        differences = compare_manifests(reference, candidate, ComparisonRules.empty())
    except (OSError, json.JSONDecodeError, TypeError, ValueError) as error:
        print(f"invalid input: {error}", file=sys.stderr)
        return 2
    if differences:
        for difference in differences:
            print(
                json.dumps(
                    {
                        "pointer": difference.pointer,
                        "reference": difference.reference,
                        "candidate": difference.candidate,
                        "reason": difference.reason,
                    },
                    ensure_ascii=True,
                    sort_keys=True,
                )
            )
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
