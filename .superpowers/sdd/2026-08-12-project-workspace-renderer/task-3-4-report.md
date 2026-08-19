# Renderer Tasks 3–4 report — Project sidebar and project-aware New Task

## Scope and base

- Base: `5ed08ed` (`feat: add resizable adaptive workspace shell`).
- Implemented Renderer plan Tasks 3–4 only: the folder-backed Project/Other sidebar,
  compact project/task actions, bottom-pinned configuration navigation, and the
  project-aware New Task authority boundary.
- Preserved both Task 1–2 resize separators and their clamp/keyboard/reset behavior.
  Existing direct, batch, Agent, template, History, provider settings, update, and
  health surfaces remain mounted and usable.
- Did not implement the File panel, task metric header, drawers, themes, or library
  CRUD. No native, release, configuration-library, legacy, or ledger file was
  changed.

## RED evidence

All production behavior started from a failing collection/assertion, and review
corrections were reproduced before implementation.

1. Project sidebar/action surface:

   `pnpm vitest run apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/project-action-menu.test.tsx`

   Initial collection failed in both files because the project components did not
   exist (`2 failed files`, `0 collected tests`). The first implementation passed
   `11/11`; later race, refresh, and failure-isolation cases expanded the final set
   to `16/16`.

2. New Task workspace:

   `pnpm vitest run apps/desktop/test/renderer/new-task-workspace.test.tsx`

   Initial collection failed because `NewTaskWorkspace` and its scoped adapter did
   not exist. Subsequent focused REDs proved optional-project/output transitions,
   missing-project blocking, direct/batch/Agent authority, lock immutability, and
   all six manual entries before their implementations passed.

3. App integration:

   `pnpm vitest run apps/desktop/test/renderer-app.test.tsx`

   The exact integration assertion initially failed because the real `Projects`
   heading/sidebar and project-aware start argument were absent. The final App suite
   passes `61/61`, including preservation of both separators, all existing surfaces,
   project-bound direct start, global Batch start, and terminal grouped-History
   refresh.

4. Required workspace at Preload:

   `pnpm vitest run apps/desktop/test/preload-api.test.ts apps/desktop/test/ipc-handlers.test.ts`

   Before the correction, calls omitting workspace resolved through a silent global
   fallback instead of rejecting. The RED required both task and batch omissions to
   fail with `M1_PRELOAD_INVALID_REQUEST` and make no IPC invocation. The final
   closed Preload/Main set passes `146/146`.

5. Review: stable adapter and explicit reconfirmation:

   `pnpm vitest run apps/desktop/test/renderer/new-task-workspace.test.tsx`

   Exact RED: `2 failed`, `7 passed`. Editable title/project changes caused three
   `task.prepare` calls instead of one, and a removed-project draft could still
   enable Agent Plan without explicitly reconfirming global output. The stable
   adapter and `reconfirmOutput` gate corrected both.

6. Review: project list/create race:

   `pnpm vitest run apps/desktop/test/renderer/project-sidebar.test.tsx`

   A deferred initial list resolved after create and removed the new project
   (`1 failed`, `8 passed`). The strengthened replay also proved that simply
   invalidating the first list would lose pre-existing projects. Create now commits
   one optimistic row, advances the generation, and starts a newer authoritative
   list; refresh failure retains the current tree.

7. Review: revision/relocation race:

   A deferred relocation followed by successful rename reproduced the stale result
   replacing the newer project revision. `projectsRef` and an exact expected-revision
   guard now reject the late relocation without losing rename draft/success state.

8. Review: grouped-History freshness:

   `pnpm vitest run apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/project-action-menu.test.tsx`

   Exact RED: `3 failed`, `13 passed`. Project removal left the stable Other group
   cached, an external terminal refresh did not reload expanded groups, and the
   strengthened create/list replay lost either the existing or created row. Local
   project-removal and App execution-terminal revisions now reload only mounted,
   expanded groups through the same bounded History query. Final: `16/16`.

9. Review: project-list failure isolation:

   `pnpm vitest run apps/desktop/test/renderer/project-sidebar.test.tsx`

   Exact RED: `1 failed`, `9 passed`. Initial `project.list` failure hid virtual
   Other and its History tasks. Loading/error status now renders alongside
   `ProjectTree projects={projects ?? []}`, and a refresh failure retains a previously
   loaded tree.

10. Review: medium responsive containment:

    `env DEBUG_PRINT_LIMIT=300 pnpm vitest run --config vitest.renderer-layout.config.ts apps/desktop/test/renderer-layout.electron.spec.ts --reporter=dot`

    The new 800px medium viewport first failed with the main/band content clipped by
    the fixed three-column New Task minima (`1 failed`, `8 passed`). After that was
    corrected, the same gate exposed the existing two-column template grid exceeding
    the center by four pixels. Both grids collapse at the existing 859px breakpoint.
    Final real Electron result: `9/9`.

No sleep-based focus, race, or concurrency assertion was added. Deferred promises,
generation keys, React `act`, and real Electron geometry provide the ordering
evidence.

## Implementation and invariants

### Project and Other sidebar

- The sidebar is exactly `auto auto minmax(0,1fr) auto`: compact New Task, Project
  heading plus FolderPlus, independently scrollable Project/Other tree, then the
  vertical `Memory / Knowledge / Skill library / Settings` navigation. There is no
  configuration region title.
- The create gesture receives only an opaque selection ID plus derived display name.
  Cancel creates nothing, submit is one-shot, expiry supports re-pick, and no path is
  exposed to Renderer.
- Project keys and task keys are opaque IDs. Missing/unreadable projects stay visible,
  show unavailable state, disable project output, and retain relocate/remove actions.
- Project/task menus use MoreHorizontal. Menu DOM contains icon-only Pencil/Trash2
  buttons; full action copy exists only in accessible labels/titles. Tab order,
  Escape close, and trigger-focus return are deterministic.
- Inline conflict keeps the exact draft, input, focus, and one inline error. A stale
  relocate result cannot overwrite a newer rename revision.
- Removal confirms that disk files stay and tasks move to Other. Running delete is
  disabled; completed delete reuses bounded History deletion.
- Other always uses the real `{kind:"other"}` History query. Project groups load only
  when expanded with `{kind:"project", project_id}` and filtering therefore occurs
  in Foundation before page 1/page size 20. Project-list failure never hides Other.
- Project removal and execution terminal transitions advance bounded refresh keys so
  already-expanded groups reflect reassignment/new completion without polling.

### New Task authority

- Smart is the default and Manual keeps all six existing direct modes. Compact task
  title, optional project, and output controls sit before the existing forms.
- No project exposes global output only. An available project selects/recommends
  project output while preserving the global choice. Clearing forces global.
  Missing/unreadable projects and removed-project reconfirmation fail closed.
- The scoped adapter has stable React identity, so typing a title or changing context
  cannot retrigger existing `task.prepare`/catalog effects or clear selected media.
  A layout effect publishes only the latest committed workspace to the adapter.
- Every `task.start`, `batch.start`, and `agent.plan` call copies and freezes its own
  immutable `{display_title, project_id?, output_policy}` snapshot at the invocation
  boundary. Agent input workspace is overwritten by this trusted snapshot.
- Direct/Batch/Agent active transition locks title/project/output for the execution.
  Reset restores a fresh unlocked global draft. Completion refreshes grouped History.
- Preload task and batch workspace parameters are required. Omitted or invalid values
  reject before IPC; intentional non-Renderer callers pass an explicit global value.

### Compatibility and Renderer boundary

- The six direct forms changed only their local API type to the workspace-scoped
  facade; they do not each inject authority and their validations/start payloads are
  unchanged.
- TaskWorkspace gained only a context-controls slot plus Smart/Manual product copy.
  Template handoff, Agent review, activity subscriptions, cancellation/resume, and
  workflow-active behavior remain intact.
- The Electron fixture was updated to the real top-level Agent/Project bridge shape,
  explicitly chooses Manual for legacy form geometry, and positively asserts
  intentional sidebar ellipsis separately from unexpected clipping.
- Renderer imports no Node/Electron module, accesses no arbitrary IPC, path, provider
  secret, or filesystem authority.

## Final verification

- Sidebar/action command: `2 files`, `16 passed`.
- Brief New Task/Agent/App command: `3 files`, `75 passed`. The repository's default
  Vitest include does not collect `tests/renderer-layout`; its exact layout file was
  therefore also run with the dedicated config: `1 file`, `6 passed`.
- Localization/workspace command: `4 files`, `37 passed`.
- Closed Preload/IPC command: `2 files`, `146 passed`.
- Directly affected contracts/Agent/Project/Foundation History command: `4 files`,
  `123 passed`.
- Real Electron layout, including 320/390 compact, 800 medium, and 1280/3840 wide:
  `1 file`, `9 passed`.
- `pnpm typecheck`: passed.
- `pnpm --filter @onepix/desktop build`: passed (Main 1,689 modules, Preload 182,
  Renderer 1,963); only the existing media dynamic/static import warning was emitted.
- `git diff --check`: passed.
- The brief's exact Renderer scan returned only 14 lexical `profile:` false positives
  for the substring `file:` in unchanged `ProviderSettings.tsx`; no `node:`,
  `electron`, standalone `file:`, `root_path`, or `absolutePath` authority exists in
  the changed Renderer path.

## Independent review

The first bounded review found no Critical issue and seven proven Important classes:
stable scoped-API identity, removed-project reconfirmation, create/list merging,
medium-width containment, removal/completion group refresh, and project-list failure
isolation. Each was reproduced with the REDs above and corrected test-first.

The final independent read-only review returned `READY`, zero Critical and zero
Important. Its independent verification passed `11 files / 274 tests`, typecheck,
`git diff --check 5ed08ed --`, and the Renderer Node/arbitrary-IPC/secret boundary
scan. It explicitly rechecked required Preload authority, per-start frozen snapshots,
all project/history interleavings, Other failure isolation, and responsive layout.
