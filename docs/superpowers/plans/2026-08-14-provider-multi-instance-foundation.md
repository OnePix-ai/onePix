# Provider Multi-Instance Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `profile_id` the exact provider-instance identity across settings, Registry resolution, task creation, persistence, recovery, and every provider-selecting UI while preserving existing provider behavior.

**Architecture:** Add repository-owned provider templates, version-4 safe profiles with a separate alias, and profile-scoped runtime catalog entries. Main owns template instantiation and atomic settings mutations; Utility builds immutable profile registrations; every new task stores an exact `profile_id + provider_id + model_id` selection while a bounded recovery adapter resolves old selections only when unique.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod 4, Vitest 4, React 19, Electron, Playwright, Node.js ESM, repository-owned JSON task artifacts.

## Global Constraints

- Product-facing spelling remains exactly `onePix`; do not introduce alternate spellings.
- Do not import, read, invoke, bundle, copy, or name any sibling implementation from production source, tests, fixtures, scripts, plans, or package inputs.
- Add no sidecar runtime, interpreter command, alternate-language source, vendor SDK type in public contracts, or cross-repository file dependency.
- Domain, application, Pipeline, model-port, and Agent contracts remain free of Electron, React, concrete storage, and provider SDK dependencies.
- Renderer receives no secret bytes, arbitrary IPC, raw transport controls, unrestricted filesystem APIs, or provider objects.
- JSON task artifacts remain source of truth; existing artifacts are not rewritten in place.
- Provider settings retain two-phase prepare -> persist -> activate semantics; active tasks keep their retained Registry snapshot.
- Production never silently falls back to another profile, provider, model, workflow, voice, or deterministic fixture.
- Runtime behavior is developed test-first; each task records RED, GREEN, focused verification, and a narrow commit.
- Execute this plan in the existing isolated worktree; preserve unrelated user changes.

## File Structure

New focused units:

- `packages/model-ports/src/provider/template.ts`: safe template identity and editable-field metadata contracts.
- `packages/model-ports/src/provider/catalog-entry.ts`: profile-scoped model and workflow catalog entry contracts.
- `packages/provider-adapters/src/catalog/provider-templates.ts`: immutable templates for providers already present in onePix.
- `packages/provider-adapters/src/catalog/profile-template.ts`: template/profile invariant checking and deterministic profile construction.
- `packages/application/src/capability-compatibility.ts`: unique legacy selection resolution against one retained snapshot.
- `apps/desktop/src/main/provider-profile-mutations.ts`: create/update/default/remove commands over a complete snapshot candidate.
- `apps/desktop/src/renderer/src/features/providers/CapabilityProfileSelect.tsx`: shared exact profile/model selector.
- `apps/desktop/src/renderer/src/features/providers/provider-option.ts`: stable option keys and safe labels.
- `scripts/quality/repository/provider-expansion-boundary.mjs`: generic cross-repository and sidecar boundary scanner.

Existing large files keep their current responsibilities; new logic is extracted instead of expanding `ProviderSettings.tsx`, `provider-settings-service.ts`, or `provider/host.ts` into multi-purpose modules.

---

### Task 1: Define provider templates, aliases, and profile-scoped catalog entries

**Files:**
- Create: `packages/model-ports/src/provider/template.ts`
- Create: `packages/model-ports/src/provider/catalog-entry.ts`
- Modify: `packages/model-ports/src/provider/index.ts`
- Test: `packages/model-ports/test/provider-template-contracts.test.ts`

**Interfaces:**
- Produces `providerTemplateIdSchema`, `providerAliasSchema`, `providerTemplateSchema`, `ProviderTemplate`, `ProviderTemplateId`.
- Produces `configuredModelCatalogEntrySchema`, `configuredWorkflowCatalogEntrySchema`, `ConfiguredModelCatalogEntry`, `ConfiguredWorkflowCatalogEntry`.
- `ProviderTemplate` contains immutable `profile_defaults` plus a closed list of Renderer-safe editable-field descriptors; neither can contain credentials.
- Alias canonical comparison uses `normalizeProviderAlias(value): string` and never changes the stored display form except trimming and whitespace collapse.

- [ ] **Step 1: Write failing contract tests**

```ts
it("normalizes aliases without merging different provider types", () => {
  expect(normalizeProviderAlias("  Production\u3000API  ")).toBe("production api");
  expect(providerAliasSchema.parse("  Production\u3000API  ")).toBe("Production API");
});

it("requires profile identity on configured model and workflow entries", () => {
  expect(configuredModelCatalogEntrySchema.parse({
    alias: "Production",
    model: textModel,
    profile_id: PROFILE_A,
  }).profile_id).toBe(PROFILE_A);
  expect(() => configuredModelCatalogEntrySchema.parse({ alias: "Production", model: textModel }))
    .toThrow();
});
```

- [ ] **Step 2: Run the focused tests and capture RED**

Run: `pnpm vitest run packages/model-ports/test/provider-template-contracts.test.ts`

Expected: FAIL because the template and configured-catalog modules do not exist.

- [ ] **Step 3: Implement the strict contracts**

```ts
export const providerTemplateIdSchema = z.string()
  .regex(/^[a-z][a-z0-9.-]{0,63}$/u);

export const providerAliasSchema = z.string().transform((value, context) => {
  const alias = value.trim().replace(/[\p{White_Space}]+/gu, " ");
  if ([...alias].length < 1 || [...alias].length > 64 || /[\p{Cc}\p{Cf}]/gu.test(alias)) {
    context.addIssue({ code: "custom", message: "Provider alias is invalid" });
    return z.NEVER;
  }
  return alias;
});

export function normalizeProviderAlias(value: string): string {
  return providerAliasSchema.parse(value).normalize("NFKC").toLowerCase();
}

export const configuredModelCatalogEntrySchema = z.object({
  alias: providerAliasSchema,
  model: modelDescriptorSchema,
  profile_id: providerProfileIdSchema,
}).strict();

export const providerTemplateSchema = z.object({
  capabilities: z.array(providerCapabilitySchema).min(1),
  display_name: z.string().min(1).max(128),
  editable_fields: z.array(providerEditableFieldSchema),
  profile_defaults: providerTemplateProfileDefaultsSchema,
  provider_id: providerIdSchema,
  template_id: providerTemplateIdSchema,
  template_version: z.number().int().positive(),
}).strict();
```

Define template editable fields as a closed discriminated union of `origin`,
`model-id`, `boolean`, `integer`, `single-line`, and `enum`; field names must be
safe identifiers and templates must contain unique field names and capabilities.

- [ ] **Step 4: Run focused tests and typecheck the package**

Run: `pnpm vitest run packages/model-ports/test/provider-template-contracts.test.ts packages/model-ports/test/provider-contracts.test.ts`

Expected: PASS.

Run: `pnpm typecheck`

Expected: PASS.

- [ ] **Step 5: Commit the contract unit**

```bash
git add packages/model-ports/src/provider packages/model-ports/test/provider-template-contracts.test.ts
git commit -m "feat: define provider template contracts"
```

---

## Approved atomic exact-identity checkpoint (Tasks 2–4)

Tasks 2–4 form one compatibility checkpoint. Their intermediate commits are
reviewable implementation units, but the repository is not release-ready until
Task 4 passes its focused tests and root typecheck. This ordering prevents the
shared capability schema from silently redefining historical V1 task JSON.

- Task 2 adds a transitional exact selection contract and snapshot V4 without
  changing the existing public `capabilitySelectionSchema` used by V1 artifacts.
- Task 3 supplies the production migration catalog and injects it in Main before
  any production read migrates V1–V3 settings; new installs start at empty V4.
- Task 4 profile-scopes Registry/runtime catalogs, promotes the exact contract to
  the public capability name, and moves frozen V1 schemas to non-root, local
  compatibility compositions. It may mechanically advance typed fixtures and
  internal callers, but it must not rewrite stored task JSON or implement the V2
  recovery orchestration owned by Tasks 8–9.

### Task 2: Prepare exact profile identity and provider snapshot V4 compatibility

**Files:**
- Modify: `packages/application/src/capability.ts`
- Create: `packages/application/src/capability-compatibility.ts`
- Modify: `packages/application/src/index.ts`
- Modify: `packages/domain/src/ids.ts`
- Modify: `packages/domain/src/index.ts`
- Modify: `packages/model-ports/src/provider/credential.ts`
- Modify: `packages/model-ports/src/provider/profile-id.ts`
- Modify: `packages/model-ports/src/provider/snapshot.ts`
- Modify: `packages/model-ports/src/provider/index.ts`
- Modify: `packages/provider-adapters/src/core/snapshot.ts`
- Test: `packages/application/test/capability-compatibility.test.ts`
- Test: `packages/model-ports/test/provider-contracts.test.ts`
- Test: `packages/provider-adapters/test/snapshot.test.ts`

**Interfaces:**
- Produces transitional required `ExactCapabilitySelection = { profile_id; provider_id; model_id; workflow_id? }`
  and `exactCapabilitySelectionSchema`; neither replaces the existing public
  `CapabilitySelection` during this task.
- Keeps the existing `capabilitySelectionSchema` and `CapabilitySelection`
  unchanged for historical V1 task and pipeline artifacts through Task 3.
- Produces `resolveLegacyCapabilitySelection(value, snapshot, capability): ExactCapabilitySelection`.
- Advances `ProviderConfigSnapshotBody.schema_version` from `3` to `4` and adds `template_id`, `template_version`, `alias`, and `config` to every profile.
- Produces `ProviderSnapshotMigrationCatalog` and accepts it in `migrateProviderSnapshotBody(value, catalog?)`, keeping model-ports independent of concrete adapter templates. Version 1-3 input fails with `MIGRATION_CATALOG_REQUIRED` when it is absent; already-version-4 input remains idempotently readable without it.
- Adds endpoint kind `{ kind: "local-http"; origin: string; proxy: null }`, exact loopback only.
- Adds credential kind `api-key`; placement remains selected by template/adapter code, never Renderer data.

- [ ] **Step 1: Add failing exact-selection and migration tests**

```ts
it("rejects a selection without profile_id", () => {
  expect(exactCapabilitySelectionSchema.safeParse({
    provider_id: "openai-compatible",
    model_id: "gpt-compatible",
  }).success).toBe(false);
});

it("migrates v3 aliases deterministically and injects exact defaults", () => {
  const migrated = migrateProviderSnapshotBody(v3WithTwoDifferentProviders, TEST_MIGRATION_CATALOG);
  expect(migrated.schema_version).toBe(4);
  expect(migrated.profiles.map(({ alias }) => alias)).toEqual([
    "OpenAI-compatible Text",
    "Local ComfyUI",
  ]);
  expect(migrated.defaults.text?.profile_id).toBe(TEXT_PROFILE_ID);
  expect(migrateProviderSnapshotBody(migrated)).toEqual(migrated);
});

it("fails closed when a legacy default matches two profiles", () => {
  expect(() => migrateProviderSnapshotBody(ambiguousV3Body, TEST_MIGRATION_CATALOG))
    .toThrowError(/AMBIGUOUS_LEGACY_SELECTION/u);
});
```

- [ ] **Step 2: Run the focused tests and capture RED**

Run: `pnpm vitest run packages/application/test/capability-compatibility.test.ts packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/snapshot.test.ts`

Expected: FAIL because selections lack `profile_id` and schema version 4 is absent.

- [ ] **Step 3: Implement transitional exact selection, version-4 schemas, and deterministic migration**

```ts
export const exactCapabilitySelectionSchema = z.object({
  model_id: z.string().min(1).max(128),
  profile_id: providerProfileIdSchema,
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  workflow_id: z.string().min(1).max(256).optional(),
}).strict();

export type ExactCapabilitySelection = z.infer<typeof exactCapabilitySelectionSchema>;
```

Do not change the existing public `capabilitySelectionSchema` or any V1 task or
pipeline schema in this task. New snapshot-V4 code and compatibility resolution
use only the transitional exact type. No new production emitter may start using
the legacy shape.

Because `@onepix/application` cannot depend on `@onepix/model-ports`, move
`providerProfileIdSchema` to `@onepix/domain` as the single low-level identity
contract and re-export it from the existing model-port subpath. Update imports
without creating a dependency cycle.

For migration, sort collision allocation by `profile_id`, preserve the original
profile order in the emitted snapshot, map existing adapter identities through
the injected catalog below, and choose `<display_name> <n>` using the
lowest unused ordinal. Resolve each old default by provider/model/workflow and
require exactly one enabled verified match.

```ts
export interface ProviderSnapshotMigrationCatalog {
  resolve(profile: ProviderProfileV3): Readonly<{
    display_name: string;
    template_id: ProviderTemplateId;
    template_version: number;
  }>;
}
```

- [ ] **Step 4: Verify snapshot hashing and compatibility**

Run: `pnpm vitest run packages/application/test/capability-compatibility.test.ts packages/model-ports/test/provider-contracts.test.ts packages/provider-adapters/test/snapshot.test.ts packages/persistence/test/provider-snapshot-store.test.ts`

Expected: PASS, including byte-stable repeated migration and digest verification.

Run: `pnpm typecheck`

Expected during this approved atomic checkpoint: FAIL only where current Main,
Registry, and their directly typed fixtures still construct or accept V3
profiles/snapshots. Record the complete file/error set in the Task 2 report.
There must be no local Task 2 schema/resolver type errors, and no temporary
permissive V3-or-V4 union or Main/Registry compatibility shim may be added just
to make this intermediate commit green. Task 3 closes Main/settings producers;
Task 4 closes Registry/runtime consumers and must return root typecheck to PASS.

- [ ] **Step 5: Commit the exact-identity compatibility preparation**

```bash
git add packages/domain packages/application packages/model-ports packages/provider-adapters/src/core/snapshot.ts packages/application/test packages/model-ports/test packages/provider-adapters/test/snapshot.test.ts packages/persistence/test/provider-snapshot-store.test.ts
git commit -m "feat: prepare exact provider identity schemas"
```

---

### Task 3: Add immutable templates for the providers already shipped by onePix

**Files:**
- Create: `packages/provider-adapters/src/catalog/provider-templates.ts`
- Create: `packages/provider-adapters/src/catalog/profile-template.ts`
- Create: `packages/provider-adapters/src/catalog/index.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Modify: `apps/desktop/src/main/provider-settings-catalog.ts`
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Test: `packages/provider-adapters/test/provider-template-catalog.test.ts`
- Test: `apps/desktop/test/provider-settings-catalog.test.ts`
- Test: `apps/desktop/test/provider-settings-service.test.ts`

**Interfaces:**
- Produces `listProviderTemplates(): readonly ProviderTemplate[]` sorted by `template_id`.
- Produces `providerTemplateById(templateId): ProviderTemplate`.
- Produces `providerSnapshotMigrationCatalog: ProviderSnapshotMigrationCatalog`; Main injects it into every settings-file migration.
- Produces `createProfileFromTemplate({ alias, profile_id, template_id }): SafeProviderProfileV4`.
- Produces `assertProfileMatchesTemplate(profile): SafeProviderProfileV4`.

- [ ] **Step 1: Write failing template-catalog tests**

```ts
it("lists the existing provider types without creating disabled profiles", () => {
  expect(listProviderTemplates().map(({ template_id }) => template_id)).toEqual([
    "comfyui-local", "dashscope-media", "edge-speech", "kling-video",
    "openai-compatible", "openai-image", "runninghub", "volcengine-ark-media",
  ]);
});

it("creates two independent profiles from one template", () => {
  const first = createProfileFromTemplate({ alias: "Production", profile_id: PROFILE_A, template_id: "openai-compatible" });
  const second = createProfileFromTemplate({ alias: "Staging", profile_id: PROFILE_B, template_id: "openai-compatible" });
  expect(first.provider_id).toBe(second.provider_id);
  expect(first.profile_id).not.toBe(second.profile_id);
});
```

- [ ] **Step 2: Run tests and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/provider-template-catalog.test.ts apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-service.test.ts`

Expected: FAIL because repository templates do not exist and startup still creates eight rows.

- [ ] **Step 3: Implement the frozen catalog and replace starter creation**

Use exact existing adapter identities, models, endpoints, limits, and credential
kinds as template defaults. `listProviderTemplates()` returns deep-frozen safe
metadata only. `createProfileFromTemplate()` accepts no adapter, provider,
credential placement, result-origin, or model object from the caller.

Change new-install settings to an empty version-4 profile list and empty
defaults. Migration retains all existing starter profiles as configured
profiles; it does not delete user state.

Every Main settings read that can observe schema versions 1–3 must receive
`providerSnapshotMigrationCatalog`. Absence remains a fail-closed programmer
error; do not add a permissive production fallback.

```ts
export function createProfileFromTemplate(input: CreateProfileFromTemplateInput): SafeProviderProfileV4 {
  const template = providerTemplateById(input.template_id);
  return safeProviderProfileV4Schema.parse({
    ...template.profile_defaults,
    alias: providerAliasSchema.parse(input.alias),
    config: {},
    display_name: template.display_name,
    profile_id: input.profile_id,
    provider_id: template.provider_id,
    template_id: template.template_id,
    template_version: template.template_version,
  });
}
```

- [ ] **Step 4: Verify template/profile invariants and startup idempotence**

Run: `pnpm vitest run packages/provider-adapters/test/provider-template-catalog.test.ts apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-service.test.ts`

Expected: PASS; a new install has zero profiles, a migrated install preserves
all prior profile IDs, and a second startup writes nothing.

Run: `pnpm typecheck`

Expected during the approved atomic checkpoint: Task 3's catalog and Main/settings
files have zero errors. Record the reduced downstream error file set; only the
Registry/runtime consumers and fixtures owned by Task 4 may remain. Do not add a
permissive type seam to make this intermediate checkpoint green.

- [ ] **Step 5: Commit the base catalog**

```bash
git add packages/provider-adapters/src/catalog packages/provider-adapters/src/index.ts packages/provider-adapters/test/provider-template-catalog.test.ts apps/desktop/src/main/provider-settings-catalog.ts apps/desktop/src/main/provider-settings-service.ts apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-service.test.ts
git commit -m "feat: add repository provider templates"
```

---

### Task 4: Key Registry/runtime catalogs by profile and complete the exact-identity flip

**Files:**
- Modify: `packages/model-ports/src/provider/registry.ts`
- Modify: `packages/model-ports/src/generation/common.ts`
- Modify: `packages/provider-adapters/src/core/registry.ts`
- Modify: `packages/provider-adapters/src/core/semaphore.ts`
- Modify: `packages/provider-adapters/src/direct-media/model-binding.ts`
- Modify: `apps/desktop/src/utility/provider/action-transfer-catalog.ts`
- Modify: `apps/desktop/src/utility/provider/image-to-video-catalog.ts`
- Modify: `apps/desktop/src/utility/standard/services.ts`
- Modify: frozen V1 application/pipeline contract modules that currently import
  the shared capability schema (local compatibility composition only)
- Modify: `packages/agent-runtime/src/model-bridge.ts`
- Modify: `apps/desktop/src/utility/agent/runtime-factory.ts`
- Test: `packages/provider-adapters/test/registry.test.ts`
- Test: `packages/provider-adapters/test/semaphore.test.ts`
- Test: `apps/desktop/test/action-transfer-catalog.test.ts`
- Test: `apps/desktop/test/image-to-video-catalog.test.ts`

**Interfaces:**
- Promotes `exactCapabilitySelectionSchema` / `ExactCapabilitySelection` to the
  public `capabilitySelectionSchema` / `CapabilitySelection` names.
- Frozen application and pipeline V1 schemas parse their historical
  `{ provider_id, model_id, workflow_id? }` shape through non-root local
  compatibility schemas. Do not export that legacy shape from package roots.
- All current generation requests and Agent model-bridge calls carry required
  `profile_id`; Tasks 8–9 still own V2 task schemas and retained-snapshot V1
  recovery, so this task does not rewrite task JSON or add recovery flows.
- `ProviderAdapterRegistration` gains required `profile_id`.
- `ProviderRegistrySnapshot.catalog` becomes `readonly ConfiguredModelCatalogEntry[]`.
- `ProviderRegistrySnapshot.workflow_catalog` becomes `readonly ConfiguredWorkflowCatalogEntry[]`.
- Selection keys are `profile_id + model_id`; workflow keys add `workflow_id`.
- Concurrency keys include `snapshot_id + profile_id + operation`.

- [ ] **Step 1: Write failing duplicate-provider isolation tests**

```ts
it("resolves the same provider and model through two profile registrations", () => {
  const registry = registryWithProfiles(PROFILE_A, PROFILE_B);
  expect(registry.resolveText(selection(PROFILE_A))).toBe(textA);
  expect(registry.resolveText(selection(PROFILE_B))).toBe(textB);
  expect(registry.catalog.map(({ profile_id }) => profile_id)).toEqual([PROFILE_A, PROFILE_B]);
});

it("rejects a profile/provider mismatch without searching another instance", () => {
  expect(() => registry.resolveText({ ...selection(PROFILE_A), provider_id: "other" }))
    .toThrowError(ProviderOperationError);
});
```

- [ ] **Step 2: Run Registry tests and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/registry.test.ts packages/provider-adapters/test/semaphore.test.ts`

Expected: FAIL because registrations are keyed by provider and selections omit profile identity.

- [ ] **Step 3: Implement profile-scoped registration and resolution**

```ts
function selectionKey(profileId: string, modelId: string): string {
  return JSON.stringify([profileId, modelId]);
}

function workflowKey(profileId: string, modelId: string, workflowId: string): string {
  return JSON.stringify([profileId, modelId, workflowId]);
}
```

Validate that each registration's `profile_id` exists in the snapshot and its
descriptor/adapter/models exactly match that profile. Duplicate provider IDs
are valid; duplicate profile IDs are invalid. Update direct-media binding and
catalog consumers to carry the selected `profile_id` through their safe entries.

Before promoting the public schema, rewire every historical V1 application and
pipeline contract to its local legacy compatibility schema. Then mechanically
advance internal runtime callers and typed V3 fixtures to exact selections and
snapshot V4. Root typecheck is part of this atomic checkpoint and must prove
that no current runtime producer still omits `profile_id`.

- [ ] **Step 4: Run Registry, direct-media catalog, and standard-service tests**

Run: `pnpm vitest run packages/provider-adapters/test/registry.test.ts packages/provider-adapters/test/semaphore.test.ts apps/desktop/test/action-transfer-catalog.test.ts apps/desktop/test/image-to-video-catalog.test.ts apps/desktop/test/standard-services.test.ts packages/agent-runtime/test/model-bridge.test.ts`

Expected: PASS and prove no profile cross-talk.

Run: `pnpm typecheck`

Expected: PASS and prove the Tasks 2–4 exact-identity checkpoint is closed.

- [ ] **Step 5: Commit profile-scoped Registry behavior**

```bash
git add packages/model-ports/src/provider/registry.ts packages/provider-adapters/src/core packages/provider-adapters/src/direct-media/model-binding.ts packages/provider-adapters/test apps/desktop/src/utility/provider apps/desktop/src/utility/standard/services.ts apps/desktop/test
git commit -m "feat: resolve provider capabilities by profile"
```

---

### Task 5: Implement narrow atomic profile mutations and credential retention

**Files:**
- Create: `apps/desktop/src/main/provider-profile-mutations.ts`
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/src/main/provider-configuration-coordinator.ts`
- Modify: `apps/desktop/src/main/provider-credential-service.ts`
- Modify: `apps/desktop/src/main/provider-credential-bridge-host.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `apps/desktop/src/main/provider-utility-client.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Create: `apps/desktop/src/utility/provider/profile-references.ts`
- Test: `apps/desktop/test/provider-profile-mutations.test.ts`
- Test: `apps/desktop/test/provider-settings-service.test.ts`
- Test: `apps/desktop/test/provider-configuration-coordinator.test.ts`
- Test: `apps/desktop/test/provider-credential-service.test.ts`
- Test: `apps/desktop/test/provider-utility-client.test.ts`
- Test: `apps/desktop/test/provider-profile-references.test.ts`
- Test: `apps/desktop/test/utility-runtime.test.ts`

**Interfaces:**
- Produces `ProviderProfileCreateCommand`, `ProviderProfileUpdateCommand`, `ProviderDefaultSetCommand`, `ProviderProfileRemoveCommand`.
- Settings service adds `prepareCreate`, `prepareUpdate`, `prepareSetDefault`, and `prepareRemove` and keeps opaque one-use prepared IDs.
- Credential service adds `removeUnreferenced(reference, liveReferences): Promise<boolean>`.
- Utility commands `provider.profile-references` and `provider.credential-references` return only `{ referenced: boolean }` for one validated profile or opaque credential reference; Main never receives task IDs, paths, or snapshot bodies through these queries.
- Produces `ProviderRetainedReferenceIndex.hasProfileReferences(profileId, activeTaskIds)` and `hasCredentialReferences(credentialRef, activeTaskIds)`, backed by active task leases and retained recoverable task snapshots.

- [ ] **Step 1: Write failing mutation and retention tests**

```ts
it("allocates the lowest unused alias and rejects normalized collisions", async () => {
  expect((await service.create({ template_id: "openai-compatible" })).alias)
    .toBe("OpenAI-compatible Text 2");
  await expect(service.create({ alias: "  production  ", template_id: "openai-compatible" }))
    .rejects.toMatchObject({ code: "PROVIDER_ALIAS_CONFLICT" });
});

it("does not remove a profile or credential retained by a task snapshot", async () => {
  await expect(service.remove({ profile_id: PROFILE_A }))
    .rejects.toMatchObject({ code: "PROVIDER_PROFILE_REFERENCED" });
  expect(await credentials.configured(OLD_CREDENTIAL)).toBe(true);
});

it("reports retained profile and credential references without storage details", async () => {
  expect(await references.hasProfileReferences(PROFILE_A, [ACTIVE_TASK_ID])).toBe(true);
  expect(await references.hasCredentialReferences(OLD_CREDENTIAL, [ACTIVE_TASK_ID])).toBe(true);
  expect(postedEvent).toEqual(expect.objectContaining({ referenced: true }));
  expect(postedEvent).not.toHaveProperty("task_ids");
  expect(postedEvent).not.toHaveProperty("path");
});
```

- [ ] **Step 2: Run focused Main tests and capture RED**

Run: `pnpm vitest run apps/desktop/test/provider-profile-mutations.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts`

Expected: FAIL because only whole-profile upsert exists.

- [ ] **Step 3: Implement candidate mutations through the existing two-phase lane**

```ts
type ProviderProfileUpdateCommand = Readonly<{
  alias?: string;
  config?: StrictJsonRecord;
  enabled?: boolean;
  endpoint?: ProviderEditableEndpoint;
  limits?: ProviderExecutionLimits;
  model_ids?: readonly string[];
  profile_id: ProviderProfileId;
}>;
```

Main loads the template, applies only its editable fields, reconstructs the
complete profile, validates the complete snapshot, asks Utility to prepare,
atomically persists, then activates. Set-default and remove use the same lane.
Removal consults current defaults, retained snapshot references, active task
references, and recoverable task references before deleting a profile or secret.

`ProviderRetainedReferenceIndex` is constructed in Utility with the existing
task index and snapshot store. The runtime supplies its exact active task IDs
when it handles a reference query; the index unions them with recoverable task
IDs, loads only retained snapshots through `FsProviderSnapshotStore`, and
returns true on the first exact profile or credential match. Corrupt or
unreadable retained state fails closed as referenced. Main obtains that boolean
over typed Utility commands before preparing profile removal or secret GC.

```ts
export interface ProviderRetainedReferenceIndex {
  hasCredentialReferences(
    credentialRef: CredentialRef,
    activeTaskIds: readonly TaskId[],
  ): Promise<boolean>;
  hasProfileReferences(
    profileId: ProviderProfileId,
    activeTaskIds: readonly TaskId[],
  ): Promise<boolean>;
}
```

- [ ] **Step 4: Run Main mutation and restart tests**

Run: `pnpm vitest run apps/desktop/test/provider-profile-mutations.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-profile-references.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/utility-runtime.test.ts packages/persistence/test/provider-snapshot-store.test.ts packages/persistence/test/task-index.test.ts`

Expected: PASS, including failure rollback and restart idempotence.

- [ ] **Step 5: Commit atomic profile mutations**

```bash
git add packages/contracts/src/utility.ts apps/desktop/src/main/provider-profile-mutations.ts apps/desktop/src/main/provider-settings-service.ts apps/desktop/src/main/provider-configuration-coordinator.ts apps/desktop/src/main/provider-credential-service.ts apps/desktop/src/main/provider-credential-bridge-host.ts apps/desktop/src/main/provider-utility-client.ts apps/desktop/src/utility/provider/profile-references.ts apps/desktop/src/utility/runtime.ts apps/desktop/src/utility/index.ts apps/desktop/test packages/persistence/test/provider-snapshot-store.test.ts packages/persistence/test/task-index.test.ts
git commit -m "feat: manage provider instances atomically"
```

---

### Task 6: Replace whole-profile IPC with safe template and mutation commands

**Files:**
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/preload/global.d.ts`
- Test: `packages/contracts/test/ipc.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Adds channels `provider:template-list`, `provider:create`, `provider:update`, `provider:set-default`, and `provider:remove`.
- Adds typed Renderer `create`, `update`, `setDefault`, and `remove` methods; the old `upsert(profile)` remains only until Task 7 migrates the existing settings component.
- Renderer profile value exposes `alias`, safe template fields, `credential_configured`, and exact defaults; it never exposes `credential_ref`.

- [ ] **Step 1: Add failing IPC boundary tests**

```ts
expect(ipcContract[ipcChannels.providerCreate].request.safeParse({
  alias: "Production",
  template_id: "openai-compatible",
}).success).toBe(true);

expect(ipcContract[ipcChannels.providerUpdate].request.safeParse({
  adapter: { id: "attacker", version: "1" },
  profile_id: PROFILE_A,
}).success).toBe(false);
```

- [ ] **Step 2: Run IPC/preload tests and capture RED**

Run: `pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts`

Expected: FAIL because the channels and methods do not exist.

- [ ] **Step 3: Implement strict schemas and trusted Main routing**

Each request rejects unknown keys. Main obtains provider/template identity from
its current snapshot/catalog, not Renderer fields. Preload performs request and
response validation for every new method and exposes no generic invoke method.
Keep the old whole-profile upsert route temporarily so this task typechecks
against the unchanged settings component. It is not used by any new code and
is removed together with the final caller in Task 7; no compatibility alias
remains at a completion checkpoint.

```ts
export const providerCreateRequestSchema = z.object({
  alias: providerAliasSchema.optional(),
  template_id: providerTemplateIdSchema,
}).strict();

export const providerUpdateRequestSchema = z.object({
  alias: providerAliasSchema.optional(),
  enabled: z.boolean().optional(),
  limits: providerExecutionLimitsSchema.optional(),
  profile_id: providerProfileIdSchema,
}).strict();
```

- [ ] **Step 4: Run IPC/preload tests and typecheck**

Run: `pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts`

Expected: PASS.

Run: `pnpm typecheck`

Expected: PASS.

- [ ] **Step 5: Commit the narrow desktop boundary**

```bash
git add packages/contracts apps/desktop/src/main apps/desktop/src/preload apps/desktop/test
git commit -m "feat: expose safe provider instance commands"
```

---

### Task 7: Build the add-provider and alias settings experience

**Files:**
- Create: `apps/desktop/src/renderer/src/features/settings/ProviderAddForm.tsx`
- Create: `apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx`
- Create: `apps/desktop/src/renderer/src/features/settings/provider-form-state.ts`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/preload/global.d.ts`
- Test: `packages/contracts/test/ipc.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload-api.test.ts`
- Test: `apps/desktop/test/provider-settings.test.tsx`
- E2E: `tests/e2e/provider-settings.electron.spec.ts`

**Interfaces:**
- `ProviderAddForm` consumes safe templates and calls `api.providers.create`.
- `ProviderProfileCard` is keyed by `profile_id`; alias is the primary label.
- Operation state is `ReadonlyMap<ProviderProfileId, ProviderOperationState>`.

- [ ] **Step 1: Write failing component tests**

```tsx
it("adds the same template twice with different aliases", async () => {
  render(<ProviderSettings api={api} />);
  await user.click(screen.getByRole("button", { name: "Add provider" }));
  await user.selectOptions(screen.getByLabelText("Provider type"), "openai-compatible");
  await user.clear(screen.getByLabelText("Alias"));
  await user.type(screen.getByLabelText("Alias"), "Production");
  await user.click(screen.getByRole("button", { name: "Create provider" }));
  expect(api.providers.create).toHaveBeenCalledWith(expect.objectContaining({ alias: "Production" }));
});
```

Add tests for normalized collision feedback, per-profile Save/Test isolation,
Set Default, guarded Remove, disabled save, and secret fields clearing after a
successful rotation.

- [ ] **Step 2: Run component tests and capture RED**

Run: `pnpm vitest run apps/desktop/test/provider-settings.test.tsx`

Expected: FAIL because settings has fixed rows and no alias/add flow.

- [ ] **Step 3: Implement the inline settings experience**

Keep all controls on the existing page. Render template-specific safe fields
from the closed field metadata; do not evaluate dynamic code or accept raw JSON.
Show `alias` first and provider display name second. A new profile is saved
disabled; testing and enabling are explicit actions. Remove sends only
`profile_id` and renders a safe reference error returned by Main.
After the last settings caller is migrated, delete the old `provider:upsert`
channel, handler, preload method, global declaration, and their legacy tests.

```tsx
return (
  <section aria-labelledby="provider-settings-title">
    <ProviderAddForm api={api} templates={templates} onCreated={replaceProfile} />
    {profiles.map((profile) => (
      <ProviderProfileCard
        api={api}
        key={profile.profile_id}
        onChanged={replaceProfile}
        profile={profile}
      />
    ))}
  </section>
);
```

- [ ] **Step 4: Run component and provider-settings E2E tests**

Run: `pnpm vitest run apps/desktop/test/provider-settings.test.tsx packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts`

Expected: PASS.

Run: `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts`

Expected: PASS and prove two same-template profiles survive restart with stable
IDs and aliases.

- [ ] **Step 5: Commit the settings UI**

```bash
git add packages/contracts/src/ipc.ts packages/contracts/test/ipc.test.ts apps/desktop/src/main/ipc-handlers.ts apps/desktop/src/preload/api.ts apps/desktop/src/preload/global.d.ts apps/desktop/src/renderer/src/features/settings apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/src/renderer/src/app.css apps/desktop/test/provider-settings.test.tsx apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts tests/e2e/provider-settings.electron.spec.ts
git commit -m "feat: add aliased provider profiles in settings"
```

---

### Task 8: Version Standard and batch task inputs with exact Text, Speech, and visual selections

**Files:**
- Modify: `packages/application/src/speech.ts`
- Modify: `packages/application/src/standard/contracts.ts`
- Modify: `packages/application/src/standard/defaults.ts`
- Modify: `packages/application/src/batch/contracts.ts`
- Modify: `packages/contracts/src/batch.ts`
- Modify: `packages/pipelines/src/standard/descriptors.ts`
- Modify: `packages/pipelines/src/standard/contracts.ts`
- Modify: `apps/desktop/src/utility/standard/services.ts`
- Modify: `apps/desktop/src/utility/batch/service.ts`
- Test: `packages/application/test/standard-contracts.test.ts`
- Test: `packages/application/test/batch-create.test.ts`
- Test: `apps/desktop/test/standard-services.test.ts`
- Test: `apps/desktop/test/utility-batch-service.test.ts`

**Interfaces:**
- New `StandardInputV2` requires `text_selection` and direct/workflow Speech always carries `selection`.
- New `BatchCreateInputV2.configuration` carries exact Text, Speech, and visual selections copied to every child.
- Compatibility parsing accepts V1 only with the retained snapshot and calls `resolveLegacyCapabilitySelection`; new creation APIs emit V2 only.

- [ ] **Step 1: Write failing V2 task-contract tests**

```ts
it("requires exact selections in a new Standard task", () => {
  const input = createStandardInput({
    ...draft,
    schema_version: 2,
    text_selection: TEXT_A,
    speech: { mode: "direct", selection: SPEECH_A, speed: 1, voice_id: "voice-a" },
  });
  expect(input.text_selection.profile_id).toBe(PROFILE_A);
  expect(input.speech.selection.profile_id).toBe(SPEECH_PROFILE);
});

it("copies batch selections into every child without consulting newer defaults", () => {
  expect(createBatchChildRequest(configuration, "topic", undefined).text_selection)
    .toEqual(configuration.text_selection);
});
```

- [ ] **Step 2: Run focused task tests and capture RED**

Run: `pnpm vitest run packages/application/test/standard-contracts.test.ts packages/application/test/batch-create.test.ts apps/desktop/test/standard-services.test.ts apps/desktop/test/utility-batch-service.test.ts`

Expected: FAIL because direct Speech and Text still consult Registry defaults.

- [ ] **Step 3: Implement V2 normalization and retained-snapshot V1 recovery**

```ts
const directSpeechV2Schema = z.object({
  mode: z.literal("direct"),
  reference_audio: resourceRefSchema.nullable(),
  selection: capabilitySelectionSchema,
  speed: z.number().min(0.5).max(2),
  voice_id: z.string().min(1).max(256),
}).strict();
```

Utility resolves only request selections for V2. V1 recovery obtains the
task-owned provider snapshot first, resolves each missing profile uniquely,
and constructs an in-memory V2 view. The original task JSON remains unchanged.

- [ ] **Step 4: Run Standard, batch, Pipeline, and compatibility tests**

Run: `pnpm vitest run packages/application/test/standard-contracts.test.ts packages/application/test/batch-create.test.ts packages/pipelines/test/standard-definition.test.ts apps/desktop/test/standard-services.test.ts apps/desktop/test/utility-batch-service.test.ts tests/contract/standard-pipeline-golden.contract.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit exact Standard and batch selections**

```bash
git add packages/application/src/speech.ts packages/application/src/standard packages/application/src/batch packages/application/test packages/contracts/src/batch.ts packages/pipelines/src/standard packages/pipelines/test apps/desktop/src/utility/standard apps/desktop/src/utility/batch apps/desktop/test tests/contract/standard-pipeline-golden.contract.test.ts
git commit -m "feat: bind standard tasks to provider profiles"
```

---

### Task 9: Version specialized and Agent-assisted task selections

**Files:**
- Modify: `packages/application/src/digital-human/contracts.ts`
- Modify: `packages/application/src/asset-based/contracts.ts`
- Modify: `packages/application/src/image-to-video/contracts.ts`
- Modify: `packages/application/src/action-transfer/contracts.ts`
- Modify: `packages/contracts/src/agent.ts`
- Modify: `packages/contracts/src/image-to-video.ts`
- Modify: `packages/contracts/src/action-transfer.ts`
- Modify: `apps/desktop/src/utility/digital-human/services.ts`
- Modify: `apps/desktop/src/utility/asset-based/services.ts`
- Modify: `apps/desktop/src/utility/image-to-video/services.ts`
- Modify: `apps/desktop/src/utility/action-transfer/services.ts`
- Modify: `apps/desktop/src/utility/agent/runtime-factory.ts`
- Test: `packages/application/test/digital-human-contracts.test.ts`
- Test: `packages/application/test/asset-based-contracts.test.ts`
- Test: `packages/application/test/image-to-video-contracts.test.ts`
- Test: `packages/application/test/action-transfer-contracts.test.ts`
- Test: `packages/contracts/test/agent.test.ts`
- Test: `apps/desktop/test/digital-human-services.test.ts`
- Test: `apps/desktop/test/asset-based-services.test.ts`
- Test: `apps/desktop/test/image-to-video-services.test.ts`
- Test: `apps/desktop/test/action-transfer-services.test.ts`
- Test: `apps/desktop/test/utility/agent-service.test.ts`

**Interfaces:**
- New specialized task inputs carry one exact selection for every consumed configurable capability.
- Agent availability and plan-safe catalogs include profile ID and alias but no profile config or credentials.
- Agent execution start freezes the selected profile identities into the generated task input.

- [ ] **Step 1: Add failing specialized-input and Agent tests**

```ts
expect(createDigitalHumanInput(v2Draft).speech.selection.profile_id)
  .toBe(SPEECH_PROFILE);
expect(createAssetBasedInput(v2Draft).analysis_selection.profile_id)
  .toBe(VISION_PROFILE);
expect(agentAvailabilitySchema.parse(available).provider_profile_id)
  .toBe(TEXT_PROFILE);
```

Add assertions that image-to-video and action-transfer safe catalog entries
with identical provider/model values retain different `profile_id` values and
different aliases.

- [ ] **Step 2: Run specialized contracts and capture RED**

Run: `pnpm vitest run packages/application/test/digital-human-contracts.test.ts packages/application/test/asset-based-contracts.test.ts packages/application/test/image-to-video-contracts.test.ts packages/application/test/action-transfer-contracts.test.ts apps/desktop/test/utility/agent-service.test.ts`

Expected: FAIL because defaults or provider/model-only selections are still used.

- [ ] **Step 3: Implement exact specialized selections and legacy recovery**

Use the same compatibility resolver from Task 2. Do not duplicate matching
logic inside pipelines. Each Utility service resolves from the retained lease
and verifies that the task's snapshot ID matches the lease before acquiring a
credential or starting network I/O.

```ts
export const digitalHumanInputV2Schema = digitalHumanInputV1Schema.extend({
  analysis_selection: capabilitySelectionSchema,
  schema_version: z.literal(2),
  speech: directOrWorkflowSpeechV2Schema,
  video_selection: capabilitySelectionSchema,
}).strict();

export function recoverDigitalHumanInput(
  input: DigitalHumanInputV1,
  snapshot: ProviderConfigSnapshot,
): DigitalHumanInputV2 {
  return digitalHumanInputV2Schema.parse(resolveLegacyDigitalHumanSelections(input, snapshot));
}
```

- [ ] **Step 4: Run all specialized and Agent contract tests**

Run: `pnpm vitest run packages/application/test/digital-human-contracts.test.ts packages/application/test/asset-based-contracts.test.ts packages/application/test/image-to-video-contracts.test.ts packages/application/test/action-transfer-contracts.test.ts packages/contracts/test/agent.test.ts apps/desktop/test/digital-human-services.test.ts apps/desktop/test/asset-based-services.test.ts apps/desktop/test/image-to-video-services.test.ts apps/desktop/test/action-transfer-services.test.ts apps/desktop/test/utility/agent-service.test.ts tests/contract/agent-creation-skills.contract.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit specialized exact selections**

```bash
git add packages/application packages/contracts apps/desktop/src/utility apps/desktop/test tests/contract/agent-creation-skills.contract.test.ts
git commit -m "feat: bind specialized tasks to provider profiles"
```

---

### Task 10: Add shared profile selectors to every task form

**Files:**
- Create: `apps/desktop/src/renderer/src/features/providers/CapabilityProfileSelect.tsx`
- Create: `apps/desktop/src/renderer/src/features/providers/provider-option.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/BatchCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/DigitalHumanForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AssetCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/ImageToVideoForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/ActionTransferForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanReview.tsx`
- Create: `apps/desktop/src/renderer/src/features/tasks/quick-create-request.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/batch-create-request.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/digital-human-request.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/asset-create-request.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/image-to-video-request.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/action-transfer-request.ts`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Create: `apps/desktop/test/capability-profile-select.test.tsx`
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Create: `apps/desktop/test/quick-create-request.test.ts`
- Create: `apps/desktop/test/batch-create-request.test.ts`
- Modify: `apps/desktop/test/digital-human-request.test.ts`
- Modify: `apps/desktop/test/asset-create-request.test.ts`
- Modify: `apps/desktop/test/image-to-video-request.test.ts`
- Modify: `apps/desktop/test/action-transfer-request.test.ts`
- Modify: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

**Interfaces:**
- `CapabilityProfileSelect` consumes configured model/workflow entries and emits exact `CapabilitySelection`.
- `providerOptionKey(selection)` serializes `[profile_id, provider_id, model_id, workflow_id ?? null]`.
- `providerOptionLabel(entry)` returns `<alias> — <provider display> — <model display>`.

- [ ] **Step 1: Write failing selector and request-builder tests**

```ts
it("keeps two identical provider/model options distinct", () => {
  expect(providerOptionKey(selection(PROFILE_A))).not.toBe(providerOptionKey(selection(PROFILE_B)));
  expect(providerOptionLabel(entryA)).toBe("Production — OpenAI-compatible Text — model-a");
});

it("writes the selected profile into Quick Create", () => {
  expect(createQuickCreatePipelineRequest(draft).input.text_selection.profile_id).toBe(PROFILE_A);
});
```

- [ ] **Step 2: Run Renderer/request tests and capture RED**

Run: `pnpm vitest run apps/desktop/test/capability-profile-select.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/quick-create-request.test.ts apps/desktop/test/batch-create-request.test.ts apps/desktop/test/digital-human-request.test.ts apps/desktop/test/asset-create-request.test.ts apps/desktop/test/image-to-video-request.test.ts apps/desktop/test/action-transfer-request.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx`

Expected: FAIL because current option keys omit profile identity and some forms hard-code defaults.

- [ ] **Step 3: Implement shared exact selectors and dependent resets**

Load the safe configured capability catalog through typed preload methods.
Filter by capability, enabled state, and verified model. Preselect the exact
default only while the form is pristine. If an entry disappears or is disabled,
clear it and block submission; never select the first remaining entry during an
active edit. Changing profile resets only its dependent model/workflow/voice.

```tsx
<CapabilityProfileSelect
  capability="text"
  entries={catalog.models}
  onChange={setTextSelection}
  value={textSelection}
/>

const canSubmit = textSelection !== undefined &&
  speechSelection !== undefined &&
  visualSelection !== undefined;
```

- [ ] **Step 4: Run Renderer and request-builder tests**

Run the command from Step 2 again.

Expected: PASS and every request contains exact profile identity.

- [ ] **Step 5: Commit task profile selection UI**

```bash
git add apps/desktop/src/renderer/src/features/providers apps/desktop/src/renderer/src/features/tasks apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test
git commit -m "feat: select provider profiles per task"
```

---

### Task 11: Seal migration, restart, and repository boundaries

**Files:**
- Create: `scripts/quality/repository/provider-expansion-boundary.mjs`
- Create: `tests/contract/provider-expansion-boundary.test.ts`
- Modify: `scripts/quality/repository/self-contained-policy.mjs`
- Modify: `tests/contract/repository-self-contained.test.ts`
- Modify: `tests/e2e/provider-settings.electron.spec.ts`
- Modify: `tests/e2e/quick-create.electron.spec.ts`
- Modify: `tests/e2e/batch-create.electron.spec.ts`
- Modify: `tests/e2e/digital-human.electron.spec.ts`
- Modify: `tests/e2e/asset-create.electron.spec.ts`
- Modify: `tests/e2e/image-to-video.electron.spec.ts`
- Modify: `tests/e2e/action-transfer.electron.spec.ts`
- Modify: `tests/e2e/agent-planning.electron.spec.ts`

**Interfaces:**
- Produces `scanProviderExpansionBoundary(entries): BoundaryFinding[]`.
- Fails on absolute developer paths, parent/sibling imports, interpreter source/runtime commands, sidecar spawn patterns, and unexpected packaged executable/source types.

- [ ] **Step 1: Write failing boundary and two-instance E2E assertions**

```ts
expect(scanProviderExpansionBoundary([
  { path: "src/bridge.ts", text: "spawn('interpreter', ['sidecar'])" },
  { path: "src/import.ts", text: "../../outside-repository/runtime" },
])).toHaveLength(2);
```

In E2E, create `Production` and `Staging` from one template, restart, submit two
tasks selecting the same model through different aliases, and assert diagnostic
task-start records contain different profile IDs and the correct snapshot IDs.

- [ ] **Step 2: Run boundary contracts and E2E tests to capture RED**

Run: `pnpm vitest run tests/contract/provider-expansion-boundary.test.ts tests/contract/repository-self-contained.test.ts`

Expected: FAIL because the new boundary scanner is absent.

Run: `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts tests/e2e/quick-create.electron.spec.ts`

Expected: FAIL until restart and exact profile assertions are implemented.

- [ ] **Step 3: Implement the generic boundary scan and E2E diagnostics**

The scanner operates only on repository-owned file paths and text supplied by
the existing self-contained scanner. It contains no sibling project name or
machine-specific sibling path. Package checks inspect the final application
manifest/archive listing and reject unapproved executable/source types.

```js
export function scanProviderExpansionBoundary(entries) {
  return entries.flatMap(({ path, text }) => [
    finding(path, text, /(?:^|["'])\.\.\/\.\.\//u, "cross-repository-path"),
    finding(path, text, /\bspawn(?:Sync)?\s*\([^)]*(?:sidecar|interpreter)/iu, "sidecar-command"),
    finding(path, text, /\.(?:py|pyc|pyd)(?:$|["'])/iu, "unsupported-runtime-file"),
  ].filter(Boolean));
}
```

- [ ] **Step 4: Run the complete foundation gate**

Run: `pnpm typecheck`

Expected: PASS.

Run: `pnpm test:provider-core`

Expected: PASS.

Run: `pnpm test:desktop-workflows:coverage`

Expected: PASS with existing thresholds.

Run: `pnpm quality:self-contained -- --enforce`

Expected: exit 0 with no findings.

Run: `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts tests/e2e/quick-create.electron.spec.ts tests/e2e/batch-create.electron.spec.ts tests/e2e/digital-human.electron.spec.ts tests/e2e/asset-create.electron.spec.ts tests/e2e/image-to-video.electron.spec.ts tests/e2e/action-transfer.electron.spec.ts tests/e2e/agent-planning.electron.spec.ts`

Expected: PASS.

- [ ] **Step 5: Commit the foundation gate**

```bash
git add scripts/quality/repository tests/contract tests/e2e
git commit -m "test: seal provider instance boundaries"
```

## Foundation Completion Checkpoint

Before starting the LLM plan, run from a clean worktree:

```bash
pnpm typecheck
pnpm test:provider-core
pnpm test:standard-pipeline
pnpm test:desktop-workflows:coverage
pnpm quality:self-contained -- --enforce
git status --short
```

Expected: every command exits 0 and `git status --short` is empty. Review the
version-4 snapshot fixture, two-profile Registry test, restart E2E trace, and
boundary report as the Slice A evidence bundle.
