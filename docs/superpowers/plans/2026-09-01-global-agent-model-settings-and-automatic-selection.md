# Global Agent Model Settings and Automatic Selection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move application model defaults and Agent Harness policy into one global settings surface, add explicit Automatic model choices, and clarify plan estimate labels.

**Architecture:** Keep provider snapshot V6 as the global persistence source, add one atomic global-default replacement command, and stop provider mutations from assigning defaults. Add versioned V2 task overrides and resolved policy so inherited, automatic, and exact choices are distinguishable while V1 sessions remain readable. Resolve Automatic planning deterministically before invocation and authorize Automatic execution choices only through the retained trusted catalog.

**Tech Stack:** TypeScript, Zod, React, Electron IPC/preload, Vitest, Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-09-01-global-agent-model-settings-and-automatic-selection-design.md`

## Global Constraints

- Product-facing copy uses `onePix` and `一素` only.
- Domain, application, pipeline, model-port, and Agent contracts do not depend on Electron, React, provider SDKs, or concrete storage.
- Renderer receives only strict renderer-safe projections and cannot access arbitrary IPC, secrets, or provider SDK objects.
- JSON task artifacts remain the source of truth; V1 Agent model policy data remains readable.
- Runtime behavior is developed test-first.
- Run focused tests during TDD and exactly one `pnpm verify:task` after the final code change.

---

### Task 1: Version task model overrides and resolved automatic policy

**Files:**
- Modify: `packages/agent-contracts/src/session.ts`
- Modify: `packages/agent-contracts/src/index.ts`
- Modify: `packages/agent-contracts/test/agent-session.test.ts`

**Interfaces:**
- Produces: `AgentModelOverridesV2`, `AgentModelOverrides`, `agentModelOverridesSchema`.
- Produces: `AgentResolvedModelPolicyV2`, `AgentResolvedModelPolicy`, `agentResolvedModelPolicySchema`.
- Preserves: `AgentModelOverridesV1`, `AgentResolvedModelPolicyV1` and their exact schemas.
- V2 override semantics: property absent = inherit, `null` = Automatic, exact value = task override.
- V2 resolved semantics: exact `planning`, partial exact `execution`, and unique `automatic_execution` capabilities.

- [ ] **Step 1: Write contract tests that fail without V2**

Add literal fixtures and assertions covering:

```ts
const automaticOverrides = {
  execution: { image: null, video: EXACT_VIDEO_SELECTION },
  planning: null,
  schema_version: 2,
} as const;

expect(agentModelOverridesSchema.parse(automaticOverrides))
  .toEqual(automaticOverrides);
expect(agentModelOverridesV1Schema.parse(V1_OVERRIDES)).toEqual(V1_OVERRIDES);
expect(() => agentModelOverridesSchema.parse({
  execution: { image: null },
  planning: null,
  schema_version: 1,
})).toThrow();
```

Add V2 resolved-policy cases with a unique bounded
`automatic_execution: ["image", "video"]`, and reject duplicates, `planning`
null, unknown capabilities, and overlap between an exact execution key and an
automatic capability.

- [ ] **Step 2: Run the contract test and verify RED**

Run:

```bash
pnpm exec vitest run packages/agent-contracts/test/agent-session.test.ts
```

Expected: FAIL because V2 schemas/exports do not exist.

- [ ] **Step 3: Implement the minimal V2 schemas and union aliases**

Use discriminated unions on `schema_version`. Keep the existing V1 parsed
schemas unchanged. Define V2 execution values as exact-selection-or-null and
super-refine resolved V2 so exact and automatic capabilities cannot overlap.
Change goal and plan request parsed schemas to accept the union schema.

- [ ] **Step 4: Run the contract test and verify GREEN**

Run the same Vitest command. Expected: all tests in the file pass.

- [ ] **Step 5: Commit**

```bash
git add packages/agent-contracts/src/session.ts packages/agent-contracts/src/index.ts packages/agent-contracts/test/agent-session.test.ts
git commit -m "feat(agent): version automatic model policy"
```

### Task 2: Resolve Automatic planning and execution safely

**Files:**
- Modify: `apps/desktop/src/utility/agent/runtime-factory.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `packages/agent-planning/src/plan-validator.ts`
- Modify: `packages/agent-runtime/src/openai-agents-planning-adapter.ts`
- Modify: `apps/desktop/test/utility/agent-service.test.ts`
- Modify: `apps/desktop/test/utility/agent-planning-production-bridge.test.ts`
- Modify: `packages/agent-planning/test/plan-validator.test.ts`
- Modify: `packages/agent-runtime/test/openai-agents-planning-adapter.test.ts`

**Interfaces:**
- Consumes: `AgentModelOverrides` and produces `AgentResolvedModelPolicyV2` for new runs.
- Produces internal pure helpers that distinguish inherited, Automatic, and exact choices.
- Automatic planning chooses the first sorted enabled, verified, non-workflow Text catalog entry.
- Automatic execution is listed explicitly and remains selectable only from trusted catalog entries.

- [ ] **Step 1: Write failing runtime-selection tests**

Cover these literal outcomes:

```ts
expect(await runtime.selection({ planning: null, schema_version: 2 }))
  .toMatchObject({ profile_id: FIRST_SORTED_TEXT_PROFILE });

expect((await runtime.selection({
  execution: { image: null },
  schema_version: 2,
}))?.resolved_model_policy).toMatchObject({
  automatic_execution: ["image", "speech", "transcription", "video", "vision"],
  schema_version: 2,
});
```

Also prove an exact global default is inherited, explicit Automatic ignores it,
and explicit Automatic planning does not inherit global Harness tools.

- [ ] **Step 2: Run focused runtime tests and verify RED**

```bash
pnpm exec vitest run apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-planning-production-bridge.test.ts
```

Expected: FAIL on V2 selection/automatic policy behavior.

- [ ] **Step 3: Implement deterministic resolution**

Normalize V1/V2 override access in `runtime-factory.ts`. For planning, resolve
exact task → inherited global → first sorted eligible, except explicit V2 null
skips the global value. For each execution capability, produce either one exact
selection or one `automatic_execution` entry. Persist the resulting exact
planning selection and automatic list in resolved policy V2.

Ensure `managedToolDefaults()` returns global Harness defaults only when the
task inherited or explicitly selected the same exact global planning model; an
explicit Automatic planning choice never inherits Harness authority.

- [ ] **Step 4: Write validator RED tests for automatic selection authority**

Add one candidate that chooses an automatic image model present in the catalog
and one that chooses a missing/wrong-capability model. Preserve the existing
exact-policy mismatch rejection.

- [ ] **Step 5: Run validator tests and verify RED**

```bash
pnpm exec vitest run packages/agent-planning/test/plan-validator.test.ts
```

Expected: the trusted automatic candidate is rejected by the current exact-only policy.

- [ ] **Step 6: Implement V1/V2 validator behavior and planning instruction**

For V1, retain exact-policy behavior. For V2, exact entries remain locked;
capabilities in `automatic_execution` accept only an exact catalog match that
advertises the required capability. Add a planning instruction that absent
locked selections listed as automatic must be chosen from `capability_catalog`.

- [ ] **Step 7: Run all Task 2 tests and verify GREEN**

```bash
pnpm exec vitest run packages/agent-planning/test/plan-validator.test.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-planning-production-bridge.test.ts
```

- [ ] **Step 8: Commit**

```bash
git add packages/agent-planning packages/agent-runtime apps/desktop/src/utility/agent apps/desktop/test/utility
git commit -m "feat(agent): resolve automatic model choices"
```

### Task 3: Add atomic global model settings persistence

**Files:**
- Modify: `apps/desktop/src/main/provider-profile-mutations.ts`
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/src/main/provider-configuration-coordinator.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/test/provider-settings-service.test.ts`
- Modify: `apps/desktop/test/provider-configuration-coordinator.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Produces renderer-safe `ProviderGlobalModelSettings` containing exact execution defaults plus optional exact planning/Harness policy.
- Produces `providers.settings()` to return sanitized profiles and global settings in one read.
- Produces `providers.setGlobalModelSettings(settings)` as one strict atomic mutation.
- Preserves existing `providers.list()`, `setDefault()`, and `setAgentDefault()` compatibility.

- [ ] **Step 1: Write failing command and IPC contract tests**

Use a complete literal command:

```ts
{
  agent_defaults: {
    managed_tools: { max_calls: 3, tools: ["web_search", "web_extractor"] },
    planning: EXACT_PLANNING_SELECTION,
  },
  defaults: {
    image: EXACT_IMAGE_SELECTION,
    text: EXACT_TEXT_SELECTION,
  },
}
```

Assert `{ agent_defaults: {}, defaults: {} }` is valid Automatic-all state.
Reject unknown keys, managed tools without exact planning, stale identifiers,
disabled/unverified models, wrong capabilities, and unsupported tools.

- [ ] **Step 2: Run contract/service tests and verify RED**

```bash
pnpm exec vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/provider-settings-service.test.ts
```

- [ ] **Step 3: Implement strict mutation and safe projection**

Add one prepared mutation kind and service method that replaces `defaults` and
`agent_defaults` together, validates through snapshot V6, and uses an existing
profile only as the internal transaction anchor. Add coordinator two-phase
activation, IPC channel/handler, and preload method. Extend provider-list IPC
response with top-level global settings while keeping `providers.list()` as an
array-returning compatibility wrapper.

- [ ] **Step 4: Stop provider mutations from assigning defaults**

Replace legacy `updateDefaults()` behavior with reconciliation that preserves a
valid referenced global selection and removes it only when the referenced model
becomes invalid. Do not select the first provider model. Add a regression test
that clears a capability to Automatic, saves/refreshes the provider, and still
observes Automatic.

- [ ] **Step 5: Run coordinator, IPC, and preload tests and verify GREEN**

```bash
pnpm exec vitest run apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts packages/contracts/test/ipc.test.ts
```

- [ ] **Step 6: Commit**

```bash
git add packages/contracts/src/ipc.ts apps/desktop/src/main apps/desktop/src/preload apps/desktop/test packages/contracts/test/ipc.test.ts
git commit -m "feat(desktop): persist global model settings"
```

### Task 4: Move defaults and Harness into the global settings UI

**Files:**
- Create: `apps/desktop/src/renderer/src/features/settings/GlobalModelSettings.tsx`
- Create: `apps/desktop/src/renderer/src/features/settings/global-model-settings.ts`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/test/provider-settings.test.tsx`

**Interfaces:**
- Consumes: `api.providers.settings()` and `setGlobalModelSettings()`.
- Produces: one complete global settings draft; Automatic is encoded by absence.
- Provider cards no longer receive or render default/Harness state.

- [ ] **Step 1: Write the failing renderer regression tests**

Test real rendered behavior:

- Global model settings appears before Add provider/provider rows.
- All eight selectors include `Automatic` and group exact choices by provider alias.
- Existing global defaults and Harness tools hydrate on first render.
- Select Harness tools, choose call limit 3, save, rerender from the returned
  settings, switch provider rows, and observe the exact checked state and limit.
- Choose Automatic planning, save, and assert `agent_defaults: {}` with no
  Harness policy.
- No provider editor contains Set default, Agent planning model, or Harness controls.
- Clicking Save provider never invokes the global settings mutation.

- [ ] **Step 2: Run the renderer test and verify RED**

```bash
pnpm exec vitest run apps/desktop/test/provider-settings.test.tsx
```

- [ ] **Step 3: Implement global draft helpers and component**

Build select options only from enabled, verified entries. Use exact encoded
profile/provider/model/workflow identities. Keep the Automatic option first.
When planning changes, clear the Harness draft unless the new exact model
supports the current tools. Hide Harness controls for Automatic or unsupported
models. Submit one atomic command, replace local state with the returned
canonical settings, and show localized pending/success/error status.

- [ ] **Step 4: Remove provider-scoped controls and styles**

Delete `selectedDefaults`, Agent default/Harness state, their mutation helpers,
and their JSX from `ProviderProfileCard`. Place `GlobalModelSettings` before the
provider toolbar/list. Add responsive two-column desktop and single-column
narrow layouts without horizontal overflow.

- [ ] **Step 5: Run renderer tests and verify GREEN**

```bash
pnpm exec vitest run apps/desktop/test/provider-settings.test.tsx
```

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/renderer/src/features/settings apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/src/renderer/src/app.css apps/desktop/test/provider-settings.test.tsx
git commit -m "feat(desktop): add global model settings"
```

### Task 5: Add task-level Automatic selectors

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentModelSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`
- Modify: `apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx`

**Interfaces:**
- Consumes/produces `AgentModelOverrides` union.
- UI value states: inherited exact value, Automatic sentinel, explicit exact value.
- Serializes explicit Automatic as V2 `null`; exact defaults selected again remove the override.

- [ ] **Step 1: Write failing task-selector tests**

Assert:

- Every selector contains Automatic even when a global default exists.
- Initial selection remains the inherited exact default.
- Choosing Automatic under an exact global default emits V2 with null for that
  field and shows `Capability · Automatic` chip.
- Choosing the inherited exact default again removes the task override.
- With no planning default, Automatic planning is valid when an eligible
  catalog entry exists.
- An unavailable exact override remains visible as invalid rather than silently
  changing to Automatic.

- [ ] **Step 2: Run renderer Agent tests and verify RED**

```bash
pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx
```

- [ ] **Step 3: Implement the three-state selector**

Add a non-colliding UI sentinel for Automatic. Parse current V1/V2 state into
inherit/automatic/exact, always render the localized Automatic option, and emit
V2 when explicit Automatic is selected. Update planning validity to accept
Automatic only when the trusted catalog contains an eligible non-workflow text
entry.

- [ ] **Step 4: Run renderer Agent tests and verify GREEN**

Run the same focused command and confirm all tests pass.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/src/features/tasks apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer
git commit -m "feat(agent): expose automatic task models"
```

### Task 6: Clarify plan estimate labels

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanReview.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

**Interfaces:**
- Keeps raw integer micro-units and rounded-up seconds.
- Adds explicit estimate labels and one explanatory note.

- [ ] **Step 1: Write a failing localized copy test**

Render a plan with `cost_microunits: 5_000_000` and `time_ms: 300_000`.
Assert Chinese output includes `预计成本（微单位）`, `预计耗时`, and a note that
actual fees follow the provider bill and actual time follows execution. Assert
the numeric values remain `5,000,000` and `300 秒`.

- [ ] **Step 2: Run the focused test and verify RED**

```bash
pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx
```

- [ ] **Step 3: Implement localized labels and note**

Change only presentation copy and accessible markup. Do not change estimate
calculation or introduce currency.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run the same focused command.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/src/features/tasks/AgentPlanReview.tsx apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx
git commit -m "fix(desktop): clarify Agent plan estimates"
```

### Task 7: Integrated regression and final verification

**Files:**
- Modify only if focused regression exposes an implementation defect.

**Interfaces:**
- Validates all acceptance criteria across contracts, Main, Utility, preload,
  renderer, and retained provider snapshot behavior.

- [ ] **Step 1: Run the direct regression set**

```bash
pnpm exec vitest run packages/agent-contracts/test/agent-session.test.ts packages/agent-planning/test/plan-validator.test.ts packages/agent-runtime/test/openai-agents-planning-adapter.test.ts packages/model-ports/test/provider-contracts.test.ts packages/contracts/test/ipc.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-planning-production-bridge.test.ts
```

Expected: all selected files and tests pass with no warnings/errors introduced by this change.

- [ ] **Step 2: Review the requirement diff**

Run:

```bash
git diff --check origin/main...HEAD
git status --short
git diff --stat origin/main...HEAD
```

Verify every acceptance criterion in the spec maps to code plus at least one
behavioral test. Verify no provider-scoped default/Harness JSX remains.

- [ ] **Step 3: Run the one final task verifier**

```bash
pnpm verify:task
```

Expected: every selected development-verification command is PASS. Do not edit
code after this successful run.

- [ ] **Step 4: Commit any test-only finalization before rerunning verification**

If Step 1 required a code/test correction, commit it before Step 3. If no
correction was needed, no additional commit is required.

- [ ] **Step 5: Report**

Report changed behavior, exact focused/full verification evidence, clean/dirty
worktree state, and omitted release-level checks with reasons. Do not push or
merge unless the user separately requests it.
