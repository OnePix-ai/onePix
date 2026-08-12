# Task 4 Report: Confined project/global file service and preview protocol

## Status

Implemented the Main-only file projection and expiring `onepix-project://`
preview protocol from the Task 4 brief. Renderer-visible values are limited to
bounded labels, relative display paths, opaque IDs, schemas, and fixed preview
URLs.

## Implementation

- Added `ProjectFileService` with lazy project/global scans, deterministic
  directory-first Unicode ordering, 200-item pages, last-sort-key cursor
  grants, and a 5,000-node scope cap.
- Node and cursor grants bind to scope, project revision, canonical root, and
  root filesystem identity. Scope revision or root identity changes revoke
  retained grants; explicit invalidation also revokes preview grants.
- Hidden/private entries, symbolic links, hard links, special files, unsafe
  labels, and canonical escapes are excluded. File operations open with
  no-follow semantics and recheck pathname, handle, root, and revision
  identities before and after reads/imports.
- Text preview is UTF-8/control checked and capped at 65,536 bytes. Supported
  media is signature/hash verified and served only through five-minute opaque
  `onepix-project://` grants with bounded range responses and no-store
  headers.
- Task reference streams an authorized media handle into the existing resource
  import port. Agent reference reads only ingestion-supported bounded document
  formats, selects `user:global` or `project:<project_id>`, and validates
  the returned safe `AgentDocumentViewV1` scope.
- Registered `onepix-project` as secure, standard, streaming-only; it receives
  no Fetch, CORS, CSP-bypass, service-worker, or navigation privilege. CSP
  admits it only for image/media sources.

## TDD evidence

- Initial RED: both new suites failed because
  `project-file-service.ts` and `project-preview-protocol.ts` did not exist.
- First GREEN: 14/14 focused adversarial tests passed.
- Security review tests for root replacement, opaque-ID reuse, extension/type
  mismatch, and unsafe labels were observed failing (5 failures), implemented,
  and passed.
- Cursor representation was aligned with the brief to retain only the last
  emitted sort key; focused tests remained 19/19 green.

## Final verification

- `pnpm vitest run apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/security-policy.test.ts apps/desktop/test/protocols.test.ts`
  — 5 files, 140 tests passed.
- `pnpm typecheck` — passed.
- `git diff --check` — passed.

## Self-review

- Security/path disclosure: closed service errors have one fixed message; no
  successful renderer value or protocol response contains a root or candidate
  path.
- Races: grants record device/inode/link-count/size and canonical root identity;
  every open operation verifies before, during, and after consumption.
- Protocol: wrong digest/ID/extension, expiry, scope revision changes,
  byte-identical replacement, malformed URLs, and non-read methods fail closed.
- API surface: no Renderer, Preload, Electron startup, arbitrary IPC, Node,
  provider, or FFmpeg capability was added; Task 5 owns runtime wiring.

## Concerns

- Full-baseline environment failures remain those documented in the SDD ledger.
  Task 4 used the brief-focused tests, protocol/security regressions, and
  repository typecheck.

## Review fix round 1 (2026-08-13)

Addressed all review findings against `a3343f2827d8d6e7ee84cc330d731124ee093a9f`:

- Directory scans now stop at the 5,000-entry security boundary before stat or
  sort, count distinct indexed nodes per exact scope/root revision, and reuse
  stable node IDs on repeated pages. The boundary test also proves a full
  project index does not consume the independent global-workspace allowance.
- Nested directory grants and cursors retain the directory device/inode
  identity. Enumeration pins an opened directory handle and revalidates the
  pathname, handle, root, and revision before enumeration, after each child,
  and before paging.
- Task resource references validate supported extension/MIME/signature tuples
  while the authorized handle identity remains stable, before invoking import.
- Preview grants sweep on expiry, enforce hard global/per-scope active caps
  including in-flight grants, and replace the unbounded used-ID set with a
  fixed-size fail-closed Bloom quarantine. False positives can deny a future
  grant but cannot permit capability reuse.
- Preview requests revalidate root/revision/file identity before range parsing;
  stale grants therefore return 404 even when the Range header is invalid.
  C1 controls are rejected in labels and text alongside C0/DEL.
- Added real FIFO coverage (explicitly skipped where the platform lacks the
  POSIX primitive), invalid UTF-8/C0/C1 text, valid/invalid/stale ranges,
  Agent label/digest binding, media empty/mismatch/valid paths, and deterministic
  directory replacement/cursor tests.

### RED/GREEN evidence

- Scan boundary/repeat/nested identity tests: RED with three failures; GREEN
  with 3/3 focused tests and typecheck passing.
- Resource media magic and Agent binding tests: RED with three failures; GREEN
  with 3/3 focused tests and typecheck passing.
- Preview expiry/cap/non-reuse and range ordering tests: RED with two failures;
  GREEN with 3/3 focused tests and typecheck passing.
- C1/FIFO/text/range replacement tests: RED with three failures; GREEN with 4/4
  focused tests and typecheck passing.
- Cross-scope 5,000-node accounting test: RED with
  `PROJECT_FILE_SCAN_LIMIT` for the independent global scope; GREEN after
  per-root-revision accounting.
- Concurrent global-cap test: RED because two in-flight grants both fulfilled;
  GREEN after pending grants were included in capacity accounting.

### Review verification

- `pnpm vitest run apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts`
  — 2 files, 30 tests passed.
- `pnpm vitest run apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/security-policy.test.ts apps/desktop/test/protocols.test.ts`
  — 5 files, 151 tests passed.
- `pnpm typecheck` — passed.
- `git diff --check` — passed.

### Review self-check

- Security: scans, imports, Agent ingestion, and previews remain confined to
  opaque grants and verified root/file identities; no absolute path or root is
  returned to Renderer-visible contracts.
- Races: directory replacement is detected throughout enumeration and cursor
  continuation; preview capacity reserves in-flight work and stale file/root
  identity wins over malformed byte ranges.
- Protocol/CSP: `onepix-project` remains secure, standard, streaming-only with
  no Fetch/CORS/CSP-bypass/service-worker/navigation privilege; no registration
  or CSP surface was broadened in this round.
