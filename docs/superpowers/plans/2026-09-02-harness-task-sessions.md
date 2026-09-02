# Harness Task Sessions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build durable Agent/manual task sessions that support multi-turn planning, sidebar-wide search, task-scoped navigation, repeated runs, and identical save/export behavior for Agent and manual outputs.

**Architecture:** Add a stable task-session aggregate above immutable Agent planning sessions and Pipeline run IDs. Persist conversation and safe process events separately, expose a closed task-session API through Utility/Main/Preload, and route the Renderer by task-session ID while reusing existing run history, save-video, and export-task-package services.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod, atomic JSON persistence, Electron Utility/Main/Preload boundaries, React, Vitest, Testing Library, Playwright Electron layout acceptance.

**Spec:** `docs/superpowers/specs/2026-09-02-harness-task-sessions-design.md`

## Global Constraints

- Product-facing copy uses `onePix` or `一素`; never introduce alternate spellings.
- Domain, application, Pipeline, model-port, and Agent contracts cannot depend on Electron, React, Provider SDKs, or concrete storage.
- Renderer receives no Node.js, arbitrary IPC, secrets, raw Provider output, unrestricted paths, raw Memory/Knowledge content, or chain of thought.
- Agent conversation cannot approve or start work; validated planning, explicit approval, and the deterministic Pipeline remain mandatory.
- Existing Pipeline `task_id` remains a run identity; the new `task_session_id` is the stable sidebar task identity.
- Existing save-video/export-task-package services remain the only output export authorities.
- Test-first development is mandatory. After the final code change, run `pnpm verify:task` exactly once.
- Do not run packaging, release-hardening, performance, stability, or supply-chain gates unless `verify:task` escalates them.
- Work remains on `codex/harness-task-sessions`; preserve unrelated user changes and commit each independently reviewable task.

## File Responsibility Map

- `packages/domain/src/task-session.ts`: strict stable task-session and conversation-event domain schemas.
- `packages/application/src/task-session.ts`: storage ports plus pure task-session transition/link service.
- `packages/persistence/src/task-session-store.ts`: atomic CAS record store and searchable sidebar index.
- `packages/persistence/src/task-conversation-store.ts`: chunked append-only conversation journal.
- `packages/contracts/src/task-session.ts`: closed Renderer/Main task-session requests, views, pages, and events.
- `packages/agent-contracts/src/conversation.ts`: internal conversation decision/context/activity contracts.
- `packages/agent-runtime/src/conversation-adapter.ts`: strict Provider-backed `continue | plan` decision adapter.
- `apps/desktop/src/utility/task-session/service.ts`: desktop orchestration, reconciliation, conversation context, planning/run links, and deletion.
- `apps/desktop/src/utility/task-session/host.ts`: Utility command/event host and safe failure projection.
- `apps/desktop/src/main/task-session-utility-client.ts`: correlated Utility transport client.
- `apps/desktop/src/main/task-session-ipc-handlers.ts`: sender-authorized task-session IPC handlers.
- `apps/desktop/src/preload/task-session-api.ts`: validated named task-session methods and subscriptions.
- `apps/desktop/src/renderer/src/features/tasks/TaskSessionRoute.tsx`: task-session loader and Agent/manual route switch.
- `apps/desktop/src/renderer/src/features/tasks/AgentTaskConversation.tsx`: persisted Agent timeline, Send, Generate plan, and approval flow.
- `apps/desktop/src/renderer/src/features/tasks/ManualTaskEditor.tsx`: persisted manual draft editor and rerun flow.
- `apps/desktop/src/renderer/src/features/tasks/TaskRunPanel.tsx`: run-version selection and shared selected-run detail/actions.
- `apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx`: task search ownership.
- `apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx`: non-navigable groups and task-session rows.
- `apps/desktop/src/renderer/src/features/workspace/workspace-state.ts`: task-session-only task routing.
- `apps/desktop/src/renderer/src/App.tsx`: new-task-to-task-session transition and route composition.

---

### Task 1: Task-session domain contracts

**Files:**
- Create: `packages/domain/src/task-session.ts`
- Modify: `packages/domain/src/index.ts`
- Test: `packages/domain/test/task-session.test.ts`

**Interfaces:**
- Consumes: existing `TaskCreationDraftV1`, `TaskId`, `ProjectId`, `TaskDisplayTitle`, and ISO timestamp schemas.
- Produces: `taskSessionIdSchema`, `taskSessionSchema`, `taskConversationEventSchema`, `TaskSessionV1`, `TaskSessionId`, and `TaskConversationEventV1`.

- [ ] **Step 1: Write failing schema tests**

```ts
const valid = {
  schema_version: 1,
  task_session_id: `task_session_${"a".repeat(26)}`,
  kind: "agent",
  display_title: "兔子短片",
  output_policy: "global",
  phase: "conversing",
  agent_session_ids: [],
  run_task_ids: [],
  created_at: "2026-09-02T00:00:00.000Z",
  updated_at: "2026-09-02T00:00:00.000Z",
  revision: 0,
} as const;

expect(taskSessionSchema.parse(valid)).toEqual(valid);
expect(() => taskSessionSchema.parse({ ...valid, manual_draft: defaultTaskCreationDraft("script") })).toThrow();
expect(() => taskSessionSchema.parse({ ...valid, run_task_ids: ["task_a", "task_a"] })).toThrow(/unique/i);
expect(() => taskConversationEventSchema.parse({ ...message, api_key: "secret" })).toThrow();
```

- [ ] **Step 2: Run the focused test and observe RED**

Run: `pnpm vitest run packages/domain/test/task-session.test.ts`

Expected: FAIL because `task-session.ts` and its exports do not exist.

- [ ] **Step 3: Implement strict schemas and invariants**

Define the exact phase/outcome enums from the spec, use a new
`/^task_session_[a-z0-9]{26}$/u` identity, bound messages and summaries by UTF-8
bytes, use a discriminated event payload, and reject duplicate attempt IDs,
cross-kind fields, non-monotonic timestamps, and unknown keys.

- [ ] **Step 4: Run the focused domain tests and direct regressions**

Run: `pnpm vitest run packages/domain/test/task-session.test.ts packages/domain/test/project-workspace.test.ts packages/domain/test/task-creation-draft.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit the domain slice**

```bash
git add packages/domain/src/task-session.ts packages/domain/src/index.ts packages/domain/test/task-session.test.ts
git commit -m "feat(domain): define durable task sessions"
```

### Task 2: Atomic task-session and conversation persistence

**Files:**
- Create: `packages/application/src/task-session.ts`
- Modify: `packages/application/src/index.ts`
- Create: `packages/persistence/src/task-session-store.ts`
- Create: `packages/persistence/src/task-conversation-store.ts`
- Modify: `packages/persistence/src/index.ts`
- Test: `packages/application/test/task-session.test.ts`
- Test: `packages/persistence/test/task-session-store.test.ts`
- Test: `packages/persistence/test/task-conversation-store.test.ts`

**Interfaces:**
- Consumes: Task 1 domain types and existing atomic JSON/record-lease helpers.
- Produces: `TaskSessionStore`, `TaskConversationStore`, `TaskSessionListQuery`, `TaskSessionService`, `FileTaskSessionStore`, and `FileTaskConversationStore`.

- [ ] **Step 1: Write failing transition, CAS, search, and journal tests**

```ts
await service.create(agentSession);
await expect(service.linkRun(agentSession.task_session_id, "task_run_a", 0))
  .resolves.toMatchObject({ revision: 1, run_task_ids: ["task_run_a"] });
await expect(service.linkRun(agentSession.task_session_id, "task_run_a", 1))
  .resolves.toMatchObject({ revision: 1, run_task_ids: ["task_run_a"] });
await expect(store.save(staleValue, 0)).resolves.toBe(false);
await expect(index.list({ search: "兔子", limit: 20 })).resolves.toMatchObject({ items: [expect.objectContaining({ display_title: "兔子短片" })] });
await journal.append(userEvent, null);
await expect(journal.page(id, { limit: 20 })).resolves.toMatchObject({ items: [userEvent] });
```

- [ ] **Step 2: Run focused tests and observe RED**

Run: `pnpm vitest run packages/application/test/task-session.test.ts packages/persistence/test/task-session-store.test.ts packages/persistence/test/task-conversation-store.test.ts`

Expected: FAIL because ports, service, and stores are absent.

- [ ] **Step 3: Implement the pure service and stores**

Use one CAS record per task session, one bounded searchable index projection, and
chunked journal records with monotonic sequences. Search must filter the complete
index before cursor pagination. Duplicate idempotency keys return the prior
result; they never append a second message or run link.

- [ ] **Step 4: Run persistence failure/concurrency regressions**

Run: `pnpm vitest run packages/application/test/task-session.test.ts packages/persistence/test/task-session-store.test.ts packages/persistence/test/task-conversation-store.test.ts packages/persistence/test/task-workspace-store.test.ts packages/persistence/test/task-index.test.ts`

Expected: PASS, including two-store stale revision and interrupted-write cases.

- [ ] **Step 5: Commit the persistence slice**

```bash
git add packages/application/src/task-session.ts packages/application/src/index.ts packages/application/test/task-session.test.ts packages/persistence/src/task-session-store.ts packages/persistence/src/task-conversation-store.ts packages/persistence/src/index.ts packages/persistence/test/task-session-store.test.ts packages/persistence/test/task-conversation-store.test.ts
git commit -m "feat(persistence): store task sessions and conversations"
```

### Task 3: Public task-session contracts and desktop transport

**Files:**
- Create: `packages/contracts/src/task-session.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Test: `packages/contracts/test/task-session.test.ts`
- Test: `packages/contracts/test/ipc.test.ts`
- Create: `apps/desktop/src/main/task-session-utility-client.ts`
- Create: `apps/desktop/src/main/task-session-ipc-handlers.ts`
- Create: `apps/desktop/src/preload/task-session-api.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/preload/global.d.ts`
- Test: `apps/desktop/test/main/task-session-ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload/task-session-api.test.ts`

**Interfaces:**
- Consumes: Task 1/2 types and existing correlated Utility client, sender-policy, and validated preload patterns.
- Produces: `TaskSessionApi`, task-session IPC channel schemas, safe summary/detail/message/run views, and subscription events.

- [ ] **Step 1: Write failing strict-boundary tests**

```ts
expect(taskSessionListRequestSchema.parse({ schema_version: 1, search: "兔子", page_size: 20 }))
  .toMatchObject({ search: "兔子" });
expect(() => taskSessionSendRequestSchema.parse({ ...send, path: "/tmp/secret" })).toThrow();
expect(Object.values(taskSessionIpcChannels)).toEqual(expect.arrayContaining([
  "task-session:create-agent",
  "task-session:list",
  "task-session:get",
  "task-session:send",
  "task-session:subscribe",
]));
```

- [ ] **Step 2: Run contract/preload tests and observe RED**

Run: `pnpm vitest run packages/contracts/test/task-session.test.ts packages/contracts/test/ipc.test.ts apps/desktop/test/preload/task-session-api.test.ts`

Expected: FAIL on missing schemas/channels/API.

- [ ] **Step 3: Implement closed request/view/event schemas and transport adapters**

Expose named create/list/get/update/send/generate/delete/subscribe methods. Views
contain safe text, public attempt IDs, project identity, phase/outcome, and run
summaries only. Every Main handler validates sender and every Preload method
parses both request and response.

- [ ] **Step 4: Run boundary and security regressions**

Run: `pnpm vitest run packages/contracts/test/task-session.test.ts packages/contracts/test/ipc.test.ts apps/desktop/test/main/task-session-ipc-handlers.test.ts apps/desktop/test/preload/task-session-api.test.ts apps/desktop/test/security-policy.test.ts apps/desktop/test/preload-api.test.ts`

Expected: PASS with exact IPC allowlists and no secret/path projection.

- [ ] **Step 5: Commit the public-boundary slice**

```bash
git add packages/contracts/src/task-session.ts packages/contracts/src/index.ts packages/contracts/src/ipc.ts packages/contracts/test/task-session.test.ts packages/contracts/test/ipc.test.ts apps/desktop/src/main/task-session-utility-client.ts apps/desktop/src/main/task-session-ipc-handlers.ts apps/desktop/src/preload/task-session-api.ts apps/desktop/src/preload/api.ts apps/desktop/src/preload/global.d.ts apps/desktop/test/main/task-session-ipc-handlers.test.ts apps/desktop/test/preload/task-session-api.test.ts
git commit -m "feat(desktop): expose closed task session API"
```

### Task 4: Conversation decision adapter

**Files:**
- Create: `packages/agent-contracts/src/conversation.ts`
- Modify: `packages/agent-contracts/src/index.ts`
- Test: `packages/agent-contracts/test/conversation.test.ts`
- Create: `packages/agent-runtime/src/conversation-adapter.ts`
- Modify: `packages/agent-runtime/src/index.ts`
- Test: `packages/agent-runtime/test/conversation-adapter.test.ts`

**Interfaces:**
- Consumes: existing `Model`, `Runner`, trusted model bridge, Skill references, managed research evidence, and bounded public text schemas.
- Produces: `AgentConversationRequestV1`, `AgentConversationDecisionV1`, `AgentConversationActivityV1`, and `OpenAiAgentsConversationAdapter.decide(request, options)`.

- [ ] **Step 1: Write failing decision-contract and adapter tests**

```ts
expect(agentConversationDecisionSchema.parse({
  decision: "continue",
  assistant_message: "你希望视频更偏写实还是卡通？",
  rolling_summary: "用户希望生成兔子短片，画风未确定。",
})).toMatchObject({ decision: "continue" });

expect(await adapter.decide(request, { signal })).toMatchObject({ decision: "plan" });
expect(captured.run).toMatchObject({ outputType: expect.objectContaining({ type: "json_schema" }) });
```

- [ ] **Step 2: Run focused Agent tests and observe RED**

Run: `pnpm vitest run packages/agent-contracts/test/conversation.test.ts packages/agent-runtime/test/conversation-adapter.test.ts`

Expected: FAIL on missing contracts/adapter.

- [ ] **Step 3: Implement strict JSON-schema conversation decisions**

Build a dedicated system instruction that permits only `continue` or `plan`,
requires a bounded rolling summary, treats `user_requested` as a trusted planning
trigger, and prohibits execution/approval claims. Parse through the existing
portable JSON schema and sanitize all public strings.

- [ ] **Step 4: Test malformed output, abort, intent, and privacy cases**

Run: `pnpm vitest run packages/agent-contracts/test/conversation.test.ts packages/agent-runtime/test/conversation-adapter.test.ts packages/agent-runtime/test/model-bridge.test.ts packages/agent-runtime/test/boundary.test.ts`

Expected: PASS; malformed/extra-key/secret/path output fails closed.

- [ ] **Step 5: Commit the conversation-runtime slice**

```bash
git add packages/agent-contracts/src/conversation.ts packages/agent-contracts/src/index.ts packages/agent-contracts/test/conversation.test.ts packages/agent-runtime/src/conversation-adapter.ts packages/agent-runtime/src/index.ts packages/agent-runtime/test/conversation-adapter.test.ts
git commit -m "feat(agent): add multi-turn conversation decisions"
```

### Task 5: Desktop task-session orchestration and legacy reconciliation

**Files:**
- Create: `apps/desktop/src/utility/task-session/service.ts`
- Create: `apps/desktop/src/utility/task-session/host.ts`
- Create: `apps/desktop/src/utility/task-session/reconcile.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Test: `apps/desktop/test/utility/task-session-service.test.ts`
- Test: `apps/desktop/test/utility/task-session-host.test.ts`
- Test: `apps/desktop/test/utility/task-session-reconcile.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`

**Interfaces:**
- Consumes: Task 2 service/stores, Task 3 commands, Task 4 adapter, existing Agent coordinator/session/activity stores, Pipeline start/cancel ports, history repository, and project/workspace readers.
- Produces: authoritative task-session create/list/get/update/send/generate/link/delete/recover operations and Utility host messages.

- [ ] **Step 1: Write failing orchestration tests**

```ts
const created = await service.createAgent(createRequest);
expect(await service.send({ task_session_id: created.task_session_id, text: "先做卡通风格", intent: "chat" }))
  .toMatchObject({ decision: "continue" });
expect(planner.plan).not.toHaveBeenCalled();

await service.send({ task_session_id: created.task_session_id, text: "生成方案", intent: "generate" });
expect(planner.plan).toHaveBeenCalledTimes(1);
expect((await service.get(created.task_session_id)).phase).toBe("awaiting_approval");
```

- [ ] **Step 2: Run service/host tests and observe RED**

Run: `pnpm vitest run apps/desktop/test/utility/task-session-service.test.ts apps/desktop/test/utility/task-session-host.test.ts apps/desktop/test/utility/task-session-reconcile.test.ts`

Expected: FAIL because orchestration is missing.

- [ ] **Step 3: Implement persistence-before-provider flow and reconciliation**

Create the task before conversation or manual start, append the user message
before model invocation, build bounded context from rolling summary/recent turns
and existing Memory/Knowledge/Skill ports, invoke planning only for `decision:
"plan"`, and link Agent/run IDs idempotently. Reconcile unlinked histories on
startup without modifying run IDs or legacy runtime files.

- [ ] **Step 4: Test recovery, duplicate command, navigation-independent work, and failures**

Run: `pnpm vitest run apps/desktop/test/utility/task-session-service.test.ts apps/desktop/test/utility/task-session-host.test.ts apps/desktop/test/utility/task-session-reconcile.test.ts apps/desktop/test/utility/agent-recovery.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/ipc-handlers.test.ts`

Expected: PASS; Provider/plan/start failures leave the task readable and retryable.

- [ ] **Step 5: Commit the orchestration slice**

```bash
git add apps/desktop/src/utility/task-session apps/desktop/src/utility/index.ts apps/desktop/src/utility/runtime.ts apps/desktop/src/main/index.ts apps/desktop/src/main/ipc-handlers.ts apps/desktop/test/utility/task-session-service.test.ts apps/desktop/test/utility/task-session-host.test.ts apps/desktop/test/utility/task-session-reconcile.test.ts apps/desktop/test/ipc-handlers.test.ts
git commit -m "feat(tasks): orchestrate durable task sessions"
```

### Task 6: Task-scoped Agent lookup, activity, approval, and cancellation

**Files:**
- Modify: `packages/contracts/src/agent.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `apps/desktop/src/main/agent-utility-client.ts`
- Modify: `apps/desktop/src/main/agent-ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/agent-api.ts`
- Modify: `apps/desktop/src/renderer/src/hooks/useAgentSession.ts`
- Test: `packages/contracts/test/agent.test.ts`
- Test: `apps/desktop/test/utility/agent-service.test.ts`
- Test: `apps/desktop/test/main/agent-ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload/agent-api.test.ts`

**Interfaces:**
- Consumes: authoritative Agent session IDs linked by Task 5.
- Produces: `agent.sessionGet(request)`, session-ID-filtered subscriptions, and a hook that recovers one task's linked session rather than the global current pointer.

- [ ] **Step 1: Write failing task-scoped session tests**

```ts
await expect(api.sessionGet({ agent_session_id: SESSION_A })).resolves.toMatchObject({
  session: { agent_session_id: SESSION_A },
});
publishStatus(SESSION_B);
expect(listenerForA).not.toHaveBeenCalled();
publishStatus(SESSION_A);
expect(listenerForA).toHaveBeenCalledTimes(1);
```

- [ ] **Step 2: Run focused Agent boundary tests and observe RED**

Run: `pnpm vitest run packages/contracts/test/agent.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/main/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts`

Expected: FAIL on missing task-scoped query/subscription behavior.

- [ ] **Step 3: Implement owned session lookup and filtered subscriptions**

Keep `agent.current` for backward compatibility but make task routes use exact
session identity and owner token. Approval, reject, and cancel continue validating
the bound owner/bundle/context/plan identities.

- [ ] **Step 4: Run Agent planning/recovery regressions**

Run: `pnpm vitest run packages/contracts/test/agent.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/main/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx apps/desktop/test/utility/agent-recovery.test.ts`

Expected: PASS and no cross-task status delivery.

- [ ] **Step 5: Commit the task-scoped Agent slice**

```bash
git add packages/contracts/src/agent.ts packages/contracts/test/agent.test.ts apps/desktop/src/utility/agent/service.ts apps/desktop/src/main/agent-utility-client.ts apps/desktop/src/main/agent-ipc-handlers.ts apps/desktop/src/preload/agent-api.ts apps/desktop/src/renderer/src/hooks/useAgentSession.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/main/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts
git commit -m "feat(agent): scope sessions to durable tasks"
```

### Task 7: Sidebar catalog, global search, and non-navigable groups

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx`
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx`
- Modify: `apps/desktop/src/renderer/src/features/workspace/workspace-state.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/renderer/project-sidebar.test.tsx`
- Test: `apps/desktop/test/renderer/workspace-state.test.ts`
- Test: `apps/desktop/test/renderer/workspace-navigation.test.tsx`
- Test: `apps/desktop/test/localization.test.ts`

**Interfaces:**
- Consumes: Task 3 list API and task summary views.
- Produces: debounced full-index search, expandable task groups, and `WorkspaceDestination = new-task | task-session | configuration`.

- [ ] **Step 1: Write failing sidebar behavior tests**

```tsx
expect(screen.getByRole("searchbox", { name: "搜索任务" })).toBeInTheDocument();
await user.type(screen.getByRole("searchbox"), "兔子");
await waitFor(() => expect(api.taskSession.list).toHaveBeenLastCalledWith(
  expect.objectContaining({ search: "兔子" }),
));
expect(screen.queryByRole("button", { name: "一粟" })).not.toBeInTheDocument();
await user.click(screen.getByRole("button", { name: "展开一粟" }));
expect(screen.getByRole("button", { name: "兔子短片" })).toBeInTheDocument();
```

- [ ] **Step 2: Run sidebar/navigation tests and observe RED**

Run: `pnpm vitest run apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/workspace-state.test.ts apps/desktop/test/renderer/workspace-navigation.test.tsx`

Expected: FAIL because search and task-session destinations are absent and group labels navigate.

- [ ] **Step 3: Implement search, grouping, and route reducer changes**

Move task loading to the task-session API, debounce search, auto-expand only
matching groups, restore prior expansion on clear, render group titles as text,
retain chevrons/actions, and remove project/other main destinations.

- [ ] **Step 4: Run renderer/localization regressions**

Run: `pnpm vitest run apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/project-action-menu.test.tsx apps/desktop/test/renderer/workspace-state.test.ts apps/desktop/test/renderer/workspace-navigation.test.tsx apps/desktop/test/localization.test.ts apps/desktop/test/renderer-localization.test.tsx`

Expected: PASS with project actions unchanged.

- [ ] **Step 5: Commit the sidebar slice**

```bash
git add apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx apps/desktop/src/renderer/src/features/workspace/workspace-state.ts apps/desktop/src/renderer/src/app.css apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/workspace-state.test.ts apps/desktop/test/renderer/workspace-navigation.test.tsx apps/desktop/test/localization.test.ts
git commit -m "feat(sidebar): search durable tasks"
```

### Task 8: Persisted Agent task conversation route

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/TaskSessionRoute.tsx`
- Create: `apps/desktop/src/renderer/src/features/tasks/AgentTaskConversation.tsx`
- Create: `apps/desktop/src/renderer/src/hooks/useTaskSession.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/NewTaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentConversationTimeline.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentProcessDisclosure.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/renderer/task-session-route.test.tsx`
- Test: `apps/desktop/test/renderer/agent-task-conversation.test.tsx`
- Test: `apps/desktop/test/renderer/new-task-workspace.test.tsx`

**Interfaces:**
- Consumes: Task 3 API, Task 5 flow, Task 6 task-scoped Agent API.
- Produces: first-send persistence/navigation, durable conversation pagination, Send/Generate plan actions, approval/revise flow, and foldable safe process details.

- [ ] **Step 1: Write failing Agent UX tests**

```tsx
await user.type(screen.getByRole("textbox", { name: "描述你想创作的内容" }), "做一条兔子视频");
await user.click(screen.getByRole("button", { name: "发送" }));
expect(api.taskSession.createAgent).toHaveBeenCalledBefore(api.taskSession.send);
expect(onNavigate).toHaveBeenCalledWith(expect.objectContaining({ kind: "task-session" }));
expect(await screen.findByText("你希望画风偏卡通还是写实？")).toBeInTheDocument();
expect(screen.queryByText("审批点")).not.toBeInTheDocument();
await user.click(screen.getByRole("button", { name: "生成方案" }));
expect(await screen.findByRole("button", { name: "批准生成" })).toBeInTheDocument();
```

- [ ] **Step 2: Run Agent route tests and observe RED**

Run: `pnpm vitest run apps/desktop/test/renderer/task-session-route.test.tsx apps/desktop/test/renderer/agent-task-conversation.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx`

Expected: FAIL because the durable route and distinct composer actions are absent.

- [ ] **Step 3: Implement task-scoped Agent UI**

Persist before send, immediately navigate, restore paginated messages and linked
plan activity, keep the composer after completion, show approval only for an
awaiting plan, and keep navigation enabled during background work.

- [ ] **Step 4: Run Agent renderer regressions**

Run: `pnpm vitest run apps/desktop/test/renderer/task-session-route.test.tsx apps/desktop/test/renderer/agent-task-conversation.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer/agent-conversation.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx`

Expected: PASS for multi-turn, reload, revise, approval, retry, and cancellation.

- [ ] **Step 5: Commit the Agent UI slice**

```bash
git add apps/desktop/src/renderer/src/features/tasks/TaskSessionRoute.tsx apps/desktop/src/renderer/src/features/tasks/AgentTaskConversation.tsx apps/desktop/src/renderer/src/hooks/useTaskSession.ts apps/desktop/src/renderer/src/features/tasks/NewTaskWorkspace.tsx apps/desktop/src/renderer/src/features/tasks/AgentConversationTimeline.tsx apps/desktop/src/renderer/src/features/tasks/AgentProcessDisclosure.tsx apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/app.css apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer/task-session-route.test.tsx apps/desktop/test/renderer/agent-task-conversation.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx
git commit -m "feat(agent): persist task conversations"
```

### Task 9: Persisted manual task editor and rerun flow

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/ManualTaskEditor.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/task-creation-api.ts`
- Modify: manual form components under `apps/desktop/src/renderer/src/features/tasks/*Form.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskSessionRoute.tsx`
- Test: `apps/desktop/test/renderer/manual-task-editor.test.tsx`
- Test: direct form tests under `apps/desktop/test/renderer/new-task-workspace.test.tsx`
- Test: `apps/desktop/test/ipc-handlers.test.ts`

**Interfaces:**
- Consumes: task-session create/update/link API and existing prepared-task form callbacks.
- Produces: `onCreateRequested(draft)`, `onDraftChanged(draft, revision)`, and a manual route that restores, edits, starts, cancels, and reruns one stable task.

- [ ] **Step 1: Write failing manual persistence tests**

```tsx
await user.click(screen.getByRole("button", { name: "创建视频" }));
expect(api.taskSession.createManual).toHaveBeenCalledBefore(api.task.start);
expect(onNavigate).toHaveBeenCalledWith(expect.objectContaining({ kind: "task-session" }));
api.task.start.mockRejectedValueOnce(new Error("provider unavailable"));
expect(await screen.findByText("任务启动失败，可修改后重试")).toBeInTheDocument();
await user.click(screen.getByRole("button", { name: "重试" }));
expect(api.taskSession.createManual).toHaveBeenCalledTimes(1);
```

- [ ] **Step 2: Run manual route tests and observe RED**

Run: `pnpm vitest run apps/desktop/test/renderer/manual-task-editor.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx`

Expected: FAIL because manual forms do not persist a stable task before start.

- [ ] **Step 3: Add draft/start callbacks and manual task route**

Adapt each existing form without duplicating request-building logic. The stable
task owns the safe draft; every successful start links a fresh run ID. A start
failure leaves the editor mounted under the same task route.

- [ ] **Step 4: Run every direct-form regression**

Run: `pnpm vitest run apps/desktop/test/renderer/manual-task-editor.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/quick-create-request.test.ts apps/desktop/test/asset-create-request.test.ts apps/desktop/test/digital-human-request.test.ts apps/desktop/test/image-to-video-request.test.ts apps/desktop/test/action-transfer-request.test.ts apps/desktop/test/batch-create-request.test.ts apps/desktop/test/ipc-handlers.test.ts`

Expected: PASS; task creation occurs once and retries add run attempts only.

- [ ] **Step 5: Commit the manual-task slice**

```bash
git add apps/desktop/src/renderer/src/features/tasks/ManualTaskEditor.tsx apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx apps/desktop/src/renderer/src/features/tasks/task-creation-api.ts apps/desktop/src/renderer/src/features/tasks/*Form.tsx apps/desktop/src/renderer/src/features/tasks/TaskSessionRoute.tsx apps/desktop/test/renderer/manual-task-editor.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/ipc-handlers.test.ts
git commit -m "feat(tasks): persist manual task drafts"
```

### Task 10: Shared run versions, save video, and export package

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/TaskRunPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/features/history/HistoryDetail.tsx`
- Modify: `apps/desktop/src/renderer/src/features/history/HistoryWorkbench.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskSessionRoute.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/renderer/task-run-panel.test.tsx`
- Test: `apps/desktop/test/renderer/history-workbench.test.tsx`
- Test: `apps/desktop/test/history-workbench.test.tsx`

**Interfaces:**
- Consumes: linked run summaries/detail and existing `history.saveVideo(runTaskId)` / `history.exportTask(runTaskId)` methods.
- Produces: `selectDefaultRun(runs)` and a shared run panel used identically by Agent and manual task routes.

- [ ] **Step 1: Write failing output-parity tests**

```tsx
expect(selectDefaultRun([successfulOlder, failedNewer])).toBe(successfulOlder.task_id);
await user.click(screen.getByRole("button", { name: "保存视频" }));
expect(api.history.saveVideo).toHaveBeenCalledWith(successfulOlder.task_id);
await user.click(screen.getByRole("button", { name: "导出任务包" }));
expect(api.history.exportTask).toHaveBeenCalledWith(successfulOlder.task_id);
expect(screen.queryByRole("searchbox", { name: "搜索历史任务" })).not.toBeInTheDocument();
```

- [ ] **Step 2: Run run-panel/history tests and observe RED**

Run: `pnpm vitest run apps/desktop/test/renderer/task-run-panel.test.tsx apps/desktop/test/renderer/history-workbench.test.tsx apps/desktop/test/history-workbench.test.tsx`

Expected: FAIL because task routes lack a run panel and shared actions.

- [ ] **Step 3: Extract reusable selected-run operations and implement version selection**

Keep `HistoryWorkbench` behavior intact while making `HistoryDetail` purely
presentational. Task routes render no global toolbar/list. Use selected run ID for
save/export and retain the prior playable selection after a newer failed run.

- [ ] **Step 4: Run output, protocol, and export regressions**

Run: `pnpm vitest run apps/desktop/test/renderer/task-run-panel.test.tsx apps/desktop/test/renderer/history-workbench.test.tsx apps/desktop/test/history-workbench.test.tsx apps/desktop/test/history-export-service.test.ts apps/desktop/test/history-video-save-service.test.ts apps/desktop/test/history-media-protocol.test.ts`

Expected: PASS for both task kinds and all existing eligibility/error states.

- [ ] **Step 5: Commit the output-parity slice**

```bash
git add apps/desktop/src/renderer/src/features/tasks/TaskRunPanel.tsx apps/desktop/src/renderer/src/features/history/HistoryDetail.tsx apps/desktop/src/renderer/src/features/history/HistoryWorkbench.tsx apps/desktop/src/renderer/src/features/tasks/TaskSessionRoute.tsx apps/desktop/src/renderer/src/app.css apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer/task-run-panel.test.tsx apps/desktop/test/renderer/history-workbench.test.tsx apps/desktop/test/history-workbench.test.tsx
git commit -m "feat(tasks): share run output save and export"
```

### Task 11: Deletion, recovery, localization, and accessibility integration

**Files:**
- Modify: `apps/desktop/src/utility/task-session/service.ts`
- Modify: `apps/desktop/src/utility/task-session/reconcile.ts`
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskSessionRoute.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/utility/task-session-service.test.ts`
- Test: `apps/desktop/test/utility/task-session-reconcile.test.ts`
- Test: `apps/desktop/test/renderer/project-sidebar.test.tsx`
- Test: `apps/desktop/test/renderer/task-session-route.test.tsx`
- Test: `apps/desktop/test/renderer-localization.test.tsx`
- Test: `apps/desktop/test/renderer-layout-runtime.test.ts`

**Interfaces:**
- Consumes: all prior task-session and run APIs.
- Produces: guarded multi-run deletion, retryable partial-delete state, restart restoration, complete Chinese/English copy, focus management, and responsive layout.

- [ ] **Step 1: Write failing integration edge-case tests**

```ts
await expect(service.deleteTask(activeTaskId, revision)).rejects.toMatchObject({ code: "TASK_ACTIVE" });
historyDelete.mockRejectedValueOnce(new Error("disk busy"));
await expect(service.deleteTask(id, revision)).rejects.toMatchObject({ retryable: true });
expect(await service.get(id)).toMatchObject({ persistence_warning: true });
```

```tsx
await user.click(screen.getByRole("button", { name: "删除任务" }));
expect(await screen.findByRole("heading", { name: "新任务" })).toHaveFocus();
expect(document.querySelector(".history-toolbar")).toBeNull();
```

- [ ] **Step 2: Run integration edge tests and observe RED**

Run: `pnpm vitest run apps/desktop/test/utility/task-session-service.test.ts apps/desktop/test/utility/task-session-reconcile.test.ts apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/task-session-route.test.tsx apps/desktop/test/renderer-localization.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts`

Expected: FAIL on incomplete delete/recovery/accessibility behavior.

- [ ] **Step 3: Implement guarded deletion and final UI states**

Delete linked runs only through history deletion, retain a warning on partial
failure, remove journals/session last, return selection to new-task, restore task
state after restart, and finish all copy, focus, compact/wide, loading, empty,
error, retry, and unavailable-process states.

- [ ] **Step 4: Run the complete focused feature regression set**

Run: `pnpm vitest run packages/domain/test/task-session.test.ts packages/application/test/task-session.test.ts packages/persistence/test/task-session-store.test.ts packages/persistence/test/task-conversation-store.test.ts packages/contracts/test/task-session.test.ts packages/agent-contracts/test/conversation.test.ts packages/agent-runtime/test/conversation-adapter.test.ts apps/desktop/test/utility/task-session-service.test.ts apps/desktop/test/utility/task-session-host.test.ts apps/desktop/test/utility/task-session-reconcile.test.ts apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/task-session-route.test.tsx apps/desktop/test/renderer/agent-task-conversation.test.tsx apps/desktop/test/renderer/manual-task-editor.test.tsx apps/desktop/test/renderer/task-run-panel.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts apps/desktop/test/renderer-localization.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit the integration slice**

```bash
git add apps/desktop/src/utility/task-session apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx apps/desktop/src/renderer/src/features/tasks/TaskSessionRoute.tsx apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/src/renderer/src/app.css apps/desktop/test/utility/task-session-service.test.ts apps/desktop/test/utility/task-session-reconcile.test.ts apps/desktop/test/renderer/project-sidebar.test.tsx apps/desktop/test/renderer/task-session-route.test.tsx apps/desktop/test/renderer-localization.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts
git commit -m "feat(tasks): complete task session recovery"
```

### Task 12: Full verification and real Electron acceptance

**Files:**
- Modify only if a verification failure exposes a real implementation defect.
- Test evidence: command output and Electron screenshots/logs; do not add release evidence artifacts unless the verifier requires them.

**Interfaces:**
- Consumes: the completed feature.
- Produces: requirement-by-requirement proof and a clean feature branch ready for review/integration.

- [ ] **Step 1: Run pre-verifier static and production-renderer checks**

Run: `pnpm typecheck`

Expected: PASS.

Run: `pnpm --filter @onepix/desktop build`

Expected: PASS.

- [ ] **Step 2: Perform real Electron acceptance**

Run the development application and verify all nine acceptance scenarios in
spec section 14.5, including restart recovery and Agent output save/export.
Capture only safe UI screenshots/logs; do not persist credentials or signed URLs.

- [ ] **Step 3: Fix any acceptance defect with a fresh RED/GREEN cycle**

For each defect, add the smallest focused regression test, run it to see RED,
apply the minimal implementation fix, and rerun that focused set. Any code change
invalidates prior final verification.

- [ ] **Step 4: Run the mandated final verifier exactly once after the final code change**

Run: `pnpm verify:task`

Expected: PASS. If it escalates additional gates, run only the named escalations.

- [ ] **Step 5: Audit every specification requirement and inspect the final diff**

Run: `git status --short && git diff --check && git log --oneline --decorate -15`

Confirm multi-turn/restart, readiness/explicit planning, approval, search,
non-clickable groups, Agent/manual persistence, reruns, detail-only manual view,
Agent save/export parity, recovery, security, localization, and accessibility all
have direct test or real-runtime evidence.

- [ ] **Step 6: Commit only if verification required a final fix**

Use `git status --short` to identify the concrete RED/GREEN fix files, stage only
those files, and commit them as `fix(tasks): resolve task session acceptance
defect`. Do not create an empty verification commit.
