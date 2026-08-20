# Main UI and LLM Provider Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge the latest main workspace/UI into the current Provider/LLM branch, expose exact LLM Provider settings through the redesigned settings interface, and keep every authoritative onePix file under `~/.onepix`.

**Architecture:** Preserve both Git histories through a merge commit. Treat main as authoritative for workspace/UI structure and the current branch as authoritative for Provider V4, LLM bindings, exact profile selection, and onePix data isolation. Extend the shared layout for main's project/workspace/native-lease data, then adapt the main settings surface to the current safe provider APIs without adding a storage panel.

**Tech Stack:** TypeScript 5, Electron 43, React, Zod, Vitest, Playwright, electron-builder/NSIS, pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-08-19-main-ui-llm-provider-integration-design.md`

## Global Constraints

- Product-facing name is exactly `onePix`; the technical directory is exactly lowercase `.onepix`.
- Preserve both `origin/main` and the current Provider/LLM history through a real merge commit.
- Main owns the latest application shell, project workspace, library UI, themes, settings layout, and responsive styling.
- The current branch owns Provider V4, exact `profile_id` selection, named LLM bindings, credential placement, model refresh, and provider HTTP policy.
- Main derives the only authoritative data root from the current operating-system home directory.
- Renderer never receives an absolute data path, credential bytes, unrestricted IPC, or filesystem access.
- Add no storage/data settings panel; expose only the corresponding LLM Provider settings in the redesigned UI.
- Do not read, migrate, copy, or delete any legacy settings path or Electron `userData` application state.
- Preserve installer, upgrade, rollback, reinstall, and uninstall protection for the complete `.onepix` tree.
- Add no dependency, Python production runtime, sidecar, alternate provider SDK, or provider-specific path guess.
- Use strict RED → GREEN TDD for every behavior added after the merge is syntactically resolvable.

---

### Task 1: Merge main and establish a coherent integration baseline

**Files:**
- Merge: `origin/main`
- Resolve: `apps/desktop/src/main/index.ts`
- Resolve: `apps/desktop/src/main/ipc-handlers.ts`
- Resolve: `apps/desktop/src/preload/api.ts`
- Resolve: `apps/desktop/src/utility/index.ts`
- Resolve: `apps/desktop/src/utility/agent/service.ts`
- Resolve: `apps/desktop/src/renderer/src/features/tasks/ActionTransferForm.tsx`
- Resolve: `apps/desktop/src/renderer/src/features/tasks/AssetCreateForm.tsx`
- Resolve: `apps/desktop/src/renderer/src/features/tasks/BatchCreateForm.tsx`
- Resolve: `apps/desktop/src/renderer/src/features/tasks/DigitalHumanForm.tsx`
- Resolve: `apps/desktop/src/renderer/src/features/tasks/ImageToVideoForm.tsx`
- Resolve: `apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx`
- Resolve: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Resolve: `electron-builder.yml`
- Resolve: `electron-builder.release.yml`
- Resolve: the exact conflicted test fixtures reported by `git merge-tree`

**Interfaces:**
- Consumes the approved spec and the fetched `origin/main` at `64ccc5c8f3ce168855f397b2c465c1e04b170a70` or a later explicitly fetched main commit.
- Produces a conflict-free merge worktree containing both workspace and Provider/LLM APIs.

- [ ] **Step 1: Create an integration branch in the existing linked worktree**

Run:

```bash
git switch -c codex/main-ui-llm-provider-integration
git status --short
```

Expected: the branch is created from the reviewed current HEAD and the tracked worktree is clean.

- [ ] **Step 2: Start the history-preserving merge without committing**

Run:

```bash
git merge --no-commit --no-ff origin/main
```

Expected: Git reports the known direct conflicts; `git ls-files -u` contains only files whose behavior changed on both sides.

- [ ] **Step 3: Resolve shared contract and composition conflicts by ownership**

For `packages/contracts/src/ipc.ts`, `apps/desktop/src/preload/api.ts`, `apps/desktop/src/main/ipc-handlers.ts`, `apps/desktop/src/main/index.ts`, and `apps/desktop/src/utility/index.ts`, retain the union of:

```ts
interface OnePixApiIntegrationSurface {
  projects: Window["onePix"]["projects"];
  libraries: Window["onePix"]["libraries"];
  providers: {
    create: Window["onePix"]["providers"]["create"];
    list: Window["onePix"]["providers"]["list"];
    refreshModels: Window["onePix"]["providers"]["refreshModels"];
    remove: Window["onePix"]["providers"]["remove"];
    setCredential: Window["onePix"]["providers"]["setCredential"];
    setDefault: Window["onePix"]["providers"]["setDefault"];
    templates: Window["onePix"]["providers"]["templates"];
    test: Window["onePix"]["providers"]["test"];
    update: Window["onePix"]["providers"]["update"];
  };
  settings: Window["onePix"]["settings"];
}
```

Do not retain main's legacy provider migration, legacy credential service, or `userDataRoot/onepix` persistence. Do retain main's project services, library client, native filesystem guard, project previews, task resource usage, and publication services.

- [ ] **Step 4: Resolve task and Agent conflicts with both main workspace context and exact selections**

Each task form must keep main's project/file/resource props while continuing to construct current V2 requests with exact `profile_id`, `provider_id`, `model_id`, and optional `workflow_id`. Agent service resolution must retain main's project/library context and the current safe capability catalog plus reviewed exact plan selection.

Run after resolving the files:

```bash
rg -n "^(<<<<<<<|=======|>>>>>>>)" apps packages electron-builder.yml electron-builder.release.yml
pnpm typecheck
```

Expected: no conflict marker. Typecheck may identify semantic integration diagnostics, but it must not report unresolved imports or mixed V1/V2 public request shapes before proceeding.

- [ ] **Step 5: Resolve package configuration by combining rather than replacing policy**

Keep main's latest package inputs, native filesystem-guard resource, signing, and target changes while retaining:

```yaml
nsis:
  oneClick: false
  perMachine: false
  allowToChangeInstallationDirectory: false
  deleteAppDataOnUninstall: false
```

Do not add a custom NSIS include/script hook.

- [ ] **Step 6: Run the conflict-boundary test set**

Run:

```bash
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx
pnpm typecheck
git diff --check
```

Expected: PASS. Any failing assertion must be classified as main UI/workspace behavior, current Provider/LLM behavior, or an environment-only media prerequisite before it is changed.

- [ ] **Step 7: Commit the merge baseline**

Run:

```bash
git add -A
git diff --cached --check
git commit -m "merge: integrate main workspace and provider foundation"
```

Expected: a two-parent merge commit; no ignored process report is staged.

---

### Task 2: Extend the onePix layout for main project and library state

**Files:**
- Modify: `apps/desktop/src/shared/onepix-user-data-layout.ts`
- Modify: `apps/desktop/src/main/onepix-user-data-bootstrap.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/native-fs-guard/startup.ts`
- Modify: `apps/desktop/src/main/electron-utility-child.ts`
- Modify: `apps/desktop/src/utility/provider/workflow-catalog.ts`
- Modify: `apps/desktop/test/onepix-user-data-layout.test.ts`
- Modify: `apps/desktop/test/onepix-user-data-bootstrap.test.ts`
- Modify: `apps/desktop/test/onepix-storage-composition.test.ts`
- Modify: project, library, and native guard tests that instantiate exact roots

**Interfaces:**
- Extends `OnePixUserDataLayout` with `projectsRoot`, `workspaceRoot`, and `projectLeasesRoot`.
- Main and Utility consume only the immutable layout; no consumer recomputes `onepix` descendants.

- [ ] **Step 1: Write the merged-layout RED**

Add assertions:

```ts
expect(createOnePixUserDataLayout("/Users/alice", "posix")).toMatchObject({
  projectsRoot: "/Users/alice/.onepix/data/projects",
  workspaceRoot: "/Users/alice/.onepix/data/workspace",
  projectLeasesRoot: "/Users/alice/.onepix/data/project-leases",
});
```

Extend the real composition test to create a project, project file metadata, task workspace, managed library record, and native lease sentinel; assert every resulting path is contained below `<home>/.onepix/data` while a separate Electron profile remains unchanged.

- [ ] **Step 2: Run the tests and verify RED**

Run:

```bash
pnpm vitest run apps/desktop/test/onepix-user-data-layout.test.ts apps/desktop/test/onepix-user-data-bootstrap.test.ts apps/desktop/test/onepix-storage-composition.test.ts apps/desktop/test/project-service.test.ts apps/desktop/test/library-utility-client.test.ts apps/desktop/test/project-mutation-lease.test.ts
```

Expected: FAIL because the new roots are absent or main still composes state below Electron `userData`.

- [ ] **Step 3: Add the exact immutable descendants**

Extend the shared contract:

```ts
export interface OnePixUserDataLayout {
  readonly projectLeasesRoot: string;
  readonly projectsRoot: string;
  readonly workspaceRoot: string;
}
```

Project them only as literal `data/` descendants and include them in secure bootstrap directory creation and identity revalidation.

- [ ] **Step 4: Rewire all main-branch consumers**

Use:

```ts
const layout = await prepareOnePixUserDataLayout(app.getPath("home"));
const projects = new FsProjectRepository(layout.projectsRoot);
const projectLease = new NativeFsGuardClient({
  leaseRoot: layout.projectLeasesRoot,
  resourcesRoot,
  target: nativeFsGuardTarget(process.platform, process.arch),
});
```

Pass `layout.root` to Utility, reconstruct the validated layout there, and use its `projectsRoot`, `workspaceRoot`, `projectLeasesRoot`, `tasksRoot`, `agentRoot`, `batchesRoot`, and `mediaCacheRoot`. Remove `deriveProjectLeaseRoot(userDataRoot)` or change it to accept the exact already-validated onePix root without appending `onepix`.

- [ ] **Step 5: Add strict legacy-path scans and verify GREEN**

Run:

```bash
pnpm vitest run apps/desktop/test/onepix-user-data-layout.test.ts apps/desktop/test/onepix-user-data-bootstrap.test.ts apps/desktop/test/onepix-storage-composition.test.ts apps/desktop/test/project-service.test.ts apps/desktop/test/library-utility-client.test.ts apps/desktop/test/project-mutation-lease.test.ts
pnpm typecheck
rg -n 'app\.getPath\("userData"\)|userDataRoot|join\([^\n]*"onepix"|provider-credentials\.bin|migrateLegacyProviderSettings' apps/desktop/src
```

Expected: tests/typecheck PASS; the production scan has no authoritative application-state match. Framework-only Electron calls must be individually justified and must not be used for persistence.

- [ ] **Step 6: Commit the unified main data layout**

```bash
git add apps/desktop/src/shared apps/desktop/src/main apps/desktop/src/utility apps/desktop/src/native-fs-guard apps/desktop/test
git diff --cached --check
git commit -m "feat: store workspace state under onePix home"
```

Inspect the staged list and exclude unrelated merge artifacts.

---

### Task 3: Preserve strict settings and Provider V4 transactions

**Files:**
- Modify: `apps/desktop/src/main/atomic-file-adapter.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/main/provider-settings-catalog.ts`
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/src/main/provider-configuration-coordinator.ts`
- Modify: `apps/desktop/src/main/provider-credential-service.ts`
- Delete if reintroduced: `apps/desktop/src/main/provider-settings-migration.ts`
- Modify: `apps/desktop/src/main/settings-service.ts`
- Modify: corresponding service and coordinator tests

**Interfaces:**
- Preserves the current strict V4 catalog and atomic prepare → Utility prepare → persist → activate transaction.
- Uses `config/settings.json`, `config/providers.json`, `config/credentials.bin`, and `config/backups/*` only.

- [ ] **Step 1: Write the strict-current regression RED**

Add a main-settings integration test that places sentinel legacy files in Electron `userData`, starts real settings/provider services over `~/.onepix/config`, updates theme/language plus one LLM profile, and asserts:

```ts
expect(await readFile(layout.settingsFile, "utf8")).toContain("theme");
expect(await readFile(layout.providersFile, "utf8")).toContain(profileId);
expect(await readFile(legacyProvidersFile, "utf8")).toBe("legacy-sentinel");
expect(legacyReadCalls).toBe(0);
```

Also assert current invalid bytes cause zero writes and remain byte-identical.

- [ ] **Step 2: Run RED**

```bash
pnpm vitest run apps/desktop/test/no-legacy-settings-storage.test.ts apps/desktop/test/settings-service.test.ts apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts
```

Expected: FAIL wherever the main merge reintroduced migration, legacy credentials, startup rewriting, or non-atomic provider mutation.

- [ ] **Step 3: Restore the strict current services**

Use exclusive initialization for absent files, no startup rewrite, no V1–V3 public creation schema, encrypted credential storage without a previous-value backup, and a previous-valid backup only for settings/provider JSON. Preserve main's theme/language values as strict ordinary settings keys rather than creating a second store.

- [ ] **Step 4: Verify transaction rollback and exact identity**

Add or retain tests for Utility rejection, forged candidate snapshot, persistence failure, activation failure, restart recovery, same-provider/model profiles with distinct IDs, and credential-purpose binding. Run:

```bash
pnpm vitest run apps/desktop/test/settings-service.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/no-legacy-settings-storage.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit strict merged settings**

```bash
git add apps/desktop/src/main apps/desktop/test
git diff --cached --check
git commit -m "fix: retain atomic provider settings on main"
```

---

### Task 4: Adapt LLM Provider controls to the redesigned settings UI

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderAddForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderEditableFields.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/provider-form-state.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/test/provider-settings.test.tsx`
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Modify: `apps/desktop/test/renderer-localization.test.tsx`

**Interfaces:**
- Consumes the safe current `providers.templates/list/create/update/remove/setCredential/setDefault/test/refreshModels` Preload methods.
- Produces LLM configuration inside main's current settings visual language, with no storage/data panel.

- [ ] **Step 1: Write UI RED tests against the main settings shell**

Assert:

```ts
expect(screen.getByRole("option", { name: /OpenAI/ })).toBeVisible();
expect(screen.getByRole("option", { name: /Ollama/ })).toBeVisible();
expect(screen.queryByText(/storage|\.onepix|clear cache/i)).toBeNull();
```

Cover named and custom LLM creation, alias-first labels, required/optional/no-auth credential states, template-declared endpoint fields, exact model refresh, enabled/disabled transitions, removal, two aliases on the same provider/model, stale profile/catalog handling, and secret/path-safe errors.

- [ ] **Step 2: Run UI RED**

```bash
pnpm vitest run apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx
```

Expected: FAIL because main's settings component understands the older profile surface or because the merge retained the old visual wrapper/cache panel.

- [ ] **Step 3: Use main's shell and current template-driven form logic**

Keep main's `settings-band settings-surface`, theme, language, update, responsive rows, icons, focus, and status patterns. Compose only:

```tsx
<ThemePreference />
<LanguagePreference />
<UpdateStatus api={api.updates} />
<ProviderSettings
  api={api}
  onWorkflowCatalogChanged={onWorkflowCatalogChanged}
/>
```

Do not render `CacheSettings` or a storage-location component.

Use template metadata instead of provider-name conditionals to render editable enum/string/boolean/secret fields. Identify LLM templates by their reviewed adapter/template contract, not a display-name substring.

- [ ] **Step 4: Preserve model refresh semantics**

For a refreshable LLM profile, call only:

```ts
const refreshed = await api.providers.refreshModels(profile.profile_id);
```

Render the returned safe model descriptors read-only. Keep the current exact selection if present; do not auto-select a first model after user interaction; disable refresh for disabled profiles and bindings with no models route. Never submit raw model catalogs from Renderer.

- [ ] **Step 5: Verify styling, localization, and responsive behavior**

Add exact English and Chinese keys for LLM profile actions and sanitized states. Assert no horizontal overflow at the main layout mobile breakpoint and full keyboard operation for add, expand, save, refresh, validate, enable, and remove.

Run:

```bash
pnpm vitest run apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx apps/desktop/test/renderer-layout.electron.spec.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit the UI adaptation**

```bash
git add apps/desktop/src/renderer apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx apps/desktop/test/renderer-layout.electron.spec.ts
git diff --cached --check
git commit -m "feat: adapt llm providers to main settings ui"
```

---

### Task 5: Reconcile task creation and Agent execution with the main workspace

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/tasks/NewTaskWorkspace.tsx`
- Modify: all six direct task forms and request builders
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanReview.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Modify: `apps/desktop/src/utility/agent/execution-start-port.ts`
- Modify: `apps/desktop/src/utility/agent/runtime-factory.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: affected Renderer, Agent, application, and pipeline tests

**Interfaces:**
- Combines main's project/task-file context with current exact Provider V2 request schemas.
- Preserves reviewed Agent capability-catalog membership at approval and execution time.

- [ ] **Step 1: Write merged-workspace request RED tests**

For Quick, Batch, Digital Human, Asset, Image-to-Video, Action Transfer, and Agent, render through `NewTaskWorkspace` with a project/file context and two same-provider/model profiles. Assert the dispatched request preserves project/file references plus the exact selected `profile_id` tuple and rejects a stale profile before any task start.

- [ ] **Step 2: Run RED**

```bash
pnpm vitest run apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/utility/agent-service.test.ts
```

Expected: FAIL on missing project context, downgraded V1 requests, lost profile identity, or main/feature API mismatch.

- [ ] **Step 3: Reconcile forms and builders**

Keep the main workspace's resource/project controls and current strict V2 builder validation. Shared profile selectors key on:

```ts
JSON.stringify([
  selection.profile_id,
  selection.provider_id,
  selection.model_id,
  selection.workflow_id ?? null,
]);
```

Refresh preserves an exact key only; disappearance clears it and disables submit. No provider/default/first-entry fallback is permitted after user interaction.

- [ ] **Step 4: Reconcile Agent catalog drift checks**

Keep main's project/library context in the Agent prompt digest and the current safe capability catalog. Both Renderer and Utility approval paths must reject a reviewed selection missing from current availability with zero coordinator start calls.

- [ ] **Step 5: Verify affected task and Agent matrices**

```bash
pnpm vitest run apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer/agent-planning-workspace.test.tsx apps/desktop/test/utility/agent-service.test.ts packages/agent-contracts/test packages/agent-planning/test packages/application/test packages/pipelines/test
pnpm typecheck
```

Expected: PASS except a separately proven FFmpeg inventory setup prerequisite; no task assertion may be weakened.

- [ ] **Step 6: Commit merged task execution**

```bash
git add apps/desktop/src/renderer/src/features/tasks apps/desktop/src/utility/agent apps/desktop/test packages/agent-contracts packages/agent-planning packages/application packages/pipelines
git diff --cached --check
git commit -m "fix: retain exact providers in main workspace tasks"
```

---

### Task 6: Update Electron isolation and LLM Provider E2E

**Files:**
- Modify or recreate: `tests/e2e/fixtures/onepix-home-electron-main.cjs`
- Modify: `tests/e2e/support/onepix-electron-launch.ts`
- Modify: `tests/e2e/user-data-isolation.electron.spec.ts`
- Modify: `tests/e2e/provider-settings.electron.spec.ts`
- Modify: `tests/e2e/project-workspace.electron.spec.ts`
- Modify: affected E2E fixture Main/Preload files

**Interfaces:**
- Uses a test-only pre-import Electron wrapper to override `home` and framework `userData` independently.
- Observes only safe profile/project/settings identities and protected-tree manifests.

- [ ] **Step 1: Write the merged E2E RED**

The test must:

1. launch the real latest-main Desktop with separate home and Electron profile roots;
2. set theme/language, create a project, and create two named LLM profiles sharing provider/model but using distinct aliases/profile IDs;
3. select one exact LLM profile in a task start diagnostic;
4. close the app and snapshot the complete `.onepix` tree;
5. delete only Electron `userData`;
6. relaunch with the same home and a fresh Electron profile;
7. verify theme/language, project ID, both LLM profile IDs/aliases, and exact selected identity;
8. verify the protected manifest is unchanged and no onePix files exist in either Electron profile.

- [ ] **Step 2: Run and observe RED**

```bash
pnpm build
pnpm exec playwright test tests/e2e/user-data-isolation.electron.spec.ts tests/e2e/provider-settings.electron.spec.ts tests/e2e/project-workspace.electron.spec.ts --workers=1
```

Expected: FAIL on the stale wrapper/UI locators or any remaining `userData` persistence.

- [ ] **Step 3: Adapt only test-owned launch fixtures**

Set `app.setPath("home", validatedHome)` and `app.setPath("userData", validatedProfile)` before dynamically importing the built Main. Do not introduce a production environment override. Update locators to the main UI's current accessible labels instead of CSS implementation details where possible.

- [ ] **Step 4: Verify E2E GREEN**

Run the same three-file command. Expected: PASS with zero external connections. Media-terminal failures may be classified only after exact task-start/provider evidence has passed and the FFmpeg inventory command independently proves the environment prerequisite.

- [ ] **Step 5: Commit E2E integration**

```bash
git add tests/e2e apps/desktop/test/fixtures
git diff --cached --check
git commit -m "test: verify llm settings across main profile restart"
```

---

### Task 7: Revalidate installer and release boundaries after the main merge

**Files:**
- Modify only if required: `electron-builder.yml`
- Modify only if required: `electron-builder.release.yml`
- Modify: `scripts/run-release-hardening-production-scan.mjs`
- Modify: `scripts/quality/release-hardening/lifecycle.mjs`
- Modify: release-hardening contracts/integration tests

**Interfaces:**
- Retains main's package/native guard inputs and current `.onepix` protected-tree policy.

- [ ] **Step 1: Write package-policy RED for merged main resources**

Assert the effective base/release configs contain the latest main `extraResources` plus the exact four-key NSIS policy, no custom hook, and no `.onepix` target. Extend lifecycle fixture data to include project/workspace/library records and verify they remain byte-identical through every phase.

- [ ] **Step 2: Run RED**

```bash
pnpm vitest run tests/contract/package-config.test.ts tests/contract/release-hardening-package-config.test.ts tests/contract/release-hardening-production-scan.test.ts tests/contract/release-hardening-protected-user-data.test.ts tests/integration/release-hardening-lifecycle-current.test.ts
```

Expected: FAIL only if the merge lost package inputs or protection policy.

- [ ] **Step 3: Apply the minimal package/lifecycle correction**

Keep the exact main package list, fixed NSIS policy, strict installer-hook scan, and pre-repair protected-tree comparison. Do not add a storage UI, migration, or cleanup on uninstall.

- [ ] **Step 4: Verify release boundaries**

```bash
pnpm vitest run tests/contract/package-config.test.ts tests/contract/release-hardening-package-config.test.ts tests/contract/release-hardening-production-scan.test.ts tests/contract/release-hardening-protected-user-data.test.ts tests/integration/release-hardening-lifecycle-current.test.ts
pnpm release-hardening:workflow:check
pnpm typecheck
```

Expected: PASS. Record an absent platform FFmpeg/package inventory as an environment-only package prerequisite without weakening source/config policy.

- [ ] **Step 5: Commit package reconciliation**

```bash
git add electron-builder.yml electron-builder.release.yml scripts/quality/release-hardening tests/contract tests/integration
git diff --cached --check
git commit -m "fix: preserve onePix data in merged packages"
```

---

### Task 8: Run full gates, audit, review, and finish

**Files:**
- Create ignored local report: `.superpowers/sdd/2026-08-19-main-ui-llm-provider-integration/task-8-report.md`
- Modify only files required by reproduced Critical or Important findings.

**Interfaces:**
- Produces final evidence and a clean reviewed branch; adds no new runtime API.

- [ ] **Step 1: Run focused integration gates**

```bash
pnpm vitest run apps/desktop/test/onepix-user-data-layout.test.ts apps/desktop/test/onepix-user-data-bootstrap.test.ts apps/desktop/test/onepix-storage-composition.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/utility/agent-service.test.ts tests/contract/release-hardening-production-scan.test.ts tests/integration/release-hardening-lifecycle-current.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 2: Run broad repository gates**

```bash
pnpm test:provider-core
pnpm test:desktop-workflows:coverage
pnpm quality:self-contained -- --enforce
pnpm build
pnpm exec playwright test tests/e2e/user-data-isolation.electron.spec.ts tests/e2e/provider-settings.electron.spec.ts tests/e2e/project-workspace.electron.spec.ts --workers=1
git diff --check
```

Expected: PASS except a separately proven platform FFmpeg inventory prerequisite. Loopback tests may use only `127.0.0.1`; external connections remain zero.

- [ ] **Step 3: Audit exact security and scope boundaries**

```bash
rg -n 'migrateLegacyProviderSettings|readLegacyProviderSettings|provider-settings-migration|provider-credentials\.bin|userDataRoot|join\([^\n]*"onepix"' apps/desktop/src
rg -n '["'"']\.onePix|["'"']\.ONEPIX' apps/desktop/src scripts electron-builder.yml electron-builder.release.yml
git diff --name-only $(git merge-base HEAD origin/main)..HEAD -- package.json pnpm-lock.yaml pnpm-workspace.yaml
git log --merges --oneline origin/main..HEAD
```

Expected: no legacy storage or alternate-case root; no unplanned dependency/workspace change; exactly one integration merge commit with both histories.

- [ ] **Step 4: Perform scoped review and fix findings with TDD**

Review the complete merge diff against the approved spec. For every Critical or Important finding, add a focused failing regression, observe RED, apply the smallest correction, rerun GREEN, and repeat the affected broad gate. Stop expanding Minor findings once the approved behavior is safe.

- [ ] **Step 5: Write the ignored report and make any final review commit**

Record merge parents, exact commands/counts, environment-only blockers, audits, and the final Critical/Important verdict. Do not stage the report. If review fixes exist:

```bash
git add <exact reviewed files>
git diff --cached --check
git commit -m "fix: close main llm integration review gaps"
```

- [ ] **Step 6: Verify final repository state**

```bash
git status --short
git show --check --oneline HEAD
git log --merges --oneline origin/main..HEAD
```

Expected: no tracked worktree changes; current HEAD passes `git show --check`; the integration merge remains in ancestry.

