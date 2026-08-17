# Task 6 report — audited Agent library Tools

Status: **DONE / READY**

## Scope

Added the narrow `AgentLibraryManagementPort`, three versioned library Tool
definitions, a declarative packaged library-management Skill, and Utility-owned
composition over the existing `LibraryManagementService`. The controller
authorized one minimal review-driven extension to the existing reviewed-Skill
compiler and its direct M9 contract test. No Renderer, IPC, Foundation, native,
release, or progress-ledger file was changed.

## Tool and authority boundaries

- `library.read` is no-effect, never-approval, safe-idempotency and returns at
  most 100 summary projections. It exposes no record bodies or storage details.
- `library.draft-upsert` and `library.change-request` are conditional local
  writes, keyed-idempotency, and `summary-only`. Their explicit traces contain
  only operation, record ID, result status, and Tool operation; Memory,
  Knowledge, Skill bodies, and approval IDs never enter those traces.
- Public draft scope is one portable closed string: `global` or an exact
  `project_<26>` ID. Creation omits `expected_revision`; the Tool closure alone
  maps omission to the narrow port's `null`. Updates require a non-negative
  integer. Invalid scope combinations and string revisions therefore fail at
  public schema validation, before conditional approval or budget handling.
- Strict Tool input excludes actor, approval ID, root/path, namespace, and
  credential fields. Descriptor-safe JSON preflight recursively rejects secret
  keys/values, hostile objects, raw responses, cycles, and non-JSON data before
  the mutation port. Runtime checks enforce the managed UTF-8 byte limits and
  reject executable/path authority inside declarative Skill data.
- The Tools package defines only small local projections and does not depend on
  `@onepix/library-management`, Electron, React, Provider SDKs, or filesystem
  implementations.

## Utility and approval behavior

- Utility builds one registry containing the existing Media Tools plus all
  three library Tools, and publishes metadata for all six Tools.
- One Utility-owned `LibraryManagementService` composes file record, approval,
  audit, materialization, packaged Knowledge/Skill, and live Skill-catalog
  adapters. The narrow Agent adapter hard-codes `actor: "agent"`; its public
  input has no actor or approval proof field.
- Agent Memory create may apply through the reviewed service policy. Knowledge
  records are retained disabled drafts, Skills are retained draft/invalid, and
  active-version replacements remain approval gated. Agent delete, disable,
  restore, and activate return only `approval_required` until the human UI uses
  the later human approval transport. A model-supplied approval ID is rejected.
- Packaged Skills are immutable managed projections merged with packaged
  Knowledge. The new library-management Skill is itself visible to managed
  library operations and can only reference the three library Tools.

## Declarative Skill and reviewed gate

- `library-management.v1.json` is canonical declarative JSON with schema/version
  `1` / `1.0.0`, `explicit-before-start`, no Pipeline, no retrieval scopes, and
  exactly `library.read`, `library.draft-upsert`, and
  `library.change-request` at `1.0.0`.
- Instructions state that destructive operations remain proposals until human
  approval and prohibit credentials, storage paths, executable content, and
  approval identifiers.
- The reviewed-Skill compiler now pins the seventh file, its dedicated input
  schema ID and no-Pipeline/no-retrieval contract, and validates it against a
  registry containing both Media and Library Tool definitions. The M9 compiler
  gate reports seven canonical manifests.

## TDD evidence

- Initial absolute-Vitest RED: 2 files, 14 new failures / 6 existing passes;
  library Tool factory, schemas, and resource were absent.
- Focused Tool/Skill GREEN reached 20/20.
- Review-driven strict-schema RED reproduced invalid global/project scope
  combinations and a string revision being accepted; the narrowed portable
  public representation then passed 13/13.
- Review-driven M9 RED reproduced the exact gate failure: 3 contract failures
  with `Agent Skill file set differs from the reviewed catalog`. After the
  authorized compiler change and canonical write, the M9 contract passed 4/4
  and the direct compiler check reported seven manifests.
- The credential finding from the first spec review was verified as a false
  positive: `preflightSafeJsonValue` calls the recursive Agent history-safety
  scanner, the Bearer-token regression passes, and the mutation port records no
  call. The reviewer re-read this call chain and marked it addressed.

## Fresh verification

- Task 6 focused suite: 6 files, 148/148 passed with one worker.
- Tools, Skills, Library Management, Utility, and M9 adjacent suite: 9 files,
  201/201 passed with one worker.
- `node --import ./scripts/register-typescript-relative-loader.mjs scripts/compile-agent-skills.mjs --check`
  — `AGENT_SKILLS_CHECK_PASS manifests=7`.
- Full workspace TypeScript through the existing absolute compiler: exit 0.
- `git diff --check`: exit 0.
- The requested `pnpm vitest` command was attempted first. Workspace
  supply-chain dependency reconstruction attempted registry access and was
  blocked by offline DNS (`ENOTFOUND`), so the established absolute Vitest and
  TypeScript entries were used.

## Independent review

- Specification reviewer: **READY** after bounded re-review of secret handling,
  strict public schemas, and the authorized compiler extension.
- Quality/security reviewer: **READY** after the reviewed-Skill/M9 Important
  finding was fixed with RED/GREEN evidence and bounded re-review. No Critical
  or Important finding remains.

This report does not modify the controller-owned `progress.md`.
