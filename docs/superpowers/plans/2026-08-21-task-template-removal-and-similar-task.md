# Task Template Removal and Similar Task Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove task-template management and let users initialize the existing new-task forms from a supported history task.

**Architecture:** Form defaults move into a storage-free domain draft module. History projection produces a strict renderer-safe `TaskCreationPresetV1`; `App` holds a request-keyed in-memory entry and routes it through `NewTaskWorkspace` to the matching form. Task-owned media and execution outputs never enter the preset.

**Tech Stack:** TypeScript 7, Zod 4, React 19, Electron IPC/preload, Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-08-21-task-reuse-and-render-style-v2-design.md`

## Global Constraints

- Product-facing copy must use `onePix` and `一素` only.
- Renderer code cannot access Node.js, arbitrary IPC, secrets, or filesystem paths.
- Task-template data receives no migration and no deletion; the old directory is simply no longer used.
- Reuse is in-memory only: no task copy, persisted draft, output copy, or automatic execution.
- Task-scoped image, video, audio, BGM, and reference-audio inputs remain empty.
- JSON task artifacts and the deterministic pipeline remain unchanged.
- All behavior changes follow a witnessed red-green-refactor cycle.

---

### Task 1: Storage-free task creation drafts

**Files:**
- Create: `packages/domain/src/task-creation-draft.ts`
- Create: `packages/domain/test/task-creation-draft.test.ts`
- Modify: `packages/domain/src/index.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AssetCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/DigitalHumanForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/ImageToVideoForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/ActionTransferForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/BatchCreateForm.tsx`

**Interfaces:**
- Produces: `TaskCreationDraftV1`, `TaskCreationKind`, and `defaultTaskCreationDraft<Kind>(kind)`.
- Preserves: the current seven default values and discriminants used by task forms.

- [ ] **Step 1: Write the failing domain behavior test**

```ts
import { defaultTaskCreationDraft, taskCreationDraftSchema } from "../src/index.js";

it("provides isolated strict defaults without a template identity", () => {
  const first = defaultTaskCreationDraft("script");
  const second = defaultTaskCreationDraft("script");
  expect(first).toEqual({
    bgm_mode: "loop",
    bgm_volume: 0.2,
    concurrency: 1,
    fps: 30,
    kind: "script",
    max_prompt_words: 60,
    min_prompt_words: 30,
    mode: "generate",
    n_scenes: 5,
    speech_speed: 1.2,
    split_mode: "paragraph",
    text: "",
    title: "",
  });
  expect(first).not.toBe(second);
  expect(taskCreationDraftSchema.safeParse({ ...first, task_template_id: "x" }).success)
    .toBe(false);
});
```

- [ ] **Step 2: Run the test and witness the missing-export failure**

Run: `pnpm vitest run packages/domain/test/task-creation-draft.test.ts`

Expected: FAIL because `defaultTaskCreationDraft` and `taskCreationDraftSchema` do not exist.

- [ ] **Step 3: Implement the storage-free schema and defaults**

Move the seven discriminated draft schemas and default values from `task-template.ts` into `task-creation-draft.ts`. Export only creation terminology:

```ts
export const taskCreationDraftSchema = z.discriminatedUnion("kind", [
  agentDraftSchema,
  scriptDraftSchema,
  assetsDraftSchema,
  avatarDraftSchema,
  motionDraftSchema,
  transferDraftSchema,
  batchDraftSchema,
]);

export type TaskCreationDraftV1 = z.infer<typeof taskCreationDraftSchema>;
export type TaskCreationKind = TaskCreationDraftV1["kind"];

export function defaultTaskCreationDraft<Kind extends TaskCreationKind>(
  kind: Kind,
): Extract<TaskCreationDraftV1, { readonly kind: Kind }> {
  return structuredClone(defaults[kind]) as Extract<
    TaskCreationDraftV1,
    { readonly kind: Kind }
  >;
}
```

Update the seven forms to import `TaskCreationDraftV1` and `defaultTaskCreationDraft` while preserving their current props and defaults.

- [ ] **Step 4: Run focused domain and form tests**

Run: `pnpm vitest run packages/domain/test/task-creation-draft.test.ts apps/desktop/test/renderer/new-task-workspace.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit the draft boundary**

```bash
git add packages/domain/src/task-creation-draft.ts packages/domain/test/task-creation-draft.test.ts packages/domain/src/index.ts apps/desktop/src/renderer/src/features/tasks
git commit -m "refactor: separate task creation drafts from templates"
```

### Task 2: Strict history-to-creation projection

**Files:**
- Create: `packages/contracts/src/task-creation.ts`
- Create: `packages/contracts/test/task-creation.test.ts`
- Create: `apps/desktop/src/utility/history/task-creation-preset.ts`
- Create: `apps/desktop/test/history-task-creation-preset.test.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/history.ts`
- Modify: `packages/contracts/src/history-utility.ts`
- Modify: `apps/desktop/src/utility/history/project-history.ts`

**Interfaces:**
- Consumes: validated current pipeline inputs from `HistoryStoredBundle.metadata.input`.
- Produces: optional `creation_preset: TaskCreationPresetV1` on history detail.
- Produces: `projectTaskCreationPreset(bundle, context)` which either returns one strict preset or `undefined`.

- [ ] **Step 1: Write failing contract tests**

```ts
it("rejects task resources and unknown fields from creation presets", () => {
  expect(taskCreationPresetSchema.safeParse({
    draft: {
      kind: "motion",
      prompt: "镜头缓慢推进",
      images: [{ task_id: "task_old" }],
    },
    kind: "motion",
    schema_version: 1,
    source_task_id: "task_source",
    task_display_title: "来源 · 新任务",
    warnings: ["需要重新选择图片"],
  }).success).toBe(false);
});
```

Add literal success fixtures for `script`, `assets`, `avatar`, `motion`, and `transfer`, including exact template refs and safe provider selections where applicable.

- [ ] **Step 2: Run contract tests and witness the missing schema**

Run: `pnpm vitest run packages/contracts/test/task-creation.test.ts`

Expected: FAIL because `taskCreationPresetSchema` is not exported.

- [ ] **Step 3: Implement the strict preset contract**

Define a schema-version-1 discriminated union whose draft fields contain reusable form values only. Extend the creation draft variants with optional safe execution selections and exact template state rather than raw pipeline input:

```ts
export const taskCreationPresetSchema = z.object({
  draft: reusableTaskCreationDraftSchema,
  kind: z.enum(["script", "assets", "avatar", "motion", "transfer"]),
  project_id: projectIdSchema.optional(),
  schema_version: z.literal(1),
  source_task_id: taskIdSchema,
  task_display_title: taskDisplayTitleSchema,
  warnings: z.array(normalizedRendererTextSchema.pipe(z.string().max(256))).max(8),
}).strict().superRefine((value, context) => {
  if (value.draft.kind !== value.kind) {
    context.addIssue({ code: "custom", path: ["draft", "kind"], message: "Preset kind mismatch" });
  }
});
```

Provider selections and parameter records use the existing strict application schemas. Resource refs are absent from every reusable draft variant.

- [ ] **Step 4: Write failing projection tests for all supported pipelines**

Create literal `HistoryStoredBundle` fixtures and assert:

```ts
const preset = projectTaskCreationPreset(standardBundle, {
  display_title: "春季发布",
  project_id: PROJECT_ID,
});
expect(preset).toMatchObject({
  draft: {
    kind: "script",
    template: STANDARD_TEMPLATE,
    text: "春日脚本",
    title: "春季发布",
  },
  kind: "script",
  project_id: PROJECT_ID,
  task_display_title: "春季发布 · 新任务",
});
expect(JSON.stringify(preset)).not.toContain("res_");
```

Also assert `undefined` for legacy, unknown, missing metadata, and invalid input; assert warnings for every omitted media category.

- [ ] **Step 5: Run projection tests and witness missing behavior**

Run: `pnpm vitest run apps/desktop/test/history-task-creation-preset.test.ts`

Expected: FAIL because `projectTaskCreationPreset` does not exist.

- [ ] **Step 6: Implement pipeline-specific projection**

Parse each metadata input with its exact application input schema. Build the matching reusable draft field-by-field. Never spread raw input. Convert nullable media-bearing speech/BGM values into resource-free values and append localized-safe English utility warnings that the main projection already permits. Return `undefined` on any parse failure.

Add `creation_preset` to utility and renderer history detail schemas and populate it from `projectHistoryBundle`.

- [ ] **Step 7: Run projection and history suites**

Run: `pnpm vitest run packages/contracts/test/task-creation.test.ts apps/desktop/test/history-task-creation-preset.test.ts apps/desktop/test/project-history.test.ts`

Expected: PASS.

- [ ] **Step 8: Commit the projection boundary**

```bash
git add packages/contracts/src packages/contracts/test/task-creation.test.ts apps/desktop/src/utility/history apps/desktop/test/history-task-creation-preset.test.ts apps/desktop/test/project-history.test.ts
git commit -m "feat: project history tasks into creation presets"
```

### Task 3: Task-row action and form hydration

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/task-creation-entry.ts`
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx`
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/NewTaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: all seven task form files under `apps/desktop/src/renderer/src/features/tasks/`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer-app.test.tsx`
- Test: `apps/desktop/test/renderer/new-task-workspace.test.tsx`
- Test: `apps/desktop/test/renderer-layout-runtime.test.ts`

**Interfaces:**
- Consumes: `HistoryDetailV1.creation_preset` from the existing `history.get` API.
- Produces: `TaskCreationEntryRequest { preset, requestId }` held only by `App`.
- Produces: `onNewTaskFromHistory(taskId)` callback passed from `App` to `ProjectTree`.

- [ ] **Step 1: Write the failing task-row interaction test**

Render a project containing one supported task, click **基于此任务新建**, and assert the real application behavior:

```ts
fireEvent.click(await screen.findByRole("button", { name: "基于春季发布新建任务" }));
await screen.findByRole("heading", { name: "新建任务" });
expect(screen.getByLabelText("项目")).toHaveValue(PROJECT_ID);
expect(screen.getByLabelText("任务标题")).toHaveValue("春季发布 · 新任务");
expect(screen.getByLabelText("脚本内容")).toHaveValue("春日脚本");
expect(screen.getByRole("status")).toHaveTextContent("需要重新选择");
```

Add a failure case where `history.get` rejects and the row shows `workspace.task.reuseFailed` without navigating.

- [ ] **Step 2: Run the renderer test and witness the missing button**

Run: `pnpm vitest run apps/desktop/test/renderer-app.test.tsx`

Expected: FAIL because no **基于此任务新建** action exists.

- [ ] **Step 3: Implement in-memory entry routing**

Add a request-key helper:

```ts
export interface TaskCreationEntryRequest {
  readonly preset: TaskCreationPresetV1;
  readonly requestId: number;
}

export function taskCreationEntryRequest(
  preset: TaskCreationPresetV1,
  requestId: number,
): TaskCreationEntryRequest {
  if (!Number.isSafeInteger(requestId) || requestId < 1) throw new TypeError("Invalid request ID");
  return Object.freeze({ preset, requestId });
}
```

In `TaskRow`, add a plus icon before `RowActionMenu`, hide it for `legacy-history`, load `api.history.get(task_id)` on click, and call the new callback only when `creation_preset` exists. Disable it while loading.

In `App`, validate that the projected project still exists, set the new-task project/title/kind, store the entry, and navigate. Clear the entry for ordinary new-task and project-plus actions.

- [ ] **Step 4: Hydrate every matching form from the reusable variant**

Pass the request through `NewTaskWorkspace` and `TaskWorkspace`. Remount by `requestId`. Each form initializes the fields it owns, including exact template parameters and capability selections. After the live capability catalog loads, keep a projected selection only if the exact profile/model/workflow remains available; otherwise clear it and append the stale-selection notice.

Media input state always initializes empty, even if the source task contained resources.

- [ ] **Step 5: Run renderer and layout tests**

Run: `pnpm vitest run apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit the reuse UI**

```bash
git add apps/desktop/src/renderer/src apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts
git commit -m "feat: create similar tasks from history"
```

### Task 4: Remove task-template infrastructure

**Files:**
- Delete: `packages/domain/src/task-template.ts`
- Delete: `packages/domain/test/task-template.test.ts`
- Delete: `packages/persistence/src/task-template-repository.ts`
- Delete: `packages/persistence/test/task-template-repository.test.ts`
- Delete: `apps/desktop/src/main/task-template-service.ts`
- Delete: `apps/desktop/test/task-template-service.test.ts`
- Delete: `apps/desktop/src/renderer/src/features/task-templates/`
- Delete: `apps/desktop/test/renderer/task-template-workbench.test.tsx`
- Modify: `packages/domain/src/index.ts`
- Modify: `packages/persistence/src/index.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/onepix-user-data-bootstrap.ts`
- Modify: `apps/desktop/src/shared/onepix-user-data-layout.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx`
- Modify: `apps/desktop/src/renderer/src/features/workspace/workspace-state.ts`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: affected desktop fixtures and tests reported by `rg`.

**Interfaces:**
- Consumes: `TaskCreationDraftV1` from Task 1; no production caller retains task-template types.
- Produces: configuration navigation order `样式`, `记忆`, `知识`, `技能`, `设置`.

- [ ] **Step 1: Write failing navigation and preload tests**

Change the behavioral assertions so the configuration navigation contains no **模板** item and the preload surface contains no `taskTemplates` API:

```ts
expect(within(screen.getByTestId("configuration-nav")).queryByText("模板")).toBeNull();
expect(Object.hasOwn(api, "taskTemplates")).toBe(false);
```

The production change that makes these tests pass is removal of the feature surface, not a source-text grep.

- [ ] **Step 2: Run tests and witness the still-present feature**

Run: `pnpm vitest run apps/desktop/test/preload-api.test.ts apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx`

Expected: FAIL because the API and navigation still expose task templates.

- [ ] **Step 3: Remove infrastructure and update fixtures**

Delete the files above, remove task-template exports/channels/handlers/bootstrap roots/API/navigation/localization/CSS, and update IPC/preload/layout fixtures to omit the surface. Do not add a migration and do not delete users' existing task-template directories.

Use `rg -l "taskTemplates|TaskTemplate|task-template|task_template_" apps packages` to identify remaining production references. Keep only historical design documentation where the old feature is intentionally described.

- [ ] **Step 4: Run focused removal verification**

Run: `pnpm vitest run packages/domain/test packages/contracts/test/ipc.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/onepix-user-data-layout.test.ts apps/desktop/test/onepix-user-data-bootstrap.test.ts apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx`

Expected: PASS with zero task-template runtime surface.

- [ ] **Step 5: Run typecheck**

Run: `pnpm typecheck`

Expected: exit 0.

- [ ] **Step 6: Commit removal**

```bash
git add -A
git commit -m "refactor: remove task template management"
```

