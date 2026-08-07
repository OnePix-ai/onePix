# M2 Deterministic Core and Agent-ready Contracts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the versioned domain model, deterministic eight-stage execution kernel, crash-safe local persistence, and framework-neutral Agent/Tool/Skill/Memory/RAG contracts required before any onePix production pipeline is migrated.

**Architecture:** Pure packages define schemas and ports; `@onepix/pipelines` is the only owner of task execution state, stage order, retry, cancellation, checkpoints, and trace causality. Node filesystem behavior lives in `@onepix/persistence`, while Agent-facing packages can only propose validated plans or invoke whitelisted application use cases that still enter the deterministic runner.

**Tech Stack:** Node.js 24, pnpm 11, strict TypeScript 7, Zod 4, Vitest 4 with V8 coverage, Electron Utility Process adapters, JSON/NDJSON persistence, SHA-256 artifacts.

## Global Constraints

- Preserve the exact product identity `onePix` / `一素`, npm scope `@onepix/*`, app ID `ai.onepix.desktop`, and existing protocols.
- Preserve the sibling `/Users/wangyl/Code/Pixelle-Video` as a read-only Python referee; no released package may contain or invoke Python.
- Keep `pnpm-workspace.yaml` `allowBuilds` limited to `electron`, `electron-winstaller`, and `esbuild`.
- Keep Domain, Application, Pipeline, Agent, Tool, Skill, Memory, and Retrieval packages free of Electron, React, provider SDK, storage implementation, and Agent-framework types.
- Use Zod `.strict()` for closed persisted/runtime envelopes; every new persisted envelope has `schema_version: 1`.
- Use semantic version strings matching `^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$` for Pipeline, Step, Tool, and Skill versions; do not introduce numeric contract versions.
- The only pipeline stage order is `setup_environment`, `generate_content`, `determine_title`, `plan_visuals`, `initialize_storyboard`, `produce_assets`, `post_production`, `finalize`.
- UI, Provider adapters, Tools, Skills, and Agent runtimes cannot set task state or invoke steps directly.
- Credentials, signed URLs, raw model responses, and secret-bearing values never enter task history, Memory, Trace, logs, or Agent prompts.
- Legacy aliases are read-only compatibility rules: `image_width -> media_width`, `image_height -> media_height`, and `image_workflow -> media_workflow`.
- Preserve the frozen legacy-v1 omission of `api_video_params` only when writing legacy-compatible `storyboard.json`; versioned `config.snapshot.json` must retain it.
- No committed M2 Golden allowlist is permitted. M2-owned JSON projections must round-trip every reviewed M0 manifest exactly.
- Domain and Pipeline source coverage must finish at lines/statements/functions >= 90% and branches >= 85%.
- Every task follows RED, GREEN, full focused verification, independent review, and one intentional commit.
- Implementation starts on a new `codex/m2-deterministic-core` branch only after M1's macOS x64, macOS arm64, and Windows x64 native CI/package evidence is green; plan review may finish while remote authentication is being restored.

---

### Task 1: Versioned Domain Schemas and Contract Ownership

**Files:**
- Create: `packages/domain/package.json`
- Create: `packages/domain/src/ids.ts`
- Create: `packages/domain/src/errors.ts`
- Create: `packages/domain/src/progress.ts`
- Create: `packages/domain/src/storyboard.ts`
- Create: `packages/domain/src/task.ts`
- Create: `packages/domain/src/artifact.ts`
- Create: `packages/domain/src/pipeline.ts`
- Create: `packages/domain/src/index.ts`
- Create: `packages/domain/test/domain-schemas.test.ts`
- Modify: `package.json`
- Modify: `packages/contracts/package.json`
- Modify: `packages/contracts/src/progress-event.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/test/progress-event.test.ts`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Consumes: M0 legacy storyboard/metadata fixtures and existing `@onepix/contracts` task/progress shapes.
- Produces: `contractVersionSchema`, `taskIdSchema`, `storyboardConfigSchema`, `storyboardFrameSchema`, `storyboardSchema`, `taskMetadataSchema`, `artifactRecordSchema`, `onePixErrorRecordSchema`, `pipelineRequestSchema`, `pipelineEventSchema`, `traceEventSchema`, `taskEventPayloadSchema`, `taskEventRecordSchema`, and `pipelineStages`.

- [ ] **Step 1: Write failing domain-schema and compatibility tests**

Create tests that import `@onepix/domain` and assert the exact stage tuple, current and numeric legacy task IDs, Python defaults, strict unknown-key rejection, safe relative artifact paths, inclusive progress bounds, legacy-null optional progress fields, and sanitized errors:

```ts
expect(pipelineStages).toEqual([
  "setup_environment",
  "generate_content",
  "determine_title",
  "plan_visuals",
  "initialize_storyboard",
  "produce_assets",
  "post_production",
  "finalize",
]);
expect(taskIdSchema.parse("task_7f3e")).toBe("task_7f3e");
expect(taskIdSchema.parse("20250102_030405_abcd")).toBe("20250102_030405_abcd");
expect(() => taskIdSchema.parse("../escape")).toThrow();
expect(storyboardConfigSchema.parse({ media_width: 1080, media_height: 1920 })).toMatchObject({
  frame_template: "1080x1920/default.html",
  max_image_prompt_words: 60,
  max_narration_words: 20,
  min_image_prompt_words: 30,
  min_narration_words: 5,
  n_storyboard: 5,
  tts_inference_mode: "local",
  video_fps: 30,
});
expect(relativeArtifactPathSchema.parse("frames/local image/01.png")).toBe("frames/local image/01.png");
for (const value of ["/tmp/file", "../file", "frames/../../file", "frames\\file", "a\0b"]) {
  expect(() => relativeArtifactPathSchema.parse(value)).toThrow();
}
```

Keep the existing opaque task-start IPC input unchanged in Task 1 so current Renderer/Preload/Main callers continue to typecheck. The atomic task-start migration to `PipelineRequestV1` belongs entirely to Task 10.

- [ ] **Step 2: Run the focused tests and confirm RED**

Run: `pnpm vitest run packages/domain/test/domain-schemas.test.ts packages/contracts/test/progress-event.test.ts`

Expected: FAIL because `@onepix/domain` does not exist and progress/task schemas are not yet Domain-owned.

- [ ] **Step 3: Implement the domain package and move shared schema ownership**

Use these exact public discriminants and status/error values:

```ts
export const pipelineStages = [
  "setup_environment",
  "generate_content",
  "determine_title",
  "plan_visuals",
  "initialize_storyboard",
  "produce_assets",
  "post_production",
  "finalize",
] as const;

export const taskStatusSchema = z.enum([
  "pending", "running", "completed", "failed", "cancelled", "interrupted",
]);

export const onePixErrorCodeSchema = z.enum([
  "INPUT_INVALID", "CONFIG_MISSING", "AUTH_FAILED", "PROVIDER_RATE_LIMITED",
  "PROVIDER_TRANSIENT", "PROVIDER_REJECTED", "WORKFLOW_FAILED",
  "TEMPLATE_INVALID", "RENDER_FAILED", "MEDIA_ENCODE_FAILED", "STORAGE_FAILED",
  "TASK_CANCELLED", "TASK_INTERRUPTED", "PIPELINE_NOT_FOUND",
]);

export const pipelineRequestSchema = z.object({
  input: z.record(z.string(), z.json()),
  pipeline_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  pipeline_version: contractVersionSchema,
  schema_version: z.literal(1),
}).strict();
```

Define `contractVersionSchema` once and reuse the same schema object for Pipeline, Step, Tool reference, and Skill reference versions. Define a pure path refinement that splits only `/`, rejects empty, `.` and `..` segments, backslashes, NUL, and leading `/`, but preserves legal spaces for M0 compatibility. Give `StoryboardConfig` the exact M0 defaults and nullable optional fields. Make dates ISO strings in schemas; inject clocks through factories rather than calling `new Date()` inside Domain. `taskEventPayloadSchema` is the strict, sanitized `kind: "pipeline" | "trace"` union emitted by execution. `taskEventRecordSchema` adds `journal_sequence`, `schema_version`, and `task_id` only at the persistence boundary. The EventJournal is the sole sequence allocator; PipelineRunner, checkpoints, and callers never assign journal sequence numbers.

`@onepix/contracts` must depend on `@onepix/domain`, import/re-export task/progress schemas, and keep one shared schema object rather than duplicating it. Do not change the task-start IPC input schema in this task.

- [ ] **Step 4: Install workspace links and run GREEN gates**

Run:

```bash
pnpm install --offline
pnpm vitest run packages/domain/test/domain-schemas.test.ts packages/contracts/test/progress-event.test.ts
pnpm typecheck
```

Expected: all focused tests and typecheck pass; `pnpm-lock.yaml` changes only for workspace package links.

- [ ] **Step 5: Commit Task 1**

```bash
git add package.json pnpm-lock.yaml packages/domain packages/contracts
git commit -m "feat: define the versioned onePix domain"
```

---

### Task 2: Pipeline Definition, Registry, and Ordered Happy Path

**Files:**
- Create: `packages/application/package.json`
- Create: `packages/application/src/ports.ts`
- Create: `packages/application/src/index.ts`
- Create: `packages/pipelines/package.json`
- Create: `packages/pipelines/src/definition.ts`
- Create: `packages/pipelines/src/retry.ts`
- Create: `packages/pipelines/src/registry.ts`
- Create: `packages/pipelines/src/runner.ts`
- Create: `packages/pipelines/src/index.ts`
- Create: `packages/pipelines/test/pipeline-runner.test.ts`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Consumes: `PipelineRequestV1`, `PipelineStage`, `TaskId`, JSON values, task/error/event schemas from `@onepix/domain`.
- Produces: `PipelineDefinition`, `PipelineStep`, `PipelineServices`, `PipelineRuntime`, `RetryPolicy`, `PipelineRegistry`, `PipelineRunner.run()`, `Clock`, `PipelineEventSink`, and `TraceSink`.

- [ ] **Step 1: Write failing exact-order and registry tests**

Build a fixture definition with one step for every `pipelineStages` item. Record calls and require exact serial order, strict input/output parsing, monotonic event sequence, and duplicate/partial definition rejection:

```ts
const result = await runner.run({
  definition,
  input: { seed: 1 },
  services,
  signal: new AbortController().signal,
  taskId: "task_fixture",
});
expect(calls).toEqual(pipelineStages);
expect(result).toEqual({
  completed_stages: [...pipelineStages],
  output: { value: 8 },
  schema_version: 1,
  status: "completed",
  task_id: "task_fixture",
});
expect(events.map(({ type }) => type)).toEqual([
  "pipeline.started",
  ...pipelineStages.flatMap(() => ["stage.started", "stage.completed"]),
  "pipeline.completed",
]);
expect(() => new PipelineRegistry([definition, definition])).toThrow("Duplicate pipeline");
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `pnpm vitest run packages/pipelines/test/pipeline-runner.test.ts`

Expected: FAIL because Application/Pipeline packages and runner do not exist.

- [ ] **Step 3: Implement ports, definition validation, registry, and serial runner**

Use this contract shape:

```ts
export type PipelineServices = object;

export interface PipelineRuntime {
  readonly taskId: TaskId;
  emitProgress(progress: number, detail?: string): Promise<void>;
}

export interface RetryPolicy {
  decide(error: OnePixErrorRecord, failedAttempt: number):
    | { retry: false }
    | { delay_ms: number; retry: true };
}

export interface PipelineStep<Context extends JsonObject, Services extends PipelineServices> {
  readonly id: PipelineStage;
  readonly version: ContractVersion;
  readonly retryPolicy: RetryPolicy;
  execute(context: Context, services: Services, signal: AbortSignal): Promise<Context>;
}

export interface PipelineDefinition<
  Input,
  Context extends JsonObject,
  Output extends JsonValue,
  Services extends PipelineServices,
> {
  readonly id: string;
  readonly version: ContractVersion;
  readonly inputSchema: z.ZodType<Input>;
  readonly contextSchema: z.ZodType<Context>;
  readonly outputSchema: z.ZodType<Output>;
  createContext(input: Input, runtime: PipelineRuntime): Promise<Context>;
  buildResult(context: Context): Promise<Output>;
  readonly steps: readonly PipelineStep<Context, Services>[];
}
```

The registry key is `${id}@${version}`. Constructor validation requires exactly eight steps with exact canonical IDs in exact order, validates every semantic version and retry policy, and freezes a copied definition/step array. Task 2 defines the pure retry decision port and uses no-retry fixture policies; Task 3 adds the default implementation and backoff lifecycle. `Services` is an explicitly typed, non-serializable capability bundle assembled by the Utility composition root; a production Pipeline may extend it with Provider/media/Application ports, but the JSON context and checkpoints may never contain service objects. The runner parses input, creates/parses context, executes one awaited step at a time, passes the same caller-owned `AbortSignal` into every step and downstream capability, parses each returned context, emits versioned events through injected sinks, and parses the final result. No UI or Agent hook can call a step.

- [ ] **Step 4: Run focused and workspace checks**

Run:

```bash
pnpm install --offline
pnpm vitest run packages/pipelines/test/pipeline-runner.test.ts
pnpm typecheck
```

Expected: runner tests and typecheck pass.

- [ ] **Step 5: Commit Task 2**

```bash
git add package.json pnpm-lock.yaml packages/application packages/pipelines
git commit -m "feat: add the deterministic pipeline runner"
```

---

### Task 3: Cancellation, Retry, Checkpoints, Resume, and Trace Causality

**Files:**
- Create: `packages/pipelines/src/cancellation.ts`
- Modify: `packages/pipelines/src/retry.ts`
- Create: `packages/pipelines/src/checkpoint.ts`
- Create: `packages/pipelines/src/trace.ts`
- Create: `packages/pipelines/test/pipeline-recovery.test.ts`
- Create: `packages/application/src/sanitize.ts`
- Modify: `packages/application/src/ports.ts`
- Modify: `packages/application/src/index.ts`
- Modify: `packages/pipelines/src/runner.ts`
- Modify: `packages/pipelines/src/index.ts`

**Interfaces:**
- Consumes: Task 2 runner and injected `Clock`, event, and trace sinks.
- Produces: `CancellationController`, per-step `RetryPolicy`, `CheckpointStore`, `PipelineCheckpointV1`, resume semantics, and append-only `TraceEventV1`.

- [ ] **Step 1: Write failing recovery-state tests**

Cover all state transitions with deterministic fakes:

```ts
controller.cancel();
await expect(runner.run({ definition, input, services, signal: controller.signal, taskId }))
  .rejects.toMatchObject({ code: "TASK_CANCELLED", retryable: false });

expect(await checkpoints.load(taskId)).toMatchObject({
  completed_stage: "generate_content",
  next_stage: "determine_title",
  pipeline_id: definition.id,
  pipeline_version: definition.version,
  schema_version: 1,
});

await runner.resume({
  definition,
  services,
  signal: new AbortController().signal,
  taskId,
});
expect(calls).toEqual(["determine_title", "plan_visuals", "initialize_storyboard",
  "produce_assets", "post_production", "finalize"]);

expect(delays).toEqual([100, 200]);
expect(trace.map(({ sequence }) => sequence)).toEqual(trace.map((_, index) => index));
```

Also assert: auth/input errors never retry; retryable transient errors stop at three attempts; failed stages are not checkpointed; mismatched pipeline/version/input hash cannot resume; cancellation during backoff prevents another call; checkpoint write failure becomes `STORAGE_FAILED`; trace arguments contain no `api_key`, `token`, `password`, or signed query.

- [ ] **Step 2: Run the recovery tests and confirm RED**

Run: `pnpm vitest run packages/pipelines/test/pipeline-recovery.test.ts`

Expected: FAIL because recovery modules and runner options are absent.

- [ ] **Step 3: Implement deterministic lifecycle behavior**

Use injected collaborators only:

```ts
export interface RetryPolicy {
  decide(error: OnePixErrorRecord, failedAttempt: number):
    | { retry: false }
    | { delay_ms: number; retry: true };
}

export interface CheckpointStore {
  load(taskId: TaskId): Promise<PipelineCheckpointV1 | undefined>;
  save(checkpoint: PipelineCheckpointV1): Promise<void>;
  remove(taskId: TaskId): Promise<void>;
}

export interface PipelineCheckpointV1 {
  schema_version: 1;
  task_id: TaskId;
  pipeline_id: string;
  pipeline_version: ContractVersion;
  request_sha256: string;
  completed_stage: PipelineStage | null;
  next_stage: PipelineStage | null;
  context: JsonObject;
  external_task_refs: Readonly<Record<string, string>>;
  updated_at: string;
}
```

Every step declares its own validated retry policy; the shared default policy is exponential `100 * 2^(attempt-1)` capped at 2,000 ms, maximum three total attempts, and no hidden randomness. A later Provider adapter may inject bounded jitter. `CancellationController` owns a platform `AbortController`, exposes its `signal`, and maps aborts to sanitized `TASK_CANCELLED`; backoff sleep and all Provider/media calls must observe that same signal. Save a checkpoint only after a step and its returned context validation succeed. Resume starts only at `next_stage`, never replays a completed step, and emits `pipeline.resumed`. `packages/application/src/sanitize.ts` owns the one recursive sanitizer used by Pipeline and Tool adapters; it removes secret-bearing keys and signed URL queries before schema parsing and append.

- [ ] **Step 4: Run Pipeline and type gates**

Run:

```bash
pnpm vitest run packages/pipelines/test/pipeline-runner.test.ts packages/pipelines/test/pipeline-recovery.test.ts
pnpm typecheck
```

Expected: both Pipeline suites and typecheck pass.

- [ ] **Step 5: Commit Task 3**

```bash
git add packages/application packages/pipelines
git commit -m "feat: make pipeline execution resumable"
```

---

### Task 4: Crash-safe TaskStore and Legacy-v1 Reader

**Files:**
- Create: `packages/persistence/package.json`
- Create: `packages/persistence/src/atomic-json.ts`
- Create: `packages/persistence/src/event-store.ts`
- Create: `packages/persistence/src/task-store.ts`
- Create: `packages/persistence/src/legacy-history.ts`
- Create: `packages/persistence/src/index.ts`
- Create: `packages/persistence/test/task-store.test.ts`
- Create: `packages/persistence/test/event-store.test.ts`
- Create: `tests/contract/persistence-v1.contract.test.ts`
- Modify: `packages/application/src/ports.ts`
- Modify: `packages/application/src/index.ts`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Consumes: Domain task/storyboard/config schemas and M0 `legacy-history/v1` fixture.
- Produces: Application-owned `TaskStore` and `EventJournalPort`, `FsTaskStore`, `FsEventStore`, `LegacyHistoryReader`, atomic JSON writer, `run.json`, append-safe `events.ndjson`, `config.snapshot.json`, and compatibility `metadata.json`/`storyboard.json` behavior.

- [ ] **Step 1: Write failing persistence and fixture contracts**

Use a temporary root and assert:

```ts
const loaded = await store.loadStoryboard("20250102_030405_abcd");
expect(loaded?.config).toMatchObject({
  media_height: 1920,
  media_width: 1080,
  media_workflow: "selfhost/image_flux.json",
});
expect(loaded?.config).not.toHaveProperty("image_width");

const run = {
  created_at: "2026-07-13T12:00:00.000Z",
  pipeline_id: "fixture",
  pipeline_version: "1.0.0",
  schema_version: 1 as const,
  status: "running" as const,
  task_id: "task_a",
  updated_at: "2026-07-13T12:00:00.000Z",
};
await store.saveRun(run);
expect(JSON.parse(await readFile(runPath, "utf8"))).toEqual(expect.objectContaining({
  schema_version: 1,
  status: "running",
}));
```

Assert exact Python-compatible defaults for missing legacy fields, null `image_prompt` preservation, legacy output omission of `api_video_params`, versioned config snapshot retention of it, temp-file cleanup after write failure, file and directory `fsync`, atomic rename, strict 1 MiB JSON limit, no symlink following, and generic `STORAGE_FAILED` errors without paths/content. Event tests append unnumbered `TaskEventPayloadV1` values and require returned/persisted records numbered `0..n` across interleaved Pipeline/Trace payloads. Reject lines over 256 KiB, serialize concurrent writers without interleaving/loss, recover after re-instantiating the adapter on a simulated process restart, tolerate only one truncated final line after a simulated crash, and fail closed on malformed non-final lines, symlinks, or persisted sequence regression.

- [ ] **Step 2: Run persistence tests and confirm RED**

Run: `pnpm vitest run packages/persistence/test/task-store.test.ts packages/persistence/test/event-store.test.ts tests/contract/persistence-v1.contract.test.ts`

Expected: FAIL because `@onepix/persistence` and `TaskStore` do not exist.

- [ ] **Step 3: Implement atomic storage and separate current/legacy parsing**

Expose this port:

```ts
export interface TaskStore {
  loadMetadata(taskId: TaskId): Promise<TaskMetadata | undefined>;
  loadRun(taskId: TaskId): Promise<TaskRunV1 | undefined>;
  loadStoryboard(taskId: TaskId): Promise<Storyboard | undefined>;
  saveMetadata(taskId: TaskId, value: TaskMetadata): Promise<void>;
  saveRun(value: TaskRunV1): Promise<void>;
  saveStoryboard(taskId: TaskId, value: Storyboard): Promise<void>;
  saveConfigSnapshot(taskId: TaskId, value: StoryboardConfig): Promise<void>;
  markUnfinishedInterrupted(at: string): Promise<readonly TaskId[]>;
}

export interface EventJournalPort {
  append(taskId: TaskId, payload: TaskEventPayloadV1): Promise<TaskEventRecordV1>;
  read(taskId: TaskId): Promise<readonly TaskEventRecordV1[]>;
}
```

Write JSON within `tasks/{taskId}` using same-directory `.<name>.<uuid>.tmp`, mode 0600, handle sync, close, rename, and directory sync. `FsEventStore` is the sole journal-sequence allocator. Inside one promise queue per task it opens only the validated regular `events.ndjson` file with append/no-follow flags, validates/recover-reads the current tail, assigns `last journal_sequence + 1` (or `0` for an empty journal), appends one bounded UTF-8 JSON record plus newline, syncs, and returns that exact persisted record. Before the first post-crash append, it validates all complete lines, truncates at the last newline only when the sole invalid data is an unterminated final line, syncs that repair, then allocates the next sequence; malformed complete lines always fail closed. Current versioned files reject malformed data with `STORAGE_FAILED`; `LegacyHistoryReader` alone preserves M0 missing/malformed-as-undefined behavior and emits a sanitized diagnostic callback. Never mutate imported fixture data.

- [ ] **Step 4: Run focused and compatibility tests**

Run:

```bash
pnpm install --offline
pnpm vitest run packages/persistence/test/task-store.test.ts packages/persistence/test/event-store.test.ts tests/contract/persistence-v1.contract.test.ts
pnpm typecheck
```

Expected: current and legacy persistence tests pass.

- [ ] **Step 5: Commit Task 4**

```bash
git add package.json pnpm-lock.yaml packages/application packages/persistence tests/contract/persistence-v1.contract.test.ts
git commit -m "feat: persist versioned tasks atomically"
```

---

### Task 5: Checkpoint, Artifact, Index, and Resource Filesystem Adapters

**Files:**
- Create: `packages/persistence/src/checkpoint-store.ts`
- Create: `packages/persistence/src/artifact-store.ts`
- Create: `packages/persistence/src/task-index.ts`
- Create: `packages/persistence/src/resource-resolver.ts`
- Create: `packages/persistence/test/checkpoint-store.test.ts`
- Create: `packages/persistence/test/artifact-store.test.ts`
- Create: `packages/persistence/test/task-index.test.ts`
- Create: `packages/persistence/test/resource-resolver.test.ts`
- Modify: `packages/persistence/src/index.ts`
- Modify: `packages/application/src/ports.ts`
- Modify: `packages/application/src/index.ts`

**Interfaces:**
- Consumes: Task 3 checkpoint port, Task 4 atomic writer, Domain artifact/path/task schemas.
- Produces: `FsCheckpointStore`, `FsArtifactStore`, `FsTaskIndex`, and `LayeredResourceResolver`.

- [ ] **Step 1: Write failing adapter tests**

Require exact behavior:

```ts
expect((await index.list({ status: "completed", limit: 1, offset: 1 }))[0]?.task_id)
  .toBe("old");
expect((await resolver.resolve("templates/1080x1920/image_default.html"))?.source)
  .toBe("user");
expect(await artifacts.put({
  bytes: new TextEncoder().encode("fixture"),
  kind: "fixture",
  path: "frames/01.txt",
  task_id: "task_a",
})).toMatchObject({
  path: "frames/01.txt",
  sha256: "f16d05ec6b29248d2c61adb1e9263f78e4f7bace1b955014a2d17872cfe4064d",
  size: 7,
});
```

The complete fixture hash above is the Node SHA-256 of the seven UTF-8 bytes in `fixture`. Test concurrent index writes for no lost entries, newest-first sorting before filter/pagination, duplicate artifact idempotence by matching hash, mismatch rejection, missing checkpoint behavior, resource precedence `user > imported legacy data > packaged`, traversal/symlink rejection, and SHA-256 provenance.

- [ ] **Step 2: Run focused tests and confirm RED**

Run: `pnpm vitest run packages/persistence/test/{checkpoint-store,artifact-store,task-index,resource-resolver}.test.ts`

Expected: FAIL because the adapters are absent.

- [ ] **Step 3: Implement bounded adapters**

Use these public contracts:

```ts
export interface ArtifactStore {
  put(input: ArtifactPutRequest): Promise<ArtifactRecord>;
  get(taskId: TaskId, path: RelativeArtifactPath): Promise<Uint8Array | undefined>;
  list(taskId: TaskId): Promise<readonly ArtifactRecord[]>;
}

export interface ResourceResolution {
  readonly path: string;
  readonly relative_path: string;
  readonly sha256: string;
  readonly source: "user" | "legacy" | "packaged";
}
```

Serialize index mutations through one adapter-owned promise queue and persist `.index.json` as version `"1.0"`. Open resources/artifacts with `O_NOFOLLOW`, validate final realpath containment, cap metadata and artifact reads, and never expose a general filesystem method to Renderer or Agent packages.

- [ ] **Step 4: Run persistence and type gates**

Run:

```bash
pnpm vitest run packages/persistence/test tests/contract/persistence-v1.contract.test.ts
pnpm typecheck
```

Expected: all persistence tests and typecheck pass.

- [ ] **Step 5: Commit Task 5**

```bash
git add packages/application packages/persistence
git commit -m "feat: add local artifact and resource stores"
```

---

### Task 6: CreativePlan, AgentRuntimePort, Budget, Approval, and Null Agent

**Files:**
- Create: `packages/agent-contracts/package.json`
- Create: `packages/agent-contracts/src/json-schema.ts`
- Create: `packages/agent-contracts/src/creative-plan.ts`
- Create: `packages/agent-contracts/src/approval.ts`
- Create: `packages/agent-contracts/src/budget.ts`
- Create: `packages/agent-contracts/src/trace.ts`
- Create: `packages/agent-contracts/src/runtime.ts`
- Create: `packages/agent-contracts/src/index.ts`
- Create: `packages/agent-contracts/test/agent-contracts.test.ts`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Consumes: Domain task, artifact, pipeline-stage, JSON, and error types.
- Produces: `PortableJsonSchema`, `portableJsonSchemaSchema`, `CreativePlanV1`, `AgentRuntimePort`, `AgentPlanResult`, `ApprovalPolicy`, `BudgetPolicy`, `AgentTraceEventV1`, and `NullAgentRuntime`.

- [ ] **Step 1: Write failing strict-plan and disabled-agent tests**

Assert a valid plan names one registered pipeline/version, target artifacts, constraints, capability requirements, bounded steps/tools, budget, estimates, and approval points. Reject unknown keys, duplicate tool references, missing limits, negative budgets, stages outside the canonical tuple, and plans whose step/tool counts exceed budget.

```ts
await expect(new NullAgentRuntime().plan(request, context)).resolves.toEqual({
  reason: "agent_disabled",
  status: "disabled",
});
expect(creativePlanSchema.parse(validPlan)).toEqual(validPlan);
expect(() => creativePlanSchema.parse({ ...validPlan, max_steps: 999 })).toThrow();
expect(JSON.stringify(agentTraceSchema.parse(trace))).not.toContain("secret-value");
```

- [ ] **Step 2: Run Agent contract tests and confirm RED**

Run: `pnpm vitest run packages/agent-contracts/test/agent-contracts.test.ts`

Expected: FAIL because `@onepix/agent-contracts` does not exist.

- [ ] **Step 3: Implement framework-neutral Agent contracts**

Use a discriminated result so deterministic mode never requires an Agent:

```ts
export interface AgentRuntimePort {
  plan(request: AgentPlanRequestV1, context: AgentContextV1): Promise<AgentPlanResult>;
}

export type AgentPlanResult =
  | { status: "disabled"; reason: "agent_disabled" }
  | { status: "planned"; plan: CreativePlanV1 };

export interface ApprovalPolicy {
  evaluate(request: ApprovalRequestV1): Promise<
    | { decision: "approved"; approval_id: string }
    | { decision: "denied"; reason: string }
    | { decision: "required"; checkpoint_id: string }
  >;
}
```

Define and test a recursive, strict, portable JSON Schema subset for declarative Skill I/O. It supports only `$schema`, `type`, `title`, `description`, `properties`, `required`, `additionalProperties` as a boolean, `items`, `enum`, `const`, numeric/string/array bounds, `pattern`, and `format` from the explicit allowlist `date-time | uri | uuid`; reject `$ref`, remote identifiers, composition keywords, unknown formats/keywords, non-finite numbers, duplicate `required` names, and documents over 64 levels or 256 KiB. Store cost as integer micro-units, time as integer milliseconds, and counts as bounded integers. Agent trace records model ID, prompt version/hash (not prompt body), Skill/Tool versions, sanitized arguments, budget consumption, approval result, and Pipeline task ID. Do not add LangGraph, Mastra, OpenAI Agents SDK, or any model SDK.

- [ ] **Step 4: Run focused and type gates**

Run:

```bash
pnpm install --offline
pnpm vitest run packages/agent-contracts/test/agent-contracts.test.ts
pnpm typecheck
```

Expected: Agent contracts and typecheck pass.

- [ ] **Step 5: Commit Task 6**

```bash
git add package.json pnpm-lock.yaml packages/agent-contracts
git commit -m "feat: define Agent-ready planning contracts"
```

---

### Task 7: Whitelisted Tool Registry and Policy-enforced Executor

**Files:**
- Create: `packages/tools/package.json`
- Create: `packages/tools/src/definition.ts`
- Create: `packages/tools/src/registry.ts`
- Create: `packages/tools/src/executor.ts`
- Create: `packages/tools/src/index.ts`
- Create: `packages/tools/test/tool-executor.test.ts`
- Create: `tests/contract/tool-skill.contract.test.ts`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Consumes: `ApprovalPolicy`, budget/trace types, Domain task/error types, and constrained Application use cases.
- Produces: `ToolDefinition<I,O>`, `ToolRegistry`, `ToolExecutor.execute()`, side-effect/approval/idempotency policy enforcement.

- [ ] **Step 1: Write failing Tool policy tests**

Define fixtures for `none/never/safe`, `local-write/conditional/keyed`, and `external-cost/always/unsafe`. Assert input is parsed before policy effects, output is parsed before returning, unknown tools never execute, unapproved writes/costs never execute, keyed calls require an idempotency key, unsafe calls cannot auto-replay, budget is consumed exactly once, and trace is sanitized.

```ts
await expect(executor.execute({
  approval_id: undefined,
  input: { path: "frames/01.png" },
  pipeline_task_id: "task_a",
  tool: { id: "artifact.write", version: "1.0.0" },
})).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
expect(useCaseCalls).toBe(0);
```

- [ ] **Step 2: Run Tool tests and confirm RED**

Run: `pnpm vitest run packages/tools/test/tool-executor.test.ts tests/contract/tool-skill.contract.test.ts`

Expected: FAIL because Tool contracts/registry do not exist.

- [ ] **Step 3: Implement Tool definition, immutable registry, and executor**

Keep the design contract exact:

```ts
export interface ToolDefinition<I, O> {
  readonly id: string;
  readonly version: ContractVersion;
  readonly inputSchema: z.ZodType<I>;
  readonly outputSchema: z.ZodType<O>;
  readonly sideEffect: "none" | "local-write" | "external-cost";
  readonly approval: "never" | "conditional" | "always";
  readonly idempotency: "safe" | "keyed" | "unsafe";
  execute(input: I, context: ToolContext): Promise<O>;
}
```

Tool context exposes only task ID, cancellation token, approved application-use-case ports, artifact references, budget account, and trace sink. It cannot expose `fs`, Electron, credentials, Provider clients, Pipeline steps, or mutable task state. Registry keys are `${id}@${version}` and duplicate registration fails.

- [ ] **Step 4: Run Tool/Agent/type gates**

Run:

```bash
pnpm install --offline
pnpm vitest run packages/tools/test/tool-executor.test.ts tests/contract/tool-skill.contract.test.ts packages/agent-contracts/test/agent-contracts.test.ts
pnpm typecheck
```

Expected: all Tool and Agent contracts pass.

- [ ] **Step 5: Commit Task 7**

```bash
git add package.json pnpm-lock.yaml packages/tools tests/contract/tool-skill.contract.test.ts
git commit -m "feat: enforce the onePix Tool boundary"
```

---

### Task 8: Declarative Skill Manifest and Registry

**Files:**
- Create: `packages/skills/package.json`
- Create: `packages/skills/src/manifest.ts`
- Create: `packages/skills/src/registry.ts`
- Create: `packages/skills/src/index.ts`
- Create: `packages/skills/test/skill-registry.test.ts`
- Modify: `tests/contract/tool-skill.contract.test.ts`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Consumes: immutable Tool registry, Domain contract versions, and the Agent-contract portable JSON Schema subset.
- Produces: `SkillManifestV1`, `SkillRegistry`, exact Tool/version resolution, and bounded declarative instructions.

- [ ] **Step 1: Write failing Skill tests**

Require strict manifests with `id`, semantic string `version`, `instructions`, `allowed_tools`, validated `input_schema`/`output_schema`, optional `plan_template`, and optional `retrieval_scopes`. Reject duplicate IDs/versions, missing Tools, duplicate Tool refs, unsupported JSON Schema keywords, instructions over 64 KiB, manifest JSON over 256 KiB, unknown fields such as `code`, `script`, `entrypoint`, and executable/function values.

```ts
expect(() => registry.register({ ...manifest, code: "require('fs')" })).toThrow();
expect(() => registry.register({
  ...manifest,
  allowed_tools: [{ id: "missing.tool", version: "1.0.0" }],
})).toThrow("Unknown Tool");
```

- [ ] **Step 2: Run Skill contracts and confirm RED**

Run: `pnpm vitest run packages/skills/test/skill-registry.test.ts tests/contract/tool-skill.contract.test.ts`

Expected: FAIL because `@onepix/skills` does not exist.

- [ ] **Step 3: Implement data-only Skills**

```ts
export const skillManifestSchema = z.object({
  allowed_tools: z.array(toolReferenceSchema).max(64),
  id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  input_schema: portableJsonSchemaSchema,
  instructions: z.string().min(1).max(65_536),
  output_schema: portableJsonSchemaSchema,
  plan_template: z.string().max(65_536).optional(),
  retrieval_scopes: z.array(z.string().min(1).max(128)).max(32).optional(),
  schema_version: z.literal(1),
  version: contractVersionSchema,
}).strict();
```

Import the single `portableJsonSchemaSchema` and `contractVersionSchema` definitions instead of duplicating them. Copy/freeze parsed manifests and return defensive snapshots. Skills never execute JavaScript and never receive credential values.

- [ ] **Step 4: Run Skill/Tool/type gates**

Run:

```bash
pnpm install --offline
pnpm vitest run packages/skills/test/skill-registry.test.ts packages/tools/test/tool-executor.test.ts tests/contract/tool-skill.contract.test.ts
pnpm typecheck
```

Expected: all Skill/Tool contracts and typecheck pass.

- [ ] **Step 5: Commit Task 8**

```bash
git add package.json pnpm-lock.yaml packages/skills tests/contract/tool-skill.contract.test.ts
git commit -m "feat: add declarative Skill contracts"
```

---

### Task 9: Memory and Retrieval Ports with Deterministic Local Adapters

**Files:**
- Create: `packages/memory/package.json`
- Create: `packages/memory/src/store.ts`
- Create: `packages/memory/src/in-memory-store.ts`
- Create: `packages/memory/src/null-store.ts`
- Create: `packages/memory/src/index.ts`
- Create: `packages/memory/test/memory-store.test.ts`
- Create: `packages/retrieval/package.json`
- Create: `packages/retrieval/src/document-store.ts`
- Create: `packages/retrieval/src/retriever.ts`
- Create: `packages/retrieval/src/in-memory-retrieval.ts`
- Create: `packages/retrieval/src/null-retriever.ts`
- Create: `packages/retrieval/src/index.ts`
- Create: `packages/retrieval/test/retrieval.test.ts`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Consumes: Agent context/task/artifact references and JSON-safe values.
- Produces: `MemoryStore`, `MemoryEntryV1`, `DocumentStore`, `Retriever`, `InMemoryMemoryStore`, `InMemoryDocumentStore`, `DeterministicTokenRetriever`, and Null adapters.

- [ ] **Step 1: Write failing memory/privacy/retrieval tests**

Cover scopes `run`, `project`, `user`, `episodic`, `artifact`; stable ordering; lifecycle deletion; per-entry 64 KiB and query result limits; recursive secret-key rejection; signed URL query rejection; exact task/project scope isolation; document content hash; deterministic token score then ID tie-break; and Null adapters returning empty results.

```ts
await expect(memory.put({
  ...entry,
  value: { api_key: "secret-value" },
})).rejects.toMatchObject({ code: "INPUT_INVALID" });
expect((await retriever.retrieve({ query: "quiet sea", scopes: ["project:p1"], limit: 2 }))
  .map(({ document_id }) => document_id)).toEqual(["doc-a", "doc-b"]);
```

- [ ] **Step 2: Run Memory/Retrieval tests and confirm RED**

Run: `pnpm vitest run packages/memory/test/memory-store.test.ts packages/retrieval/test/retrieval.test.ts`

Expected: FAIL because Memory and Retrieval packages do not exist.

- [ ] **Step 3: Implement ports and deterministic test/local adapters**

```ts
export interface MemoryStore {
  put(entry: MemoryEntryV1): Promise<void>;
  get(id: string): Promise<MemoryEntryV1 | undefined>;
  list(query: MemoryQueryV1): Promise<readonly MemoryEntryV1[]>;
  delete(id: string): Promise<boolean>;
  clearScope(scope: MemoryScopeV1): Promise<number>;
}

export interface Retriever {
  retrieve(query: RetrievalQueryV1): Promise<readonly RetrievalResultV1[]>;
}
```

Token retrieval lowercases Unicode text, splits on non-letter/non-number boundaries, scores unique query-token overlap, excludes zero scores, and sorts by descending score then ascending document ID. This is a deterministic local adapter, not an embedding/RAG framework commitment.

- [ ] **Step 4: Run privacy and type gates**

Run:

```bash
pnpm install --offline
pnpm vitest run packages/memory/test/memory-store.test.ts packages/retrieval/test/retrieval.test.ts packages/agent-contracts/test/agent-contracts.test.ts
pnpm typecheck
```

Expected: Memory/Retrieval/Agent tests and typecheck pass.

- [ ] **Step 5: Commit Task 9**

```bash
git add package.json pnpm-lock.yaml packages/memory packages/retrieval
git commit -m "feat: define Memory and retrieval ports"
```

---

### Task 10: TaskCoordinator and Utility Process Integration

**Files:**
- Create: `packages/application/src/task-coordinator.ts`
- Create: `packages/application/test/task-coordinator.test.ts`
- Modify: `packages/application/src/index.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/main/electron-utility-child.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/test/utility-runtime.test.ts`
- Modify: `apps/desktop/test/electron-utility-child.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Modify: `tests/e2e/app-launch.electron.spec.ts`
- Modify: `apps/desktop/package.json`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Consumes: Application-owned `PipelineExecutionPort`, `TaskStore`, `EventJournalPort`, and `TaskEventPublisherPort`, `PipelineRequestV1`, and the M1 supervised Utility transport. The Utility composition root adapts concrete Pipeline registry/runner and persistence implementations to those ports.
- Produces: `TaskCoordinator.start/cancel/resume`, `PipelineExecutionOutcome`, observer-driven events/trace, typed Utility task execution, persist-before-publish state/events, and interruption recovery.

- [ ] **Step 1: Write failing coordinator and transport tests**

Assert that start looks up exactly `{pipeline_id,pipeline_version}`, rejects duplicate active task IDs, persists `running` before execution, appends every ordered Pipeline/Trace record before publishing it, maps the returned execution outcome to one terminal status, cancel signals only that task, resume requires an `interrupted/failed` persisted run and valid checkpoint, and startup marks all unconfirmed running tasks `interrupted`.

Preload/Main tests must prove the public API accepts one `PipelineRequestV1`, Preload wraps it exactly once in the existing `{ schema_version: 1, input: request }` IPC envelope, Main unwraps exactly once and forwards the unchanged request, and malformed/nested variants cause no Utility call. Utility tests must assert malformed requests cause no coordinator call; async infrastructure failures become sanitized task `failed` events; runtime disposal cancels active work and owns no listener afterward. Main child tests require a normalized absolute user-data root argument and reject traversal/NUL.

- [ ] **Step 2: Run coordinator/Desktop tests and confirm RED**

Run:

```bash
pnpm vitest run packages/application/test/task-coordinator.test.ts packages/contracts/test/ipc.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/electron-utility-child.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/renderer-app.test.tsx
```

Expected: FAIL because the coordinator is absent and task input remains opaque.

- [ ] **Step 3: Implement the coordinator and typed IPC/Utility adapter**

Use this Application API:

```ts
export interface TaskCoordinator {
  start(taskId: TaskId, request: PipelineRequestV1): Promise<void>;
  cancel(taskId: TaskId): Promise<void>;
  resume(taskId: TaskId): Promise<void>;
  interruptAll(): Promise<readonly TaskId[]>;
}

export type PipelineExecutionOutcome =
  | { status: "completed"; output: JsonValue }
  | { status: "cancelled"; error: OnePixErrorRecord }
  | { status: "failed"; error: OnePixErrorRecord };

export interface PipelineExecutionObserver {
  onEvent(payload: TaskEventPayloadV1): Promise<void>;
}

export interface TaskEventPublisherPort {
  publish(record: TaskEventRecordV1): Promise<void>;
}

export interface PipelineExecutionPort {
  start(
    taskId: TaskId,
    request: PipelineRequestV1,
    observer: PipelineExecutionObserver,
  ): Promise<PipelineExecutionOutcome>;
  cancel(taskId: TaskId): Promise<void>;
  resume(taskId: TaskId, observer: PipelineExecutionObserver): Promise<PipelineExecutionOutcome>;
}
```

Main continues generating task IDs and checking sender/Utility readiness. Renderer sends:

```ts
await api.task.start({
  input: { files: capturedFiles },
  pipeline_id: "asset-based",
  pipeline_version: "1.0.0",
  schema_version: 1,
});
```

`TaskCoordinator` imports only Domain and Application-owned ports. It creates an observer whose `onEvent(payload)` first awaits `EventJournalPort.append()` to allocate and return the persisted record, then awaits `TaskEventPublisherPort.publish(record)`; this gives new processes the correct next sequence without checkpoint coupling. It persists terminal run state from `PipelineExecutionOutcome` after execution settles. Unexpected adapter exceptions are sanitized into one failed outcome and payload, while normal failed/cancelled runs are returned outcomes rather than invisible rejected promises. A Utility-side adapter imports `@onepix/pipelines` and `@onepix/persistence`, then supplies concrete execution/task-store/journal ports to the coordinator. No Asset-based implementation is faked in M2. The production registry is initially empty; a user start therefore produces a persisted/sanitized `PIPELINE_NOT_FOUND` task event until M6 registers the real pipeline. Utility receives only a validated user-data root from Main, builds stores under `userData/onepix/tasks`, and never accepts a filesystem root from Renderer or Agent input.

Keep the transport layers exact: `api.task.start()` accepts the inner `PipelineRequestV1`; `apps/desktop/src/preload/api.ts` validates and wraps it once as the existing schema-v1 IPC request; `apps/desktop/src/main/ipc-handlers.ts` validates the outer envelope and forwards only `request.input`; the Utility command carries that value in its own `input` field and validates it as `PipelineRequestV1`. Never wrap an already wrapped task-start request.

- [ ] **Step 4: Run full M1/M2 integration gates**

Run:

```bash
pnpm install --offline --frozen-lockfile
pnpm electron:install
pnpm check
pnpm build
pnpm test:renderer-layout
pnpm test:e2e
```

Expected: all default tests, layout tests, three real Electron E2E tests, typecheck, and four-entry build pass. Existing hostile navigation, secret persistence, and Utility crash recovery behavior remains unchanged.

- [ ] **Step 5: Commit Task 10**

```bash
git add package.json pnpm-lock.yaml packages/application packages/contracts apps/desktop tests/e2e/app-launch.electron.spec.ts
git commit -m "feat: run typed tasks in the Utility process"
```

---

### Task 11: M0 Golden Round-trip, Dependency Boundaries, Coverage, and M2 Gate

**Files:**
- Create: `tests/support/semantic-comparator.ts`
- Create: `tests/unit/semantic-comparator.test.ts`
- Create: `tests/contract/m2-golden.contract.test.ts`
- Create: `tests/contract/m2-boundaries.contract.test.ts`
- Create: `vitest.m2-coverage.config.ts`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`
- Modify: `README.md`
- Modify: `docs/superpowers/plans/2026-07-11-electron-typescript-migration-program.md`

**Interfaces:**
- Consumes: all M2 packages and all eight reviewed M0 schema-v1 manifests.
- Produces: fail-closed TypeScript semantic comparison, exact M2-owned Golden round-trip evidence, import-boundary evidence, coverage gate, and M2 completion audit.

- [ ] **Step 1: Write failing comparator, Golden, and boundary tests**

Port M0 comparator invariants: mapping order ignored, list order preserved, JSON Pointer differences, booleans not numbers, and no default allowlist/tolerance/unordered path. Parse the frozen `manifest.json`, require exactly its eight reviewed scenarios, read each referenced JSON file as raw bytes, recompute SHA-256, and compare it with that scenario's indexed digest before parsing any fixture. For every verified fixture, parse and deep-compare the complete M2-owned projection:

```ts
const projection = {
  artifacts: legacyArtifactsProjectionSchema.parse(materialized.artifacts),
  metadata: legacyMetadataProjectionSchema.parse(materialized.metadata),
  progress_events: legacyProgressEventsSchema.parse(materialized.progress_events),
  storyboard: legacyStoryboardProjectionSchema.parse(materialized.storyboard),
  trace: legacyTraceProjectionSchema.parse(materialized.trace),
};
const referenceProjection = {
  artifacts: reference.artifacts,
  metadata: reference.metadata,
  progress_events: reference.progress_events,
  storyboard: reference.storyboard,
  trace: reference.trace,
};
expect(compareValue("", referenceProjection, dematerialize(projection))).toEqual([]);
```

The legacy projection adapters are test support around product schemas, not weaker replacements. The storyboard adapter accepts either the exact empty `{}` used by non-storyboard scenarios or a complete storyboard; metadata, artifact, progress, and trace adapters account only for reviewed legacy aliases/nullability while still round-tripping every field. Before product-schema parsing, the test recursively materializes normalization sentinels across all five fields as `$TASK -> task_fixture`, `$DATETIME -> 2026-07-13T12:00:00.000Z`, and `$ROOT/$TASK/... -> task_fixture/...`; after parsing it applies the inverse mapping and requires deep equality against the reference's exact five-field M2 projection. Scenario metadata (`schema_version`, `scenario_id`, `implementation`, `input`, and `media_probes`) remains covered by raw-file SHA verification, not by M2 product schemas. No product schema accepts `$ROOT`, `$TASK`, or `$DATETIME` as runtime values. A fixture changed together with its own payload still fails unless the separately indexed raw-byte digest also changes, and changing that reviewed manifest is outside M2.

The boundary test must use the TypeScript compiler API to inspect static/dynamic imports and fail when:

```text
packages/domain        imports anything except zod or its own relative files
packages/application   imports outside @onepix/domain and relative files
packages/pipelines     imports outside @onepix/domain, @onepix/application, zod, node:crypto
packages/agent-contracts imports Electron, Provider SDKs, Agent frameworks, or persistence
packages/tools/skills/memory/retrieval imports Electron, React, Provider SDKs, fs, child_process
```

Also inspect each package manifest so undeclared dependencies and framework names cannot hide behind type-only imports.

- [ ] **Step 2: Run new exit tests and confirm RED**

Run:

```bash
pnpm vitest run tests/unit/semantic-comparator.test.ts tests/contract/m2-golden.contract.test.ts tests/contract/m2-boundaries.contract.test.ts
```

Expected: FAIL because the comparator, Golden contract, and boundary scanner do not exist.

- [ ] **Step 3: Implement fail-closed comparison and coverage configuration**

Add exact `@vitest/coverage-v8` version `4.1.10` and this gate:

```ts
export default defineConfig({
  test: {
    include: ["packages/domain/test/**/*.test.ts", "packages/pipelines/test/**/*.test.ts"],
    coverage: {
      enabled: true,
      include: ["packages/domain/src/**/*.ts", "packages/pipelines/src/**/*.ts"],
      provider: "v8",
      thresholds: { branches: 85, functions: 90, lines: 90, statements: 90 },
    },
  },
});
```

The explicit source `include` patterns make untouched Domain/Pipeline files count in Vitest 4.1.10 coverage; do not use the removed/unsupported `coverage.all` option. Add scripts `test:m2` and `test:m2:coverage`. Run `pnpm install --offline` once in this implementation step to add the exact coverage package and update the lockfile intentionally. Do not add an allowlist file. If a M0 projection differs, fix the schema/adapter or stop for explicit design review.

- [ ] **Step 4: Run the complete local M2 gate**

Run:

```bash
pnpm install --offline --frozen-lockfile
pnpm electron:install
pnpm check
pnpm test:m2:coverage
pnpm build
pnpm test:renderer-layout
pnpm test:e2e
pnpm package:current
node scripts/verify-package.mjs release
node scripts/verify-package.mjs --smoke release
git diff --check
git status --short
```

Then run the preserved Python referee with the shell working directory set explicitly:

```bash
cd /Users/wangyl/Code/Pixelle-Video
uv run pytest -c ../onePix/reference/python/pytest.ini ../onePix/reference/python/tests/characterization -q
uv run ruff check ../onePix/reference/python/tests ../onePix/reference/python/scripts/characterization
```

Expected: TypeScript gates pass; Domain/Pipeline coverage meets thresholds; native current-architecture package contains no Python and smoke-launches; Python reports 182 characterization tests and Ruff clean; worktree contains only intentional tracked M2 files.

- [ ] **Step 5: Update M2 audit and commit Task 11**

Mark M2 complete only after fresh command evidence and independent final review. Record any still-external macOS arm64/Windows CI evidence separately rather than inferring it locally.

```bash
git add package.json pnpm-lock.yaml vitest.m2-coverage.config.ts tests/support tests/unit/semantic-comparator.test.ts tests/contract/m2-golden.contract.test.ts tests/contract/m2-boundaries.contract.test.ts README.md docs/superpowers/plans/2026-07-11-electron-typescript-migration-program.md
git commit -m "test: enforce the M2 deterministic-core gate"
```

---

## M2 Completion Audit

- [ ] Storyboard, Frame, Config, Progress, Task State, Artifact, Error, Pipeline Request/Event, Checkpoint, and Trace schemas are strict and versioned where persisted.
- [ ] PipelineRunner is the only execution-state owner and enforces exact eight-stage order.
- [ ] Cancellation, retry, checkpoint, resume, interruption, progress, and error mapping have focused tests.
- [ ] TaskStore, EventJournalPort/FsEventStore, ArtifactStore, TaskIndex, CheckpointStore, and ResourceResolver use bounded, atomic/append-safe, traversal-safe filesystem behavior.
- [ ] Legacy-v1 aliases/defaults and frozen serialization behavior match the M0 fixtures without mutating them.
- [ ] CreativePlan, AgentRuntimePort, Tool, Skill, Approval, Budget, MemoryStore, DocumentStore, and Retriever contracts are framework-neutral.
- [ ] Null Agent/Memory/Retrieval adapters leave deterministic mode fully functional.
- [ ] Tools wrap only Application use cases and cannot bypass PipelineRunner, task state, storage policy, approval, or budget.
- [ ] Skills are declarative data and cannot carry executable Node code.
- [ ] Agent/Tool/Memory/Trace data is recursively sanitized and contains no credentials or raw secret-bearing values.
- [ ] M2-owned M0 `metadata`, `artifacts`, `trace`, `progress_events`, and `storyboard` projections round-trip exactly, and every raw fixture SHA-256 matches the frozen manifest, with no committed allowlist.
- [ ] Static import and manifest tests prove no Electron, Provider SDK, storage implementation, React, or Agent-framework type leakage.
- [ ] Domain/Pipeline coverage is >= 90% lines/statements/functions and >= 85% branches.
- [ ] `pnpm check`, M2 coverage, build, Electron layout/E2E, package verifier/smoke, Python characterization, and Ruff all pass from reviewed state.
