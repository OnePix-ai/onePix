# Sidebar Groups And Manual Rerun Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make sidebar group names non-navigable while preserving group controls, and render immutable task-setting tags when a durable manual task is reopened for another run.

**Architecture:** Keep task navigation on `TaskRow` and `TaskSessionRow`; Project/Other rows become structural group headers whose chevrons alone manage expansion. Reuse one read-only task-settings status component in Agent conversations and manual rerun creation, while retaining the editable `NewTaskWorkspace` settings disclosure for fresh tasks.

**Tech Stack:** TypeScript, React, Testing Library, Vitest, CSS.

**Spec:** `docs/superpowers/specs/2026-09-04-sidebar-groups-and-manual-rerun-settings-design.md`

## Global Constraints

- Product-facing copy uses `onePix` and Chinese name `一素` only.
- Renderer code does not access Node.js, unrestricted IPC, secrets, or filesystem APIs.
- JSON task sessions remain the source of truth.
- Project expand/collapse, `+`, and overflow actions keep their existing behavior.
- Fresh task settings stay editable; only durable manual reruns use the read-only status row.
- Follow TDD: focused RED, focused GREEN, direct regression set, then commit.
- After the final code change, run `pnpm verify:task`; no code edit follows a passing verification.

---

### Task 1: Static Project And Other Group Labels

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/project-sidebar.test.tsx`

**Interfaces:**
- Consumes: existing chevron state, `onNewTaskForProject`, `RowActionMenu`, and task-item `onNavigate` callbacks.
- Produces: non-interactive `.project-row-label` group text with task-only navigation.

- [ ] **Step 1: Write the failing sidebar test**

Add a test that locates Project and Other group rows, asserts their names are not buttons, verifies the group labels have no pointer/text cursor class behavior, clicks each chevron to prove expansion still works, and checks Project `+` and More controls remain present.

```tsx
expect(screen.queryByRole("button", { name: "春季新品" })).toBeNull();
expect(screen.queryByRole("button", { name: "其他" })).toBeNull();
expect(screen.getByText("春季新品").closest(".project-row-label")?.tagName).toBe("SPAN");
expect(screen.getByRole("button", { name: "展开春季新品" })).toBeDefined();
expect(screen.getByRole("button", { name: "在春季新品中新建任务" })).toBeDefined();
expect(screen.getByRole("button", { name: "春季新品更多操作" })).toBeDefined();
expect(onNavigate).not.toHaveBeenCalled();
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
pnpm exec vitest run apps/desktop/test/renderer/project-sidebar.test.tsx -t "keeps project and Other group labels static"
```

Expected: FAIL because Project and Other names are currently navigation buttons.

- [ ] **Step 3: Implement static group labels**

Replace both group-name buttons with `<span className="project-row-label">`. Remove group-level `aria-current`; retain destination state for task rows. Split CSS so `.project-row-label` has no cursor or hover background, while `.project-task-label` remains a pointer target.

- [ ] **Step 4: Run focused and sidebar regression tests**

Run:

```bash
pnpm exec vitest run apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/project-action-menu.test.tsx apps/desktop/test/renderer/library-workbench.test.tsx
```

Expected: PASS.

### Task 2: Read-only Settings For Durable Manual Reruns

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/TaskSettingsStatus.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentTaskConversation.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/NewTaskWorkspace.tsx`
- Test: `apps/desktop/test/renderer/new-task-workspace.test.tsx`
- Test: `apps/desktop/test/renderer/task-session-route.test.tsx`

**Interfaces:**
- Produces: `TaskSettingsStatus({ displayTitle, outputPolicy, projectLabel })` rendering `role="group"`, the localized Task settings label, and three tags.
- Consumes: `existingManualSession` as the durable-rerun discriminator in `NewTaskWorkspace`.

- [ ] **Step 1: Write the failing manual-rerun test**

Extend the existing persisted-manual-task test to assert one read-only settings group with task title, project label, and output policy, plus absence of disclosure/button/form controls inside it.

```tsx
const settings = screen.getByRole("group", { name: "任务设置" });
expect(within(settings).getByText("手动兔子短片")).toBeDefined();
expect(within(settings).getByText("未选择项目")).toBeDefined();
expect(within(settings).getByText("全局空间")).toBeDefined();
expect(within(settings).queryByRole("button")).toBeNull();
expect(settings.querySelector("[aria-expanded]")).toBeNull();
expect(screen.queryByRole("textbox", { name: "任务名称" })).toBeNull();
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
pnpm exec vitest run apps/desktop/test/renderer/new-task-workspace.test.tsx -t "reopens a persisted manual task"
```

Expected: FAIL because the rerun workspace currently renders the editable disclosure.

- [ ] **Step 3: Extract and reuse the status component**

Move the Agent conversation status markup to `TaskSettingsStatus.tsx`. In `NewTaskWorkspace`, render it only when `existingManualSession` is present; otherwise retain the current editable settings disclosure and warnings. Remove only imports/state made obsolete by the conditional extraction.

- [ ] **Step 4: Run focused and direct task regressions**

Run:

```bash
pnpm exec vitest run apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer/task-session-route.test.tsx apps/desktop/test/renderer/manual-task-editor.test.tsx
```

Expected: PASS, including fresh editable settings and durable-session reuse.

### Task 3: Final Verification And Commit

**Files:**
- Verify all files listed above and this plan/spec.

**Interfaces:**
- Produces: one clean local feature commit after direct regressions and repository task verification.

- [ ] **Step 1: Run all direct Renderer regressions together**

```bash
pnpm exec vitest run apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/project-action-menu.test.tsx apps/desktop/test/renderer/library-workbench.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer/task-session-route.test.tsx apps/desktop/test/renderer/manual-task-editor.test.tsx
```

- [ ] **Step 2: Run repository task verification**

```bash
pnpm verify:task
```

Expected: PASS. If unrelated load-sensitive gates time out, reproduce them individually and report the authoritative evidence without changing unrelated code.

- [ ] **Step 3: Commit**

```bash
git add docs/superpowers/specs/2026-09-04-sidebar-groups-and-manual-rerun-settings-design.md docs/superpowers/plans/2026-09-04-sidebar-groups-and-manual-rerun-settings.md apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx apps/desktop/src/renderer/src/features/tasks/TaskSettingsStatus.tsx apps/desktop/src/renderer/src/features/tasks/AgentTaskConversation.tsx apps/desktop/src/renderer/src/features/tasks/NewTaskWorkspace.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer/task-session-route.test.tsx
git commit -m "fix(workspace): keep task group settings immutable"
```
