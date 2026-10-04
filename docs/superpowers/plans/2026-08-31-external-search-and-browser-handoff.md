# External Search Connectors And Browser Handoff Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Exa and Tavily independently configurable search backends for the planning Agent and let an authenticated research page pause for user login, then resume the same planning conversation.

**Architecture:** Complete the existing onePix-owned planning research loop, then bind its provider-neutral `web.search` command to Main-owned Exa/Tavily adapters over a narrow bridge. Package exact connector authority as reviewed Skill Bundle V2 resources. Extend the existing isolated Electron research page with a task-scoped visible handoff, while Agent session state and Renderer IPC expose only sanitized action metadata.

**Tech Stack:** TypeScript 7 strict mode, Zod 4, React 19, Electron 39, pnpm workspaces, Vitest, Electron `safeStorage`, MessagePort bridges, Skill Bundle V2.

**Spec:** `docs/superpowers/specs/2026-08-31-external-search-and-browser-handoff-design.md`

## Global Constraints

- Product-facing copy uses `onePix` and `一素` exactly.
- Domain, application, Pipeline, model-port, and Agent contracts do not depend on Electron, React, Provider SDKs, or concrete storage.
- Renderer receives no Node authority, arbitrary IPC, API keys, credential references, cookies, form values, raw Provider errors, or unrestricted browser handles.
- Search remains provider-neutral at the Agent command boundary and does not require model-managed search.
- Search keys are encrypted at rest and never serialized into ordinary settings, Skill resources, Agent context, activities, traces, or logs.
- Authenticated browser state is isolated to one live task and is cleared on close, cancel, completion, expiry, or shutdown.
- JSON task artifacts remain the first-release authority and the deterministic Pipeline remains the only media execution path.
- Runtime behavior is developed test-first; after the final code change run `pnpm verify:task` exactly once.

---

### Task 1: Complete The Provider-Neutral Planning Research Loop

**Files:**
- Create: `packages/agent-contracts/src/research.ts`
- Create: `packages/agent-contracts/src/command-request.ts`
- Modify: `packages/agent-contracts/src/index.ts`
- Create: `packages/agent-runtime/src/planning-research-adapter.ts`
- Modify: `packages/agent-runtime/src/index.ts`
- Create: `packages/agent-execution/src/planning-research-runner.ts`
- Modify: `packages/agent-execution/src/index.ts`
- Create: `packages/agent-planning/src/research.ts`
- Modify: `packages/agent-planning/src/ports.ts`
- Modify: `packages/agent-planning/src/coordinator.ts`
- Test: `packages/agent-contracts/test/agent-research.test.ts`
- Test: `packages/agent-runtime/test/planning-research-adapter.test.ts`
- Test: `packages/agent-execution/test/planning-research-runner.test.ts`
- Test: `packages/agent-planning/test/coordinator.test.ts`

**Interfaces:**
- Consumes: current Agent context, Skill Bundle resolution, `AgentCommandRegistry`, plan budgets, and final `AgentRuntimePortV2`.
- Produces: `PlanningResearchDecisionPort`, `ManagedPlanningResearchPort`, persisted structured observations, research artifacts, and an optional `AgentPlanningResearchPort` before final planning.

- [ ] **Step 1: Write failing strict-contract tests**

```ts
it("admits one command decision without callback authority", () => {
  expect(planningWorkerDecisionSchema.parse({
    request: {
      command: { id: "web.search", version: "1.0.0" },
      command_id: `cmd_${"a".repeat(32)}`,
      input: { max_results: 5, query: "onePix", safe_search: "strict", schema_version: 1 },
      schema_version: 1,
      task_id: `agtask_${"b".repeat(32)}`,
    },
    schema_version: 1,
    type: "command",
  }).type).toBe("command");
});
```

Add bounded phase, source, observation, artifact, completion, and failure schemas. Move the command-request shape into `@onepix/agent-contracts` and re-export it from Agent Execution for compatibility.

- [ ] **Step 2: Run the contract test and verify the expected failure**

Run: `pnpm vitest run packages/agent-contracts/test/agent-research.test.ts`

Expected: FAIL because the research contracts are absent.

- [ ] **Step 3: Implement the stateless one-decision model adapter**

```ts
export interface PlanningResearchDecisionPort {
  decide(
    turn: PlanningResearchTurnV1,
    options: { readonly signal: AbortSignal },
  ): Promise<PlanningWorkerDecisionV1>;
}
```

Build a fresh Agents SDK call with `tools: []`, `maxTurns: 1`, structured output, no handoffs, no MCP, and explicit untrusted-observation delimiters. Do not relax the existing `model-bridge` tool rejection.

- [ ] **Step 4: Run the adapter test and implement the bounded runner**

Run: `pnpm vitest run packages/agent-runtime/test/planning-research-adapter.test.ts`

Expected before implementation: FAIL because the adapter is absent.

The runner validates every command against selected Skills, task grants, approval, budget, and registry; persists after each decision; returns command observations to the next model turn; admits only schema-valid artifacts; rejects repeated successful canonical requests; and requires declared completion kinds.

- [ ] **Step 5: Run runner tests and integrate research before final planning**

Run: `pnpm vitest run packages/agent-execution/test/planning-research-runner.test.ts`

Expected before implementation: FAIL because the runner is absent.

Add an optional research port to the coordinator. Research-needed goals execute the loop and append verified artifacts/source citations to final context. Goals without research retain the existing planning path and model-call count.

- [ ] **Step 6: Run the research foundation regression set**

Run: `pnpm vitest run packages/agent-contracts/test/agent-research.test.ts packages/agent-runtime/test/planning-research-adapter.test.ts packages/agent-execution/test/planning-research-runner.test.ts packages/agent-planning/test/coordinator.test.ts`

Expected: PASS.

- [ ] **Step 7: Commit the planning research loop**

```bash
git add packages/agent-contracts packages/agent-runtime packages/agent-execution packages/agent-planning
git commit -m "feat: run bounded planning research"
```

### Task 2: Define Search Connector Contracts And Encrypted Settings

**Files:**
- Create: `packages/contracts/src/search-connectors.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Create: `apps/desktop/src/main/search-connector-settings-service.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Test: `packages/contracts/test/search-connectors.test.ts`
- Test: `apps/desktop/test/search-connector-settings-service.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Produces: fixed connector IDs, sanitized settings views, strict mutation/test requests, bounded public errors, and `OnePixApi.searchConnectors`.
- Consumes: `CredentialService`, atomic settings storage, Electron `safeStorage`, and fixed IPC registration.

- [ ] **Step 1: Write failing contract and persistence tests**

```ts
it("projects configured state without exposing a key", () => {
  const view = searchConnectorSettingsViewSchema.parse({
    connectors: [{ configured: true, enabled: true, id: "exa", primary: true }],
    schema_version: 1,
  });
  expect(JSON.stringify(view)).not.toContain("fixture-secret");
});

it("encrypts replacement keys and keeps ordinary settings secret-free", async () => {
  await service.setCredential({ connector_id: "tavily", secret: "tvly-fixture-secret" });
  expect(JSON.stringify(await ordinaryFile.readJson())).not.toContain("fixture-secret");
  expect(encryptedFile.bytes()).not.toContain(new TextEncoder().encode("fixture-secret"));
});
```

- [ ] **Step 2: Run focused tests and confirm missing contracts/services**

Run: `pnpm vitest run packages/contracts/test/search-connectors.test.ts apps/desktop/test/search-connector-settings-service.test.ts`

Expected: FAIL because search connector settings do not exist.

- [ ] **Step 3: Implement strict encrypted connector storage**

Use fixed IDs `exa` and `tavily`. Persist `{ enabled, primary }` in `search-connectors.json` and secrets in `search-credentials.bin`. Serialize all writes, perform atomic replacement, reject blank/oversized secrets, and expose only `configured`. Removing a key disables the connector. Enabling requires a configured key. Primary selection remains deterministic.

- [ ] **Step 4: Add fixed IPC and Preload APIs**

```ts
searchConnectors: {
  get(): Promise<SearchConnectorSettingsViewV1>;
  setCredential(connectorId: SearchConnectorId, secret: string): Promise<SearchConnectorSettingsViewV1>;
  setEnabled(connectorId: SearchConnectorId, enabled: boolean): Promise<SearchConnectorSettingsViewV1>;
  setPrimary(connectorId: SearchConnectorId): Promise<SearchConnectorSettingsViewV1>;
  removeCredential(connectorId: SearchConnectorId): Promise<SearchConnectorSettingsViewV1>;
  test(connectorId: SearchConnectorId): Promise<SearchConnectorTestResultV1>;
}
```

Every handler validates trusted sender, exact request/response schema, and sanitized failure. Renderer never sees a credential reference or provider response body.

- [ ] **Step 5: Run contracts, storage, handler, and preload tests**

Run: `pnpm vitest run packages/contracts/test/search-connectors.test.ts apps/desktop/test/search-connector-settings-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit encrypted connector settings**

```bash
git add packages/contracts apps/desktop/src/main apps/desktop/src/preload apps/desktop/test
git commit -m "feat: configure encrypted search connectors"
```

### Task 3: Implement Exa, Tavily, Dispatcher, And The Main-to-Utility Bridge

**Files:**
- Create: `packages/provider-adapters/src/research/external-search-common.ts`
- Create: `packages/provider-adapters/src/research/exa-search-adapter.ts`
- Create: `packages/provider-adapters/src/research/tavily-search-adapter.ts`
- Create: `packages/provider-adapters/src/research/search-dispatcher.ts`
- Modify: `packages/provider-adapters/src/research/index.ts`
- Create: `apps/desktop/src/shared/external-search-bridge.ts`
- Create: `apps/desktop/src/main/external-search-bridge-host.ts`
- Create: `apps/desktop/src/utility/agent/external-search-client.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/main/electron-utility-child.ts`
- Modify: `apps/desktop/src/main/utility-supervisor.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `packages/provider-adapters/test/exa-search-adapter.test.ts`
- Test: `packages/provider-adapters/test/tavily-search-adapter.test.ts`
- Test: `packages/provider-adapters/test/search-dispatcher.test.ts`
- Test: `apps/desktop/test/external-search-bridge-host.test.ts`
- Test: `apps/desktop/test/utility/external-search-client.test.ts`

**Interfaces:**
- Consumes: encrypted credential resolver, fixed HTTPS endpoints, `WebSearchRequestV1`, frozen provider order, task cancellation, and an injected fetch transport.
- Produces: only `WebSearchResultPageV1` or bounded connector failure codes over a single-generation MessagePort.

- [ ] **Step 1: Write failing adapter request/normalization tests**

```ts
it("authenticates Exa with x-api-key and normalizes results", async () => {
  const page = await adapter.search(request, signal);
  expect(transport.requests[0]?.headers).toMatchObject({ "x-api-key": "exa-fixture" });
  expect(page).toMatchObject({ provider_id: "exa", results: [{ canonical_url: "https://example.com/a" }] });
});

it("uses Tavily basic search without generated answers or raw content", async () => {
  await adapter.search(request, signal);
  expect(transport.requests[0]?.body).toMatchObject({
    include_answer: false,
    include_images: false,
    include_raw_content: false,
    search_depth: "basic",
  });
});
```

- [ ] **Step 2: Run adapter tests and verify missing implementations**

Run: `pnpm vitest run packages/provider-adapters/test/exa-search-adapter.test.ts packages/provider-adapters/test/tavily-search-adapter.test.ts`

Expected: FAIL because the adapters are absent.

- [ ] **Step 3: Implement shared normalization and strict adapters**

Cap response bytes, parse strict provider response shapes, accept only canonical public HTTPS URLs, remove fragments and duplicates, truncate bounded UTF-8 fields, compute stable source/page digests, honor timeout/cancellation, and map status codes without raw response data.

- [ ] **Step 4: Write and implement deterministic fallback tests**

```ts
it.each(["timeout", "network", "rate_limited", "upstream"])(
  "falls back after %s",
  async (code) => expect(await dispatcher(primaryFailure(code)).search(request, signal))
    .toMatchObject({ provider_id: "tavily" }),
);

it.each(["invalid_credential", "forbidden", "quota", "billing", "invalid_response", "unsafe_url"])(
  "does not fall back after %s",
  async (code) => expect(dispatcher(primaryFailure(code)).search(request, signal)).rejects.toMatchObject({ code }),
);
```

- [ ] **Step 5: Add the strict search bridge**

Mirror the bounded Browser Research bridge lifecycle: one port per Utility generation, unique request IDs, maximum pending/issued requests, cancellation, timeout, strict responses, disposal on protocol violation, and normalized error codes. Main owns adapters and credential resolution; Utility receives only the provider-neutral client.

- [ ] **Step 6: Run adapter and bridge tests**

Run: `pnpm vitest run packages/provider-adapters/test/exa-search-adapter.test.ts packages/provider-adapters/test/tavily-search-adapter.test.ts packages/provider-adapters/test/search-dispatcher.test.ts apps/desktop/test/external-search-bridge-host.test.ts apps/desktop/test/utility/external-search-client.test.ts`

Expected: PASS.

- [ ] **Step 7: Commit external search runtime**

```bash
git add packages/provider-adapters apps/desktop/src apps/desktop/test
git commit -m "feat: execute Exa and Tavily search"
```

### Task 4: Bind Connector Skills And Search Availability Into Planning

**Files:**
- Create: `resources/skills-v2/exa-search-connector/SKILL.md`
- Create: `resources/skills-v2/exa-search-connector/skill.json`
- Create: `resources/skills-v2/exa-search-connector/references/provider.md`
- Create: `resources/skills-v2/tavily-search-connector/SKILL.md`
- Create: `resources/skills-v2/tavily-search-connector/skill.json`
- Create: `resources/skills-v2/tavily-search-connector/references/provider.md`
- Modify: `resources/skills-v2/web-research/SKILL.md`
- Modify: `scripts/compile-agent-skills.mjs`
- Create: `packages/agent-planning/src/skill-router.ts`
- Modify: `packages/agent-planning/src/context-assembler.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `packages/skills/test/bundle.test.ts`
- Test: `packages/agent-planning/test/skill-router.test.ts`
- Test: `apps/desktop/test/utility/agent-service.test.ts`

**Interfaces:**
- Consumes: active compiled Skill catalog and the sanitized, immutable search capability snapshot delivered at run admission.
- Produces: a selected Skill closure whose exact bundle digests, connector order, credential slots, hosts, and `web.search` grant are frozen into the research run.

- [ ] **Step 1: Read the skill-creator and writing-skills instructions completely**

Apply both skills to the two new reviewed bundles and their compiler/package tests.

- [ ] **Step 2: Write failing availability and permission-binding tests**

```ts
it("selects Exa research without model-managed web_search", () => {
  const selected = router.select(goal, { connectors: [enabledExa()], managed_tools: [] });
  expect(selected.skills.map(({ id }) => id)).toContain("exa-search-connector");
  expect(selected.commands).toContainEqual({ id: "web.search", version: "1.0.0" });
});

it("rejects a connector whose credential slot or host is not admitted", () => {
  expect(() => router.select(goal, { connectors: [exaWithoutCredential()] })).toThrow();
});
```

- [ ] **Step 3: Run router/Skill tests and confirm missing bundles**

Run: `pnpm vitest run packages/agent-planning/test/skill-router.test.ts packages/skills/test/bundle.test.ts`

Expected: FAIL because connector Skills and runtime binding are absent.

- [ ] **Step 4: Implement the minimum deterministic Skill closure**

Select provider-neutral research/writing Skills only for research-dependent goals or explicit user selection. Add enabled connector Skills in frozen provider order. Verify every connector's configured credential slot, exact host, `web.search` dependency, and compiled digest. Never activate user-authored script Skills merely because they declare a search capability.

- [ ] **Step 5: Add reviewed connector bundles and compile the exact inventory**

Both bundles declare no scripts, no browser, no workspace prefix, one exact credential slot, one exact host, and `web.search@1.0.0`. Their instructions explain provider characteristics and normalized evidence handling but contain no key, endpoint override, or authority escalation.

- [ ] **Step 6: Run Skill compilation and planning regressions**

Run: `pnpm agent-skills:check`

Run: `pnpm vitest run packages/skills/test packages/agent-planning/test/skill-router.test.ts apps/desktop/test/utility/agent-service.test.ts`

Expected: PASS.

- [ ] **Step 7: Commit connector Skills and planning binding**

```bash
git add resources/skills-v2 scripts/compile-agent-skills.mjs packages/agent-planning apps/desktop/src/utility apps/desktop/test/utility/agent-service.test.ts
git commit -m "feat: bind search connector Skills"
```

### Task 5: Add Browser Interaction Hints And A Visible Task-Scoped Window

**Files:**
- Modify: `packages/research/src/browser.ts`
- Modify: `packages/research/src/index.ts`
- Modify: `packages/contracts/src/browser-research.ts`
- Modify: `apps/desktop/src/main/browser-research-host.ts`
- Modify: `apps/desktop/src/main/electron-browser-research-page.ts`
- Create: `apps/desktop/src/main/research-browser-window.ts`
- Modify: `apps/desktop/src/main/browser-research-bridge-host.ts`
- Modify: `apps/desktop/src/shared/browser-research-bridge.ts`
- Modify: `apps/desktop/src/utility/agent/browser-research-client.ts`
- Test: `packages/research/test/browser.test.ts`
- Test: `packages/contracts/test/browser-research.test.ts`
- Test: `apps/desktop/test/browser-research-host.test.ts`
- Test: `apps/desktop/test/electron-browser-research-page.test.ts`
- Test: `apps/desktop/test/research-browser-window.test.ts`
- Test: `apps/desktop/test/browser-research-bridge-host.test.ts`
- Test: `apps/desktop/test/utility/browser-research-client.test.ts`

**Interfaces:**
- Extends: browser snapshot with an optional sanitized `interaction_hint` and Browser Research port with request/show/hide/complete handoff operations.
- Produces: an opaque action ID bound internally to one page capability and a Main-owned visible window using the same ephemeral session.

- [ ] **Step 1: Write failing hint-redaction tests**

```ts
it("reports authentication without returning form values", async () => {
  const snapshot = await browser.open(openRequest, signal);
  expect(snapshot.interaction_hint).toEqual({ kind: "authentication", origin: "https://example.com" });
  expect(JSON.stringify(snapshot)).not.toContain("fixture-password");
});
```

The fixed extraction script detects only bounded login affordances and returns no input value, cookie, storage, header, or secret-bearing field name.

- [ ] **Step 2: Run browser host tests and verify expected failure**

Run: `pnpm vitest run packages/research/test/browser.test.ts apps/desktop/test/browser-research-host.test.ts`

Expected: FAIL because interaction hints are absent.

- [ ] **Step 3: Implement the visible-window abstraction test-first**

The window attaches the existing page view, shows trusted onePix chrome with the canonical origin and ephemeral-session notice, supports focus/reopen, and detaches without destroying the session. Remote content keeps sandbox, context isolation, no Node/preload, public-HTTPS request validation, denied downloads, denied permissions, denied popups/new windows, and denied external protocols.

- [ ] **Step 4: Add bridge operations and lifecycle checks**

Add strict `request_handoff`, `show_handoff`, `hide_handoff`, `complete_handoff`, and `cancel_handoff` operations. Bind action IDs to page IDs internally, cap live actions, enforce unique IDs, clear storage on terminal lifecycle, and never send a page handle or cookie to Utility/Renderer.

- [ ] **Step 5: Run complete browser boundary tests**

Run: `pnpm vitest run packages/research/test/browser.test.ts packages/contracts/test/browser-research.test.ts apps/desktop/test/browser-research-host.test.ts apps/desktop/test/electron-browser-research-page.test.ts apps/desktop/test/research-browser-window.test.ts apps/desktop/test/browser-research-bridge-host.test.ts apps/desktop/test/utility/browser-research-client.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit the visible isolated browser**

```bash
git add packages/research packages/contracts apps/desktop/src/main apps/desktop/src/shared apps/desktop/src/utility apps/desktop/test
git commit -m "feat: add interactive research browser handoff"
```

### Task 6: Pause And Resume Agent Sessions Around User Login

**Files:**
- Modify: `packages/agent-contracts/src/session.ts`
- Modify: `packages/agent-contracts/src/research.ts`
- Modify: `packages/agent-planning/src/session-machine.ts`
- Modify: `packages/agent-planning/src/coordinator.ts`
- Modify: `packages/agent-execution/src/planning-research-runner.ts`
- Modify: `packages/contracts/src/agent.ts`
- Modify: `apps/desktop/src/main/agent-ipc-handlers.ts`
- Modify: `apps/desktop/src/main/agent-utility-client.ts`
- Modify: `apps/desktop/src/preload/agent-api.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Test: `packages/agent-contracts/test/agent-session.test.ts`
- Test: `packages/agent-planning/test/session-machine.test.ts`
- Test: `packages/agent-planning/test/coordinator.test.ts`
- Test: `packages/agent-execution/test/planning-research-runner.test.ts`
- Test: `packages/contracts/test/agent.test.ts`
- Test: `apps/desktop/test/agent-ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload/agent-api.test.ts`

**Interfaces:**
- Produces: public `AgentBrowserUserActionV1`, session status `awaiting_user_action`, owner-bound open/complete requests, persisted pause receipts, and same-run resume.
- Consumes: internal browser action capability and the planning research runner's persisted continuation state.

- [ ] **Step 1: Write failing session transition tests**

```ts
it("pauses planning for a sanitized browser action and resumes the same session", () => {
  const waiting = reduceAgentSession(planningSession(), {
    action: browserAction,
    timestamp,
    type: "user-action.requested",
  });
  expect(waiting).toMatchObject({ status: "awaiting_user_action", user_action: browserAction });
  expect(reduceAgentSession(waiting, {
    action_id: browserAction.action_id,
    timestamp,
    type: "user-action.completed",
  })).toMatchObject({ agent_session_id: waiting.agent_session_id, status: "planning" });
});
```

- [ ] **Step 2: Run session tests and verify expected failure**

Run: `pnpm vitest run packages/agent-contracts/test/agent-session.test.ts packages/agent-planning/test/session-machine.test.ts`

Expected: FAIL because the status and events are absent.

- [ ] **Step 3: Implement owner/revision/action-bound IPC**

Add `agent:user-action-open` and `agent:user-action-complete`. Require `agent_session_id`, `owner_token`, exact `revision`, and `action_id`. Open only focuses the bound Main window. Complete captures a sanitized snapshot, persists a receipt, transitions to planning, and resumes the exact runner continuation. Expired, stale, wrong-owner, missing-page, or non-waiting requests fail closed.

- [ ] **Step 4: Implement interruption instead of false recovery**

On Utility generation loss or app restart, a waiting browser action becomes `interrupted` with a bounded public reason. Never claim a live authenticated session was restored.

- [ ] **Step 5: Run contract, state, runner, IPC, and preload tests**

Run: `pnpm vitest run packages/agent-contracts/test/agent-session.test.ts packages/agent-planning/test/session-machine.test.ts packages/agent-planning/test/coordinator.test.ts packages/agent-execution/test/planning-research-runner.test.ts packages/contracts/test/agent.test.ts apps/desktop/test/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit login pause and continuation**

```bash
git add packages/agent-contracts packages/agent-planning packages/agent-execution packages/contracts apps/desktop/src apps/desktop/test
git commit -m "feat: resume Agent planning after browser login"
```

### Task 7: Build Search Settings And Conversation Handoff UI

**Files:**
- Create: `apps/desktop/src/renderer/src/features/settings/SearchConnectorSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentConversationTimeline.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/hooks/useAgentSession.ts`
- Modify: `apps/desktop/src/renderer/src/localization/en.ts`
- Modify: `apps/desktop/src/renderer/src/localization/zh-CN.ts`
- Modify: `apps/desktop/src/renderer/src/styles.css`
- Test: `apps/desktop/test/renderer/search-connector-settings.test.tsx`
- Test: `apps/desktop/test/renderer/agent-conversation.test.ts`
- Test: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`
- Test: `tests/renderer-layout/agent-planning-layout.test.tsx`

**Interfaces:**
- Consumes: `OnePixApi.searchConnectors`, Agent public user action, and Agent open/complete APIs.
- Produces: responsive localized settings cards and an accessible conversation action card.

- [ ] **Step 1: Write failing Renderer tests**

```tsx
it("replaces a search key without rendering the stored value", async () => {
  render(<SearchConnectorSettings api={api} />);
  expect(screen.queryByDisplayValue("exa-fixture-secret")).toBeNull();
  await user.click(screen.getByRole("button", { name: "替换密钥" }));
  expect(screen.getByLabelText("Exa API Key")).toHaveValue("");
});

it("continues the same conversation after login", async () => {
  render(<AgentPlanningWorkspace {...props(waitingSession)} />);
  await user.click(screen.getByRole("button", { name: "已完成登录，继续" }));
  expect(api.completeUserAction).toHaveBeenCalledWith(expect.objectContaining({
    action_id: waitingSession.user_action.action_id,
  }));
});
```

- [ ] **Step 2: Run Renderer tests and confirm missing surfaces**

Run: `pnpm vitest run apps/desktop/test/renderer/search-connector-settings.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

Expected: FAIL because the settings and action card are absent.

- [ ] **Step 3: Implement Search services settings**

Follow existing provider operation locking. Show configured/enabled/primary/test states, blank password replacement, remove confirmation, official documentation links, inline sanitized errors, and responsive keyboard-accessible controls. Never optimistically display a configured state until the encrypted mutation succeeds.

- [ ] **Step 4: Implement the conversation user-action card**

Show exact origin, ephemeral-session warning, open/reopen button, complete-and-continue button, cancel path, busy state, and expired/interrupted message. Bind it to the exact session owner and turn. Do not expose internal page/action capability data beyond the public contract.

- [ ] **Step 5: Run Renderer and layout regressions**

Run: `pnpm vitest run apps/desktop/test/renderer/search-connector-settings.test.tsx apps/desktop/test/renderer/agent-conversation.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx tests/renderer-layout/agent-planning-layout.test.tsx`

Expected: PASS.

- [ ] **Step 6: Commit settings and conversation UI**

```bash
git add apps/desktop/src/renderer apps/desktop/test/renderer tests/renderer-layout
git commit -m "feat: add search and login handoff UI"
```

### Task 8: Prove Connected Behavior, Review, And Deliver

**Files:**
- Modify: `apps/desktop/test/utility/agent-planning-production-bridge.test.ts`
- Modify: `tests/e2e/agent-planning.electron.spec.ts`
- Modify: `docs/agent-planning.md`
- Modify: package/production scan manifests only when the focused Skill or bridge checks require exact inventory updates.

**Interfaces:**
- Proves: external search without managed model tools, deterministic fallback, encrypted key boundary, connector Skill grant, browser login pause/resume, cited research artifact, final plan review, and delivery state.

- [ ] **Step 1: Add one connected deterministic production-bridge scenario**

Use fake model and transport fixtures: Exa fails transiently, Tavily returns a source, browser requests authentication, the user-action fixture completes, the same session resumes, research produces a cited artifact, and final planning reaches `awaiting_approval`. Assert no fixture key/password/cookie appears in serialized public state, activities, traces, or logs.

- [ ] **Step 2: Run the complete focused feature regression set**

Run the exact package and desktop test files introduced or changed by Tasks 1-7, plus `pnpm agent-skills:check` and `pnpm typecheck`.

Expected: PASS.

- [ ] **Step 3: Review the implementation against the spec**

Use `superpowers:requesting-code-review`, inspect every explicit requirement in the design, and fix all correctness, security, lifecycle, type, UI, and missing-test findings. Re-run only the invalidated focused checks after each fix.

- [ ] **Step 4: Run the repository-required final verifier once**

Run: `pnpm verify:task`

Expected: PASS. Do not modify code after this result without rerunning it.

- [ ] **Step 5: Inspect final diff and branch state**

Run: `git diff --check`, `git status --short`, and compare the feature branch with `main`. Confirm no secret fixture, generated transient file, or unrelated user change is included.

- [ ] **Step 6: Finish and merge the branch**

Use `superpowers:finishing-a-development-branch`. Merge the reviewed commits into local `main` without discarding unrelated changes, confirm `main` contains the final feature commit, and push `main` to `origin`.

- [ ] **Step 7: Verify remote delivery**

Run: `git fetch origin`, then compare `git rev-parse HEAD`, `git rev-parse main`, and `git rev-parse origin/main` from the merged checkout. All required revisions must match the delivered feature commit.

## Plan Self-Review

- Every goal in the approved spec maps to Tasks 1-8.
- Search and browser work remain one implementation program because both depend on the same persisted planning research loop and Skill/command grant.
- Connector keys, browser secrets, and raw Provider/page state never cross public contracts.
- Provider choice, fallback, user-action continuation, and restart behavior are deterministic and explicitly tested.
- The final verifier remains last after all code changes.
