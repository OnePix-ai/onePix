# Python Characterization and Migration Referee

## Purpose

The existing Pixelle-Video Python implementation is the behavioral referee for the onePix migration. It freezes observable domain models, persistence, resources, orchestration, provider requests, media behavior, progress events, and legacy compatibility while the Electron and TypeScript implementation is built.

Python is test-only migration infrastructure. It is not included in or invoked by the released Electron application. Keep the Reference Runner through at least two completed Electron release cycles and until every migrated pipeline passes the dual-run gate.

## Environment

The repositories are siblings:

```text
Code/
  Pixelle-Video/   # Python reference implementation and uv environment
  onePix/          # TypeScript target and characterization assets
```

Bootstrap from the Python repository:

```bash
cd /Users/wangyl/Code/Pixelle-Video
uv sync --extra dev
ffmpeg -version
ffprobe -version
```

The reviewed M0 media baseline uses FFmpeg and ffprobe 8.0.1. A different compatible version may be used only after regenerating fixtures in a temporary directory and reviewing normalized probe and behavior differences. Set `PIXELLE_REFERENCE_ROOT` when the Python source repository is not the default sibling.

## Versioned Data

### Scenarios

`reference/python/tests/fixtures/scenarios.json` has `schema_version: 1` and a mapping keyed by stable scenario ID. Each scenario records its pipeline, mode, input, parameters, expected capabilities, and tags. IDs are compatibility contracts; rename one only with an explicit migration note.

The M0 Reference Runner covers these representative scenarios:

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

The M4 referee uses `implementation: "python-0.3.0"` and reviews this sorted
scenario set:

```text
batch.continue-after-failure
error.cancel
history.legacy-v1
resource.custom-override
standard.bgm.loop
standard.bgm.none
standard.bgm.truncate
standard.fixed.empty
standard.fixed.line
standard.fixed.paragraph
standard.fixed.sentence
standard.generate.single
standard.persistence-warning
standard.runninghub.concurrent
template.image.landscape
template.static.portrait
template.video.square
```

`M4_REFERENCE_SCENARIOS` is the same list without the two retained
resource/history compatibility cases.

### Fixtures

Fixtures replace every paid or external boundary. Provider fixtures model success, authentication, rate limiting, server failures, timeouts, malformed payloads, polling, and cancellation. Media fixtures are deterministic FFmpeg outputs with SHA-256 and normalized ffprobe summaries. Resource inventories freeze relative paths and content hashes. Legacy history fixtures freeze old persistence formats.

Characterization and Reference Runner tests must not contact real services, use paid-provider credentials, read user state, or mutate either repository's runtime `output/`, `data/`, or `config.yaml` paths.

### Golden Manifests

Reference manifests use `schema_version: 1` and require:

```text
implementation, scenario_id, input, trace, progress_events,
storyboard, metadata, artifacts, media_probes
```

Artifacts contain a normalized path, kind, size, and SHA-256. Media summaries contain a normalized path plus `format.duration`, `format.format_name`, and normalized stream records. Runtime roots, task IDs, and datetimes are represented by `$ROOT`, `$TASK`, and `$DATETIME`. Non-finite numbers, absolute paths, credentials, signed URL queries, and secret-bearing fields are invalid.

`reference/python/tests/golden/reference/manifest.json` indexes all reviewed scenario JSON files and their SHA-256 values. JSON object key order is irrelevant; sequential trace order and order within a frame remain significant.

## Run and Compare

Run the complete characterization suite from Pixelle-Video so its installed uv
environment supplies the Python package:

```bash
uv run pytest -c ../onePix/reference/python/pytest.ini ../onePix/reference/python/tests/characterization -q
uv run ruff check ../onePix/reference/python/tests ../onePix/reference/python/scripts/characterization
```

Run the same scenario twice and compare normalized manifests:

```bash
uv run python ../onePix/reference/python/scripts/characterization/run_reference.py \
  --scenario standard.fixed.line --output /tmp/onepix-reference-a --seed 1
uv run python ../onePix/reference/python/scripts/characterization/run_reference.py \
  --scenario standard.fixed.line --output /tmp/onepix-reference-b --seed 1
uv run python ../onePix/reference/python/scripts/characterization/compare_reference.py \
  /tmp/onepix-reference-a/standard.fixed.line.json \
  /tmp/onepix-reference-b/standard.fixed.line.json
```

Comparator exit codes are `0` for equal, `1` for a semantic mismatch, and `2` for invalid input or comparison rules.

## Regenerating Reviewed Data

Golden and inventory changes are intentional review events, not automatic test updates.

Generate and compare all 17 representative manifests from Pixelle-Video:

```bash
SCENARIOS=(
  batch.continue-after-failure
  error.cancel
  history.legacy-v1
  resource.custom-override
  standard.bgm.loop
  standard.bgm.none
  standard.bgm.truncate
  standard.fixed.empty
  standard.fixed.line
  standard.fixed.paragraph
  standard.fixed.sentence
  standard.generate.single
  standard.persistence-warning
  standard.runninghub.concurrent
  template.image.landscape
  template.static.portrait
  template.video.square
)
GOLDEN_A=/tmp/onepix-golden-review-a
GOLDEN_B=/tmp/onepix-golden-review-b
for SCENARIO in "${SCENARIOS[@]}"; do
  uv run python ../onePix/reference/python/scripts/characterization/run_reference.py \
    --scenario "$SCENARIO" --output "$GOLDEN_A" --seed 1
  uv run python ../onePix/reference/python/scripts/characterization/run_reference.py \
    --scenario "$SCENARIO" --output "$GOLDEN_B" --seed 1
  uv run python ../onePix/reference/python/scripts/characterization/compare_reference.py \
    "$GOLDEN_A/$SCENARIO.json" "$GOLDEN_B/$SCENARIO.json"
  cmp "$GOLDEN_A/$SCENARIO.json" "$GOLDEN_B/$SCENARIO.json"
done
```

After semantic review, replace the approved JSON files and rebuild the sorted
index deterministically:

```bash
GOLDEN_ROOT=../onePix/reference/python/tests/golden/reference
for SCENARIO in "${SCENARIOS[@]}"; do
  cp "$GOLDEN_A/$SCENARIO.json" "$GOLDEN_ROOT/$SCENARIO.json"
done
uv run python -c 'import hashlib,json,pathlib; root=pathlib.Path("../onePix/reference/python/tests/golden/reference"); ids=sorted(item.name.removesuffix(".json") for item in root.glob("*.json") if item.name != "manifest.json"); value={"schema_version":1,"scenarios":{item:{"path":f"{item}.json","sha256":hashlib.sha256((root/f"{item}.json").read_bytes()).hexdigest()} for item in ids}}; (root/"manifest.json").write_text(json.dumps(value,indent=2)+"\n",encoding="utf-8")'
uv run pytest -c ../onePix/reference/python/pytest.ini \
  ../onePix/reference/python/tests/characterization/test_reference_manifest.py -q
```

Generate two complete media sets, compare their normalized manifests, and inspect every reviewed hash/probe before replacement:

```bash
MEDIA_A=/tmp/onepix-media-review-a
MEDIA_B=/tmp/onepix-media-review-b
uv run python ../onePix/reference/python/scripts/characterization/generate_media_fixtures.py \
  --output "$MEDIA_A" --force
uv run python ../onePix/reference/python/scripts/characterization/generate_media_fixtures.py \
  --output "$MEDIA_B" --force
cmp "$MEDIA_A/manifest.json" "$MEDIA_B/manifest.json"
shasum -a 256 "$MEDIA_A/input.mp4" "$MEDIA_A/segment-1.mp4" \
  "$MEDIA_A/segment-2.mp4" "$MEDIA_A/bgm.wav"
uv run python ../onePix/reference/python/scripts/characterization/probe_media.py \
  "$MEDIA_A/input.mp4"
```

Only after review, replace `reference/python/tests/fixtures/media/{input.mp4,segment-1.mp4,segment-2.mp4,bgm.wav,manifest.json}` with the files from `$MEDIA_A`. Then run the full gate and inspect `git diff --stat` plus every JSON diff before committing.

For media, compare normalized ffprobe summaries and service behavior rather than MP4 container bytes. M0 service assertions allow an absolute duration difference of at most `0.2` seconds. The committed manifest comparator currently has no float tolerance; any future tolerance must name an exact JSON Pointer and be no wider than observed encoder variance.

Resource inventory changes require path, count, and content-hash review. A new comparator Allowlist entry requires a named compatibility reason, an exact JSON Pointer, a regression test proving other paths still fail, and reviewer approval. Broad subtree Allowlists are not accepted.

Never commit credentials, provider responses containing signed URLs, machine-local paths, or unredacted exception text. Provider traces must pass the shared recursive redaction contract before they become fixtures or golden data.

## M1 Handoff

The first TypeScript Reference Runner must emit schema version 1 and compare cleanly with these Python manifests before any schema evolution is proposed. M1 may add a versioned schema only after both runners support the old version, migration rules are documented, and all representative scenarios dual-run successfully.

The deterministic pipeline kernel remains authoritative. Agent planning, memory, retrieval, tools, and skills may propose work, but they cannot bypass provider policy, persistence, media validation, or pipeline execution contracts.

### Frozen compatibility facts

- `PersistenceService._config_to_dict` omits `api_video_params` when saving a storyboard. This is an explicitly frozen defect, not permission to silently discard the field in a future schema. Preserve it for legacy-v1 comparison and fix it only through a versioned migration.
- Fixed mode ignores `n_scenes`; static templates skip image-prompt and media generation; concurrent frame results are restored to original frame-index order.
- A successful final video remains successful when metadata persistence fails and reports a persistence warning.
- The M4 persistence-warning fixture fails only the Storyboard write so the
  normalized trace retains the successful metadata call followed by the
  redacted warning.
- Batch generation is strictly serial, continues after an item failure, and
  omits legacy traceback strings from normalized output.
- Legacy BGM `once` is normalized to `truncate`; a missing BGM path is normalized
  to `none` regardless of the inert legacy mode value.
- Seedance `cancelled` polling currently continues until timeout rather than becoming an immediate cancellation result.
- The M0 comparator CLI uses `ComparisonRules.empty()`: no committed Allowlist paths, unordered paths, or float tolerances. Test-only rules prove the mechanism fails closed but are not migration exceptions.

### Stable M1 inputs

- `run_scenario(scenario_id: str, output_dir: Path, seed: int) -> Path`
- `validate_manifest(value: object) -> dict[str, JsonValue]`
- `compare_value(pointer, reference, candidate, rules) -> list[Difference]`
- `compare_manifests(reference, candidate, rules) -> list[Difference]`
- `TraceRecorder`, provider trace/redaction helpers, offline pipeline fakes, `probe_media`, and deterministic media generation under `reference/python/`.
- Repository topology is `apps/desktop` plus `packages/contracts` for M1, with Python referee assets isolated under `reference/python` and never included in Electron packages.

### Platform observations

- The reviewed M0 host is macOS x64 with FFmpeg/ffprobe 8.0.1.
- macOS resolves `/tmp` to `/private/tmp`; both Reference and media runners canonicalize output roots before normalization, and regression tests require byte-identical manifests through either spelling and through symlinks.
- M0 established no cross-platform font or template-rendering baseline. M3 must use packaged fonts, fixed Chromium/DPR, and per-platform visual evidence rather than treating the macOS baseline as proof for Windows or Apple Silicon.
- Windows x64 and macOS arm64 package/runtime observations remain M1 gates; they were not inferred from this macOS x64 run.

## M0 Verification

The M0 gate was executed on 2026-07-11 with the sibling Python referee at Pixelle-Video 0.2.0:

- Complete characterization suite: 182 tests passed.
- Python Ruff gate: all reference tests and characterization scripts passed.
- Stability gate: the 24-test pipeline, trace, and persistence subset passed 20 consecutive runs (480 test executions).
- Reference determinism: two `/tmp` runs produced SHA-256 `62b42e71c3f9b3569817e5c484b18f81622d518796f229d2b0da25c7a4ef3dcd`; semantic comparison exited 0.
- TypeScript workspace baseline: typecheck passed and 8 Vitest tests passed.
- Offline safety: all eight representative scenarios passed with socket connections blocked, HOME isolated, and both repositories' runtime paths unchanged.

This baseline is the M1 entry gate. M1 starts by building the Electron main, preload, renderer, and utility-process skeleton around the existing schema version 1 contracts.
