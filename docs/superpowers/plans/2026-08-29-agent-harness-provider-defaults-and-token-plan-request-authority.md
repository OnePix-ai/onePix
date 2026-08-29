# Agent Harness Provider Defaults and Token Plan Request Authority Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move provider-managed Harness configuration from each Agent task into the selected Provider planning default, enforce that default in the Utility boundary, and repair Alibaba Cloud Token Plan Chat/Responses requests so real planning and video generation can complete.

**Architecture:** Provider settings snapshot schema v6 owns one atomic Agent planning selection plus its optional Harness tool set and call budget. The renderer can display/edit that provider-scoped value but cannot submit task-scoped Harness configuration. Before session creation, the Utility service derives the effective exact planning selection from a retained Provider registry lease, applies only its compatible provider-managed Harness default, and persists that authoritative goal. Token Plan Chat and Responses request builders mint their targets through the reviewed request-target authority instead of constructing ordinary `URL` objects.

**Tech Stack:** TypeScript, React, Electron IPC, Zod, Vitest, pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-08-29-agent-harness-provider-defaults-and-token-plan-request-authority-design.md`

## Global Constraints

- Preserve the repository's current deterministic `pnpm verify:task` workflow and do not add a network dependency to tests or verification.
- Use the existing encrypted production credential lease; never read, print, serialize, or copy plaintext credentials.
- Keep real-provider probes and their output under `/private/tmp`, never inside the Git worktree.
- Do not log prompts, provider request/response bodies, credentials, or free-form upstream errors.
- Run `pnpm verify:task` exactly once after the final repository code change. Any later repository code edit invalidates that result.
- Preserve JSON task artifacts as the first-release source of truth.

## File and Responsibility Map

- `packages/provider-adapters/src/token-plan/chat-request.ts`: mint trusted Token Plan Chat request targets.
- `packages/provider-adapters/src/token-plan/managed-text-adapter.ts`: mint trusted Token Plan Responses targets used by Harness planning.
- `packages/provider-adapters/test/token-plan-text.test.ts`: regression for transport acceptance of Chat targets.
- `packages/provider-adapters/test/token-plan-managed-text.test.ts`: regression for transport acceptance of Responses targets.
- `packages/model-ports/src/provider/snapshot.ts`: provider snapshot v6 contract, managed-tool schema, compatibility refinement, v5 migration.
- `packages/model-ports/src/provider/index.ts`: narrow exports for provider managed-tool defaults.
- `packages/model-ports/test/provider-contracts.test.ts`: v6 parsing, validation, and v5 migration coverage.
- `apps/desktop/src/main/provider-profile-mutations.ts`: typed Agent default mutation with optional Harness default.
- `packages/contracts/src/ipc.ts`: renderer-safe IPC request/response schema.
- `apps/desktop/src/main/provider-settings-service.ts`: atomic persistence and reconciliation of planning + Harness defaults.
- `apps/desktop/src/main/provider-configuration-coordinator.ts`: coordinated commit/rollback of the expanded Agent default mutation.
- `apps/desktop/src/preload/api.ts`: typed pass-through for the expanded IPC request.
- `apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx`: provider-scoped Harness draft and controls.
- `apps/desktop/src/renderer/src/localization/catalogs.ts`: provider-setting labels and safety notice.
- `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`: remove per-task Harness state, controls, and serialization.
- `apps/desktop/src/utility/agent/runtime-factory.ts`: resolve the effective planning model's provider-managed default from one retained lease.
- `apps/desktop/src/utility/agent/service.ts`: discard renderer-supplied Harness data and apply the runtime-derived default before session persistence.
- Focused tests under `apps/desktop/test/provider-*.test.ts`, `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`, and `apps/desktop/test/utility/agent-service.test.ts`: prove contract, UI, reconciliation, and authority behavior.

---

## Task 1: Repair Token Plan request-target authority

**Files:**

- Modify: `packages/provider-adapters/test/token-plan-text.test.ts`
- Modify: `packages/provider-adapters/test/token-plan-managed-text.test.ts`
- Modify: `packages/provider-adapters/src/token-plan/chat-request.ts`
- Modify: `packages/provider-adapters/src/token-plan/managed-text-adapter.ts`

- [ ] **Step 1: Add the failing Chat target regression**

Import `snapshotProviderHttpRequest` from `../src/node/index.js`. After a Text generation call has captured `http.requests[0]`, assert that snapshotting it succeeds and produces:

```ts
expect(snapshotProviderHttpRequest(http.requests[0]!)).toMatchObject({
  method: "POST",
  target: new URL(`${TOKEN_PLAN_ORIGIN}/compatible-mode/v1/chat/completions`),
});
```

The test must fail before the production change because an ordinary `URL` is not registered with the request-target authority.

- [ ] **Step 2: Add the failing Responses target regression**

In the managed Text test, snapshot the request captured by the fake transport and assert the trusted target ends in `/compatible-mode/v1/responses`.

- [ ] **Step 3: Run the focused RED tests**

Run:

```bash
pnpm exec vitest run packages/provider-adapters/test/token-plan-text.test.ts packages/provider-adapters/test/token-plan-managed-text.test.ts
```

Expected: the new snapshot assertions fail with the provider configuration-invalid path.

- [ ] **Step 4: Mint both targets through the closed authority**

Import `composeProviderRequestTarget` from `../http/request-target.js` and replace both ordinary URL constructors:

```ts
target: composeProviderRequestTarget(
  TOKEN_PLAN_ORIGIN,
  TOKEN_PLAN_CHAT_BASE_PATH,
  "/chat/completions",
),
```

and:

```ts
target: composeProviderRequestTarget(
  TOKEN_PLAN_ORIGIN,
  TOKEN_PLAN_CHAT_BASE_PATH,
  "/responses",
),
```

- [ ] **Step 5: Run the focused GREEN tests**

Run the same two Vitest files. Expected: pass, including the existing request body and safe failure mappings.

- [ ] **Step 6: Commit the request-authority fix**

```bash
git add packages/provider-adapters/src/token-plan/chat-request.ts packages/provider-adapters/src/token-plan/managed-text-adapter.ts packages/provider-adapters/test/token-plan-text.test.ts packages/provider-adapters/test/token-plan-managed-text.test.ts
git commit -m "fix(providers): authorize Token Plan text targets"
```

## Task 2: Introduce Provider snapshot schema v6

**Files:**

- Modify: `packages/model-ports/src/provider/snapshot.ts`
- Modify: `packages/model-ports/src/provider/index.ts`
- Modify: `packages/model-ports/test/provider-contracts.test.ts`
- Mechanically update: repository-owned v5 snapshot literals returned by `rg -l 'schema_version: 5' packages apps tests`

- [ ] **Step 1: Add failing v6 contract tests**

Add cases proving:

1. A planning default accepts one compatible managed-tool default:

```ts
agent_defaults: {
  managed_tools: { max_calls: 2, tools: ["web_search", "web_extractor"] },
  planning: selection,
},
schema_version: 6,
```

2. `managed_tools` without `planning` is rejected.
3. Duplicate tools, unsupported tools, a budget outside `1..8`, an unverified model, a non-Text model, or a tool missing from the exact model descriptor is rejected.
4. A canonical v5 snapshot migrates to v6 with byte-for-byte-equivalent profiles/defaults/planning and no `managed_tools` key.

- [ ] **Step 2: Run the focused RED contract test**

```bash
pnpm exec vitest run packages/model-ports/test/provider-contracts.test.ts
```

Expected: v6 is not recognized and managed-tool Agent defaults are rejected.

- [ ] **Step 3: Define the narrow provider-owned managed-tool contract**

Import `managedToolNameSchema` and `ManagedToolName` from `./managed-tool.js`, then add:

```ts
export interface ProviderManagedTools {
  readonly max_calls: number;
  readonly tools: readonly ManagedToolName[];
}

export const providerManagedToolsSchema: z.ZodType<ProviderManagedTools> = z
  .object({
    max_calls: z.number().int().min(1).max(8),
    tools: z.array(managedToolNameSchema).min(1).max(5),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.tools).size !== value.tools.length) {
      context.addIssue({ code: "custom", message: "Managed tools must be unique", path: ["tools"] });
    }
  });
```

Extend `ProviderAgentDefaults` and `providerAgentDefaultsSchema` with optional `managed_tools`.

- [ ] **Step 4: Refine exact-model compatibility**

After validating `agent_defaults.planning`, find exactly one enabled, verified, Text-capable model for that selection. If `managed_tools` exists, reject unless planning exists and every requested tool is present in that exact descriptor's `managed_tools` list.

- [ ] **Step 5: Add an explicit v5 legacy schema and v5→v6 migration**

Keep the old strict body as `legacyV5ProviderConfigSnapshotBodySchema`, make the canonical schema use `z.literal(6)`, extend `readLegacySnapshotVersion` to include 5, and implement:

```ts
function migrateV5ProviderSnapshotBody(
  legacy: LegacyProviderConfigSnapshotBodyV5,
): ProviderConfigSnapshotBody {
  return providerConfigSnapshotBodySchema.parse({
    ...legacy,
    schema_version: 6,
  }) as ProviderConfigSnapshotBody;
}
```

Update v4 migration to produce v5 then route through v5 migration, so all historical versions converge on v6.

- [ ] **Step 6: Export the new schema and type**

Export `providerManagedToolsSchema` and `ProviderManagedTools` from `packages/model-ports/src/provider/index.ts` without introducing an Agent-contracts dependency into model ports.

- [ ] **Step 7: Update canonical snapshot literals to v6**

Use `rg -l 'schema_version: 5' packages apps tests` to identify compile-time fixtures and production snapshot builders. Change only canonical current snapshots to 6; retain intentional v5 literals in the migration tests. Review every remaining v5 hit to ensure it is deliberately legacy input.

- [ ] **Step 8: Run the focused GREEN contract set**

```bash
pnpm exec vitest run packages/model-ports/test/provider-contracts.test.ts packages/persistence/test/provider-snapshot-store.test.ts packages/provider-adapters/test/snapshot.test.ts
```

- [ ] **Step 9: Commit schema v6**

Stage only the v6 contract, migration, exports, and required literal updates, then commit:

```bash
git commit -m "feat(providers): persist Agent Harness defaults"
```

## Task 3: Persist planning and Harness defaults atomically

**Files:**

- Modify: `apps/desktop/src/main/provider-profile-mutations.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/preload/api.ts` only if inferred types require an explicit change
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/src/main/provider-configuration-coordinator.ts`
- Modify: `apps/desktop/test/provider-profile-mutations.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/provider-settings-service.test.ts`
- Modify: `apps/desktop/test/provider-configuration-coordinator.test.ts`

- [ ] **Step 1: Add failing mutation and persistence tests**

Cover an Agent default request containing:

```ts
{
  managed_tools: { max_calls: 2, tools: ["web_search", "web_extractor"] },
  model_id: "qwen3.8-max",
  profile_id: TOKEN_PLAN_PROFILE_ID,
}
```

Assert that IPC/preload preserve it exactly, settings persist planning and Harness in the same revision, and the coordinator returns the same public mutation result.

- [ ] **Step 2: Add failing invalid/reconciliation tests**

Assert rejection when the exact model does not expose every requested tool. Assert `managed_tools` is removed when the planning profile is disabled/removed, the planning model disappears on refresh, or the exact model no longer exposes the selected tools. Assert an otherwise-valid planning default remains while only an incompatible Harness default is cleared after a model catalog refresh.

- [ ] **Step 3: Run the focused RED tests**

```bash
pnpm exec vitest run apps/desktop/test/provider-profile-mutations.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts
```

- [ ] **Step 4: Expand the mutation and IPC schemas**

Use `providerManagedToolsSchema.optional()` for `managed_tools` in both `ProviderAgentDefaultSetCommand` and `providerAgentDefaultSetRequestSchema`. Preserve strict-object parsing and let preload remain a typed pass-through.

- [ ] **Step 5: Validate and persist atomically**

In `#performPrepareSetAgentDefault`, validate the exact selected model first and reject any requested tool not present in `model.managed_tools`. Persist:

```ts
agent_defaults: {
  planning: {
    model_id: model.model_id,
    profile_id: profile.profile_id,
    provider_id: profile.provider_id,
  },
  ...(command.managed_tools === undefined
    ? {}
    : { managed_tools: command.managed_tools }),
},
```

in the same prepared settings snapshot/revision.

- [ ] **Step 6: Reconcile planning and Harness together**

Update `updateAgentDefaults` so an invalid planning selection clears all Agent defaults; a still-valid planning selection retains Harness only when all requested tools remain on the exact model. `clearAgentDefaultsForProfile` continues to clear both by returning `{}` for the selected profile.

- [ ] **Step 7: Run the focused GREEN tests**

Run the same five files and confirm all command, IPC, settings, and rollback behavior passes.

- [ ] **Step 8: Commit the atomic Provider mutation**

```bash
git commit -m "feat(desktop): save provider Agent Harness defaults"
```

## Task 4: Move Harness controls into Provider settings

**Files:**

- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/test/provider-settings.test.tsx`

- [ ] **Step 1: Add failing Provider settings UI tests**

Prove that:

1. Selecting a planning model with reviewed managed tools renders the Harness fieldset beneath the Agent planning selector.
2. Selecting `web_extractor` auto-selects `web_search`; clearing `web_search` clears `web_extractor`.
3. Saving submits planning model and Harness in one `setAgentDefault` call.
4. A selected model without managed tools shows no Harness fieldset and submits no `managed_tools`.
5. Changing planning models resets the local Harness tool selection and call budget to 1.

- [ ] **Step 2: Run the focused RED renderer test**

```bash
pnpm exec vitest run apps/desktop/test/provider-settings.test.tsx
```

- [ ] **Step 3: Add provider-scoped local draft state**

Maintain `selectedAgentTools` and `selectedAgentToolBudget` in `ProviderProfileCard`. Compute available tools only from the exact currently selected Agent planning model. Reset both values when that model identity changes.

- [ ] **Step 4: Render the existing safe Harness controls under Agent planning**

Reuse the reviewed labels and safety notice. The fieldset is shown only when the selected verified Agent-interactive Text model exposes managed tools. Keep the dependency behavior between `web_search` and `web_extractor`, and budget options `1..8`.

- [ ] **Step 5: Save one atomic request**

Change `setAgentDefault` to send:

```ts
await api.providers.setAgentDefault({
  model_id: selectedModelId,
  profile_id: profile.profile_id,
  ...(selectedAgentTools.length === 0
    ? {}
    : {
        managed_tools: {
          max_calls: selectedAgentToolBudget,
          tools: selectedAgentTools,
        },
      }),
});
```

- [ ] **Step 6: Run the focused GREEN renderer test**

```bash
pnpm exec vitest run apps/desktop/test/provider-settings.test.tsx
```

- [ ] **Step 7: Commit the Provider settings UI**

```bash
git commit -m "feat(desktop): configure Harness by provider"
```

## Task 5: Enforce Provider Harness authority at the Utility boundary

**Files:**

- Modify: `apps/desktop/src/utility/agent/runtime-factory.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/test/utility/agent-service.test.ts`
- Modify: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

- [ ] **Step 1: Add failing runtime-authority tests**

Add tests that the Utility service:

1. Applies snapshot `agent_defaults.managed_tools` when the effective planning model exactly matches the central planning default.
2. Persists the applied value in `session.goal_request` before planning.
3. Discards a renderer-supplied `managed_tools` value when no central default exists.
4. Discards the central Harness default when a task has an explicit different planning override.
5. Never returns tools not supported by the exact effective planning model.

- [ ] **Step 2: Add failing task UI removal tests**

Replace the existing per-task opt-in test with assertions that the task composer never renders `Provider-managed Harness tools` and the renderer plan request never contains `managed_tools`, even when availability advertises model-managed tools.

- [ ] **Step 3: Run the focused RED tests**

```bash
pnpm exec vitest run apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx
```

- [ ] **Step 4: Add one retained-lease default resolver**

Extend `AgentRuntimeFactory` with:

```ts
managedToolDefaults(
  overrides?: AgentModelOverridesV1,
): Promise<AgentManagedToolsV1 | undefined>;
```

For production, retain the current Provider lease once, resolve the effective exact planning selection, and return a parsed/frozen copy of `lease.snapshot.agent_defaults.managed_tools` only when that selection equals `agent_defaults.planning` and every tool is present on the resolved model. Release in `finally`. The deterministic fixture returns `undefined`.

- [ ] **Step 5: Apply authority before coordinator persistence**

Extend `AgentUtilityServiceDependencies.runtime` with `managedToolDefaults`. In `agent.plan`, resolve the central default using `command.request.request.model_overrides`, then parse a new request that always removes the renderer value first:

```ts
const { managed_tools: _rendererManagedTools, ...rendererGoal } =
  command.request.request;
const managedTools = await this.#dependencies.runtime.managedToolDefaults(
  rendererGoal.model_overrides,
);
const authoritativeGoal = agentGoalRequestSchema.parse({
  ...rendererGoal,
  ...(managedTools === undefined ? {} : { managed_tools: managedTools }),
});
const session = await this.#dependencies.coordinator.plan(authoritativeGoal);
```

This makes the persisted session goal authoritative before planning begins.

- [ ] **Step 6: Remove task-scoped Harness UI and serialization**

Delete the managed-tool imports, state, availability projection, reset effect, toggle callback, fieldset, `managed_tools` request fragment, and hook dependencies from `AgentPlanningWorkspace`.

- [ ] **Step 7: Run the focused GREEN tests**

Run the same Utility + renderer files, then direct production-bridge coverage:

```bash
pnpm exec vitest run apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-planning-production-bridge.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx
```

- [ ] **Step 8: Commit Utility authority and task UI removal**

```bash
git commit -m "feat(agent): enforce provider Harness defaults"
```

## Task 6: Deterministic repository verification

**Files:**

- Review: every file changed by Tasks 1–5
- No repository edits after the final command begins

- [ ] **Step 1: Review the complete diff and schema-version inventory**

Run `git diff --check`, inspect `git diff HEAD~5..HEAD`, and review all remaining `schema_version: 5` occurrences. Confirm no secret-looking credential values, real-provider responses, temporary probes, or network hooks appear in the diff.

- [ ] **Step 2: Run direct regression tests once more before the final gate**

Run the focused tests from Tasks 1–5 together. Fix any failures using TDD, rerun only the affected focused set, and do not begin the final gate until no repository code change is expected.

- [ ] **Step 3: Run the repository task verifier exactly once**

```bash
pnpm verify:task
```

Record the command, exit status, and verifier-selected checks. Do not edit repository code after it passes.

## Task 7: Temporary real-provider and video acceptance

**Files:**

- Temporary only: `/private/tmp/onepix-agent-real-acceptance-*/`
- Read-only production inputs: the current built desktop and encrypted credential lease
- Output: one non-empty generated video under the isolated app-data/task output root

- [ ] **Step 1: Build the exact verified revision without changing repository files**

Use the repository's existing desktop build command selected by the task verifier/package scripts. Confirm the worktree remains unchanged after building.

- [ ] **Step 2: Create an isolated acceptance root and production bootstrap**

Use `mktemp -d /private/tmp/onepix-agent-real-acceptance.XXXXXX`. Create a temporary Electron bootstrap outside the repository that calls `app.setPath("home", isolatedHome)` before importing the exact built `out/main/index.js`; keep every E2E/fixture flag disabled. Copy only `providers.json` and encrypted `credentials.bin` into the isolated `home/.onepix/config` tree without opening or printing the credential bytes, then access the credential only through the production resolver/lease. Drive the built production preload IPC and inspect only the isolated session/task outputs.

- [ ] **Step 3: Perform the real planning request**

Submit exactly `给我生成一个小兔子的可爱视频。` through the same production Utility/Agent planning path, with the provider-scoped Harness default enabled. Assert the session reaches `awaiting_approval`, the persisted goal contains the central managed-tool default, and public logs contain only structured safe diagnostics.

- [ ] **Step 4: Approve and execute one short video**

Approve the generated plan through the production coordinator, wait for the deterministic Pipeline task to reach a terminal status, and fail acceptance unless it completes successfully.

- [ ] **Step 5: Validate the real artifact**

Assert the reported video path exists, is non-empty, is under the isolated output root, and passes the available media probe (`ffprobe` or the repository's existing read-only media validator) with a video stream and positive duration.

- [ ] **Step 6: Restore the environment-independent acceptance boundary**

Remove the temporary acceptance root or leave it only as untracked system-temp evidence for the current user session. Confirm:

```bash
git status --short
git diff --check
```

show no temporary probe, credential, generated artifact, network test, verifier modification, or environment-specific hook in the repository. The implemented feature code and deterministic tests remain unchanged.

- [ ] **Step 7: Report completion evidence**

Report the final commit range, focused tests, `pnpm verify:task` result, real planning terminal states, generated artifact metadata (path/size/duration only), omitted release/E2E checks and why, and confirmation that the repository's original environment-independent acceptance mechanism is intact.
