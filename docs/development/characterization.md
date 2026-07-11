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

Run the complete M0 suite from Pixelle-Video so its installed uv environment supplies the Python package:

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

1. Generate all affected scenarios or media fixtures into two new temporary directories with the same seed.
2. Compare both generated sets and confirm byte-identical normalized JSON.
3. Review every semantic difference against current Python behavior and the migration specification.
4. Replace only approved golden JSON or fixture files.
5. Recompute SHA-256 entries and verify every index points to an existing reviewed file.
6. Run the complete M0 gate and inspect `git diff` before committing.

For media, compare normalized ffprobe summaries and service behavior rather than MP4 container bytes. Duration tolerances must be path-specific and no wider than the observed encoder variance.

Resource inventory changes require path, count, and content-hash review. A new comparator Allowlist entry requires a named compatibility reason, an exact JSON Pointer, a regression test proving other paths still fail, and reviewer approval. Broad subtree Allowlists are not accepted.

Never commit credentials, provider responses containing signed URLs, machine-local paths, or unredacted exception text. Provider traces must pass the shared recursive redaction contract before they become fixtures or golden data.

## M1 Handoff

The first TypeScript Reference Runner must emit schema version 1 and compare cleanly with these Python manifests before any schema evolution is proposed. M1 may add a versioned schema only after both runners support the old version, migration rules are documented, and all representative scenarios dual-run successfully.

The deterministic pipeline kernel remains authoritative. Agent planning, memory, retrieval, tools, and skills may propose work, but they cannot bypass provider policy, persistence, media validation, or pipeline execution contracts.

## M0 Verification

The M0 gate was executed on 2026-07-11 with the sibling Python referee at Pixelle-Video 0.2.0:

- Complete characterization suite: 173 tests passed.
- Python Ruff gate: all reference tests and characterization scripts passed.
- Stability gate: the 24-test pipeline, trace, and persistence subset passed 20 consecutive runs (480 test executions).
- Reference determinism: two `/tmp` runs produced SHA-256 `62b42e71c3f9b3569817e5c484b18f81622d518796f229d2b0da25c7a4ef3dcd`; semantic comparison exited 0.
- TypeScript workspace baseline: typecheck passed and 8 Vitest tests passed.
- Offline safety: all eight representative scenarios passed with socket connections blocked, HOME isolated, and both repositories' runtime paths unchanged.

This baseline is the M1 entry gate. M1 starts by building the Electron main, preload, renderer, and utility-process skeleton around the existing schema version 1 contracts.
