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

## Review fix round 2 (2026-08-13)

Addressed the two remaining Important findings against
`bf8eea962f38536334ab228cb55d4591f3939eaf`:

- Directory enumeration no longer uses an unobservable second
  `opendir(directoryPath)` object. A bounded Node helper is spawned with its
  process cwd bound by the kernel to the selected directory at creation. It
  reports that directory object's device/inode before streaming names, stops
  at 5,000 entries while reading, and rechecks the same cwd identity on
  completion. The parent compares the reported identity to its already-open
  pinned directory handle before inspecting or granting any child.
- Preview ID quarantine is now two rotating TTL epochs with fixed memory. Exact
  active and pending maps remain authoritative for live capabilities; expired
  records are swept, quarantine epochs rotate, and candidate generation retries
  at most 16 times on duplicates, invalid IDs, or Bloom false positives.
  Active and pending global/per-scope caps remain unchanged and bounded.

### RED/GREEN evidence

- Intra-scan swap test injected a deterministic replacement after pinned-handle
  verification and immediately before enumeration. RED returned nodes from the
  original directory and called the node-ID source; GREEN fails closed with
  `PROJECT_FILE_UNAVAILABLE` and grants no node IDs.
- Rotating quarantine tests were RED because an old ID remained permanently
  rejected, live duplicates received no retry, and long-running creation failed
  after Bloom saturation. GREEN permits safe post-window reuse, retries past a
  live duplicate, exhausts after exactly 16 unsafe candidates, and successfully
  creates 1,300 grants across expired epochs with bounded state.

### Verification

- `pnpm vitest run apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts`
  — 2 files, 33 tests passed.
- `pnpm vitest run apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/security-policy.test.ts apps/desktop/test/protocols.test.ts`
  — 5 files, 154 tests passed.
- `pnpm typecheck` — passed.
- `git diff --check` — passed.

### Self-review

- Directory race: enumerator identity is obtained from the actual bound cwd
  object, not its pathname, and is compared before any node grant is issued;
  parent handle/path/root/revision checks still bracket child inspection.
- Preview lifecycle: no ID can collide with an active or pending grant; rotating
  quarantine remains bounded to two configured byte arrays and can only fail
  closed through false positives during its two-epoch window.
- Scope: no Renderer/Preload/IPC/CSP/protocol privilege surface changed.

## Review fix round 3 (2026-08-13)

Addressed the helper-concurrency regression against
`5c5cf489af5c80c367d4a62cb9154d0e5e3bdff9`:

- Added a service-wide atomic directory-scan limiter with a production default
  of four and a constructor-injectable limit for tests. Every root, nested, and
  cursor scan passes through the same `#scan` reservation.
- Capacity is reserved before path resolution, the test hook, pinned directory
  handle acquisition, or helper spawn. Overflow immediately returns the fixed
  `PROJECT_FILE_UNAVAILABLE` error; there is no waiter queue.
- The permit is released through nested `finally` blocks after success, helper
  failure, timeout/cancellation, and even a directory-close failure.

### RED/GREEN evidence

- RED: with limit two, two held scans entered and a third scan also opened and
  completed; injected helper error/timeout/cancellation paths did not exercise
  any limiter. Four focused tests failed.
- GREEN: at most two scans reach pre-open/enumeration hooks, the third rejects
  without opening, spawning, or issuing node/cursor IDs, and capacity is reused
  after the held scans complete. With limit one, capacity is reused after each
  injected helper error, timeout, and cancellation. Focused service suite:
  26/26 passed.

### Verification

- `pnpm vitest run apps/desktop/test/project-file-service.test.ts` — 1 file,
  26 tests passed.
- `pnpm vitest run apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/security-policy.test.ts apps/desktop/test/protocols.test.ts`
  — 5 files, 158 tests passed.
- `pnpm typecheck` — passed.
- `git diff --check` — passed.

### Self-review

- Resource bound: helper processes and their pinned directory handles are
  limited together by one synchronous reservation counter; no unbounded
  promises, callbacks, or queue entries accumulate on overflow.
- Security: rejection remains sanitized and issues no grants; directory
  identity binding and all post-enumeration checks are unchanged.

## Review fix round 4 (2026-08-13)

Addressed the remaining process-wide scan-limit and cursor pre-acquisition
finding against `76e1ef414e0359e370e6f367d4ce5ed2a3cbd977`:

- Replaced the instance-local counter with one fixed process-global production
  limiter shared by every `ProjectFileService`. Tests can inject one explicitly
  shared limiter with a validated limit, so configuration is deterministic and
  no root-key registry or cross-test key lifecycle exists.
- `list` now reserves synchronously before root resolution, nested-directory
  validation, cursor lookup/consumption, directory opening, or helper spawn.
  Overflow remains immediate and sanitized, with no waiter queue.
- The idempotent permit release is owned by an outer `finally`, after directory
  cleanup, so success, validation/helper failure, timeout/cancellation, and
  directory-close failure each release exactly once without underflow.

### RED/GREEN evidence

- RED: four scans split across two default-configured service instances reached
  enumeration and the fifth also opened/completed because each instance had its
  own counter. GREEN: only the shared N=4 scans acquire resources; N+1 rejects
  without helper execution or node/cursor grants, and capacity recovers.
- RED: a saturated cursor continuation opened and validated its directory,
  deleted the cursor, and only then rejected at `#scan`. GREEN: it opens nothing,
  issues no grants, retains the cursor, and succeeds after capacity returns.
- Exactly-once tests wrap the production limiter and cover helper error,
  timeout, cancellation, plus an injected real directory-handle close error;
  every successful reservation records one release and later work proceeds.

### Verification

- `pnpm vitest run apps/desktop/test/project-file-service.test.ts` — 1 file,
  29 tests passed.
- `pnpm vitest run apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/security-policy.test.ts apps/desktop/test/protocols.test.ts`
  — 5 files, 161 tests passed.
- `pnpm typecheck` — passed.
- `git diff --check` — passed.

### Self-review

- Resource bound: one module-global limiter has constant state and no keyed map;
  injection replaces it only for explicitly grouped tests or service contexts.
- Acquisition/release: parsing is allocation-free; every filesystem/root/
  directory/helper acquisition is inside the permit, and outer cleanup releases
  exactly once even when inner directory cleanup rejects.
- Security: closed errors, confinement/identity checks, grant binding, and
  preview/protocol privileges are unchanged.
