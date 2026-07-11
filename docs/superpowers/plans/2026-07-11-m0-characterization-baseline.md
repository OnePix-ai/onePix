# M0 Python Characterization Baseline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改变现有业务行为的前提下，为 Python 实现建立可重复、可归一化、可供 TypeScript 双跑比较的 Characterization、Fixture、Golden 和 Reference Runner 基线。

**Architecture:** 测试直接观察现有 Model、Persistence、Resource、Template、Pipeline、Provider 和 Media 边界；所有时间、任务 ID、根路径和不稳定媒体元数据在统一 Normalizer 中处理。外部服务由 Fake 或本地 Fixture 响应替代，Reference Runner 只输出版本化 JSON Manifest 和媒体摘要，不比较 MP4 字节。

**Tech Stack:** Python 3.11, pytest, pytest-asyncio, Ruff, dataclasses, Pydantic, Pillow, FFmpeg/ffprobe, existing Pixelle-Video services.

## Global Constraints

- 本阶段只增加测试、Fixture、Golden、脚本和开发文档；除测试暴露出无法观测的边界外，不修改生产业务逻辑。
- Characterization 测试冻结现有行为，包括看似不合理的行为；缺陷修复必须在后续版本化变更中单独完成。
- 不调用真实 LLM、ComfyUI、RunningHub 或收费模型服务，不写用户 `output/`、`data/` 或配置文件。
- 所有文件系统测试使用 `tmp_path`；所有时间、随机 ID 和根路径必须归一化。
- Golden 只能由版本化脚本生成，测试不得在断言失败时自动更新 Golden。
- 媒体比较使用 ffprobe 摘要、帧图和容差，不比较容器字节。
- 每个任务遵循 Red-Green-Refactor：先写失败测试并确认失败原因，再做最小测试支持实现，再运行目标测试和 Ruff。
- 每个任务独立提交；提交只包含该任务列出的文件。

## onePix Dual-Repository Path Mapping

本计划最初在 Pixelle-Video 仓库内编写。迁移目标现已确定为同级独立仓库 onePix，因此执行时使用以下路径映射；测试语义、任务顺序和门禁数值不变。**本节覆盖下文每一处原始路径、文件清单、命令参数和 `git add` 示例；下文原始文本不得按字面执行。**

| 原计划路径 | onePix 执行路径 |
|---|---|
| `tests/fixtures/**` | `reference/python/tests/fixtures/**` |
| `tests/characterization/**` | `reference/python/tests/characterization/**` |
| `tests/golden/**` | `reference/python/tests/golden/**` |
| `scripts/characterization/**` | `reference/python/scripts/characterization/**` |
| Python pytest markers in root `pyproject.toml` | `reference/python/pytest.ini` |
| Python production modules such as `pixelle_video/**` and `web/**` | `/Users/wangyl/Code/Pixelle-Video/**` (read and execute only) |

将 `<target>` 解释为 `/Users/wangyl/Code/onePix`，将 `<reference>` 解释为 `/Users/wangyl/Code/Pixelle-Video`。所有 Python `uv` 命令均从 `<reference>` 运行，以保留旧实现的相对资源解析；其测试、脚本、fixture 和 Golden 参数必须替换为 `<target>/reference/python/...` 的绝对路径。所有文件编辑、根 TypeScript `tests/**/*.ts`、以及 `git add`/`git commit` 命令均从 `<target>` 运行，并使用映射后的目标路径。`<reference>` 只提供行为，不接收测试或生产代码修改。例如：

```bash
cd /Users/wangyl/Code/Pixelle-Video
uv run pytest -c /Users/wangyl/Code/onePix/reference/python/pytest.ini /Users/wangyl/Code/onePix/reference/python/tests/characterization -q
```

不得为了运行 Characterization 而修改 Pixelle-Video 业务源码、模板、工作流、配置或输出目录。

---

## Task 1: Test Bootstrap and Deterministic Normalizer

**Files:**

- Modify: `pyproject.toml`
- Create: `tests/__init__.py`
- Create: `tests/characterization/__init__.py`
- Create: `tests/characterization/support/__init__.py`
- Create: `tests/characterization/support/normalize.py`
- Create: `tests/characterization/test_normalize.py`
- Create: `tests/fixtures/scenarios.json`

**Interfaces:**

- Consumes: repository root `Path`, known task IDs, and JSON-compatible Python values.
- Produces: `NormalizationContext(root: Path, task_ids: frozenset[str], float_digits: int = 6)`; `normalize_value(value: object, context: NormalizationContext) -> JsonValue`; scenario catalog schema version 1 keyed by stable scenario ID.

- [ ] **Step 1: Install the existing development dependency group**

Run:

```bash
uv sync --extra dev
uv run pytest --version
uv run ruff --version
```

Expected: all commands exit 0; no production dependency versions are changed unless `uv.lock` is out of sync with `pyproject.toml`.

- [ ] **Step 2: Register characterization markers and write the scenario catalog**

Add `characterization` and `golden` markers under `[tool.pytest.ini_options]`. Create `tests/fixtures/scenarios.json` with a top-level `schema_version: 1` and stable IDs for:

```toml
[tool.pytest.ini_options]
asyncio_mode = "auto"
testpaths = ["tests"]
markers = [
    "characterization: freezes behavior of the Python reference implementation",
    "golden: compares versioned deterministic artifacts",
]
```

```text
standard.generate.single
standard.fixed.paragraph
standard.fixed.line
standard.fixed.sentence
standard.fixed.empty
template.static.portrait
template.image.landscape
template.video.square
asset.image
asset.video
asset.mixed
digital-human.character
digital-human.product
digital-human.custom
i2v.first-image-only
action-transfer.duration-limit
batch.continue-after-failure
history.legacy-v1
error.auth
error.rate-limit
error.timeout
error.cancel
error.disk
resource.custom-override
```

Each entry contains only deterministic input metadata: `id`, `pipeline`, `mode`, `input`, `params`, `expected_capabilities`, and `tags`. Do not include credentials or machine paths.

- [ ] **Step 3: Write the failing normalizer tests**

In `tests/characterization/test_normalize.py`, import `NormalizationContext` and `normalize_value` before they exist and assert:

```python
def test_normalize_value_replaces_runtime_values_and_sorts_keys(tmp_path):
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
```

Also assert that `Path` values become POSIX strings, tuples become JSON arrays, booleans are not treated as integers, and unknown strings remain unchanged.

- [ ] **Step 4: Run the test and confirm the expected failure**

Run:

```bash
uv run pytest tests/characterization/test_normalize.py -q
```

Expected: collection fails because `tests.characterization.support.normalize` or its exported names do not exist. Any dependency import failure must be fixed before continuing.

- [ ] **Step 5: Implement the minimal normalizer**

In `normalize.py`, add a frozen `NormalizationContext` dataclass with `root: Path`, `task_ids: frozenset[str]`, and `float_digits: int = 6`. Implement recursive normalization for `None`, bool, int, float, `Path`, datetime/date, strings, mappings, tuples and lists.

String normalization order is fixed:

1. Replace exact ISO datetime strings with `$DATETIME`.
2. Replace every known task ID path segment or exact value with `$TASK`.
3. Replace the resolved repository/test root prefix with `$ROOT`.
4. Convert path separators to `/` only when the string is path-like.

Mappings are returned with lexicographically sorted string keys. Unsupported objects raise `TypeError` so nondeterministic values cannot silently enter Golden files.

Use this implementation shape exactly; `_normalize_string` is private and all downstream tasks import only the two public names:

```python
from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, datetime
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
    if value is None or isinstance(value, bool | int):
        return value
    if isinstance(value, float):
        return round(value, context.float_digits)
    if isinstance(value, datetime | date):
        return "$DATETIME"
    if isinstance(value, Path):
        return _normalize_string(value.as_posix(), context)
    if isinstance(value, str):
        return _normalize_string(value, context)
    if isinstance(value, Mapping):
        if not all(isinstance(key, str) for key in value):
            raise TypeError("Golden mappings require string keys")
        return {
            key: normalize_value(value[key], context)
            for key in sorted(value)
        }
    if isinstance(value, tuple | list):
        return [normalize_value(item, context) for item in value]
    raise TypeError(f"Unsupported Golden value: {type(value).__name__}")


def _normalize_string(value: str, context: NormalizationContext) -> str:
    if ISO_DATETIME.fullmatch(value):
        return "$DATETIME"
    normalized = value.replace("\\", "/")
    for task_id in sorted(context.task_ids, key=len, reverse=True):
        normalized = normalized.replace(task_id, "$TASK")
    root = context.root.resolve().as_posix().rstrip("/")
    if normalized == root:
        return "$ROOT"
    if normalized.startswith(f"{root}/"):
        return normalized.replace(root, "$ROOT", 1)
    return normalized
```

- [ ] **Step 6: Verify the normalizer and lint the new files**

Run:

```bash
uv run pytest tests/characterization/test_normalize.py -q
uv run ruff check tests/characterization/support tests/characterization/test_normalize.py
```

Expected: both commands exit 0.

- [ ] **Step 7: Commit Task 1**

```bash
git add pyproject.toml uv.lock tests/__init__.py tests/characterization tests/fixtures/scenarios.json
git commit -m "test: add characterization normalizer"
```

Include `uv.lock` only if `uv sync --extra dev` changed it for a declared dependency.

---

## Task 2: Domain Model and Validation Characterization

**Files:**

- Create: `tests/characterization/test_storyboard_models.py`
- Create: `tests/characterization/test_progress_and_media_models.py`

**Interfaces:**

- Consumes: `StoryboardConfig`, `StoryboardFrame`, `Storyboard`, `ProgressEvent`, and `MediaResult` from current production modules.
- Produces: executable compatibility assertions for defaults, completion/progress semantics, runtime nullability, validation bounds, and media discriminators; no reusable runtime API.

- [ ] **Step 1: Write failing storyboard behavior tests**

Assert the exact defaults of `StoryboardConfig(media_width=1080, media_height=1920)`, including `n_storyboard=5`, `video_fps=30`, local TTS, `frame_template="1080x1920/default.html"`, and nullable workflow/template fields.

Freeze these edge behaviors:

- An empty `Storyboard` has `is_completed is True` and `progress == 0.0`.
- A frame with no segment is incomplete; adding `video_segment_path` changes progress by exact frame fraction.
- `StoryboardFrame.created_at` and `Storyboard.created_at` are populated at construction.
- Runtime accepts `image_prompt=None` despite its non-optional annotation; serialize this value without coercion.

- [ ] **Step 2: Write failing ProgressEvent and MediaResult tests**

Assert `ProgressEvent` accepts exactly 0.0 and 1.0, rejects values below 0 or above 1 with the current message, preserves optional frame fields, and does not impose additional `step` or `action` validation.

Assert `MediaResult` only accepts `image` or `video`, preserves local paths and remote URLs, defaults duration to `None`, and exposes mutually exclusive `is_image`/`is_video` properties.

Use explicit assertions, including these exact boundary cases:

```python
from datetime import datetime

import pytest
from pydantic import ValidationError

from pixelle_video.models.media import MediaResult
from pixelle_video.models.progress import ProgressEvent
from pixelle_video.models.storyboard import Storyboard, StoryboardConfig, StoryboardFrame


def make_config() -> StoryboardConfig:
    return StoryboardConfig(media_width=1080, media_height=1920)


def test_empty_storyboard_completion_and_progress_are_asymmetric():
    storyboard = Storyboard(title="fixed", config=make_config())
    assert storyboard.is_completed is True
    assert storyboard.progress == 0.0


def test_frame_defaults_and_runtime_none_image_prompt():
    frame = StoryboardFrame(index=0, narration="line", image_prompt=None)  # type: ignore[arg-type]
    assert isinstance(frame.created_at, datetime)
    assert frame.duration == 0.0
    assert frame.image_prompt is None


@pytest.mark.parametrize("progress", [0.0, 1.0])
def test_progress_accepts_inclusive_bounds(progress: float):
    assert ProgressEvent(event_type="frame_step", progress=progress).progress == progress


@pytest.mark.parametrize("progress", [-0.01, 1.01])
def test_progress_rejects_out_of_range(progress: float):
    with pytest.raises(ValueError, match="Progress must be between 0.0 and 1.0"):
        ProgressEvent(event_type="frame_step", progress=progress)


def test_media_result_discriminator_and_url_shape():
    image = MediaResult(media_type="image", url="frames/01.png")
    video = MediaResult(
        media_type="video",
        url="https://fixture.invalid/video.mp4",
        duration=1.25,
    )
    assert (image.is_image, image.is_video, image.duration) == (True, False, None)
    assert (video.is_image, video.is_video, video.duration) == (False, True, 1.25)
    with pytest.raises(ValidationError):
        MediaResult(media_type="audio", url="audio.mp3")  # type: ignore[arg-type]
```

- [ ] **Step 3: Run the focused tests and inspect failures**

Run:

```bash
uv run pytest tests/characterization/test_storyboard_models.py tests/characterization/test_progress_and_media_models.py -q
```

Expected: at least one assertion fails while exact defaults and runtime edge behavior are being aligned with current implementation. If all assertions pass on first run, temporarily invert the empty-storyboard assertion, confirm pytest detects it, then restore the correct assertion.

- [ ] **Step 4: Align tests with observed behavior without changing production models**

Use exact dataclass/Pydantic values and exception text observed from the current source. Add normalization only for timestamps; do not relax semantic assertions.

- [ ] **Step 5: Verify and commit Task 2**

Run:

```bash
uv run pytest tests/characterization/test_storyboard_models.py tests/characterization/test_progress_and_media_models.py -q
uv run ruff check tests/characterization/test_storyboard_models.py tests/characterization/test_progress_and_media_models.py
```

Expected: both commands exit 0.

```bash
git add tests/characterization/test_storyboard_models.py tests/characterization/test_progress_and_media_models.py
git commit -m "test: characterize domain model behavior"
```

---

## Task 3: Persistence and Legacy History Contract

**Files:**

- Create: `tests/fixtures/legacy-history/v1/metadata.json`
- Create: `tests/fixtures/legacy-history/v1/storyboard.json`
- Create: `tests/fixtures/legacy-history/v1/index.json`
- Create: `tests/characterization/test_persistence_contract.py`

**Interfaces:**

- Consumes: `PersistenceService(output_dir: str)`, storyboard models, Task 1 `normalize_value`, and pytest `tmp_path`.
- Produces: legacy fixture schema v1 and assertions for metadata/storyboard save/load, task listing, index ordering, missing/corrupt files, and legacy key mapping.

- [ ] **Step 1: Create a hand-authored legacy v1 fixture**

The fixture uses task ID `20250102_030405_abcd`, relative artifact paths, fixed ISO timestamps and legacy config keys `image_width`, `image_height`, and `image_workflow`. The fixture must contain two frames, one completed task metadata record and an index with one task. Store index content as `index.json`; the test copies it to `.index.json` inside `tmp_path` to avoid hidden-fixture tooling issues.

The legacy config payload is exact:

```json
{
  "task_id": "20250102_030405_abcd",
  "n_storyboard": 2,
  "image_width": 1080,
  "image_height": 1920,
  "image_workflow": "selfhost/image_flux.json",
  "frame_template": "1080x1920/image_default.html"
}
```

- [ ] **Step 2: Write failing async persistence tests**

Cover:

- `PersistenceService` creates `.index.json` in an empty output directory.
- `save_task_metadata` injects `task_id`, converts top-level datetimes, and updates the index.
- `list_tasks` sorts descending, filters status, then applies offset/limit.
- `save_storyboard`/`load_storyboard` round-trip all currently serialized fields.
- `_config_to_dict` currently omits `api_video_params`; freeze that omission as a named compatibility test.
- Legacy keys map to `media_width`, `media_height`, and `media_workflow`.
- Missing metadata/storyboard returns `None`; malformed JSON is logged and returns `None` on load.

Build the round-trip assertion from fixed values:

```python
@pytest.mark.asyncio
async def test_storyboard_round_trip_and_current_config_omission(tmp_path):
    service = PersistenceService(str(tmp_path / "output"))
    task_id = "20250102_030405_abcd"
    config = StoryboardConfig(
        media_width=1080,
        media_height=1920,
        task_id=task_id,
        api_video_params={"duration": 5},
    )
    storyboard = Storyboard(
        title="fixed",
        config=config,
        frames=[
            StoryboardFrame(  # type: ignore[arg-type]
                index=0,
                narration="line",
                image_prompt=None,
            )
        ],
        created_at=datetime.fromisoformat("2025-01-02T03:04:05"),
    )

    await service.save_storyboard(task_id, storyboard)
    payload = json.loads(service.get_storyboard_path(task_id).read_text("utf-8"))
    assert "api_video_params" not in payload["config"]
    loaded = await service.load_storyboard(task_id)
    assert loaded is not None
    assert loaded.title == "fixed"
    assert loaded.frames[0].image_prompt is None
```

- [ ] **Step 3: Run the focused tests and confirm failure before fixture wiring**

Run:

```bash
uv run pytest tests/characterization/test_persistence_contract.py -q
```

Expected: tests fail because fixture copy/setup helpers or expected serialized payloads are incomplete; the failure must be in test support, not a network or user-directory side effect.

- [ ] **Step 4: Complete fixture setup and exact payload assertions**

Use `tmp_path / "output"` for every `PersistenceService`. Compare parsed JSON through `normalize_value`; separately assert key presence/absence so sorting does not hide schema changes. Do not call private helpers except the named omission test, which documents the existing serialization defect explicitly.

- [ ] **Step 5: Verify and commit Task 3**

Run:

```bash
uv run pytest tests/characterization/test_persistence_contract.py -q
uv run ruff check tests/characterization/test_persistence_contract.py
```

Expected: both commands exit 0.

```bash
git add tests/fixtures/legacy-history tests/characterization/test_persistence_contract.py
git commit -m "test: freeze persistence compatibility contract"
```

---

## Task 4: Resource, Template, and Workflow Inventory

**Files:**

- Create: `tests/fixtures/templates/expected-inventory.json`
- Create: `tests/fixtures/workflows/expected-inventory.json`
- Create: `tests/characterization/test_resource_inventory.py`
- Create: `tests/characterization/test_template_contract.py`

**Interfaces:**

- Consumes: current resource/template utility functions plus repository `templates/` and `workflows/` trees.
- Produces: schema-versioned inventory fixtures with `{path, sha256}` records and exact fallback/DSL assertions consumed by M3.

- [ ] **Step 1: Generate inventory candidates for review**

Run read-only discovery:

```bash
find templates -type f -name '*.html' | sort
find workflows -type f -name '*.json' | sort
```

Manually encode the reviewed relative paths into versioned JSON fixtures with `schema_version: 1`, expected count 31 for templates and 29 for workflows, plus SHA-256 per file. Do not make the test regenerate expected hashes.

The inventory schema is exact; each discovered file produces one concrete record:

```json
{
  "schema_version": 1,
  "expected_count": 31,
  "files": [
    {
      "path": "templates/1080x1080/image_minimal_framed.html",
      "sha256": "762d8209b41fc363794addc7dc4aef543ae943e6529d988c07e88d001fbd03eb"
    }
  ]
}
```

Add the remaining records from the exact output of the discovery commands and `shasum -a 256`; tests validate both `^[0-9a-f]{64}$` and current file content.

- [ ] **Step 2: Write failing resource precedence and inventory tests**

Using `monkeypatch.chdir(tmp_path)`, create the same relative resource in root and `data/`, then assert the custom `data/{resource}` file wins. Also assert merged listings de-duplicate by relative path and preserve deterministic sorting.

Against the repository fixtures, assert exact path sets, expected counts, file existence and hashes. A changed template/workflow must fail with its relative path in the assertion message.

Use one hash implementation in the test module:

```python
def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()
```

- [ ] **Step 3: Write failing template DSL tests**

Cover:

- `parse_template_size` for all three supported aspect directories and invalid dimensions.
- `resolve_template_path(None)` and legacy `default.html` mapping to `image_default.html`.
- `get_template_type` for `static_`, `image_`, `video_`, unknown prefixes, and `asset_default.html` visibility behavior.
- Parameter syntax `{{name:type=default}}` for text, number, color and bool.
- Preset placeholders `title`, `text`, `image`, and `index`.
- Missing or malformed meta behavior exactly as current implementation.

- [ ] **Step 4: Run focused tests and confirm inventory/DSL failures**

Run:

```bash
uv run pytest tests/characterization/test_resource_inventory.py tests/characterization/test_template_contract.py -q
```

Expected: initial failures identify unresolved fixture hashes or mismatched current fallback semantics. Review source and align expected behavior; do not update production templates in M0.

- [ ] **Step 5: Verify and commit Task 4**

Run:

```bash
uv run pytest tests/characterization/test_resource_inventory.py tests/characterization/test_template_contract.py -q
uv run ruff check tests/characterization/test_resource_inventory.py tests/characterization/test_template_contract.py
```

Expected: both commands exit 0 and report 31 templates plus 29 workflows.

```bash
git add tests/fixtures/templates tests/fixtures/workflows tests/characterization/test_resource_inventory.py tests/characterization/test_template_contract.py
git commit -m "test: lock resource and template inventories"
```

---

## Task 5: Pipeline Trace Harness and Standard Call Order

**Files:**

- Create: `tests/characterization/support/fakes.py`
- Create: `tests/characterization/support/trace.py`
- Create: `tests/characterization/test_linear_pipeline_trace.py`
- Create: `tests/characterization/test_standard_pipeline_trace.py`

**Interfaces:**

- Consumes: `LinearVideoPipeline`, `PipelineContext`, `StandardPipeline`, current progress/model types, and constructor-injected deterministic fake values.
- Produces: `TraceRecord(sequence: int, kind: str, name: str, args: JsonValue, result: JsonValue | None, error: str | None)`; `TraceRecorder.record(...)`; `FakeContentGenerators`, `FakeFrameProcessor`, `FakeVideoService`, and `FakePersistenceService` consumed by Tasks 8-9.

- [ ] **Step 1: Write a failing eight-stage trace test**

Create an in-test `TracingLinearPipeline` subclass whose lifecycle methods append their method names and whose `finalize` returns a deterministic `VideoGenerationResult`. Assert the exact eight-stage sequence and that `handle_exception` runs once when any stage raises, followed by re-raising the original exception.

The shared trace types are exact:

```python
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
```

- [ ] **Step 2: Run and confirm the harness is missing**

Run:

```bash
uv run pytest tests/characterization/test_linear_pipeline_trace.py -q
```

Expected: collection or assertions fail because `TraceRecorder` and deterministic result builders are not implemented.

- [ ] **Step 3: Implement reusable fakes and trace normalization**

`TraceRecorder` stores ordered records with `sequence`, `kind`, `name`, normalized `args`, normalized `result`, and optional `error`. Add explicit fake services for title, narration, image prompt, frame processing, video concat and persistence. Each fake receives a recorder and returns constructor-supplied deterministic data; no fake may accept arbitrary missing attributes.

- [ ] **Step 4: Write the StandardPipeline trace tests**

Patch task directory/time helpers, content generators, `VideoService`, config manager and core collaborators at their import sites. Cover:

- Generate mode calls narration generation before title/visual planning.
- Fixed mode uses the selected split strategy and ignores `n_scenes`.
- Static template skips visual Prompt and media generation.
- Serial frames retain input order and accumulate duration.
- RunningHub parallelism activates only for a `runninghub/` workflow with limit greater than 1, and gathered results are restored by original frame index.
- Progress events are causally ordered and remain below 1.0 until final completion.
- Video success plus metadata persistence failure returns success with the observed warning behavior.

Persist expected traces in assertions as structured lists, not opaque snapshots.

- [ ] **Step 5: Run the focused trace suite**

Run:

```bash
uv run pytest tests/characterization/test_linear_pipeline_trace.py tests/characterization/test_standard_pipeline_trace.py -q
uv run ruff check tests/characterization/support tests/characterization/test_linear_pipeline_trace.py tests/characterization/test_standard_pipeline_trace.py
```

Expected: both commands exit 0; no real output directory, browser, FFmpeg or network call occurs.

- [ ] **Step 6: Commit Task 5**

```bash
git add tests/characterization/support tests/characterization/test_linear_pipeline_trace.py tests/characterization/test_standard_pipeline_trace.py
git commit -m "test: characterize pipeline execution traces"
```

---

## Task 6: Provider Request and Error Mapping Contracts

**Files:**

- Create: `tests/fixtures/providers/llm-success.json`
- Create: `tests/fixtures/providers/image-success.json`
- Create: `tests/fixtures/providers/video-success.json`
- Create: `tests/fixtures/providers/error-auth.json`
- Create: `tests/fixtures/providers/error-rate-limit.json`
- Create: `tests/characterization/providers/__init__.py`
- Create: `tests/characterization/providers/test_llm_contract.py`
- Create: `tests/characterization/providers/test_image_provider_contract.py`
- Create: `tests/characterization/providers/test_video_provider_contract.py`

**Interfaces:**

- Consumes: concrete current provider clients, Task 5 `TraceRecorder`, synthetic JSON fixtures, and monkeypatched HTTP/SDK methods.
- Produces: normalized provider call records `{capability, provider, operation, request, polling, result|error}` with secrets redacted; no production provider abstraction is introduced in M0.

- [ ] **Step 1: Write failing provider mapping tests**

Monkeypatch the concrete HTTP/SDK client used by each service and record the outgoing method, URL/model, headers excluding secret values, JSON body, timeout and polling sequence. Freeze request mapping for one representative current adapter in each capability: LLM, image and video.

Assert local path versus remote URL handling and the current terminal states for success, authentication failure, rate limit, provider 5xx, timeout, malformed payload and cancelled polling.

- [ ] **Step 2: Run and confirm client seams are patched correctly**

Run:

```bash
uv run pytest tests/characterization/providers -q
```

Expected: initial failures show unimplemented response fixtures or a wrong patch location. A real DNS attempt is a test failure and must be eliminated before continuing.

- [ ] **Step 3: Add deterministic response fixtures and exact assertions**

Fixtures contain synthetic IDs, fixed URLs under `https://fixture.invalid/`, and minimal provider-shaped payloads. Redact `Authorization`, API keys, signed URLs and proxy credentials in recorded traces. Normalize polling timestamps and random request IDs.

Use this redaction boundary for every provider trace:

```python
SECRET_KEYS = frozenset(
    {"authorization", "api-key", "api_key", "token", "secret", "proxy_password"}
)


def redact_secrets(value: object) -> object:
    if isinstance(value, dict):
        return {
            key: "$REDACTED" if key.lower() in SECRET_KEYS else redact_secrets(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [redact_secrets(item) for item in value]
    return value
```

- [ ] **Step 4: Verify and commit Task 6**

Run:

```bash
uv run pytest tests/characterization/providers -q
uv run ruff check tests/characterization/providers
```

Expected: both commands exit 0 with network disabled.

```bash
git add tests/fixtures/providers tests/characterization/providers
git commit -m "test: freeze provider request contracts"
```

---

## Task 7: Deterministic Media Fixtures and ffprobe Golden

**Files:**

- Create: `scripts/characterization/generate_media_fixtures.py`
- Create: `scripts/characterization/probe_media.py`
- Create: `tests/fixtures/media/manifest.json`
- Create: `tests/characterization/test_video_service_contract.py`

**Interfaces:**

- Consumes: executable FFmpeg/ffprobe paths, `VideoService.concat_videos`, subprocess argument arrays, and media fixture paths.
- Produces: `normalize_probe(raw: dict[str, object]) -> dict[str, object]`; `probe_media(path: Path, ffprobe: str = "ffprobe") -> dict[str, object]`; deterministic fixture generator CLI; media manifest schema version 1.

- [ ] **Step 1: Write failing probe normalization tests**

In `test_video_service_contract.py`, assert that `probe_media.py` converts ffprobe JSON into a stable summary containing only:

```text
format.duration
format.format_name
streams[].codec_type
streams[].codec_name
streams[].width
streams[].height
streams[].r_frame_rate
streams[].sample_rate
streams[].channels
```

Durations are rounded to 3 decimals, streams sort by codec type/index, and machine paths/tags are excluded.

- [ ] **Step 2: Run and confirm the probe helper is absent**

Run:

```bash
uv run pytest tests/characterization/test_video_service_contract.py -q
```

Expected: collection fails because the media probe helper does not exist.

- [ ] **Step 3: Implement fixture generation and probing**

`generate_media_fixtures.py` invokes repository-resolved FFmpeg to create in a caller-provided output directory:

- 1 second 640x360 color video at 30 fps.
- 1 second 48 kHz mono sine-wave audio.
- One combined MP4.
- Two deterministic short segments for concat.

The script refuses to overwrite unless `--force` is passed and prints SHA-256 plus normalized probe summaries. `probe_media.py` uses `subprocess.run` argument arrays with timeout and `check=True`; it never invokes a shell.

Use this subprocess boundary:

```python
def probe_media(path: Path, ffprobe: str = "ffprobe") -> dict[str, object]:
    completed = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            (
                "format=duration,format_name:"
                "stream=index,codec_type,codec_name,width,height,r_frame_rate,"
                "sample_rate,channels"
            ),
            "-of",
            "json",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=30,
    )
    return normalize_probe(json.loads(completed.stdout))
```

- [ ] **Step 4: Generate and review the media manifest**

Run:

```bash
uv run python scripts/characterization/generate_media_fixtures.py --output tests/fixtures/media --force
uv run python scripts/characterization/probe_media.py tests/fixtures/media/input.mp4
```

Expected: generated files decode successfully and `manifest.json` contains tool version, generation arguments, SHA-256 and normalized summaries. Commit only fixtures whose combined size is below 2 MiB; otherwise commit the manifest and generate binaries in test setup from the recorded commands.

- [ ] **Step 5: Characterize concat and BGM behavior**

Test `VideoService.concat_videos` for single/multiple segment behavior, no BGM, loop and truncate modes, output replacement, missing input and ffmpeg failure. Assert resolution, FPS, stream count and duration tolerance; do not assert MP4 bytes.

- [ ] **Step 6: Verify and commit Task 7**

Run:

```bash
uv run pytest tests/characterization/test_video_service_contract.py -q
uv run ruff check scripts/characterization tests/characterization/test_video_service_contract.py
```

Expected: both commands exit 0 and every committed/generated media file passes ffprobe.

```bash
git add scripts/characterization/generate_media_fixtures.py scripts/characterization/probe_media.py tests/fixtures/media tests/characterization/test_video_service_contract.py
git commit -m "test: add deterministic media baseline"
```

---

## Task 8: Versioned Reference Runner and Semantic Comparator

**Files:**

- Create: `scripts/characterization/run_reference.py`
- Create: `scripts/characterization/compare_reference.py`
- Create: `tests/golden/reference/manifest.json`
- Create: `tests/characterization/test_reference_manifest.py`
- Create: `tests/characterization/test_semantic_comparator.py`

**Interfaces:**

- Consumes: scenario catalog v1, Task 1 normalizer, Task 5 fakes/traces, Task 7 media summaries, and JSON manifests.
- Produces: `run_scenario(scenario_id: str, output_dir: Path, seed: int) -> Path`; `validate_manifest(value: object) -> dict[str, JsonValue]`; `compare_value(pointer: str, reference: JsonValue, candidate: JsonValue, rules: ComparisonRules) -> list[Difference]`; `compare_manifests(reference: object, candidate: object, rules: ComparisonRules) -> list[Difference]`; CLI exit codes 0 equal, 1 mismatch, 2 invalid input.

- [ ] **Step 1: Write failing manifest schema tests**

Define and assert a manifest with:

```json
{
  "schema_version": 1,
  "implementation": "python-0.2.0",
  "scenario_id": "standard.fixed.line",
  "input": {},
  "trace": [],
  "progress_events": [],
  "storyboard": {},
  "metadata": {},
  "artifacts": [],
  "media_probes": []
}
```

Required fields must reject omission. Artifact entries use normalized relative path, kind, size and SHA-256; media files also carry a normalized probe summary.

- [ ] **Step 2: Write failing comparator tests**

Cover deep equality, JSON key order independence, float normalization, `$ROOT/$TASK/$DATETIME`, ordered sequential traces, frame-scoped ordering for concurrent traces, path-specific duration tolerances and an explicit path-based Allowlist. Failure output must show JSON Pointer, reference value and candidate value.

- [ ] **Step 3: Run and confirm runner/comparator imports fail**

Run:

```bash
uv run pytest tests/characterization/test_reference_manifest.py tests/characterization/test_semantic_comparator.py -q
```

Expected: collection fails because runner/comparator modules are absent.

- [ ] **Step 4: Implement the minimal runner**

`run_reference.py` accepts `--scenario`, `--output`, and `--seed`; loads only IDs present in `tests/fixtures/scenarios.json`; installs the Task 5 fakes for offline scenarios; writes one normalized manifest atomically; exits non-zero for unknown scenarios or leaked secrets/absolute paths.

For M0, generate at least these representative manifests:

```text
standard.generate.single
standard.fixed.paragraph
standard.fixed.line
standard.fixed.sentence
template.static.portrait
resource.custom-override
history.legacy-v1
error.cancel
```

- [ ] **Step 5: Implement the semantic comparator**

`compare_reference.py REFERENCE CANDIDATE` validates schema versions before comparison, applies only named tolerance/Allowlist rules, prints a concise diff and returns exit code 1 on semantic mismatch. Unknown manifest versions or Allowlist paths fail closed.

Define the comparison types once in the comparator module:

```python
@dataclass(frozen=True)
class ComparisonRules:
    float_tolerances: dict[str, float]
    unordered_paths: frozenset[str]
    allowlist_paths: frozenset[str]


@dataclass(frozen=True)
class Difference:
    pointer: str
    reference: JsonValue
    candidate: JsonValue
    reason: str


def compare_manifests(
    reference: object,
    candidate: object,
    rules: ComparisonRules,
) -> list[Difference]:
    validate_manifest(reference)
    validate_manifest(candidate)
    return compare_value("", reference, candidate, rules)
```

- [ ] **Step 6: Generate twice and prove determinism**

Run each representative scenario into two temporary directories, then compare corresponding manifests:

```bash
uv run python scripts/characterization/run_reference.py --scenario standard.fixed.line --output /tmp/pixelle-reference-a --seed 1
uv run python scripts/characterization/run_reference.py --scenario standard.fixed.line --output /tmp/pixelle-reference-b --seed 1
uv run python scripts/characterization/compare_reference.py /tmp/pixelle-reference-a/standard.fixed.line.json /tmp/pixelle-reference-b/standard.fixed.line.json
```

Expected: comparator exits 0. Repeat through a parametrized pytest for all eight representative scenarios and copy one reviewed set to `tests/golden/reference/` with `manifest.json` indexing scenario files and SHA-256.

- [ ] **Step 7: Verify and commit Task 8**

Run:

```bash
uv run pytest tests/characterization/test_reference_manifest.py tests/characterization/test_semantic_comparator.py -q
uv run ruff check scripts/characterization tests/characterization/test_reference_manifest.py tests/characterization/test_semantic_comparator.py
```

Expected: both commands exit 0; two runs with the same seed compare equal.

```bash
git add scripts/characterization/run_reference.py scripts/characterization/compare_reference.py tests/golden/reference tests/characterization/test_reference_manifest.py tests/characterization/test_semantic_comparator.py
git commit -m "test: add Python reference runner"
```

---

## Task 9: M0 Gate, Documentation, and Handoff

**Files:**

- Modify: `README.md`
- Create: `docs/development/characterization.md`
- Create: `tests/characterization/test_no_external_io.py`

**Interfaces:**

- Consumes: Task 8 `run_scenario`, pytest monkeypatch/tmp_path, socket API, and repository mutation snapshots.
- Produces: an offline safety gate, operator documentation, and an M0 completion summary used as M1 planning input.

- [ ] **Step 1: Write the external-I/O guard test**

Run the representative Reference Runner suite with socket connection creation patched to fail, user `HOME` redirected to `tmp_path`, and repository `output/`, `data/`, `config.yaml` snapshots compared before/after. Assert no external socket and no user/repository runtime mutation occurs.

Use a fail-closed socket patch:

```python
def reject_connection(*args, **kwargs):
    target = args[0] if args else kwargs
    raise AssertionError(f"external connection attempted: {target}")


def test_reference_scenarios_do_not_use_network_or_user_state(monkeypatch, tmp_path):
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setattr(socket, "create_connection", reject_connection)
    monkeypatch.setattr(socket.socket, "connect", reject_connection)
    before = snapshot_runtime_paths(REPOSITORY_ROOT)
    for scenario_id in REPRESENTATIVE_SCENARIOS:
        run_scenario(scenario_id, tmp_path / "runs", seed=1)
    assert snapshot_runtime_paths(REPOSITORY_ROOT) == before
```

Define the referenced constants and snapshot helper in the same test module:

```python
import hashlib
import socket
from pathlib import Path

from scripts.characterization.run_reference import run_scenario


REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
REPRESENTATIVE_SCENARIOS = (
    "standard.generate.single",
    "standard.fixed.paragraph",
    "standard.fixed.line",
    "standard.fixed.sentence",
    "template.static.portrait",
    "resource.custom-override",
    "history.legacy-v1",
    "error.cancel",
)
RUNTIME_PATHS = ("output", "data", "config.yaml")


def snapshot_runtime_paths(root: Path) -> dict[str, str | None]:
    snapshot: dict[str, str | None] = {}
    for relative in RUNTIME_PATHS:
        path = root / relative
        if not path.exists():
            snapshot[relative] = None
            continue
        files = [item for item in path.rglob("*") if item.is_file()] if path.is_dir() else [path]
        digest = hashlib.sha256()
        for item in sorted(files):
            digest.update(item.relative_to(root).as_posix().encode())
            digest.update(item.read_bytes())
        snapshot[relative] = digest.hexdigest()
    return snapshot
```

- [ ] **Step 2: Run and confirm the guard catches a deliberate connection**

Temporarily add a test-local `socket.create_connection(("fixture.invalid", 443))`, run:

```bash
uv run pytest tests/characterization/test_no_external_io.py -q
```

Expected: the guard fails with the attempted host. Remove the deliberate call and rerun to green.

- [ ] **Step 3: Document the workflow**

In `docs/development/characterization.md`, document:

- Why Python remains the migration referee.
- Environment bootstrap and required FFmpeg/ffprobe versions.
- Scenario, Fixture, Golden and Manifest schemas.
- Exact commands to run, compare and intentionally regenerate Golden.
- Review rules for inventory/hash changes and Allowlist additions.
- Secret redaction, no-paid-provider policy and media tolerances.
- M1 handoff: TypeScript runner must emit schema version 1 before any schema evolution.

Add a short README link under development/testing documentation without changing product usage content.

- [ ] **Step 4: Run the complete M0 gate**

Run:

```bash
uv run pytest tests/characterization -q
uv run ruff check tests scripts/characterization
uv run python scripts/characterization/run_reference.py --scenario standard.fixed.line --output /tmp/pixelle-reference-final-a --seed 1
uv run python scripts/characterization/run_reference.py --scenario standard.fixed.line --output /tmp/pixelle-reference-final-b --seed 1
uv run python scripts/characterization/compare_reference.py /tmp/pixelle-reference-final-a/standard.fixed.line.json /tmp/pixelle-reference-final-b/standard.fixed.line.json
git status --short
```

Expected:

- Characterization suite and Ruff exit 0.
- Comparator exits 0.
- No untracked runtime output appears outside the files listed by this plan.
- Representative suite performs no real network call.

- [ ] **Step 5: Run the stability gate**

Run the core compatibility subset 20 times:

```bash
for run in $(seq 1 20); do uv run pytest tests/characterization/test_linear_pipeline_trace.py tests/characterization/test_standard_pipeline_trace.py tests/characterization/test_persistence_contract.py -q || exit 1; done
```

Expected: all 20 runs exit 0 with identical test counts and no flaky failure.

- [ ] **Step 6: Commit Task 9**

```bash
git add README.md docs/development/characterization.md tests/characterization/test_no_external_io.py
git commit -m "docs: document characterization workflow"
```

- [ ] **Step 7: Prepare the M1 planning input**

Record in the M0 completion summary:

- Exact passing commands and counts.
- Golden manifest schema version and scenario IDs.
- Explicitly frozen compatibility defects, including omitted `api_video_params`.
- M0 Allowlist and media tolerances.
- Repository tree after M0 and stable APIs available to M1.
- Any platform-specific FFmpeg or font differences observed.

M0 is complete only when this summary and every Task 1-9 commit are reviewable from a clean worktree.
