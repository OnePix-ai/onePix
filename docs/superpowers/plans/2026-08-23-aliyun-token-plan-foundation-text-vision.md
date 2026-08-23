# Alibaba Token Plan Foundation, Text, And Vision Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Agent-only provider invocation scopes, Provider Snapshot V5, and fixture-proven Token Plan Personal Text and Vision runtime support.

**Architecture:** Repository-owned Provider templates declare closed invocation scopes. Provider Snapshot V5 stores an Agent planning default independently from Direct defaults, Utility issues scope-bound Registry leases, and a single fixed-authority Token Plan registration implements Text and Vision without exposing the profile to Direct or Batch callers.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod, Vitest, Electron Main/Utility separation, injected HTTP/media transports, immutable Provider Registry snapshots.

**Spec:** `docs/superpowers/specs/2026-08-23-aliyun-token-plan-provider-design.md`

## Global Constraints

- Product-facing identity is exactly `onePix` / `一素`; do not introduce alternate spellings.
- Domain, application, pipeline, model-port, and Agent contracts must not depend on Electron, React, provider SDKs, or concrete storage.
- Renderer receives no Node.js access, arbitrary IPC, provider secret, filesystem path, or provider URL authority.
- Token Plan Personal is callable only with `agent-interactive` scope; Direct and Batch fail before credential acquisition.
- Existing `alibaba-qwen` and `dashscope-media` profiles remain ordinary Model Studio sources.
- The Token Plan HTTPS origin is exactly `https://token-plan.cn-beijing.maas.aliyuncs.com`.
- Every runtime behavior change follows RED → GREEN → refactor and ends with a focused commit.

---

### Task 1: Add Repository-Owned Invocation Scopes

**Files:**
- Modify: `packages/model-ports/src/provider/template.ts`
- Modify: `packages/model-ports/src/provider/index.ts`
- Modify: `packages/provider-adapters/src/catalog/provider-templates.ts`
- Modify: `packages/provider-adapters/src/catalog/profile-template.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Test: `packages/model-ports/test/provider-contracts.test.ts`
- Test: `packages/provider-adapters/test/provider-template-catalog.test.ts`
- Test: `packages/contracts/test/ipc.test.ts`

**Interfaces:**
- Produces: `providerInvocationScopeSchema`, `ProviderInvocationScope`, and required `ProviderTemplate.invocation_scopes`.
- Produces: exact template scope authority used by Tasks 3–8.

- [ ] **Step 1: Write failing template and projection tests**

Add assertions that an ordinary template parses only with sorted unique
`["agent-interactive", "direct"]`, the Token Plan-shaped fixture parses with
`["agent-interactive"]`, empty/duplicate/unknown scopes fail, and Renderer
template IPC preserves the safe scope array.

```ts
expect(providerTemplateSchema.safeParse({
  ...template,
  invocation_scopes: ["agent-interactive", "direct"],
}).success).toBe(true);
expect(providerTemplateSchema.safeParse({
  ...template,
  invocation_scopes: ["direct", "direct"],
}).success).toBe(false);
```

- [ ] **Step 2: Run the tests and confirm RED**

Run:

```bash
pnpm exec vitest run packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts packages/contracts/test/ipc.test.ts --reporter=dot
```

Expected: FAIL because `invocation_scopes` is not part of the strict template schema.

- [ ] **Step 3: Add the closed scope contract**

Add and export:

```ts
export const providerInvocationScopeSchema = z.enum([
  "agent-interactive",
  "direct",
]);
export type ProviderInvocationScope = z.infer<
  typeof providerInvocationScopeSchema
>;
```

Make `invocation_scopes` required, non-empty, unique, and sorted. Add
`["agent-interactive", "direct"]` to every existing repository template and
include the field in the safe Renderer projection. Update
`matchesTemplateAuthority` to reject a profile/template identity lookup when
the template cannot be parsed with exact scope metadata.

- [ ] **Step 4: Run focused tests and typecheck**

Run:

```bash
pnpm exec vitest run packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts packages/contracts/test/ipc.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/model-ports/src/provider/template.ts packages/model-ports/src/provider/index.ts packages/provider-adapters/src/catalog/provider-templates.ts packages/provider-adapters/src/catalog/profile-template.ts packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts packages/contracts/src/ipc.ts packages/contracts/test/ipc.test.ts
git commit -m "feat: add provider invocation scopes"
```

### Task 2: Advance Provider Settings To Snapshot V5

**Files:**
- Modify: `packages/model-ports/src/provider/snapshot.ts`
- Modify: `packages/model-ports/src/provider/index.ts`
- Modify: `packages/provider-adapters/src/core/snapshot.ts`
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/src/main/provider-settings-catalog.ts`
- Modify: `apps/desktop/test/provider-settings-service.test.ts`
- Test: `packages/model-ports/test/provider-contracts.test.ts`
- Test: `packages/provider-adapters/test/snapshot.test.ts`

**Interfaces:**
- Consumes: `ProviderInvocationScope` and template authority from Task 1.
- Produces: `ProviderAgentDefaults`, `SafeProviderProfileV5`, and V5 `ProviderConfigSnapshotBody` with `agent_defaults.planning`.
- Produces: one-way V4 → V5 migration used by all persisted settings and Registry composition.

- [ ] **Step 1: Write failing V5 schema and migration tests**

Cover an empty V5 snapshot, one exact planning selection, unresolved/disabled/
non-Text selections, unknown `agent_defaults` keys, V4 migration, canonical
digest stability, and rejection of V1–V3 startup files by the current Main
settings policy.

```ts
expect(migrateProviderSnapshotBody({
  defaults: v4.defaults,
  profiles: v4.profiles,
  revision: v4.revision,
  schema_version: 4,
}, catalog)).toEqual({
  agent_defaults: { planning: v4.defaults.text },
  defaults: v4.defaults,
  profiles: v4.profiles,
  revision: v4.revision,
  schema_version: 5,
});
```

- [ ] **Step 2: Run the focused tests and confirm RED**

```bash
pnpm exec vitest run packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/snapshot.test.ts apps/desktop/test/provider-settings-service.test.ts --reporter=dot
```

Expected: FAIL because schema version 5 and `agent_defaults` are unknown.

- [ ] **Step 3: Implement V5 and exact migration**

Add:

```ts
export interface ProviderAgentDefaults {
  readonly planning?: CapabilitySelection | undefined;
}

export type SafeProviderProfileV5 = SafeProviderProfileV4;
export const safeProviderProfileV5Schema = safeProviderProfileV4Schema;
```

The V5 snapshot schema is strict and validates `agent_defaults.planning`
against one enabled verified Text model. Preserve the former V4 schema as a
private legacy schema. `migrateProviderSnapshotBody` parses V5 first; V4 is
migrated without a legacy catalog and copies a resolvable `defaults.text` into
`agent_defaults.planning`. V1–V3 continue requiring the reviewed legacy catalog
only in explicit migration utilities; production Main startup continues to
reject them.

Update every empty/current snapshot constructor and persisted encoder to emit
`schema_version: 5` and `agent_defaults`.

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm exec vitest run packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/snapshot.test.ts apps/desktop/test/provider-settings-service.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/model-ports/src/provider/snapshot.ts packages/model-ports/src/provider/index.ts packages/provider-adapters/src/core/snapshot.ts apps/desktop/src/main/provider-settings-service.ts apps/desktop/src/main/provider-settings-catalog.ts packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/snapshot.test.ts apps/desktop/test/provider-settings-service.test.ts
git commit -m "feat: add provider snapshot v5 agent defaults"
```

### Task 3: Add Exact Agent Planning Default Mutations

**Files:**
- Modify: `apps/desktop/src/main/provider-profile-mutations.ts`
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/src/main/provider-configuration-coordinator.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Test: `apps/desktop/test/provider-settings-service.test.ts`
- Test: `apps/desktop/test/provider-configuration-coordinator.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `packages/contracts/test/ipc.test.ts`

**Interfaces:**
- Consumes: V5 `agent_defaults` from Task 2.
- Produces: `ProviderAgentDefaultSetCommand` and `provider:agent-default-set` IPC.

- [ ] **Step 1: Write failing mutation tests**

Test that setting the planning default requires an enabled verified Text model
with `agent-interactive` template scope, does not change Direct defaults,
survives atomic Utility prepare/activate/commit, and is cleared when the exact
profile is disabled or removed.

```ts
await expect(service.prepareSetAgentDefault({
  model_id: "qwen3.8-max",
  profile_id: tokenPlanProfileId,
})).resolves.toMatchObject({
  snapshot: { agent_defaults: { planning: {
    model_id: "qwen3.8-max",
    profile_id: tokenPlanProfileId,
    provider_id: "aliyun-token-plan",
  } } },
});
```

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/ipc-handlers.test.ts packages/contracts/test/ipc.test.ts --reporter=dot
```

Expected: FAIL because the command and service method do not exist.

- [ ] **Step 3: Implement the narrow mutation lane**

Add the strict command:

```ts
export interface ProviderAgentDefaultSetCommand {
  readonly model_id: string;
  readonly profile_id: ProviderProfileId;
}
```

Main resolves `provider_id` from the profile, checks template scope, prepares a
V5 snapshot, and uses the existing atomic Settings → Utility → persistence →
activation sequence. Renderer cannot send `provider_id`, capability, scope, or
snapshot fields.

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm exec vitest run apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/ipc-handlers.test.ts packages/contracts/test/ipc.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/provider-profile-mutations.ts apps/desktop/src/main/provider-settings-service.ts apps/desktop/src/main/provider-configuration-coordinator.ts packages/contracts/src/ipc.ts apps/desktop/src/main/ipc-handlers.ts apps/desktop/src/preload/api.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/ipc-handlers.test.ts packages/contracts/test/ipc.test.ts
git commit -m "feat: add agent planning provider default"
```

### Task 4: Issue Scope-Bound Registry Leases

**Files:**
- Modify: `packages/provider-adapters/src/core/registry.ts`
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Modify: `apps/desktop/src/utility/agent/runtime-factory.ts`
- Modify: `apps/desktop/src/utility/agent/render-style-planner.ts`
- Modify: `apps/desktop/src/main/provider-capability-catalog.ts`
- Modify: `apps/desktop/src/utility/task-resource-usage.ts`
- Test: `packages/provider-adapters/test/registry.test.ts`
- Test: `apps/desktop/test/utility-provider-host.test.ts`
- Test: `apps/desktop/test/utility/agent-service.test.ts`
- Test: `apps/desktop/test/provider-capability-catalog.test.ts`

**Interfaces:**
- Consumes: template scopes and V5 Agent planning default.
- Produces: `ImmutableProviderRegistrySnapshot.retainForScope(scope)` and `UtilityProviderHost.retainAgentCurrent()`.

- [ ] **Step 1: Write failing scope-isolation tests**

Build one Direct+Agent fixture and one Agent-only fixture. Assert Direct lease
catalog/defaults/resolution omit or reject Agent-only entries, Agent lease sees
both, and a caller cannot resolve an Agent-only model by knowing its exact IDs.

```ts
expect(() => direct.resolveText(tokenPlanSelection)).toThrow(
  ProviderOperationError,
);
expect(agent.resolveText(tokenPlanSelection)).toBeDefined();
```

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/registry.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/provider-capability-catalog.test.ts --reporter=dot
```

Expected: FAIL because Registry leases are not scope-bound.

- [ ] **Step 3: Implement scope-bound projections and resolution**

`ImmutableProviderRegistrySnapshotOptions` receives an exact frozen map from
`profile_id` to template scopes. Each retained lease captures one scope. Its
catalog and defaults are filtered, and every `resolve*` method checks scope
before constructing an adapter. Ordinary `retain()` retains the same captured
scope. `retainCurrent()` requests `direct`; `retainAgentCurrent()` requests
`agent-interactive`.

Update Agent planning and render-style planning to call only
`retainAgentCurrent()`. Update Main's Renderer catalog to omit templates without
`direct`. Keep ordinary profiles in both Agent and Direct projections.

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm exec vitest run packages/provider-adapters/test/registry.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/provider-capability-catalog.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/core/registry.ts apps/desktop/src/utility/provider/host.ts apps/desktop/src/utility/agent/runtime-factory.ts apps/desktop/src/utility/agent/render-style-planner.ts apps/desktop/src/main/provider-capability-catalog.ts apps/desktop/src/utility/task-resource-usage.ts packages/provider-adapters/test/registry.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/provider-capability-catalog.test.ts
git commit -m "feat: isolate agent-only provider leases"
```

### Task 5: Persist Agent Invocation Scope On Pipeline Tasks

**Files:**
- Modify: `packages/domain/src/task.ts`
- Modify: `packages/application/src/task-coordinator.ts`
- Modify: `packages/agent-execution/src/managed-start-port.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Test: `packages/domain/test/task.test.ts`
- Test: `packages/agent-execution/test/managed-start-port.test.ts`
- Test: `apps/desktop/test/utility-runtime.test.ts`

**Interfaces:**
- Produces: Main/Agent-owned `provider_invocation_scope` on persisted task artifacts.
- Consumes: Direct and Agent Registry lease factories from Task 4.

- [ ] **Step 1: Write failing admission and recovery tests**

Assert Renderer/ordinary task input cannot provide the field, Agent managed
start emits `agent-interactive`, direct start emits `direct`, persisted tasks
retain it, resume pins the matching lease, and a forged/missing scope fails
closed rather than upgrading to Agent.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/domain/test/task.test.ts packages/agent-execution/test/managed-start-port.test.ts apps/desktop/test/utility-runtime.test.ts --reporter=dot
```

Expected: FAIL because task artifacts do not carry provider invocation scope.

- [ ] **Step 3: Implement the internal admission claim**

Add the closed field to the repository-owned persisted task record, not the
Renderer `PipelineRequestV1`. Agent's managed start port sets
`agent-interactive`; ordinary Utility admission sets `direct`. Runtime start,
resume, recovery, and pinned-lease maps choose the lease factory from this
persisted value. Unknown values reject before credential acquisition.

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm exec vitest run packages/domain/test/task.test.ts packages/agent-execution/test/managed-start-port.test.ts apps/desktop/test/utility-runtime.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/domain/src/task.ts packages/application/src/task-coordinator.ts packages/agent-execution/src/managed-start-port.ts apps/desktop/src/utility/runtime.ts apps/desktop/src/utility/provider/host.ts packages/domain/test/task.test.ts packages/agent-execution/test/managed-start-port.test.ts apps/desktop/test/utility-runtime.test.ts
git commit -m "feat: persist agent provider invocation scope"
```

### Task 6: Add The Token Plan Template And Evidence Catalog

**Files:**
- Create: `packages/provider-adapters/src/token-plan/catalog.ts`
- Create: `packages/provider-adapters/src/token-plan/contracts.ts`
- Create: `packages/provider-adapters/test/fixtures/token-plan-personal-catalog-2026-08-23.json`
- Create: `packages/provider-adapters/test/token-plan-catalog.test.ts`
- Modify: `packages/provider-adapters/src/catalog/provider-templates.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`

**Interfaces:**
- Produces: `tokenPlanPersonalTemplate()`, `tokenPlanModelBindingFor(modelId)`, fixed host/path constants, and exact Text/Vision catalog entries.
- Consumes: Agent-only template scopes.

- [ ] **Step 1: Write the failing evidence/catalog test**

The fixture lists the dated official source URLs, fixed origin, model IDs,
modalities, capabilities, protocol family, and Harness compatibility. Assert
the template is `aliyun-token-plan-personal@1`, provider ID
`aliyun-token-plan`, adapter `aliyun-token-plan@1.0.0`, Bearer credential,
Agent-only, and has no editable origin/base path/model ID.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-catalog.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts --reporter=dot
```

Expected: FAIL because the Token Plan catalog module does not exist.

- [ ] **Step 3: Implement the immutable catalog**

Define fixed constants:

```ts
export const TOKEN_PLAN_ORIGIN =
  "https://token-plan.cn-beijing.maas.aliyuncs.com";
export const TOKEN_PLAN_CHAT_BASE_PATH = "/compatible-mode/v1";
export const TOKEN_PLAN_ADAPTER = {
  id: "aliyun-token-plan",
  version: "1.0.0",
} as const;
```

Add the eight Text models and three Vision-capable Qwen models from the spec.
Use verified descriptors and strict empty parameter schemas until capability-
specific validators are introduced. The template stays disabled and declares
only `agent-interactive` scope.

- [ ] **Step 4: Run tests and typecheck**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-catalog.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/token-plan/catalog.ts packages/provider-adapters/src/token-plan/contracts.ts packages/provider-adapters/test/fixtures/token-plan-personal-catalog-2026-08-23.json packages/provider-adapters/test/token-plan-catalog.test.ts packages/provider-adapters/src/catalog/provider-templates.ts packages/provider-adapters/src/index.ts apps/desktop/src/renderer/src/localization/catalogs.ts
git commit -m "feat: add token plan personal catalog"
```

### Task 7: Implement Token Plan Text

**Files:**
- Create: `packages/provider-adapters/src/token-plan/text-adapter.ts`
- Create: `packages/provider-adapters/src/token-plan/chat-request.ts`
- Create: `packages/provider-adapters/src/token-plan/chat-response.ts`
- Create: `packages/provider-adapters/src/token-plan/registration.ts`
- Create: `packages/provider-adapters/test/token-plan-text.test.ts`
- Create: `packages/provider-adapters/test/fixtures/token-plan-text.json`
- Modify: `packages/provider-adapters/src/token-plan/index.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Modify: `apps/desktop/src/utility/provider/host.ts`

**Interfaces:**
- Produces: `createTokenPlanRegistration(input)` with `createText` and local/remote connection authority.
- Consumes: existing HTTP transport, concurrency registry, credential resolver, fixed catalog, scoped Registry composition.

- [ ] **Step 1: Write failing request/response/registration tests**

Cover every Text model, exact POST target, Bearer lease, JSON response format,
usage, reasoning-model response variants, duplicate-key/oversize rejection,
401/403/429/5xx mapping, retry semantics, abort, model mismatch, Direct scope
rejection, and zero construction-time I/O.

```ts
expect(http.requests[0]).toMatchObject({
  method: "POST",
  target: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions",
});
```

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-text.test.ts apps/desktop/test/utility-provider-host.test.ts --reporter=dot
```

Expected: FAIL because the Token Plan registration does not exist.

- [ ] **Step 3: Implement the minimal strict Text vertical**

Reuse provider-core operation deadlines, retries, concurrency, credential
leases, bounded duplicate-key JSON parser, and OpenAI Chat result normalization.
Keep Token Plan request authority in its own module so the generic named LLM
catalog cannot accept the plan host or key. The connection probe uses a minimal
documented Text request only when explicitly requested; dormant registration is
local-validation only.

- [ ] **Step 4: Run tests and typecheck**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-text.test.ts apps/desktop/test/utility-provider-host.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/token-plan/text-adapter.ts packages/provider-adapters/src/token-plan/chat-request.ts packages/provider-adapters/src/token-plan/chat-response.ts packages/provider-adapters/src/token-plan/registration.ts packages/provider-adapters/src/token-plan/index.ts packages/provider-adapters/src/index.ts packages/provider-adapters/test/token-plan-text.test.ts packages/provider-adapters/test/fixtures/token-plan-text.json apps/desktop/src/utility/provider/host.ts apps/desktop/test/utility-provider-host.test.ts
git commit -m "feat: add token plan text adapter"
```

### Task 8: Implement Token Plan Vision

**Files:**
- Create: `packages/provider-adapters/src/token-plan/vision-adapter.ts`
- Create: `packages/provider-adapters/src/token-plan/vision-request.ts`
- Create: `packages/provider-adapters/test/token-plan-vision.test.ts`
- Create: `packages/provider-adapters/test/fixtures/token-plan-vision.json`
- Modify: `packages/provider-adapters/src/token-plan/registration.ts`
- Modify: `apps/desktop/src/utility/provider/direct-media-composition.ts`

**Interfaces:**
- Produces: Token Plan registration `createVision(model, context)`.
- Consumes: task-owned resource resolver/materializer inputs and Chat response codec from Task 7.

- [ ] **Step 1: Write failing Vision tests**

Cover the three Vision models, image and video task ownership, bounded Base64
encoding, exact OpenAI content items, text/JSON result parsing, unsupported
Text-only models, media kind mismatch, oversized input, abort, and absence of
paths/remote input URLs in the request.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-vision.test.ts apps/desktop/test/utility-provider-host.test.ts --reporter=dot
```

Expected: FAIL because `createVision` is absent.

- [ ] **Step 3: Implement the Vision vertical**

Resolve each `ResourceRef` through injected task-owned resources, verify media,
encode within fixed budgets, and build the reviewed Chat content array. Reuse
the strict result parser but retain a separate Vision request authority. Add
`createVision` only for models whose descriptor and binding both declare
Vision.

- [ ] **Step 4: Run tests, provider gate, and typecheck**

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-vision.test.ts packages/provider-adapters/test/token-plan-text.test.ts apps/desktop/test/utility-provider-host.test.ts --reporter=dot
pnpm test:provider-core
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/provider-adapters/src/token-plan/vision-adapter.ts packages/provider-adapters/src/token-plan/vision-request.ts packages/provider-adapters/src/token-plan/registration.ts packages/provider-adapters/test/token-plan-vision.test.ts packages/provider-adapters/test/fixtures/token-plan-vision.json apps/desktop/src/utility/provider/direct-media-composition.ts apps/desktop/test/utility-provider-host.test.ts
git commit -m "feat: add token plan vision adapter"
```

### Task 9: Add Settings And Agent Planning Selection UI

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderAddForm.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer-app.test.tsx`
- Test: `apps/desktop/test/provider-form-state.test.ts`

**Interfaces:**
- Consumes: Agent-only template metadata and `provider:agent-default-set`.
- Produces: explicit Personal-plan disclosure acceptance and exact planning-model selection.

- [ ] **Step 1: Write failing Renderer tests**

Assert the Token Plan card displays Beijing, Agent-only, `sk-sp-`, plan-data
disclosure, and no editable Base URL. Creation stays disabled until disclosure
acceptance. Enabled verified Text models appear in a dedicated Agent planning
selector; selecting one calls only the narrow Agent-default IPC. Direct task
selectors never show the profile.

- [ ] **Step 2: Run and confirm RED**

```bash
pnpm exec vitest run apps/desktop/test/renderer-app.test.tsx apps/desktop/test/provider-form-state.test.ts --reporter=dot
```

Expected: FAIL because scope/disclosure/planning controls are absent.

- [ ] **Step 3: Implement the UI and safe persistence**

Store the accepted disclosure version/timestamp as non-secret provider config
only through a declared template field. Render a non-editable fixed endpoint
summary. Add localized Chinese and English copy. Planning selection sends only
`profile_id` and `model_id`; all authority is reconstructed in Main.

- [ ] **Step 4: Run tests and typecheck**

```bash
pnpm exec vitest run apps/desktop/test/renderer-app.test.tsx apps/desktop/test/provider-form-state.test.ts packages/contracts/test/ipc.test.ts --reporter=dot
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx apps/desktop/src/renderer/src/features/settings/ProviderAddForm.tsx apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer-app.test.tsx apps/desktop/test/provider-form-state.test.ts
git commit -m "feat: configure token plan agent models"
```

### Task 10: Foundation Completion Gate

**Files:**
- Create: `scripts/quality/token-plan/foundation-audit.mjs`
- Create: `scripts/run-token-plan-foundation-gate.mjs`
- Modify: `package.json`
- Create: `docs/quality/token-plan-foundation-completion.md`

**Interfaces:**
- Consumes: Tasks 1–9.
- Produces: repeatable offline proof for Agent-only Token Plan Text/Vision.

- [ ] **Step 1: Write a failing audit fixture**

The audit must scan production code for the exact Token Plan authority, reject
Token Plan origins in ordinary Alibaba Qwen/DashScope templates, confirm no
shell/curl/vendor SDK usage, enumerate model evidence, and run scope, snapshot,
Text, Vision, settings, recovery, and hostile-input tests.

- [ ] **Step 2: Run and confirm RED**

```bash
node scripts/quality/token-plan/foundation-audit.mjs
```

Expected: FAIL because the gate and completion record are incomplete.

- [ ] **Step 3: Implement the audit and completion record**

Add `token-plan:foundation:gate` to root scripts. The completion record maps
every foundation spec requirement to a test, scan, or fixture path and records
the exact commands without embedding secrets or genuine-provider output.

- [ ] **Step 4: Run the complete foundation gate**

```bash
pnpm token-plan:foundation:gate
pnpm typecheck
git diff --check
```

Expected: PASS with no dirty generated artifacts.

- [ ] **Step 5: Commit**

```bash
git add scripts/quality/token-plan/foundation-audit.mjs scripts/run-token-plan-foundation-gate.mjs package.json docs/quality/token-plan-foundation-completion.md
git commit -m "test: gate token plan text and vision"
```
