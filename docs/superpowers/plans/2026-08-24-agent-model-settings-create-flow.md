# Agent Model Settings And Create Flow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Agent creation the focused top-of-page workflow, add exact request-level model choices with deterministic enforcement, support 256 KiB goals, unify creation labels, and complete `realtime-speech` default support.

**Architecture:** Renderer submits only explicit model overrides. Utility resolves those overrides against one retained Agent-scoped Provider snapshot, binds the resulting exact policy into the planning request/context digest, and deterministic validation rejects any candidate that changes a required selection. All Provider authority and secrets remain outside Renderer, and every accepted plan still enters the existing deterministic Pipeline kernel.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod contracts, React 19, Electron IPC, Vitest, Testing Library, electron-vite.

**Spec:** `docs/superpowers/specs/2026-08-24-agent-model-settings-create-flow-design.md`

## Global Constraints

- Follow test-first development: add a failing focused test, verify the intended failure, implement the smallest correct change, then rerun the focused suite.
- Preserve the frozen legacy boundary and all architecture rules in `AGENTS.md`.
- Never expose credentials, endpoints, base paths, or mutable Provider authority through Agent availability or Renderer catalogs.
- Keep `speech` and `realtime-speech` distinct. Do not introduce fallback or coercion between them.
- Explicit request selections are hard constraints. Never silently replace stale, mismatched, or unavailable selections.
- A single multimodal model may be selected independently for more than one capability.
- Review `git diff --check` and stage exact files for every commit because the worktree begins with approved credential-mask changes.

---

## Task 0: Preserve And Land The Approved Credential Mask Change

**Files:**

- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx`
- Modify: `apps/desktop/test/provider-settings.test.tsx`

- [ ] Re-run the existing focused settings test before changing feature code:

  ```bash
  pnpm vitest run apps/desktop/test/provider-settings.test.tsx
  ```

- [ ] Inspect only the three existing diffs and confirm saved API keys are rendered as a non-empty mask without a reveal control or plaintext value.

- [ ] Run TypeScript and whitespace checks:

  ```bash
  pnpm typecheck
  git diff --check
  ```

- [ ] Commit only the approved mask files:

  ```bash
  git add apps/desktop/src/renderer/src/app.css apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx apps/desktop/test/provider-settings.test.tsx
  git commit -m "fix: mask saved provider credentials"
  ```

## Task 1: Add Exact `realtime-speech` Defaults End To End

**Files:**

- Modify: `packages/model-ports/src/provider/snapshot.ts`
- Modify: `packages/model-ports/test/provider-contracts.test.ts`
- Modify: `packages/provider-adapters/src/core/registry.ts`
- Modify: `packages/provider-adapters/test/registry.test.ts`
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/test/provider-settings-service.test.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/main/provider-capability-catalog.ts`
- Modify: `apps/desktop/test/provider-capability-catalog.test.ts`

- [ ] Add failing snapshot tests proving an exact `realtime-speech` default parses when it references an enabled, verified model with that capability, and fails for a `speech`-only model or mismatched identity.

- [ ] Extend `ExactProviderCapabilityDefaults` and its strict Zod schema with optional `"realtime-speech"`; include it in exact-default refinement without changing `speech` behavior.

- [ ] Add failing Registry tests proving scoped defaults retain `realtime-speech`, factory validation checks it, and `resolveRealtimeSpeech` uses only the exact selected model.

- [ ] Add `realtime-speech` to Registry capability iteration and port resolution. Keep capability identity exact through snapshot filtering and activation.

- [ ] Add failing settings-service lifecycle tests for set, refresh, disable, re-enable, and remove behavior. Include `transcription` in the same enumerated lifecycle list if the test exposes the existing omission.

- [ ] Extend settings-service default lifecycle to handle both `transcription` and `realtime-speech` consistently with other exact capabilities.

- [ ] Add failing Renderer capability-catalog tests, then project `transcription` and `realtime-speech` defaults and direct entries through the strict IPC schema.

- [ ] Run focused tests:

  ```bash
  pnpm vitest run packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/registry.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-capability-catalog.test.ts
  ```

- [ ] Commit:

  ```bash
  git add packages/model-ports/src/provider/snapshot.ts packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/src/core/registry.ts packages/provider-adapters/test/registry.test.ts apps/desktop/src/main/provider-settings-service.ts apps/desktop/test/provider-settings-service.test.ts packages/contracts/src/ipc.ts apps/desktop/src/main/provider-capability-catalog.ts apps/desktop/test/provider-capability-catalog.test.ts
  git commit -m "fix: support realtime speech provider defaults"
  ```

## Task 2: Define Agent Model-Policy And 256 KiB Goal Contracts

**Files:**

- Modify: `packages/agent-contracts/src/session.ts`
- Modify: `packages/agent-contracts/src/index.ts`
- Modify: `packages/agent-contracts/test/agent-session.test.ts`
- Modify: `packages/contracts/src/agent.ts`
- Modify: `packages/contracts/test/agent.test.ts`
- Modify: Agent IPC tests that construct goal/availability payloads under `apps/desktop/test/`

- [ ] Add failing contract tests for a versioned optional `AgentModelOverridesV1` containing exact `planning` and per-capability `execution` selections. Test strict rejection of unknown keys, unsupported capabilities, malformed workflow identity, secret-bearing fields, and values outside enclosing size limits.

- [ ] Define and export strict exact-selection, execution-capability, override, and resolved-policy schemas. Reuse the same exact identity fields as the redacted catalog: `profile_id`, `provider_id`, `model_id`, and optional `workflow_id`.

- [ ] Add the optional overrides object to the existing goal and internal planning request schemas so legacy persisted sessions remain valid. Include resolved policy only in the trusted internal planning request/context, never as Renderer authority.

- [ ] Replace the desktop 4,096-byte limit and core 16 KiB limit with one exported 256 KiB UTF-8 ceiling. Raise enclosing safe-request/snapshot limits enough to contain a maximum goal plus bounded metadata; keep all schemas fail-closed and non-truncating.

- [ ] Redesign the available Agent IPC value to contain an optional exact `planning_default`, exact execution `capability_defaults`, and the redacted catalog. Remove the requirement that availability always has a configured planning default.

- [ ] Add boundary tests: 4,097 bytes succeeds, exactly 256 KiB succeeds, 256 KiB plus one byte fails consistently at desktop and Agent contract ingress.

- [ ] Run focused tests:

  ```bash
  pnpm vitest run packages/agent-contracts/test/agent-session.test.ts packages/contracts/test/agent.test.ts apps/desktop/test/agent-ipc.test.ts
  ```

- [ ] Commit exact touched contract/test files:

  ```bash
  git add packages/agent-contracts packages/contracts/src/agent.ts packages/contracts/test/agent.test.ts apps/desktop/test/agent-ipc.test.ts
  git commit -m "feat: add request-level Agent model policy"
  ```

## Task 3: Resolve Agent Availability And Planning Selection From One Snapshot

**Files:**

- Modify: `apps/desktop/src/utility/agent/runtime-factory.ts`
- Modify: the focused runtime test under `apps/desktop/test/utility/`
- Modify: `apps/desktop/src/main/agent-ipc-service.ts` or the actual availability projection file found by `rg "availability\(\)" apps/desktop/src`
- Modify: matching IPC/service tests

- [ ] Add failing runtime tests for these cases:

  - no global planning default plus at least one eligible Agent-scoped verified Text model reports available;
  - explicit valid planning selection succeeds without a global default;
  - explicit disabled, stale, workflow, non-Text, or identity-mismatched selection fails closed;
  - omitted planning selection resolves to the exact planning default;
  - managed tools derive from the effective planning selection;
  - availability projection contains only redacted catalog/default identities.

- [ ] Replace `selectionFromLease(lease)` with a resolver that accepts the optional explicit planning selection and resolves it against the same retained Agent-scoped lease used for the planning call.

- [ ] Make `availability()` depend on at least one constructible, enabled, verified, non-workflow Text planning model rather than the presence of `agent_defaults.planning`.

- [ ] Project optional planning and execution defaults from the retained snapshot into the new availability schema. Do not project credentials, URLs, base paths, or factories.

- [ ] Ensure the resolved selection and snapshot/model digests remain stable for the full planning attempt.

- [ ] Run focused tests and typecheck:

  ```bash
  pnpm vitest run apps/desktop/test/utility/agent-runtime-factory.test.ts apps/desktop/test/agent-ipc.test.ts
  pnpm typecheck
  ```

- [ ] Commit:

  ```bash
  git add apps/desktop/src/utility/agent/runtime-factory.ts apps/desktop/src/main/agent-ipc-service.ts apps/desktop/test/utility/agent-runtime-factory.test.ts apps/desktop/test/agent-ipc.test.ts
  git commit -m "feat: resolve Agent planning models per request"
  ```

  If actual test/service names differ, use the files identified by `rg` and stage those exact files instead of creating duplicate modules.

## Task 4: Bind Execution Policy Into Planning And Enforce It Deterministically

**Files:**

- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `apps/desktop/test/utility/agent-service.test.ts`
- Modify: `packages/agent-planning/src/context-assembler.ts`
- Modify: `packages/agent-planning/src/ports.ts`
- Modify: `packages/agent-planning/src/plan-validator.ts`
- Modify: `packages/agent-planning/test/plan-validator.test.ts`
- Modify: context-assembler tests under `packages/agent-planning/test/`

- [ ] Add failing preparer tests proving explicit-over-default precedence for every execution capability, independent reuse of one multimodal model across text/vision, and fail-closed resolution for stale or mismatched explicit selections.

- [ ] During `prepare`, retain one Agent-scoped lease, resolve planning plus all configured execution defaults/overrides into `AgentResolvedModelPolicyV1`, and include that policy in the trusted internal request before canonical digests are computed.

- [ ] Add failing validator tests proving a candidate is rejected when a used exact selection differs from the resolved policy, when a used capability has no effective model, or when capability/workflow identity mismatches. Assert the public error names the missing/mismatched capability without leaking Provider details.

- [ ] Extend deterministic validation to compare every selection actually used by each typed execution request with the resolved policy. Do not require unused override capabilities to appear in the pipeline.

- [ ] Keep `projectCapabilitySelections()` as the single typed-request projection and cover standard, batch, asset, digital-human, image-to-video, action-transfer, and transcription request kinds.

- [ ] Verify context/request/model digests change when resolved policy changes and remain stable for identical canonical input.

- [ ] Run focused tests:

  ```bash
  pnpm vitest run apps/desktop/test/utility/agent-service.test.ts packages/agent-planning/test/context-assembler.test.ts packages/agent-planning/test/plan-validator.test.ts
  ```

- [ ] Commit:

  ```bash
  git add apps/desktop/src/utility/agent/service.ts apps/desktop/test/utility/agent-service.test.ts packages/agent-planning/src/context-assembler.ts packages/agent-planning/src/ports.ts packages/agent-planning/src/plan-validator.ts packages/agent-planning/test
  git commit -m "feat: enforce Agent execution model policy"
  ```

## Task 5: Build Grouped Agent Model Settings

**Files:**

- Create: `apps/desktop/src/renderer/src/features/tasks/AgentModelSettings.tsx`
- Create: `apps/desktop/src/renderer/src/features/tasks/agent-model-options.ts`
- Create: `apps/desktop/test/renderer/agent-model-settings.test.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/en.ts`
- Modify: `apps/desktop/src/renderer/src/localization/zh-CN.ts`

- [ ] Add pure helper tests that group eligible catalog entries by trimmed profile alias, falling back to Provider display name only when alias is empty. Assert group labels never concatenate alias and Provider name.

- [ ] Add component tests for a collapsed-by-default `模型设置` disclosure containing planning, text, vision, image, video, speech, and transcription selects. Use native `<optgroup>` elements and exact identity values rather than display labels.

- [ ] Implement the pure option builder and strict selection encode/decode helper. Include only enabled, verified exact catalog selections exposed by availability.

- [ ] Render the empty option as Settings default when one exists and identify the default model; otherwise render localized `No default configured`. Preserve a stale explicit value as unavailable and report it rather than silently clearing it.

- [ ] Store only explicit overrides in Agent workspace state. Reset them when a fresh task starts; preserve them when the current goal is revised or retried.

- [ ] Compute effective planning validity from explicit selection or planning default. Execution defaults remain post-plan validation concerns.

- [ ] Run focused tests:

  ```bash
  pnpm vitest run apps/desktop/test/renderer/agent-model-settings.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx
  ```

- [ ] Commit:

  ```bash
  git add apps/desktop/src/renderer/src/features/tasks/AgentModelSettings.tsx apps/desktop/src/renderer/src/features/tasks/agent-model-options.ts apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx apps/desktop/src/renderer/src/localization apps/desktop/test/renderer/agent-model-settings.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx
  git commit -m "feat: add grouped Agent model settings"
  ```

## Task 6: Recompose The Agent Workspace And Creation State

**Files:**

- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/NewTaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`
- Modify: `apps/desktop/test/renderer/new-task-workspace.test.tsx`
- Modify: relevant renderer-layout tests under `apps/desktop/test/renderer-layout/` or `tests/`

- [ ] Add failing layout/interaction tests asserting DOM order: task settings, centered composer, suggestions, then conversation/review. Assert the conversation no longer reserves empty height above the composer.

- [ ] Pass the redacted Agent availability/catalog needed by `AgentModelSettings` through `TaskWorkspace`; do not use Provider settings authority directly in Renderer.

- [ ] Move unavailable/error/progress status into the same bottom action row as Cancel and Create. Remove the separate unavailable block.

- [ ] Rename the Agent action label to localized `Create` / `创建`. Enable it only when the goal is non-empty, effective planning model is valid, no explicit selection is stale, goal is at most 256 KiB UTF-8, and no operation is active.

- [ ] Remove `maxLength`, the normal-use byte counter, and 4,096-byte behavior. Keep a localized inline error and disabled Create only when UTF-8 size exceeds 256 KiB; never truncate input.

- [ ] Center the composer near the top with the approved content measure and place suggestions/history below. Preserve narrow-window behavior and keyboard focus.

- [ ] Add tests for goal size boundaries, create/cancel state, unavailable planning messages, override retention on retry/revision, and reset on a new task.

- [ ] Run focused tests and Renderer layout suite:

  ```bash
  pnpm vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx
  pnpm test:renderer-layout
  ```

- [ ] Commit exact touched files, including the already-preserved mask CSS only once:

  ```bash
  git add apps/desktop/src/renderer/src/features/tasks apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer apps/desktop/test/renderer-layout
  git commit -m "feat: focus the Agent creation workspace"
  ```

## Task 7: Unify Manual Creation Labels And Cover The Full Request Path

**Files:**

- Modify: `apps/desktop/src/renderer/src/localization/en.ts`
- Modify: `apps/desktop/src/renderer/src/localization/zh-CN.ts`
- Modify: manual form tests under `apps/desktop/test/renderer/`
- Modify: Agent IPC/preload round-trip tests that submit goal overrides
- Modify: quality fixtures only when a deterministic check proves an expected label/schema changed

- [ ] Add failing tests asserting every manual primary creation action and Agent primary action render `Create` / `创建`, with no remaining product-facing `Create video` / `创建视频` or `Generate plan` / `生成计划` primary label.

- [ ] Change the shared manual action localization and Agent action localization. Do not rename domain-level execution-kind copy where “video” is semantically part of a descriptive label rather than the primary action.

- [ ] Add a full Renderer-to-Utility test proving explicit overrides cross strict IPC, planning returns a policy-conforming reviewed request, missing required execution capability blocks start with a safe localized error, and no global defaults are mutated.

- [ ] Run focused UI and Agent tests:

  ```bash
  pnpm vitest run apps/desktop/test/renderer apps/desktop/test/agent-ipc.test.ts apps/desktop/test/utility/agent-service.test.ts
  pnpm agent-creation:evaluate
  ```

- [ ] Commit:

  ```bash
  git add apps/desktop/src/renderer/src/localization apps/desktop/test scripts/quality/agent-creation
  git commit -m "fix: unify task creation actions"
  ```

  Stage only files with reviewed diffs; omit unchanged quality fixtures and scripts.

## Task 8: Full Verification, Security Audit, And Delivery

**Files:**

- Modify only files required by failures discovered in this task
- Review: `docs/superpowers/specs/2026-08-24-agent-model-settings-create-flow-design.md`
- Review: this implementation plan

- [ ] Run the focused cross-package regression set from a clean working tree:

  ```bash
  pnpm vitest run packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/registry.test.ts packages/agent-contracts/test packages/agent-planning/test packages/contracts/test/agent.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-capability-catalog.test.ts apps/desktop/test/renderer apps/desktop/test/utility/agent-service.test.ts
  ```

- [ ] Run architecture and product gates:

  ```bash
  pnpm typecheck
  pnpm build
  pnpm token-plan:gate
  pnpm agent-creation:gate
  pnpm test:renderer-layout
  ```

- [ ] Run safety and quality scans:

  ```bash
  pnpm agent-creation:scan
  pnpm provider-core:audit
  pnpm quality:self-contained
  git diff --check
  rg -n "sk-sp-|api[_ -]?key|credential" apps/desktop/src/renderer packages/contracts packages/agent-contracts
  rg -n "生成计划|Create video|创建视频|4096|4_096" apps/desktop/src packages/contracts/src packages/agent-contracts/src
  ```

- [ ] Inspect scan matches manually. Tests, localization migration assertions, and generic field labels may be legitimate; no real credential, stale product limit, or obsolete primary action may remain in production paths.

- [ ] Run `git status --short`, inspect the complete branch diff against its base, and confirm all tests above used fresh output after the final code change.

- [ ] Use `superpowers:requesting-code-review`, fix every validated high/medium issue, and rerun affected tests plus TypeScript/build.

- [ ] Commit any final corrections with a narrow message, then use `superpowers:finishing-a-development-branch` to integrate according to the user-authorized delivery path. Do not claim completion or push until fresh verification passes.
