# Task Status Bar, Context Rail, and Language Selector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the selected-task resource bar central-column-only, add a real 40px/260px context collapse state, and replace language buttons with a system-first select.

**Architecture:** The workspace reducer owns context visibility separately from numeric resize preferences. `WorkspaceShell` becomes a full-height three-column grid whose central column optionally owns the existing `TaskResourceStatus`; `App` supplies that node only for an existing selected task. `LanguagePreference` remains a thin `LocaleProvider` consumer and changes only its accessible input control.

**Tech Stack:** React 19, TypeScript strict mode, Vitest + Testing Library, Electron layout tests, CSS Grid, lucide-react.

## Global Constraints

- Product-facing copy must use `onePix` or `一素` only.
- Renderer code must not access Node.js, arbitrary IPC, provider secrets, FFmpeg, or unrestricted filesystem APIs.
- Wide layout uses a `40px` collapsed context rail, a `260px` expanded default, and a `640px` minimum central workspace.
- Only an existing selected task renders the task status bar.
- New Task and every non-task route render without a status row.
- Language options are ordered Follow system, Simplified Chinese, English.
- All runtime behavior changes follow RED→GREEN test-first development.

---

### Task 1: Model an explicit context collapse state

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/workspace/workspace-state.ts`
- Test: `apps/desktop/test/renderer/workspace-state.test.ts`

**Interfaces:**
- Produces: `WorkspaceState.contextCollapsed: boolean`
- Produces: `WorkspaceAction` variants `{ type: "context.collapse" }` and `{ type: "context.expand"; viewport_width: number }`
- Preserves: `WorkspacePanelWidths.context` for drag calculations while expanded; expand resets it to `WORKSPACE_PANEL_DEFAULTS.context`.

- [ ] **Step 1: Write failing reducer tests**

Add behavior tests that start from a wide initial state and assert these literal outcomes:

```ts
const collapsed = reduceWorkspaceState(initialWorkspaceState({ viewportWidth: 1280 }), {
  type: "context.collapse",
});
expect(collapsed.contextCollapsed).toBe(true);

const expanded = reduceWorkspaceState(
  { ...collapsed, panelWidths: { context: 420, sidebar: 220 } },
  { type: "context.expand", viewport_width: 1280 },
);
expect(expanded.contextCollapsed).toBe(false);
expect(expanded.panelWidths.context).toBe(260);
```

Also assert that route navigation preserves `contextCollapsed` and viewport transitions do not create a collapsed overlay drawer.

- [ ] **Step 2: Verify RED**

Run:

```bash
node node_modules/vitest/vitest.mjs run apps/desktop/test/renderer/workspace-state.test.ts
```

Expected: failures because `contextCollapsed`, `context.collapse`, and `context.expand` do not exist.

- [ ] **Step 3: Implement the minimal reducer state**

Initialize `contextCollapsed: false`; set it on collapse; clear it and clamp the context width from the exact default on expand:

```ts
case "context.collapse":
  return { ...state, contextCollapsed: true };
case "context.expand":
  return {
    ...state,
    contextCollapsed: false,
    panelWidths: clampWorkspacePanelWidths(
      { ...state.panelWidths, context: WORKSPACE_PANEL_DEFAULTS.context },
      action.viewport_width,
      "context",
    ),
  };
```

- [ ] **Step 4: Verify GREEN**

Run the Task 1 command and require all tests to pass.

- [ ] **Step 5: Commit Task 1**

```bash
git add apps/desktop/src/renderer/src/features/workspace/workspace-state.ts apps/desktop/test/renderer/workspace-state.test.ts
git commit -m "fix: model context panel collapse"
```

---

### Task 2: Make the three columns full height and the context rail real

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/workspace/WorkspaceShell.tsx`
- Modify: `apps/desktop/src/renderer/src/features/workspace/WorkspaceContextPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/renderer/workspace-shell.test.tsx`
- Test: `apps/desktop/test/renderer/workspace-context-panel.test.tsx`
- Test: `apps/desktop/test/renderer-app.test.tsx`
- Test: `apps/desktop/test/renderer-layout.electron.spec.ts`

**Interfaces:**
- `WorkspaceShell` consumes `contextCollapsed: boolean`, optional `taskStatus: React.ReactNode`, `onContextCollapse()`, and `onContextExpand()`.
- `WorkspaceShell` keeps existing narrow-drawer callbacks and resize callbacks.
- `App` passes a `TaskResourceStatus` node only when `workspace.destination.kind === "task"`.
- `WorkspaceContextPanel.onCollapse` remains intent-only and no longer dispatches a numeric resize.

- [ ] **Step 1: Write failing shell and App tests**

Name each observable break:

1. New Task and non-task destinations have no `Task resource status` and no `Workspace header` banner.
2. Selecting a real task renders one `Task resource status` inside the central workspace before History, with all six metrics.
3. No `.brand-icon` or `onePix / 一素` link exists in the task status row.
4. Collapsing unmounts context content and the context separator, exposes an `Expand context panel` button, and publishes a `40px` context column.
5. Expanding restores the context width to literal `260px` and remounts context content.
6. Medium and compact layouts expose their drawer buttons even when `taskStatus` is absent.

Use `ShellHarness` state instead of asserting callback mocks. For App, drive the real sidebar selection and assert the real `TaskResourceStatus` projection.

- [ ] **Step 2: Verify RED**

Run:

```bash
node node_modules/vitest/vitest.mjs run \
  apps/desktop/test/renderer/workspace-shell.test.tsx \
  apps/desktop/test/renderer/workspace-context-panel.test.tsx \
  apps/desktop/test/renderer-app.test.tsx
```

Expected: failures showing the current always-present branded header and the fake 220px collapse.

- [ ] **Step 3: Implement the shell structure**

Replace the root header row with a single full-height layout. In the center column, render:

```tsx
<div className="workspace-center">
  {taskStatus === undefined ? null : (
    <div className="workspace-task-status">{taskStatus}</div>
  )}
  <main className="app-shell workspace-main">{main}</main>
</div>
```

For wide context, render either the full aside plus separator or a rail:

```tsx
{contextCollapsed ? (
  <aside className="workspace-context-rail">
    <button aria-label={t("workspace.context.expand")} ... />
  </aside>
) : (
  <aside className="workspace-context">{context}</aside>
)}
```

Keep medium/compact drawers and add icon-only floating drawer triggers when their corresponding persistent column is absent. Do not render a replacement full-width header.

- [ ] **Step 4: Wire App and remove duplicate task status**

Create `taskStatus` only from a selected task:

```tsx
const taskStatus = selectedTaskId === undefined ? undefined : (
  <TaskResourceStatus
    api={api.history}
    projectName={taskProject?.display_name}
    refreshKey={`${historyRefreshRevision}:${selectedHistoryDetail?.summary.updated_at ?? "loading"}`}
    taskId={selectedTaskId}
    taskTitle={selectedHistoryDetail?.summary.title ?? selectedTaskId}
  />
);
```

Remove the same node from `historySurface`. Dispatch `context.collapse` from both file and library detail panels, and `context.expand` from the rail.

- [ ] **Step 5: Implement CSS and localized labels**

Use a full-height grid with a conditional context custom property:

```css
.workspace-root { height: 100dvh; overflow: hidden; }
.workspace-layout {
  display: grid;
  grid-template-columns: var(--workspace-sidebar-width) minmax(640px, 1fr) var(--workspace-context-column-width);
  height: 100%;
}
.workspace-center { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; }
.workspace-center:not(:has(.workspace-task-status)) { grid-template-rows: minmax(0, 1fr); }
.workspace-context-rail { width: 40px; }
```

Prefer a data attribute over `:has` if Electron target support or tests show a compatibility concern. Add localized expand labels in both catalogs.

- [ ] **Step 6: Verify component GREEN**

Run the Task 2 Vitest command and require all tests to pass.

- [ ] **Step 7: Add real Electron geometry assertions**

Assert at 1280px that sidebar, center, and context share the same top/bottom bounds; selected-task status is bounded to the center column; collapse yields a 40px right rail and central content expands; expand yields 260px. Keep existing 900px and 390px drawer/focus assertions.

- [ ] **Step 8: Run the Electron layout gate**

Run:

```bash
pnpm vitest run --config vitest.renderer-layout.config.ts \
  apps/desktop/test/renderer-layout.electron.spec.ts
```

Expected: all layout and focus tests pass. If the sandbox blocks `127.0.0.1`, rerun the identical command with approved elevated execution once.

- [ ] **Step 9: Commit Task 2**

```bash
git add \
  apps/desktop/src/renderer/src/App.tsx \
  apps/desktop/src/renderer/src/app.css \
  apps/desktop/src/renderer/src/features/workspace/WorkspaceShell.tsx \
  apps/desktop/src/renderer/src/features/workspace/WorkspaceContextPanel.tsx \
  apps/desktop/src/renderer/src/localization/catalogs.ts \
  apps/desktop/test/renderer-app.test.tsx \
  apps/desktop/test/renderer-layout.electron.spec.ts \
  apps/desktop/test/renderer/workspace-context-panel.test.tsx \
  apps/desktop/test/renderer/workspace-shell.test.tsx
git commit -m "fix: align task status and context rail"
```

---

### Task 3: Replace language buttons with a system-first select

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/settings/LanguagePreference.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer-localization.test.tsx`
- Test: `apps/desktop/test/locale-provider.test.tsx`

**Interfaces:**
- Preserves: `LocaleProvider.setPreference(next: LocalePreference): Promise<void>`.
- Produces: one labeled `select` with values `system`, `zh-CN`, `en-US` in that exact order.

- [ ] **Step 1: Write the failing language-control test**

Render Settings with no stored `ui_language`. Assert the real control behavior:

```ts
const select = screen.getByRole("combobox", { name: "Interface language" });
expect([...select.querySelectorAll("option")].map(({ value }) => value))
  .toEqual(["system", "zh-CN", "en-US"]);
expect(select).toHaveProperty("value", "system");
await userEvent.selectOptions(select, "zh-CN");
expect(settings.update).toHaveBeenCalledWith(expect.objectContaining({ ui_language: "zh-CN" }));
```

Keep existing LocaleProvider persistence and rollback tests; do not duplicate their mock assertions in the component test.

- [ ] **Step 2: Verify RED**

Run:

```bash
node node_modules/vitest/vitest.mjs run \
  apps/desktop/test/renderer-localization.test.tsx \
  apps/desktop/test/locale-provider.test.tsx
```

Expected: the combobox assertion fails because the current control is a button group.

- [ ] **Step 3: Implement the select**

Render a labeled select and preserve the existing status/error branches:

```tsx
<select
  aria-label={t("settings.languageGroup")}
  disabled={disabled}
  onChange={(event) => void setPreference(event.currentTarget.value as LocalePreference)}
  value={preference}
>
  {PREFERENCES.map((candidate) => (
    <option key={candidate} value={candidate}>{t(`settings.language.${candidate}`)}</option>
  ))}
</select>
```

Set `PREFERENCES` to `system`, `zh-CN`, `en-US` and replace segmented-control CSS with bounded native-select styling.

- [ ] **Step 4: Verify GREEN**

Run the Task 3 command and require all tests to pass.

- [ ] **Step 5: Commit Task 3**

```bash
git add \
  apps/desktop/src/renderer/src/features/settings/LanguagePreference.tsx \
  apps/desktop/src/renderer/src/app.css \
  apps/desktop/test/renderer-localization.test.tsx \
  apps/desktop/test/locale-provider.test.tsx
git commit -m "fix: use a system-first language selector"
```

---

### Task 4: Final verification, review, publish, and local integration

**Files:**
- Verify all files changed by Tasks 1–3.
- Update only tests or implementation required by proven regressions.

**Interfaces:**
- Consumes the complete feature branch.
- Produces a reviewed pushed branch and a verified local `main` merge.

- [ ] **Step 1: Run focused Renderer tests**

```bash
node node_modules/vitest/vitest.mjs run \
  apps/desktop/test/renderer/workspace-state.test.ts \
  apps/desktop/test/renderer/workspace-shell.test.tsx \
  apps/desktop/test/renderer/workspace-context-panel.test.tsx \
  apps/desktop/test/renderer-app.test.tsx \
  apps/desktop/test/renderer-localization.test.tsx \
  apps/desktop/test/locale-provider.test.tsx
```

- [ ] **Step 2: Run strict type checking and desktop build**

```bash
node node_modules/typescript/bin/tsc -b --pretty false --force
pnpm --filter @onepix/desktop build
```

If pnpm is blocked before execution by the known offline supply-chain check, run the repository's installed direct `electron-vite` binary and record both results.

- [ ] **Step 3: Run real Electron layout verification**

```bash
pnpm vitest run --config vitest.renderer-layout.config.ts \
  apps/desktop/test/renderer-layout.electron.spec.ts
```

- [ ] **Step 4: Inspect the final diff and request review**

Run `git diff --check`, scan changed Renderer files for Node/Electron/filesystem/secret imports, and review the branch against `docs/superpowers/specs/2026-08-17-task-status-context-rail-language-design.md`. Resolve every proven Critical or Important issue with a fresh RED→GREEN cycle.

- [ ] **Step 5: Push the feature branch**

```bash
git push -u origin codex/task-status-context-rail-language
```

- [ ] **Step 6: Merge into local main and verify**

From `/Users/wangyl/Code/onePix`, fetch `origin/main`, confirm local `main` is clean, merge `codex/task-status-context-rail-language`, then rerun the focused tests and strict type check on the merge result. Do not push remote `main` unless separately requested.

