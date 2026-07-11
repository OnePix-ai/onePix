from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from .normalize import JsonValue, NormalizationContext, normalize_value


@dataclass(frozen=True)
class TraceRecord:
    sequence: int
    kind: str
    name: str
    args: JsonValue
    result: JsonValue | None = None
    error: str | None = None


class TraceRecorder:
    def __init__(self, context: NormalizationContext) -> None:
        self.context = context
        self.records: list[TraceRecord] = []

    @classmethod
    def for_root(
        cls,
        root: Path,
        *,
        task_ids: frozenset[str] = frozenset({"20260711_120000_ab12"}),
    ) -> "TraceRecorder":
        return cls(NormalizationContext(root=root, task_ids=task_ids))

    def record(
        self,
        *,
        kind: str,
        name: str,
        args: object,
        result: object = None,
        error: BaseException | None = None,
    ) -> None:
        self.records.append(
            TraceRecord(
                sequence=len(self.records),
                kind=kind,
                name=name,
                args=normalize_value(args, self.context),
                result=normalize_value(result, self.context),
                error=None if error is None else f"{type(error).__name__}: {error}",
            )
        )
