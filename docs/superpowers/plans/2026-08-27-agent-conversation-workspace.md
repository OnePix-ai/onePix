# Agent Conversation Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Agent Create visibly responsive, preserve chronological planning and execution history above a bottom composer, and replace the inline mixed-language Skill selector with a compact localized popup.

**Architecture:** Project the validated goal from the existing JSON Agent session into the safe public view, then keep a bounded renderer presentation cache of submitted turns. Render those turns and the existing task/batch activity inside one scrollable timeline while the existing composer occupies the bottom row; keep pipeline ownership unchanged. Convert `AgentSkillPicker` into an anchored non-modal dialog that preserves exact versioned multi-selection through the closed library API.

**Tech Stack:** pnpm workspaces, strict TypeScript, React, Zod, Vitest, Testing Library, Playwright Electron, CSS.

**Spec:** `docs/superpowers/specs/2026-08-27-agent-conversation-workspace-design.md`

## Global Constraints

- Product-facing copy must use `onePix` or `一素`; do not introduce alternate spellings.
- Renderer code may use only the closed preload API and must not receive provider secrets, raw exception text, local filesystem paths, or unrestricted IPC.
- JSON Agent session and task artifacts remain authoritative; renderer turn history is a bounded presentation cache.
- The existing `MAX_AGENT_GOAL_BYTES` limit remains 256 KiB and must be enforced at the contract boundary.
- Existing plan approval, deterministic pipeline execution, cancellation, recovery, and task/batch ownership semantics remain unchanged.
- Chinese Skill-picker copy contains no English “Skill”; English copy remains fully English.
- Every runtime behavior change follows red-green-refactor.

---

### Task 1: Project the persisted goal into the safe Agent session view

**Files:**
- Modify: `packages/contracts/src/agent.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Test: `packages/contracts/test/agent.test.ts`
- Test: `apps/desktop/test/utility/agent-service.test.ts`

**Interfaces:**
- Consumes: `AgentSessionV1.goal_request.goal`, `MAX_AGENT_GOAL_BYTES`, and `agentSessionViewSchema`.
- Produces: optional backward-compatible `AgentSessionViewV1.goal?: string`; `projectAgentSessionView()` always emits the exact validated goal.

- [ ] **Step 1: Write failing contract and projection tests**

  In `packages/contracts/test/agent.test.ts`, parse a public session with `goal: "Create a launch video."` and assert the literal survives. Assert `"a".repeat(MAX_AGENT_GOAL_BYTES + 1)` is rejected and an object-valued goal is rejected.

  In `apps/desktop/test/utility/agent-service.test.ts`, create an internal session whose `goal_request.goal` is `"  Create a launch video.  "` and assert:

  ```ts
  expect(projectAgentSessionView(session, OWNER_TOKEN).goal)
    .toBe("  Create a launch video.  ");
  expect(projectAgentSessionView(session, OWNER_TOKEN)).not.toHaveProperty("goal_request");
  ```

- [ ] **Step 2: Run the focused tests and verify RED**

  Run: `pnpm exec vitest run packages/contracts/test/agent.test.ts apps/desktop/test/utility/agent-service.test.ts`

  Expected: FAIL because the strict public schema rejects `goal` and the projection omits it.

- [ ] **Step 3: Add the bounded public field and exact projection**

  Add `goal: z.string().max(MAX_AGENT_GOAL_BYTES).optional()` to `agentSessionViewSchema`. Import the existing constant rather than duplicating `262_144`. In `projectAgentSessionView()`, emit:

  ```ts
  goal: session.goal_request.goal,
  ```

  Do not project budgets, constraints, context scopes, Skill manifests, provider configuration, or any other `goal_request` member.

- [ ] **Step 4: Run the focused tests and typecheck**

  Run: `pnpm exec vitest run packages/contracts/test/agent.test.ts apps/desktop/test/utility/agent-service.test.ts`

  Run: `pnpm typecheck`

  Expected: PASS.

- [ ] **Step 5: Commit the session-source increment**

  ```bash
  git add packages/contracts/src/agent.ts apps/desktop/src/utility/agent/service.ts packages/contracts/test/agent.test.ts apps/desktop/test/utility/agent-service.test.ts
  git commit -m "feat: restore agent goals from session views"
  ```

### Task 2: Make Create append a turn before awaiting IPC and surface every safe failure

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/agent-conversation.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/renderer/agent-conversation.test.ts`
- Test: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

**Interfaces:**
- Produces: `AgentConversationTurn` with `key`, exact `goal`, optional `session`, optional safe `errorCode`; `appendAgentTurn()`, `attachAgentSession()`, `failLatestPendingAgentTurn()`, and `restoreAgentSessionTurn()`.
- Consumes: `AgentSessionViewV1`, public safe desktop error codes, and `agentGoalRequestIpcSchema.safeParse()`.

- [ ] **Step 1: Write failing reducer tests for ordered, monotonic, bounded turns**

  Test literal behavior rather than implementation calls:

  ```ts
  const pending = appendAgentTurn([], "turn-1", "First goal");
  expect(pending).toEqual([{ key: "turn-1", goal: "First goal" }]);
  expect(attachAgentSession(pending, { ...PLANNING, goal: "First goal" })[0]?.session)
    .toMatchObject({ revision: 1, status: "planning" });
  expect(attachAgentSession(withRevision2, { ...PLANNING, revision: 1 })[0]?.session?.revision)
    .toBe(2);
  expect(restoreAgentSessionTurn([], AWAITING_WITH_GOAL)).toHaveLength(1);
  expect(restoreAgentSessionTurn(restored, AWAITING_WITH_GOAL)).toHaveLength(1);
  ```

  Append 65 turns and assert only the newest 64 remain. Fail the latest pending turn with `invalid_request` and assert older completed turns are untouched.

- [ ] **Step 2: Run the reducer test and verify RED**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-conversation.test.ts`

  Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the pure bounded turn functions**

  Set `MAX_AGENT_CONVERSATION_TURNS = 64`. Attach a session to the matching `agent_session_id`, otherwise attach it to the newest pending turn, otherwise restore one turn only when `session.goal` exists. Reject older revisions for the same session. Store only goal, public session, and a safe code of at most 64 characters.

- [ ] **Step 4: Run the reducer test and verify GREEN**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-conversation.test.ts`

  Expected: PASS.

- [ ] **Step 5: Write failing workspace tests for immediate feedback and safe errors**

  Add three tests:

  1. A never-resolving `agent.plan()` still shows the user article and `Planning` status immediately after clicking Create.
  2. A deliberately invalid `taskCreationDefaults` makes the full `safeParse()` fail, does not call `agent.plan()`, and shows `Task settings are invalid` inside an Agent article.
  3. A rejected `agent.plan()` carrying `{ code: "timeout" }` preserves the user article and shows `Planning provider call failed` without the raw exception message.

  The first test must assert the user article exists before resolving the deferred Promise.

- [ ] **Step 6: Run the focused workspace tests and verify RED**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

  Expected: FAIL because validation rejection is unhandled, the controller error has no Agent response item, and pending turns are not represented.

- [ ] **Step 7: Replace throwing request construction and wire conversation turns**

  In `plan()`:

  ```ts
  const parsed = agentGoalRequestIpcSchema.safeParse(candidate);
  const key = nextTurnKey();
  if (!parsed.success) {
    setTurns((current) => failLatestPendingAgentTurn(
      appendAgentTurn(current, key, goal),
      "invalid_request",
    ));
    return;
  }
  setTurns((current) => appendAgentTurn(current, key, parsed.data.goal));
  const next = await controller.plan({ request: parsed.data, workspace });
  if (next !== undefined) {
    setTurns((current) => attachAgentSession(current, next));
  }
  ```

  Effects attach status-event sessions, restore a recovered session once, and attach `controller.errorCode` only to the newest pending turn. Remove `submittedGoal`. Use localized code mapping without raw error text.

- [ ] **Step 8: Run the focused workspace tests and typecheck**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-conversation.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

  Run: `pnpm typecheck`

  Expected: PASS.

- [ ] **Step 9: Commit the responsive Create increment**

  ```bash
  git add apps/desktop/src/renderer/src/features/tasks/agent-conversation.ts apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer/agent-conversation.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx
  git commit -m "fix: surface agent creation progress and failures"
  ```

### Task 3: Render one scrollable conversation and execution timeline above the bottom composer

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/AgentConversationTimeline.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanReview.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

**Interfaces:**
- Consumes: ordered `AgentConversationTurn[]`, current operation, capability catalog, plan action callbacks, and optional `workActivity: React.ReactNode`.
- Produces: `AgentConversationTimeline` named log; `AgentPlanReview.readOnly?: boolean`; `AgentPlanningWorkspace.workActivity?: React.ReactNode`.

- [ ] **Step 1: Write failing chronological rendering and scroll tests**

  Extend the workspace test to assert:

  - `.agent-conversation` precedes `.agent-composer` in document order after Create;
  - two submissions after a failed/revised first plan yield two distinct user articles in order;
  - a delayed status event updates the matching assistant article rather than replacing the user turn;
  - setting a fake log element `scrollHeight` to `900` and `clientHeight` to `300` results in `scrollTop === 900` after a new revision;
  - a recovered session with `goal` renders its user article without using the initial empty draft;
  - an approved Agent task renders `Task activity` inside the named Agent log, with no `.task-activity-card` sibling after `.agent-planning-workspace`;
  - the equivalent batch assertion places `Batch activity` inside the log.

- [ ] **Step 2: Run the focused workspace tests and verify RED**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

  Expected: FAIL because the composer precedes the log, history is replaced, recovery lacks goal, activity is external, and no bottom-scroll effect exists.

- [ ] **Step 3: Add the focused timeline component**

  Render each turn as one right-aligned user article followed by one left-aligned Agent article. For a pending turn show the current planning status with a spinner. For a failed session or safe error show the localized failure with `role="alert"`. For any session with a plan render `AgentPlanReview`; pass `readOnly={true}` for non-current or non-`awaiting_approval` sessions so historical plans keep their details without actions.

  Render `workActivity` as the final left-aligned Agent article. Give the log `aria-live="polite"`, `aria-relevant="additions text"`, and a ref. In `useLayoutEffect`, assign `log.scrollTop = log.scrollHeight` when turn count, latest revision/status, operation, or activity revision changes.

- [ ] **Step 4: Make plan history read-only outside active approval**

  Add `readOnly?: boolean` to `AgentPlanReview`. When true, keep plan headings, steps, estimates, citations, and warnings, but omit Approve, Revise, and Reject buttons. Existing callers default to interactive behavior.

- [ ] **Step 5: Move task and batch activity into Agent ownership presentation**

  In `TaskWorkspace`, build the existing activity node once:

  ```tsx
  const agentWorkActivity = batchActivity !== undefined
    ? <BatchActivity activity={batchActivity} onCancel={() => void cancelBatch()} />
    : activity !== undefined
    ? <TaskActivity activity={activity} onCancel={() => void cancelTask()} onResume={() => void resume()} />
    : undefined;
  ```

  Pass it to `AgentPlanningWorkspace` only for the Agent surface. Render the existing external activity section only for Direct creation. Do not alter subscription owners or callbacks.

- [ ] **Step 6: Implement the two-row bottom-composer layout**

  After the first turn, add `.agent-planning-workspace--conversation`. Define a viewport-bounded height, `grid-template-rows: minmax(0, 1fr) auto`, and `overflow: hidden`. Make `.agent-conversation` independently scrollable with `align-content: end`, `overscroll-behavior: contain`, and bottom padding. Keep `.agent-composer` in row two with `position: relative`, a higher stacking order, and no fixed width. Add compact media-query rules so 390px layouts stay within the viewport.

- [ ] **Step 7: Run focused renderer tests and typecheck**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

  Run: `pnpm typecheck`

  Expected: PASS.

- [ ] **Step 8: Commit the conversation workspace increment**

  ```bash
  git add apps/desktop/src/renderer/src/features/tasks/AgentConversationTimeline.tsx apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx apps/desktop/src/renderer/src/features/tasks/AgentPlanReview.tsx apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/agent-planning-workspace.test.tsx
  git commit -m "feat: add agent conversation workbench"
  ```

### Task 4: Replace the inline Skill picker with a localized anchored popup

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentSkillPicker.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/agent-skill-picker.test.tsx`
- Test: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

**Interfaces:**
- Preserves: `AgentSkillPickerProps`, exact selected references, lazy `library.list`, maximum selection, unavailable tags, and validity callback.
- Produces: trigger with `aria-haspopup="dialog"`; anchored non-modal dialog with Escape/outside/close behavior.

- [ ] **Step 1: Write failing popup, dismissal, and locale tests**

  Assert in English:

  ```ts
  const trigger = screen.getByRole("button", { name: "Add skill" });
  expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
  await user.click(trigger);
  expect(screen.getByRole("dialog", { name: "Skill picker" })).toBeDefined();
  expect(screen.getByRole("dialog").closest(".agent-skill-picker"))
    .toBe(trigger.closest(".agent-skill-picker"));
  ```

  Assert `aria-expanded` toggles, Escape restores focus to the trigger, the close button dismisses, and a pointer event on `document.body` dismisses. Confirm selection survives reopening and `library.list` remains one call.

  Render with `initialLocale="zh-CN"`; assert the button is exactly `添加技能`, the dialog is `技能选择`, and the picker subtree does not match `/Skill/iu`.

- [ ] **Step 2: Run the picker tests and verify RED**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-skill-picker.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

  Expected: FAIL because the picker is an inline group, lacks dismissal semantics, and Chinese copy is mixed.

- [ ] **Step 3: Implement the anchored non-modal dialog**

  Give the root and trigger stable refs and IDs. Add `aria-controls`, `aria-expanded`, and `aria-haspopup="dialog"`. Replace the fieldset with:

  ```tsx
  <div aria-label={t("agent.skillPicker.label")} className="agent-skill-picker__popup" role="dialog">
    <div className="agent-skill-picker__heading">
      <strong>{t("agent.skillPicker.label")}</strong>
      <button aria-label={t("common.close")} className="icon-button" type="button">…</button>
    </div>
    <div className="agent-skill-picker__choices">…</div>
  </div>
  ```

  While open, listen for `pointerdown` outside the root and `keydown` Escape. Remove both listeners on close/unmount. Return focus for Escape and the close button; do not trap focus because the popup is non-modal.

- [ ] **Step 4: Replace mixed-language catalog values**

  English values use “Add skill”, “Skill picker”, “Selected skills”, “Loading skills”, “No active skills available”, and “Skill library could not be loaded”. Chinese values use “添加技能”, “技能选择”, “已选技能”, “正在加载技能”, “没有可用的已启用技能”, and “无法加载技能库”. Preserve parameterized removal and unavailable copy in the same language.

- [ ] **Step 5: Add compact popup CSS**

  Replace `display: contents` with a positioned inline-flex wrapper. Set the popup to `position: absolute`, `inset-inline-end: 0`, a conservative `width: min(360px, calc(100vw - 32px))`, bounded `max-height`, internal vertical scrolling, surface border/shadow, and a z-index above the composer. Keep selected tags in normal flow and make popup geometry independent of tag count.

- [ ] **Step 6: Run picker/workspace tests and typecheck**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-skill-picker.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

  Run: `pnpm typecheck`

  Expected: PASS.

- [ ] **Step 7: Commit the Skill popup increment**

  ```bash
  git add apps/desktop/src/renderer/src/features/tasks/AgentSkillPicker.tsx apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/agent-skill-picker.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx
  git commit -m "feat: add localized agent skill popup"
  ```

### Task 5: Prove the complete interaction and responsive geometry in Electron

**Files:**
- Modify: `tests/e2e/agent-planning.electron.spec.ts`
- Modify: `apps/desktop/test/renderer-layout.electron.spec.ts`
- Modify: `apps/desktop/test/fixtures/renderer-layout-electron-main.cjs` only if the existing fixture lacks the required delayed/failure event; otherwise leave unchanged.

**Interfaces:**
- Consumes: the production Electron preload/API, existing offline Agent fixture modes, supported viewport matrix, and the real task/batch activity subscriptions.
- Produces: user-visible evidence for immediate Create feedback, bottom timeline behavior, activity containment, popup bounds, and bilingual copy.

- [ ] **Step 1: Write failing Electron behavior and geometry assertions**

  Extend the existing delayed Agent fixture flow. Immediately after Create, assert the user article and planning Agent article are visible before the delayed response completes. After approval and progress, evaluate literal geometry:

  ```ts
  const geometry = await page.evaluate(() => {
    const workspace = document.querySelector(".agent-planning-workspace--conversation")!;
    const log = document.querySelector(".agent-conversation")!;
    const composer = document.querySelector(".agent-composer")!;
    const latest = log.lastElementChild!;
    return {
      composerAfterLog: Boolean(log.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING),
      latestAtBottom: Math.abs(log.scrollHeight - log.clientHeight - log.scrollTop) <= 2,
      latestVisible: latest.getBoundingClientRect().bottom <= log.getBoundingClientRect().bottom + 1,
      scrollable: getComputedStyle(log).overflowY === "auto",
      workspaceContained: workspace.scrollWidth <= workspace.clientWidth,
    };
  });
  expect(geometry).toEqual({
    composerAfterLog: true,
    latestAtBottom: true,
    latestVisible: true,
    scrollable: true,
    workspaceContained: true,
  });
  ```

  Open the Skill popup at 390px and 1280px and assert its rectangle stays inside the viewport and its position does not increase composer height by more than one pixel. Switch to Chinese and assert `添加技能`; assert the popup subtree contains no `Skill`.

- [ ] **Step 2: Run focused Electron tests and verify RED**

  Run: `pnpm exec vitest run --config vitest.renderer-layout.config.ts`

  Run: `pnpm playwright test tests/e2e/agent-planning.electron.spec.ts`

  Expected: FAIL against the old composer-first/inline-picker geometry.

- [ ] **Step 3: Adjust only production layout rules exposed by Electron evidence**

  If geometry fails, change only the relevant CSS sizing, overflow, anchoring, or compact media-query values. Do not weaken assertions, add test-only production branches, or change pipeline behavior.

- [ ] **Step 4: Re-run focused Electron tests and capture screenshots**

  Run: `pnpm exec vitest run --config vitest.renderer-layout.config.ts`

  Run: `pnpm playwright test tests/e2e/agent-planning.electron.spec.ts`

  Expected: PASS. Preserve wide and compact screenshots in Playwright test output for visual inspection.

- [ ] **Step 5: Run the repository-defined changed-scope verification**

  Run: `pnpm verify:changed`

  Expected: PASS for contract tests, renderer tests, typecheck, build, layout, and Electron E2E selected by the repository verifier.

- [ ] **Step 6: Audit all three user requirements against evidence**

  Confirm:

  - Create validation and IPC failures both produce visible localized Agent responses, with immediate pending feedback proven by deferred-request tests.
  - Conversation precedes the composer, keeps multiple turns and task/batch activity, auto-scrolls to the newest entry, restores a persisted goal, and is visually contained at all supported widths.
  - English and Chinese Add skill copy are language-pure; the selector is an anchored dismissible popup whose selection and validity behavior remain intact.

- [ ] **Step 7: Commit the verification increment**

  ```bash
  git add tests/e2e/agent-planning.electron.spec.ts apps/desktop/test/renderer-layout.electron.spec.ts apps/desktop/test/fixtures/renderer-layout-electron-main.cjs
  git commit -m "test: verify agent conversation workspace"
  ```
