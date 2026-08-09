# M7A Desktop History Data Plane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a strict, path-free desktop history data plane with deterministic list/detail reads, startup index reconciliation, non-destructive legacy import, verified media grants, deterministic export, approved deletion, and one candidate-bound local gate.

**Architecture:** Utility owns history semantics and all large filesystem work through narrow persistence ports. Main validates senders and brokers native selection or destructive approval with one-use private grants; Preload exposes only fixed typed history methods; Renderer receives bounded DTOs and opaque media references. The current JSON task directory remains the fact source and `FsTaskIndex` becomes the reconciled list-order index.

**Tech Stack:** TypeScript, Zod, Electron Main/Preload/Utility, Node filesystem APIs, `yazl` streaming ZIP, Vitest, Playwright Electron, pnpm workspace.

## Global Constraints

- Design source: `docs/superpowers/specs/2026-08-04-m7a-desktop-history-data-plane-design.md`.
- Renderer receives no absolute path, raw event journal, checkpoint, Provider snapshot, credential, signed URL, or generic file capability.
- Main performs native selection and approval only; Utility performs directory walks, copies, archive writes, reconciliation, and deletion.
- List page size is `1..100`; search is at most 128 Unicode code points; task discovery is capped at 100,000 direct child directories.
- Import accepts only `metadata.json`, `storyboard.json`, `final.mp4`, and regular files below `frames/`; it never changes source files or overwrites targets.
- Export excludes events, checkpoints, Provider snapshots, credentials, temporary files, external task IDs, signed URLs, and internal grants.
- Delete accepts terminal tasks only, requires native Main approval, and revokes all task history media grants.
- History media grants expire after five minutes and bind task ID, relative path, digest, size, media type, and purpose.
- All manual behavior changes use TDD: failing test, observed failure, minimal implementation, passing focused test.
- During tasks run focused local tests only. Run the consolidated local gate once after the final clean commit.
- Do not push, invoke `gh`, dispatch a workflow, or run remote CI during M7A development.
- `pnpm-workspace.yaml` must continue allowing builds only for `electron`, `electron-winstaller`, and `esbuild`.

---

### Task 1: Renderer-safe History Contracts

**Files:**
- Create: `packages/contracts/src/history.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Create: `packages/contracts/test/history.test.ts`
- Modify: `packages/contracts/test/ipc.test.ts`

**Interfaces:**
- Consumes: Domain `taskIdSchema`, `taskStatusSchema`, `sha256Schema`, `isoDateTimeSchema`, and JSON safety schemas.
- Produces: `historyListQuerySchema`, `historyPageSchema`, `historyDetailSchema`, `historyMediaRefSchema`, `historyImportResultSchema`, `historyExportResultSchema`, `historyDeleteResultSchema`, and five fixed IPC routes.

- [ ] **Step 1: Write failing strict DTO tests**

Assert default query normalization, all sort values, total/count consistency,
safe title fallback, ordered frame indexes, exact media URL identity, import
item status counts, cancelled export/delete outcomes, no unknown keys, and
rejection of path-shaped or sensitive values.

```ts
const query = historyListQuerySchema.parse({ schema_version: 1 });
expect(query).toEqual({
  page: 1,
  page_size: 20,
  schema_version: 1,
  sort: "created_desc",
});

expect(() => historyTaskSummarySchema.parse({
  ...SUMMARY,
  title: "<selected-task-root>",
})).toThrow();
```

- [ ] **Step 2: Run contracts and observe failure**

```bash
pnpm vitest run packages/contracts/test/history.test.ts packages/contracts/test/ipc.test.ts
```

Expected: FAIL because the history module and IPC routes do not exist.

- [ ] **Step 3: Implement the history schemas and IPC surface**

Use these exact channel names:

```ts
historyList: "history:list"
historyGet: "history:get"
historyImportLegacy: "history:import-legacy"
historyExportTask: "history:export-task"
historyDeleteTask: "history:delete-task"
```

Define the public query:

```ts
export const historyListQuerySchema = z.object({
  page: z.number().int().min(1).max(1_000_000).default(1),
  page_size: z.number().int().min(1).max(100).default(20),
  pipeline_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u).optional(),
  schema_version: z.literal(1),
  search: normalizedRendererTextSchema.max(128).optional(),
  sort: z.enum([
    "created_desc",
    "created_asc",
    "updated_desc",
    "updated_asc",
  ]).default("created_desc"),
  status: taskStatusSchema.optional(),
}).strict();
```

Define `HistoryTaskSummaryV1` with task/pipeline/status/timestamps/title,
nullable `duration_seconds`, integer `frame_count`, booleans
`has_final_video`, `resumable`, `persistence_warning`, `export_available`, and
nullable sanitized `diagnostic_code`. Define `HistoryFrameSummaryV1` with exact
index ordering, narration, duration, media kind, and optional
`HistoryMediaRefV1`. Define `HistoryDetailV1` with summary, safe JSON fact
records, frames, optional final media, warnings, terminal diagnostic, and
delete/export eligibility.

Use result discriminants:

```ts
type HistoryExportResultV1 =
  | { schema_version: 1; status: "cancelled" }
  | { display_name: string; schema_version: 1; status: "exported" };

type HistoryDeleteResultV1 =
  | { schema_version: 1; status: "cancelled"; task_id: TaskId }
  | { schema_version: 1; status: "deleted"; task_id: TaskId };
```

Export every public type/schema from `packages/contracts/src/index.ts` and add
strict request/response entries to `ipcContract`.

- [ ] **Step 4: Run focused contracts and typecheck**

```bash
pnpm vitest run packages/contracts/test/history.test.ts packages/contracts/test/ipc.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 1**

```bash
git add packages/contracts
git commit -m "feat: define desktop history contracts"
```

---

### Task 2: Private Utility History Protocol

**Files:**
- Create: `packages/contracts/src/history-utility.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/test/utility.test.ts`

**Interfaces:**
- Consumes: Task 1 public history schemas plus Domain relative artifact paths and task IDs.
- Produces: strict Main-to-Utility request/event pairs and `HistoryMediaDescriptorV1`, `LegacyImportGrantV1`, `HistoryExportGrantV1`.

- [ ] **Step 1: Write failing Utility protocol tests**

Assert round trips for list/get/import/export/delete, exact response type and
request ID pairing, absolute grant path requirements on POSIX and Windows,
five-minute grant deadlines, media descriptor ownership, and sanitized failure
events. Reject relative paths, NUL, unknown fields, oversized IDs, raw errors,
and public media URLs in Utility descriptors.

```ts
expect(utilityCommandSchema.parse({
  query: { schema_version: 1 },
  request_id: "provider_request_history0001",
  schema_version: 1,
  timestamp: NOW,
  type: "history.list",
})).toMatchObject({ type: "history.list" });
```

- [ ] **Step 2: Run the Utility contract and observe failure**

```bash
pnpm vitest run packages/contracts/test/utility.test.ts
```

Expected: FAIL because history Utility variants are absent.

- [ ] **Step 3: Implement exact internal contracts**

Add command/event pairs:

```text
history.list -> history.listed | history.failed
history.get -> history.got | history.failed
history.import -> history.imported | history.failed
history.export -> history.exported | history.failed
history.delete -> history.deleted | history.failed
```

`HistoryMediaDescriptorV1` contains task ID, relative path, SHA-256, byte size,
media type, and purpose; it never contains a URL. Import/export grants contain
an absolute normalized path, random 128-bit grant ID, and `expires_at`; only
Main creates them. Failure events contain one `OnePixErrorRecord` and request
ID.

- [ ] **Step 4: Run Utility contracts and typecheck**

```bash
pnpm vitest run packages/contracts/test/utility.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add packages/contracts
git commit -m "feat: define history utility protocol"
```

---

### Task 3: Reconciled History Repository

**Files:**
- Create: `packages/persistence/src/history-repository.ts`
- Modify: `packages/persistence/src/index.ts`
- Create: `packages/persistence/test/history-repository.test.ts`
- Modify: `packages/persistence/src/legacy-history.ts`

**Interfaces:**
- Consumes: `FsTaskIndex`, guarded atomic readers, `LegacyHistoryReader`, and current task directory schemas.
- Produces: `FsHistoryRepository`, `HistoryStoredBundle`, `HistoryReconcileResult`, deterministic current/legacy discovery.

- [ ] **Step 1: Write failing repository and M0 compatibility tests**

Build temporary roots covering a valid current task, the pinned
`<removed-legacy-source>/tests/fixtures/legacy-history/v1` metadata/storyboard, a
missing index, a corrupt index, an invalid task directory, a symlink, duplicate
task IDs, mixed timestamps, and 100,001 child entries through a fake directory
port. Assert exact reconciliation counts, sorted runs, no source mutation, and
M0-compatible migrated width/height/workflow fields.

```ts
const result = await repository.reconcile(SIGNAL);
expect(result).toEqual({
  indexed: 2,
  legacy_derived: 1,
  repaired_index: true,
  schema_version: 1,
  skipped_invalid: 1,
});
expect((await repository.listRuns()).map(({ task_id }) => task_id)).toEqual([
  NEWEST_TASK,
  LEGACY_TASK,
]);
```

- [ ] **Step 2: Run the repository test and observe failure**

```bash
pnpm vitest run packages/persistence/test/history-repository.test.ts
```

Expected: FAIL because `FsHistoryRepository` is absent.

- [ ] **Step 3: Implement guarded reconciliation and bundle reads**

Expose:

```ts
export interface HistoryStoredBundle {
  readonly artifacts: readonly ArtifactRecord[];
  readonly events: readonly TaskEventRecordV1[];
  readonly metadata: TaskMetadata | undefined;
  readonly run: TaskRunV1;
  readonly storyboard: Storyboard | undefined;
}

export class FsHistoryRepository {
  reconcile(signal: AbortSignal): Promise<HistoryReconcileResult>;
  listRuns(): Promise<readonly TaskRunV1[]>;
  load(taskId: TaskId): Promise<HistoryStoredBundle | undefined>;
  putDerivedRun(run: TaskRunV1): Promise<void>;
  removeFromIndex(taskId: TaskId): Promise<void>;
}
```

Use a root mutation queue and `withProcessRootLock`. Enumerate direct children
only, reject links and non-directories, cap at 100,000, and check cancellation
between entries. Derive legacy runs as `legacy-history@1.0.0`; preserve status,
creation, and completion timestamps. Rebuild the atomic index only when its
canonical task array differs.

- [ ] **Step 4: Run persistence tests and typecheck**

```bash
pnpm vitest run packages/persistence/test/history-repository.test.ts packages/persistence/test/task-index.test.ts packages/persistence/test/legacy-history.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add packages/persistence
git commit -m "feat: reconcile desktop history index"
```

---

### Task 4: Safe History Projection and Read Service

**Files:**
- Create: `apps/desktop/src/utility/history/project-history.ts`
- Create: `apps/desktop/src/utility/history/services.ts`
- Create: `apps/desktop/test/history-services.test.ts`

**Interfaces:**
- Consumes: Task 1 public DTO schemas, Task 2 media descriptors, Task 3 repository bundles, all six pipeline input/output schemas.
- Produces: `createDesktopHistoryService()`, deterministic list/get projection, no filesystem implementation.

- [ ] **Step 1: Write failing projection and query tests**

Cover standard, asset-based, digital-human, image-to-video, action-transfer,
and unknown legacy runs. Assert title derivation, duration/frame count,
persistence warnings, retryability, safe input/config allowlists, search,
pipeline/status filter, all four sorts, exact pagination/counts, empty pages,
ordered frames, final media descriptors, and redaction of paths, credentials,
signed URLs, resource display names, raw errors, event text, and Provider data.

```ts
expect(JSON.stringify(await service.get(TASK_ID))).not.toMatch(
  /\/Users\/|api[_-]?key|bearer|events\.ndjson|external_task/iu,
);
expect((await service.list({
  page: 2,
  page_size: 2,
  schema_version: 1,
  sort: "updated_asc",
})).items.map(({ task_id }) => task_id)).toEqual([TASK_C, TASK_D]);
```

- [ ] **Step 2: Run the service test and observe failure**

```bash
pnpm vitest run apps/desktop/test/history-services.test.ts
```

Expected: FAIL because history projectors and service are absent.

- [ ] **Step 3: Implement pure projectors and bounded reads**

Expose:

```ts
export interface DesktopHistoryService {
  reconcile(signal: AbortSignal): Promise<HistoryReconcileResult>;
  list(query: HistoryListQueryV1, signal: AbortSignal): Promise<HistoryPageV1>;
  get(taskId: TaskId, signal: AbortSignal): Promise<HistoryUtilityDetailV1>;
}
```

`HistoryUtilityDetailV1` mirrors the public detail but carries internal media
descriptors in place of URLs. Parse known pipeline inputs before projection;
unknown or invalid input produces an empty fact record. Only project title,
mode, template, frame count, duration, resource count, source kind, and model
selection IDs. Never project prompt bodies from stored unknown JSON.

- [ ] **Step 4: Run service tests and typecheck**

```bash
pnpm vitest run apps/desktop/test/history-services.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 4**

```bash
git add apps/desktop/src/utility/history apps/desktop/test/history-services.test.ts
git commit -m "feat: project safe desktop history reads"
```

---

### Task 5: Utility Runtime and Main History Client

**Files:**
- Create: `apps/desktop/src/main/history-utility-client.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Create: `apps/desktop/test/history-utility-client.test.ts`
- Modify: `apps/desktop/test/utility-runtime.test.ts`

**Interfaces:**
- Consumes: Task 2 Utility variants and Task 4 service.
- Produces: startup reconciliation before `health.ready`, `HistoryUtilityClient.list/get`, strict pending-request lifecycle.

- [ ] **Step 1: Write failing runtime and client tests**

Assert startup waits for successful reconcile, history commands are unavailable
before initialization, each request resolves exactly one matching event,
duplicate/unknown/late response IDs are ignored, bounded issued IDs prevent
reuse, timeouts cancel the Utility operation, Utility restart rejects pending
requests as retryable interruption, and disposal clears listeners/timers.

```ts
await expect(client.list(QUERY, SIGNAL)).resolves.toEqual(PAGE);
expect(supervisor.request).toHaveBeenCalledWith(expect.objectContaining({
  query: QUERY,
  type: "history.list",
}));
```

- [ ] **Step 2: Run focused runtime tests and observe failure**

```bash
pnpm vitest run apps/desktop/test/history-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts
```

Expected: FAIL because runtime routing and the client are absent.

- [ ] **Step 3: Register the repository/service and read commands**

Instantiate one `FsHistoryRepository(tasksRoot)` and one history service in
Utility. Await `history.reconcile(startupSignal)` before creating the runtime
that emits `health.ready`. Add list/get command handlers with per-request
AbortControllers and sanitized `history.failed` events.

Implement `HistoryUtilityClient` with:

```ts
list(query: HistoryListQueryV1, signal?: AbortSignal): Promise<HistoryPageV1>;
get(taskId: TaskId, signal?: AbortSignal): Promise<HistoryUtilityDetailV1>;
dispose(): void;
```

Use `spawn(..., { shell: false })` nowhere in this client; it only uses the
existing supervisor request/event port.

- [ ] **Step 4: Run runtime tests and typecheck**

```bash
pnpm vitest run apps/desktop/test/history-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 5**

```bash
git add apps/desktop/src/main/history-utility-client.ts apps/desktop/src/main/index.ts apps/desktop/src/utility apps/desktop/test/history-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts
git commit -m "feat: register desktop history runtime"
```

---

### Task 6: Read IPC, Preload API, and Verified History Media

**Files:**
- Create: `apps/desktop/src/main/protocols/history-media-protocol.ts`
- Modify: `apps/desktop/src/main/protocols/index.ts`
- Modify: `apps/desktop/src/main/protocols.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Create: `apps/desktop/test/history-media-protocol.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: Task 1 public list/detail contracts, Task 2 internal media descriptors, Task 5 history client.
- Produces: `window.onePix.history.list/get`, five-minute opaque history media grants, task-level grant revocation.

- [ ] **Step 1: Write failing protocol, Main, and Preload tests**

Assert trusted sender enforcement, strict request/response validation, list/get
cancellation on sender destruction/navigation, exact descriptor-to-reference
mapping, image/audio/video MIME and byte-range behavior, digest/size/path/task
ownership verification, expiration, file replacement denial, symlink/hard-link
denial, task revocation, and no generic invoke/path API on `window.onePix`.

```ts
expect(Object.keys(api.history).sort()).toEqual(["get", "list"]);
expect(detail.final_media?.url).toMatch(
  /^onepix-media:\/\/historymedia_[a-z0-9]{26}\/[0-9a-f]{64}\.(?:mp4|png|jpg|webp|mp3|wav)$/u,
);
```

- [ ] **Step 2: Run focused desktop boundary tests and observe failure**

```bash
pnpm vitest run apps/desktop/test/history-media-protocol.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because history routes and media authorization do not exist.

- [ ] **Step 3: Implement exact verified read boundary**

Create `HistoryMediaAccessRegistry` by reusing the guarded handle, manifest,
digest, identity, expiry, and byte-range patterns from playback authorization,
but support the exact history MIME allowlist and `historyMediaRefSchema`.
Store active accesses per sender entry in `ipc-handlers.ts`; revoke on navigation,
sender destruction, handler replacement, and explicit task revocation.

Add Preload methods:

```ts
history: {
  list(query: HistoryListQueryV1): Promise<HistoryPageV1>;
  get(taskId: TaskId): Promise<HistoryDetailV1>;
}
```

Main converts each Utility media descriptor to one authorized public ref only
after exact verification. Any authorization failure fails the detail request
without returning partial URLs.

- [ ] **Step 4: Run boundary tests and typecheck**

```bash
pnpm vitest run apps/desktop/test/history-media-protocol.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 6**

```bash
git add apps/desktop/src/main apps/desktop/src/preload apps/desktop/test/history-media-protocol.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
git commit -m "feat: expose verified history reads"
```

---

### Task 7: Non-destructive Legacy Import

**Files:**
- Create: `packages/persistence/src/legacy-history-importer.ts`
- Modify: `packages/persistence/src/index.ts`
- Create: `packages/persistence/test/legacy-history-importer.test.ts`
- Modify: `apps/desktop/src/utility/history/services.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/history-utility-client.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: Main native directory picker, one-use Task 2 import grant, Task 3 repository/index, M0 legacy fixture.
- Produces: `window.onePix.history.importLegacy()`, atomic copy/import, conflict/already-imported/invalid results.

- [ ] **Step 1: Write failing importer security and desktop routing tests**

Cover a single task root, parent of tasks, exact M0 fixture, source read-only
permissions, source digest before/after, same-content idempotency, different
content conflict, target preexistence, cancellation, staging cleanup, traversal,
NUL, symlink, hard link, nested directories, unknown top-level file, oversized
JSON/media, mixed valid/invalid tasks, picker cancellation, expired/reused grant,
and no source name/path in the public result.

```ts
expect(await importer.importRoot(source, SIGNAL)).toMatchObject({
  counts: { already_imported: 0, conflict: 0, imported: 1, invalid: 0 },
  items: [{ status: "imported", task_id: LEGACY_TASK }],
});
expect(await treeDigest(source)).toBe(sourceDigestBefore);
```

- [ ] **Step 2: Run importer tests and observe failure**

```bash
pnpm vitest run packages/persistence/test/legacy-history-importer.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because importer and import route are absent.

- [ ] **Step 3: Implement one-use grant and atomic importer**

Main opens a directory picker, creates a cryptographically random grant with a
five-minute expiry, sends it privately to Utility, and invalidates it on first
settlement. `LegacyHistoryImporter` accepts only the approved file inventory,
opens no-follow handles, rejects files with `nlink !== 1`, copies into
`.import-<uuid>`, verifies byte digests and parsed JSON, writes derived
`run.json`, fsyncs, and atomically renames. Existing targets are compared by
canonical metadata/storyboard digests and never changed.

Expose:

```ts
history.importLegacy(): Promise<HistoryImportResultV1>;
```

Picker cancellation returns `{ counts: zeroCounts, items: [], schema_version:
1, status: "cancelled" }` without contacting Utility.

- [ ] **Step 4: Run import tests and typecheck**

```bash
pnpm vitest run packages/persistence/test/legacy-history-importer.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/utility-runtime.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 7**

```bash
git add packages/persistence apps/desktop/src apps/desktop/test
git commit -m "feat: import legacy history safely"
```

---

### Task 8: Deterministic Task Export

**Files:**
- Modify: `apps/desktop/package.json`
- Modify: `pnpm-lock.yaml`
- Create: `apps/desktop/src/utility/history/export-service.ts`
- Modify: `apps/desktop/src/utility/history/services.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/history-utility-client.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Create: `apps/desktop/test/history-export-service.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: Main save picker and one-use export grant, Task 3 repository, verified task files.
- Produces: deterministic ZIP and `window.onePix.history.exportTask(taskId)`.

- [ ] **Step 1: Add the reviewed streaming ZIP dependency**

```bash
pnpm --filter @onepix/desktop add yazl
pnpm --filter @onepix/desktop add -D @types/yazl
```

Verify `pnpm-workspace.yaml` did not change and `pnpm-lock.yaml` adds no build
allowlist entry.

- [ ] **Step 2: Write failing deterministic export and routing tests**

Assert lexicographic entries, normalized ZIP timestamps/modes, exact manifest
digests, byte-identical repeated exports, bounded total/file sizes, no duplicate
entry, symlink/hard-link/path escape rejection, no overwrite without replace
grant, temporary cleanup, cancellation, picker cancellation, and exclusion of
events/checkpoints/provider snapshots/credentials/temp/external task IDs/signed
URLs.

```ts
expect(firstBytes.equals(secondBytes)).toBe(true);
expect(entries.map(({ name }) => name)).toEqual([
  "artifacts.json",
  "final.mp4",
  "metadata.json",
  "onepix-export.json",
  "run.json",
  "storyboard.json",
]);
expect(entries.map(({ name }) => name).join("\n")).not.toMatch(
  /events|checkpoint|provider|credential|external/iu,
);
```

- [ ] **Step 3: Run export tests and observe failure**

```bash
pnpm vitest run apps/desktop/test/history-export-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because export service and route are absent.

- [ ] **Step 4: Implement deterministic streaming export**

Use `yazl.ZipFile` with `compress: false`, fixed `mtime` of
`1980-01-01T00:00:00.000Z`, mode `0o100600`, sorted relative names, and a
generated `onepix-export.json` containing schema version, task ID, the task's
stable `created_at` timestamp, and sorted file SHA-256/size records. Never use
the current export time. Stream to a mode-`0600`
temporary destination, fsync, and rename. Deny an existing destination unless
the Main grant carries `replace: true` after native approval.

Expose:

```ts
history.exportTask(taskId: TaskId): Promise<HistoryExportResultV1>;
```

- [ ] **Step 5: Run export tests and typecheck**

```bash
pnpm vitest run apps/desktop/test/history-export-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/utility-runtime.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit Task 8**

```bash
git add apps/desktop pnpm-lock.yaml
git commit -m "feat: export verified history archives"
```

---

### Task 9: Approved Terminal-task Deletion

**Files:**
- Create: `packages/persistence/src/history-deletion.ts`
- Modify: `packages/persistence/src/index.ts`
- Create: `packages/persistence/test/history-deletion.test.ts`
- Modify: `apps/desktop/src/utility/history/services.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/history-utility-client.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/main/protocols/history-media-protocol.ts`
- Modify: `apps/desktop/test/history-media-protocol.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: native Main confirmation, exact task ID, reconciled status/index, active media registry.
- Produces: `window.onePix.history.deleteTask(taskId)`, atomic trash deletion, grant revocation and startup trash cleanup.

- [ ] **Step 1: Write failing deletion transaction tests**

Cover completed/failed/cancelled/interrupted tasks, reject queued/running and
unknown tasks, native cancellation, status changing between approval and
Utility execution, symlink task dir, rename failure, index failure rollback,
cleanup failure with retained trash, startup retry, concurrent get/export/
delete, idempotent unknown-after-delete response, and immediate 404 for all
previous media grants.

```ts
await expect(deletion.delete(COMPLETED_TASK, SIGNAL)).resolves.toEqual({
  schema_version: 1,
  status: "deleted",
  task_id: COMPLETED_TASK,
});
await expect(media.respond(oldGrantRequest)).resolves.toMatchObject({ status: 404 });
```

- [ ] **Step 2: Run deletion tests and observe failure**

```bash
pnpm vitest run packages/persistence/test/history-deletion.test.ts apps/desktop/test/history-media-protocol.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because deletion service and route are absent.

- [ ] **Step 3: Implement native approval and atomic trash transaction**

Main retrieves the safe summary, shows one native destructive confirmation,
and sends Utility only after approval. `FsHistoryDeletion` rechecks terminal
status under task/root locks, renames the task directory to
`.trash/<task-id>-<uuid>`, removes the index entry, and deletes without following
links. If index removal fails, rename the directory back before returning
failure. Cleanup failure leaves the private trash entry for startup cleanup.

On `history.deleted`, Main calls:

```ts
historyMediaAccess.revokeTask(taskId);
```

Expose `history.deleteTask(taskId)` in Preload and return the exact public
cancelled/deleted result.

- [ ] **Step 4: Run deletion tests and typecheck**

```bash
pnpm vitest run packages/persistence/test/history-deletion.test.ts apps/desktop/test/history-media-protocol.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/utility-runtime.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 9**

```bash
git add packages/persistence apps/desktop/src apps/desktop/test
git commit -m "feat: delete terminal history safely"
```

---

### Task 10: Offline Electron Flow, Production Scan, and Candidate Gate

**Files:**
- Create: `tests/e2e/history-data.electron.spec.ts`
- Create: `scripts/run-m7a-legacy-compatibility.mjs`
- Create: `scripts/run-m7a-production-scan.mjs`
- Create: `scripts/m7a/gate.mjs`
- Create: `scripts/run-m7a-gate.mjs`
- Create: `tests/contract/m7a-gate-runner.test.ts`
- Create: `docs/migration/m7a-completion-audit.md`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: Tasks 1-9, M0 legacy fixture, Main E2E selection/approval hooks, current package verifier.
- Produces: end-to-end history data evidence and `pnpm m7a:gate`.

- [ ] **Step 1: Write failing Electron and gate tests**

Electron E2E uses a temporary profile and a copied M0 legacy fixture. Through
the actual Preload API it must import, list, filter, sort, paginate, get detail,
fetch final/frame media with range requests, export twice and compare bytes,
cancel a picker, deny deletion of an active task, approve deletion of a
terminal task, verify old media refs return 404, and prove the source tree is
byte-identical. Assert one visible window, no raw path in page/evaluated DTOs,
and Utility crash recovery for pending reads.

Gate contract expects exactly:

```ts
expect(M7A_GATE_PHASES.map(({ id }) => id)).toEqual([
  "formatting",
  "typecheck",
  "full-vitest",
  "legacy-compatibility",
  "import-export-security",
  "build",
  "electron-e2e",
  "production-scan",
  "package-smoke",
  "pnpm-check",
]);
```

- [ ] **Step 2: Run focused E2E/gate tests and observe failure**

```bash
pnpm build
pnpm playwright test tests/e2e/history-data.electron.spec.ts
pnpm vitest run tests/contract/m7a-gate-runner.test.ts
```

Expected: FAIL because the E2E fixture hooks and gate do not exist.

- [ ] **Step 3: Implement compatibility command, fixture hooks, scan, audit, and gate**

`run-m7a-legacy-compatibility.mjs` copies the pinned fixture to two isolated
roots, runs the real repository/import/projector path twice, and requires exact
normalized metadata/storyboard/detail equality plus source immutability.

Production scan composes `scanM6DProductionSources()` and rejects in packaged
sources: `<removed-legacy-source>`, M7A fixture paths, arbitrary path IPC, raw dialog
or filesystem methods in Preload, legacy source implementation execution, export of events/checkpoints,
and fixture approval bypass. It dynamically proves E2E picker/approval hooks
are false in packaged mode.

The gate uses `execFile` for Git inspection and `spawn` with `shell:false` for
phases, rejects dirty/malformed candidates, stops on first failure, writes
mode-`0600` evidence atomically, and defaults to:

```ts
resolve(repositoryRoot, "test-results", "m7a", candidate, "local", "gate.json")
```

- [ ] **Step 4: Run focused verification**

```bash
pnpm vitest run tests/contract/m7a-gate-runner.test.ts packages/persistence/test/history-repository.test.ts packages/persistence/test/legacy-history-importer.test.ts packages/persistence/test/history-deletion.test.ts apps/desktop/test/history-services.test.ts apps/desktop/test/history-export-service.test.ts apps/desktop/test/history-media-protocol.test.ts
node scripts/run-m7a-legacy-compatibility.mjs
node scripts/run-m7a-production-scan.mjs
pnpm build
pnpm playwright test tests/e2e/history-data.electron.spec.ts
pnpm typecheck
```

Expected: all pass; compatibility prints `M7A_LEGACY_COMPATIBILITY_PASS`, scan
prints `M7A_PRODUCTION_SCAN_PASS`.

- [ ] **Step 5: Review and commit the clean candidate**

```bash
git diff --check
git status --short
git add tests/e2e/history-data.electron.spec.ts scripts/m7a scripts/run-m7a-legacy-compatibility.mjs scripts/run-m7a-production-scan.mjs scripts/run-m7a-gate.mjs tests/contract/m7a-gate-runner.test.ts docs/migration/m7a-completion-audit.md apps/desktop/src/main/index.ts package.json
git commit -m "test: add m7a local completion gate"
```

- [ ] **Step 6: Run the one consolidated local gate**

```bash
pnpm m7a:gate
```

Expected: `M7A_GATE_LOCAL_PASS phases=10`. Verify evidence candidate equals
`git rev-parse HEAD`, all phases are `PASS`, mode is `0600`, and
`git status --short` is empty. Do not push or trigger remote CI.

- [ ] **Step 7: Record completion and next substage**

Mark only M7A locally complete. Keep M7 and the overall migration in progress,
and start the M7B History Workbench design from the strict Task 1 public API.

---

## Completion Audit

Before claiming M7A complete, verify:

- [ ] Current and legacy task directories reconcile into one deterministic index.
- [ ] The pinned M0 legacy metadata and storyboard survive exact compatibility projection.
- [ ] List statistics, filters, sorts, search, pagination, and empty pages are deterministic.
- [ ] Detail projection covers all six migrated pipelines and unknown legacy input safely.
- [ ] No path, event journal, checkpoint, credential, Provider payload, or signed URL crosses Renderer IPC.
- [ ] Media grants bind exact task/path/digest/size/MIME/purpose and revoke on deletion.
- [ ] Legacy import never modifies source or overwrites a conflicting target.
- [ ] Export is byte-repeatable and excludes runtime-only or sensitive files.
- [ ] Delete requires native approval, rejects active tasks, and recovers private trash cleanup.
- [ ] Utility restart settles pending history requests without duplicate mutation.
- [ ] Production execution contains no legacy source implementation or E2E fixture authority.
- [ ] `pnpm-workspace.yaml` still allows only Electron, electron-winstaller, and esbuild.
- [ ] Candidate-bound evidence contains all ten passing phases.
- [ ] The candidate is clean and no remote CI was dispatched.
