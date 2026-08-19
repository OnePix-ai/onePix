# Configuration Libraries and Theme Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement local Memory, default-and-local Knowledge, declarative Skill management, audited human/Agent mutations, and persisted System/Light/Dark themes inside the approved workspace.

**Architecture:** A new pure `@onepix/library-management` package defines versioned managed records, revision-aware commands, audit events, approval requirements, and storage ports without depending on Electron or React. Utility is the single mutation owner: it composes the existing bounded Memory and Retrieval stores, a dynamic declarative Skill catalog, packaged defaults, and persistence; Main/Preload expose strict human IPC while Agent callers receive narrow Tool definitions. Renderer uses one shared dense `LibraryWorkbench`, specialized editors, and a shared settings snapshot provider so language and theme writes cannot overwrite one another.

**Tech Stack:** Node.js 24, pnpm 11 workspaces, strict TypeScript 7, Zod 4, existing `@onepix/memory`, `@onepix/retrieval`, `@onepix/skills`, `@onepix/tools`, atomic repository persistence, React 19, CSS custom properties, Testing Library, Vitest 4, Electron E2E.

## Global Constraints

- Product-facing copy uses exactly `onePix` and `一素`; do not introduce alternate spellings.
- Implement after the project foundation and adaptive Renderer plans; configuration navigation order is exactly `记忆`, `知识库`, `技能库`, `设置`.
- Domain, application, Pipeline, model-port, Agent, and library-management contracts must not depend on Electron, React, Provider SDKs, or concrete storage implementations.
- Agent library operations remain above the deterministic Pipeline kernel and receive narrow typed Tools, never storage adapters or filesystem authority.
- Memory excludes raw Provider responses, complete prompts, credentials, signed URLs, and unreviewed diagnostic payloads.
- Knowledge retrieval returns bounded cited chunks; collection existence never injects complete document contents.
- Skills remain declarative versioned data and cannot contain executable Node.js, filesystem authority, credentials, or a second Pipeline execution path.
- Packaged Knowledge and Skills are immutable; edit uses a local versioned override, disable uses a reversible local projection, and restore removes only that projection.
- Every local mutation uses an expected revision and writes actor, timestamp, previous digest, and resulting digest to an immutable audit event.
- Agent delete, active-version replacement, Skill activation, and destructive Agent changes require an explicit human approval point.
- Provider credentials continue through the existing credential bridge and are never rendered back to the UI.
- Theme values are exactly `system`, `light`, and `dark`; System follows operating-system changes at runtime.
- Follow test-first development and keep package exports narrow.

---

## Delivery Boundary and File Map

### New package

- `packages/library-management/package.json` — pure workspace package depending on domain, Memory, Retrieval, Skills, Agent contracts, Zod.
- `packages/library-management/src/records.ts` — managed Memory, Knowledge collection/document, Skill override, and audit schemas.
- `packages/library-management/src/ports.ts` — record, audit, packaged-catalog, approval, clock, ID, materialization, and Skill validation ports.
- `packages/library-management/src/service.ts` — strict list/get/upsert/delete/activate/disable/restore/approve orchestration.
- `packages/library-management/src/index.ts` — narrow public exports.

### Files to create

- `packages/persistence/src/library-record-store.ts` — atomic revisioned local records and pending approvals.
- `packages/persistence/src/library-audit-store.ts` — immutable ordered audit records.
- `packages/skills/src/dynamic-catalog.ts` — replaceable validated Skill catalog facade.
- `packages/tools/src/library-tools.ts` — typed read, draft-upsert, and destructive-request Tool definitions over a narrow port.
- `packages/contracts/src/library.ts` — Renderer-safe list/detail/mutation/approval projections.
- `packages/contracts/src/settings.ts` — typed UI language and theme preferences.
- `apps/desktop/src/utility/libraries/service.ts` — Utility adapters, packaged defaults, materialization, and command handling.
- `apps/desktop/src/main/library-utility-client.ts` — request/response correlation with generation and timeout guards.
- `resources/knowledge/creative-briefing.v1.json` — immutable default creative-brief Knowledge collection.
- `resources/knowledge/video-storytelling.v1.json` — immutable default video-storytelling Knowledge collection.
- `resources/skills/library-management.v1.json` — declarative Skill referencing only the library management Tools.
- `apps/desktop/src/renderer/src/settings/SettingsProvider.tsx` — one serialized ordinary-settings snapshot owner.
- `apps/desktop/src/renderer/src/theme/ThemeProvider.tsx` — effective theme and system color-scheme listener.
- `apps/desktop/src/renderer/src/features/libraries/LibraryWorkbench.tsx` — shared list/filter/detail frame.
- `apps/desktop/src/renderer/src/features/libraries/MemoryWorkbench.tsx` — Memory projections and editor.
- `apps/desktop/src/renderer/src/features/libraries/KnowledgeWorkbench.tsx` — collections/documents, overrides, disable, restore.
- `apps/desktop/src/renderer/src/features/libraries/SkillWorkbench.tsx` — draft editor, validation, approval, activation.
- `apps/desktop/src/renderer/src/features/settings/ThemePreference.tsx` — System/Light/Dark control.
- Focused tests for every new unit.

### Files to modify

- Root TypeScript references only if the existing wildcard workspace configuration does not discover the new package.
- `packages/contracts/package.json`, `packages/persistence/package.json`, `apps/desktop/package.json` — declare the new pure workspace dependency where its types or implementations are consumed.
- `packages/persistence/src/index.ts`, `packages/skills/src/index.ts`, `packages/tools/src/index.ts`, `packages/contracts/src/index.ts`, `packages/contracts/src/ipc.ts`, `packages/contracts/src/utility.ts` — narrow exports and typed transport.
- `packages/agent-planning/src/context-assembler.ts` — depend on a Skill catalog port rather than concrete immutable `SkillRegistry` and retain cited bounded Retrieval.
- `apps/desktop/src/utility/index.ts`, `apps/desktop/src/utility/runtime.ts`, `apps/desktop/src/main/ipc-handlers.ts`, `apps/desktop/src/main/index.ts`, `apps/desktop/src/preload/api.ts` — Utility service ownership and strict IPC.
- `apps/desktop/src/renderer/src/App.tsx`, `features/projects/ProjectSidebar.tsx`, `features/settings/SettingsPanel.tsx`, `localization/LocaleProvider.tsx`, `localization/catalogs.ts`, `app.css` — routes, shared settings, library workbenches, and themes.

## Task 1: Versioned managed-library records and commands

**Files:**
- Create: `packages/library-management/package.json`
- Create: `packages/library-management/src/records.ts`
- Create: `packages/library-management/src/ports.ts`
- Create: `packages/library-management/src/index.ts`
- Test: `packages/library-management/test/records.test.ts`

**Interfaces:**
- Consumes: `MemoryScopeV1`, `SkillManifestV1`, portable safe JSON, contract timestamps, and SHA-256 text form.
- Produces: `ManagedLibraryRecordV1`, `LibraryAuditEventV1`, `LibraryMutationCommandV1`, `LibraryMutationResultV1`, and pure storage/service ports.

- [ ] **Step 1: Create the package manifest and failing schema tests**

```json
{
  "name": "@onepix/library-management",
  "version": "0.1.0",
  "private": true,
  "license": "Apache-2.0",
  "type": "module",
  "exports": {
    ".": "./src/index.ts"
  },
  "dependencies": {
    "@onepix/agent-contracts": "workspace:*",
    "@onepix/domain": "workspace:*",
    "@onepix/memory": "workspace:*",
    "@onepix/retrieval": "workspace:*",
    "@onepix/skills": "workspace:*",
    "zod": "4.4.3"
  }
}
```

Test strict parsing of one Memory record, one Knowledge collection, one Knowledge document, one Skill draft, a disabled built-in projection, and one audit event. Reject raw secrets, unknown keys, invalid revisions, a local record claiming packaged source, and an active invalid Skill. Verify frozen snapshots and exact UTF-8 limits.

- [ ] **Step 2: Run the package test**

Run: `pnpm vitest run packages/library-management/test/records.test.ts`

Expected: FAIL because the package implementation is absent.

- [ ] **Step 3: Implement exact managed record unions**

Use common fields and payloads with no generic executable value:

```ts
export const libraryActorSchema = z.enum(["agent", "human", "system"]);
export const libraryOriginSchema = z.enum(["agent-created", "human-created", "packaged"]);
export const libraryScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("global") }).strict(),
  z.object({ kind: z.literal("project"), project_id: projectIdSchema }).strict(),
]);

const managedFields = {
  created_at: isoDateTimeSchema,
  id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  origin: libraryOriginSchema,
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
  scope: libraryScopeSchema,
  updated_at: isoDateTimeSchema,
};

export const managedMemoryRecordSchema = z.object({
  ...managedFields,
  content: z.string().trim().min(1).max(32_768),
  kind: z.literal("memory"),
  name: z.string().trim().min(1).max(128),
  status: z.enum(["active", "disabled"]),
}).strict();

export const managedKnowledgeCollectionSchema = z.object({
  ...managedFields,
  description: z.string().trim().max(1_024),
  display_name: z.string().trim().min(1).max(128),
  kind: z.literal("knowledge-collection"),
  packaged_ref: z.object({ id: z.string(), version: contractVersionSchema }).strict().optional(),
  status: z.enum(["active", "disabled"]),
  version: contractVersionSchema,
}).strict();

export const managedKnowledgeDocumentSchema = z.object({
  ...managedFields,
  collection_id: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  content: z.string().trim().min(1).max(262_144),
  display_name: z.string().trim().min(1).max(192),
  kind: z.literal("knowledge-document"),
  status: z.enum(["active", "disabled"]),
}).strict();

export const managedSkillRecordSchema = z.object({
  ...managedFields,
  kind: z.literal("skill"),
  manifest: skillManifestSchema,
  packaged_ref: z.object({ id: z.string(), version: contractVersionSchema }).strict().optional(),
  status: z.enum(["active", "disabled", "draft", "invalid"]),
  validation_issues: z.array(z.string().min(1).max(256)).max(64),
}).strict();

export const managedLibraryRecordSchema = z.discriminatedUnion("kind", [
  managedMemoryRecordSchema,
  managedKnowledgeCollectionSchema,
  managedKnowledgeDocumentSchema,
  managedSkillRecordSchema,
]);
```

Apply the existing Agent safe-JSON preflight before Zod so credentials, accessors, cycles, hostile prototypes, sparse arrays, and over-budget inputs fail with one generic `LibraryInputError`. Enforce `origin === "packaged"` only for projections supplied by a `PackagedLibraryCatalog`; local persistence accepts only human- or Agent-created records.

- [ ] **Step 4: Define commands, results, audit, and ports**

```ts
export type LibraryMutationOperation = "activate" | "delete" | "disable" | "restore" | "upsert";

export interface LibraryMutationCommandV1 {
  readonly actor: "agent" | "human" | "system";
  readonly approval_id?: string;
  readonly expected_revision: number | null;
  readonly operation: LibraryMutationOperation;
  readonly record?: ManagedLibraryRecordV1;
  readonly record_id: string;
  readonly schema_version: 1;
}

export type LibraryMutationResultV1 =
  | { readonly schema_version: 1; readonly status: "applied"; readonly record: ManagedLibraryRecordV1 | null }
  | { readonly approval_id: string; readonly expires_at: string; readonly schema_version: 1; readonly status: "approval_required" }
  | { readonly current: ManagedLibraryRecordV1 | null; readonly schema_version: 1; readonly status: "conflict" }
  | { readonly issues: readonly string[]; readonly record: ManagedLibraryRecordV1; readonly schema_version: 1; readonly status: "invalid" };

export interface LibraryRecordRepository {
  commit(record: ManagedLibraryRecordV1, expectedRevision: number | null): Promise<boolean>;
  delete(recordId: string, expectedRevision: number): Promise<boolean>;
  get(recordId: string): Promise<ManagedLibraryRecordV1 | undefined>;
  list(): Promise<readonly ManagedLibraryRecordV1[]>;
}

export interface LibraryAuditStore {
  append(event: LibraryAuditEventV1): Promise<void>;
  list(recordId: string, limit: number): Promise<readonly LibraryAuditEventV1[]>;
}

export interface PackagedLibraryCatalog {
  get(recordId: string): ManagedLibraryRecordV1 | undefined;
  list(): readonly ManagedLibraryRecordV1[];
}

export interface PendingLibraryApprovalV1 {
  readonly approval_id: string;
  readonly command: LibraryMutationCommandV1;
  readonly command_digest: string;
  readonly created_at: string;
  readonly expires_at: string;
  readonly schema_version: 1;
}

export interface LibraryApprovalStore {
  create(value: PendingLibraryApprovalV1): Promise<void>;
  delete(approvalId: string): Promise<boolean>;
  get(approvalId: string): Promise<PendingLibraryApprovalV1 | undefined>;
}

export interface LibraryDigestPort {
  digest(value: unknown): Promise<string>;
}

export interface LibrarySkillValidationPort {
  validate(record: ManagedSkillRecordV1): Promise<readonly string[]>;
  activate(records: readonly ManagedSkillRecordV1[]): Promise<void>;
}

export interface LibraryMaterializationPort {
  apply(previous: ManagedLibraryRecordV1 | undefined, next: ManagedLibraryRecordV1): Promise<void>;
  remove(previous: ManagedLibraryRecordV1): Promise<void>;
}
```

Audit fields are `action`, `actor`, `event_id`, `previous_digest`, `record_id`, `result`, `resulting_digest`, `schema_version: 1`, and `timestamp`. A create uses `previous_digest: null`; delete uses `resulting_digest: null`; denial records both digests unchanged.

- [ ] **Step 5: Run package tests and typecheck**

Run: `pnpm vitest run packages/library-management/test/records.test.ts && pnpm typecheck`

Expected: PASS.

- [ ] **Step 6: Commit managed contracts**

```bash
git add packages/library-management
git commit -m "feat: add managed library contracts"
```

## Task 2: Atomic local records, approvals, and immutable audit

**Files:**
- Create: `packages/persistence/src/library-record-store.ts`
- Create: `packages/persistence/src/library-audit-store.ts`
- Modify: `packages/persistence/package.json`
- Modify: `packages/persistence/src/index.ts`
- Test: `packages/persistence/test/library-record-store.test.ts`
- Test: `packages/persistence/test/library-audit-store.test.ts`

**Interfaces:**
- Consumes: `LibraryRecordRepository`, `LibraryAuditStore`, managed schemas, and existing `agent-record-file` leases.
- Produces: `FileLibraryRecordRepository`, `FileLibraryApprovalStore`, and `FileLibraryAuditStore`.

- [ ] **Step 1: Write failing concurrency and recovery tests**

Test create at expected revision `null`, update from revision 0 to 1, a stale concurrent update returning false, delete at exact revision, malformed/corrupt records failing closed, deterministic list order, interrupted-write recovery, pending approval expiry, and audit append/list. Verify audit records cannot be overwritten by duplicate `event_id` and never contain raw record content.

- [ ] **Step 2: Run persistence tests**

Run: `pnpm vitest run packages/persistence/test/library-record-store.test.ts packages/persistence/test/library-audit-store.test.ts`

Expected: FAIL because the stores are absent.

- [ ] **Step 3: Implement one-writer atomic storage**

Add `"@onepix/library-management": "workspace:*"` to `packages/persistence/package.json` before importing the managed schemas and ports.

Use repository root namespaces:

```ts
const RECORD_NAMESPACE = "managed-libraries";
const APPROVAL_NAMESPACE = "managed-library-approvals";
const AUDIT_NAMESPACE = "managed-library-audit";
```

`commit` acquires the record lease, reads the current parsed value, compares `current?.revision ?? null` with `expectedRevision`, requires the candidate revision to be `0` for create or `current.revision + 1` for update, then calls `writeAgentRecord`. `delete` performs the same exact comparison before `deleteAgentRecord`. List sorts by `kind`, then `id`. Approval records contain only the command digest, record ID, operation, expected revision, actor `agent`, created/expiry timestamps, and opaque approval ID; store the candidate record in the record-safe pending namespace only after managed-schema validation.

Audit events are immutable per event ID. `append` leases the event key, rejects an existing event, and writes the strict event. `list(recordId, limit)` filters exact record ID, sorts by timestamp then event ID descending, and caps limit at 200.

- [ ] **Step 4: Run persistence and recovery suites**

Run: `pnpm vitest run packages/persistence/test/library-record-store.test.ts packages/persistence/test/library-audit-store.test.ts packages/persistence/test/file-memory-store.test.ts packages/persistence/test/file-document-store.test.ts packages/persistence/test/agent-stores.test.ts`

Expected: PASS; current Memory/Document persistence remains unchanged.

- [ ] **Step 5: Commit library persistence**

```bash
git add packages/persistence/package.json packages/persistence/src/library-record-store.ts packages/persistence/src/library-audit-store.ts packages/persistence/src/index.ts packages/persistence/test/library-record-store.test.ts packages/persistence/test/library-audit-store.test.ts
git commit -m "feat: persist audited library records"
```

## Task 3: Revision-aware management service and policy

**Files:**
- Create: `packages/library-management/src/service.ts`
- Modify: `packages/library-management/src/index.ts`
- Test: `packages/library-management/test/service.test.ts`

**Interfaces:**
- Consumes: Task 1 ports, Task 2 repositories, packaged catalog, digest/clock/ID sources, materialization port, and Skill validation port.
- Produces: `LibraryManagementService.list`, `get`, `mutate`, `approve`, and `history`.

- [ ] **Step 1: Write failing policy tests**

Cover human create/update/delete, Agent create/draft update, Agent delete approval, Agent replacement of an active record approval, Skill activation approval, approval denial, expired approval, stale revision conflict preserving the candidate, invalid Skill retained as `invalid`, built-in edit to local override, built-in disable/restore, and audit success/denial/conflict. Assert materialization runs after record commit and failures return a closed storage error with an audit outcome.

- [ ] **Step 2: Run service tests**

Run: `pnpm vitest run packages/library-management/test/service.test.ts`

Expected: FAIL because `LibraryManagementService` is absent.

- [ ] **Step 3: Implement policy before effects**

Use one service-level serialization queue and this decision function:

```ts
function requiresHumanApproval(
  command: LibraryMutationCommandV1,
  current: ManagedLibraryRecordV1 | undefined,
): boolean {
  if (command.actor !== "agent") return false;
  if (["activate", "delete", "disable", "restore"].includes(command.operation)) return true;
  return command.operation === "upsert" && current?.status === "active";
}
```

For unapproved operations, persist a pending approval whose digest covers the complete canonical command and current revision, append an `approval-required` audit event, and return no record content beyond the bounded projection. `approve` reloads current, verifies command digest, revision, expiry, and approval ID, then applies exactly that command with actor retained as Agent and the human approver recorded in the audit result. Denial deletes the pending approval and appends a denied event.

For packaged identities, `get/list` merges `PackagedLibraryCatalog.list()` with local projections. Upsert creates a local record with `packaged_ref`; disable creates a local `disabled` projection; restore deletes only that local projection. The packaged record is never passed to the write repository.

- [ ] **Step 4: Implement commit, materialize, and audit ordering**

Compute `previous_digest` from the current canonical record or null. Validate and assign the exact next revision and service timestamps. Commit with compare-and-swap. On conflict, return the current record and do not materialize. After commit, call the exact `LibraryMaterializationPort.apply(previous, next)` or `remove(previous)` interface defined in Task 1. Then append the immutable audit event with `result: "applied"`. If materialization fails, write a compensating disabled revision for the affected local record, append `result: "materialization-failed"`, and throw one generic `LibraryServiceError("storage_error")`. Do not leave an active record that was not materialized.

- [ ] **Step 5: Run service, schema, and persistence tests**

Run: `pnpm vitest run packages/library-management/test packages/persistence/test/library-record-store.test.ts packages/persistence/test/library-audit-store.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit the management service**

```bash
git add packages/library-management/src/service.ts packages/library-management/src/index.ts packages/library-management/test/service.test.ts
git commit -m "feat: add audited library management service"
```

## Task 4: Memory and Knowledge materialization with packaged defaults

**Files:**
- Create: `resources/knowledge/creative-briefing.v1.json`
- Create: `resources/knowledge/video-storytelling.v1.json`
- Create: `apps/desktop/src/utility/libraries/service.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx`
- Test: `apps/desktop/test/utility/library-service.test.ts`
- Test: `packages/agent-planning/test/context-assembler.test.ts`

**Interfaces:**
- Consumes: `FileMemoryStore`, `FileDocumentStore`, deterministic ingestion/retrieval, selected global/project scopes, managed records, and immutable JSON resources.
- Produces: active Memory entries, enabled Knowledge chunks, packaged/local merged catalog, and bounded cited Agent context.

- [ ] **Step 1: Add immutable default Knowledge resources**

Each resource has strict fields `collection_id`, `description`, `display_name`, `documents`, `schema_version: 1`, and `version: "1.0.0"`. Each document has `content`, `display_name`, and `document_id`. Keep each complete resource below 64 KiB and include practical, non-secret creation guidance. Add a contract test that parses without duplicate keys, verifies a stable SHA-256 digest, and rejects changes unless the reviewed fixture digest is updated.

- [ ] **Step 2: Write failing materialization and retrieval tests**

Create one global Memory, one project Memory, one default Knowledge document, one local Knowledge document, and one disabled default projection. Assert exact scope isolation, update/delete propagation, deterministic chunk IDs, retrieval limited to enabled scopes, and citations verified with `verifyCitation`. Assert full collection contents are absent from assembled context when only lower-scoring chunks fit the context budget.

- [ ] **Step 3: Run Utility and context tests**

Run: `pnpm vitest run apps/desktop/test/utility/library-service.test.ts packages/agent-planning/test/context-assembler.test.ts`

Expected: FAIL because managed materialization and default Knowledge loading are absent.

- [ ] **Step 4: Implement Memory materialization**

Map library scope to existing Memory scope exactly:

```ts
function memoryScope(scope: LibraryScopeV1): MemoryScopeV1 {
  return scope.kind === "global" ? "user:global" : `project:${scope.project_id}`;
}
```

Materialize an active Memory record as `MemoryEntryV1` with the same ID and a bounded value:

```ts
{
  content: record.content,
  name: record.name,
  origin: record.origin,
  revision: record.revision,
  updated_at: record.updated_at,
}
```

Disabled/delete removes that ID. Do not store prompts, Provider data, credentials, or audit details in the Memory value.

- [ ] **Step 5: Implement Knowledge collection/document materialization**

Load packaged resources into an immutable catalog in Utility. Convert each enabled document through the existing deterministic ingestion chunker and store chunks in `FileDocumentStore` using exact global/project Memory scopes. Prefix local materialized document IDs with the managed document ID and revision so an update writes the new set before deleting the prior revision's chunks. A disabled collection excludes all its packaged and local chunks. Restore rematerializes the packaged chunks. Retrieval continues through `DeterministicTokenRetriever`, and `citationForResult`/`verifyCitation` remain the citation authority.

When New Task invokes Agent planning, include `user:global` and the selected `project:<project_id>` context scope; keep imported ad-hoc documents in `user:local`. Deduplicate scopes and leave retrieval limits unchanged.

- [ ] **Step 6: Run Memory, Retrieval, Agent, and safety tests**

Run: `pnpm vitest run apps/desktop/test/utility/library-service.test.ts packages/agent-planning/test/context-assembler.test.ts packages/memory/test/memory-store.test.ts packages/retrieval/test/retriever.test.ts packages/retrieval/test/ingestion.test.ts`

Expected: PASS with deterministic citations and no complete-library injection.

- [ ] **Step 7: Commit Memory and Knowledge support**

```bash
git add resources/knowledge apps/desktop/src/utility/libraries/service.ts apps/desktop/src/utility/index.ts apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx apps/desktop/test/utility/library-service.test.ts packages/agent-planning/test/context-assembler.test.ts
git commit -m "feat: manage memory and knowledge libraries"
```

## Task 5: Dynamic Skill validation, local overrides, and activation

**Files:**
- Create: `packages/skills/src/dynamic-catalog.ts`
- Modify: `packages/skills/src/index.ts`
- Modify: `packages/agent-planning/src/context-assembler.ts`
- Modify: `packages/agent-planning/src/index.ts`
- Modify: `apps/desktop/src/utility/libraries/service.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `packages/skills/test/dynamic-catalog.test.ts`
- Test: `packages/agent-planning/test/context-assembler.test.ts`
- Test: `apps/desktop/test/utility/library-service.test.ts`

**Interfaces:**
- Consumes: current `ToolRegistry`, known Pipeline references, packaged Skill manifests, local managed Skill records, and `SkillManifestV1` validation.
- Produces: `SkillCatalogPort`, `DynamicSkillCatalog`, validation issues, and atomic catalog replacement after approved activation.

- [ ] **Step 1: Write failing catalog and validation tests**

Assert initial packaged lookup, sorted list, atomic replacement, failed replacement retaining the prior catalog, unknown Tool issue, unknown Pipeline issue, invalid retrieval scope issue, active duplicate identity issue, disabled override exclusion, and ContextAssembler observing the new active version without reconstruction.

- [ ] **Step 2: Run Skill and Agent planning tests**

Run: `pnpm vitest run packages/skills/test/dynamic-catalog.test.ts packages/agent-planning/test/context-assembler.test.ts apps/desktop/test/utility/library-service.test.ts`

Expected: FAIL because the catalog is immutable and ContextAssembler requires concrete `SkillRegistry`.

- [ ] **Step 3: Introduce a narrow dynamic catalog**

```ts
export interface SkillCatalogPort {
  list(): readonly { readonly id: string; readonly version: ContractVersion }[];
  resolve(reference: { readonly id: string; readonly version: ContractVersion }): SkillManifestV1 | undefined;
}

export class DynamicSkillCatalog implements SkillCatalogPort {
  #current: SkillRegistry;

  constructor(initial: SkillRegistry) {
    this.#current = initial;
  }

  list() {
    return this.#current.list();
  }

  replace(next: SkillRegistry): void {
    this.#current = next;
  }

  resolve(reference: { readonly id: string; readonly version: ContractVersion }) {
    return this.#current.resolve(reference);
  }
}
```

Change `ContextAssemblerDependencies.skills` from `SkillRegistry` to this structural port. This removes a concrete dependency without changing assembled context shapes.

- [ ] **Step 4: Validate Skill drafts before activation**

The Utility Skill validation adapter parses `skillManifestSchema`, constructs a candidate `SkillRegistry` with the current Tool registry, verifies the optional Pipeline exists in the fixed supported Pipeline set, checks every retrieval scope maps to global/project/run/user scopes, and returns stable issue codes translated by Renderer. Draft upsert with issues is stored as `invalid`; it cannot activate. Activation always enters the explicit human approval flow for an Agent actor. Human-approved activation rebuilds a complete registry from enabled packaged Skills plus active local records, then atomically replaces `DynamicSkillCatalog`.

- [ ] **Step 5: Run Skill, planning, and library tests**

Run: `pnpm vitest run packages/skills/test packages/agent-planning/test/context-assembler.test.ts apps/desktop/test/utility/library-service.test.ts`

Expected: PASS; invalid drafts remain inspectable and other Skills continue to resolve.

- [ ] **Step 6: Commit dynamic Skill support**

```bash
git add packages/skills/src/dynamic-catalog.ts packages/skills/src/index.ts packages/skills/test/dynamic-catalog.test.ts packages/agent-planning/src/context-assembler.ts packages/agent-planning/src/index.ts packages/agent-planning/test/context-assembler.test.ts apps/desktop/src/utility/libraries/service.ts apps/desktop/src/utility/index.ts apps/desktop/test/utility/library-service.test.ts
git commit -m "feat: manage validated skill activation"
```

## Task 6: Narrow Agent library Tools and human approval

**Files:**
- Create: `packages/tools/src/library-tools.ts`
- Modify: `packages/tools/src/index.ts`
- Create: `resources/skills/library-management.v1.json`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `packages/tools/test/library-tools.test.ts`
- Test: `tests/contract/tool-skill.contract.test.ts`
- Test: `apps/desktop/test/utility/library-service.test.ts`

**Interfaces:**
- Consumes: a narrow `AgentLibraryManagementPort`, managed Renderer-free projections, Tool executor approval/cancellation/trace context, and library service actor enforcement.
- Produces: `library.read`, `library.draft-upsert`, and `library.change-request` Tool definitions plus a packaged declarative management Skill.

- [ ] **Step 1: Write failing Tool policy tests**

Assert `library.read` is `sideEffect: "none"`, `approval: "never"`, `idempotency: "safe"`; the two write Tools are `sideEffect: "local-write"`, `approval: "conditional"`, and `idempotency: "keyed"`. Reject unknown operation kinds, raw content above the managed limits, credentials, filesystem/path fields, and an actor field supplied by the model. Assert delete/activate returns `approval_required` rather than applying the change.

- [ ] **Step 2: Run Tool and Skill tests**

Run: `pnpm vitest run packages/tools/test/library-tools.test.ts tests/contract/tool-skill.contract.test.ts`

Expected: FAIL because library Tools are absent.

- [ ] **Step 3: Define the narrow Agent port and Tools**

```ts
export interface AgentLibraryRecordSummary {
  readonly id: string;
  readonly kind: "knowledge" | "memory" | "skill";
  readonly revision: number;
  readonly status: "active" | "disabled" | "draft" | "invalid";
  readonly updated_at: string;
}

export type AgentLibraryMutationInput =
  | {
      readonly expected_revision: number | null;
      readonly operation: "draft-upsert";
      readonly record: Readonly<Record<string, unknown>>;
      readonly record_id: string;
    }
  | {
      readonly expected_revision: number;
      readonly operation: "activate" | "delete" | "disable" | "restore";
      readonly record_id: string;
    };

export type AgentLibraryMutationOutput =
  | { readonly record_id: string; readonly revision: number; readonly status: "applied" }
  | { readonly approval_id: string; readonly status: "approval_required" }
  | { readonly record_id: string; readonly status: "conflict" | "invalid" };

export interface AgentLibraryManagementPort {
  list(input: {
    readonly kind: "knowledge" | "memory" | "skill";
    readonly limit: number;
    readonly scope: { readonly kind: "global" } | { readonly kind: "project"; readonly project_id: string };
  }): Promise<readonly AgentLibraryRecordSummary[]>;
  mutate(input: AgentLibraryMutationInput): Promise<AgentLibraryMutationOutput>;
}
```

Tool input never includes actor, approval ID, root path, storage namespace, or executable content. Define the small input/output projections locally in `library-tools.ts`; the Tools package does not depend on `@onepix/library-management`, which prevents a cycle through Skills. The Tool closure calls the port, whose Utility adapter translates to managed commands and always sets actor to `agent`. `library.draft-upsert` permits Memory create/update, Knowledge local draft create/update, and Skill draft create/update. `library.change-request` permits delete, disable, restore, and activate but returns a pending approval projection until a human acts in the UI. Trace policy is `summary-only` for write Tools so full Memory/Knowledge content does not enter trace.

- [ ] **Step 4: Add the declarative management Skill**

`resources/skills/library-management.v1.json` uses `schema_version: 1`, `version: "1.0.0"`, `approval_policy: "explicit-before-start"`, and allows only the three library Tools at `1.0.0`. Instructions state that destructive requests are proposals until human approval. Input/output schemas use only the portable JSON Schema subset. Register these Tool definitions alongside `createMediaToolDefinitions()` and include their metadata in `createAgentToolMetadata()`.

- [ ] **Step 5: Run Tool executor, Skill, and service safety tests**

Run: `pnpm vitest run packages/tools/test/library-tools.test.ts packages/tools/test/tool-executor.test.ts packages/skills/test/skill-registry.test.ts tests/contract/tool-skill.contract.test.ts apps/desktop/test/utility/library-service.test.ts`

Expected: PASS; Agent operations cannot bypass revision, audit, or human approval.

- [ ] **Step 6: Commit Agent management Tools**

```bash
git add packages/tools/src/library-tools.ts packages/tools/src/index.ts packages/tools/test/library-tools.test.ts resources/skills/library-management.v1.json apps/desktop/src/utility/index.ts tests/contract/tool-skill.contract.test.ts
git commit -m "feat: add audited agent library tools"
```

## Task 7: Utility ownership, strict IPC, and Preload API

**Files:**
- Create: `packages/contracts/src/library.ts`
- Modify: `packages/contracts/package.json`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/utility.ts`
- Create: `apps/desktop/src/main/library-utility-client.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/package.json`
- Test: `packages/contracts/test/library.test.ts`
- Test: `apps/desktop/test/library-utility-client.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: `LibraryManagementService`, current Utility command/event envelope, and trusted-sender IPC router.
- Produces: strict `OnePixApi.library` human operations with bounded Renderer projections.

- [ ] **Step 1: Write failing contract and correlation tests**

Test list/get/upsert/delete/disable/restore/activate/approve/deny requests, strict unknown-key rejection, 100-item page cap, sanitized validation issue codes, no record-store namespace, no absolute path, no raw audit content, request timeout, abort, Utility generation disposal, stale response suppression, and response type correlation.

- [ ] **Step 2: Run contract and client tests**

Run: `pnpm vitest run packages/contracts/test/library.test.ts apps/desktop/test/library-utility-client.test.ts`

Expected: FAIL because library transport is absent.

- [ ] **Step 3: Define Renderer-safe contract projections**

Add `"@onepix/library-management": "workspace:*"` to `packages/contracts/package.json` and re-export only the result types required by Renderer contracts. Add the same workspace dependency to `apps/desktop/package.json` for Utility/Main composition; do not add it to Renderer imports.

Expose summaries with `id`, `kind`, `display_name`, `origin`, `revision`, `scope`, `status`, `updated_at`, and `version` where applicable. Detail values contain Memory content, Knowledge document content, or declarative Skill manifest only after the existing secret-safe schemas parse them. Audit projection contains actor, action, timestamp, result, and digests; it excludes record bodies.

Define and export these exact public types through strict Zod schemas:

```ts
export interface RendererLibraryListQueryV1 {
  readonly kind: "knowledge" | "memory" | "skill";
  readonly limit: number;
  readonly offset: number;
  readonly origin?: "agent-created" | "human-created" | "packaged";
  readonly scope?: LibraryScopeV1;
  readonly search?: string;
  readonly status?: "active" | "disabled" | "draft" | "invalid";
}

export interface RendererLibraryPageV1 {
  readonly items: readonly RendererLibrarySummaryV1[];
  readonly schema_version: 1;
  readonly total: number;
}

export interface RendererLibraryDetailV1 {
  readonly audit: readonly RendererLibraryAuditV1[];
  readonly record: ManagedLibraryRecordV1;
  readonly schema_version: 1;
}

export type RendererLibraryDraftV1 =
  | {
      readonly content: string;
      readonly kind: "memory";
      readonly name: string;
      readonly scope: LibraryScopeV1;
    }
  | {
      readonly description: string;
      readonly display_name: string;
      readonly kind: "knowledge-collection";
      readonly packaged_ref?: { readonly id: string; readonly version: string };
      readonly scope: LibraryScopeV1;
      readonly version: string;
    }
  | {
      readonly collection_id: string;
      readonly content: string;
      readonly display_name: string;
      readonly kind: "knowledge-document";
      readonly scope: LibraryScopeV1;
    }
  | {
      readonly kind: "skill";
      readonly manifest: SkillManifestV1;
      readonly packaged_ref?: { readonly id: string; readonly version: string };
      readonly scope: LibraryScopeV1;
    };

export interface RendererLibraryMutationRequestV1 {
  readonly expected_revision: number | null;
  readonly operation: "activate" | "delete" | "disable" | "restore" | "upsert";
  readonly record?: RendererLibraryDraftV1;
  readonly record_id: string;
  readonly schema_version: 1;
}
```

Implement `RendererLibraryDraftV1` as a discriminated strict Zod union keyed by `kind`. The Renderer mutation schema ignores no unknown fields and never accepts `actor`, `origin`, revision timestamps, audit digests, or `approval_id`; Utility derives them from the trusted human route and current record.

Add these channels:

```ts
libraryList: "library:list",
libraryGet: "library:get",
libraryMutate: "library:mutate",
libraryApprove: "library:approve",
libraryDeny: "library:deny",
libraryHistory: "library:history",
```

Renderer mutation request omits actor. Main/Utility route marks these calls `human`. Agent Tools call the service directly and mark `agent`.

- [ ] **Step 4: Implement Utility commands/events and correlated client**

Add `library.list`, `library.get`, `library.mutate`, `library.approve`, `library.deny`, and `library.history` to `utilityCommandSchema`; add matching success events plus a sanitized `library.failed` event. Follow `HistoryUtilityClient` generation, abort, issued-ID, expected-event, and timeout patterns, with a 30-second read timeout and 5-minute mutation timeout. Utility runtime dispatches to its single `LibraryManagementService` instance.

- [ ] **Step 5: Expose the Preload surface**

```ts
library: {
  approve(approvalId: string): Promise<LibraryMutationResultV1>;
  deny(approvalId: string): Promise<{ readonly denied: true }>;
  get(recordId: string): Promise<RendererLibraryDetailV1>;
  history(recordId: string): Promise<readonly RendererLibraryAuditV1[]>;
  list(query: RendererLibraryListQueryV1): Promise<RendererLibraryPageV1>;
  mutate(request: RendererLibraryMutationRequestV1): Promise<LibraryMutationResultV1>;
};
```

Every method validates before invoke and validates the returned response. Add generic localized Preload error mappings without including input content or parser diagnostics.

- [ ] **Step 6: Run transport, sender, and security tests**

Run: `pnpm vitest run packages/contracts/test/library.test.ts packages/contracts/test/ipc.test.ts apps/desktop/test/library-utility-client.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/sender-policy.test.ts tests/contract/ipc.contract.test.ts`

Expected: PASS.

- [ ] **Step 7: Commit library transport**

```bash
git add packages/contracts/package.json packages/contracts/src/library.ts packages/contracts/src/ipc.ts packages/contracts/src/index.ts packages/contracts/src/utility.ts packages/contracts/test/library.test.ts apps/desktop/package.json apps/desktop/src/main/library-utility-client.ts apps/desktop/src/utility/runtime.ts apps/desktop/src/main/ipc-handlers.ts apps/desktop/src/main/index.ts apps/desktop/src/preload/api.ts apps/desktop/test/library-utility-client.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
git commit -m "feat: expose managed library API"
```

## Task 8: Shared Library workbench and three configuration surfaces

**Files:**
- Create: `apps/desktop/src/renderer/src/features/libraries/LibraryWorkbench.tsx`
- Create: `apps/desktop/src/renderer/src/features/libraries/MemoryWorkbench.tsx`
- Create: `apps/desktop/src/renderer/src/features/libraries/KnowledgeWorkbench.tsx`
- Create: `apps/desktop/src/renderer/src/features/libraries/SkillWorkbench.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx`
- Modify: `apps/desktop/src/renderer/src/features/workspace/WorkspaceContextPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/library-workbench.test.tsx`
- Test: `apps/desktop/test/renderer/memory-workbench.test.tsx`
- Test: `apps/desktop/test/renderer/knowledge-workbench.test.tsx`
- Test: `apps/desktop/test/renderer/skill-workbench.test.tsx`

**Interfaces:**
- Consumes: `OnePixApi["library"]`, project summaries for scope filters, workspace route selection, and Renderer library projections.
- Produces: dense list/filter/detail editors with conflict, validation, approval, empty, loading, and error states.

- [ ] **Step 1: Write failing shared-layout tests**

For each bottom navigation item, assert central heading/New/search/filter/list and right detail editor. Verify exact order `记忆`, `知识库`, `技能库`, `设置`, no `配置` title, 32 px inputs/buttons, Pencil/Trash2 icon-only row actions, keyboard names/tooltips, one selected row, and all states contained within the active surface.

- [ ] **Step 2: Run workbench tests**

Run: `pnpm vitest run apps/desktop/test/renderer/library-workbench.test.tsx apps/desktop/test/renderer/memory-workbench.test.tsx apps/desktop/test/renderer/knowledge-workbench.test.tsx apps/desktop/test/renderer/skill-workbench.test.tsx`

Expected: FAIL because the library surfaces are absent.

- [ ] **Step 3: Implement the controlled shared workbench**

```ts
export interface LibraryWorkbenchProps {
  readonly actions: React.ReactNode;
  readonly detail: React.ReactNode;
  readonly filters: React.ReactNode;
  readonly heading: string;
  readonly list: React.ReactNode;
  readonly loading: boolean;
  readonly onSearchChange(value: string): void;
  readonly search: string;
}
```

Central owns heading, compact New action, search/filters, and scrollable table/list. `WorkspaceContextPanel` receives the detail editor. Keep draft editor state keyed by `{ record_id, revision }`; if a conflict returns, retain user fields, show current revision beside them, and require explicit retry after the user chooses current or draft values.

- [ ] **Step 4: Implement Memory behavior**

Filters are scope, origin, and updated time. Columns are name, scope, origin, updated time, and icon actions. Detail editor owns name, content, and scope. Render origin labels exactly `人工添加`, `Agent 添加`, and `Agent 更新` based on origin plus audit history. Human create/update submits exact expected revision; delete opens a confirmation.

- [ ] **Step 5: Implement Knowledge behavior**

Central first lists collections and then selected collection documents. Mark packaged defaults, local overrides, disabled defaults, global/project scope, and version. Editing packaged content creates an explicit local override form. Trash2 on a packaged default says `停用本地投影`; Restore removes the local disabled/override projection. Detail includes bounded document content and citation/retrieval status, never a filesystem path.

- [ ] **Step 6: Implement Skill behavior and approvals**

List source, status, version, Pipeline, Tools, retrieval scopes, and validation result. Detail edits only fields in `SkillManifestV1`; use JSON textareas for portable input/output schemas and parse on change without executing content. Invalid save remains `草稿无效`, renders stable validation issues, and disables Activate. Agent pending operations render Approve and Deny with the exact actor/action summary. Activation remains disabled until validation passes and approval is applied.

- [ ] **Step 7: Run component, localization, and keyboard tests**

Run: `pnpm vitest run apps/desktop/test/renderer/library-workbench.test.tsx apps/desktop/test/renderer/memory-workbench.test.tsx apps/desktop/test/renderer/knowledge-workbench.test.tsx apps/desktop/test/renderer/skill-workbench.test.tsx apps/desktop/test/localization.test.ts apps/desktop/test/renderer-localization.test.tsx`

Expected: PASS.

- [ ] **Step 8: Commit configuration workbenches**

```bash
git add apps/desktop/src/renderer/src/features/libraries apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx apps/desktop/src/renderer/src/features/workspace/WorkspaceContextPanel.tsx apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/library-workbench.test.tsx apps/desktop/test/renderer/memory-workbench.test.tsx apps/desktop/test/renderer/knowledge-workbench.test.tsx apps/desktop/test/renderer/skill-workbench.test.tsx
git commit -m "feat: add memory knowledge and skill workbenches"
```

## Task 9: Shared settings snapshot and System/Light/Dark themes

**Files:**
- Create: `packages/contracts/src/settings.ts`
- Modify: `packages/contracts/src/index.ts`
- Create: `apps/desktop/src/renderer/src/settings/SettingsProvider.tsx`
- Create: `apps/desktop/src/renderer/src/theme/ThemeProvider.tsx`
- Create: `apps/desktop/src/renderer/src/features/settings/ThemePreference.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/LocaleProvider.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Test: `apps/desktop/test/renderer/settings-provider.test.tsx`
- Test: `apps/desktop/test/renderer/theme-provider.test.tsx`
- Test: `apps/desktop/test/settings-service.test.ts`

**Interfaces:**
- Consumes: existing ordinary settings API and `matchMedia("(prefers-color-scheme: dark)")`.
- Produces: `SettingsProvider`, `useSettings`, `ThemeProvider`, `useTheme`, and `ThemePreference`.

- [ ] **Step 1: Write failing no-clobber and theme tests**

Start with `{ ui_language: "zh-CN", ui_theme: "system",
workspace_sidebar_width: 220, workspace_context_width: 260, ordinary: true }`.
Trigger queued language, theme, and workspace-width changes before the first save
resolves; assert the final persisted object contains every latest preference and
`ordinary`. Test invalid/non-finite/out-of-range widths defaulting or clamping,
system dark/light change events, fixed Light/Dark ignoring later OS events,
immediate `document.documentElement.dataset.theme` updates, persistence failure
rolling back to last saved preference, and listener cleanup.

- [ ] **Step 2: Run settings and theme tests**

Run: `pnpm vitest run apps/desktop/test/renderer/settings-provider.test.tsx apps/desktop/test/renderer/theme-provider.test.tsx apps/desktop/test/settings-service.test.ts`

Expected: FAIL because language owns a private settings snapshot and no theme context exists.

- [ ] **Step 3: Define typed preferences and one snapshot owner**

```ts
export const themePreferenceSchema = z.enum(["system", "light", "dark"]);
export type ThemePreference = z.infer<typeof themePreferenceSchema>;
export const workspacePanelPreferencesSchema = z.object({
  workspace_sidebar_width: z.number().int().min(184).max(360),
  workspace_context_width: z.number().int().min(220).max(480),
}).strict();

export interface SettingsContextValue {
  readonly error: "load" | "save" | undefined;
  readonly saving: boolean;
  readonly snapshot: Readonly<Record<string, unknown>>;
  readonly state: "error" | "loading" | "ready";
  patch(values: Readonly<Record<string, unknown>>): Promise<void>;
  retry(): void;
}
```

`SettingsProvider` loads once, retains one current snapshot ref, serializes writes, and merges each queued patch against the latest successful or optimistic snapshot at execution time. On failure, restore the last persisted snapshot and expose one inline error. Refactor `LocaleProvider` to read `ui_language` and call `patch({ ui_language: next })`; remove its independent settings get/update queue.

The workspace shell reads the two typed width preferences and writes them only
after a drag/keyboard resize commits, not on every pointer move. It re-clamps
them against the current viewport to preserve the central 640 px minimum. Panel
widths are ordinary UI settings; they contain no path, task, project, or
Provider data.

- [ ] **Step 4: Implement effective theme and tokens**

`ThemeProvider` reads `ui_theme`, defaults invalid/missing values to `system`, subscribes to `matchMedia("(prefers-color-scheme: dark)")` only while System is selected, and sets `data-theme` to effective `light` or `dark`. `ThemePreference` is a three-button 32 px segmented control using labels `跟随系统`, `浅色`, and `深色` in Chinese.

Define semantic tokens:

```css
:root,
:root[data-theme="light"] {
  --color-page: #eef1ee;
  --color-surface: #ffffff;
  --color-surface-subtle: #f6f8f6;
  --color-text: #17201f;
  --color-text-muted: #66716f;
  --color-border: #d8dfdc;
  --color-accent: #1f756b;
  --color-danger: #b42318;
}

:root[data-theme="dark"] {
  --color-page: #111514;
  --color-surface: #191f1e;
  --color-surface-subtle: #222927;
  --color-text: #edf3f1;
  --color-text-muted: #a8b4b0;
  --color-border: #35403d;
  --color-accent: #5eb5a8;
  --color-danger: #ff8a80;
}
```

Replace literal layout colors in `app.css` with these tokens. Do not apply theme tokens to generated media canvas or Template render payloads.

- [ ] **Step 5: Run settings, theme, Renderer, and layout tests**

Run: `pnpm vitest run apps/desktop/test/renderer/settings-provider.test.tsx apps/desktop/test/renderer/theme-provider.test.tsx apps/desktop/test/settings-service.test.ts apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx && pnpm test:renderer-layout`

Expected: PASS in Light, Dark, and System fixtures.

- [ ] **Step 6: Commit theme support**

```bash
git add packages/contracts/src/settings.ts packages/contracts/src/index.ts apps/desktop/src/renderer/src/settings/SettingsProvider.tsx apps/desktop/src/renderer/src/theme/ThemeProvider.tsx apps/desktop/src/renderer/src/features/settings/ThemePreference.tsx apps/desktop/src/renderer/src/localization/LocaleProvider.tsx apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/renderer/settings-provider.test.tsx apps/desktop/test/renderer/theme-provider.test.tsx apps/desktop/test/settings-service.test.ts
git commit -m "feat: add persistent system light and dark themes"
```

## Task 10: Configuration acceptance and full regression gate

**Files:**
- Modify: `apps/desktop/test/fixtures/renderer-layout-electron-preload.cjs`
- Create: `tests/e2e/configuration-libraries.electron.spec.ts`
- Create: `tests/e2e/theme-settings.electron.spec.ts`
- Modify only implementation files from Tasks 1-9 when a gate exposes a defect.

**Interfaces:**
- Consumes: all managed library, Tool, IPC, Renderer, and theme interfaces.
- Produces: complete acceptance evidence for the approved V5 configuration design.

- [ ] **Step 1: Extend deterministic Electron fixtures**

Add strict in-memory fixture behavior for Memory, Knowledge, Skill, audit, conflict, validation, approval, disable/restore, and ordinary theme settings. Keep fixture projections bounded and secret-free.

- [ ] **Step 2: Add end-to-end configuration flows**

Cover these exact flows:

1. human creates, edits, searches, filters, and deletes global/project Memory;
2. Agent draft upsert appears with `Agent 添加`, Agent delete requires human approval, denial leaves the record unchanged;
3. default Knowledge returns cited chunks, edit creates a local override, disable removes retrieval, restore re-enables packaged content;
4. local Knowledge document CRUD preserves revision conflict draft;
5. Skill draft with unknown Tool stays invalid, corrected draft validates, Agent activation waits for approval, approved activation enters the active catalog;
6. built-in Skill disable/restore never changes packaged resource bytes;
7. System follows OS dark/light, fixed Light/Dark remain fixed, and preference restores after application restart;
8. resized sidebar/context widths restore after restart, clamp safely on a
   smaller display, and never clobber concurrent language/theme writes;
9. configuration navigation stays pinned below a long scrolling project list at wide, medium, and compact widths.

- [ ] **Step 3: Run focused library and theme suites**

Run:

```bash
pnpm vitest run \
  packages/library-management/test \
  packages/persistence/test/library-record-store.test.ts \
  packages/persistence/test/library-audit-store.test.ts \
  packages/skills/test/dynamic-catalog.test.ts \
  packages/tools/test/library-tools.test.ts \
  packages/contracts/test/library.test.ts \
  apps/desktop/test/utility/library-service.test.ts \
  apps/desktop/test/library-utility-client.test.ts \
  apps/desktop/test/renderer/library-workbench.test.tsx \
  apps/desktop/test/renderer/memory-workbench.test.tsx \
  apps/desktop/test/renderer/knowledge-workbench.test.tsx \
  apps/desktop/test/renderer/skill-workbench.test.tsx \
  apps/desktop/test/renderer/settings-provider.test.tsx \
  apps/desktop/test/renderer/theme-provider.test.tsx
pnpm playwright test tests/e2e/configuration-libraries.electron.spec.ts tests/e2e/theme-settings.electron.spec.ts
```

Expected: PASS.

- [ ] **Step 4: Run complete repository gates**

Run: `pnpm typecheck && pnpm test && pnpm agent-skills:check && pnpm migration:scan && pnpm --filter @onepix/desktop build`

Expected: PASS; generated Skill assets are current and no legacy runtime is introduced.

- [ ] **Step 5: Scan production sources for forbidden authority and secrets**

Run:

```bash
git diff --check
rg -n "require\(|node:fs|child_process|root_path|api_key|authorization|bearer|password|secret|token" \
  resources/knowledge \
  resources/skills/library-management.v1.json \
  apps/desktop/src/renderer/src/features/libraries
```

Expected: `git diff --check` exits 0; the scan finds no executable authority, absolute root field, or credential-bearing content in packaged libraries or Renderer library code.

- [ ] **Step 6: Commit acceptance coverage**

```bash
git add apps/desktop/test/fixtures/renderer-layout-electron-preload.cjs tests/e2e/configuration-libraries.electron.spec.ts tests/e2e/theme-settings.electron.spec.ts
git commit -m "test: cover configuration libraries and themes"
```
