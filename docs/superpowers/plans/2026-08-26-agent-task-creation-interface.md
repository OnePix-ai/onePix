# Agent Task Creation Interface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Manual and Agent task creation use consistent provider-grouped model choices, promote the Agent composer to a full-width settings surface, and allow exact active Skill-library references to augment Agent planning.

**Architecture:** Keep Manual model grouping inside the existing provider selector boundary, keep task settings owned by `NewTaskWorkspace`, and add a focused renderer-only `AgentSkillPicker` that consumes the closed preload library API. Extend the versioned Agent goal/session contracts with safe exact Skill references; the Utility preparation layer deterministically unions them with required pipeline Skills before the existing `ContextAssembler` resolves them.

**Tech Stack:** pnpm workspaces, strict TypeScript, React, Zod, Vitest/Testing Library, Playwright Electron, CSS.

**Spec:** `docs/superpowers/specs/2026-08-26-agent-task-creation-interface-design.md`

## Global Constraints

- Product-facing copy must use `onePix` or `一素`; do not introduce alternate spellings.
- Renderer code may use only the closed preload API and must never receive Skill instructions, filesystem paths, secrets, or unrestricted IPC.
- JSON task/session artifacts remain the source of truth; selected Skills are persisted as exact `{ id, version }` references.
- Manually selected Skills augment required pipeline Skills and never replace them.
- Combined required and additional Skill references are unique and capped at `MAX_AGENT_SKILLS` (`64`).
- Agent goals keep the existing `MAX_AGENT_GOAL_BYTES` software limit of 256 KiB; the removed 4,096-byte UI limit must not return.
- Every runtime behavior change follows red-green-refactor and preserves frozen compatibility gates.

---

### Task 1: Group every Manual model selector by provider

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/providers/provider-option.ts`
- Modify: `apps/desktop/src/renderer/src/features/providers/CapabilityProfileSelect.tsx`
- Test: `apps/desktop/test/capability-profile-select.test.tsx`

**Interfaces:**
- Consumes: `RendererCapabilityCatalogEntry`, `providerOptionKey()`, and `providerOptionSelection()`.
- Produces: `providerOptionGroupLabel(entry): string`, `providerOptionModelLabel(entry): string`, and `groupEligibleProviderOptions(entries, capability): readonly ProviderOptionGroup[]` where each group is `{ key, label, options }`.

- [ ] **Step 1: Write failing component tests for alias-first grouping and concise option labels**

  Add fixtures containing two profiles with the same model ID, one non-empty alias, one whitespace alias, and one workflow. Assert native `optgroup` labels are the alias and provider display-name fallback; option text is only model display name plus workflow display name; encoded values still distinguish profiles; existing default selection remains selected.

  ```tsx
  const groups = container.querySelectorAll("optgroup");
  expect([...groups].map((group) => group.label)).toEqual([
    "Production",
    "Fallback Provider",
  ]);
  expect(within(groups[0]!).getByRole("option", { name: "Shared model" })).toBeDefined();
  expect(within(groups[1]!).getByRole("option", {
    name: "Shared model · Cinematic",
  })).toBeDefined();
  ```

- [ ] **Step 2: Run the focused test and confirm the flat rendering fails**

  Run: `pnpm exec vitest run apps/desktop/test/capability-profile-select.test.tsx`

  Expected: FAIL because no provider `optgroup` exists and option text still repeats alias/provider.

- [ ] **Step 3: Add deterministic grouping helpers and render native groups**

  Preserve `eligibleProviderOptions()` filtering/deduplication order, group by `profile_id`, and derive labels exactly as follows:

  ```ts
  export function providerOptionGroupLabel(entry: RendererCapabilityCatalogEntry): string {
    return entry.alias.trim() || entry.provider_display_name;
  }

  export function providerOptionModelLabel(entry: RendererCapabilityCatalogEntry): string {
    return [entry.model_display_name, entry.workflow_display_name]
      .filter((value): value is string => value !== undefined)
      .join(" · ");
  }
  ```

  Render one `<optgroup key={group.key} label={group.label}>` per profile while retaining the controlled empty option and existing stale/default-selection behavior.

- [ ] **Step 4: Run the focused test and typecheck the desktop package**

  Run: `pnpm exec vitest run apps/desktop/test/capability-profile-select.test.tsx`

  Run: `pnpm --filter @onepix/desktop typecheck`

  Expected: PASS.

- [ ] **Step 5: Commit the Manual selector increment**

  ```bash
  git add apps/desktop/src/renderer/src/features/providers/provider-option.ts apps/desktop/src/renderer/src/features/providers/CapabilityProfileSelect.tsx apps/desktop/test/capability-profile-select.test.tsx
  git commit -m "feat: group manual model choices by provider"
  ```

### Task 2: Add safe selected-Skill request and session contracts

**Files:**
- Modify: `packages/agent-contracts/src/session.ts`
- Modify: `packages/agent-contracts/src/index.ts`
- Modify: `packages/contracts/src/agent.ts`
- Test: `packages/agent-contracts/test/agent-session.test.ts`
- Test: `packages/contracts/test/agent.test.ts`

**Interfaces:**
- Consumes: `agentSkillReferenceSchema`, `MAX_AGENT_SKILLS`, `agentGoalRequestSchema`, and the existing safe snapshot/unique-reference helpers.
- Produces: exported `AgentSkillReferenceV1 = z.infer<typeof agentSkillReferenceSchema>`, optional `selected_skills: readonly AgentSkillReferenceV1[]` on `AgentGoalRequestV1`, and optional safe `selected_skills` on `AgentSessionViewV1`.

- [ ] **Step 1: Write failing contract tests for exact Skill references**

  Verify an accepted request/session value round-trips:

  ```ts
  const selectedSkills = [
    { id: "brand-tone", version: "1.2.0" },
    { id: "shot-rhythm", version: "2.0.0" },
  ] as const;
  expect(agentGoalRequestSchema.parse({ ...validGoal, selected_skills: selectedSkills }))
    .toMatchObject({ selected_skills: selectedSkills });
  expect(agentSessionViewSchema.parse({ ...sessionView, selected_skills: selectedSkills }))
    .toMatchObject({ selected_skills: selectedSkills });
  ```

  Also reject duplicate `id@version`, 65 references, unsafe IDs/versions, extra reference fields, and any session field containing Skill instructions or paths.

- [ ] **Step 2: Run contract tests and confirm strict schemas reject the new field**

  Run: `pnpm exec vitest run packages/agent-contracts/test/agent-session.test.ts packages/contracts/test/agent.test.ts`

  Expected: FAIL because both strict schemas currently reject `selected_skills`.

- [ ] **Step 3: Extend request and public-view schemas without widening sensitive data**

  Add the optional field to the goal schema using the existing exact Skill reference schema, `.max(MAX_AGENT_SKILLS)`, and the repository's unique-reference issue helper. Export `AgentSkillReferenceV1` from `session.ts` and the package index. Add the same bounded reference array to `agentSessionViewSchema`; do not expose manifests, instructions, registry paths, or records.

- [ ] **Step 4: Run focused contract tests and package typechecks**

  Run: `pnpm exec vitest run packages/agent-contracts/test/agent-session.test.ts packages/contracts/test/agent.test.ts`

  Run: `pnpm --filter @onepix/agent-contracts typecheck`

  Run: `pnpm --filter @onepix/contracts typecheck`

  Expected: PASS.

- [ ] **Step 5: Commit the contract increment**

  ```bash
  git add packages/agent-contracts/src/session.ts packages/agent-contracts/src/index.ts packages/contracts/src/agent.ts packages/agent-contracts/test/agent-session.test.ts packages/contracts/test/agent.test.ts
  git commit -m "feat: carry selected skills in agent requests"
  ```

### Task 3: Persist and deterministically resolve requested Skills

**Files:**
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Test: `apps/desktop/test/utility/agent-service.test.ts`

**Interfaces:**
- Consumes: `InternalAgentGoalRequestV1.selected_skills`, `MAX_AGENT_SKILLS`, existing `skillsForGoal()`, and `ContextAssembler.assemble({ selected_skills })`.
- Produces: `selectedSkillsForGoal(goal, pipelineId): readonly AgentSkillReferenceV1[]`; `projectAgentSessionView()` projects `session.goal.selected_skills` into the safe renderer view.

- [ ] **Step 1: Write failing Utility tests for union, order, dedupe, limits, and recovery**

  Add tests proving:

  - required-only standard requests still assemble `script-to-video@skill_set_version` then `batch@skill_set_version`;
  - additional references are sorted by `id@version` regardless of click order;
  - an additional reference identical to a required reference appears once, with required order winning;
  - combined count above `MAX_AGENT_SKILLS` fails before context assembly;
  - a stored session projects exactly the requested additional references to `AgentSessionViewV1`.

  ```ts
  expect(assemblyInputs[0]?.selected_skills).toEqual([
    { id: "script-to-video", version: "1.0.0" },
    { id: "batch", version: "1.0.0" },
    { id: "brand-tone", version: "1.2.0" },
    { id: "shot-rhythm", version: "2.0.0" },
  ]);
  ```

- [ ] **Step 2: Run focused Utility tests and confirm additional Skills are ignored**

  Run: `pnpm exec vitest run apps/desktop/test/utility/agent-service.test.ts`

  Expected: FAIL because preparation currently builds only pipeline-required IDs and the view omits requested references.

- [ ] **Step 3: Implement the exact stable union and safe projection**

  Build required references first from `skillsForGoal(goal, pipelineId)` and `goal.skill_set_version`. Sort copied additional references by `${id}@${version}`, append unseen identities, and enforce the combined cap before calling `context.assemble`. Add only `session.goal.selected_skills` to the public projection.

  ```ts
  function selectedSkillsForGoal(
    goal: InternalAgentGoalRequestV1,
    pipelineId: string,
  ): readonly AgentSkillReferenceV1[] {
    const required = skillsForGoal(goal, pipelineId).map((id) => ({
      id,
      version: goal.skill_set_version,
    }));
    const additional = [...(goal.selected_skills ?? [])]
      .sort((left, right) => `${left.id}@${left.version}`.localeCompare(`${right.id}@${right.version}`));
    // Append only unseen exact identities and reject a combined set over MAX_AGENT_SKILLS.
  }
  ```

  Leave exact active-version resolution to the existing `ContextAssembler` and its safe error mapping.

- [ ] **Step 4: Run Utility, context assembler, and recovery tests**

  Run: `pnpm exec vitest run apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-recovery.test.ts packages/agent-planning/test/context-assembler.test.ts`

  Expected: PASS.

- [ ] **Step 5: Commit the Utility increment**

  ```bash
  git add apps/desktop/src/utility/agent/service.ts apps/desktop/test/utility/agent-service.test.ts
  git commit -m "feat: resolve additional agent skills"
  ```

### Task 4: Rebuild Agent model settings as a task-style collapsible panel

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentModelSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/agent-model-settings.test.tsx`
- Test: `apps/desktop/test/renderer-app.test.tsx`

**Interfaces:**
- Consumes: `buildAgentModelOptionGroups()`, `findAgentModelCatalogEntry()`, and configured defaults from `AgentAvailabilityV1`.
- Produces: exported effective-selection helpers used by validation and summary chips; an accessible button-controlled model settings panel matching the task-settings structure.

- [ ] **Step 1: Write failing model-settings behavior and structure tests**

  Assert:

  - the summary is a real button with `aria-expanded`/`aria-controls`;
  - collapsed chips show every available effective capability selection as `capability · provider group · model`;
  - a configured default makes its real grouped `<option>` selected and no synthetic “Settings default” option exists;
  - choosing that fallback clears a redundant override;
  - no-default planning exposes one empty option and an error;
  - unavailable explicit overrides remain disabled/recoverable and keep validation false;
  - expanded fields use the shared settings surface plus the model-specific responsive grid.

- [ ] **Step 2: Run focused component tests and confirm native-details/default duplication failures**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-model-settings.test.tsx`

  Expected: FAIL on summary structure, chips, and fallback option semantics.

- [ ] **Step 3: Implement controlled expansion and effective real-option selection**

  Track `open` with `useState(false)`. For each field compute `effective = explicit ?? fallback`, set the select value to `encodeAgentModelSelection(effective)`, and when a chosen value matches the valid fallback call `updateModelOverrides(..., undefined, ...)`. Add only an empty placeholder when no usable fallback exists. Derive chips from catalog entries and alias-first Agent group labels.

- [ ] **Step 4: Consolidate shared task/model settings CSS**

  Add shared `.collapsible-settings`, `__summary`, `__heading`, `__chips`, `__chevron`, and `__panel` rules; apply them alongside existing task/model-specific classes so Task settings retain behavior. Use `repeat(auto-fit, minmax(min(260px, 100%), 1fr))` for the model grid, one column under 639px, and one-line clipped summary chips.

- [ ] **Step 5: Run focused tests and renderer CSS assertions**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-model-settings.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer-app.test.tsx`

  Expected: PASS.

- [ ] **Step 6: Commit the Agent model-settings increment**

  ```bash
  git add apps/desktop/src/renderer/src/features/tasks/AgentModelSettings.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/agent-model-settings.test.tsx apps/desktop/test/renderer-app.test.tsx
  git commit -m "feat: align agent model settings surface"
  ```

### Task 5: Add the closed-API Agent Skill picker

**Files:**
- Create: `apps/desktop/src/renderer/src/features/tasks/AgentSkillPicker.tsx`
- Create: `apps/desktop/test/renderer/agent-skill-picker.test.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`

**Interfaces:**
- Consumes: `OnePixApi["library"]`, `RendererLibrarySummaryV1`, and `AgentSkillReferenceV1`.
- Produces: `AgentSkillPicker({ disabled, libraryApi, onChange, selected }): React.JSX.Element` and `selectedSkillsAvailable: boolean` (either via callback or exported helper) for Create-button validation.

- [ ] **Step 1: Write failing picker tests for loading, filtering, selection, and recovery**

  Mock `libraryApi.list` and assert it is called only when the inline picker opens with:

  ```ts
  { kind: "skill", limit: 100, offset: 0, status: "active" }
  ```

  Verify active exact-version skills render as checkboxes; malformed/non-skill/inactive/versionless summaries are ignored; multi-select emits exact references; selected tags remain after close/reopen; each tag has an accessible remove button; an unavailable selected reference stays visible, is removable, reports invalid selection, and localized retry/empty/error states never expose thrown exception text.

- [ ] **Step 2: Run the new test and confirm the component is absent**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-skill-picker.test.tsx`

  Expected: FAIL to resolve `AgentSkillPicker`.

- [ ] **Step 3: Implement a focused non-modal picker**

  Use an adjacent Add Skill button and inline panel. Load at most one 100-item page, validate selectable summaries locally, sort by display name then `id@version`, and store only exact refs in the parent. Cache the successfully loaded page for the current mount; retry replaces it. Disable checkboxes and remove buttons while the Agent request is busy/reviewing.

- [ ] **Step 4: Add localized copy and responsive styles**

  Add complete English and Chinese keys for Add Skill, picker group, loading, empty, failure, retry, unavailable, and remove labels. Style the panel/tags/checkbox rows within the composer width, with focus-visible treatment and single-column containment on narrow screens.

- [ ] **Step 5: Run picker tests and desktop typecheck**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-skill-picker.test.tsx`

  Run: `pnpm --filter @onepix/desktop typecheck`

  Expected: PASS.

- [ ] **Step 6: Commit the Skill-picker increment**

  ```bash
  git add apps/desktop/src/renderer/src/features/tasks/AgentSkillPicker.tsx apps/desktop/test/renderer/agent-skill-picker.test.tsx apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/src/renderer/src/app.css
  git commit -m "feat: add agent skill picker"
  ```

### Task 6: Wire Skills and settings into the full-width Agent composer

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`
- Test: `apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx`
- Test: `apps/desktop/test/renderer/new-task-workspace.test.tsx`

**Interfaces:**
- Consumes: `OnePixApi["library"]`, `AgentSkillPicker`, `AgentGoalRequestV1.selected_skills`, and `AgentSessionViewV1.selected_skills`.
- Produces: `AgentPlanningWorkspace` accepts `libraryApi: OnePixApi["library"]`; its request includes selected exact refs and its Create validity includes picker availability.

- [ ] **Step 1: Write failing workspace tests for the approved composition**

  Assert the DOM order inside `.agent-composer` is Task settings, managed tools when available, goal, adjacent Add context/Add Skill actions, references/picker, Model settings, status/actions. Assert settings are no longer a sibling above the composer; welcome text and all three suggestion buttons are absent; conversation is absent before submission but submitted goal and real plan review remain after planning.

  Add request/recovery tests:

  ```ts
  expect(harness.agent.plan).toHaveBeenCalledWith(expect.objectContaining({
    request: expect.objectContaining({
      selected_skills: [{ id: "brand-tone", version: "1.2.0" }],
    }),
  }));
  ```

  Initialize selection once from a recovered session and prove later session emissions do not overwrite user edits during the mount. Prove unavailable restored refs disable Create until removed.

- [ ] **Step 2: Run focused workspace tests and confirm current placement/welcome/request failures**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx`

  Expected: FAIL because settings are outside the composer, no library API is wired, selected refs are absent, and synthetic content still renders.

- [ ] **Step 3: Wire the library API and selected Skill lifecycle**

  Pass `api.library` from `TaskWorkspace` to `AgentPlanningWorkspace`. Track exact selected refs locally, restore once per loaded session ID from `session.selected_skills`, serialize non-empty refs as `selected_skills`, and include selection availability in `canCreate`. Do not add record mutation methods or direct IPC.

- [ ] **Step 4: Reorder and simplify Agent content**

  Move `{settings}` to the first child of `.agent-composer`; add `AgentSkillPicker` immediately after the Add context button; remove suggestion state/callback/markup and synthetic welcome message; render `.agent-conversation` only when `submittedGoal !== undefined || showReview`.

- [ ] **Step 5: Make the Agent surface fill the workbench width**

  Remove fixed `max-width: 920px` from `.agent-planning-workspace` and `max-width: 720px` from `.agent-composer`; set `width: 100%`, `min-width: 0`, and preserve narrow viewport containment. Ensure Task/Model panels and toolbar actions do not create horizontal overflow.

- [ ] **Step 6: Run focused renderer tests and typecheck**

  Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-skill-picker.test.tsx apps/desktop/test/renderer/agent-model-settings.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/capability-profile-select.test.tsx`

  Run: `pnpm --filter @onepix/desktop typecheck`

  Expected: PASS.

- [ ] **Step 7: Commit the composer integration**

  ```bash
  git add apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx
  git commit -m "feat: focus the agent task composer"
  ```

### Task 7: Verify real renderer/Electron behavior and all release gates

**Files:**
- Modify when required by failing coverage: `tests/e2e/agent-creation.electron.spec.ts`
- Modify when required by failing coverage: `apps/desktop/test/renderer-layout-runtime.test.ts`
- Test: all changed package and gate suites listed below.

**Interfaces:**
- Consumes: completed Manual selector, Agent composer, Skill contracts, picker, and Utility preparation behavior.
- Produces: end-to-end evidence that the integrated UI is accessible, contained, deterministic, packaged, and compatible.

- [ ] **Step 1: Add or update failing Electron/layout assertions**

  Cover a wide viewport where `.agent-planning-workspace` and `.agent-composer` match the workbench content width, task/model settings are ordered and toggle correctly, grouped selects use alias/provider headings without duplicate defaults, Add Skill follows Add context, selected tags survive picker close, and no welcome/suggestion UI exists. Cover a narrow viewport where composer/panels/tags/selects stay within the viewport.

- [ ] **Step 2: Run the targeted Electron spec and confirm old geometry/content fails**

  Run: `pnpm exec playwright test tests/e2e/agent-creation.electron.spec.ts`

  Expected before the final test adjustment/implementation: at least one assertion fails on the old fixed-width or missing Skill behavior; after Tasks 1–6 it must pass.

- [ ] **Step 3: Run the complete focused regression matrix**

  Run: `pnpm exec vitest run apps/desktop/test/capability-profile-select.test.tsx apps/desktop/test/renderer/agent-skill-picker.test.tsx apps/desktop/test/renderer/agent-model-settings.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-recovery.test.ts packages/agent-contracts/test/agent-session.test.ts packages/contracts/test/agent.test.ts packages/agent-planning/test/context-assembler.test.ts`

  Expected: PASS with no unhandled rejections or skipped new cases.

- [ ] **Step 4: Run repository typecheck and required product gates**

  Run each command independently and inspect its exit code/output:

  ```bash
  pnpm typecheck
  pnpm agent-creation:gate
  pnpm provider-verification:gate
  pnpm token-plan:gate
  pnpm quality:self-contained
  ```

  Expected: all commands exit 0, including packaged/native smoke checks invoked by the gates.

- [ ] **Step 5: Review the final diff for scope, secrets, and generated artifacts**

  Run: `git status --short && git diff --check && git diff 238aa451...HEAD --stat && git diff 238aa451...HEAD`

  Confirm no credential, API key, Skill instructions, absolute user paths, test artifact, dependency output, or unrelated file is included.

- [ ] **Step 6: Commit any final test-only adjustments**

  ```bash
  git add tests/e2e/agent-creation.electron.spec.ts apps/desktop/test/renderer-layout-runtime.test.ts
  git commit -m "test: cover agent task creation interface"
  ```

  Skip this commit only when there are no remaining uncommitted test changes.

- [ ] **Step 7: Integrate the verified branch into main and push**

  Fetch `origin`, merge current `main` into `codex/agent-task-creation-interface` if it advanced, rerun the affected focused tests, then fast-forward the main checkout to the feature head. Push `main` to `origin` and verify local main, feature head, and `origin/main` resolve to the same commit. Preserve unrelated working-tree files and never use destructive reset/checkout commands.
