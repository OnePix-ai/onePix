# Task Artifact Sidebar and Agent Capability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make task conversations open at the latest message, move all task generation output into a resizable lower right-sidebar pane, select newly generated versions, and prevent template/model capability mismatches before execution.

**Architecture:** `TaskSessionRoute` remains the single task-session subscriber and publishes its current detail to `App`; the existing file context becomes a two-pane task context. Conversation scrolling and run selection are local UI state machines. Standard Agent normalization resolves template metadata and converts automatic incompatible visual selections to a compatible exact catalog selection before validation.

**Tech Stack:** React 19, TypeScript, Vitest, Testing Library, Zod, pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-09-04-task-artifact-sidebar-and-agent-capability-design.md`

## Global Constraints

- Product-facing copy uses `onePix` and `一素` only.
- Renderer code cannot access Node.js, arbitrary IPC, provider secrets, FFmpeg, or unrestricted filesystem APIs.
- JSON task artifacts remain the source of truth.
- Runtime behavior is implemented test-first.
- After the final code change, run `pnpm verify:task` once.

---

### Task 1: Durable Conversation Follow-Latest

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentTaskConversation.tsx`
- Test: `apps/desktop/test/renderer/task-session-route.test.tsx`

**Interfaces:**
- Consumes: `detail.task_session_id`, projected conversation turns, and streaming reply text.
- Produces: `.task-session-timeline` initial-bottom and conditional follow-latest behavior.

- [ ] **Step 1: Write failing task-route tests**

Add tests that define `scrollHeight`, `clientHeight`, and mutable `scrollTop` on the real conversation log. Assert initial navigation writes the bottom position, an appended turn preserves a user position more than 48 pixels from the bottom, and an appended turn follows after the user returns near the bottom.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `pnpm --filter @onepix/desktop exec vitest run test/renderer/task-session-route.test.tsx`

Expected: the durable task conversation remains at `scrollTop = 0` or incorrectly follows after the user scrolls upward.

- [ ] **Step 3: Implement the minimal scroll controller**

Add a timeline ref, a follow-latest ref, an initial task-session identity ref, and `useLayoutEffect`. On identity change force `scrollTop = scrollHeight`; otherwise update only when follow-latest is true. Update follow-latest in the log's `onScroll` handler using the 48-pixel threshold.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run the same Vitest command and confirm all task-session route tests pass.

### Task 2: Right-Side Task Output and Newest Version Selection

**Files:**
- Create: `apps/desktop/src/renderer/src/features/workspace/WorkspaceTaskContextPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskSessionRoute.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskRunPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/features/workspace/WorkspaceContextPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/renderer/task-session-route.test.tsx`
- Test: `apps/desktop/test/renderer/task-run-panel.test.tsx`
- Test: `apps/desktop/test/renderer/workspace-context-panel.test.tsx`
- Test: `apps/desktop/test/renderer/app-layout.test.tsx`

**Interfaces:**
- `TaskSessionRoute.onDetailChange(taskSessionId, detail)` publishes the sole loaded detail keyed by task identity and suppresses stale details while a newly selected task loads.
- `WorkspaceTaskContextPanel` consumes the file-panel props plus `detail`, `taskApi`, `historyApi`, and `batchApi` and renders the proper generation panel below the divider.
- `TaskRunPanel` consumes unchanged `runs` and API props; selection behavior changes only when run identities change.

- [ ] **Step 1: Write failing run-selection tests**

Render `TaskRunPanel` with two runs, manually select version 1, rerender with unchanged identities and changed status to prove selection stays on version 1, then append version 3 and assert version 3 becomes selected.

- [ ] **Step 2: Run run-panel tests and verify RED**

Run: `pnpm --filter @onepix/desktop exec vitest run test/renderer/task-run-panel.test.tsx`

Expected: the appended run leaves the prior manual selection active.

- [ ] **Step 3: Implement identity-aware default selection**

Track the observed ordered run-ID key independently from asynchronous history loads. Preserve selection for detail reloads with the same IDs; use bounded retries to select the newest run after a new ID is appended and its history record becomes readable. Cancel automatic following when the user manually selects a version. Keep the existing completed-artifact preference for initial load.

- [ ] **Step 4: Write failing workspace composition and divider tests**

Assert task routes no longer render `生成版本` in the center. Render `WorkspaceTaskContextPanel` and assert files precede a horizontal separator and generation output. Exercise Arrow Up/Down, Home/End, double-click reset, and pointer movement against a fixed-height container; assert the exposed `aria-valuenow` remains clamped.

- [ ] **Step 5: Run renderer tests and verify RED**

Run: `pnpm --filter @onepix/desktop exec vitest run test/renderer/task-session-route.test.tsx test/renderer/workspace-context-panel.test.tsx test/renderer/app-layout.test.tsx`

Expected: the route still owns output and the split context/separator does not exist.

- [ ] **Step 6: Implement detail lifting and the task context panel**

Add `onDetailChange` to the route and remove its output panels. In `App`, store `{ taskSessionId, detail }`, clear stale state on navigation, and render `WorkspaceTaskContextPanel` only for the matching task-session destination. Use a two-row grid with session-local ratio state and accessible pointer/keyboard separator behavior. Render `TaskRunPanel` or `BatchSessionRunPanel` based on `manual_draft.kind`.

- [ ] **Step 7: Run renderer tests and verify GREEN**

Run the three renderer test files plus `task-run-panel.test.tsx` and confirm they pass without accessibility warnings.

### Task 3: Template-Compatible Standard Agent Selection

**Files:**
- Modify: `packages/agent-planning/src/execution-request-normalizer.ts`
- Modify: `apps/desktop/src/utility/agent/planning-defaults.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `packages/agent-planning/test/execution-request-normalizer.test.ts`
- Test: `apps/desktop/test/utility/agent-planning-production-bridge.test.ts`

**Interfaces:**
- Extend normalizer dependencies with `resolveTemplateCategory(ref: TemplateBundleRef): Promise<"static" | "image" | "video">`.
- Add a desktop resolver backed by the verified composite template catalog.
- Automatic model substitution reads `validation.context.capability_catalog` and `validation.context.resolved_model_policy.automatic_execution`.

- [ ] **Step 1: Write the reproduced failing normalization tests**

Create an image template fixture, an image-capable catalog entry, and a video-only candidate selection. Assert automatic image policy rewrites the visual selection to the exact image entry. Add a second test asserting an explicitly incompatible selection fails during plan normalization.

- [ ] **Step 2: Run normalizer tests and verify RED**

Run: `pnpm --filter @onepix/agent-planning exec vitest run test/execution-request-normalizer.test.ts`

Expected: the video-only selection survives normalization or fails with a generic schema mismatch.

- [ ] **Step 3: Implement exact template resolution and capability normalization**

Resolve the effective template reference and category before `createStandardInput`. Preserve compatible selection. For `static`, normalize the visual request to `mode: none`. For `image` or `video`, select a matching exact catalog entry only when that capability is automatic; otherwise emit a retryable bounded planning failure.

- [ ] **Step 4: Add production-bridge coverage and verify GREEN**

Update desktop resolver fixtures with literal categories and assert the real composite catalog resolves `onepix.1080x1920.image-default` as `image`. Run the agent-planning normalizer and desktop production-bridge test files.

### Task 4: Integrated Verification, Commit, Merge, and Push

**Files:**
- Modify only files required by failing verification discovered in prior tasks.

**Interfaces:**
- Consumes all completed task behavior.
- Produces a verified local `main` and pushed `origin/main`.

- [ ] **Step 1: Run focused regression suites**

Run the changed renderer, agent-planning, and desktop utility test files together. Fix only failures caused by this work, rerunning the smallest affected set.

- [ ] **Step 2: Run final task verification once**

Run: `pnpm verify:task`

Expected: PASS. If the verifier escalates to integration or renderer-layout gates, run exactly the requested commands and record their results.

- [ ] **Step 3: Review the final diff and commit**

Inspect `git diff --check`, `git status --short`, and the complete diff. Commit the verified feature branch with a scoped message.

- [ ] **Step 4: Fast-forward local main**

From the primary checkout, verify local `main` has not diverged from `origin/main`, then fast-forward it to the feature commit without rewriting history.

- [ ] **Step 5: Push main and verify remote identity**

Push `refs/heads/main` to `origin`, then compare the local and remote main object IDs. Do not force-push.
