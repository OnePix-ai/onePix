# onePix Task Template Management and UI Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add project-scoped task-template CRUD and New Task prefill, project-row quick creation, and measured Renderer control/layout repairs.

**Architecture:** Define a strict task-draft union in `@onepix/domain`, persist revisioned JSON records through `@onepix/persistence`, and expose a separate sender-validated `taskTemplates` preload API backed by a Main-process service. The Renderer keeps the immutable media-template API separate, applies task templates by remounting a fresh New Task document with typed initial values, and uses reducer actions for project/template navigation.

**Tech Stack:** TypeScript 7 strict mode, Zod 4, pnpm workspaces, React 19, Electron 43, Vitest, Testing Library, Playwright/Electron, canonical atomic JSON persistence.

**Spec:** `docs/superpowers/specs/2026-08-19-project-template-management-ui-polish-design.md`

## Global Constraints

- Product-facing copy uses `onePix` and `一素` exactly.
- JSON records are the first-release source of truth for task templates.
- The legacy source tree remains read-only and is never bundled or invoked.
- Renderer code receives no Node.js, filesystem, provider-secret, FFmpeg, or arbitrary IPC capability.
- Task templates pre-fill existing creation flows; they never start a task, invoke an Agent, or bypass the deterministic Pipeline kernel by themselves.
- Task-template contracts do not depend on Electron, React, provider SDKs, or concrete storage implementations.
- Runtime schemas are strict and versioned with Zod.
- Runtime behavior is developed test-first.
- Existing `window.onePix.templates` media-rendering behavior remains compatible and distinct from `window.onePix.taskTemplates`.
- Local resources, file paths, task IDs, grants, credentials, workflow snapshots, provider snapshots, and executable pipeline requests cannot be stored in a task template.

---

### Task 1: Versioned task-template domain contract

**Files:**
- Create: `packages/domain/src/task-template.ts`
- Modify: `packages/domain/src/index.ts`
- Test: `packages/domain/test/task-template.test.ts`

**Interfaces:**
- Consumes: `projectIdSchema`, `taskDisplayTitleSchema`, `isoDateTimeSchema` from `@onepix/domain` internals.
- Produces: `taskTemplateIdSchema`, `taskTemplateDraftSchema`, `taskTemplateRecordSchema`, `taskTemplateCreateInputSchema`, `taskTemplateUpdateInputSchema`, `taskTemplateRemoveInputSchema`, `defaultTaskTemplateDraft(kind)`, and their inferred V1 types.

- [ ] **Step 1: Write failing contract tests**

Add table-driven round-trip tests for `agent`, `script`, `assets`, `avatar`, `motion`, `transfer`, and `batch`, plus strict rejection tests for extra keys, `ResourceRef`, file paths, invalid IDs, empty names, oversized strings, reversed word ranges, and out-of-range numeric fields.

```ts
expect(taskTemplateDraftSchema.parse({ kind: "motion", prompt: "镜头缓慢推进" }))
  .toEqual({ kind: "motion", prompt: "镜头缓慢推进" });
expect(taskTemplateDraftSchema.safeParse({
  kind: "motion",
  prompt: "推进",
  resource: { task_id: "task_forbidden" },
}).success).toBe(false);
```

- [ ] **Step 2: Run the contract test and verify RED**

Run: `pnpm vitest run packages/domain/test/task-template.test.ts`

Expected: FAIL because `task-template.ts` and exports do not exist.

- [ ] **Step 3: Implement strict schemas and defaults**

Use a Zod discriminated union with the exact `kind` values and form bounds from the spec. Define create/update/remove command schemas so all callers share one validated shape:

```ts
export const taskTemplateCreateInputSchema = z.object({
  description: taskTemplateDescriptionSchema,
  display_name: taskTemplateNameSchema,
  draft: taskTemplateDraftSchema,
  project_id: projectIdSchema,
  task_display_title: taskDisplayTitleSchema,
}).strict();

export const taskTemplateUpdateInputSchema = z.object({
  description: taskTemplateDescriptionSchema,
  display_name: taskTemplateNameSchema,
  draft: taskTemplateDraftSchema,
  expected_revision: z.number().int().safe().nonnegative(),
  task_display_title: taskDisplayTitleSchema,
  task_template_id: taskTemplateIdSchema,
}).strict();
```

Return deep-frozen default drafts matching existing form defaults (`script` scenes 5/speed 1.2/fps 30/concurrency 1, `assets` duration 30, `avatar` product mode, `batch` scenes 5).

- [ ] **Step 4: Run domain tests and typecheck the package graph**

Run: `pnpm vitest run packages/domain/test/task-template.test.ts packages/domain/test`

Expected: PASS.

- [ ] **Step 5: Commit the contract**

```bash
git add packages/domain/src/task-template.ts packages/domain/src/index.ts packages/domain/test/task-template.test.ts
git commit -m "feat: define task template contracts"
```

### Task 2: Atomic task-template JSON repository

**Files:**
- Create: `packages/persistence/src/task-template-repository.ts`
- Modify: `packages/persistence/src/index.ts`
- Test: `packages/persistence/test/task-template-repository.test.ts`

**Interfaces:**
- Consumes: `TaskTemplateRecordV1`, `TaskTemplateId`, `ProjectId`, and schemas from Task 1; atomic JSON and root-lock helpers in `@onepix/persistence`.
- Produces:

```ts
export interface TaskTemplateRepository {
  create(record: TaskTemplateRecordV1): Promise<TaskTemplateRecordV1>;
  get(id: TaskTemplateId): Promise<TaskTemplateRecordV1 | undefined>;
  list(projectId?: ProjectId): Promise<readonly TaskTemplateRecordV1[]>;
  remove(id: TaskTemplateId, expectedRevision: number): Promise<boolean>;
  update(
    id: TaskTemplateId,
    expectedRevision: number,
    replacement: Omit<TaskTemplateRecordV1, "created_at" | "project_id" | "revision" | "task_template_id">,
  ): Promise<TaskTemplateRecordV1>;
}
export class FsTaskTemplateRepository implements TaskTemplateRepository {}
```

- [ ] **Step 1: Write failing repository tests**

Cover missing-root empty list, canonical create/list/get, stable ID sorting, project filtering, same-name rejection within one project, same-name acceptance across projects, update revision increments, stale update/remove, malformed/duplicate-key index failure, mode `0600`, and failed atomic replacement preserving the prior index.

- [ ] **Step 2: Run the repository test and verify RED**

Run: `pnpm vitest run packages/persistence/test/task-template-repository.test.ts`

Expected: FAIL because `FsTaskTemplateRepository` is not exported.

- [ ] **Step 3: Implement the repository**

Store `{ templates, version: "1.0" }` in `task-templates.json`, parse records with `taskTemplateRecordSchema`, sort by `task_template_id`, lock scope `task-template-index`, and normalize names with `trim().normalize("NFC")`. Export typed errors with codes `TASK_TEMPLATE_NAME_CONFLICT`, `TASK_TEMPLATE_CONFLICT`, and `TASK_TEMPLATE_STORAGE_UNAVAILABLE`; never include paths or candidate data in messages.

- [ ] **Step 4: Run focused persistence and compatibility tests**

Run: `pnpm vitest run packages/persistence/test/task-template-repository.test.ts packages/persistence/test/project-repository.test.ts tests/contract/persistence-v1.contract.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit persistence**

```bash
git add packages/persistence/src/task-template-repository.ts packages/persistence/src/index.ts packages/persistence/test/task-template-repository.test.ts
git commit -m "feat: persist project task templates"
```

### Task 3: Main-process task-template service

**Files:**
- Create: `apps/desktop/src/main/task-template-service.ts`
- Test: `apps/desktop/test/task-template-service.test.ts`

**Interfaces:**
- Consumes: `TaskTemplateRepository`, `ProjectRepository`, create/update/remove schemas, injected clock and `nextTaskTemplateId`.
- Produces:

```ts
export class TaskTemplateService {
  list(projectId?: ProjectId, signal?: AbortSignal): Promise<readonly TaskTemplateRecordV1[]>;
  create(input: TaskTemplateCreateInputV1, signal?: AbortSignal): Promise<TaskTemplateRecordV1>;
  update(input: TaskTemplateUpdateInputV1, signal?: AbortSignal): Promise<TaskTemplateRecordV1>;
  remove(input: TaskTemplateRemoveInputV1, signal?: AbortSignal): Promise<{ readonly removed: true }>;
}
export class TaskTemplateServiceError extends Error {
  readonly code: TaskTemplateServiceErrorCode;
}
```

- [ ] **Step 1: Write failing service tests**

Test project validation, ID/timestamp construction, monotonic timestamps, filtering orphaned records from an unscoped list, missing scoped project, abort-before/after-repository behavior, error-code closure, create/update/delete success, name conflict, stale revision, and not found.

- [ ] **Step 2: Run the service test and verify RED**

Run: `pnpm vitest run apps/desktop/test/task-template-service.test.ts`

Expected: FAIL because the service module does not exist.

- [ ] **Step 3: Implement service orchestration**

Parse every public input, call `signal?.throwIfAborted()` around awaits, verify owner records through `ProjectRepository`, preserve `project_id` on update, and expose only the five stable codes from the spec. For unscoped list, build the current project-ID set and filter orphaned records without deleting them.

- [ ] **Step 4: Run service and project-service tests**

Run: `pnpm vitest run apps/desktop/test/task-template-service.test.ts apps/desktop/test/project-service.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit service**

```bash
git add apps/desktop/src/main/task-template-service.ts apps/desktop/test/task-template-service.test.ts
git commit -m "feat: manage task template revisions"
```

### Task 4: Strict IPC and preload boundary

**Files:**
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Test: `packages/contracts/test/ipc.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: Task 1 schemas and Task 3 service.
- Produces channels `task-template:list`, `task-template:create`, `task-template:update`, `task-template:remove` and `OnePixApi["taskTemplates"]`.

- [ ] **Step 1: Write failing IPC contract tests**

Assert exact request/response parsing, max 500 list records, strict extra-key rejection, safe failure envelopes, and that existing `template:list`/`template:preview` shapes are unchanged.

- [ ] **Step 2: Run contract tests and verify RED**

Run: `pnpm vitest run packages/contracts/test/ipc.test.ts`

Expected: FAIL because task-template channels are absent.

- [ ] **Step 3: Add channels and handler tests**

Extend `IpcHandlerDependencies` with `taskTemplates: Pick<TaskTemplateService, "list" | "create" | "update" | "remove">`. Test trusted sender checks, lifecycle abortion, method routing, response validation, and each stable service error code.

- [ ] **Step 4: Implement handler routes and Main wiring**

Construct `FsTaskTemplateRepository(join(userDataRoot, "onepix", "task-templates"))` and `TaskTemplateService` beside the project service. Generate IDs with `task_template_${randomUUID().replaceAll("-", "").slice(0, 26)}`. Add task-template codes to the closed IPC error mapping without changing project/media mappings.

- [ ] **Step 5: Write failing preload tests**

Verify `Object.keys(window.onePix)` adds only `taskTemplates`, requests are validated before invoke, invalid responses fail closed, and existing `templates` calls still use media channels.

- [ ] **Step 6: Implement preload methods**

```ts
taskTemplates: Object.freeze({
  create: (input) => invoke(ipcChannels.taskTemplateCreate, input),
  list: async (projectId) => (await invoke(
    ipcChannels.taskTemplateList,
    projectId === undefined ? {} : { project_id: projectId },
  )).templates,
  remove: (taskTemplateId, expectedRevision) => invoke(
    ipcChannels.taskTemplateRemove,
    { expected_revision: expectedRevision, task_template_id: taskTemplateId },
  ),
  update: (input) => invoke(ipcChannels.taskTemplateUpdate, input),
}),
```

- [ ] **Step 7: Run all boundary tests**

Run: `pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts`

Expected: PASS.

- [ ] **Step 8: Commit desktop boundary**

```bash
git add packages/contracts/src/ipc.ts apps/desktop/src/main/ipc-handlers.ts apps/desktop/src/main/index.ts apps/desktop/src/preload/api.ts packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
git commit -m "feat: expose task template desktop API"
```

### Task 5: Atomic fresh-task transitions and project quick action

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/workspace/workspace-state.ts`
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx`
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/renderer/workspace-state.test.ts`
- Test: `apps/desktop/test/renderer/project-action-menu.test.tsx`
- Test: `apps/desktop/test/renderer/project-sidebar.test.tsx`

**Interfaces:**
- Consumes: existing project summaries and workspace reducer.
- Produces actions:

```ts
{ type: "new-task.started-for-project"; project_id: ProjectId; display_title: string }
{ type: "new-task.started-from-template"; project_id: ProjectId; display_title: string }
```

and `newTask.draftRevision: number` incremented on every fresh-document action.

- [ ] **Step 1: Write failing reducer tests**

Verify both actions reset unlocked title/output/project/reconfirmation, navigate to New Task, close drawers, increment `draftRevision`, and are no-ops while locked. Verify ordinary `new-task.reset` also increments the revision.

- [ ] **Step 2: Run reducer tests and verify RED**

Run: `pnpm vitest run apps/desktop/test/renderer/workspace-state.test.ts`

Expected: FAIL because the actions and revision do not exist.

- [ ] **Step 3: Implement reducer transitions**

Use a helper `freshNewTask(draftRevision, overrides)` so each transition is one reducer return and localization stays outside the reducer.

- [ ] **Step 4: Write failing project-row interaction tests**

Assert every real project exposes `在{name}中新建任务`, the Other group does not, click calls `onNewTaskForProject(project_id)`, control is disabled with `newTaskDisabled`, and plus does not open the more menu.

- [ ] **Step 5: Implement project plus and App callback**

Place `<Plus size={15}>` before `RowActionMenu`, thread `onNewTaskForProject` and `newTaskDisabled`, clear any pending task-template application, dispatch `new-task.started-for-project`, and set `#tasks`.

- [ ] **Step 6: Run focused workspace/sidebar tests**

Run: `pnpm vitest run apps/desktop/test/renderer/workspace-state.test.ts apps/desktop/test/renderer/project-action-menu.test.tsx apps/desktop/test/renderer/project-sidebar.test.tsx`

Expected: PASS.

- [ ] **Step 7: Commit quick creation**

```bash
git add apps/desktop/src/renderer/src/features/workspace/workspace-state.ts apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer/workspace-state.test.ts apps/desktop/test/renderer/project-action-menu.test.tsx apps/desktop/test/renderer/project-sidebar.test.tsx
git commit -m "feat: start tasks from project rows"
```

### Task 6: Apply typed task templates to all creation modes

**Files:**
- Create: `apps/desktop/src/renderer/src/features/task-templates/task-template-entry.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/NewTaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AssetCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/DigitalHumanForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/ImageToVideoForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/ActionTransferForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/BatchCreateForm.tsx`
- Test: `apps/desktop/test/renderer/new-task-workspace.test.tsx`
- Test: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

**Interfaces:**
- Consumes: `TaskTemplateRecordV1` and `newTask.draftRevision` from prior tasks.
- Produces `TaskTemplateEntryRequest = { readonly requestId: number; readonly template: TaskTemplateRecordV1 }` and optional typed `initialDraft` props on each form.

- [ ] **Step 1: Write failing New Task application tests**

For all seven draft kinds, render a request, assert the matching Agent/direct control is selected, and assert primary stored fields appear. Re-render with the same template and a new request ID and assert the values reset again. For resource modes, assert selected-file outputs remain `未选择`/`无`.

- [ ] **Step 2: Run New Task tests and verify RED**

Run: `pnpm vitest run apps/desktop/test/renderer/new-task-workspace.test.tsx`

Expected: FAIL because task-template requests are unsupported.

- [ ] **Step 3: Implement fresh document remount and mode selection**

Key `TaskWorkspace` by `selection.draftRevision`. Initialize `creationSurface`/`creationKind` from the request (`agent` maps to Agent; other kinds map to direct names). Pass only the matching draft to one form. Keep the existing media `TemplateEntryRequest` behavior for standard rendering styles.

- [ ] **Step 4: Add typed initial values to each form**

Initialize each safe state from `initialDraft ?? defaultTaskTemplateDraft(kind)`. Never initialize resource states, prepared IDs, catalogs, activity, or provider/workflow selections from a task template. Preserve current behavior when `initialDraft` is undefined.

- [ ] **Step 5: Correct Agent workspace title forwarding**

The Agent form currently constructs an internal global `workspace`. Keep `scopedOnePixApi` authoritative and ensure Agent planning receives the current New Task workspace/project title without reintroducing hard-coded `新任务` or global output.

- [ ] **Step 6: Run all creation-form tests**

Run: `pnpm vitest run apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

Expected: PASS. `new-task-workspace.test.tsx` exercises the six direct forms through their public New Task composition; the Agent-specific lifecycle remains covered by its focused file.

- [ ] **Step 7: Commit template application**

```bash
git add apps/desktop/src/renderer/src/features/task-templates/task-template-entry.ts apps/desktop/src/renderer/src/features/tasks apps/desktop/test/renderer
git commit -m "feat: prefill new tasks from templates"
```

### Task 7: Task-template management workbench and sidebar entry

**Files:**
- Create: `apps/desktop/src/renderer/src/features/task-templates/TaskTemplateWorkbench.tsx`
- Create: `apps/desktop/src/renderer/src/features/task-templates/TaskTemplateEditor.tsx`
- Modify: `apps/desktop/src/renderer/src/features/workspace/workspace-state.ts`
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/renderer/task-template-workbench.test.tsx`
- Test: `apps/desktop/test/renderer/project-sidebar.test.tsx`
- Test: `apps/desktop/test/renderer/renderer-app.test.tsx`

**Interfaces:**
- Consumes: `OnePixApi["taskTemplates"]`, project summaries, `defaultTaskTemplateDraft`, and `onUseTemplate(record)`.
- Produces destination `{ kind: "configuration", section: "templates" }`, accessible CRUD manager, and media preview label `渲染样式`.

- [ ] **Step 1: Write failing navigation/catalog tests**

Assert bottom order `模板, 记忆, 知识库, 技能库, 设置`, navigation to the manager, initial all/current-project filter, search, loading/error/empty states, and `渲染样式` on the existing media button.

- [ ] **Step 2: Run workbench/sidebar tests and verify RED**

Run: `pnpm vitest run apps/desktop/test/renderer/task-template-workbench.test.tsx apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/renderer-app.test.tsx`

Expected: FAIL because the manager and destination do not exist.

- [ ] **Step 3: Implement list/filter/search and use action**

Load with generation guards, derive project labels without exposing paths, disable use for unavailable owners or active workflow, and call the App callback that sets a new request ID plus `new-task.started-from-template`.

- [ ] **Step 4: Write failing create/edit/copy/delete tests**

Exercise manual create for representative conditional fields, project required, inline validation, update with expected revision, conflict draft preservation, copy suffix and independent identity, delete confirmation, focus return, and retry after list/mutation failure.

- [ ] **Step 5: Implement editor and mutations**

Use `defaultTaskTemplateDraft` on kind changes. Disable project selection during edit, keep it selectable for create/copy, call `create` for copy, and refresh/replace list entries only after validated success. Use the existing dialog language but add a template-specific max-height scroll body.

- [ ] **Step 6: Integrate App and context**

Add a manager surface branch, clear media preview context when leaving media templates, pass current project as the initial filter, and ensure project removal refreshes manager-visible ownership. Do not add task templates to `WorkspaceScopedOnePixApi` task execution methods beyond read-only prop access.

- [ ] **Step 7: Run manager and app tests**

Run: `pnpm vitest run apps/desktop/test/renderer/task-template-workbench.test.tsx apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx`

Expected: PASS.

- [ ] **Step 8: Commit manager UI**

```bash
git add apps/desktop/src/renderer/src/features/task-templates apps/desktop/src/renderer/src/features/workspace/workspace-state.ts apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer/task-template-workbench.test.tsx apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx
git commit -m "feat: manage project task templates"
```

### Task 8: Rename geometry repair and shared control polish

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/test/renderer-layout.electron.spec.ts`
- Test: `apps/desktop/test/renderer/project-action-menu.test.tsx`

**Interfaces:**
- Consumes: existing `InlineRename`, project row grid, dialogs, and task-template editor markup.
- Produces project modifier `.inline-rename--project` (or equivalent explicit placement) and shared bounded-control/dialog rules.

- [ ] **Step 1: Add a failing real-Electron rename geometry assertion**

Enter project rename at the 184px sidebar minimum and measure row/input/sidebar rectangles. Assert row height is one control row (tolerance at most 2px), input right edge is inside the sidebar, input width is positive, and document scroll width does not grow.

- [ ] **Step 2: Run layout test and verify RED**

Run: `pnpm vitest run --config vitest.renderer-layout.config.ts apps/desktop/test/renderer-layout.electron.spec.ts`

Expected: FAIL on current two-row project rename geometry.

- [ ] **Step 3: Repair inline placement**

Give `InlineRename` a project placement class and place it on `grid-column: 2 / -1` in the existing row. Use `grid-template-columns: minmax(0, 1fr) 30px 30px`, `min-width: 0`, `max-width: 100%`, and `box-sizing: border-box`. Leave task rename placement unchanged except for shared bounds.

- [ ] **Step 4: Add measured control/dialog assertions**

In the Electron fixture, open the task-template editor, create-project dialog, a confirmation dialog, New Task controls, Library form, History toolbar, and Provider settings at supported widths. Assert each visible form control is contained by its owning grid/dialog and dialogs are viewport-bounded with an internally scrollable body at 390x844.

- [ ] **Step 5: Apply only evidence-backed CSS repairs**

Normalize `box-sizing`, `min-width: 0`, 34-36px ordinary control height, 30-32px icon rhythm, wrapping/truncation, and dialog `max-inline-size`/`max-block-size` for failing surfaces. Preserve intentional textarea/range sizes and existing theme tokens.

- [ ] **Step 6: Run unit and Electron layout suites**

Run: `pnpm vitest run apps/desktop/test/renderer/project-action-menu.test.tsx && pnpm test:renderer-layout`

Expected: PASS at 390, 759, 900, and 1280 fixtures in light and dark checks covered by the suite.

- [ ] **Step 7: Commit UI repairs**

```bash
git add apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer-layout.electron.spec.ts apps/desktop/test/renderer/project-action-menu.test.tsx
git commit -m "fix: bound sidebar and dialog controls"
```

### Task 9: Full verification, review, and handoff

**Files:**
- Modify only files required by verified failures.

**Interfaces:**
- Consumes: complete implementation and approved specification.
- Produces: fresh evidence, no unresolved requirement gaps, and a clean handoff from detached HEAD.

- [ ] **Step 1: Run focused feature suite**

Run:

```bash
pnpm vitest run packages/domain/test/task-template.test.ts packages/persistence/test/task-template-repository.test.ts apps/desktop/test/task-template-service.test.ts packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/renderer/workspace-state.test.ts apps/desktop/test/renderer/project-action-menu.test.tsx apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer/task-template-workbench.test.tsx apps/desktop/test/renderer/renderer-app.test.tsx
```

Expected: PASS.

- [ ] **Step 2: Run static and full regression verification**

Run: `pnpm typecheck && pnpm test && pnpm build && pnpm test:renderer-layout`

Expected: all commands exit 0. If the pre-existing lockfile mismatch prevents dependency installation, do not rewrite unrelated dependency state; report it separately and use the existing workspace runtime for tests.

- [ ] **Step 3: Perform visual inspection**

Inspect light and dark task-template catalog/editor, every editor kind, project plus, project rename at 184px, compact/medium drawers, create/delete dialogs, Library forms, History toolbar, and Provider settings. Capture screenshots only when they materially document a geometry decision.

- [ ] **Step 4: Run requirement-by-requirement self-review**

Check every numbered requirement and every acceptance bullet in the spec. Search for stale product-facing `模板` copy that still refers to media rendering where `渲染样式` is intended, and verify no task-template record can carry forbidden resource fields.

- [ ] **Step 5: Use `superpowers:requesting-code-review` and address findings**

Review contracts/security boundary, persistence concurrency, IPC fail-closed behavior, stale async guards, form remount/application behavior, accessibility, and responsive geometry. Fix findings one at a time with focused regression tests.

- [ ] **Step 6: Commit final verified fixes**

```bash
git add -u
git commit -m "fix: complete task template verification"
```

- [ ] **Step 7: Finish the detached worktree handoff**

Use `superpowers:finishing-a-development-branch`. Report commits and fresh command results, and instruct the user to use Codex App `Create branch` with suggested name `codex/task-template-ui-polish` or `Hand off to local`; do not claim a branch or PR was created from detached HEAD.
