# M4 Standard Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the versioned Standard generate/fixed pipeline, generate-mode Batch use case, minimal Quick Create desktop flow, and candidate-bound M4 compatibility evidence on the existing M2/M3 foundation.

**Architecture:** Freeze provider-neutral contracts first, then implement the eight deterministic stages behind `standard@1.0.0`. Application Batch and Electron UI call the same TaskCoordinator path; provider, media, persistence, and future Agent behavior stay behind typed ports.

**Tech Stack:** Node.js 24, pnpm 11, TypeScript 7, Zod 4, Vitest 4, Electron 43, React 19, Playwright 1.61, FFmpeg/ffprobe, Python 3 with pytest/ruff through the sibling Pixelle-Video uv environment.

## Global Constraints

- Node must remain `>=24 <26`; pnpm must remain `>=11 <12`.
- `pnpm-workspace.yaml` `allowBuilds` remains exactly `electron`, `electron-winstaller`, and `esbuild`.
- Pipeline identity is `standard@1.0.0`; the exact stage order is `setup_environment`, `generate_content`, `determine_title`, `plan_visuals`, `initialize_storyboard`, `produce_assets`, `post_production`, `finalize`.
- `stage.progress` is stage-relative and monotonic within a stage. Main projects it across eight stages, caps every pre-terminal projection at `0.99`, and emits `1` only for `pipeline.completed`.
- Standard Context and checkpoint data are strict JSON. They contain refs, not bytes, credentials, absolute paths, SDK objects, functions, or AbortSignals.
- Blank Standard text fails as `INPUT_INVALID` before workspace creation.
- Generate-mode Batch accepts 1-100 topics, uses one immutable shared configuration, executes child tasks strictly serially, and continues after a child failure.
- RunningHub-eligible frame concurrency is 1-8, bounded by the task snapshot, and always restores result order by original frame index.
- A published/probed final video remains successful when metadata or Storyboard persistence fails; warnings are ordered metadata before Storyboard.
- PR tests use deterministic fixtures and deny external network and paid provider access.
- The M4 UI is a single in-document Quick Create flow with at most one same-page advanced disclosure; no nested modals, nested cards, multi-window workflow, overlap, or horizontal overflow.
- M4 branch-local implementation may proceed, but milestone acceptance and merge require the independent M3 trusted gate for the same candidate.
- Every task uses TDD: observe the named failing test, add only the behavior under test, run the focused gate, then commit.
- Names ending in `Fixture`, `valid*`, `deferred`, or `*Event` inside test
  snippets are local frozen builders/constants implemented in that same test
  Step; they are never deferred product APIs.

---

## File Responsibility Map

### Existing files modified

- `packages/application/src/ports.ts`: `PipelineStepRuntime` and Step execution contract.
- `packages/application/src/index.ts`: public Application exports.
- `packages/application/package.json`: Zod for Standard/Batch Application contracts.
- `packages/pipelines/src/runner.ts`: runtime delivery, immediate external-ref checkpointing, stage progress validation.
- `packages/pipelines/src/index.ts`: Standard public exports.
- `packages/pipelines/package.json`: workspace dependencies required by Standard contracts.
- `packages/model-ports/package.json`: Domain dependency for shared refs.
- `packages/model-ports/src/index.ts`: generation/workflow port exports.
- `apps/desktop/src/utility/media/preview-service.ts`: delegate common template execution.
- `apps/desktop/src/utility/index.ts`: Standard services, registry, and M3 media assembly.
- `packages/contracts/src/ipc.ts`: full task activity event contract.
- `packages/contracts/src/index.ts`: task activity exports.
- `packages/domain/src/media-ref.ts`: short-lived final playback reference.
- `apps/desktop/src/main/ipc-handlers.ts`: lossless Pipeline-to-UI event projection and pre-terminal cap.
- `apps/desktop/src/preload/api.ts`: typed task activity subscription.
- `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`: Quick Create orchestration.
- `apps/desktop/src/renderer/src/app.css`: Codex-style single-flow layout and responsive constraints.
- `package.json`: M4 commands.
- `.github/workflows/desktop-build.yml`: trusted M4 checks and evidence upload.
- `README.md`: milestone status only after evidence is current.

### Focused files created

- `packages/model-ports/src/generation/common.ts`: shared adapter identity, diagnostics, and budgets.
- `packages/model-ports/src/generation/text.ts`: text request/result schema and port.
- `packages/model-ports/src/generation/image.ts`: image request/result schema and port.
- `packages/model-ports/src/generation/video.ts`: video request/result schema and port.
- `packages/model-ports/src/generation/workflow.ts`: submit/collect/cancel lifecycle and external refs.
- `packages/model-ports/src/generation/index.ts`: generation exports.
- `packages/application/src/capability.ts`: shared provider/model/workflow selection.
- `packages/application/src/standard/contracts.ts`: Standard input/config request schemas.
- `packages/application/src/standard/defaults.ts`: trusted non-environment default normalization.
- `packages/application/src/standard/index.ts`: Standard Application exports.
- `packages/pipelines/src/standard/contracts.ts`: Standard context/output/warning schemas.
- `packages/pipelines/src/standard/split.ts`: exact fixed-text splitter.
- `packages/pipelines/src/standard/progress.ts`: stage-relative work-unit calculation.
- `packages/pipelines/src/standard/services.ts`: semantic planning/media/persistence ports.
- `packages/pipelines/src/standard/scheduler.ts`: bounded ordered frame scheduler.
- `packages/pipelines/src/standard/steps/*.ts`: one file per deterministic stage.
- `packages/pipelines/src/standard/definition.ts`: `standard@1.0.0` assembly.
- `packages/pipelines/src/standard/index.ts`: Standard exports.
- `packages/application/src/batch/contracts.ts`: Batch input/output schemas.
- `packages/application/src/batch/create-batch.ts`: serial Batch use case.
- `packages/application/src/batch/index.ts`: Batch exports.
- `apps/desktop/src/utility/media/template-render-service.ts`: shared verified template execution.
- `apps/desktop/src/utility/media/frame-render-service.ts`: frame PNG Artifact publication.
- `apps/desktop/src/utility/standard/services.ts`: Utility Standard adapters over M3/model ports.
- `packages/contracts/src/task-activity.ts`: complete Renderer activity union.
- `packages/persistence/src/task-resource-store.ts`: guarded task-owned local media import.
- `apps/desktop/src/main/protocols/playback-protocol.ts`: sender-scoped final MP4 access.
- `apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx`: form and validated request construction.
- `apps/desktop/src/renderer/src/features/tasks/TaskActivity.tsx`: in-place progress/error/warning/result view.
- `tests/support/m4-fixtures.ts`: deterministic IDs, ports, clock, and normalized manifests.
- `tests/integration/standard-media.test.ts`: real local M3 render/FFmpeg integration.
- `tests/contract/m4-standard-golden.contract.test.ts`: Python/TS semantic comparison.
- `tests/e2e/quick-create.electron.spec.ts`: complete desktop path.
- `scripts/run-m4-canonical.mjs`: candidate-bound Canonical gate.
- `scripts/run-m4-tests.mjs`: cross-platform explicit M4 Vitest list.
- `scripts/run-m4-repeat.mjs`: exactly 20 sequential Canonical attempts.
- `scripts/m4-audit.mjs`: local/trusted evidence audit.
- `vitest.m4-coverage.config.ts`: 90/90/90/85 M4 core thresholds.

---

### Task 1: Expand The Python M4 Behavior Referee

**Files:**
- Modify: `reference/python/tests/fixtures/scenarios.json`
- Modify: `reference/python/scripts/characterization/run_reference.py`
- Modify: `reference/python/tests/characterization/test_scenario_catalog.py`
- Modify: `reference/python/tests/characterization/test_reference_manifest.py`
- Modify: `reference/python/tests/characterization/test_standard_pipeline_trace.py`
- Create: `reference/python/tests/characterization/test_batch_contract.py`
- Create/Update: `reference/python/tests/golden/reference/*.json`
- Modify: `reference/python/tests/golden/reference/manifest.json`
- Modify: `docs/development/characterization.md`

**Interfaces:**
- Consumes: sibling `Pixelle-Video` at commit `848b054e4fae40dabc62ec58e960b573e83793ac`.
- Produces: `M4_REFERENCE_SCENARIOS`, `implementation: "python-0.3.0"`,
  deterministic normalized manifests, and exact Python traces used by Task 13.

- [ ] **Step 1: Add failing catalog and manifest expectations**

```python
M4_REFERENCE_SCENARIOS = tuple(sorted({
    "batch.continue-after-failure",
    "error.cancel",
    "standard.bgm.loop",
    "standard.bgm.none",
    "standard.bgm.truncate",
    "standard.fixed.empty",
    "standard.fixed.line",
    "standard.fixed.paragraph",
    "standard.fixed.sentence",
    "standard.generate.single",
    "standard.persistence-warning",
    "standard.runninghub.concurrent",
    "template.image.landscape",
    "template.static.portrait",
    "template.video.square",
}))
REPRESENTATIVE_SCENARIOS = tuple(sorted({
    *M4_REFERENCE_SCENARIOS,
    "history.legacy-v1",
    "resource.custom-override",
}))

def test_m4_reference_scenarios_are_all_reviewed():
    index = json.loads(GOLDEN_INDEX.read_text(encoding="utf-8"))
    assert tuple(index["scenarios"]) == REPRESENTATIVE_SCENARIOS
    assert set(M4_REFERENCE_SCENARIOS).issubset(index["scenarios"])
```

- [ ] **Step 2: Run the focused test and observe the missing-scenario failure**

Run from `/Users/wangyl/Code/Pixelle-Video`:

```bash
uv run pytest -c ../onePix/reference/python/pytest.ini \
  ../onePix/reference/python/tests/characterization/test_scenario_catalog.py \
  ../onePix/reference/python/tests/characterization/test_reference_manifest.py -q
```

Expected: FAIL because five new Standard/BGM/concurrency/persistence IDs are
absent from the catalog and nine M4 IDs are not yet in the Golden index.

- [ ] **Step 3: Add exact scenario records**

Add these strict records to `scenarios.json`:

```json
{
  "standard.runninghub.concurrent": {
    "pipeline": "standard",
    "mode": "fixed",
    "input": "First frame.\nSecond frame.",
    "params": {
      "split_mode": "line",
      "media_workflow": "runninghub/image_flux.json",
      "runninghub_concurrent_limit": 2
    },
    "expected_capabilities": ["speech", "image", "video-compose"],
    "tags": ["standard", "concurrency"]
  },
  "standard.bgm.loop": {
    "pipeline": "standard",
    "mode": "fixed",
    "input": "BGM fixture.",
    "params": {"bgm_mode": "loop", "bgm_path": "tests/fixtures/media/bgm.wav"},
    "expected_capabilities": ["speech", "image", "video-compose"],
    "tags": ["standard", "bgm"]
  },
  "standard.bgm.truncate": {
    "pipeline": "standard",
    "mode": "fixed",
    "input": "BGM fixture.",
    "params": {"bgm_mode": "truncate", "bgm_path": "tests/fixtures/media/bgm.wav"},
    "expected_capabilities": ["speech", "image", "video-compose"],
    "tags": ["standard", "bgm"]
  },
  "standard.bgm.none": {
    "pipeline": "standard",
    "mode": "fixed",
    "input": "BGM fixture.",
    "params": {"bgm_mode": "none"},
    "expected_capabilities": ["speech", "image", "video-compose"],
    "tags": ["standard", "bgm"]
  },
  "standard.persistence-warning": {
    "pipeline": "standard",
    "mode": "fixed",
    "input": "Persistence fixture.",
    "params": {"fixture_persistence_error": "disk-full"},
    "expected_capabilities": ["speech", "image", "video-compose"],
    "tags": ["standard", "persistence"]
  }
}
```

- [ ] **Step 4: Extend the offline runner without real I/O**

Add scenario-driven fixture selection in `_run_standard`:

```python
is_parallel = scenario_id == "standard.runninghub.concurrent"
is_persistence_warning = scenario_id == "standard.persistence-warning"
processor = FakeFrameProcessor(
    recorder,
    durations={index: float(index + 1) for index in range(len(narrations))},
    delays={0: 0.02, 1: 0.0} if is_parallel else None,
)
persistence = FakePersistenceService(
    recorder,
    storyboard_error=OSError("disk full") if is_persistence_warning else None,
)
```

Extend `FakePersistenceService` with independent `metadata_error` and
`storyboard_error` arguments while retaining `error` as a backward-compatible
alias for existing tests. Patch `runninghub_concurrent_limit` from the scenario
during the run. Translate legacy BGM call values `truncate -> once` and
`none -> loop with no path`, then normalize `once -> truncate` and absent music
to `none` in the manifest. Normalize the Storyboard persistence failure as a
successful result plus its existing redacted trace; Python and TypeScript still
attempt metadata then Storyboard in the compared scenario.

- [ ] **Step 5: Characterize Batch serial order and continue-after-failure**

```python
def test_batch_is_serial_and_continues_after_failure():
    calls = []

    class FakePixelle:
        async def generate_video(self, **params):
            calls.append(("start", params["text"]))
            if params["text"] == "fixture failure":
                raise RuntimeError("fixture failure")
            calls.append(("complete", params["text"]))
            return SimpleNamespace(video_path=f"output/{params['text']}/final.mp4")

    result = SimpleBatchManager().execute_batch(
        FakePixelle(),
        ["first", "fixture failure", "third"],
        {"title_prefix": "Batch"},
    )

    assert calls == [
        ("start", "first"),
        ("complete", "first"),
        ("start", "fixture failure"),
        ("start", "third"),
        ("complete", "third"),
    ]
    assert [item["index"] for item in result["results"]] == [1, 3]
    assert [item["index"] for item in result["errors"]] == [2]
```

Add `_run_batch` to `run_reference.py`. Invoke
`SimpleBatchManager.execute_batch` through `await asyncio.to_thread(...)` so
its internal `run_async` bridge does not nest event loops. The fake records
start/complete calls and returns deterministic task-relative video paths.
Normalize only ordered indices/topics/status/counts; deliberately omit legacy
traceback strings. Dispatch `batch.continue-after-failure` to `_run_batch`
before the Standard fallback in `_build_manifest`.

Update manifest validation/tests from `python-0.2.0` to `python-0.3.0`; regenerate
all representative manifests so one Golden index never mixes referee contract
versions.

- [ ] **Step 6: Run the complete Python characterization gate**

Run from `/Users/wangyl/Code/Pixelle-Video`:

```bash
uv run pytest -c ../onePix/reference/python/pytest.ini \
  ../onePix/reference/python/tests/characterization -q
uv run ruff check \
  ../onePix/reference/python/tests \
  ../onePix/reference/python/scripts/characterization
```

Expected: all characterization tests PASS and Ruff exits 0 with no network access.

- [ ] **Step 7: Generate every M4 manifest twice and compare byte-for-byte**

Use `run_reference.py --scenario <id> --seed 1` for every
`M4_REFERENCE_SCENARIOS` entry into `/private/tmp/onepix-m4-ref-a` and
`/private/tmp/onepix-m4-ref-b`, then run `compare_reference.py` and `cmp` for
each pair.

Expected: every semantic comparator exits 0 and every `cmp` exits 0.

- [ ] **Step 8: Review and publish the deterministic Golden index**

Copy the reviewed `a` manifests to
`reference/python/tests/golden/reference/`, retain the non-M4 resource/history
manifests, build a sorted SHA-256 index over `REPRESENTATIVE_SCENARIOS`, and
update `characterization.md` with the exact M4 scenario list and commands.

Expected: `test_reference_manifest.py` PASSes and no Golden contains a machine
path, credential, signed URL, or non-finite number.

- [ ] **Step 9: Commit the referee expansion**

```bash
git add reference/python docs/development/characterization.md
git commit -m "test: expand M4 Python referee"
```

---

### Task 2: Add Step Runtime And Durable External References

**Files:**
- Modify: `packages/application/src/ports.ts`
- Modify: `packages/application/src/index.ts`
- Modify: `packages/pipelines/src/runner.ts`
- Modify: `packages/pipelines/test/pipeline-runner.test.ts`
- Modify: `packages/pipelines/test/pipeline-recovery.test.ts`

**Interfaces:**
- Consumes: existing `TaskId`, `CheckpointStore`, `PipelineRuntime`, and `PipelineStep`.
- Produces: `PipelineStepRuntime`, stage-relative monotonic progress,
  `externalTaskRef(key)`, and `registerExternalTaskRef(key, value)`. The existing
  context-creation `PipelineRuntime` remains source compatible.

- [ ] **Step 1: Write failing runtime delivery and persistence tests**

```ts
it("persists an external reference before registration resolves", async () => {
  let observed: PipelineCheckpointV1 | undefined;
  const checkpoints = new MemoryCheckpointStore();
  const { runner } = createHarness({ checkpoints });
  const definition = createDefinition(async (
    stage,
    _attempt,
    context,
    _services,
    _signal,
    runtime,
  ) => {
    if (stage !== "produce_assets") return { value: context.value + 1 };
    expect(runtime.externalTaskRef("frame.0.image")).toBeUndefined();
    await runtime.registerExternalTaskRef("frame.0.image", "job_fixture_01");
    observed = await checkpoints.load(TASK_ID);
    expect(runtime.externalTaskRef("frame.0.image")).toBe("job_fixture_01");
    return { value: context.value + 1 };
  });

  await run(runner, definition, createServices());

  expect(observed).toMatchObject({
    completed_stage: "initialize_storyboard",
    next_stage: "produce_assets",
    external_task_refs: { "frame.0.image": "job_fixture_01" },
  });
});
```

Add a second test that emits `0.4`, then `0.3` in one stage and expects a stable
`WORKFLOW_FAILED` rejection without emitting the regressing event.
Extend the existing `createDefinition` test helper's `onExecute` callback with a
sixth `PipelineStepRuntime` argument and forward the fourth Step argument to it;
do not add a parallel fixture helper.

Add tests for concurrent registration order, identical-value idempotency,
conflicting overwrite rejection, invalid/bounded keys and values, checkpoint
save failure as `STORAGE_FAILED`, resume lookup, and no mutable map escape.

- [ ] **Step 2: Run the focused tests and observe signature/behavior failures**

```bash
pnpm vitest run \
  packages/pipelines/test/pipeline-runner.test.ts \
  packages/pipelines/test/pipeline-recovery.test.ts
```

Expected: FAIL because `PipelineStep.execute` has no runtime parameter and the
checkpoint cannot be saved mid-stage.

- [ ] **Step 3: Add the bounded runtime contract**

```ts
export interface PipelineStepRuntime extends PipelineRuntime {
  readonly taskId: TaskId;
  emitProgress(progress: number, detail?: string): Promise<void>;
  externalTaskRef(key: string): string | undefined;
  registerExternalTaskRef(key: string, value: string): Promise<void>;
}

export interface PipelineStep<
  Context extends JsonObject,
  Services extends PipelineServices,
> {
  readonly id: PipelineStage;
  readonly version: ContractVersion;
  readonly retryPolicy: RetryPolicy;
  execute(
    context: Context,
    services: Services,
    signal: AbortSignal,
    runtime: PipelineStepRuntime,
  ): Promise<Context>;
}
```

Export `PipelineStepRuntime` from `@onepix/application`. Existing step
implementations with three parameters remain assignable and need no mechanical
rewrite.

- [ ] **Step 4: Implement serialized active-stage checkpoint publication**

In `PipelineRunner.#execute`, replace `ExecutionState.externalTaskRefs` with a
mutable copied external-ref map and add a checkpoint publication queue. Bind
the two methods on the per-run runtime before the first stage and pass that
runtime as the fourth argument to `step.execute`. Validate keys with
`/^[a-z][a-z0-9._/-]{0,127}$/u` and values with
`/^[A-Za-z0-9._:/-]{1,256}$/u`. Registration of an existing key is idempotent
only when the value is identical.

The active checkpoint written by registration must use:

```ts
{
  completed_stage: index === 0 ? null : pipelineStages[index - 1],
  next_stage: step.id,
  context,
  external_task_refs: { ...externalTaskRefs },
}
```

Await the checkpoint queue before registration resolves, before each
stage-boundary checkpoint, and before terminal checkpoint cleanup. On resume,
initialize the mutable map from `saved.external_task_refs`; on a fresh run,
initialize it empty.

- [ ] **Step 5: Enforce stage-relative progress invariants**

Reset `lastStageProgress` to `0` at each `stage.started`. Snapshot and validate
the progress/detail arguments synchronously at invocation time, then enqueue
the sanitized event. Reject non-finite, out-of-range, or regressing values
before enqueueing `stage.progress`; allow equal values because concurrent
callbacks can report the same completed-work boundary. Preserve all existing
M2 protections for hostile accessors, thenables, sink failures, and event
sequence reuse.

- [ ] **Step 6: Run M2 and focused recovery gates**

```bash
pnpm test:m2
pnpm test:m2:coverage
```

Expected: both commands PASS; existing three-parameter Step implementations
continue to work while ignoring the newly supplied fourth argument, and M2
remains at 90/90/90/85 or higher.

- [ ] **Step 7: Commit the runtime contract**

```bash
git add packages/application packages/pipelines
git commit -m "feat: persist pipeline external task references"
```

---

### Task 3: Add Provider-Neutral Generation And Workflow Ports

**Files:**
- Modify: `packages/application/package.json`
- Create: `packages/application/src/capability.ts`
- Modify: `packages/application/src/index.ts`
- Create: `packages/application/test/capability.test.ts`
- Modify: `packages/model-ports/package.json`
- Modify: `pnpm-lock.yaml`
- Modify: `packages/model-ports/src/index.ts`
- Create: `packages/model-ports/src/generation/common.ts`
- Create: `packages/model-ports/src/generation/text.ts`
- Create: `packages/model-ports/src/generation/image.ts`
- Create: `packages/model-ports/src/generation/video.ts`
- Create: `packages/model-ports/src/generation/workflow.ts`
- Create: `packages/model-ports/src/generation/index.ts`
- Create: `packages/model-ports/test/generation.test.ts`

**Interfaces:**
- Consumes: Domain `ArtifactRef`, `ResourceRef`, `TaskId`, SHA-256 schemas, and
  an Application-owned provider/model/workflow selection.
- Produces: `TextGenerationPort`, `ImageGenerationPort`, `VideoGenerationPort`, and `WorkflowExecutionPort` for Tasks 5, 6, and 9.

- [ ] **Step 1: Write strict contract tests**

```ts
it("rejects provider SDK fields and preserves a workflow lifecycle", async () => {
  expect(() => textGenerationRequestSchema.parse({
    ...validTextRequest,
    apiKey: "must-not-cross",
  })).toThrow();

  const submission = workflowSubmissionSchema.parse({
    adapter: { id: "runninghub", version: "1.0.0" },
    external_task_ref: "job_fixture_01",
    schema_version: 1,
    submitted_at: "2026-07-24T00:00:00.000Z",
  });
  expect(submission.external_task_ref).toBe("job_fixture_01");
});
```

Also test task ownership of every returned ArtifactRef, finite dimensions and
budgets, bounded prompts, and redaction of bearer tokens, URLs, and absolute
paths in diagnostics.

- [ ] **Step 2: Run the new test and observe missing module failures**

```bash
pnpm vitest run packages/model-ports/test/generation.test.ts
```

Expected: FAIL with unresolved `generation` exports.

- [ ] **Step 3: Add shared identities and diagnostics**

Put `capabilitySelectionSchema` in Application so Standard input, Batch,
Pipelines, Model Ports, and future Agent plans share it without a dependency
cycle. `@onepix/model-ports` imports it from Application.

```ts
export const capabilitySelectionSchema = z.object({
  model_id: z.string().min(1).max(128),
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  workflow_id: z.string().min(1).max(256).optional(),
}).strict();

export const adapterIdentitySchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  version: contractVersionSchema,
}).strict();

export interface GenerationDiagnostic {
  readonly code: "CANCELLED" | "INPUT_INVALID" | "OUTPUT_INVALID" | "UNAVAILABLE";
  readonly detail: string;
  readonly retryable: boolean;
}
```

Keep the redactor bounded to 1,024 characters and use the same credential,
URL, Windows-path, and POSIX-path patterns as speech diagnostics.

- [ ] **Step 4: Define the text, image, and video ports**

```ts
export interface TextGenerationPort {
  generate(
    request: TextGenerationRequest,
    signal: AbortSignal,
  ): Promise<TextGenerationResult>;
}

export interface ImageGenerationPort {
  generate(
    request: ImageGenerationRequest,
    signal: AbortSignal,
  ): Promise<ImageGenerationResult>;
}

export interface VideoGenerationPort {
  generate(
    request: VideoGenerationRequest,
    signal: AbortSignal,
  ): Promise<VideoGenerationResult>;
}
```

Text requests contain selection, prompt, `text | json` response format,
temperature `0..2`, output-token budget, Task ID, and correlation ID. Image and
video requests contain selection, prompt, exact target width/height, Task ID,
correlation ID, and a JSON parameter record. Results contain adapter identity,
task-owned ArtifactRefs for media, bounded diagnostics, and normalized media
metadata.

- [ ] **Step 5: Define submit/collect/cancel workflow lifecycle**

```ts
export interface WorkflowExecutionPort {
  submit(
    request: WorkflowSubmitRequest,
    signal: AbortSignal,
  ): Promise<WorkflowSubmission>;
  collect(
    request: WorkflowCollectRequest,
    signal: AbortSignal,
  ): Promise<WorkflowExecutionResult>;
  cancel(
    request: WorkflowCancelRequest,
    signal: AbortSignal,
  ): Promise<void>;
}
```

`submit` returns the external ref before polling. Standard must call
`runtime.registerExternalTaskRef(key, ref)` immediately, then `collect`.
Resume calls `runtime.externalTaskRef(key)` and skips `submit` when present.

- [ ] **Step 6: Export and run Model Ports regression**

```bash
pnpm install --lockfile-only
pnpm vitest run packages/model-ports/test
pnpm typecheck
```

Expected: all Model Ports tests PASS and TypeScript reports no package-cycle or
schema type errors.

- [ ] **Step 7: Commit the capability contracts**

```bash
git add packages/application packages/model-ports pnpm-lock.yaml
git commit -m "feat: define generation capability ports"
```

---

### Task 4: Freeze Standard Schemas, Defaults, Splitting, And Progress

**Files:**
- Modify: `packages/application/src/index.ts`
- Create: `packages/application/src/standard/contracts.ts`
- Create: `packages/application/src/standard/defaults.ts`
- Create: `packages/application/src/standard/index.ts`
- Create: `packages/application/test/standard-contracts.test.ts`
- Modify: `packages/pipelines/package.json`
- Modify: `pnpm-lock.yaml`
- Create: `packages/pipelines/src/standard/contracts.ts`
- Create: `packages/pipelines/src/standard/split.ts`
- Create: `packages/pipelines/src/standard/progress.ts`
- Create: `packages/pipelines/src/standard/index.ts`
- Create: `packages/pipelines/test/standard-context.test.ts`

**Interfaces:**
- Consumes: Task 3 capability selection, Domain refs/Storyboard, and M3 normalized probe schema.
- Produces: Application-owned `standardInputSchema`,
  `standardDraftInputSchema`, `standardGenerateConfigurationSchema`, and
  `createStandardInput`;
  Pipeline-owned `standardContextSchema`, `standardOutputSchema`,
  `splitFixedText`, and `StandardProgress`.

- [ ] **Step 1: Write failing strict-schema/default tests**

```ts
it("normalizes fixed defaults without accepting blank text or raw paths", () => {
  const input = createStandardInput({
    schema_version: 1,
    mode: "fixed",
    text: "First.\nSecond.",
  }, {
    defaultTemplate: reviewedImageDefaultRef,
  });

  expect(input).toMatchObject({
    mode: "fixed",
    split_mode: "paragraph",
    speech: {
      mode: "local",
      speed: 1.2,
      voice_id: "zh-CN-YunjianNeural",
    },
    template: reviewedImageDefaultRef,
    execution: { runninghub_concurrency: 1 },
    video_fps: 30,
  });
  expect(() => createStandardInput({
    ...input,
    text: " \n ",
  }, { defaultTemplate: reviewedImageDefaultRef })).toThrow();
  expect(() => standardInputSchema.parse({
    ...input,
    output_path: "/tmp/final.mp4",
  })).toThrow();
});
```

Add boundary assertions for 100,000 Unicode code points, generated title
length, speed `0.5..2`, FPS `1..120`, concurrency `1..8`, scene count `1..100`,
prompt min/max ordering, and BGM defaults.

- [ ] **Step 2: Write failing splitter compatibility tests**

```ts
expect(splitFixedText("  first\nline  \n \n second ", "paragraph"))
  .toEqual(["  first\nline  ", " second "]);
expect(splitFixedText(" first \n\n second ", "line"))
  .toEqual(["first", "second"]);
expect(splitFixedText("First.  第二句！ Last", "sentence"))
  .toEqual(["First.", "第二句！", "Last"]);
```

- [ ] **Step 3: Run the focused tests and observe missing exports**

```bash
pnpm install --lockfile-only
pnpm vitest run \
  packages/application/test/standard-contracts.test.ts \
  packages/pipelines/test/standard-context.test.ts
```

Expected: FAIL because the Standard modules do not exist.

- [ ] **Step 4: Implement exact fixed splitting**

```ts
export function splitFixedText(
  text: string,
  mode: "line" | "paragraph" | "sentence",
): string[] {
  if (mode === "paragraph") {
    return text.split(/\n\s*\n/u).filter((value) => value.trim().length > 0);
  }
  if (mode === "line") {
    return text.split("\n").map((value) => value.trim()).filter(Boolean);
  }
  const collapsed = text.trim().replace(/\s+/gu, " ");
  return collapsed
    .split(/(?<=[。.!?！？])\s*/u)
    .map((value) => value.trim())
    .filter(Boolean);
}
```

- [ ] **Step 5: Implement strict discriminated input and output schemas**

In Application, use one strict draft union with optional template and one
normalized strict union that requires the exact TemplateBundleRef:
`z.discriminatedUnion("mode", [generateInputSchema, fixedInputSchema])`.
Count Unicode code points with `[...value].length`, require non-whitespace, and
use `.strict()` at every object boundary. Export
`StandardInputV1`, `StandardGenerateInputV1`, and the generate configuration
schema used by Batch.

In Pipelines, import that input type and define:

```ts
export type StandardContextV1 = z.output<typeof standardContextSchema>;
export type StandardOutputV1 = z.output<typeof standardOutputSchema>;
export type StandardWarningV1 = z.output<typeof standardWarningSchema>;
```

The output warning union initially accepts only `PERSISTENCE_WARNING` with
`metadata | storyboard`, fixed redacted message, and retryable flag.
Define each Artifact inventory item as a strict JSON record containing the
task-owned `ArtifactRef`, its verified `RelativeArtifactPath`, byte size, and
operation (`speech | visual | composed | segment | concat | final`). Require
unique ref IDs and paths and deterministic frame/operation ordering.

- [ ] **Step 6: Implement one normalization function**

Application's `createStandardInput(draft, { defaultTemplate })` snapshots both
arguments, validates the trusted default TemplateBundleRef, supplies every
approved default, and normalizes absent BGM to `mode: "none"`. When a music ref
exists and mode is omitted, use `loop` and volume `0.2`. An explicit template
wins; otherwise the exact supplied default is inserted. Task 9's Utility
request factory resolves the reviewed `onepix.1080x1920.image-default` bundle
before calling this pure function. The returned object is deeply frozen.

- [ ] **Step 7: Implement stage-relative work-unit progress**

```ts
export class StandardProgress {
  #completed = 0;
  constructor(readonly total: number) {
    if (!Number.isSafeInteger(total) || total <= 0) throw new TypeError("Invalid work total");
  }
  complete(): number {
    this.#completed = Math.min(this.total, this.#completed + 1);
    return this.#completed / this.total;
  }
}
```

Concurrent callers report only after a work unit completes. PipelineStepRuntime
enforces non-regression.

- [ ] **Step 8: Run the Standard contract and package gates**

```bash
pnpm vitest run \
  packages/application/test/standard-contracts.test.ts \
  packages/pipelines/test/standard-context.test.ts
pnpm typecheck
```

Expected: focused tests and TypeScript PASS.

- [ ] **Step 9: Commit the frozen Standard contract**

```bash
git add packages/application packages/pipelines pnpm-lock.yaml
git commit -m "feat: define Standard pipeline contracts"
```

---

### Task 5: Implement The Five Deterministic Planning Stages

**Files:**
- Create: `packages/pipelines/src/standard/services.ts`
- Create: `packages/pipelines/src/standard/steps/setup-environment.ts`
- Create: `packages/pipelines/src/standard/steps/generate-content.ts`
- Create: `packages/pipelines/src/standard/steps/determine-title.ts`
- Create: `packages/pipelines/src/standard/steps/plan-visuals.ts`
- Create: `packages/pipelines/src/standard/steps/initialize-storyboard.ts`
- Create: `packages/pipelines/src/standard/steps/index.ts`
- Create: `packages/pipelines/test/standard-planning-stages.test.ts`
- Modify: `packages/pipelines/src/standard/index.ts`

**Interfaces:**
- Consumes: Task 4 normalized input/context plus Domain Storyboard types.
- Produces: `StandardServices`, one pure context transition for each of the
  first five canonical stages, and stable semantic planning requests for Task
  9 adapters.

- [ ] **Step 1: Write the planning-stage behavior matrix**

```ts
it.each([
  ["paragraph", " first \n\n second ", [" first ", " second "]],
  ["line", " first \n\n second ", ["first", "second"]],
  ["sentence", "First.  第二句！ Last", ["First.", "第二句！", "Last"]],
] as const)("builds fixed %s narrations without text generation", async (
  splitMode,
  text,
  expected,
) => {
  const fixture = planningFixture({ mode: "fixed", split_mode: splitMode, text });
  const context = await runPlanningStages(fixture);
  expect(context.narrations).toEqual(expected);
  expect(fixture.calls.narrations).toEqual([]);
});

it("uses supplied title, skips static visual generation, and builds indexed frames", async () => {
  const fixture = planningFixture({
    mode: "generate",
    n_scenes: 2,
    title: "Supplied title",
    template_category: "static",
  });
  const context = await runPlanningStages(fixture);
  expect(fixture.calls.title).toEqual([]);
  expect(fixture.calls.visualPrompts).toEqual([]);
  expect(context.visual_prompts).toEqual([null, null]);
  expect(context.storyboard?.frames.map(({ index }) => index)).toEqual([0, 1]);
});
```

Add tests for exactly `n_scenes`, truncating extra generated narrations,
rejecting too few narrations, fixed-mode generated-title strategy,
generate-mode automatic-title strategy, the 15-code-point generated-title
limit, image/video prompt count equality, immutable prompt prefix application,
injected timestamps, and task ownership.

- [ ] **Step 2: Run the focused test and observe missing-stage failures**

```bash
pnpm vitest run packages/pipelines/test/standard-planning-stages.test.ts
```

Expected: FAIL because the Standard service contract and planning Steps do not
exist.

- [ ] **Step 3: Define the semantic service boundary**

```ts
export interface StandardContentPort {
  narrations(
    request: StandardNarrationPlanRequest,
    signal: AbortSignal,
  ): Promise<readonly string[]>;
  title(
    request: StandardTitlePlanRequest,
    signal: AbortSignal,
  ): Promise<string>;
  visualPrompts(
    request: StandardVisualPromptPlanRequest,
    signal: AbortSignal,
  ): Promise<readonly string[]>;
}

export interface StandardWorkspacePort {
  prepare(taskId: TaskId, signal: AbortSignal): Promise<void>;
}

export interface StandardTemplatePort {
  describe(
    bundle: TemplateBundleRef,
    signal: AbortSignal,
  ): Promise<StandardTemplateDescriptor>;
}

export interface StandardPublishedArtifact {
  readonly artifact: ArtifactRef;
  readonly path: RelativeArtifactPath;
  readonly size: number;
}
```

`StandardTemplateDescriptor` contains only the exact bundle ref, category,
canvas, validated default parameters, and compatible resource fields.
`StandardServices` also declares the asset/media/persistence ports used by
Tasks 6-7 so the package has one stable service shape. Every publishing port
returns `StandardPublishedArtifact` (plus probe data where applicable), not a
bare ref; Steps can therefore populate Domain Storyboard relative paths without
filesystem lookup or path guessing.

- [ ] **Step 4: Implement setup and narration transitions**

`setup_environment` re-parses the frozen input, calls
`workspace.prepare(runtime.taskId, signal)`, resolves the exact template
descriptor, and writes only JSON-safe descriptor/config identities to context.

`generate_content` uses `splitFixedText` for fixed mode. Generate mode sends a
strict `StandardNarrationPlanRequest`, then:

```ts
const selected = [...generated].slice(0, input.n_scenes);
if (selected.length !== input.n_scenes || selected.some(isBlank)) {
  throw Object.freeze({
    code: "WORKFLOW_FAILED",
    message: "Narration planning failed",
    retryable: false,
  });
}
return standardContextSchema.parse({ ...context, narrations: selected });
```

- [ ] **Step 5: Implement title and visual-prompt transitions**

`determine_title` retains a supplied title. Otherwise it calls
`services.content.title` with strategy `automatic` for generate mode or
`characterized-llm` for fixed mode, normalizes whitespace, and truncates to 15
Unicode code points.

`plan_visuals` returns `null` per narration for static templates. For image and
video templates it makes one ordered `visualPrompts` call, validates exact
count and non-blank bounded values, and prepends the immutable configured
prefix to each prompt without changing module/process state.

- [ ] **Step 6: Implement Storyboard initialization**

Build one `StoryboardFrame` per narration with stable zero-based index, matching
prompt, null Artifact paths, zero duration, and `created_at` from the injected
Clock. Build normalized `StoryboardConfig` from the request and resolved canvas;
store only the registry workflow identity required for legacy compatibility,
never a local path.

- [ ] **Step 7: Run planning, Standard contract, and type gates**

```bash
pnpm vitest run \
  packages/application/test/standard-contracts.test.ts \
  packages/pipelines/test/standard-context.test.ts \
  packages/pipelines/test/standard-planning-stages.test.ts
pnpm typecheck
```

Expected: all focused tests PASS and context schemas reject any accidental
class instance, function, absolute path, or extra property.

- [ ] **Step 8: Commit the planning stages**

```bash
git add packages/pipelines
git commit -m "feat: implement Standard planning stages"
```

---

### Task 6: Implement Ordered Bounded Frame Production

**Files:**
- Create: `packages/pipelines/src/standard/scheduler.ts`
- Create: `packages/pipelines/src/standard/steps/produce-assets.ts`
- Create: `packages/pipelines/test/standard-scheduler.test.ts`
- Create: `packages/pipelines/test/standard-produce-assets.test.ts`
- Modify: `packages/pipelines/src/standard/steps/index.ts`
- Modify: `packages/pipelines/src/standard/index.ts`

**Interfaces:**
- Consumes: `PipelineStepRuntime`, Standard asset ports, initialized Storyboard,
  and Task 3 workflow lifecycle.
- Produces: ordered completed frame records, task-owned audio/visual/composed/
  segment refs, measured durations, and stage-relative work-unit progress.

- [ ] **Step 1: Write scheduler ordering, limit, and failure tests**

```ts
it("bounds starts, restores input order, and reports completed work", async () => {
  const releases = Array.from({ length: 4 }, deferred);
  let active = 0;
  let maxActive = 0;
  const progress: number[] = [];
  const execution = orderedMapBounded([0, 1, 2, 3], 2, async (index) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await releases[index]!.promise;
    active -= 1;
    return `frame-${index}`;
  }, {
    onComplete: (completed, total) => void progress.push(completed / total),
    signal: new AbortController().signal,
  });

  releases[1]!.resolve();
  releases[0]!.resolve();
  releases[3]!.resolve();
  releases[2]!.resolve();

  await expect(execution).resolves.toEqual([
    "frame-0", "frame-1", "frame-2", "frame-3",
  ]);
  expect(maxActive).toBe(2);
  expect(progress).toEqual([0.25, 0.5, 0.75, 1]);
});
```

Add tests that a failure/cancellation admits no later item, aborts supported
siblings, awaits every admitted Promise, leaves no `unhandledRejection`, clamps
neither invalid nor out-of-range limits silently, and uses serial limit `1`
unless a resolved workflow descriptor is explicitly RunningHub-backed.

- [ ] **Step 2: Run scheduler tests and observe the missing module**

```bash
pnpm vitest run packages/pipelines/test/standard-scheduler.test.ts
```

Expected: FAIL with unresolved `standard/scheduler`.

- [ ] **Step 3: Implement the scheduler with an admission cursor**

```ts
export async function orderedMapBounded<Input, Output>(
  inputs: readonly Input[],
  limit: number,
  worker: (input: Input, index: number, signal: AbortSignal) => Promise<Output>,
  options: OrderedMapOptions,
): Promise<readonly Output[]> {
  assertLimit(limit);
  const child = new AbortController();
  const signal = AbortSignal.any([options.signal, child.signal]);
  const results = new Array<Output>(inputs.length);
  let cursor = 0;
  let completed = 0;
  let firstFailure: unknown;
  const take = (): number | undefined =>
    signal.aborted || firstFailure !== undefined || cursor >= inputs.length
      ? undefined
      : cursor++;
  const runner = async (): Promise<void> => {
    for (let index = take(); index !== undefined; index = take()) {
      try {
        results[index] = await worker(inputs[index]!, index, signal);
        completed += 1;
        await options.onComplete(completed, inputs.length);
      } catch (error) {
        firstFailure ??= error;
        child.abort(error);
      }
    }
  };
  await Promise.all(Array.from(
    { length: Math.min(limit, inputs.length) },
    () => runner(),
  ));
  if (firstFailure !== undefined) throw firstFailure;
  options.signal.throwIfAborted();
  return Object.freeze(results);
}
```

Snapshot the first failure before aborting siblings. Normalize cancellation at
the Step boundary so the scheduler does not manufacture a second error.

- [ ] **Step 4: Write the per-frame operation-order tests**

Record calls and assert, for each frame:

```text
speech -> visual (unless static) -> render -> segment -> frame publication
```

Assert that image templates call the image capability, video templates call
the video capability, static templates call neither, and all returned refs
belong to `runtime.taskId`. Assert measured segment probe duration is copied to
both frame and Storyboard totals. Add the same submit/register/collect
assertions for workflow speech; local speech continues through the existing
`SpeechSynthesisPort`.

- [ ] **Step 5: Implement workflow submission/resume before collection**

For workflow-backed speech or visual generation:

```ts
const key = `frame.${frame.index}.${operation}`;
const saved = runtime.externalTaskRef(key);
const externalRef = saved ?? (
  await services.assets.submitWorkflow(request, signal)
).external_task_ref;
if (saved === undefined) {
  await runtime.registerExternalTaskRef(key, externalRef);
}
const artifact = await services.assets.collectWorkflow({
  external_task_ref: externalRef,
  request,
}, signal);
```

On cancellation, call the bounded capability cancel port only when supported,
then preserve the stable `TASK_CANCELLED` outcome. Never submit again when a
checkpoint already has the external ref.

- [ ] **Step 6: Implement `produce_assets`**

Resolve concurrency from the immutable input and the trusted speech/visual
workflow descriptors. A registered RunningHub descriptor in either operation
makes the frame eligible; otherwise force limit `1`. Use `orderedMapBounded`
across Storyboard frames. Each worker:

1. synthesizes narration;
2. resolves image/video/static visual;
3. renders a `purpose: "frame"` PNG Artifact;
4. plans and executes a canonical segment;
5. validates segment probe and returns the completed frame.

Use `StandardProgress` with four work units per static frame and five per
image/video frame; call `runtime.emitProgress` only after each completed unit.
Sort Artifact inventory
by frame index then operation order before writing context. Copy the returned
speech, visual, composed, and segment relative paths into the matching Domain
Storyboard fields; validate every path/ref/record triple before the context
transition.

- [ ] **Step 7: Run frame production and regression gates**

```bash
pnpm vitest run \
  packages/pipelines/test/standard-scheduler.test.ts \
  packages/pipelines/test/standard-produce-assets.test.ts \
  packages/pipelines/test/pipeline-recovery.test.ts
pnpm typecheck
```

Expected: all tests PASS, max active never exceeds the eligible configured
limit, resumed workflow collection performs zero submissions, and progress is
monotonic.

- [ ] **Step 8: Commit frame production**

```bash
git add packages/pipelines
git commit -m "feat: produce ordered Standard frame assets"
```

---

### Task 7: Implement Post-Production, Finalization, And Definition

**Files:**
- Modify: `packages/media/src/contracts/media-job.ts`
- Modify: `packages/media/src/planning/bgm.ts`
- Modify: `packages/media/src/node/media-executor.ts`
- Modify: `packages/media/test/planning.test.ts`
- Modify: `packages/media/test/media-executor.test.ts`
- Create: `packages/pipelines/src/standard/steps/post-production.ts`
- Create: `packages/pipelines/src/standard/steps/finalize.ts`
- Create: `packages/pipelines/src/standard/definition.ts`
- Create: `packages/pipelines/test/standard-post-production.test.ts`
- Create: `packages/pipelines/test/standard-definition.test.ts`
- Modify: `packages/pipelines/src/standard/steps/index.ts`
- Modify: `packages/pipelines/src/standard/index.ts`
- Modify: `packages/pipelines/src/index.ts`

**Interfaces:**
- Consumes: task-owned segment refs/probes, M3 `planConcat`/`planBgm` semantics,
  Standard persistence ports, and strict Standard schemas.
- Produces: `createStandardDefinition(servicesPolicy)`,
  `standard@1.0.0`, final video output, media summary, ordered inventory, and
  persistence warnings.

- [ ] **Step 1: Write failing post-production tests**

```ts
it.each([
  ["none", "preserve_video_audio"],
  ["truncate", "mix_once_apad_trim"],
  ["loop", "mix_loop_trim"],
] as const)("uses exact %s BGM policy", async (mode, operation) => {
  const fixture = postProductionFixture({ bgm_mode: mode });
  const context = await runPostProduction(fixture);
  expect(fixture.calls.bgm[0]?.operation).toBe(operation);
  expect(context.final_video?.task_id).toBe(TASK_ID);
  expect(context.final_probe?.streams.map(({ codec_type }) => codec_type).sort())
    .toEqual(["audio", "video"]);
});
```

Add tests for segment index order, one-segment concat behavior, mandatory final
re-probe, output byte/frame/duration summary, and no final ref in context before
publication plus successful probe. Extend the M3 `mixBgm` contract with
`music_volume: 0..1`, require it to equal the normalized Standard value, and
assert FFmpeg's music filter contains `volume=<canonical finite value>` before
`amix`. `none` preserves video audio and ignores the inert volume without a
music input.

- [ ] **Step 2: Write failing persistence-warning tests**

Test all four metadata/Storyboard success/failure combinations. When both fail,
expect:

```ts
expect(output.warnings).toEqual([
  {
    code: "PERSISTENCE_WARNING",
    message: "Task metadata could not be saved",
    retryable: true,
    target: "metadata",
  },
  {
    code: "PERSISTENCE_WARNING",
    message: "Storyboard could not be saved",
    retryable: true,
    target: "storyboard",
  },
]);
expect(output.final_video).toEqual(publishedVideo);
```

Assert both writes were attempted and raw storage errors are absent from
output, events, and traces.

- [ ] **Step 3: Run the tests and observe missing stages**

```bash
pnpm vitest run \
  packages/pipelines/test/standard-post-production.test.ts \
  packages/pipelines/test/standard-definition.test.ts
```

Expected: FAIL because `post_production`, `finalize`, and the Standard
definition do not exist.

- [ ] **Step 4: Implement final media planning**

`post_production` creates one intended concat Artifact ID, executes
`planConcat`, and validates the resulting probe. It then creates a distinct
final Artifact ID, executes `planBgm` with the normalized BGM ref/mode, probes
the published result, requires audio plus video streams, and records the final
ref/probe/inventory only after all checks pass. Pass normalized BGM volume into
`planBgm`; never leave it as UI-only metadata.

- [ ] **Step 5: Implement independent final persistence**

`finalize` sets Storyboard completion timestamp, final relative Artifact path,
total measured duration, and content metadata. Attempt metadata and Storyboard
writes in that fixed order with separate `try/catch` blocks. Append only the
fixed warning records; a final video publication/probe failure remains a
pipeline failure and cannot be converted to a warning.

- [ ] **Step 6: Assemble and validate the exact definition**

```ts
export function createStandardDefinition(): StandardDefinition {
  return Object.freeze({
    buildResult: async (context) => standardOutputSchema.parse(buildOutput(context)),
    contextSchema: standardContextSchema,
    createContext: async (input, runtime) =>
      createStandardContext(standardInputSchema.parse(input), runtime.taskId),
    id: "standard",
    inputSchema: standardInputSchema,
    outputSchema: standardOutputSchema,
    steps: Object.freeze([
      setupEnvironmentStep,
      generateContentStep,
      determineTitleStep,
      planVisualsStep,
      initializeStoryboardStep,
      produceAssetsStep,
      postProductionStep,
      finalizeStep,
    ]),
    version: "1.0.0",
  });
}
```

Test exact IDs/versions/order, deep-frozen definition arrays, strict result
validation, and registry duplicate rejection.

- [ ] **Step 7: Run the complete package gates**

```bash
pnpm vitest run \
  packages/media/test/planning.test.ts \
  packages/media/test/media-executor.test.ts \
  packages/pipelines/test \
  packages/model-ports/test
pnpm typecheck
```

Expected: all tests PASS with the exact eight stages and no provider, Electron,
Agent, Node filesystem, or process-global imports under
`packages/pipelines/src/standard`.

- [ ] **Step 8: Commit the complete Standard definition**

```bash
git add packages/media packages/pipelines
git commit -m "feat: complete Standard pipeline definition"
```

---

### Task 8: Share Verified Template Execution For Frame Rendering

**Files:**
- Modify: `packages/application/src/media-ports.ts`
- Modify: `packages/media/src/contracts/render.ts`
- Modify: `packages/contracts/src/render-bridge.ts`
- Modify: `packages/contracts/test/render-bridge.test.ts`
- Modify: `packages/media/test/contracts.test.ts`
- Create: `apps/desktop/src/utility/media/template-render-service.ts`
- Create: `apps/desktop/src/utility/media/frame-render-service.ts`
- Create: `apps/desktop/test/template-render-service.test.ts`
- Create: `apps/desktop/test/frame-render-service.test.ts`
- Modify: `apps/desktop/src/utility/media/preview-service.ts`
- Modify: `apps/desktop/test/preview-service.test.ts`

**Interfaces:**
- Consumes: existing immutable bundle loader, resource grants, RenderWindow
  bridge, PNG verification, and Artifact store.
- Produces: one shared verified PNG execution service, PreviewRef publication
  for `purpose: "preview"`, and image ArtifactRef publication for
  `purpose: "frame"`.

- [ ] **Step 1: Write parity and ownership tests before extraction**

Use one fixture bundle/request for PreviewService and FrameRenderService.
Assert both produce identical verified PNG digest, width, height, and alpha
inspection. Assert Preview remains under `previews/<digest>.png`, while Frame
publishes `frames/<frame-index>/composed-<digest>.png` as a task-owned image
ArtifactRef.

Also assert rejected bundle identity, canvas mismatch, parameter mismatch,
ambiguous resource binding, resource ownership mismatch, oversized PNG,
incorrect hash, cancellation, and RenderWindow failure remain failures.

- [ ] **Step 2: Run the focused tests and observe the missing frame service**

```bash
pnpm vitest run \
  apps/desktop/test/preview-service.test.ts \
  apps/desktop/test/template-render-service.test.ts \
  apps/desktop/test/frame-render-service.test.ts
```

Expected: FAIL because the common executor and Frame service do not exist.

- [ ] **Step 3: Extract one verified execution result**

First widen only the internal render grant value from `ResourceRef` to
`ResourceRef | ArtifactRef` in Application, Media, and Render Bridge contracts.
Keep `previewCreateInputSchema` ResourceRef-only. Validate task ownership for
both branches and project ArtifactRefs only into `grant_scope.media`; project
ResourceRefs according to the existing resolver protocol. This is a strict
tagged union, not a generic object-shaped capability. The shared executor
resolver accepts the union: ArtifactRefs resolve through the task Artifact
manifest and ResourceRefs through the task resource resolver; both return
digest, size, media type, protocol, and opaque target for the grant.

```ts
export interface VerifiedTemplateRender {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly digest: string;
  readonly has_alpha: boolean;
  readonly height: number;
  readonly width: number;
}

export class TemplateRenderService {
  async execute(
    input: RenderUseCaseRequest,
    signal: AbortSignal,
  ): Promise<VerifiedTemplateRender>;
}
```

Move bundle identity/canvas verification, parameter validation, deterministic
resource-grant resolution, bridge request construction, deadline handling,
result ownership checks, PNG inspection, and digest verification unchanged
from `PreviewService.render`. Do not move Artifact publication or TTL policy.

- [ ] **Step 4: Make Preview and Frame thin publishers**

`PreviewService` requires `purpose: "preview"`, calls the shared executor,
publishes the existing preview record, and returns the existing `PreviewRef`.

`FrameRenderService` requires `purpose: "frame"`, calls the same executor,
publishes an image Artifact record through `ArtifactStore`, validates every
returned field, and returns:

```ts
artifactRefSchema.parse({
  digest: record.sha256,
  id: intended.id,
  kind: "image",
  schema_version: 1,
  task_id: input.task_id,
});
```

The caller supplies the intended Artifact ID and frame index; no random
identity is regenerated after a retry.

- [ ] **Step 5: Run M3 and real RenderWindow regressions**

```bash
pnpm vitest run \
  apps/desktop/test/preview-service.test.ts \
  apps/desktop/test/template-render-service.test.ts \
  apps/desktop/test/frame-render-service.test.ts
pnpm test:m3
pnpm test:m3:coverage
pnpm playwright test tests/e2e/render-window-security.electron.spec.ts
```

Expected: all local gates PASS and existing preview URL/TTL/revocation behavior
is byte-for-byte unchanged.

- [ ] **Step 6: Commit shared frame rendering**

```bash
git add apps/desktop/src/utility/media apps/desktop/test
git commit -m "feat: render verified Standard frame artifacts"
```

---

### Task 9: Assemble Standard Services In The Utility Process

**Files:**
- Create: `apps/desktop/src/utility/standard/content-service.ts`
- Create: `apps/desktop/src/utility/standard/visual-service.ts`
- Create: `apps/desktop/src/utility/standard/media-service.ts`
- Create: `apps/desktop/src/utility/standard/services.ts`
- Create: `apps/desktop/src/utility/standard/deterministic-capabilities.ts`
- Create: `apps/desktop/test/standard-services.test.ts`
- Create: `tests/integration/standard-media.test.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/package.json`

**Interfaces:**
- Consumes: Standard service contracts, deterministic M4 capability fixtures,
  existing speech adapters, TemplateRenderService, Artifact/Task stores, and
  the verified FFmpeg runtime.
- Produces: one frozen `StandardServices` object and a registry containing
  exactly `standard@1.0.0`.

- [ ] **Step 1: Write a failing Utility assembly test**

```ts
it("registers Standard and resolves the reviewed default bundle exactly", async () => {
  const fixture = await utilityStandardFixture({ fixtureCapabilities: true });
  expect(fixture.registry.get("standard", "1.0.0")).toBeDefined();
  await expect(fixture.requests.create({
    mode: "fixed",
    schema_version: 1,
    text: "Offline fixture.",
  })).resolves.toMatchObject({
    template: {
      id: "onepix.1080x1920.image-default",
    },
  });
  expect(fixture.externalRequests).toEqual([]);
});
```

Add tests for exact current version/digest selection, explicit template
preservation, missing capability as fixed `CONFIG_MISSING`, generated refs
owned by the task, deterministic IDs under fixture injection, no credential in
diagnostics, and one lazy FFmpeg runtime resolution shared by Standard media
operations.

- [ ] **Step 2: Run the test and observe missing assembly**

```bash
pnpm vitest run apps/desktop/test/standard-services.test.ts
```

Expected: FAIL because Utility has an empty `PipelineRegistry` and no Standard
services.

- [ ] **Step 3: Implement semantic text planning over TextGenerationPort**

`StandardContentService` owns the characterized prompts and response cleanup.
It requests JSON for narrations/prompts, plain text for title, parses bounded
results, applies no hidden retry, and maps capability diagnostics to the
existing error taxonomy. Prompt builders accept immutable request values and
never read environment variables or global configuration.

- [ ] **Step 4: Implement visual lifecycle over direct/workflow ports**

`StandardVisualService` resolves the selected descriptor from an injected
registry. Direct image/video descriptors call the matching Task 3 port.
Workflow descriptors expose `submit`, `collect`, and `cancel` separately so
the Step can persist the external ref between submission and collection.
RunningHub eligibility comes from the descriptor:

```ts
{
  adapter: { id: "runninghub", version: "1.0.0" },
  execution: "workflow",
  media_kind: "image",
  supports_cancel: true,
}
```

No string-prefix heuristic or provider response enters the Pipeline.

- [ ] **Step 5: Implement Artifact input and FFmpeg media adapters**

`StandardMediaService` wraps `FfmpegMediaExecutor`. Its `MediaInputBytesPort`
loads an ArtifactRef by matching its task-owned manifest record digest/kind,
then `ArtifactStore.get(taskId, record.path)`; ResourceRefs go through the
existing guarded resource service. Every byte result is copied, digest checked,
and size bounded before FFmpeg sees it.

Resolve the verified runtime lazily on the first media operation, cache only
the verified runtime Promise, and let a rejection clear the cache for an
explicit later retry. Reuse `planSegment`, `planConcat`, and `planBgm`; do not
construct FFmpeg argv in Utility code.

- [ ] **Step 6: Build one frozen service object and registry**

Create `createUtilityStandardServices` with explicit dependencies for Clock,
IDs, stores, loaders, render bridge, capability registry, speech, and runtime
resolver. Register:

```ts
const standardDefinition = createStandardDefinition();
const registry = new PipelineRegistry([standardDefinition]);
const services = Object.freeze({
  ...standardServices,
  speech,
});
```

Resolve `onepix.1080x1920.image-default` through the trusted Template catalog
in the Utility request factory and pass it to `createStandardInput`; the
Pipeline's normalized `standardInputSchema` still requires an exact template
ref when called directly.

- [ ] **Step 7: Keep fixture capability mode explicit**

`ONEPIX_M4_FIXTURE_CAPABILITIES=1` enables deterministic local text/image/video
adapters for tests and developer trial. They publish deterministic valid media,
perform no network I/O, and are visibly identified as `deterministic`.
Production/package execution without configured M5 capabilities returns
`CONFIG_MISSING`; it must not silently use fixture media.

- [ ] **Step 8: Run real local media integration**

The integration test uses the real immutable static/image/video bundles,
RenderWindow bridge fixture, deterministic WAV/image/video capabilities, and
real verified FFmpeg. Cover:

```text
static portrait + one segment + no BGM
image landscape + two segments + loop BGM
video square + two segments + truncate BGM
simulated RunningHub image + concurrency 2 + stable order
```

Run:

```bash
ONEPIX_M4_FIXTURE_CAPABILITIES=1 pnpm vitest run \
  apps/desktop/test/standard-services.test.ts \
  tests/integration/standard-media.test.ts
pnpm typecheck
```

Expected: all cases PASS offline, each final probe has H.264 video plus AAC
audio at canonical 30 FPS, and no request reaches external network.

- [ ] **Step 9: Commit Utility assembly**

```bash
git add apps/desktop tests/integration
git commit -m "feat: assemble Standard utility services"
```

---

### Task 10: Implement The Serial Batch Application Use Case

**Files:**
- Create: `packages/application/src/batch/contracts.ts`
- Create: `packages/application/src/batch/create-batch.ts`
- Create: `packages/application/src/batch/index.ts`
- Create: `packages/application/test/batch-create.test.ts`
- Modify: `packages/application/package.json`
- Modify: `packages/application/src/index.ts`

**Interfaces:**
- Consumes: a `BatchChildExecutionPort`, ID source, immutable Standard generate
  configuration, AbortSignal, and atomic Batch summary store.
- Produces: strict `batch.create@1.0.0` input/output, serial children, complete
  ordered outcomes, cancellation, and durable summary.

- [ ] **Step 1: Write schema boundaries and serial continuation tests**

```ts
it("runs children serially, continues after failure, and preserves order", async () => {
  const active: string[] = [];
  let maxActive = 0;
  const child = fakeBatchChild(async ({ request }) => {
    active.push(request.input.text);
    maxActive = Math.max(maxActive, active.length);
    try {
      if (request.input.text === "fixture failure") {
        return { error: workflowError, status: "failed" };
      }
      return { output: standardOutput(request.input.text), status: "succeeded" };
    } finally {
      active.pop();
    }
  });
  const result = await createBatchUseCase({ child, ids, summaries }).execute(
    batchInput(["first", "fixture failure", "third"]),
    new AbortController().signal,
  );
  expect(maxActive).toBe(1);
  expect(result.items.map(({ status }) => status))
    .toEqual(["succeeded", "failed", "succeeded"]);
});
```

Add tests for 0/1/100/101 items, whitespace topics, shared configuration deep
freeze, title `prefix - topic` or topic, distinct task IDs, cancellation of the
active child, all remaining `not_started`, summary count invariants, redacted
errors, and summary storage failure preserving child outcomes.

- [ ] **Step 2: Run the focused test and observe missing Batch exports**

```bash
pnpm vitest run packages/application/test/batch-create.test.ts
```

Expected: FAIL with unresolved `application/batch`.

- [ ] **Step 3: Define strict Batch contracts**

```ts
export const batchCreateInputSchema = z.object({
  configuration: standardGenerateConfigurationSchema,
  schema_version: z.literal(1),
  title_prefix: nonBlankTitleSchema.optional(),
  topics: z.array(nonBlankTopicSchema).min(1).max(100),
}).strict();

export const batchItemSchema = z.discriminatedUnion("status", [
  batchSucceededItemSchema,
  batchFailedItemSchema,
  batchCancelledItemSchema,
  batchNotStartedItemSchema,
]);
```

Reuse the Task 4 Application-owned Standard generate request/config schemas.
Application has `zod` but no Pipelines dependency.

- [ ] **Step 4: Implement one serial loop**

```ts
for (const [index, topic] of input.topics.entries()) {
  if (signal.aborted) {
    appendNotStarted(items, input.topics, index);
    break;
  }
  const taskId = dependencies.ids.nextTaskId();
  activeTaskId = taskId;
  const outcome = await dependencies.child.run(
    taskId,
    createRequest(input, topic),
    signal,
  );
  items.push(normalizeBatchOutcome(index, topic, taskId, outcome));
  activeTaskId = undefined;
  if (outcome.status === "cancelled") {
    appendNotStarted(items, input.topics, index + 1);
    break;
  }
}
```

The abort listener calls `child.cancel(activeTaskId)` once. Always detach it
in `finally`; never start another child after abort.

- [ ] **Step 5: Persist the summary after deriving invariant counts**

Parse the complete ordered result, then call
`summaries.save(batchId, result)`. A save failure throws fixed
`STORAGE_FAILED`; do not rewrite or delete child TaskRuns or Artifacts.

- [ ] **Step 6: Run Application and M2 regressions**

```bash
pnpm vitest run packages/application/test
pnpm test:m2
pnpm test:m2:coverage
pnpm typecheck
```

Expected: all gates PASS and no Application source imports
`@onepix/pipelines`, Electron, a provider SDK, or Node filesystem APIs.

- [ ] **Step 7: Commit Batch**

```bash
git add packages/application
git commit -m "feat: add serial Standard batch creation"
```

---

### Task 11: Preserve Full Task Events And Authorize Final Playback

**Files:**
- Modify: `packages/domain/src/media-ref.ts`
- Modify: `packages/domain/src/index.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Create: `packages/contracts/src/task-activity.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Create: `apps/desktop/src/main/protocols/playback-protocol.ts`
- Modify: `apps/desktop/src/main/protocols/index.ts`
- Modify: `apps/desktop/src/main/protocols.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Create: `apps/desktop/test/playback-protocol.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: Pipeline events already present in Utility event journal and a
  validated Standard final video ArtifactRef.
- Produces: strict Renderer task activity events retaining stage/error/output/
  warnings, pre-terminal progress capped at `0.99`, and a short-lived
  sender-owned MP4 playback ref.

- [ ] **Step 1: Write the event projection contract tests**

```ts
expect(projectTaskActivity(completedPipelineEvent)).toMatchObject({
  action: "Pipeline completed",
  event_type: "completed",
  output: completedPipelineEvent.output,
  progress: 1,
});

for (const event of preterminalPipelineEvents) {
  expect(projectTaskActivity(event)?.progress).toBeLessThanOrEqual(0.99);
}
```

Assert `finalize` `stage.completed` is exactly `0.99`, only
`pipeline.completed` is `1`, stage-relative progress is projected across eight
stages, errors retain only stable code/message/retryable fields, output remains
strict JSON, and hostile/extra event fields are rejected.

- [ ] **Step 2: Write playback protocol security tests**

Add a Domain `PlaybackRef` with `playback_<26>`, task ID, digest, expiry no more
than 30 minutes ahead, media type `video/mp4`, and schema version 1. Test:

- only a subscribed current sender can receive a playback ref;
- Artifact task/digest/kind/manifest/file identity must match;
- URL is exactly `onepix-media://<playback-id>/<digest>.mp4`;
- GET, HEAD, and one bounded byte range work;
- malformed/multi-range/expired/revoked/tampered/symlink/hardlink requests fail;
- navigation, sender destruction, replacement output, and handler disposal
  revoke access.

- [ ] **Step 3: Run the focused tests and observe schema/protocol failures**

```bash
pnpm vitest run \
  packages/contracts/test/ipc.test.ts \
  apps/desktop/test/playback-protocol.test.ts \
  apps/desktop/test/ipc-handlers.test.ts \
  apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because task events currently collapse to
`progressEventSchema` and `onepix-media` authorizes PNG previews only.

- [ ] **Step 4: Define the discriminated activity union**

```ts
export const taskActivitySchema = z.discriminatedUnion("event_type", [
  taskRunningActivitySchema,
  taskProgressActivitySchema,
  taskCompletedActivitySchema,
  taskFailedActivitySchema,
  taskCancelledActivitySchema,
  taskInterruptedActivitySchema,
]).superRefine((event, context) => {
  if (event.event_type === "completed" && event.progress !== 1) {
    context.addIssue({ code: "custom", message: "Completed progress must be 1" });
  }
  if (event.event_type !== "completed" && event.progress > 0.99) {
    context.addIssue({ code: "custom", message: "Pre-terminal progress exceeds 0.99" });
  }
});
```

`completed` requires JSON `output` and may include `playback`; failed/cancelled
require a stable error; progress may include the canonical stage. Replace only
the task subscription event schema, leaving unrelated IPC contracts unchanged.

- [ ] **Step 5: Implement sender-scoped PlaybackAccessRegistry**

Use the same no-follow/canonical-root/file-identity approach as
`PreviewAccessRegistry`, but resolve the exact Artifact manifest record and
serve MP4 with bounded range support. Authorization returns a `PlaybackRef`;
store the opaque active handle in the `SenderEntry`, never in Renderer. Main
constructs the URL from the validated ref fields.

- [ ] **Step 6: Project and authorize completed output asynchronously**

Refactor `#onUtilityEvent` to call an awaited internal publisher. For each
eligible sender entry, parse Standard output, authorize its final video, attach
that sender's PlaybackRef, revalidate the complete IPC event, then send. If
playback authorization fails, still send the successful output without
`playback`; video creation must not be reclassified as failed.

Serialize asynchronous projection/authorization through one rejection-isolated
queue per Task ID. A delayed playback authorization may not let
`pipeline.completed` overtake an earlier stage event or let a later stale event
overtake the terminal event.

For stage events:

```ts
const projected = Math.min(
  0.99,
  (pipelineStages.indexOf(event.stage) + stageProgress) /
    pipelineStages.length,
);
```

- [ ] **Step 7: Update Preload without weakening listener isolation**

Expose the new inferred `TaskActivity` type. Preserve current queueing,
deduplicated port listeners, safe listener invocation, thenable containment,
and disposal behavior. Renderer receives neither absolute paths nor protocol
authorization handles.

- [ ] **Step 8: Run IPC, protocol, and M1/M3 regressions**

```bash
pnpm vitest run \
  packages/contracts/test \
  apps/desktop/test/playback-protocol.test.ts \
  apps/desktop/test/ipc-handlers.test.ts \
  apps/desktop/test/preload-api.test.ts \
  apps/desktop/test/preview-protocol.test.ts
pnpm test:m3
pnpm typecheck
```

Expected: all tests PASS; every pre-terminal event is at most `0.99`, completed
output/warnings survive Main and Preload unchanged, and preview protocol
behavior remains unchanged.

- [ ] **Step 9: Commit full task activity**

```bash
git add packages/domain packages/contracts apps/desktop/src/main \
  apps/desktop/src/preload apps/desktop/test
git commit -m "feat: expose complete Standard task activity"
```

---

### Task 12: Add Trusted Resource Import And The Quick Create Flow

**Files:**
- Create: `packages/persistence/src/task-resource-store.ts`
- Modify: `packages/persistence/src/index.ts`
- Create: `packages/persistence/test/task-resource-store.test.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Create: `apps/desktop/src/main/resource-import-service.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/utility/standard/media-service.ts`
- Modify: `apps/desktop/src/utility/standard/services.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Create: `apps/desktop/test/resource-import-service.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`
- Create: `apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx`
- Create: `apps/desktop/src/renderer/src/features/tasks/TaskActivity.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Modify: `apps/desktop/test/renderer-layout-runtime.test.ts`
- Create: `tests/e2e/quick-create.electron.spec.ts`
- Create: `tests/e2e/fixtures/quick-create-electron-main.ts`

**Interfaces:**
- Consumes: native file dialog authority in Main, task-owned ResourceRefs,
  template summaries, Standard input normalization, typed task activity, and
  playback refs.
- Produces: a one-use prepared Task ID, trusted local media import, and one
  continuous generate/fixed creation flow.

- [ ] **Step 1: Write Task resource-store security tests**

Create a task, import a small WAV through an already-open no-follow handle, and
assert the returned `ResourceRef` resolves by exact task/id/digest. Test bounded
streaming reads, atomic manifest publication, idempotent same-content import,
distinct IDs for distinct imports, cancellation before publication, task
ownership, malformed IDs, oversize files, symlink/hardlink/directory/FIFO
rejection, replacement during read, manifest tampering, path containment, and
no absolute path in the persisted manifest.

- [ ] **Step 2: Write prepared-task IPC tests**

Add:

```text
task:prepare     {} -> { task_id }
resource:select { task_id, kind: "audio" } -> { resource?: ResourceRef }
task:start      { task_id, input: PipelineRequestV1 } -> { task_id }
```

Assert a prepared ID is bound to the current sender/frame, expires after five
minutes, can import resources, is consumed exactly once by `task:start`, and is
revoked on navigation/destruction. An unprepared, expired, cross-sender, reused,
or mismatched-resource Task ID is `M1_IPC_INVALID_REQUEST`. Cancellation of the
native dialog returns no resource and leaks no path. Expiry/navigation removes
unconsumed task resources; once `task:start` consumes ownership, lifecycle
cleanup must not delete the running task's resources.

- [ ] **Step 3: Run persistence and IPC tests and observe failures**

```bash
pnpm vitest run \
  packages/persistence/test/task-resource-store.test.ts \
  packages/contracts/test/ipc.test.ts \
  apps/desktop/test/resource-import-service.test.ts \
  apps/desktop/test/ipc-handlers.test.ts \
  apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because task preparation/resource import are absent and
`task:start` currently allocates its ID internally.

- [ ] **Step 4: Implement the guarded TaskResourceStore**

`TaskResourceStore.import` receives a pinned Main-owned file handle plus
metadata, reads in bounded chunks while checking identity and cancellation,
hashes bytes, writes a task-scoped content-addressed resource atomically, and
returns a strict ResourceRef. `resolve(ref, signal)` verifies manifest, file
identity, size, hash, and task ownership on every read.

The Renderer sees only display name plus ResourceRef. It never receives or
returns an absolute path. Wire the same resolver into Utility
`StandardMediaService` and frame render grant resolution; remove the temporary
fixture-only ResourceRef resolver used by Task 9 integration.

- [ ] **Step 5: Implement one-use prepared task ownership**

Store prepared IDs in `SenderEntry` with expiry and selected ResourceRefs.
`resource:select` invokes the native dialog and imports through
`ResourceImportService`. `task:start` snapshots and validates every ResourceRef
inside Standard input against the prepared entry before consuming it and
sending the Utility command. Failed command dispatch removes the task capture
and schedules cleanup of an unstarted prepared resource set, but does not
expose imported paths.

- [ ] **Step 6: Write the Quick Create interaction tests**

With Testing Library, cover:

- generate/fixed segmented control;
- conditional scene-count or split-mode control;
- non-blank text and optional title;
- exact template selection from `templates.list`;
- local/workflow speech and deterministic/registered visual selections;
- optional BGM file, mode, and volume;
- advanced speech speed/reference audio, prompt bounds/prefix, FPS, and
  RunningHub concurrency in the single disclosure;
- one start action using `standard@1.0.0`;
- progress, cancel, eligible resume, stable error, ordered warnings;
- final `<video controls>` only when PlaybackRef exists;
- stale subscription/start/import results ignored after a newer action or
  unmount.

The expected request is exact:

```ts
expect(api.task.start).toHaveBeenCalledWith(prepared.task_id, {
  input: normalizedStandardInput,
  pipeline_id: "standard",
  pipeline_version: "1.0.0",
  schema_version: 1,
});
```

- [ ] **Step 7: Implement the single-document form**

`TaskWorkspace` becomes a small orchestration shell around:

- `QuickCreateForm`: controlled fields, validation, template/resource loading,
  and immutable request construction;
- `TaskActivity`: current stage, progress, cancel/resume icon commands, stable
  diagnostic, warnings, and video result.

Use native `button`, `textarea`, `select`, `input`, `details`, `progress`, and
`video`. Use Lucide `Play`, `Square`, `RotateCcw`, `Music`, and `Upload` icons
where appropriate. Keep title and controls compact, cards at most 8px radius,
one same-page `details` disclosure, and no modal or nested card.

- [ ] **Step 8: Implement responsive layout invariants**

Keep one constrained vertical flow. At 390px:

- every input and button stays within the content width;
- segmented labels wrap or size without clipping;
- controls stack;
- video keeps a stable aspect ratio and never exceeds the viewport;
- the primary action remains reachable;
- no `scrollWidth > clientWidth`.

At 1280px, use a restrained two-column field grid only inside the form; task
activity remains directly below it. Do not add hero-scale text, gradients,
decorative blobs, or feature-description copy.

- [ ] **Step 9: Run Renderer and Electron E2E**

```bash
pnpm vitest run \
  apps/desktop/test/renderer-app.test.tsx \
  apps/desktop/test/renderer-layout-runtime.test.ts
pnpm test:renderer-layout
ONEPIX_M4_FIXTURE_CAPABILITIES=1 pnpm playwright test \
  tests/e2e/quick-create.electron.spec.ts
```

The E2E fixture runs generate and fixed submissions, success/playback/warning,
failure, cancel/resume, and screenshots/layout assertions at `1280x800` and
`390x844`. Expected: PASS, one BrowserWindow throughout, nonblank screenshots,
no overlap/horizontal overflow, no absolute path/secret text, and a playable
nonzero-duration final MP4.

- [ ] **Step 10: Commit Quick Create**

```bash
git add packages/persistence packages/contracts apps/desktop tests/e2e
git commit -m "feat: add Standard Quick Create workflow"
```

---

### Task 13: Build Candidate-Bound M4 Canonical And Repeat Gates

**Files:**
- Create: `tests/support/m4-fixtures.ts`
- Create: `tests/contract/m4-standard-golden.contract.test.ts`
- Create: `tests/contract/m4-boundaries.contract.test.ts`
- Create: `tests/contract/m4-network-denial.contract.test.ts`
- Create: `scripts/run-m4-tests.mjs`
- Create: `scripts/run-m4-canonical.mjs`
- Create: `scripts/run-m4-repeat.mjs`
- Create: `vitest.m4-coverage.config.ts`
- Modify: `package.json`
- Create: `docs/development/m4-verification.md`

**Interfaces:**
- Consumes: reviewed Python Golden index, Standard/Batch/IPC contracts, real
  local M3 integration, Quick Create E2E, and current Git candidate.
- Produces: `test:m4`, 90/90/90/85 coverage, candidate-bound Canonical evidence,
  and exactly 20 sequential clean attempts.

- [ ] **Step 1: Write Golden comparison and boundary tests**

For every sorted `M4_REFERENCE_SCENARIOS` entry:

1. load the reviewed Python manifest and verify its indexed SHA-256;
2. run the TypeScript deterministic fixture with the same seed;
3. normalize through `tests/support/semantic-comparator.ts`;
4. compare stage/service causal order, Storyboard, metadata, progress, warnings,
   Artifact inventory, probe summary, and ordered frame indices;
5. allow only the documented blank-text `INPUT_INVALID` difference.

The comparator converts Python's legacy overall progress callbacks and
TypeScript's stage-relative events plus Main projection into one canonical
`{stage, action, overall_progress}` sequence before comparison. It does not
ignore arbitrary progress records or use a broad field allowlist.

Boundary tests cover Standard/Batch/Model/IPC schema versions, task ownership,
eight exact stages, concurrency maximum, 0.99 ceiling, external-ref resume,
and no provider/Agent dependency leakage.

- [ ] **Step 2: Prove tests cannot reach external services**

Patch Node HTTP/HTTPS/fetch/net/dns and fixture provider transports to throw
`External I/O forbidden by M4 gate`. Run the complete M4 unit/contract suite
and assert the audit counter is zero. Do not rely only on CI firewall behavior.

- [ ] **Step 3: Run the new tests and observe missing scripts/evidence**

```bash
pnpm vitest run \
  tests/contract/m4-standard-golden.contract.test.ts \
  tests/contract/m4-boundaries.contract.test.ts \
  tests/contract/m4-network-denial.contract.test.ts
```

Expected: tests initially FAIL until all M4 scenarios and fixture adapters are
wired into the normalized comparison.

- [ ] **Step 4: Define the focused M4 test command**

Add:

```json
{
  "test:m4": "node scripts/run-m4-tests.mjs",
  "test:m4:coverage": "vitest run --config vitest.m4-coverage.config.ts",
  "test:m4:canonical": "node scripts/run-m4-canonical.mjs",
  "test:m4:repeat": "node scripts/run-m4-repeat.mjs"
}
```

`run-m4-tests.mjs` stores every M4 test path in a frozen JavaScript array and
spawns `pnpm exec vitest run ...paths` with `shell: false`; no shell expansion
or platform-specific quoting is used.

```js
const M4_TESTS = Object.freeze([
  "packages/application/test/capability.test.ts",
  "packages/application/test/standard-contracts.test.ts",
  "packages/application/test/batch-create.test.ts",
  "packages/model-ports/test/generation.test.ts",
  "packages/pipelines/test/pipeline-recovery.test.ts",
  "packages/pipelines/test/standard-context.test.ts",
  "packages/pipelines/test/standard-planning-stages.test.ts",
  "packages/pipelines/test/standard-scheduler.test.ts",
  "packages/pipelines/test/standard-produce-assets.test.ts",
  "packages/pipelines/test/standard-post-production.test.ts",
  "packages/pipelines/test/standard-definition.test.ts",
  "packages/media/test/planning.test.ts",
  "packages/media/test/media-executor.test.ts",
  "packages/persistence/test/task-resource-store.test.ts",
  "packages/contracts/test/ipc.test.ts",
  "apps/desktop/test/template-render-service.test.ts",
  "apps/desktop/test/frame-render-service.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "apps/desktop/test/playback-protocol.test.ts",
  "apps/desktop/test/resource-import-service.test.ts",
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "apps/desktop/test/renderer-app.test.tsx",
  "tests/contract/m4-standard-golden.contract.test.ts",
  "tests/contract/m4-boundaries.contract.test.ts",
  "tests/contract/m4-network-denial.contract.test.ts",
  "tests/integration/standard-media.test.ts",
]);
```

- [ ] **Step 5: Configure ownership-scoped coverage**

Include M4-owned Application Standard/Batch, Model generation contracts,
Pipeline Standard/runner extension, Utility Standard/frame render, task event
projection, playback/resource import, and Quick Create logic. Set:

```ts
thresholds: {
  lines: 90,
  statements: 90,
  functions: 90,
  branches: 85,
},
```

Exclude generated bundles, fixture entrypoints, type-only files, and existing
M1-M3 modules not changed by M4. Add focused tests until the real thresholds
pass; do not lower or broadly exclude difficult branches.

- [ ] **Step 6: Implement candidate-bound Canonical execution**

`run-m4-canonical.mjs`:

- rejects a dirty tracked worktree unless `--allow-dirty` is explicitly used
  for local development;
- records candidate `git rev-parse HEAD`, platform, architecture, Node/pnpm,
  Python reference commit, fixture/Golden index SHA-256, and start/end times;
- runs Python characterization/Ruff, `test:m4`, coverage, real media
  integration, and Quick Create Electron E2E in fixed order;
- writes atomic JSON under `test-results/m4/<candidate>/local/`;
- records command exit status and evidence file hashes;
- never marks trusted or packaged lanes from a local run.

- [ ] **Step 7: Implement exactly 20 sequential attempts**

`run-m4-repeat.mjs` obtains one candidate at start, rejects candidate changes,
and executes:

```js
for (let attempt = 1; attempt <= 20; attempt += 1) {
  await run("pnpm", [
    "test:m4:canonical",
    "--",
    "--repeat-attempt",
    String(attempt),
  ]);
}
```

It stops on the first failure and writes a summary containing exactly 20 PASS
records only after all attempts complete. No attempts run in parallel.

- [ ] **Step 8: Run all four M4 gates**

```bash
pnpm test:m4
pnpm test:m4:coverage
pnpm test:m4:canonical
pnpm test:m4:repeat
```

Expected: all PASS on one clean candidate; repeat summary has 20 ordered PASS
attempts and every evidence record names the same commit.

- [ ] **Step 9: Commit M4 gates and documentation**

```bash
git add package.json vitest.m4-coverage.config.ts \
  scripts tests docs/development/m4-verification.md
git commit -m "test: add candidate-bound M4 gates"
```

---

### Task 14: Wire Trusted CI, Audit Evidence, And Verify The Milestone

**Files:**
- Modify: `.github/workflows/desktop-build.yml`
- Create: `scripts/m4-audit.mjs`
- Create: `tests/contract/m4-audit.test.ts`
- Modify: `package.json`
- Modify: `README.md`
- Create: `docs/development/m4-audit.md`

**Interfaces:**
- Consumes: clean candidate-bound local evidence, existing M2/M3 gates, GitHub
  Actions matrix, and packaged desktop smoke.
- Produces: provenance-separated M4 CI evidence and an audit that refuses to
  claim completion while M3 trusted evidence is absent.

- [ ] **Step 1: Write audit rejection tests first**

Cover missing/stale/wrong-commit/local-as-trusted/duplicate-lane/failed-lane/
invalid-hash/expired-evidence cases. Explicitly assert:

```ts
expect(audit({
  m3Trusted: "missing",
  m4Trusted: allM4LanesPass,
})).toMatchObject({
  complete: false,
  blockers: ["M3_TRUSTED_EVIDENCE_MISSING"],
});
```

The audit accepts only GitHub-generated OIDC/run metadata for trusted lanes and
requires the same candidate commit everywhere.

- [ ] **Step 2: Run the audit test and observe the missing module**

```bash
pnpm vitest run tests/contract/m4-audit.test.ts
```

Expected: FAIL because no M4 audit exists.

- [ ] **Step 3: Add dedicated CI jobs**

Extend the existing workflow with:

- `m4-contract`: install, `pnpm check`, M2, M3, all M4 gates except repeat;
- `m4-repeat`: exactly 20 sequential Canonical attempts;
- `m4-quick-create`: Electron E2E on macOS arm64, macOS x64, Windows x64;
- `m4-package-smoke`: package and launch smoke on those three lanes;
- evidence upload per lane with candidate/run/workflow identity and hashes;
- a final `m4-audit` job that downloads but never rewrites evidence.

Use existing pinned action versions, pnpm cache, FFmpeg verification, artifact
retention, Windows timeout/cleanup conventions, and least-privilege
permissions. PR tests keep fixture capabilities explicit and paid/network
providers disabled.

- [ ] **Step 4: Implement the local/trusted provenance audit**

`scripts/m4-audit.mjs` verifies JSON schemas, SHA-256, candidate equality,
required lane uniqueness, timestamps, workflow/run provenance, M2/M3/M4 status,
and 20-attempt summary. It outputs one bounded report:

```json
{
  "candidate": "<sha>",
  "complete": false,
  "local": "pass",
  "trusted": "blocked",
  "blockers": ["M3_TRUSTED_EVIDENCE_MISSING"]
}
```

Never copy local evidence into a trusted directory and never convert a GitHub
budget/capacity failure into a test pass.

- [ ] **Step 5: Run the full local verification sequence**

From `/Users/wangyl/Code/onePix` on a clean candidate:

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm test:m2
pnpm test:m2:coverage
pnpm test:m3
pnpm test:m3:visual
pnpm test:m4
pnpm test:m4:coverage
pnpm test:m4:canonical
pnpm test:m4:repeat
ONEPIX_M4_FIXTURE_CAPABILITIES=1 pnpm playwright test \
  tests/e2e/quick-create.electron.spec.ts
pnpm package:current
pnpm m3:audit
pnpm m4:audit
```

Expected local result: every executable local check PASS. `m4:audit` may remain
truthfully blocked only on missing trusted M3/M4 GitHub evidence.

- [ ] **Step 6: Review security, dependency, and UI evidence**

Inspect:

- `git diff --check` and full candidate diff;
- dependency graph for forbidden reverse imports;
- no secret/path/provider payload in manifests, logs, task events, warnings, or
  screenshots;
- playback/resource grants revoked at lifecycle boundaries;
- no network in deterministic gates;
- 1280/390 screenshots for overlap, overflow, clipping, and primary action;
- packaged app starts and completes the fixture smoke without an extra window.

- [ ] **Step 7: Commit CI/audit wiring without overstating status**

Update `README.md` and `m4-audit.md` with exact evidence state. If trusted M3 or
M4 is unavailable, write `blocked` and its reason; do not label the milestone
complete.

```bash
git add .github/workflows/desktop-build.yml scripts/m4-audit.mjs \
  tests/contract/m4-audit.test.ts package.json README.md \
  docs/development/m4-audit.md
git commit -m "ci: add trusted M4 verification"
```

- [ ] **Step 8: Push and verify trusted lanes**

```bash
git push origin codex/m2-deterministic-core
gh pr checks --watch
```

Expected: all required M3 and M4 lanes PASS for the pushed candidate. Download
the evidence artifacts into `/private/tmp/onepix-m4-trusted-evidence`, run
`pnpm m4:audit -- --trusted /private/tmp/onepix-m4-trusted-evidence`, and only
then change milestone status to complete in a final evidence-only commit.

If GitHub Actions remains blocked by account budget, leave the PR Draft and the
audit status blocked. Local completion is useful evidence but is not a
substitute for this step.

---

## Plan Self-Review Checklist

- [x] Every approved Standard input/default/safety rule maps to Task 4 tests.
- [x] All eight exact stages map to Tasks 5-7 and definition-order tests.
- [x] Text/image/video/workflow capabilities map to Tasks 3, 6, and 9.
- [x] External-ref atomic persistence and resume map to Task 2 plus Task 6.
- [x] Static/image/video, BGM, probe, warnings, and real M3 media map to Tasks
  6-9.
- [x] Batch 1-100, strict serial order, continuation, cancellation, and summary
  storage map to Task 10.
- [x] Full events, 0.99 ceiling, output warnings, and final playback map to Task
  11.
- [x] Trusted import and the one-page 1280/390 Quick Create flow map to Task 12.
- [x] Python/TS comparison, coverage, network denial, Canonical, and 20
  sequential attempts map to Task 13.
- [x] M2/M3 regressions, three-platform package/E2E, trusted provenance, and
  honest blocked status map to Task 14.
- [x] No task leaves a placeholder, undefined helper, shell-only glob, package
  cycle, provider SDK leak, Agent execution path, or unreviewed compatibility
  exception.
