# Task Conversation Streaming And UI Reconciliation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore the established onePix Agent creation UI on durable task sessions, add true streamed conversation replies with reliable cancellation and turn-scoped process/error presentation, repair sidebar interactions, and remove the source-product legacy-history import surface.

**Architecture:** Keep `TaskSessionV1`, Agent plan attempts, and Pipeline runs as separate durable authorities. Add safe persisted Agent composition references and turn failures to the task journal, add a transient reply-delta subscription beside durable detail snapshots, and add optional streaming only to the conversation text-generation path; buffered structured plan generation remains unchanged. Implement each subsystem behind strict Zod contracts and preserve buffered fallback for Providers without an admitted SSE binding.

**Tech Stack:** TypeScript 7, React 19, Zod 4, Electron IPC/Utility worker messaging, `@openai/agents`, pnpm workspaces, Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-09-03-task-conversation-streaming-and-ui-reconciliation-design.md`

## Global Constraints

- Product-facing copy uses `onePix` and Chinese name `一素` only.
- Renderer cannot access Node.js, arbitrary IPC, Provider secrets, or unrestricted filesystem APIs.
- Agent conversation and planning cannot bypass the deterministic Pipeline kernel, plan validation, budget checks, or approval.
- JSON task artifacts remain the source of truth; transient reply deltas are never recovery authority.
- Existing task-session journals and already-normalized history remain readable without destructive migration.
- Unsupported streaming bindings show the complete validated response immediately; they never simulate a typewriter delay.
- No Provider request is retried after the first visible reply delta.
- No raw Provider bytes, prompt text, credentials, endpoint, path, stack trace, or arbitrary exception text crosses the Renderer boundary.
- Follow TDD for every runtime behavior: focused RED, focused GREEN, direct regression set, then commit.
- After the final code change run `pnpm verify:task` exactly once; no later code edit may follow that passing run.

---

### Task 1: Sidebar menu dismissal and group navigation

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/projects/RowActionMenu.tsx`
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/project-action-menu.test.tsx`
- Test: `apps/desktop/test/renderer/project-action-menu.test.tsx`

**Interfaces:**
- Consumes: existing `onNavigate(destination: WorkspaceDestination)` and `RowActionMenu` actions.
- Produces: outside-pointer dismissal, direct Project/Other label navigation, and no history icon controls.

- [ ] **Step 1: Add focused failing Renderer tests**

Add tests that open a row menu, dispatch `pointerDown(document.body)`, and assert the menu disappears without refocusing the trigger. Add navigation tests asserting the Project and Other label buttons call `onNavigate`, while the chevron, Plus, and More controls do not. Assert no button has the old open-history accessible name.

```tsx
await userEvent.click(screen.getByRole("button", { name: "More actions for Project A" }));
expect(screen.getByRole("menu")).toBeTruthy();
fireEvent.pointerDown(document.body);
expect(screen.queryByRole("menu")).toBeNull();

await userEvent.click(screen.getByRole("button", { name: "Project A" }));
expect(onNavigate).toHaveBeenLastCalledWith({ kind: "project", project_id: PROJECT_ID });
expect(screen.queryByRole("button", { name: /Open history/u })).toBeNull();
```

- [ ] **Step 2: Run the focused tests and verify RED**

Run:

```bash
pnpm exec vitest run apps/desktop/test/renderer/project-action-menu.test.tsx
```

Expected: outside-pointer and direct-label navigation assertions fail against the current static labels/menu state.

- [ ] **Step 3: Implement outside dismissal and direct labels**

Give `RowActionMenu` a root ref and install a capture-phase `pointerdown` listener only while open. Close without forcing focus on outside pointer; keep Escape/action focus behavior. Replace static group labels with buttons calling the existing destinations, remove `History` imports/buttons, and set `.project-row-label { cursor: pointer; }` while rename inputs remain `cursor: text`.

- [ ] **Step 4: Run focused tests and direct sidebar regressions**

Run:

```bash
pnpm exec vitest run apps/desktop/test/renderer/project-action-menu.test.tsx apps/desktop/test/renderer/project-sidebar.test.tsx
```

Expected: PASS.

- [ ] **Step 5: Commit Task 1**

```bash
git add apps/desktop/src/renderer/src/features/projects/RowActionMenu.tsx apps/desktop/src/renderer/src/features/projects/ProjectTree.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/project-action-menu.test.tsx
git commit -m "fix(workspace): restore sidebar item interactions"
```

### Task 2: Remove the source-product legacy-history import surface

**Files:**
- Modify: `packages/contracts/src/history-utility.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `packages/contracts/test/utility.test.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/main/history-utility-client.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/utility/history/services.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/renderer/src/features/history/HistoryWorkbench.tsx`
- Modify: `apps/desktop/src/renderer/src/features/history/HistoryToolbar.tsx`
- Modify: `apps/desktop/src/renderer/src/features/history/HistoryList.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: relevant tests under `apps/desktop/test/`
- Keep: `packages/persistence/src/legacy-history.ts` and normalized-history readers needed by existing records.

**Interfaces:**
- Removes: `historyImportLegacy`, `HistoryApi.importLegacy`, `history.import`, `history.imported`, and `legacyImportGrantSchema` from callable surfaces.
- Preserves: list/get/delete/export/save-video and read projection of existing `pipeline_id: "legacy-history"` records.

- [ ] **Step 1: Change contract tests to assert the import channel and command are absent**

Replace positive import assertions with absence assertions:

```ts
expect(Object.values(ipcChannels)).not.toContain("history:import-legacy");
expect(utilityCommandSchema.safeParse({
  ...HISTORY_ENVELOPE,
  grant: importGrant,
  type: "history.import",
}).success).toBe(false);
```

Update History workbench tests to assert neither the toolbar nor empty state has an Import legacy history button.

- [ ] **Step 2: Run contract and History workbench tests and verify RED**

```bash
pnpm exec vitest run packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts apps/desktop/test/history-workbench.test.tsx apps/desktop/test/renderer/history-workbench.test.tsx
```

Expected: current public contracts and Renderer still expose the import action.

- [ ] **Step 3: Remove the callable import path end to end**

Delete the IPC channel, Preload method, Main handler/directory grant, Utility client method and command branch, History service entry, Renderer callbacks/buttons, and import-only localization. Remove import-only composition from desktop startup. Do not delete existing data or the repository-owned reader required to project already-normalized history.

- [ ] **Step 4: Repair typed fixtures and run the complete direct regression set**

Remove obsolete `importLegacy` mocks from API fixtures and delete import-only tests while retaining list/get/export/save/delete coverage.

```bash
pnpm exec vitest run packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/history-utility-client.test.ts apps/desktop/test/history-services.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/history-workbench.test.tsx apps/desktop/test/renderer/history-workbench.test.tsx
```

Expected: PASS, including an existing normalized legacy-history read case.

- [ ] **Step 5: Commit Task 2**

```bash
git add packages/contracts apps/desktop/src apps/desktop/test
git commit -m "refactor(history): remove legacy import surface"
```

### Task 3: Version durable Agent composition and turn failure contracts

**Files:**
- Modify: `packages/domain/src/task-session.ts`
- Modify: `packages/domain/src/index.ts`
- Test: `packages/domain/test/task-session.test.ts`
- Modify: `packages/contracts/src/task-session.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/test/task-session.test.ts`
- Modify: `packages/contracts/test/utility.test.ts`

**Interfaces:**
- Produces:

```ts
interface TaskAgentCompositionV1 {
  readonly context_documents: readonly {
    readonly document_id: string;
    readonly display_label: string;
  }[];
  readonly model_overrides?: AgentModelOverrides;
  readonly selected_skills: readonly AgentSkillReferenceV1[];
}

type TaskConversationPayloadV1 =
  | ExistingPayloads
  | {
      readonly type: "assistant.failure";
      readonly stage: "context" | "conversation" | "planning" | "cancellation";
      readonly code: OnePixErrorCode;
      readonly reason?: BoundedPublicReasonCode;
      readonly retryable: boolean;
    };
```

- Extends: create-agent/update requests and task detail views with optional `agent_composition`.

- [ ] **Step 1: Write failing schema tests for configuration and failure events**

Test valid empty/automatic composition, selected documents/Skills/model overrides, duplicate rejection, bounds, unsafe label rejection, manual-task rejection, and a strict assistant failure. Verify an existing V1 task without composition still parses.

- [ ] **Step 2: Run focused schema tests and verify RED**

```bash
pnpm exec vitest run packages/domain/test/task-session.test.ts packages/contracts/test/task-session.test.ts packages/contracts/test/utility.test.ts
```

Expected: new fields/event variants are rejected or absent.

- [ ] **Step 3: Add strict schemas and public projections**

Define repository-owned safe schemas without importing React, Electron, or Provider SDKs. Reuse the existing Agent model/Skill schemas only from a layer allowed by the package dependency graph; if domain cannot import Agent contracts, define a narrow domain composition schema and map it at the desktop boundary. Add optional composition to Agent task sessions and create/update requests, and add `assistant.failure` to the journal union.

- [ ] **Step 4: Run schema regressions**

```bash
pnpm exec vitest run packages/domain/test packages/contracts/test/task-session.test.ts packages/contracts/test/utility.test.ts packages/contracts/test/ipc.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add packages/domain packages/contracts
git commit -m "feat(tasks): persist agent composition and failures"
```

### Task 4: Make task conversation operations live, durable, and cancellable

**Files:**
- Modify: `apps/desktop/src/utility/task-session/service.ts`
- Modify: `apps/desktop/src/utility/task-session/host.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `apps/desktop/test/utility/task-session-service.test.ts`
- Test: `apps/desktop/test/utility/task-session-host.test.ts`

**Interfaces:**
- Produces one active operation per task:

```ts
interface ActiveTaskConversation {
  readonly controller: AbortController;
  readonly operation_id: string;
  readonly turn_sequence: number;
}
```

- Persists process status transitions and `assistant.failure` before settling a failed operation.
- `cancel(request)` aborts conversation/context, delegates planning cancellation, or delegates Pipeline cancellation according to active phase.

- [ ] **Step 1: Write failing service tests**

Cover: first user event publishes immediately; each process transition publishes; two sends for one task cannot run concurrently; cancel aborts a blocked conversation promise; a late resolution cannot append success after cancellation; conversation/planning exceptions append a typed failure to the same turn; create/update persist composition.

```ts
const blocked = deferred<AgentConversationDecisionV1>();
conversation.decide.mockImplementation((_request, { signal }) =>
  abortable(blocked.promise, signal));
const sending = service.send(sendRequest);
await until(() => published.some(hasRunningDecision));
await service.cancel(cancelRequest);
await expect(sending).rejects.toMatchObject({ name: "AbortError" });
expect(await events()).toContainEqual(expect.objectContaining({
  payload: expect.objectContaining({ type: "assistant.failure", stage: "cancellation" }),
}));
```

- [ ] **Step 2: Run service tests and verify RED**

```bash
pnpm exec vitest run apps/desktop/test/utility/task-session-service.test.ts apps/desktop/test/utility/task-session-host.test.ts
```

Expected: current service permits no conversational cancel and publishes only coarse snapshots.

- [ ] **Step 3: Implement task-scoped operation ownership**

Add an active-operation map, serialize sends per task, derive process event IDs by operation/kind/status, publish after persisted transitions, and seal every terminal path. Extend context loading to resolve selected document references, selected active Skill manifests, and model policy from persisted composition. Map expected failures to bounded `assistant.failure` events.

- [ ] **Step 4: Implement phase-aware cancellation and race arbitration**

Abort active conversation first; otherwise use current Agent/Pipeline cancel ports. Use operation identity and session CAS before appending final reply/plan link. Treat no-active-work cancel as idempotent detail return. Ensure Host handles cancel concurrently with the long send.

- [ ] **Step 5: Run service regressions**

```bash
pnpm exec vitest run apps/desktop/test/utility/task-session-service.test.ts apps/desktop/test/utility/task-session-host.test.ts apps/desktop/test/utility/task-session-reconcile.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit Task 4**

```bash
git add apps/desktop/src/utility/task-session apps/desktop/src/utility/index.ts apps/desktop/test/utility
git commit -m "feat(tasks): cancel and journal conversation work"
```

### Task 5: Restore the established durable Agent composer and per-turn timeline

**Files:**
- Replace/refactor: `apps/desktop/src/renderer/src/features/tasks/NewAgentTaskComposer.tsx`
- Replace/refactor: `apps/desktop/src/renderer/src/features/tasks/AgentTaskConversation.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskSessionRoute.tsx`
- Reuse/extract from: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Reuse: `apps/desktop/src/renderer/src/features/tasks/AgentModelSettings.tsx`
- Reuse: `apps/desktop/src/renderer/src/features/tasks/AgentSkillPicker.tsx`
- Create: `apps/desktop/src/renderer/src/features/tasks/task-conversation-turns.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/renderer/new-agent-task-composer.test.tsx`
- Test: `apps/desktop/test/renderer/task-session-route.test.tsx`
- Create/Test: `apps/desktop/test/renderer/task-conversation-turns.test.ts`

**Interfaces:**
- Produces `projectTaskConversation(events)` that returns ordered turns containing user message, activity, reply, failure, plan link, and system notices.
- New-task Start performs create-without-message, calls `onCreated` immediately, then sends the first message.
- One run control sends while idle and cancels while any conversation/planning/run is active.

- [ ] **Step 1: Write failing pure turn-projection tests**

```ts
expect(projectTaskConversation([
  user(0, "first"), process(1, "memory"), assistant(2, "reply"),
  user(3, "second"), failure(4, "planning", "internal_error"),
])).toMatchObject([
  { user: "first", activities: [{ kind: "memory" }], reply: "reply" },
  { user: "second", failure: { stage: "planning", code: "internal_error" } },
]);
```

Also cover legacy `system.notice` grouping and running/completed process reduction.

- [ ] **Step 2: Write failing component tests for the restored UI**

Assert task settings, prompt, Add context, Add Skill, model settings, and exactly one Start/Cancel control. Assert process and failure render inside the owning assistant bubble and no global operation error duplicates them. Assert create resolves and navigates before the first send resolves.

- [ ] **Step 3: Run focused Renderer tests and verify RED**

```bash
pnpm exec vitest run apps/desktop/test/renderer/task-conversation-turns.test.ts apps/desktop/test/renderer/new-agent-task-composer.test.tsx apps/desktop/test/renderer/task-session-route.test.tsx
```

Expected: current two-button composer/global process disclosure fails the assertions.

- [ ] **Step 4: Implement pure turn projection and shared presentation pieces**

Extract reusable composer controls rather than reintroducing the legacy session controller. Wire document import, Skill selection, model settings, and task settings to durable composition create/update calls. Render each process disclosure/reply/failure/plan in one assistant bubble using existing visual components.

- [ ] **Step 5: Implement the single Start/Cancel lifecycle**

On first Start persist a draft task and composition, navigate, and initiate send. On later Start update composition if changed and send. Switch the same control to Cancel immediately while the local operation is accepted or the durable phase is active. Keep approval/revision inside the plan card.

- [ ] **Step 6: Run Renderer regressions**

```bash
pnpm exec vitest run apps/desktop/test/renderer/new-agent-task-composer.test.tsx apps/desktop/test/renderer/task-session-route.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/project-sidebar.test.tsx
```

Expected: PASS.

- [ ] **Step 7: Commit Task 5**

```bash
git add apps/desktop/src/renderer/src/features/tasks apps/desktop/src/renderer/src/app.css apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer
git commit -m "feat(tasks): restore durable agent conversation UI"
```

### Task 6: Add an admitted streaming text-generation port and SSE transport

**Files:**
- Modify: `packages/model-ports/src/generation/text.ts`
- Modify: `packages/model-ports/src/index.ts`
- Test: `packages/model-ports/test/generation.test.ts`
- Modify: `packages/provider-adapters/src/llm/binding.ts`
- Modify: `packages/provider-adapters/src/llm/openai-compatible-binding.ts`
- Modify: `packages/provider-adapters/src/llm/request.ts`
- Modify: `packages/provider-adapters/src/llm/adapter.ts`
- Create: `packages/provider-adapters/src/llm/sse.ts`
- Modify: `packages/provider-adapters/src/http/contracts.ts`
- Modify: `packages/provider-adapters/src/node/http-transport.ts`
- Test: `packages/provider-adapters/test/llm-openai-kernel.test.ts`
- Create/Test: `packages/provider-adapters/test/llm-sse.test.ts`
- Modify direct binding/transport tests affected by the new optional method.

**Interfaces:**
- Produces:

```ts
type TextGenerationStreamEvent =
  | { readonly type: "text.delta"; readonly sequence: number; readonly text: string }
  | { readonly type: "response.completed"; readonly result: TextGenerationResult };

interface TextGenerationPort {
  generate(request: TextGenerationRequest, signal: AbortSignal): Promise<TextGenerationResult>;
  stream?(request: TextGenerationRequest, signal: AbortSignal): AsyncIterable<TextGenerationStreamEvent>;
}
```

- [ ] **Step 1: Write failing port and SSE parser tests**

Test strict event schemas, monotonic sequences, bounded chunks, CRLF/LF frames, comments, multiple `data:` lines, `[DONE]`, JSON split across bytes, invalid UTF-8, oversized frame, abort, and truncated terminal response.

- [ ] **Step 2: Run focused tests and verify RED**

```bash
pnpm exec vitest run packages/model-ports/test/generation.test.ts packages/provider-adapters/test/llm-sse.test.ts packages/provider-adapters/test/llm-openai-kernel.test.ts
```

Expected: stream contracts/parser do not exist and requests still force `stream: false`.

- [ ] **Step 3: Implement strict streaming contracts and bounded SSE decoding**

Add optional `stream`, typed events, and a streaming HTTP response body that is available only to admitted transports. Implement an incremental UTF-8/SSE decoder with explicit byte/frame/event limits. Keep credentials and target authority in the existing transport.

- [ ] **Step 4: Implement OpenAI-compatible chat streaming with safe retry semantics**

Build `stream: true` only through the streaming method, decode `choices[].delta.content`, buffer the full JSON text for the terminal `TextGenerationResult`, and stop automatic retry after the first emitted delta. Buffered `generate` remains byte-for-byte compatible.

- [ ] **Step 5: Run Provider regressions**

```bash
pnpm exec vitest run packages/model-ports/test packages/provider-adapters/test/llm-sse.test.ts packages/provider-adapters/test/llm-openai-kernel.test.ts packages/provider-adapters/test/openai-compatible-text.test.ts packages/provider-adapters/test/http-transport.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit Task 6**

```bash
git add packages/model-ports packages/provider-adapters
git commit -m "feat(providers): stream admitted text responses"
```

### Task 7: Stream safe structured conversation replies through Agent Runtime

**Files:**
- Modify: `packages/agent-runtime/src/model-bridge.ts`
- Modify: `packages/agent-runtime/src/conversation-adapter.ts`
- Create: `packages/agent-runtime/src/conversation-json-stream.ts`
- Modify: `packages/agent-runtime/src/index.ts`
- Modify: `packages/agent-runtime/test/model-bridge.test.ts`
- Modify: `packages/agent-runtime/test/conversation-adapter.test.ts`
- Create/Test: `packages/agent-runtime/test/conversation-json-stream.test.ts`
- Modify: `apps/desktop/src/utility/agent/runtime-factory.ts`

**Interfaces:**
- Extends `AgentConversationDecisionPort.decide` options:

```ts
interface AgentConversationDecisionOptions {
  readonly signal: AbortSignal;
  readonly onAssistantDelta?: (delta: string) => void | Promise<void>;
}
```

- The final return type remains `Promise<AgentConversationDecisionV1>`.

- [ ] **Step 1: Write failing incremental JSON decoder tests**

Feed arbitrary raw JSON chunks and assert only decoded `assistant_message` text is emitted. Cover escapes, split Unicode, unsafe cumulative text, URLs/absolute paths split across chunks, output bounds, wrong field order, malformed JSON, and final mismatch.

- [ ] **Step 2: Write failing model bridge/conversation adapter tests**

Assert `getStreamedResponse` consumes `TextGenerationPort.stream`, emits Agent SDK raw/output delta events in order, returns one final response, and falls back to buffered `getResponse` when `stream` is absent. Assert the adapter invokes `onAssistantDelta` before its final promise resolves and never invokes planning authority.

- [ ] **Step 3: Run focused tests and verify RED**

```bash
pnpm exec vitest run packages/agent-runtime/test/conversation-json-stream.test.ts packages/agent-runtime/test/model-bridge.test.ts packages/agent-runtime/test/conversation-adapter.test.ts
```

Expected: bridge throws `agent_streaming_unsupported` and no safe decoder exists.

- [ ] **Step 4: Implement the stream bridge and safe decision decoder**

Map model-port events to the `@openai/agents` `StreamEvent` contract, retain usage/terminal response, and expose only safe decoded conversation deltas. Validate the complete final output with `agentConversationDecisionSchema`; enforce that explicit user-requested planning still yields `decision: "plan"`.

- [ ] **Step 5: Run Agent Runtime regressions**

```bash
pnpm exec vitest run packages/agent-runtime/test apps/desktop/test/utility/agent-planning-production-bridge.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit Task 7**

```bash
git add packages/agent-runtime apps/desktop/src/utility/agent/runtime-factory.ts apps/desktop/test/utility/agent-planning-production-bridge.test.ts
git commit -m "feat(agent): stream safe conversation decisions"
```

### Task 8: Bridge transient task reply deltas to the Renderer

**Files:**
- Modify: `packages/contracts/src/task-session.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/test/task-session.test.ts`
- Modify: `packages/contracts/test/utility.test.ts`
- Modify: `apps/desktop/src/utility/task-session/service.ts`
- Modify: `apps/desktop/src/utility/task-session/host.ts`
- Modify: `apps/desktop/src/main/task-session-utility-client.ts`
- Modify: `apps/desktop/src/main/task-session-ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/task-session-api.ts`
- Modify: `apps/desktop/src/renderer/src/hooks/useTaskSession.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentTaskConversation.tsx`
- Test: corresponding Utility client, Preload, hook, and route tests.

**Interfaces:**
- Produces `TaskSessionSubscriptionEventV1` as a strict union of durable detail changes and transient `reply.delta` events.
- `useTaskSession` exposes `streamingReply?: { operationId; turnSequence; text }` and clears it only on matching final/failure/cancel.

- [ ] **Step 1: Write failing contract and bridge tests**

Assert delta schema bounds, event ordering/de-duplication, wrong-task rejection, subscription delivery before command completion, reconnect behavior, late-delta suppression, and final durable replacement.

- [ ] **Step 2: Run bridge tests and verify RED**

```bash
pnpm exec vitest run packages/contracts/test/task-session.test.ts packages/contracts/test/utility.test.ts apps/desktop/test/main/task-session-utility-client.test.ts apps/desktop/test/main/task-session-ipc-handlers.test.ts apps/desktop/test/preload/task-session-api.test.ts apps/desktop/test/renderer/task-session-route.test.tsx
```

Expected: subscriptions accept only complete detail snapshots.

- [ ] **Step 3: Implement transient delta publication and closed transport**

Pass `onAssistantDelta` from task service to conversation adapter, assign monotonic per-operation delta sequences, validate and publish through Utility/Main/Preload, and never persist deltas. Extend the Renderer hook to merge by operation/sequence and discard stale chunks.

- [ ] **Step 4: Render live reply text in the owning assistant bubble**

Attach transient text to the unmatched active user turn. Replace it with the persisted assistant reply on final detail, or retain it as visibly incomplete beside a durable failure. Unsupported streaming paths receive no deltas and render the final reply immediately.

- [ ] **Step 5: Run end-to-end task-session component regressions**

```bash
pnpm exec vitest run packages/contracts/test/task-session.test.ts packages/contracts/test/utility.test.ts apps/desktop/test/main/task-session-utility-client.test.ts apps/desktop/test/main/task-session-ipc-handlers.test.ts apps/desktop/test/preload/task-session-api.test.ts apps/desktop/test/renderer/task-session-route.test.tsx apps/desktop/test/utility/task-session-service.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit Task 8**

```bash
git add packages/contracts apps/desktop/src/utility/task-session apps/desktop/src/main apps/desktop/src/preload apps/desktop/src/renderer/src apps/desktop/test
git commit -m "feat(tasks): deliver live conversation reply deltas"
```

### Task 9: Cross-feature regression and completion verification

**Files:**
- Modify only if a focused failing regression exposes a real gap before final verification.
- Review: all files changed since `e05abd4d`.

**Interfaces:**
- Consumes every task deliverable.
- Produces fresh verification evidence for the complete approved specification.

- [ ] **Step 1: Run the assembled focused regression suite**

```bash
pnpm exec vitest run packages/domain/test/task-session.test.ts packages/contracts/test/task-session.test.ts packages/contracts/test/utility.test.ts packages/model-ports/test/generation.test.ts packages/provider-adapters/test/llm-sse.test.ts packages/provider-adapters/test/llm-openai-kernel.test.ts packages/agent-runtime/test/conversation-json-stream.test.ts packages/agent-runtime/test/conversation-adapter.test.ts apps/desktop/test/utility/task-session-service.test.ts apps/desktop/test/main/task-session-utility-client.test.ts apps/desktop/test/renderer/project-action-menu.test.tsx apps/desktop/test/renderer/new-agent-task-composer.test.tsx apps/desktop/test/renderer/task-session-route.test.tsx apps/desktop/test/history-workbench.test.tsx
```

Expected: PASS with zero failed tests.

- [ ] **Step 2: Run typecheck before the final task verifier**

```bash
pnpm typecheck
```

Expected: exit 0.

- [ ] **Step 3: Audit every explicit specification requirement**

Check the diff and tests for: outside click; direct labels/cursor; no history icons; no legacy import surface; old composer structure; persisted context/Skills/models; single Start/Cancel; per-turn process; real deltas before final; no fake typewriter; buffered planning unchanged; effective cancel; turn-scoped durable errors; existing history readability; save/export unaffected.

- [ ] **Step 4: Run the required final verifier exactly once**

```bash
pnpm verify:task
```

Expected: exit 0. Do not edit code after this run.

- [ ] **Step 5: Request code review and resolve only verified findings**

Use `superpowers:requesting-code-review`. If code changes are required, invalidate Step 4, return to the focused RED/GREEN cycle, and run `pnpm verify:task` exactly once again after the new final code change.

- [ ] **Step 6: Commit final non-code plan/checklist bookkeeping only if needed**

Do not modify code or generated artifacts after a passing final verifier. Confirm `git status --short`, commit any already-verified intended changes, and proceed with `superpowers:finishing-a-development-branch` according to the user's integration instruction.
