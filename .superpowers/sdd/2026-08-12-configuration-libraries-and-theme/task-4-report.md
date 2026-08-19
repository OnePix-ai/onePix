# Task 4 report — Memory and Knowledge materialization

Status: **DONE / READY**

## Scope

Added two reviewed immutable Knowledge resources, a Utility-owned library
materializer, startup hydration from persisted local projections, and explicit
global/selected-project/local Agent context scopes. The parent-authorized narrow
scope extensions thread the selected project through `NewTaskWorkspace` and
`TaskWorkspace`, and add a persistence-owned projection index plus its focused
tests. No Foundation, native, release, or progress-ledger file was changed.

## Behavior and safety

- Packaged Knowledge is strict, duplicate-key rejected, below 64 KiB per file,
  digest pinned, recursively immutable, and statically bundled into Utility.
  Packaged startup does not depend on an Electron `extraResources` path.
- Memory maps exactly to `user:global` or `project:<project_id>` and stores only
  `content`, `name`, `origin`, `revision`, and `updated_at`.
- Knowledge uses deterministic ingestion, exact scopes, verified citations, and
  local revision identities. New revisions are written before prior revisions
  are removed; materialization failures compensate in reverse and restore the
  previous projection. Collection transitions cannot remain half enabled.
- Startup first merges persisted local records over packaged defaults. Disabled
  packaged/local collections remain disabled after restart, stale revisions and
  previous-kind chunks are removed, and packaged restore rematerializes the
  packaged fallback even across a same-ID kind change.
- Local chunks have a strict persistent ownership index in the independent
  `managed-library-document-projections` namespace. The index records exact
  record ID, safe revision, scope, and chunk IDs before writes. Cleanup never
  guesses by prefix, preserves same-ID Agent imports, pins repository directory
  identities, rejects corrupt indexes and root replacement, and retains cleanup
  authority after interrupted or `failed + ownership` writes.
- Agent planning always requests `user:global`, adds the selected project scope,
  preserves imported `user:local`, and deduplicates all scopes. Context assembly
  remains bounded and cited; lower-scoring/full-library content is not injected.

## TDD evidence

- Initial RED: the new Utility suite failed because the library service/module
  did not exist; focused implementation reached GREEN.
- Resource byte-boundary, bundled static catalog, selected-project scope,
  restart hydration, transactional collection/revision rollback, kind changes,
  real packaged restore, ownership isolation, corrupt/root-replaced index, safe
  revision, cross-scope cleanup, interrupted registration, and
  `failed + ownership` durability each received a failing regression before its
  fix. The final injected `failed + ownership` case changed from an unexpected
  resolve to 1/1 GREEN.
- Final Utility plus persistence durability suites: 30/30 passed.

## Verification

- Exact brief command via the existing absolute Vitest entry: 5 files, 39/39
  passed.
- Task 4 plus adjacent Memory/Retrieval/Renderer/persistence regression: 11
  files, 90/90 passed.
- Full workspace TypeScript build via the existing absolute `tsc`: exit 0.
- `git diff --check`: exit 0.
- Resource SHA-256 values:
  - `creative-briefing.v1.json` —
    `ff39ea441624337b77297288b38e25ce2146a92bc647297bd3e44e92c0ee7dfe`
    (1701 bytes)
  - `video-storytelling.v1.json` —
    `be6426477a252671ed90aeebd52f117564ccd95c87649948314098da8ec42123`
    (1551 bytes)
- Static scan found no prompt, Provider, credential, secret, audit, process
  execution, Electron, or React authority in the resources/materializer. The
  filesystem loader is limited to the reviewed development resource contract;
  production startup uses compile-time JSON imports.

The requested `pnpm` entry was attempted first, but offline dependency
reconstruction was blocked by DNS. Absolute Vitest and TypeScript entries from
the existing workspace installation were used. A direct Electron Vite
production build transformed 1698 modules, then the existing M5A candidate-root
gate rejected dependencies whose symlink targets resolve to
`/Users/wangyl/Code/onePix/node_modules`; no source compilation diagnostic was
reported.

## Review

Independent specification review: **READY**.

Independent security/quality review: **READY**. All prior Critical/Important
findings were corrected with RED/GREEN regressions, including bundled packaged
bytes, selected-project scopes, restart hydration, transactional compensation,
kind cleanup, stale revision ownership, foreign-document isolation, packaged
fallback restore, and `failed + ownership` compensation. No Critical or
Important finding remains.

This ignored report is intentionally uncommitted; the controller-owned progress
ledger was not changed.
