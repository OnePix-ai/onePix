# Task 8 report — Shared library workbench and configuration surfaces

Status: **DONE / READY**

## Scope

Implemented the shared Renderer library workbench and the Memory, Knowledge,
and Skill configuration surfaces. The central workspace owns the compact
heading/actions/search/filter/list surface; the existing right context panel
owns the selected record editor. The bottom navigation remains in the exact
order `记忆`, `知识库`, `技能库`, `设置`, with no `配置` heading.

The controller-authorized approval-query closure adds a read-only persisted
pending-approval route through persistence, library management, contracts,
Utility, Main IPC, and Preload. It reads the existing durable approval
authority and does not introduce a Renderer cache or second write authority.

## Renderer behavior and safety

- Shared controls and icon-only Pencil/Trash2 actions are 32 px and retain
  accessible names and tooltips. Loading, empty, error, validation, approval,
  and conflict states remain inside the active library surface.
- Right-detail publication is keyed by record ID and revision, preserves local
  editor state through conflict choices, and republishes translated JSX when
  the effective locale changes without resetting the draft.
- Library query changes clear the previous page, selection, and detail before
  the new scope/search result resolves. Failure therefore cannot expose a
  prior scope's list or right detail under a new filter.
- Detail/audit enrichment uses six workers, generation guards, and stale-work
  cancellation. Even a 100-row page stays well below the transport's 64
  pending/active-operation limit when selected-detail and approval reads are
  included.
- Renderer production code uses only `OnePixApi.library` and pure shared
  schemas. It imports no Node/Electron/filesystem surface, creates no arbitrary
  IPC channel, executes no edited JSON, and displays no filesystem path.

## Memory, Knowledge, and Skill semantics

- Memory scope/origin/updated-time filters and dense rows are implemented.
  Every visible Agent-origin row loads its bounded audit history. A non-null
  previous digest on an Agent applied/approval-required upsert distinguishes
  `Agent 更新` from the initial `Agent 添加`; human rows remain `人工添加`.
  Upsert/delete use exact revisions, delete is confirmed, and both draft and
  current conflict choices include name, content, and scope.
- Knowledge lists collections before only the selected collection's documents.
  It distinguishes packaged defaults, local overrides, disabled packaged
  projections, and local-only records. Packaged content uses explicit local
  override/disable/restore semantics, while local-only Trash2 performs a
  confirmed delete. Retrieval status accounts for document and parent
  collection status; bounded document content and managed citation status are
  shown without paths.
- Skill rows show source, status, version, Pipeline, Tools, retrieval scopes,
  and stable validation results. JSON textareas are parsed as data and the
  complete draft is checked with the existing `skillManifestSchema` before any
  invocation. Invalid portable schemas/tool references remain `草稿无效` and
  disable Save/Activate. Activation also fails closed while persisted approval
  state is loading or unavailable, is disabled for matching pending/active
  records, and becomes available only after a successful authority snapshot.
  Approval, denial, invalid, and conflict outcomes remain visible; successful
  approval refreshes both approval authority and Skill data.

## Persisted pending-approval boundary

- The file approval store lists the real `managed-library-approvals`
  namespace, filters candidate bodies and expired entries, sorts
  deterministically, and enforces a maximum of 100.
- The Renderer projection contains only schema version, approval ID, fixed
  Agent actor, operation, record ID, expected revision, and bounded timestamps.
  Candidate records, record bodies, paths, namespaces, command digests, and
  audit internals do not cross Utility, IPC, or Preload.
- The new `library:pending` channel is part of the closed IPC allowlist and is
  validated at contracts, client correlation, Main handler, and Preload
  boundaries.

## TDD and review evidence

- The four component modules began with import/module failures, then reached
  GREEN through shared layout, Memory, Knowledge, and Skill behavior tests.
- Review RED tests reproduced incorrect non-selected Memory origin, a real
  approved-Agent audit sequence, 70-row enrichment saturation, parseable but
  invalid Skill JSON, disabled-collection retrieval, local-only Knowledge
  projection misuse, incomplete conflict scope choice, stale approval results,
  locale-stale right detail, cross-scope stale page/detail, and pending-authority
  fail-open behavior. All are now GREEN.
- The flaky semantic-test pattern that waited for the first empty detail
  publication was removed. Memory, Knowledge, and Skill tests render the
  published right detail through a stateful host and wait for the real form or
  document content.
- Specification and quality reviewers performed bounded re-reviews of their
  proven Critical/Important findings. Both returned **READY**.

## Fresh verification

- Prescribed Task 8 component/localization suite: 6 files, 33/33 passed with
  one worker.
- Renderer App integration: 65/65 passed with one worker.
- Persisted approval, library management, complete contracts, Utility, Main,
  and Preload suite: 16 files, 394/394 passed with one worker.
- Broad desktop suite excluding only the two independently proven unrelated
  files: 115 files, 1,594/1,594 passed. The exclusions are
  `provider-workflow-host.test.ts` (sandbox `listen EPERM`) and
  `renderer-layout-runtime.test.ts` (pre-existing stale media-preview selector).
- Full workspace TypeScript through the established absolute compiler: exit 0.
- `git diff --check`: exit 0.
- The requested `pnpm` command was attempted first. Offline dependency
  reconstruction retried registry access and failed with DNS `ENOTFOUND`, so
  the established absolute Vitest and TypeScript entries were used.

This report does not modify the controller-owned `progress.md`.
