# M7C Batch Creation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect the existing serial Batch Application use case to the desktop runtime and add one compact, cancellable Batch workflow to Quick Create.

**Architecture:** Renderer submits one bounded Batch input through typed Preload and Main IPC. Main allocates all opaque IDs, while Utility exclusively runs `createBatchUseCase` over the existing task coordinator, persists one atomic summary, indexes each terminal child for History, and emits path-free activity snapshots.

**Tech Stack:** TypeScript 5.9, Zod 4, Electron 40, React 19, Vitest 4, Playwright 1.58, pnpm 10.

## Global Constraints

- Preserve `batch.create@1.0.0`: 1-100 ordered topics, strict serial execution, continue after item failure, and no child admission after cancellation.
- Accept at most 10,000 Unicode code points per desktop topic and 100,000 across all topics; title prefix remains at most 200 code points.
- Main allocates Batch and child Task IDs; Renderer cannot choose or receive unused child IDs.
- Renderer activity contains no child output, Provider payload, credential, raw event journal, absolute path, or local file capability.
- Permit at most one active Batch in Utility and no Batch resume in M7C.
- Add Batch as the sixth Quick Create source without a new route, modal, page, nested card stack, or secondary window.
- Keep `pnpm-workspace.yaml` `allowBuilds` exactly `electron`, `electron-winstaller`, and `esbuild`.
- Use local focused verification while implementing; do not dispatch GitHub Actions during M7C.
- Run the production Electron flow and candidate-bound M7C check once after local implementation is complete.

---

## File Map

- `packages/contracts/src/batch.ts`: strict desktop Batch input and activity projection.
- `packages/contracts/src/ipc.ts`: three Renderer-facing Batch channels.
- `packages/contracts/src/utility.ts`: two Batch commands and two Utility events.
- `packages/application/src/batch/contracts.ts`: observer port and progress payload types.
- `packages/application/src/batch/create-batch.ts`: contained progress notifications at semantic transition points.
- `packages/persistence/src/batch-summary-store.ts`: guarded atomic `batch.json` persistence.
- `apps/desktop/src/utility/batch/service.ts`: seeded IDs, Standard child normalization, coordinator adapter, History indexing.
- `apps/desktop/src/utility/runtime.ts`: one active Batch controller and ordered event publication.
- `apps/desktop/src/main/ipc-handlers.ts`: trusted sender ownership, subscription queue, command dispatch, terminal filtering.
- `apps/desktop/src/preload/api.ts`: validated Batch API and safe subscription lifecycle.
- `apps/desktop/src/renderer/src/features/tasks/batch-create-request.ts`: line parsing and immutable input construction.
- `apps/desktop/src/renderer/src/features/tasks/BatchCreateForm.tsx`: compact Batch form.
- `apps/desktop/src/renderer/src/features/tasks/BatchActivity.tsx`: flat bounded progress surface.
- `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`: mutual exclusion with single-task workflows.
- `apps/desktop/src/renderer/src/app.css`: responsive Batch geometry.
- `tests/e2e/batch-create.electron.spec.ts`: production desktop proof.
- `scripts/m7c/check.mjs`, `scripts/run-m7c-check.mjs`, and `scripts/run-m7c-production-scan.mjs`: candidate-bound local completion evidence.

---

### Task 1: Freeze Desktop Batch Contracts

**Files:**
- Create: `packages/contracts/src/batch.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/utility.ts`
- Test: `packages/contracts/test/ipc.test.ts`
- Test: `packages/contracts/test/utility.test.ts`
- Create: `tests/contract/m7c-batch-contracts.contract.test.ts`

**Interfaces:**
- Consumes: `taskIdSchema`, `onePixErrorRecordSchema`, and existing IPC/Utility envelopes.
- Produces: `desktopBatchCreateInputSchema`, `DesktopBatchCreateInputV1`, `batchActivitySchema`, `BatchActivityV1`, `batch.start`, `batch.cancel`, `batch.subscribe`, `batch.event`, and `batch.failed`.

- [ ] **Step 1: Write failing schema and compatibility tests**

Add tests that require:

```ts
const input = desktopBatchCreateInputSchema.parse({
  configuration: {
    n_scenes: 3,
    narration_max_words: 24,
    narration_min_words: 8,
    visual: { max_prompt_words: 60, min_prompt_words: 30 },
  },
  schema_version: 1,
  title_prefix: "Series",
  topics: ["first", "second"],
});
expect(batchCreateInputSchema.parse(input)).toEqual(input);
```

Reject blank topics, 101 topics, a 10,001-code-point topic, aggregate topic
content over 100,000 code points, reversed narration/prompt bounds, unknown
keys, child ID count mismatch, duplicate IDs, and a child ID equal to the Batch
ID. Require activity items to preserve indexes, sum to the declared total, and
contain at most one `running` item.

- [ ] **Step 2: Run tests and record the expected red state**

Run:

```bash
pnpm exec vitest run packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts tests/contract/m7c-batch-contracts.contract.test.ts
```

Expected: FAIL because Batch schemas and channels are not exported.

- [ ] **Step 3: Implement strict transport and activity schemas**

Define these public shapes in `packages/contracts/src/batch.ts`:

```ts
export const desktopBatchCreateInputSchema = z.object({
  configuration: desktopBatchGenerateConfigurationSchema,
  schema_version: z.literal(1),
  title_prefix: boundedNonBlankText(200).optional(),
  topics: z.array(boundedNonBlankText(10_000)).min(1).max(100),
}).strict().superRefine(refineAggregateTopicBudget);

export const batchActivityItemSchema = z.discriminatedUnion("status", [
  pendingBatchItemSchema,
  runningBatchItemSchema,
  succeededBatchItemSchema,
  failedBatchItemSchema,
  cancelledBatchItemSchema,
  notStartedBatchItemSchema,
]);

export const batchActivitySchema = z.object({
  active_index: z.number().int().min(0).max(99).nullable(),
  batch_id: taskIdSchema,
  completed: z.number().int().min(0).max(100),
  error: onePixErrorRecordSchema.optional(),
  items: z.array(batchActivityItemSchema).min(1).max(100),
  phase: z.enum(["running", "cancelling", "completed", "cancelled", "failed"]),
  schema_version: z.literal(1),
  total: z.number().int().min(1).max(100),
}).strict().superRefine(refineBatchActivity);
```

Add IPC channel constants `batchStart`, `batchCancel`, and `batchSubscribe`.
Add Utility commands whose `batch.start` refinement requires exactly one child
ID per topic and global ID uniqueness. Add Utility events where
`batch.event.activity.batch_id` and `batch.failed.activity.batch_id` must equal
the envelope Batch ID; `batch.failed` accepts only `phase: "failed"`.

- [ ] **Step 4: Run focused tests and typecheck**

Run:

```bash
pnpm exec vitest run packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts tests/contract/m7c-batch-contracts.contract.test.ts
pnpm typecheck
```

Expected: all focused tests and typecheck PASS.

- [ ] **Step 5: Commit the contract boundary**

```bash
git add packages/contracts/src packages/contracts/test tests/contract/m7c-batch-contracts.contract.test.ts
git commit -m "feat: define desktop batch contracts"
```

---

### Task 2: Add Contained Application Progress Observation

**Files:**
- Modify: `packages/application/src/batch/contracts.ts`
- Modify: `packages/application/src/batch/create-batch.ts`
- Modify: `packages/application/src/batch/index.ts`
- Test: `packages/application/test/batch-create.test.ts`

**Interfaces:**
- Consumes: existing `BatchItemV1` and `BatchCreateOutputV1` semantic results.
- Produces: optional `BatchExecutionObserver` dependency with `itemStarted`, `itemSettled`, and `summaryReady` notifications.

- [ ] **Step 1: Write failing observer-order and containment tests**

Require the sequence below for two successful children:

```ts
expect(progress).toEqual([
  ["started", 0, "task_first"],
  ["settled", 0, "succeeded"],
  ["started", 1, "task_second"],
  ["settled", 1, "succeeded"],
  ["summary", 2],
]);
```

Also require a throwing observer to leave child order, final output, summary
persistence, and cancellation behavior unchanged. Verify `summaryReady` runs
after all `not_started` items are appended but before summary persistence, so a
storage failure still has one complete path-free progress snapshot.

- [ ] **Step 2: Run the Application Batch test and record the red state**

Run:

```bash
pnpm exec vitest run packages/application/test/batch-create.test.ts
```

Expected: FAIL because `BatchExecutionObserver` is absent.

- [ ] **Step 3: Add the optional synchronous observer**

Use this exact port:

```ts
export interface BatchExecutionObserver {
  itemStarted(value: {
    readonly index: number;
    readonly task_id: TaskId;
  }): void;
  itemSettled(value: BatchItemV1): void;
  summaryReady(value: BatchCreateOutputV1): void;
}
```

Add `observer?: BatchExecutionObserver` to
`CreateBatchUseCaseDependencies`. Call a `notify(() => ...)` helper that wraps
each notification in `try/catch`. Emit start immediately before `child.run`,
settled immediately after the normalized item is pushed, and summary after
`parseOutput` but before `summaries.save`.

- [ ] **Step 4: Run Batch tests and Application boundary tests**

Run:

```bash
pnpm exec vitest run packages/application/test/batch-create.test.ts tests/contract/m4-boundaries.contract.test.ts
pnpm typecheck
```

Expected: all tests and typecheck PASS; `@onepix/application` gains no new
dependency.

- [ ] **Step 5: Commit the observer seam**

```bash
git add packages/application/src/batch packages/application/test/batch-create.test.ts
git commit -m "feat: observe serial batch progress"
```

---

### Task 3: Persist Atomic Batch Summaries

**Files:**
- Create: `packages/persistence/src/batch-summary-store.ts`
- Modify: `packages/persistence/src/index.ts`
- Create: `packages/persistence/test/batch-summary-store.test.ts`

**Interfaces:**
- Consumes: `BatchSummaryStore` and `BatchCreateOutputV1` from `@onepix/application/batch`.
- Produces: `new FsBatchSummaryStore(batchesRoot).save(batchId, result): Promise<void>`.

- [ ] **Step 1: Write failing persistence security tests**

Test a valid save at `<root>/<batch_id>/batch.json`, JSON round-trip through
`batchCreateOutputSchema`, file mode `0600`, atomic replacement, repeated save,
invalid Batch ID rejection, mismatched result Batch ID rejection, oversized
JSON rejection, symlinked root/Batch directory/file rejection, and redacted
`StorageFailure` without leaking candidate paths.

- [ ] **Step 2: Run the persistence test and record the red state**

Run:

```bash
pnpm exec vitest run packages/persistence/test/batch-summary-store.test.ts
```

Expected: FAIL because `FsBatchSummaryStore` is not exported.

- [ ] **Step 3: Implement the guarded store**

Implement:

```ts
export class FsBatchSummaryStore implements BatchSummaryStore {
  readonly #batchesRoot: string;

  constructor(batchesRoot: string) {
    this.#batchesRoot = validateTasksRoot(batchesRoot);
  }

  async save(batchId: TaskId, value: BatchCreateOutputV1): Promise<void> {
    try {
      const parsedId = validateTaskId(batchId);
      const parsed = batchCreateOutputSchema.parse(value);
      if (parsed.batch_id !== parsedId) throw new StorageFailure();
      const directory = await ensureTaskDirectory(this.#batchesRoot, parsedId);
      await writeAtomicJson(directory.path, "batch.json", parsed, directory.identity);
    } catch (error) {
      throw asStorageFailure(error);
    }
  }
}
```

Reuse the existing guarded primitives; do not add direct unguarded filesystem
writes.

- [ ] **Step 4: Run persistence and boundary verification**

Run:

```bash
pnpm exec vitest run packages/persistence/test/batch-summary-store.test.ts tests/contract/m2-boundaries.contract.test.ts
pnpm typecheck
```

Expected: all tests and typecheck PASS.

- [ ] **Step 5: Commit Batch persistence**

```bash
git add packages/persistence/src packages/persistence/test/batch-summary-store.test.ts
git commit -m "feat: persist atomic batch summaries"
```

---

### Task 4: Adapt Batch Children To The Task Coordinator

**Files:**
- Create: `apps/desktop/src/utility/batch/service.ts`
- Create: `apps/desktop/test/utility-batch-service.test.ts`

**Interfaces:**
- Consumes: `createBatchUseCase`, `TaskCoordinator`, `TaskStore`, a narrow guarded History run-index port, a validated default `TemplateBundleRef`, and `FsBatchSummaryStore` through the `BatchSummaryStore` port.
- Produces: `UtilityBatchService.execute(request, signal, observer): Promise<BatchCreateOutputV1>`; child cancellation remains delegated through the existing coordinator-backed `BatchChildExecutionPort`.

- [ ] **Step 1: Write failing service adapter tests**

Use a recording coordinator/store/index to prove:

- seeded IDs are consumed as Batch ID then child IDs and cannot underflow;
- each child becomes a normalized `standard@1.0.0` generate request;
- default template, local speech, FPS 30, execution concurrency 1, and disabled
  BGM are applied;
- coordinator calls never overlap;
- completed, failed, and cancelled `TaskRunV1` values map to correct child
  outcomes;
- successful summary output is exactly `{ task_id }`;
- terminal runs are indexed before the next child starts;
- malformed/non-terminal/missing runs become redacted item failures;
- cancel delegates only to the active child;
- one child failure does not stop a later child.

- [ ] **Step 2: Run the service test and record the red state**

Run:

```bash
pnpm exec vitest run apps/desktop/test/utility-batch-service.test.ts
```

Expected: FAIL because the Utility Batch service does not exist.

- [ ] **Step 3: Implement the service over the existing use case**

Define:

```ts
export interface UtilityBatchExecutionRequest {
  readonly batchId: TaskId;
  readonly childTaskIds: readonly TaskId[];
  readonly input: BatchCreateInputV1;
}

export interface UtilityBatchProgressObserver {
  itemStarted(index: number, taskId: TaskId): void;
  itemSettled(item: BatchItemV1): void;
  summaryReady(result: BatchCreateOutputV1): void;
}

export interface UtilityBatchService {
  execute(
    request: UtilityBatchExecutionRequest,
    signal: AbortSignal,
    observer: UtilityBatchProgressObserver,
  ): Promise<BatchCreateOutputV1>;
}

export interface UtilityBatchRunIndex {
  put(run: TaskRunV1): Promise<void>;
}
```

The seeded source must expose exactly `[batchId, ...childTaskIds]`. The child
adapter calls `createStandardInput`, wraps it with `pipelineRequestSchema`,
awaits `coordinator.start`, loads the terminal run, calls `runIndex.put`, and
maps only validated status/error fields.

- [ ] **Step 4: Run service, Application Batch, and type verification**

Run:

```bash
pnpm exec vitest run apps/desktop/test/utility-batch-service.test.ts packages/application/test/batch-create.test.ts
pnpm typecheck
```

Expected: all tests and typecheck PASS.

- [ ] **Step 5: Commit the Utility adapter**

```bash
git add apps/desktop/src/utility/batch/service.ts apps/desktop/test/utility-batch-service.test.ts
git commit -m "feat: adapt batch tasks to utility"
```

---

### Task 5: Own Batch Lifecycle In Utility Runtime

**Files:**
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `apps/desktop/test/utility-runtime.test.ts`
- Test: `apps/desktop/test/electron-utility-child.test.ts`

**Interfaces:**
- Consumes: `UtilityBatchService` from Task 4 and Batch Utility contracts from Task 1.
- Produces: one active Batch controller, ordered `batch.event` snapshots, terminal `batch.failed`, and assembly under `<userData>/onepix/batches`.

- [ ] **Step 1: Write failing runtime lifecycle tests**

Require exact activity order for start, first item start/settle, later failure,
later success, and final summary. Verify a second concurrent Batch is rejected
without invoking the service, cancel changes the next snapshot to
`cancelling`, repeated cancel is idempotent, dispose aborts the controller,
late callbacks are ignored, malformed commands yield only fixed
`INVALID_COMMAND`, and summary storage failure emits one failed terminal
snapshot with no output/path leakage.

- [ ] **Step 2: Run Utility runtime tests and record the red state**

Run:

```bash
pnpm exec vitest run apps/desktop/test/utility-runtime.test.ts apps/desktop/test/electron-utility-child.test.ts
```

Expected: FAIL because `batch.start` and `batch.cancel` are unhandled.

- [ ] **Step 3: Implement one active Batch state machine**

Add this option:

```ts
export interface UtilityRuntimeOptions {
  readonly batchService?: UtilityBatchService;
  // existing options remain unchanged
}
```

Maintain one state with Batch ID, controller, item snapshots, phase, and a
monotonic generation. Build every outgoing activity with
`batchActivitySchema.parse`; derive terminal `completed` versus `cancelled`
from the validated summary. On failure use a fixed normalized
`OnePixErrorRecord`; never attach the thrown value.

In `apps/desktop/src/utility/index.ts`, create:

```ts
const batchesRoot = join(userDataRoot, "onepix", "batches");
const batchService = createUtilityBatchService({
  coordinator,
  defaultTemplate,
  runIndex: {
    put: (run) => historyRepository.putDerivedRun(run),
  },
  summaries: new FsBatchSummaryStore(batchesRoot),
  taskStore,
});
```

Select `defaultTemplate` as the first non-hidden entry from the Utility catalog
in its deterministic listed order; fail Utility startup if none exists.

- [ ] **Step 4: Run Utility tests, build, and typecheck**

Run:

```bash
pnpm exec vitest run apps/desktop/test/utility-runtime.test.ts apps/desktop/test/electron-utility-child.test.ts apps/desktop/test/utility-batch-service.test.ts
pnpm --filter @onepix/desktop build
pnpm typecheck
```

Expected: all tests, desktop build, and typecheck PASS.

- [ ] **Step 5: Commit Utility lifecycle integration**

```bash
git add apps/desktop/src/utility apps/desktop/test/utility-runtime.test.ts apps/desktop/test/electron-utility-child.test.ts
git commit -m "feat: run one utility batch lane"
```

---

### Task 6: Broker Trusted Batch IPC In Main

**Files:**
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `tests/contract/ipc.contract.test.ts`

**Interfaces:**
- Consumes: Batch IPC/Utility contracts and `nextTaskId()`.
- Produces: trusted `batch.start`, `batch.cancel`, and `batch.subscribe` dispatch plus per-sender queued event ownership.

- [ ] **Step 1: Write failing Main ownership and projection tests**

Require Main to allocate one Batch ID plus exactly one child ID per topic,
install ownership before Utility dispatch, return only Batch ID, queue events
until subscribe acknowledgement, serialize delivery, reject untrusted senders,
drop wrong Batch IDs and malformed activities, suppress duplicate/post-terminal
events, revoke delivery on navigation/destruction, and retain background Batch
execution after revocation. Verify neither commands returned to Renderer nor
events contain unused child IDs, child output, or paths.

Simulate `health.ready` while a Batch remains active and require one synthetic
terminal `TASK_INTERRUPTED` failed activity, ownership release, and no stale
post-restart delivery.

- [ ] **Step 2: Run Main IPC tests and record the red state**

Run:

```bash
pnpm exec vitest run apps/desktop/test/ipc-handlers.test.ts tests/contract/ipc.contract.test.ts
```

Expected: FAIL because Batch routes and sender state are absent.

- [ ] **Step 3: Implement Batch sender ownership**

Extend `SenderEntry` with:

```ts
readonly batches: Set<string>;
readonly pendingBatchEvents: Map<string, unknown[]>;
readonly readyBatches: Set<string>;
```

Add bounded queue size 64 and per-Batch Promise queues. `batch.start` validates
Utility readiness, allocates distinct IDs, claims the initiating sender,
auto-subscribes before dispatch, and rolls back ownership if dispatch throws.
`batch.cancel` requires the calling live entry to own the Batch. A terminal
activity releases delivery ownership only after it is sent or queued.

Track whether an initial `health.ready` has been seen. On every later
`health.ready`, terminate all still-owned batches with fixed
`TASK_INTERRUPTED` activity before accepting their stale Utility events.

- [ ] **Step 4: Run Main, contract, and type verification**

Run:

```bash
pnpm exec vitest run apps/desktop/test/ipc-handlers.test.ts tests/contract/ipc.contract.test.ts packages/contracts/test/ipc.test.ts
pnpm typecheck
```

Expected: all tests and typecheck PASS.

- [ ] **Step 5: Commit Main Batch IPC**

```bash
git add apps/desktop/src/main/ipc-handlers.ts apps/desktop/test/ipc-handlers.test.ts tests/contract/ipc.contract.test.ts
git commit -m "feat: broker trusted batch ipc"
```

---

### Task 7: Expose A Safe Preload Batch API

**Files:**
- Modify: `apps/desktop/src/preload/api.ts`
- Test: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: `batch.start`, `batch.cancel`, `batch.subscribe`, and `BatchActivityV1`.
- Produces: `window.onePix.batch.start`, `.cancel`, and `.subscribe`.

- [ ] **Step 1: Write failing handshake and listener-containment tests**

Mirror task subscription tests while proving Batch listeners are isolated by
Batch ID, events queue before acknowledgement, duplicate listener ownership
uses one port listener, disposal is idempotent, malformed/wrong-ID events are
dropped, synchronous throws are contained, hostile thenables are observed at
most once, and failed acknowledgement deactivates the subscription.

- [ ] **Step 2: Run Preload tests and record the red state**

Run:

```bash
pnpm exec vitest run apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because `OnePixApi.batch` is absent.

- [ ] **Step 3: Implement a generic validated subscription core**

Extract the current task-only lifecycle into a private generic helper with
these semantics:

```ts
createSubscriptionRegistry<Id extends string, Event>(options: {
  channel: IpcChannel;
  eventFromEnvelope(value: unknown): { id: Id; event: Event } | undefined;
  requestFor(id: Id): unknown;
}): (id: Id, listener: (event: Event) => void) => () => void
```

Keep the existing Task API behavior byte-for-byte equivalent, then register a
Batch instance and expose:

```ts
batch: Object.freeze({
  start: (input) => invoke(ipcChannels.batchStart, { input }),
  cancel: (batchId) => invoke(ipcChannels.batchCancel, { batch_id: batchId }),
  subscribe: subscribeBatch,
})
```

- [ ] **Step 4: Run Preload, task regression, and type verification**

Run:

```bash
pnpm exec vitest run apps/desktop/test/preload-api.test.ts apps/desktop/test/renderer-root.test.ts
pnpm typecheck
```

Expected: all tests and typecheck PASS.

- [ ] **Step 5: Commit the Preload API**

```bash
git add apps/desktop/src/preload/api.ts apps/desktop/test/preload-api.test.ts
git commit -m "feat: expose safe batch preload api"
```

---

### Task 8: Build The Compact Batch Workbench

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/batch-create-request.ts`
- Create: `apps/desktop/src/renderer/src/features/tasks/BatchCreateForm.tsx`
- Create: `apps/desktop/src/renderer/src/features/tasks/BatchActivity.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer-app.test.tsx`
- Test: `apps/desktop/test/renderer-layout-runtime.test.ts`

**Interfaces:**
- Consumes: `window.onePix.batch`, workflow catalog entries, and `BatchActivityV1`.
- Produces: sixth `Batch` source, immutable submitted input, flat progress rows, and one cancel action.

- [ ] **Step 1: Write failing request-builder and Renderer workflow tests**

Require line parsing to trim lines, drop blanks, preserve non-blank order,
enforce all contract budgets, and freeze the returned topic/configuration
graph. Require the form to retain user input after a validation error, reject
stale workflow catalog selections, disable source switching while active,
subscribe after start, cancel on command, dispose exactly once, ignore stale
events after a new generation, and render one row per submitted topic without
nested cards or child output.

- [ ] **Step 2: Run Renderer tests and record the red state**

Run:

```bash
pnpm exec vitest run apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts
```

Expected: FAIL because Batch UI modules and source selection are absent.

- [ ] **Step 3: Implement immutable request construction**

Export:

```ts
export interface BatchCreateDraft {
  readonly narrationMaxWords: number;
  readonly narrationMinWords: number;
  readonly nScenes: number;
  readonly text: string;
  readonly titlePrefix: string;
  readonly visual: DesktopBatchCreateInputV1["configuration"]["visual"];
}

export function createBatchInput(
  draft: BatchCreateDraft,
): DesktopBatchCreateInputV1;
```

Build and parse with `desktopBatchCreateInputSchema`, then recursively freeze
the result. Never use the textarea text as an event payload.

- [ ] **Step 4: Implement the form, activity surface, and workspace ownership**

Add a `ListVideo` Lucide icon button to the source segmented control. Use a
single textarea, title prefix, scenes, narration bounds, visual selector, and
Advanced prompt bounds. `BatchActivity` renders aggregate text, a native
`progress` element, one scrollable row list, status icons/text, and one cancel
button. Reuse the workspace generation/disposal discipline, but keep Batch and
single-task owners as distinct tagged unions so their control APIs cannot be
mixed.

CSS must use stable tracks and bounded scrolling:

```css
.batch-progress-list {
  display: grid;
  max-height: 20rem;
  overflow: auto;
}

.batch-progress-row {
  display: grid;
  grid-template-columns: 2.25rem minmax(0, 1fr) auto;
  min-height: 2.5rem;
}
```

At narrow widths collapse the row to two tracks while preserving topic and
status visibility. Do not add viewport-scaled font sizes or decorative cards.

- [ ] **Step 5: Run Renderer, build, and type verification**

Run:

```bash
pnpm exec vitest run apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts apps/desktop/test/preload-api.test.ts
pnpm --filter @onepix/desktop build
pnpm typecheck
```

Expected: all tests, desktop build, and typecheck PASS.

- [ ] **Step 6: Commit the Batch workbench**

```bash
git add apps/desktop/src/renderer apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts
git commit -m "feat: add compact batch workbench"
```

---

### Task 9: Prove The Production Electron Batch Flow

**Files:**
- Create: `tests/e2e/batch-create.electron.spec.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/test/renderer-layout.electron.spec.ts`
- Modify: `apps/desktop/test/fixtures/renderer-layout-main.tsx`

**Interfaces:**
- Consumes: fully assembled M7C production paths.
- Produces: deterministic end-to-end proof for success, middle failure with later success, cancellation, History visibility, and four viewport geometries.

- [ ] **Step 1: Write the failing production Electron specification**

Launch the built application with the existing packaged-like fixture mode and
a test-only `ONEPIX_M7C_FIXTURE_BATCH_FAILURE_INDEX=1` setting. Submit three
topics and assert exact visible order: succeeded, failed, succeeded. Assert
there is never more than one running row, aggregate counts are exact, all three
started Task IDs appear in History after refresh, and only one BrowserWindow is
visible.

Start a second slow three-topic Batch, cancel while index 0 is running, and
assert item 0 is cancelled, items 1-2 are `not_started`, no additional child
task directories are created, and the terminal activity is unique. Scan
Renderer-visible text and diagnostics for absolute paths, fixture secrets,
raw output, unhandled rejections, and duplicate terminal events.

- [ ] **Step 2: Run the E2E spec and record the red state**

Run:

```bash
pnpm --filter @onepix/desktop build
pnpm exec playwright test tests/e2e/batch-create.electron.spec.ts --workers=1
```

Expected: FAIL until the test-only deterministic failure/slow fixture hook is
connected.

- [ ] **Step 3: Add a production-guarded fixture hook**

Parse the fixture variables only when all existing unpackaged fixture guards
are active. The Utility Batch child adapter receives an optional fixture policy
that can return one fixed `WORKFLOW_FAILED` outcome for the configured index or
delay index 0 until cancellation. Reject malformed indexes and ignore both
variables in packaged mode. The default production service has no topic-marker
or environment-dependent behavior.

- [ ] **Step 4: Extend responsive layout proof**

Add Batch fixture state to the existing layout harness and assert at 320, 390,
1280, and 3840 CSS pixels:

- no horizontal document overflow;
- source controls and create/cancel commands remain visible;
- topic and status text stay inside each row;
- progress rows do not overlap the following History band;
- the flat list scrolls internally when 100 items are rendered.

- [ ] **Step 5: Run production E2E and responsive layout once**

Run:

```bash
pnpm --filter @onepix/desktop build
pnpm exec playwright test tests/e2e/batch-create.electron.spec.ts --workers=1
pnpm exec playwright test apps/desktop/test/renderer-layout.electron.spec.ts --workers=1
```

Expected: Batch E2E PASS and all responsive Batch geometries PASS.

- [ ] **Step 6: Commit production proof**

```bash
git add tests/e2e/batch-create.electron.spec.ts apps/desktop/src/utility/index.ts apps/desktop/test/renderer-layout.electron.spec.ts apps/desktop/test/fixtures/renderer-layout-main.tsx
git commit -m "test: prove production batch workflow"
```

---

### Task 10: Bind M7C Local Completion Evidence

**Files:**
- Create: `scripts/m7c/check.mjs`
- Create: `scripts/run-m7c-check.mjs`
- Create: `scripts/run-m7c-production-scan.mjs`
- Create: `tests/contract/m7c-check-runner.test.ts`
- Create: `docs/migration/m7c-completion-audit.md`
- Modify: `package.json`

**Interfaces:**
- Consumes: clean M7C candidate HEAD and all focused M7C verification commands.
- Produces: `pnpm m7c:check`, `pnpm m7c:scan`, and mode-`0600` candidate-bound local evidence under `test-results/m7c/<commit>/local/check.json`.

- [ ] **Step 1: Write failing runner and production-scan tests**

Require the runner to reject a dirty or malformed candidate, use `spawn` with
`shell: false`, stop at the first failed phase, write evidence atomically with
mode `0600`, bind evidence to exact HEAD, and emit only
`M7C_CHECK_LOCAL_PASS phases=7` after all seven phases pass.

Require the production scan to reject Renderer Batch orchestration loops,
non-Utility `createBatchUseCase` production ownership, more or fewer than three
Preload Batch methods, missing packaged fixture guards, path/output fields in
activity contracts, legacy source implementation production dependencies, and any `allowBuilds`
entry outside `electron`, `electron-winstaller`, and `esbuild`.

- [ ] **Step 2: Run runner tests and record the red state**

Run:

```bash
pnpm exec vitest run tests/contract/m7c-check-runner.test.ts
```

Expected: FAIL because M7C check scripts are absent.

- [ ] **Step 3: Implement the seven local phases**

Use this exact phase order:

```ts
[
  "formatting",
  "typecheck",
  "focused-vitest",
  "build",
  "electron-e2e",
  "responsive-layout",
  "production-scan",
]
```

`focused-vitest` includes all tests changed in Tasks 1-8 plus M4 Batch
regressions and M7B History integration. `electron-e2e` runs only the Batch and
History workbench production specs with one worker. `responsive-layout` runs
the existing layout Electron spec with one worker.

- [ ] **Step 4: Document the completion audit and remaining scope**

Record contract counts, serial/cancel/failure behavior, persistence location,
security invariants, viewport matrix, exact candidate/evidence relationship,
and that M7D localization/navigation plus consolidated M7 evidence, M8, M9,
and final three-platform CI remain pending.

- [ ] **Step 5: Run focused runner tests, scan, and typecheck**

Run:

```bash
pnpm exec vitest run tests/contract/m7c-check-runner.test.ts
pnpm m7c:scan
pnpm typecheck
```

Expected: all tests, scan, and typecheck PASS.

- [ ] **Step 6: Commit the completion gate before executing it**

```bash
git add scripts/m7c scripts/run-m7c-check.mjs scripts/run-m7c-production-scan.mjs tests/contract/m7c-check-runner.test.ts docs/migration/m7c-completion-audit.md package.json
git commit -m "test: add m7c local completion check"
```

- [ ] **Step 7: Run the candidate-bound local gate exactly once**

Run from a clean worktree:

```bash
pnpm m7c:check
```

Expected terminal line:

```text
M7C_CHECK_LOCAL_PASS phases=7
```

Verify `check.json` names the exact current commit, records `LOCAL_PASS`, marks
all seven phases `PASS`, has mode `0600`, and no Electron/Playwright process
from the run remains alive. Do not amend the candidate after evidence is
written and do not dispatch remote CI.

---

## Final Local Review

- Confirm `git status --short` is empty.
- Confirm every M7C commit is on `codex/m2-deterministic-core` and no remote
  push or GitHub Actions run was triggered.
- Confirm the M7C audit explicitly leaves M7D, M8, M9, and final consolidated
  three-platform CI open.
- Update the program plan: mark M7C complete and move only M7D to in progress.
