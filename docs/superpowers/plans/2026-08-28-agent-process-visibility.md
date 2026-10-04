# Agent Process Visibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist and render the truthful, safe Agent planning process as a collapsed-by-default, expandable activity timeline that survives application restart and can be resolved from a started Pipeline task.

**Architecture:** Agent Planning emits bounded observable milestones through an application port. Desktop Utility persists them in an independent strict JSON activity store before publishing additive live events; Main and Preload expose closed snapshot/event APIs, and Renderer merges them monotonically into an accessible disclosure. Agent Session and deterministic Pipeline state remain authoritative and are not rewritten for presentation updates.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod 4, React, Electron closed IPC, Vitest, Testing Library, filesystem-backed repository-owned JSON artifacts.

**Spec:** `docs/superpowers/specs/2026-08-28-agent-process-visibility-design.md`

## Global Constraints

- Product-facing copy uses `onePix` and `一素`; do not introduce alternate spellings.
- Domain, application, planning, model-port, and Agent contracts do not depend on Electron, React, Provider SDKs, or concrete storage.
- Renderer receives no Node.js access, arbitrary IPC, Provider secrets, raw Memory/Knowledge content, Skill instructions, prompts, model output, endpoint, unrestricted path, stack trace, or chain of thought.
- Activity is observability only: an activity-store or publication failure never replaces the primary Agent planning result or bypasses the deterministic Pipeline kernel.
- Persist at most 32 unique activities per Agent session; use strict version-1 Zod schemas and bounded labels/references.
- Completed and historical disclosures default to collapsed; the latest new failure expands once; manual collapse is respected.
- Existing JSON Agent Session and Pipeline task artifacts remain the source of truth.
- Follow red-green-refactor for every runtime behavior. After the final source change, run `pnpm verify:task` once.

---

### Task 1: Versioned internal and public activity contracts

**Files:**
- Create: `packages/agent-contracts/src/activity.ts`
- Modify: `packages/agent-contracts/src/index.ts`
- Modify: `packages/contracts/src/agent.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/index.ts`
- Test: `packages/agent-contracts/test/agent-activity.test.ts`
- Test: `packages/contracts/test/agent.test.ts`
- Test: `packages/contracts/test/ipc.test.ts`

**Interfaces:**
- Produces: `agentActivityEventSchema`, `agentActivitySnapshotSchema`, `AgentActivityEventV1`, `AgentActivitySnapshotV1`.
- Produces: `agentActivityViewSchema`, `agentActivitySnapshotViewSchema`, `agentActivityStatusEventSchema`, and task-snapshot request/response schemas.
- Produces: additive `activity` on `AgentCurrentSessionValueV1` plus Utility `agent.activity-for-task` and `agent.activity` messages.

- [ ] **Step 1: Write failing internal contract tests**

Create literal fixtures that prove each activity kind parses, failed status requires a bounded `AgentPublicErrorV1`, running status rejects an error or duration, labels reject path separators and secret-bearing values, lists and snapshots enforce their maxima, events reject extra fields, and snapshot sequences are strictly increasing.

```ts
expect(agentActivityEventSchema.parse({
  activity_id: "activity_memory_loading",
  agent_session_id: SESSION_ID,
  detail: { item_count: 2, scopes: [{ kind: "project", project_id: PROJECT_ID }] },
  kind: "memory_loading",
  schema_version: 1,
  sequence: 3,
  status: "completed",
  timestamp: NOW,
})).toMatchObject({ kind: "memory_loading", status: "completed" });
```

- [ ] **Step 2: Verify RED for internal contracts**

Run: `pnpm exec vitest run packages/agent-contracts/test/agent-activity.test.ts`

Expected: FAIL because `activity.ts` and its exports do not exist.

- [ ] **Step 3: Implement the strict internal schemas**

Define the exact enum, discriminated detail objects, transition refinements, `MAX_AGENT_ACTIVITIES = 32`, bounded identifiers/labels/references, and the session snapshot with `last_sequence`. Reuse `agentSessionIdSchema`, `agentPublicErrorSchema`, existing Skill/Tool/citation/context-scope schemas, and secret-safe string validation; do not accept free-form metadata.

- [ ] **Step 4: Verify GREEN for internal contracts**

Run: `pnpm exec vitest run packages/agent-contracts/test/agent-activity.test.ts packages/agent-contracts/test/agent-session.test.ts`

Expected: PASS.

- [ ] **Step 5: Write failing public and IPC contract tests**

Assert that current-session snapshots round-trip, live events are strict and bounded, a task lookup accepts only `taskIdSchema`, channel inventory contains the new activity query, and Provider IDs/endpoints/raw content cannot be injected into public detail objects.

```ts
expect(agentCurrentSessionValueSchema.parse({
  activity: activitySnapshot,
  availability,
  session,
})).toMatchObject({ activity: { last_sequence: 3 } });
```

- [ ] **Step 6: Verify RED for public contracts**

Run: `pnpm exec vitest run packages/contracts/test/agent.test.ts packages/contracts/test/ipc.test.ts`

Expected: FAIL because activity view schemas and IPC messages are absent.

- [ ] **Step 7: Implement public projections and closed IPC schemas**

Add `activityForTask` to `agentIpcChannels`, additive optional `activity` to current-session output, the live status event, Utility command/event variants, and root exports. Public detail schemas contain display labels and exact safe references only; do not expose Provider/profile/model IDs in activity detail.

- [ ] **Step 8: Verify GREEN and commit Task 1**

Run: `pnpm exec vitest run packages/agent-contracts/test/agent-activity.test.ts packages/agent-contracts/test/agent-session.test.ts packages/contracts/test/agent.test.ts packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts`

Expected: PASS.

Commit: `feat: add agent activity contracts`

---

### Task 2: Durable activity store and restart recovery

**Files:**
- Create: `packages/persistence/src/agent-activity-store.ts`
- Modify: `packages/persistence/src/agent-record-file.ts`
- Modify: `packages/persistence/src/index.ts`
- Test: `packages/persistence/test/agent-stores.test.ts`

**Interfaces:**
- Consumes: `AgentActivityEventV1`, `AgentActivitySnapshotV1` from Task 1.
- Produces: `FileAgentActivityStore.get()`, `.append()`, and `.interruptOpen()` with exact typed results. Task lookup remains a Utility-owned session index in Task 4.

- [ ] **Step 1: Write failing store behavior tests**

Use a real temporary directory. Assert create/read, atomic replacement of one `activity_id`, monotonic `last_sequence`, rejection of duplicate/stale sequence, rejection of terminal-to-running regression, bounded unique activities, interruption of open events, and strict parse failure for forged JSON. Assert another session cannot observe the snapshot.

```ts
const first = await store.append(runningMemoryEvent);
const second = await store.append({
  ...runningMemoryEvent,
  sequence: 2,
  status: "completed",
  detail: { item_count: 2, scopes: [] },
});
expect(second.activities).toHaveLength(1);
expect(second.activities[0]?.status).toBe("completed");
```

- [ ] **Step 2: Verify RED**

Run: `pnpm exec vitest run packages/persistence/test/agent-stores.test.ts -t "Agent activity"`

Expected: FAIL because `FileAgentActivityStore` is not exported.

- [ ] **Step 3: Implement the filesystem store**

Use `readAgentRecord`, `writeAgentRecord`, and `withAgentRecordLease` under the exact namespace `agent-activities`. Persist a strict snapshot after each append, keep activities ordered by the event sequence that last updated them, and convert every running entry to `interrupted` with new monotonic sequences in `interruptOpen`.

- [ ] **Step 4: Verify GREEN and direct regression**

Run: `pnpm exec vitest run packages/persistence/test/agent-stores.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit Task 2**

Commit: `feat: persist agent activity journals`

---

### Task 3: Emit truthful planning milestones

**Files:**
- Create: `packages/agent-planning/src/activity.ts`
- Modify: `packages/agent-planning/src/ports.ts`
- Modify: `packages/agent-planning/src/index.ts`
- Modify: `packages/agent-planning/src/context-assembler.ts`
- Modify: `packages/agent-planning/src/coordinator.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `apps/desktop/src/utility/agent/runtime-factory.ts`
- Modify: `packages/agent-runtime/src/openai-agents-planning-adapter.ts`
- Test: `packages/agent-planning/test/context-assembler.test.ts`
- Test: `packages/agent-planning/test/coordinator.test.ts`
- Test: `packages/agent-runtime/test/openai-agents-planning-adapter.test.ts`
- Test: `apps/desktop/test/utility/agent-service.test.ts`

**Interfaces:**
- Consumes: Task 1 activity contracts.
- Produces: `AgentActivitySink.record(input)` with typed safe milestone input and a no-op default.
- Produces: `AgentContextAssemblyReportV1` on `AssembledAgentContextV2` with Memory count, retrieved/retained Knowledge citations, resolved Skills, and validated Tools.
- Produces: runtime trace access that maps actual managed Tool trace entries into invocation events without exposing raw request data.

- [ ] **Step 1: Write failing ContextAssembler report tests**

Extend the real in-memory Memory/Document/Retriever/Skill/Tool fixture. Assert exact literal counts and references, zero results, and budget eviction: retrieved Knowledge count may exceed retained Knowledge count. Assert serialized report JSON does not contain fixture Memory values or retrieved chunk content.

- [ ] **Step 2: Verify RED for the assembly report**

Run: `pnpm exec vitest run packages/agent-planning/test/context-assembler.test.ts`

Expected: FAIL because `AssembledAgentContextV2.report` is absent.

- [ ] **Step 3: Implement the safe assembly report**

Return the report alongside the existing context and serialized context. Count Memory and retrieval before budget eviction, compute retained citations from the final retained items, and project only scope, count, Skill reference, Tool reference, and existing public citation fields.

- [ ] **Step 4: Verify GREEN for ContextAssembler**

Run: `pnpm exec vitest run packages/agent-planning/test/context-assembler.test.ts packages/agent-planning/test/plan-validator.test.ts`

Expected: PASS.

- [ ] **Step 5: Write failing coordinator activity tests**

Use a real in-memory activity sink. Assert ordered running/terminal pairs for assembly, generation, validation, and task start. Assert a planning failure terminates `plan_generation` with the same public error, cancellation interrupts open work, and a throwing sink leaves the persisted Agent session result unchanged.

- [ ] **Step 6: Verify RED for coordinator events**

Run: `pnpm exec vitest run packages/agent-planning/test/coordinator.test.ts`

Expected: FAIL because coordinator dependencies have no activity port and emit no milestones.

- [ ] **Step 7: Implement the activity port and coordinator boundaries**

Create a best-effort `recordAgentActivity()` helper that catches sink failures. Generate stable per-attempt activity IDs from the session and kind, pass only typed details, and terminate the currently active step in each existing catch/cancel path. Do not change session transitions or replace public errors.

- [ ] **Step 8: Write failing managed Tool trace test**

Against the real planning adapter fixture, return one managed Tool trace entry and assert its safe tool name and public citations reach the activity trace callback; assert a selected managed Tool with an empty trace produces no invocation activity.

- [ ] **Step 9: Verify RED and implement managed Tool projection**

Run: `pnpm exec vitest run packages/agent-runtime/test/openai-agents-planning-adapter.test.ts -t "managed Tool activity"`

Expected before implementation: FAIL because no activity callback receives the trace.

Extend the existing trace port with the already bounded `managed_tool_trace`; Desktop Utility consumes it after planning and records one invocation activity per actual trace entry. Do not change the Agent SDK `tools: []` configuration or describe Tool registry validation as invocation.

- [ ] **Step 10: Verify GREEN, regressions, and commit Task 3**

Run: `pnpm exec vitest run packages/agent-planning/test/context-assembler.test.ts packages/agent-planning/test/coordinator.test.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts apps/desktop/test/utility/agent-service.test.ts`

Expected: PASS.

Commit: `feat: record agent planning activities`

---

### Task 4: Utility, Main, Preload, and task lookup

**Files:**
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `apps/desktop/src/main/agent-utility-client.ts`
- Modify: `apps/desktop/src/main/agent-ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/agent-api.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Test: `apps/desktop/test/utility/agent-service.test.ts`
- Test: `apps/desktop/test/main/agent-ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload/agent-api.test.ts`
- Test: `apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx`

**Interfaces:**
- Consumes: persisted store from Task 2 and activity sink/events from Task 3.
- Produces: `AgentApi.activityForTask(taskId)` and an activity-aware subscription callback.
- Produces: current-session recovery containing the matching persisted snapshot and strict live publication after persistence.

- [ ] **Step 1: Write failing Utility service tests**

Assert `agent.current` includes the matching snapshot, a recorded event is persisted before `agent.activity` publication, store failure publishes one bounded unavailable state without changing the coordinator result, initialization interrupts an open event, and task lookup resolves only the session whose persisted `pipeline_task_id` equals the requested task.

- [ ] **Step 2: Verify RED**

Run: `pnpm exec vitest run apps/desktop/test/utility/agent-service.test.ts`

Expected: FAIL because Utility has no activity dependency or commands.

- [ ] **Step 3: Compose the activity store and Utility projection**

Instantiate `FileAgentActivityStore` from the existing private Agent root. Add an in-memory `pipeline_task_id -> agent_session_id` index rebuilt from `sessions.list()` and updated on `started`. Publish activity events only after append resolves. Query snapshots by authoritative session/task relationships.

- [ ] **Step 4: Write failing Main and Preload boundary tests**

Assert sender validation, task ID validation, session ownership filtering for live events, subscribe-before-snapshot race merging, disposal, event schema rejection, and absence of arbitrary session/path lookup parameters.

- [ ] **Step 5: Verify RED and implement closed boundaries**

Run: `pnpm exec vitest run apps/desktop/test/main/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts`

Expected before implementation: FAIL because activity query/event handling is absent.

Extend the existing Agent Utility client pending-request map, IPC handler switch, and Preload API. Keep one native subscription per Renderer callback and validate every event with the public schema before delivery.

- [ ] **Step 6: Verify connected recovery and commit Task 4**

Run: `pnpm exec vitest run apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/main/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx`

Expected: PASS.

Commit: `feat: expose persisted agent activities`

---

### Task 5: Collapsed process disclosure and conversation behavior

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/AgentProcessDisclosure.tsx`
- Modify: `apps/desktop/src/renderer/src/hooks/useAgentSession.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/agent-conversation.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentConversationTimeline.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/agent-conversation.test.ts`
- Test: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

**Interfaces:**
- Consumes: activity snapshot/live events from Task 4.
- Produces: `AgentProcessDisclosure({ snapshot, sessionStatus })` and monotonically merged per-turn activity state.

- [ ] **Step 1: Write failing pure merge tests**

Assert a recovered snapshot plus older, duplicate, and newer live events yields one ordered snapshot; events from another session are ignored; terminal state cannot regress; a new planning turn starts with no prior activity.

- [ ] **Step 2: Verify RED and implement merge state**

Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-conversation.test.ts`

Expected before implementation: FAIL because conversation turns do not contain activity.

Add the snapshot to `AgentConversationTurn`, attach by `agent_session_id`, and merge by `last_sequence`. Keep the existing 64-turn bound and never store raw data.

- [ ] **Step 3: Write failing disclosure interaction tests**

Render real components and assert:

- completed process is collapsed by default and the safe count summary is visible;
- clicking the summary exposes ordered Memory, Knowledge, Skill, Tool, model, and validation rows;
- running summary names the current activity;
- first new failure opens once, duplicate events do not reopen after manual collapse;
- zero Knowledge says no match rather than claiming citations;
- unavailable/legacy snapshots render safe fallback copy;
- Chinese and English catalogs contain paired semantic labels;
- `aria-expanded`, labelled region, status, alert, and keyboard behavior are correct;
- raw fixture Memory/Knowledge/Provider values never appear in `container.textContent`.

- [ ] **Step 4: Verify RED and implement the disclosure**

Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx -t "Agent process"`

Expected before implementation: FAIL because `AgentProcessDisclosure` is absent.

Implement a controlled button/region with Lucide status icons, structured localized count formatting, duration formatting, one-time failure expansion keyed by activity sequence, and CSS contained at supported widths. Insert it before plan review or failure reply for each assistant turn.

- [ ] **Step 5: Write failing follow-latest scroll test**

Set a synthetic scroll box above and at the bottom. Assert activity updates keep the bottom only when the prior position was within a small threshold, while a user reading above retains `scrollTop`.

- [ ] **Step 6: Verify RED and implement scroll behavior**

Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx -t "scroll"`

Expected before implementation: FAIL because the timeline currently always assigns `scrollHeight`.

Track `followLatest` from scroll events and measure the prior bottom distance before layout updates. Initial/new user turns may opt into follow-latest; incremental activity updates respect the user's position.

- [ ] **Step 7: Verify Renderer regressions and commit Task 5**

Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-conversation.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/agent-model-settings.test.tsx apps/desktop/test/renderer/agent-skill-picker.test.tsx`

Expected: PASS.

Commit: `feat: show agent planning process`

---

### Task 6: Restore process in task history

**Files:**
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/features/history/HistoryWorkbench.tsx`
- Modify: `apps/desktop/src/renderer/src/features/history/HistoryDetail.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/history-workbench.test.tsx`
- Test: `apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx`

**Interfaces:**
- Consumes: `AgentApi.activityForTask(taskId)` and `AgentProcessDisclosure`.
- Produces: a read-only collapsed Agent process section for task details created by an Agent.

- [ ] **Step 1: Write failing history restoration tests**

Select an Agent-created history task, resolve a literal activity snapshot, and assert a collapsed process summary appears. Assert direct-created tasks returning `null` show no Agent section, stale task responses cannot replace the newly selected task, query failure shows bounded unavailable copy without breaking history detail, and switching tasks resets disclosure state.

- [ ] **Step 2: Verify RED**

Run: `pnpm exec vitest run apps/desktop/test/renderer/history-workbench.test.tsx -t "Agent process"`

Expected: FAIL because History receives no Agent API or process component.

- [ ] **Step 3: Implement task-bound lookup and read-only history UI**

Pass `api.agent` from `App` into `HistoryWorkbench`, load in the same request-generation pattern as detail, and render `AgentProcessDisclosure` in a labelled history section only for a non-null snapshot. Do not subscribe to terminal historical tasks.

- [ ] **Step 4: Verify GREEN and connected restart regression**

Run: `pnpm exec vitest run apps/desktop/test/renderer/history-workbench.test.tsx apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit Task 6**

Commit: `feat: restore agent process in history`

---

### Task 7: Integration audit, verification, and branch completion

**Files:**
- Modify only files required by failures found in the direct regression set.
- Test: all direct Agent activity, planning, IPC, Renderer, and history tests from Tasks 1–6.

**Interfaces:**
- Consumes: all task deliverables.
- Produces: one reviewed feature branch ready for non-force integration into `main`.

- [ ] **Step 1: Run the direct regression set**

Run the union of all Task 1–6 GREEN commands with `--no-file-parallelism --maxWorkers=1` where Vitest accepts them. Confirm no skipped targeted tests and no unexpected warnings.

- [ ] **Step 2: Run static verification**

Run: `pnpm typecheck`

Run: `pnpm build`

Run: `git diff --check origin/main...HEAD`

Expected: all exit 0; existing documented Vite chunk-size warning is non-blocking if unchanged.

- [ ] **Step 3: Audit every explicit requirement**

Map the spec requirements to current code/tests: truthful real milestones, safe projection, independent persistence, restart recovery, task lookup, live ordering, collapsed completion, one-time failure expansion, follow-latest scroll, legacy compatibility, and no raw/secret-bearing fields. Record any missing evidence as incomplete and fix it through a new RED-GREEN cycle.

- [ ] **Step 4: Run final repository verification once**

Run: `pnpm verify:task`

Expected: PASS. If the known baseline 5-second performance tests fail, reproduce them against unchanged `origin/main`, run the changed-scope direct suite, and do not label the repository gate passing unless the command exits 0.

- [ ] **Step 5: Request whole-branch code review**

Review `origin/main...HEAD` against the approved spec with severity-ranked findings. Fix every Critical or Important finding through tests first and rerun covering checks.

- [ ] **Step 6: Commit any final reviewed fixes**

Commit: `fix: align agent process visibility`

Omit this commit when review requires no changes.

- [ ] **Step 7: Integrate and push without force**

Fetch `origin`, confirm `origin/main` is an ancestor of the feature or merge current `origin/main` into the feature, rerun invalidated direct checks, push the feature, fast-forward or normally merge it into local `main`, and push `main`. Confirm with `git ls-remote origin refs/heads/main` that the remote hash equals the merged local `main` hash.
