# M7B History Workbench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a production History Workbench with complete legacy parity, secure MP4 save and ZIP export, inline responsive list/detail flow, and focused local evidence.

**Architecture:** Keep Renderer on the strict path-free M7A API and add one operation-specific `saveVideo` path through Preload, Main, Utility, and a verified atomic file publisher. Build the UI as one full-width master/detail band backed by pure query/format helpers and generation-guarded React effects; native dialogs remain the only external file/destructive surfaces.

**Tech Stack:** TypeScript 7.0.2, React 19.2.7, Electron 43.1.0, Zod 4.4.3, Lucide React 1.24.0, Vitest 4.1.10, Testing Library, Playwright 1.61.1, pnpm 11.7.0.

## Global Constraints

- Follow `/docs/superpowers/specs/2026-08-04-m7b-history-workbench-design.md` exactly.
- Keep Node `>=24 <26`, pnpm `>=11 <12`, Electron `43.1.0`, React `19.2.7`, and TypeScript `7.0.2` pinned.
- Add no runtime dependency; use the existing React, Lucide, Zod, Testing Library, and Playwright stack.
- Keep `pnpm-workspace.yaml` `allowBuilds` exactly `electron`, `electron-winstaller`, and `esbuild`.
- Renderer must never receive an absolute path, generic file/dialog API, raw history metadata, event journal, checkpoint, credential, Provider payload, or arbitrary URL.
- Keep M7B production copy in English; M7D owns Chinese/English localization.
- Use one inline history workspace: no application modal, drawer overlay, nested card hierarchy, route, or additional BrowserWindow.
- Support widths from `320px`; switch history master/detail behavior below `860px`; reveal frames in increments of `24`.
- Use native OS dialogs only for legacy import, MP4 save, ZIP export, and delete approval.
- Run focused local tests after each task. Do not dispatch GitHub Actions or run the full repository/package gate until the later consolidated milestone.
- Use TDD: observe the intended failing assertion before editing production code.
- End every task with `git diff --check`, its focused tests, and one scoped commit.

---

## File Structure

### New production files

- `apps/desktop/src/utility/history/video-save-service.ts`: verify and atomically publish one final MP4 under an operation grant.
- `apps/desktop/src/renderer/src/features/history/history-controller.ts`: pure query transitions, frame limits, and request generations.
- `apps/desktop/src/renderer/src/features/history/history-format.ts`: bounded deterministic history display formatting.
- `apps/desktop/src/renderer/src/features/history/HistoryToolbar.tsx`: global statistics and normalized query controls.
- `apps/desktop/src/renderer/src/features/history/HistoryList.tsx`: accessible rows, empty states, selection, and pagination.
- `apps/desktop/src/renderer/src/features/history/HistoryDetail.tsx`: safe facts, media, frames, and task actions.
- `apps/desktop/src/renderer/src/features/history/HistoryWorkbench.tsx`: list/detail request ownership and mutation orchestration.

### New test and gate files

- `apps/desktop/test/history-video-save-service.test.ts`: adversarial verified-copy tests.
- `apps/desktop/test/history-controller.test.ts`: pure query/generation/frame behavior.
- `apps/desktop/test/history-workbench.test.tsx`: Renderer behavior and accessibility.
- `tests/e2e/history-workbench.electron.spec.ts`: real production UI history flow.
- `scripts/m7b/check.mjs`: clean-candidate focused local check and evidence writer.
- `scripts/run-m7b-check.mjs`: CLI wrapper.
- `scripts/run-m7b-production-scan.mjs`: packaged-source authority scan.
- `tests/contract/m7b-check-runner.test.ts`: check phase/evidence contract.
- `docs/migration/m7b-completion-audit.md`: exact capability and evidence audit.

### Existing files changed by the plan

- Contracts: `packages/contracts/src/history.ts`, `history-utility.ts`, `ipc.ts`, `utility.ts`, `index.ts` and their tests.
- Utility/Main/Preload: history service, Utility runtime/bootstrap, Utility client, IPC handlers, Main bootstrap, Preload API, and focused tests.
- Renderer: `App.tsx`, `app.css`, layout fixture Preload, Renderer app tests, and Renderer layout tests.
- Root scripts: `package.json` only adds `m7b:check` and `m7b:scan`.

---

### Task 1: Restore Global Statistics and Exact Search Semantics

**Files:**
- Modify: `packages/contracts/src/history.ts`
- Modify: `packages/contracts/test/history.test.ts`
- Modify: `apps/desktop/src/utility/history/services.ts`
- Modify: `apps/desktop/test/history-services.test.ts`

**Interfaces:**
- Consumes: existing `HistoryListQueryV1` and `HistoryPageV1`.
- Produces: `HistoryPageV1.stats` for all reconciled summaries while `total` and `total_pages` describe the filtered query; search matches `title` and `task_id` only.

- [ ] **Step 1: Write the failing contract and service assertions**

Add a valid page fixture where `stats.total` differs from filtered `total`, and extend the service query test:

```ts
expect(historyPageSchema.safeParse({
  items: [completedSummary],
  page: 1,
  page_size: 20,
  schema_version: 1,
  stats: {
    cancelled: 0, completed: 3, failed: 1, interrupted: 0,
    pending: 0, running: 0, schema_version: 1, total: 4,
  },
  total: 1,
  total_pages: 1,
}).success).toBe(true);

const failedOnly = await service.list({
  page: 1,
  page_size: 20,
  schema_version: 1,
  sort: "created_desc",
  status: "failed",
}, SIGNAL);
expect(failedOnly).toMatchObject({
  stats: { completed: 3, failed: 1, total: 4 },
  total: 1,
});

await expect(service.list({
  page: 1,
  page_size: 20,
  schema_version: 1,
  search: "standard",
  sort: "created_desc",
}, SIGNAL)).resolves.toMatchObject({ items: [], total: 0 });
```

- [ ] **Step 2: Run the focused tests and confirm the old behavior fails**

Run:

```bash
pnpm vitest run packages/contracts/test/history.test.ts apps/desktop/test/history-services.test.ts
```

Expected: FAIL because the page schema requires `stats.total === total`, the service reports filtered counts, and fuzzy search matches `pipeline_id`.

- [ ] **Step 3: Correct the schema and service order**

Remove only the `stats.total !== page.total` refinement. In `list`, project every run first, compute global counts, then filter:

```ts
const projected = await projectSummaries(
  repository,
  await repository.listRuns(),
  signal,
);
const search = query.search?.toLocaleLowerCase("en-US");
const filtered = projected.filter((summary) =>
  (query.pipeline_id === undefined || summary.pipeline_id === query.pipeline_id) &&
  (query.status === undefined || summary.status === query.status) &&
  (search === undefined || [summary.title, summary.task_id].some((value) =>
    value.toLocaleLowerCase("en-US").includes(search)
  ))
);
```

Return `stats: statusCounts(projected)` and leave filtered totals/pagination unchanged.

- [ ] **Step 4: Run focused verification**

Run the Step 2 command and `pnpm typecheck`.

Expected: both commands PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src/history.ts packages/contracts/test/history.test.ts apps/desktop/src/utility/history/services.ts apps/desktop/test/history-services.test.ts
git diff --cached --check
git commit -m "fix: restore global history statistics"
```

---

### Task 2: Define Final-Video Save Contracts

**Files:**
- Modify: `packages/contracts/src/history.ts`
- Modify: `packages/contracts/src/history-utility.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/test/history.test.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `packages/contracts/test/utility.test.ts`
- Modify: `tests/contract/ipc.contract.test.ts`

**Interfaces:**
- Produces: `HistoryVideoSaveResultV1`, `HistoryVideoSaveGrantV1`, `historySaveVideo` IPC channel, `history.save-video` Utility command, and `history.video-saved` Utility event.
- Consumed by: Tasks 3-5.

- [ ] **Step 1: Add failing schema and fixed-surface tests**

Assert these exact shapes and reject extra path fields:

```ts
expect(historyVideoSaveResultSchema.parse({
  display_name: "result.mp4",
  schema_version: 1,
  status: "saved",
})).toEqual({
  display_name: "result.mp4",
  schema_version: 1,
  status: "saved",
});
expect(historyVideoSaveResultSchema.safeParse({
  destination_path: "/private/result.mp4",
  display_name: "result.mp4",
  schema_version: 1,
  status: "saved",
}).success).toBe(false);
expect(ipcChannels.historySaveVideo).toBe("history:save-video");
expect(utilityCommandSchema.parse({
  grant: validVideoSaveGrant,
  request_id: "history_save_video",
  schema_version: 1,
  timestamp: NOW,
  type: "history.save-video",
}).type).toBe("history.save-video");
```

The grant is strict and contains `destination_path` ending in `.mp4`,
`expires_at`, `grant_id`, `replace`, `schema_version: 1`, and `task_id`.

- [ ] **Step 2: Run the contract tests and confirm missing exports fail**

```bash
pnpm vitest run packages/contracts/test/history.test.ts packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts tests/contract/ipc.contract.test.ts
```

Expected: FAIL because save schemas/channels are not exported.

- [ ] **Step 3: Implement strict public and Utility schemas**

Add:

```ts
export const historyVideoSaveResultSchema = z.discriminatedUnion("status", [
  z.object({ schema_version: z.literal(1), status: z.literal("cancelled") }).strict(),
  z.object({
    display_name: normalizedRendererTextSchema.pipe(z.string().max(255))
      .refine((value) => value.toLowerCase().endsWith(".mp4")),
    schema_version: z.literal(1),
    status: z.literal("saved"),
  }).strict(),
]);
```

Add `historyVideoSaveGrantSchema`, command/event schemas, include `save-video`
in `historyFailedEventSchema.operation`, add the IPC contract entry using the
existing strict task request, and export every schema/type through `index.ts`.

- [ ] **Step 4: Run contract verification**

Run the Step 2 command and `pnpm typecheck`.

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src packages/contracts/test tests/contract/ipc.contract.test.ts
git diff --cached --check
git commit -m "feat: define history video save contracts"
```

---

### Task 3: Publish a Verified Final MP4 Atomically

**Files:**
- Create: `apps/desktop/src/utility/history/video-save-service.ts`
- Create: `apps/desktop/test/history-video-save-service.test.ts`

**Interfaces:**
- Consumes: `HistoryVideoSaveGrantV1`, `HistoryStoredBundle`, task artifact manifests.
- Produces: `HistoryVideoSaveService.save(grant, signal): Promise<HistoryVideoSaveResultV1>`.

- [ ] **Step 1: Write failing happy-path and adversarial tests**

Create an isolated canonical task root with a real MP4, exact artifact record,
and repository bundle. Cover:

```ts
await expect(service.save(grant, SIGNAL)).resolves.toEqual({
  display_name: "saved-video.mp4",
  schema_version: 1,
  status: "saved",
});
await expect(readFile(destination)).resolves.toEqual(sourceBytes);
```

Also assert rejection and no destination/temp residue for: digest mismatch,
size mismatch, source symlink, source hard link, changed source identity,
missing final artifact, non-terminal task, destination directory/symlink,
existing destination without `replace`, changed existing destination, abort
during copy, and path outside a canonical parent. Assert explicit replacement
succeeds only when the destination identity remains unchanged.

- [ ] **Step 2: Run the new test and confirm the module is missing**

```bash
pnpm vitest run apps/desktop/test/history-video-save-service.test.ts
```

Expected: FAIL because `video-save-service.ts` does not exist.

- [ ] **Step 3: Implement bounded verification and atomic publication**

Use a narrow repository port:

```ts
export interface HistoryVideoSaveRepository {
  load(taskId: TaskId): Promise<HistoryStoredBundle | undefined>;
}

export class HistoryVideoSaveService {
  constructor(tasksRoot: string, repository: HistoryVideoSaveRepository);
  async save(
    grantValue: HistoryVideoSaveGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryVideoSaveResultV1>;
}
```

The method must:

1. parse the grant and canonicalize task/destination parents;
2. require a terminal run and the first exact candidate from
   `video/final.mp4`, `final/video.mp4`, `final.mp4`;
3. open source with `O_RDONLY | O_NOFOLLOW`, require one regular link, and
   compare dev/ino/ctime/mtime/size before and after;
4. stream 64 KiB chunks while hashing and checking AbortSignal;
5. write mode-`0600` to a random `O_CREAT | O_EXCL | O_NOFOLLOW` temp file,
   fsync, and compare the source digest with the artifact record;
6. publish without replacement through hard-link/unlink identity checks, or
   replace only after the original destination snapshot is unchanged;
7. fsync the destination directory;
8. clean only the owned temporary inode on failure;
9. map every non-abort failure to `StorageFailure` without path text.

- [ ] **Step 4: Run focused verification**

Run the Step 2 command and `pnpm typecheck`.

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/utility/history/video-save-service.ts apps/desktop/test/history-video-save-service.test.ts
git diff --cached --check
git commit -m "feat: save verified history video"
```

---

### Task 4: Route Video Save Through Utility

**Files:**
- Modify: `apps/desktop/src/utility/history/services.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/history-utility-client.ts`
- Modify: `apps/desktop/test/history-services.test.ts`
- Modify: `apps/desktop/test/utility-runtime.test.ts`
- Modify: `apps/desktop/test/history-utility-client.test.ts`

**Interfaces:**
- Consumes: Task 2 command/events and Task 3 `HistoryVideoSaveService`.
- Produces: `DesktopHistoryService.saveVideo` and `HistoryUtilityClient.saveVideo`.

- [ ] **Step 1: Add failing service/runtime/client tests**

Assert one-use routing and event matching:

```ts
await expect(service.saveVideo(grant, SIGNAL)).resolves.toEqual(SAVED_RESULT);
expect(saver.grants).toEqual([grant]);

supervisor.publish({
  request_id: "history_save_video_client",
  result: SAVED_RESULT,
  schema_version: 1,
  timestamp: NOW,
  type: "history.video-saved",
});
await expect(pending).resolves.toEqual(SAVED_RESULT);
```

Runtime tests must prove expired/reused grants produce `history.failed` with
operation `save-video`, duplicate request IDs cancel exactly once, Utility
restart settles pending save, and a valid call emits one terminal
`history.video-saved` event.

- [ ] **Step 2: Run focused tests and confirm missing methods fail**

```bash
pnpm vitest run apps/desktop/test/history-services.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/history-utility-client.test.ts
```

Expected: FAIL on missing `saveVideo` surfaces.

- [ ] **Step 3: Implement the fixed Utility route**

Add the saver port and method:

```ts
export interface DesktopHistoryVideoSaver {
  save(
    grant: HistoryVideoSaveGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryVideoSaveResultV1>;
}
```

Register `new HistoryVideoSaveService(tasksRoot, historyRepository)` in Utility
bootstrap. Extend runtime command/success unions, mutation-grant validation,
pending result union, operation mapping, and terminal event dispatch. Extend
`HistoryUtilityClient` with:

```ts
async saveVideo(
  grant: HistoryVideoSaveGrantV1,
  signal?: AbortSignal,
): Promise<HistoryVideoSaveResultV1>
```

Use the existing five-minute mutation timeout and generation disposal logic.

- [ ] **Step 4: Run focused verification**

Run the Step 2 command and `pnpm typecheck`.

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/utility apps/desktop/src/main/history-utility-client.ts apps/desktop/test/history-services.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/history-utility-client.test.ts
git diff --cached --check
git commit -m "feat: route history video saves"
```

---

### Task 5: Expose Native Video Save Through Main and Preload

**Files:**
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`
- Modify: `tests/e2e/history-data.electron.spec.ts`

**Interfaces:**
- Consumes: `HistoryUtilityClient.saveVideo`.
- Produces: Renderer-safe `window.onePix.history.saveVideo(taskId)`.

- [ ] **Step 1: Write failing IPC, Preload, and native-selection tests**

Assert the exact public API call:

```ts
await expect(api.history.saveVideo(HISTORY_TASK_ID)).resolves.toEqual({
  display_name: "history-video.mp4",
  schema_version: 1,
  status: "saved",
});
expect(port.invocations.at(-1)).toEqual({
  channel: ipcChannels.historySaveVideo,
  request: { task_id: HISTORY_TASK_ID },
});
```

IPC tests cover picker cancellation, `.mp4` suffix normalization, existing
regular destination replacement, directory/symlink rejection, sender loss,
safe result projection, and no path in Renderer values. Extend the existing
offline history data-plane E2E to compare saved bytes with the imported final
MP4 and verify cancellation.

- [ ] **Step 2: Run focused tests and confirm the channel is unhandled**

```bash
pnpm vitest run apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Expected: FAIL because Main and Preload have no save handler.

- [ ] **Step 3: Add operation-specific Main authority**

Extend `IpcHandlerDependencies` with:

```ts
historyVideoSave: {
  select(taskId: TaskId, signal: AbortSignal): Promise<
    { destinationPath: string; replace: boolean } | undefined
  >;
};
nextHistoryVideoSaveGrantId(): string;
```

Main uses `dialog.showSaveDialog` with an MP4 filter, normalizes exactly one
`.mp4` suffix, inspects any existing destination without following links, and
creates a five-minute `historyVideoSaveGrantSchema`. Add a development-only
save-root hook at `ONEPIX_M7B_HISTORY_VIDEO_SAVE_ROOT`, guarded by both E2E
mode and `ONEPIX_M7B_HISTORY_FIXTURES=1`; packaged mode ignores all fixture
environment values.

Add to `OnePixApi.history` and `createOnePixApi`:

```ts
saveVideo(taskId) {
  return invoke(ipcChannels.historySaveVideo, { task_id: taskId });
}
```

- [ ] **Step 4: Run focused verification**

Run the Step 2 command, the focused history data-plane E2E, and `pnpm typecheck`:

```bash
pnpm playwright test tests/e2e/history-data.electron.spec.ts
```

Expected: PASS and saved bytes exactly match the source fixture.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main apps/desktop/src/preload/api.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts tests/e2e/history-data.electron.spec.ts
git diff --cached --check
git commit -m "feat: expose verified video save"
```

---

### Task 6: Add Pure History Query and Display Models

**Files:**
- Create: `apps/desktop/src/renderer/src/features/history/history-controller.ts`
- Create: `apps/desktop/src/renderer/src/features/history/history-format.ts`
- Create: `apps/desktop/test/history-controller.test.ts`

**Interfaces:**
- Produces: `DEFAULT_HISTORY_QUERY`, `commitHistoryQuery`, `RequestGeneration`, `nextFrameLimit`, `formatHistoryDuration`, `formatHistoryTimestamp`, `formatHistoryValue`, `historyPipelineLabel`, and `historyStatusLabel`.
- Consumed by: Tasks 7-9.

- [ ] **Step 1: Write failing pure behavior tests**

Cover query reset and generation behavior:

```ts
expect(commitHistoryQuery(DEFAULT_HISTORY_QUERY, { status: "failed" })).toEqual({
  ...DEFAULT_HISTORY_QUERY,
  page: 1,
  status: "failed",
});
expect(commitHistoryQuery({ ...DEFAULT_HISTORY_QUERY, page: 4 }, {
  search: "  launch  ",
})).toMatchObject({ page: 1, search: "launch" });

const requests = new RequestGeneration();
const first = requests.begin();
const second = requests.begin();
expect(requests.isCurrent(first)).toBe(false);
expect(requests.isCurrent(second)).toBe(true);
requests.invalidate();
expect(requests.isCurrent(second)).toBe(false);

expect(nextFrameLimit(24, 100)).toBe(48);
expect(nextFrameLimit(96, 100)).toBe(100);
expect(formatHistoryValue({ z: 1, a: "x" })).toBe('{"a":"x","z":1}');
```

Also test 128-code-point search clamping, empty-search removal, all four sort
values, UTC timestamp output, duration boundaries, unknown safe pipeline ID,
and 256-code-point value truncation without splitting a surrogate pair.

- [ ] **Step 2: Run the new test and confirm modules are missing**

```bash
pnpm vitest run apps/desktop/test/history-controller.test.ts
```

Expected: FAIL on missing modules.

- [ ] **Step 3: Implement pure bounded helpers**

Use this stable query constant:

```ts
export const DEFAULT_HISTORY_QUERY: HistoryListQueryV1 = Object.freeze({
  page: 1,
  page_size: 20,
  schema_version: 1,
  sort: "created_desc",
});
```

`commitHistoryQuery` must return a new frozen normalized object and remove
optional keys set to empty/undefined. `RequestGeneration` owns a monotonic safe
integer and invalidates on unmount. Formatting never uses raw `Error`, paths,
HTML, or locale-dependent JSON key order.

- [ ] **Step 4: Run focused verification**

Run the Step 2 command and `pnpm typecheck`.

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/src/features/history/history-controller.ts apps/desktop/src/renderer/src/features/history/history-format.ts apps/desktop/test/history-controller.test.ts
git diff --cached --check
git commit -m "feat: model history workbench state"
```

---

### Task 7: Build Statistics, Query Controls, and History List

**Files:**
- Create: `apps/desktop/src/renderer/src/features/history/HistoryToolbar.tsx`
- Create: `apps/desktop/src/renderer/src/features/history/HistoryList.tsx`
- Create: `apps/desktop/test/history-workbench.test.tsx`

**Interfaces:**
- Consumes: Task 6 helpers and public history DTOs.
- Produces: controlled `HistoryToolbar` and `HistoryList` components with no API side effects.

- [ ] **Step 1: Write failing component tests**

Use Testing Library with strict props. Assert:

```ts
expect(screen.getByText("24 tasks")).toBeVisible();
expect(screen.getByLabelText("Search history")).toHaveValue("launch");
expect(screen.getByLabelText("Filter by status")).toHaveValue("failed");
expect(screen.getByRole("button", { name: "Open Launch reel" })).toHaveAttribute(
  "aria-current",
  "true",
);
await user.click(screen.getByRole("button", { name: "Next page" }));
expect(onQueryChange).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }));
```

Cover global counts, all filters/sorts/page sizes, clear/reset, loading with
prior rows retained, first-use empty state with import action, filtered empty
state with reset, scoped error retry, disabled pagination, long title wrapping,
status text beyond color, pipeline fallback, and no file/destructive action in
rows.

- [ ] **Step 2: Run the component test and confirm components are missing**

```bash
pnpm vitest run apps/desktop/test/history-workbench.test.tsx
```

Expected: FAIL on missing `HistoryToolbar`/`HistoryList`.

- [ ] **Step 3: Implement controlled presentational components**

Use explicit props:

```ts
interface HistoryToolbarProps {
  readonly disabled: boolean;
  readonly onImport: () => void;
  readonly onQueryChange: (query: HistoryListQueryV1) => void;
  readonly onRefresh: () => void;
  readonly page: HistoryPageV1 | undefined;
  readonly query: HistoryListQueryV1;
  readonly searchDraft: string;
  readonly onSearchDraftChange: (value: string) => void;
}

interface HistoryListProps {
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly onImport: () => void;
  readonly onQueryChange: (query: HistoryListQueryV1) => void;
  readonly onRetry: () => void;
  readonly onSelect: (taskId: TaskId) => void;
  readonly page: HistoryPageV1 | undefined;
  readonly query: HistoryListQueryV1;
  readonly selectedTaskId: TaskId | undefined;
}
```

Use Lucide `RefreshCw`, `FolderInput`, `Search`, `X`, `RotateCcw`, and
`ChevronRight` icons. Use icon-only buttons only for familiar commands and set
both `aria-label` and `title`.

- [ ] **Step 4: Run focused verification**

Run the Step 2 command and `pnpm typecheck`.

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/src/features/history/HistoryToolbar.tsx apps/desktop/src/renderer/src/features/history/HistoryList.tsx apps/desktop/test/history-workbench.test.tsx
git diff --cached --check
git commit -m "feat: build history list controls"
```

---

### Task 8: Build Inline Detail, Media, and Actions

**Files:**
- Create: `apps/desktop/src/renderer/src/features/history/HistoryDetail.tsx`
- Modify: `apps/desktop/test/history-workbench.test.tsx`

**Interfaces:**
- Consumes: `HistoryDetailV1`, Task 6 format/frame helpers.
- Produces: one inline detail surface and action callbacks for Back, media refresh, MP4 save, ZIP export, and delete.

- [ ] **Step 1: Add failing detail behavior tests**

Assert safe rendering and actions:

```ts
expect(screen.getByRole("heading", { name: "Launch reel" })).toBeVisible();
expect(screen.getByLabelText("Final video", { selector: "video" })).toHaveAttribute(
  "src",
  detail.final_media!.url,
);
expect(screen.getAllByRole("article", { name: /Frame /u })).toHaveLength(24);
await user.click(screen.getByRole("button", { name: "Show more frames" }));
expect(screen.getAllByRole("article", { name: /Frame /u })).toHaveLength(48);
await user.click(screen.getByRole("button", { name: "Save final video" }));
expect(onSaveVideo).toHaveBeenCalledOnce();
```

Cover loading, unavailable detail, safe facts, warnings, terminal diagnostic,
image/video frame media, missing media, no autoplay, `preload="metadata"`, lazy
images, one automatic media refresh, explicit second retry, action disabled
states, export/delete eligibility, compact Back focus, and absence of raw path/
secret fixture strings.

- [ ] **Step 2: Run the component test and confirm detail is missing**

Run the Task 7 test command.

Expected: FAIL on missing `HistoryDetail` and detail controls.

- [ ] **Step 3: Implement one vertical detail surface**

Use exact props:

```ts
interface HistoryDetailProps {
  readonly compact: boolean;
  readonly detail: HistoryDetailV1 | undefined;
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly mutation: "delete" | "export" | "import" | "save-video" | undefined;
  readonly onBack: () => void;
  readonly onDelete: () => void;
  readonly onExport: () => void;
  readonly onMediaFailure: () => void;
  readonly onRetry: () => void;
  readonly onSaveVideo: () => void;
}
```

Use `ArrowLeft`, `Download`, `Archive`, `Trash2`, and `RefreshCw`. Render
sections with headings/dividers, not nested cards or tabs. Keep frame media in
stable 16:9 boxes and update visible frame count through `nextFrameLimit`.

- [ ] **Step 4: Run focused verification**

Run the Task 7 command and `pnpm typecheck`.

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/src/features/history/HistoryDetail.tsx apps/desktop/test/history-workbench.test.tsx
git diff --cached --check
git commit -m "feat: build inline history detail"
```

---

### Task 9: Orchestrate the Workbench and Integrate the App

**Files:**
- Create: `apps/desktop/src/renderer/src/features/history/HistoryWorkbench.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Modify: `apps/desktop/test/history-workbench.test.tsx`

**Interfaces:**
- Consumes: Tasks 5-8.
- Produces: production `#history` band with generation-safe list/detail/mutations and responsive inline presentation.

- [ ] **Step 1: Add failing orchestration and App tests**

Use deferred Promises to prove stale response suppression:

```ts
const first = deferred<HistoryPageV1>();
const second = deferred<HistoryPageV1>();
api.history.list.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
render(<HistoryWorkbench api={api} utilityReady />);
await user.selectOptions(screen.getByLabelText("Filter by status"), "failed");
second.resolve(failedPage);
first.resolve(allPage);
await waitFor(() => expect(screen.getByText("Failed task")).toBeVisible());
expect(screen.queryByText("Stale task")).not.toBeInTheDocument();
```

Cover 250 ms debounced search, Utility readiness, list/detail independent
errors, selection change races, one media grant refresh, import count notice,
cancelled operations as no-op, successful save/export notice, delete refresh
and preceding-page correction, mutation serialization, unmount safety, and App
navigation containing an exact `History` link.

- [ ] **Step 2: Run Renderer tests and confirm workbench/App integration fails**

```bash
pnpm vitest run apps/desktop/test/history-controller.test.ts apps/desktop/test/history-workbench.test.tsx apps/desktop/test/renderer-app.test.tsx
```

Expected: FAIL because `HistoryWorkbench` and App history navigation do not exist.

- [ ] **Step 3: Implement request ownership and mutation flow**

`HistoryWorkbench` owns one `RequestGeneration` each for list and detail,
invalidates both on cleanup, and compares selected task ID before committing a
detail. Map failures to fixed path-free copy; never render `error.message`.

Use `matchMedia("(max-width: 859px)")` for compact behavior and clean up its
change listener. On compact selection, focus the detail heading; on Back,
restore focus to the originating row.

Add to `App.tsx`:

```tsx
<a aria-label="History" href="#history" title="History">
  <History aria-hidden="true" size={18} />
</a>
...
<HistoryWorkbench api={api} utilityReady={health === "ready"} />
```

CSS uses `minmax(300px, 0.82fr) minmax(0, 1.18fr)` above 860 px and one
column below it. Add stable dimensions for toolbar controls, rows, previews,
pagination, and icon buttons. Reuse existing palette and 6 px radii; do not
add gradients, decorative cards, negative letter spacing, or viewport-scaled
fonts.

- [ ] **Step 4: Run focused Renderer verification**

Run the Step 2 command and `pnpm typecheck`.

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/src apps/desktop/test/renderer-app.test.tsx apps/desktop/test/history-workbench.test.tsx
git diff --cached --check
git commit -m "feat: integrate history workbench"
```

---

### Task 10: Prove Production UI Flow and Responsive Geometry

**Files:**
- Create: `tests/e2e/history-workbench.electron.spec.ts`
- Modify: `apps/desktop/test/fixtures/renderer-layout-electron-main.cjs`
- Modify: `apps/desktop/test/fixtures/renderer-layout-electron-preload.cjs`
- Modify: `apps/desktop/test/renderer-layout.electron.spec.ts`
- Modify: `apps/desktop/test/renderer-layout-runtime.test.ts`

**Interfaces:**
- Consumes: complete production History Workbench.
- Produces: offline interaction, security, visual, and geometry evidence at 320, 390, 1280, and 3840 px.

- [ ] **Step 1: Write failing Electron UI and geometry scenarios**

The production E2E must use role-based controls to:

```ts
await page.getByRole("link", { name: "History" }).click();
await page.getByRole("button", { name: "Import legacy history" }).click();
await expect(page.getByText("1 imported")).toBeVisible();
await page.getByLabel("Search history").fill("Legacy");
await page.getByRole("button", { name: /Open /u }).click();
await expect(page.getByLabel("Final video")).toBeVisible();
await page.getByRole("button", { name: "Save final video" }).click();
await page.getByRole("button", { name: "Export archive" }).click();
await page.getByRole("button", { name: "Delete task" }).click();
await expect(page.getByText("No history yet")).toBeVisible();
```

Verify saved MP4 bytes, ZIP existence, cancellation paths, global counts under
filters, no leaked profile/source/export path, no additional BrowserWindow,
and exact diagnostics counts.

Extend the layout fixture Preload with strict, long history summaries/details
and all six history methods. Geometry collection must include history toolbar,
rows, detail, actions, media, frame items, and compact Back; assert nonzero
geometry, no clipping, no incoherent overlap, document width within viewport,
and screenshot buffers above 5,000 bytes at every existing viewport.

- [ ] **Step 2: Run new scenarios and confirm fixture/UI gaps fail**

```bash
pnpm playwright test tests/e2e/history-workbench.electron.spec.ts
pnpm test:renderer-layout
```

Expected: FAIL before fixture capabilities and geometry assertions are wired.

- [ ] **Step 3: Add deterministic fixtures and satisfy visual rules**

Use only existing pinned media fixtures and M7A native picker hooks. The layout
fixture must return frozen path-free values and contain title/narration strings
long enough to wrap at 320 px. Do not add bitmap snapshots as authoritative
baselines; use DOM geometry, media natural dimensions/readiness, screenshot
nonblank byte thresholds, and explicit overlap/clipping checks.

- [ ] **Step 4: Run focused Electron verification**

Run both Step 2 commands and `pnpm typecheck`.

Expected: all pass at four viewports; no Electron session remains running.

- [ ] **Step 5: Commit**

```bash
git add tests/e2e/history-workbench.electron.spec.ts apps/desktop/test/fixtures/renderer-layout-electron-main.cjs apps/desktop/test/fixtures/renderer-layout-electron-preload.cjs apps/desktop/test/renderer-layout.electron.spec.ts apps/desktop/test/renderer-layout-runtime.test.ts
git diff --cached --check
git commit -m "test: prove history workbench flow"
```

---

### Task 11: Add the Focused M7B Local Completion Check

**Files:**
- Create: `scripts/m7b/check.mjs`
- Create: `scripts/run-m7b-check.mjs`
- Create: `scripts/run-m7b-production-scan.mjs`
- Create: `tests/contract/m7b-check-runner.test.ts`
- Create: `docs/migration/m7b-completion-audit.md`
- Modify: `package.json`

**Interfaces:**
- Produces: `pnpm m7b:check`, `pnpm m7b:scan`, and immutable mode-`0600` candidate evidence at `test-results/m7b/<candidate>/local/check.json`.

- [ ] **Step 1: Write the failing check-runner contract**

Assert the exact seven phases:

```ts
expect(M7B_CHECK_PHASES.map(({ id }) => id)).toEqual([
  "formatting",
  "typecheck",
  "focused-vitest",
  "build",
  "electron-e2e",
  "responsive-layout",
  "production-scan",
]);
```

Also prove dirty/malformed candidates reject before commands, phases stop on
first failure, `spawn` uses `shell: false`, evidence is atomic and mode `0600`,
candidate equals the clean 40-character HEAD, all-pass status is
`LOCAL_PASS`, and no phase contains `gh`, push, workflow dispatch, full
`pnpm test`, package smoke, or network access.

- [ ] **Step 2: Run the contract and confirm the runner is missing**

```bash
pnpm vitest run tests/contract/m7b-check-runner.test.ts
```

Expected: FAIL because `scripts/m7b/check.mjs` does not exist.

- [ ] **Step 3: Implement the focused phase list and scan**

Use these commands:

```js
export const M7B_CHECK_PHASES = Object.freeze([
  { id: "formatting", command: "git", args: ["diff", "--check"] },
  { id: "typecheck", command: "pnpm", args: ["typecheck"] },
  { id: "focused-vitest", command: "pnpm", args: ["vitest", "run",
    "packages/contracts/test/history.test.ts",
    "packages/contracts/test/ipc.test.ts",
    "packages/contracts/test/utility.test.ts",
    "apps/desktop/test/history-services.test.ts",
    "apps/desktop/test/history-video-save-service.test.ts",
    "apps/desktop/test/history-utility-client.test.ts",
    "apps/desktop/test/utility-runtime.test.ts",
    "apps/desktop/test/ipc-handlers.test.ts",
    "apps/desktop/test/preload-api.test.ts",
    "apps/desktop/test/history-controller.test.ts",
    "apps/desktop/test/history-workbench.test.tsx",
    "apps/desktop/test/renderer-app.test.tsx",
    "tests/contract/ipc.contract.test.ts"] },
  { id: "build", command: "pnpm", args: ["build"] },
  { id: "electron-e2e", command: "pnpm", args: ["playwright", "test",
    "tests/e2e/history-data.electron.spec.ts",
    "tests/e2e/history-workbench.electron.spec.ts"] },
  { id: "responsive-layout", command: "pnpm", args: ["test:renderer-layout"] },
  { id: "production-scan", command: "pnpm", args: ["m7b:scan"] },
]);
```

The production scan rejects Renderer imports from Main/Utility/persistence,
generic `invoke`/dialog/path/file APIs, direct `file://`, raw error rendering,
unconditional fixture authority, browser download controls, and any legacy source implementation
history runtime in production entries. It confirms `saveVideo` is the only new
history method and `pnpm-workspace.yaml` retains the exact allowlist.

Add root scripts:

```json
"m7b:check": "node scripts/run-m7b-check.mjs",
"m7b:scan": "node scripts/run-m7b-production-scan.mjs"
```

Write the completion audit with a requirement-to-test/file matrix and explicit
remaining M7C-M9 work. Do not mark candidate evidence complete inside the
committed audit; the evidence is created only after the audit commit.

- [ ] **Step 4: Run focused runner tests and scan**

```bash
pnpm vitest run tests/contract/m7b-check-runner.test.ts
pnpm m7b:scan
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit the completion-check implementation**

```bash
git add scripts/m7b/check.mjs scripts/run-m7b-check.mjs scripts/run-m7b-production-scan.mjs tests/contract/m7b-check-runner.test.ts docs/migration/m7b-completion-audit.md package.json
git diff --cached --check
git commit -m "test: add m7b local completion check"
```

- [ ] **Step 6: Run the clean candidate check exactly once**

Confirm `git status --short` is empty, record `git rev-parse HEAD`, then run:

```bash
pnpm m7b:check
```

Expected terminal line:

```text
M7B_CHECK_LOCAL_PASS phases=7
```

Verify the evidence candidate equals HEAD, all seven phase statuses are `PASS`,
the evidence file mode is `0600`, the worktree remains clean, no process is
left running, no remote CI was dispatched, and `allowBuilds` is unchanged.

---

## Completion Handoff

After Task 11 passes, update the migration plan with M7B complete and start the
M7C Batch Creation design. Do not claim the overall migration complete: M7C,
M7D, M8, M9, the final local audit, and the single deferred three-platform CI
run remain required.
