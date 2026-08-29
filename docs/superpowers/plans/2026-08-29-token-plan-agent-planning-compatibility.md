# Token Plan Agent Planning Compatibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Token Plan Agent JSON planning requests protocol-compatible and expose bounded, actionable provider failure categories.

**Architecture:** Keep Alibaba-specific wire behavior inside the Token Plan adapter, while the Agent runtime translates provider-neutral failure codes into public diagnostic reasons. Renderer components consume only the bounded Agent contract and never receive raw upstream text.

**Tech Stack:** TypeScript 7, Zod 4, Vitest 4, React 19, pnpm workspaces

**Spec:** `docs/superpowers/specs/2026-08-29-token-plan-agent-planning-compatibility-design.md`

## Global Constraints

- Product-facing copy must use `onePix` and `一素` exactly.
- Agent contracts and provider ports must not depend on Electron, React, or provider SDKs.
- Renderer code must not receive provider credentials, raw response bodies, prompts, or unrestricted errors.
- Runtime behavior changes use test-first development.
- After the last code change, run `pnpm verify:task` exactly once.
- Ordinary development verification is not Candidate or trusted release evidence.

---

### Task 1: Token Plan JSON-mode wire compatibility

**Files:**
- Modify: `packages/provider-adapters/test/token-plan-text.test.ts`
- Modify: `packages/provider-adapters/src/token-plan/chat-request.ts`

**Interfaces:**
- Consumes: `TextGenerationRequest.response_format`
- Produces: `buildTokenPlanChatRequest(...): ProviderHttpRequestInput` with an explicit JSON-mode thinking override

- [ ] **Step 1: Write the failing JSON request assertion**

Extend the existing JSON-object adapter test to retain the fake HTTP transport
and assert its decoded body:

```ts
const { adapter, http } = adapterFor(response);
await adapter.generate(
  { ...REQUEST, response_format: "json" },
  new AbortController().signal,
);
expect(JSON.parse(new TextDecoder().decode(http.requests[0]?.body)))
  .toMatchObject({
    enable_thinking: false,
    response_format: { type: "json_object" },
  });
```

Also strengthen the existing plain-text request test:

```ts
expect(JSON.parse(new TextDecoder().decode(http.requests[0]?.body)))
  .not.toHaveProperty("enable_thinking");
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-text.test.ts
```

Expected: the JSON request assertion fails because `enable_thinking` is absent.

- [ ] **Step 3: Add the minimal provider-specific field**

In `buildTokenPlanChatRequest`, replace the JSON-only spread with:

```ts
...(authority.request.response_format === "json"
  ? {
      enable_thinking: false,
      response_format: { type: "json_object" },
    }
  : {}),
```

- [ ] **Step 4: Run the focused test and verify GREEN**

Run the Task 1 command again. Expected: all Token Plan Text adapter tests pass.

- [ ] **Step 5: Commit the wire fix**

```bash
git add packages/provider-adapters/src/token-plan/chat-request.ts packages/provider-adapters/test/token-plan-text.test.ts
git commit -m "fix: align token plan json planning requests"
```

---

### Task 2: Preserve bounded provider failure categories

**Files:**
- Modify: `packages/agent-contracts/src/planning-failure.ts`
- Modify: `packages/agent-contracts/test/agent-activity.test.ts`
- Modify: `packages/agent-runtime/src/openai-agents-planning-adapter.ts`
- Modify: `packages/agent-runtime/test/openai-agents-planning-adapter.test.ts`

**Interfaces:**
- Consumes: `ProviderOperationError.failure.code` and `.retryable`
- Produces: new values in `AgentPlanningFailureReason`; `providerPlanningFailure(error): AgentPlanningFailure`

- [ ] **Step 1: Write failing contract and runtime table tests**

Add contract parse coverage for the nine new provider reason strings. Add a
runtime table that rejects a planning request through a fake model port with
representative `ProviderOperationError` values and expects:

```ts
{
  code: "provider_error",
  diagnostic: {
    reason: expectedReason,
    schema_version: 1,
    stage: "model_planning",
  },
  retryable: providerRetryable,
}
```

Cover `CONFIG_INVALID`, `AUTHENTICATION_FAILED`, `PERMISSION_DENIED`,
`RATE_LIMITED`, `QUOTA_EXCEEDED`, `NETWORK_UNAVAILABLE`, `TIMEOUT`,
`UPSTREAM_UNAVAILABLE`, and `UPSTREAM_REJECTED`. Retain the existing
`OUTPUT_INVALID` expectation.

- [ ] **Step 2: Run the contract/runtime tests and verify RED**

Run:

```bash
pnpm exec vitest run packages/agent-contracts/test/agent-activity.test.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts
```

Expected: new reason strings fail schema validation or map to
`provider_request_failed` with the wrong retryability.

- [ ] **Step 3: Extend the public reason enum and mapping**

Add the nine exact reason literals from the design to
`agentPlanningFailureReasonSchema`. Implement a total switch for expected
provider codes in `providerPlanningFailure`; use `error.failure.retryable`.
Keep unknown exceptions on `provider_request_failed` with retryable `true` and
keep `OUTPUT_INVALID` on `model_output_invalid_json`.

- [ ] **Step 4: Run the contract/runtime tests and verify GREEN**

Run the Task 2 command again. Expected: all selected tests pass.

- [ ] **Step 5: Commit the bounded failure contract**

```bash
git add packages/agent-contracts/src/planning-failure.ts packages/agent-contracts/test/agent-activity.test.ts packages/agent-runtime/src/openai-agents-planning-adapter.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts
git commit -m "fix: classify agent provider planning failures"
```

---

### Task 3: Render actionable provider failures

**Files:**
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentConversationTimeline.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentProcessDisclosure.tsx`
- Modify: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

**Interfaces:**
- Consumes: `AgentPlanningFailureReason`
- Produces: paired English/Chinese reason copy and bounded recommended actions

- [ ] **Step 1: Write failing renderer expectations**

Add table-driven failed-session cases for at least authentication, rate limit,
quota, timeout, request rejection, and configuration. Assert the visible alert
contains the localized reason and stable reason code, and does not contain a
fake raw upstream message or credential.

- [ ] **Step 2: Run the renderer test and verify RED**

Run:

```bash
pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx
```

Expected: the new reasons have no exhaustive switch branch or localization key.

- [ ] **Step 3: Add exhaustive reason/action mappings and paired copy**

Extend both `failureReasonKey`/`reasonKey` and
`failureActionKey`/`actionKey`. Add paired catalog entries such as:

```ts
"agent.failure.reason.providerAuthenticationFailed":
  "the planning provider rejected the API credential",
"agent.failure.reason.providerAuthenticationFailed":
  "规划服务商拒绝了 API 凭证",
```

Use `checkSettings` for authentication/permission/configuration/rejection,
`retry` for rate limiting, and `checkProvider` for quota/network/timeout/
availability. Preserve the legacy `providerRequestFailed` mapping.

- [ ] **Step 4: Run renderer and direct regression tests**

Run:

```bash
pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx packages/agent-runtime/test/openai-agents-planning-adapter.test.ts packages/provider-adapters/test/token-plan-text.test.ts
```

Expected: all selected tests pass.

- [ ] **Step 5: Commit the presentation update**

```bash
git add apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/src/renderer/src/features/tasks/AgentConversationTimeline.tsx apps/desktop/src/renderer/src/features/tasks/AgentProcessDisclosure.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx
git commit -m "fix: explain agent provider planning failures"
```

---

### Task 4: Final verification and integration

**Files:**
- Modify only if a verifier exposes a defect in files already in scope

**Interfaces:**
- Consumes: all Task 1-3 behavior
- Produces: verified branch ready to merge and push

- [ ] **Step 1: Inspect the complete diff and contract coverage**

Run:

```bash
git diff origin/main...HEAD --check
git diff --stat origin/main...HEAD
```

Confirm the protocol field is JSON-only, every new reason is rendered in both
components and languages, legacy reasons remain accepted, and no raw provider
text is persisted.

- [ ] **Step 2: Run the mandated final verifier once**

```bash
pnpm verify:task
```

Expected: exit code 0. Do not edit code after this passing run.

- [ ] **Step 3: Review, merge, and push**

Use `superpowers:requesting-code-review`,
`superpowers:verification-before-completion`, and
`superpowers:finishing-a-development-branch`. After review approval, fast-forward
the local and remote `main` branch to the verified feature tip without force.

