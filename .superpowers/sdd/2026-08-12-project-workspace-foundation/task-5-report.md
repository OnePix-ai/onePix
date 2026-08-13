# Task 5 Report: Project orchestration, IPC, and Preload API

## Status

Implemented the closed Main project service, trusted directory-picker grants,
workspace-aware task and batch starts, strict IPC routing, startup composition,
and renderer-safe `OnePixApi.project` surface.

## Implementation

- Added five-minute opaque, single-use folder selections. Main alone retains the
  selected path; create canonicalizes it before persistence, while relocate owns
  a fresh trusted native picker.
- Added project list/create/relocate/remove/rename orchestration and forwarding
  for the confined Task 4 file, preview, resource-reference, Agent-ingestion,
  folder-open, and task-rename operations.
- Bound project resource imports to the live current sender's prepared-task
  lease, and rechecked sender/frame liveness after asynchronous project work.
- Added strict workspace selections to the Task 2 `task.start` and `batch.start`
  wire requests. Preload alone temporarily defaults omitted selections to
  `{ display_title: "新任务", output_policy: "global" }`.
- Created immutable workspace JSON for direct tasks, batch roots, and children
  before Utility ownership transfer. Synchronous pre-transfer failures roll
  back only the newly created workspace records; accepted Utility requests are
  never rolled back.
- Composed `FsProjectRepository`, `FsTaskWorkspaceStore`, `ProjectFileService`,
  `ProjectPreviewProtocol`, native picker/shell ports, and bounded Agent document
  ingestion at desktop startup. Registered the `onepix-project` handler in the
  existing protocol ownership lifecycle.

## TDD Evidence

Initial service RED failed because `project-service.ts` did not exist. Initial
Preload RED failed because `OnePixApi.project` and workspace serialization were
absent. IPC REDs reproduced missing workspace-before-Utility ordering, rollback,
sanitized project errors, and prepared-task authorization for project resource
references. Each focused case was made GREEN before the broader verification.

## Final Verification

```text
pnpm vitest run apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/sender-policy.test.ts tests/contract/ipc.contract.test.ts
```

Result: 5 files passed, 148 tests passed.

```text
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/protocols.test.ts apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx
```

Result: 7 files passed, 299 tests passed.

`pnpm typecheck` and `git diff --check` both exited 0.

## Review Fix Round 2

Closed the exact-deletion pathname race by reserving a private, identity-bound
quarantine directory at artifact creation. Receipt cleanup first moves the
candidate into that directory, verifies the moved inode, keeps its verified
handle open through a final path check and unlink, and removes only that exact
owned artifact. Mismatches fail closed in one bounded, recoverable quarantine;
replacement bytes, recreated public paths, symlinks, hard links, directory/root
replacement, and operation failures are never treated as owned data.

Agent ingestion now creates exact per-chunk ownership receipts. Partial import
and stale-sender compensation delete only receipt-bound chunks in reverse order;
preexisting or replaced records survive. Receipts remain inside Main and never
cross IPC/Preload. Invalid post-ingest views and stale sender responses attempt
compensation without replacing the primary closed error or touching the source
file.

Added a real-store deferred Batch test proving root and child workspace JSON is
fully persisted before Utility acceptance and remains after a later invalid
Utility event, with zero rollback.

### Review Round 2 TDD Evidence

- Deterministic races before rename, after rename/before verification, and
  before unlink preserve injected replacement bytes; the exact moved artifact
  is deleted only on identity match.
- Rename/unlink-stage failures are retryable from the same receipt, and repeated
  mismatches retain one bounded quarantine.
- Real `FileDocumentStore` tests cover exact cleanup, replacement preservation,
  preexisting conflict, and multi-chunk partial compensation.
- IPC tests cover navigation/destruction stale rejection with opaque receipts,
  no response/path leakage, and compensation failure subordinate to the stale
  error.

### Review Round 2 Verification

```text
pnpm vitest run apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/sender-policy.test.ts apps/desktop/test/project-file-service.test.ts packages/persistence/test/task-workspace-store.test.ts packages/persistence/test/agent-stores.test.ts tests/contract/ipc.contract.test.ts
```

Result: exited 0.

```text
pnpm vitest run packages/persistence/test
```

Result: exited 0. The two expanded ownership suites report 32/32 tests passed.

`pnpm typecheck` and both pre/post `git diff --check` exited 0.

## Review Fix Round 3

Moved exact deletion quarantine allocation entirely out of artifact creation.
Accepted workspace and Agent-document writes now retain no quarantine directory.
Deletion lazily creates one mode-0700 store-owned recovery root, serializes
reservations, enforces a hard 32-entry capacity before any move/open, reuses an
exact stale entry for retry, and removes successful empty entries/root. Real
mkdir, rename, unlink, rmdir, capacity, and crash/retry cases fail closed.

The final pre-rename race now restores a moved mismatch to an absent public path
using no-clobber linking. If the public path is occupied, both the occupant and
the moved mismatch survive, with the latter retained inside the bounded recovery
root. Post-rename and pre-unlink replacements receive the same non-destructive
handling. Root/task/entry identities remain guarded throughout.

Atomic, workspace, Agent-record, document, and Main aggregate creation receipts
are frozen empty objects backed only by module-private WeakMaps. They contain no
enumerable, reflected, serialized, cloned, path, inode, quarantine, task, or
chunk state. Structured clones and forged empty tokens fail closed. The
persistence root export no longer exposes intermediate creation/chunk receipt
structures.

Extracted bounded project Agent ingestion into a testable Main module. Real
multi-chunk partial failure cleans exact created chunks in reverse, while real
replacement/preexisting records and selected source bytes remain untouched.
The real deferred batch post-accept test remains and verifies root/child JSON
persistence with zero rollback.

### Review Round 3 Verification

```text
pnpm vitest run apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/sender-policy.test.ts apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-agent-ingestion.test.ts packages/persistence/test/task-workspace-store.test.ts packages/persistence/test/agent-stores.test.ts tests/contract/ipc.contract.test.ts
```

Result: exited 0.

```text
pnpm vitest run packages/persistence/test
```

Result: exited 0.

`pnpm typecheck` and `git diff --check` exited 0.

## Security Self-review

- Grants: exact five-minute expiry, monotonic time, single-use consumption, and
  ID-reuse rejection; picker cancellation creates no grant.
- Paths/capabilities: no project root, picker result, raw handle, Node API, or
  unrestricted IPC channel crosses Preload. Project errors expose only fixed
  allowlisted codes and generic messages.
- Revisions/files: stale mutations return `PROJECT_CONFLICT`; rename changes
  metadata only; remove touches repository metadata only and preserves the user
  directory; relocation invalidates prior file projections.
- Ownership/rollback: workspace records precede Utility transfer; only
  synchronous pre-transfer failures trigger exact-record rollback; partial
  batch creation is cleaned in reverse order.
- Sender policy: all project calls pass strict contract parsing plus trusted
  current-frame checks, with asynchronous liveness revalidation. Project file
  resource imports additionally require the sender-owned prepared task.

## Concerns

None. The optional workspace argument is intentionally temporary and exists only
in Preload for current Renderer call sites, as permitted by this foundation plan.

## Review Fix Round 4

Replaced the process-local recovery admission check with 32 fixed mode-0700
filesystem slots acquired by atomic `mkdir`. Each deletion owns one random
mode-0700 private directory inside its slot, records root/slot/private identities,
and reopens its exact reservation before considering general capacity. Setup,
unlink, sync, and cleanup failures retain bounded retry state; empty-slot cleanup
failures now surface instead of reporting deletion success. The validated shared
root remains stable after use, avoiding a cross-process rmdir/recreation race,
while successful deletion removes every capacity-bearing slot.

The final pathname unlink now occurs only after moving the candidate into that
exclusive private namespace and rechecking the root, slot, private directory,
pathname, and open-file identities. No hook or application callback runs between
the final checks and unlink. Concurrent onePix instances cannot enter an occupied
slot; the code documents the remaining portable POSIX same-UID trust boundary.

Workspace, Agent-document, and aggregate workspace receipts are now issuer-bound
by per-store/per-service WeakMaps. Clones, forgeries, cross-store/service use,
duplicate wrapping, stale tokens, and double use fail closed. Multi-item receipts
retain only failed children after a partial cleanup, so retries do not replay
already consumed child capabilities and still preserve exact reverse cleanup.

### Review Round 4 TDD Evidence

- New REDs reproduced the two-process 31-to-32 slot race, exact retry at a full
  root, the 33-instance hard cap, immediate post-slot-mkdir validation failure,
  private-directory mkdir and slot fsync recovery, rmdir cleanup retention, and
  isolation between simultaneous legitimate store instances.
- Replacement races at every exposed hook preserve replacement bytes. The final
  unlink has no post-check hook, and only the exact moved inode is removed.
- Cross-store workspace/document receipts, cross-service aggregate receipts,
  clones, duplicate chunk wrapping, stale tokens, and double use all fail closed.
- Aggregate cleanup retries only the failed ownership after other reverse-order
  ownerships have been consumed.

### Review Round 4 Verification

```text
pnpm exec vitest run apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/sender-policy.test.ts apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-agent-ingestion.test.ts packages/persistence/test/task-workspace-store.test.ts packages/persistence/test/agent-stores.test.ts
```

Result: 8 files passed, 244 tests passed.

```text
pnpm exec vitest run packages/persistence/test
```

Result: 19 files passed, 262 tests passed, 1 skipped.

`pnpm typecheck` and pre/post `git diff --check` exited 0.

## Review Fix Round 1

Replaced task-ID rollback with an ownership receipt backed by the exact atomic
write inode plus guarded directory identity. `createOwned` reports ownership
even when the final directory sync rejects after publication, while a
preexisting workspace conflict reports none. `deleteIfOwned` revalidates the
directory and inode and therefore preserves replacement or unrelated artifacts.
Project orchestration cleans receipts sequentially in true reverse order,
attempts every cleanup, and retains the primary creation error.

Added deferred ordering and sender-liveness tests for direct and batch workspace
creation, Utility transfer, ordinary project operations, prepared project media
forwarding, and Agent ingestion. A stale sender receives only a sanitized
failure; stale media resources follow the existing prepared-task cleanup, and a
stale repository-owned Agent document is compensated through a narrow document
remover that never touches the selected user file.

Replaced lifetime selection-ID retention with a five-minute active/replay
quarantine, bounded collision retry, and expiry sweeping. Long-run reuse,
active/consumed collisions, retry exhaustion, and replay-window behavior are
covered.

### Review TDD Evidence

- Persistence RED: `createOwned` was absent for final-sync ownership and
  preexisting conflicts (2 failed); GREEN after adding owned atomic writes.
- Service RED: current-artifact cleanup, reverse completion, conflict
  preservation, and primary-error retention all failed (4 failed); GREEN after
  receipt-based sequential cleanup.
- Grant RED: expiry reuse, collision retry, and bounded exhaustion all failed
  (3 failed); GREEN after bounded replay quarantine.
- Ownership-receipt RED proved bare-ID rollback still called `delete`; GREEN
  after IPC carried the owned receipt.
- IPC primary-error RED showed rollback failure replaced the synchronous Utility
  failure; GREEN after exhaustive rollback became subordinate to the original.
- Deferred liveness/ordering cases and stale Agent compensation are GREEN for
  both navigation and destruction.

### Review Verification

```text
pnpm vitest run apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/sender-policy.test.ts apps/desktop/test/project-file-service.test.ts packages/persistence/test/task-workspace-store.test.ts tests/contract/ipc.contract.test.ts
```

Result: 7 files passed, 209 tests passed.

```text
pnpm vitest run packages/persistence/test
```

Result: 19 files passed, 237 tests passed, 1 skipped.

`pnpm typecheck` and `git diff --check` both exited 0.

## Review Fix Round 5

Closed the remaining concurrent receipt-consumption race. Atomic JSON,
workspace, Agent-document, and Main aggregate receipts now move synchronously
from `available` to `in_flight` before their first await, so an overlapping
consumer fails closed without entering filesystem or child-service cleanup.
Success, mismatch, forged/clone/cross-issuer use, and ambiguous terminal errors
remain consumed. Only a distinguished exact-recovery failure reopens a receipt;
aggregate receipts retain only those exact children and never restore already
processed authority.

### Review Round 5 TDD Evidence

- Initial deterministic deferred REDs showed five overlapping consumers stayed
  pending and could enter cleanup; GREEN now rejects every second consumer
  immediately and rejects all post-success third calls.
- Workspace and Agent-document retry races permit exactly one retry. Document
  partial cleanup deletes successful reverse-order children once and retries
  only the retained child.
- Project aggregate cleanup is sequential in reverse order, distinguishes exact
  retryable child failures from ambiguous throws, and permits one concurrent
  retry over only the reduced pending authority.
- Clone, forged empty-object, cross-store, and cross-service regressions remain
  closed at every layer.

### Review Round 5 Verification

```text
pnpm exec vitest run apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/sender-policy.test.ts apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-agent-ingestion.test.ts packages/persistence/test/task-workspace-store.test.ts packages/persistence/test/agent-stores.test.ts --maxWorkers=1 --no-file-parallelism --testTimeout=30000
```

Result: 8 files passed, 251 tests passed.

```text
pnpm exec vitest run packages/persistence/test --maxWorkers=1 --no-file-parallelism --testTimeout=30000
```

Result: 19 files passed, 266 tests passed, 1 skipped.

Focused concurrency suites passed 73/73 tests. `pnpm typecheck` and pre/post
`git diff --check` exited 0.
