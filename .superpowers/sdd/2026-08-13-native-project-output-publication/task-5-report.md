# Task 5 report — leased project root mutations and sender liveness

## Scope

Implemented the Main-owned project mutation lease boundary and routed project
relocation/removal through the same native project lease used by Utility publication.
Relocation acquires the lease before opening its folder picker. Both root mutations
re-read the current project and compare the expected revision under the lease
immediately before their single repository mutation. File grants are invalidated only
after a successful mutation, and project removal continues to delete repository
metadata only.

Main and Utility now share one internal pure derivation module for the fixed
repository-owned lease root and exact runtime-target mapping. Both receive the same
canonical Main-owned resources root. The native client remains lazy: constructing the
Main service does not resolve a manifest or start a helper.

## Genuine RED evidence

The first exact Task 5 run, after adding the tests but before production modules or
lease ordering, was:

```text
pnpm vitest run apps/desktop/test/project-mutation-lease.test.ts \
  apps/desktop/test/project-service.test.ts \
  apps/desktop/test/ipc-handlers.test.ts
FAIL: wrapper suite could not import project-mutation-lease.ts
FAIL: 6 ProjectService lease-ordering tests; 126 existing tests passed
```

The failures were specific to missing behavior: relocation/removal never entered the
lease port, cancelled selection had no acquire/release trace, native lease failure was
not observed, revision drift tests waited for a lease boundary the old service never
reached, and release failure could not affect the old unleased operation.

The three deterministic sender-destruction tests were then run separately:

```text
pnpm vitest run apps/desktop/test/ipc-handlers.test.ts \
  -t 'cancels relocation|does not undo a linearized removal'
FAIL: 3 failed, 103 skipped
Cause: all three ProjectService calls received no AbortSignal
```

Two security self-review cases also produced focused RED before their fixes:

- an operation conflict combined with native release failure was replaced by the
  generic lease error instead of preserving the already-sanitized primary operation
  failure;
- a repository `remove` result of `false` was returned as success and invalidated file
  grants even though no metadata mutation occurred.

The wrapper now preserves the primary operation failure while still releasing once,
and removal treats `false` as a sanitized conflict with no invalidation.

## Implemented behavior

### Main lease boundary

- `ProjectMutationLeasePort` exposes only
  `withLease(projectId, operation)`. `NativeProjectMutationLease` validates the project
  ID, calls the reviewed `NativeFsGuardClient.acquireLease`, keeps the opaque lease in
  a local variable, and calls its opaque `release()` exactly once in `finally`.
- A successful operation cannot settle until release has received the native
  `released` frame and Task 3 has observed actual helper exit. Acquisition and release
  failures become one fixed `ProjectMutationLeaseError`; native paths, stderr, process
  details, and authority never escape.
- If the trusted Main operation fails, its primary sanitized failure is preserved even
  if release also fails. Release authority is never retried, cloned, serialized, or
  returned to the operation/caller.
- The wrapper adds no in-process per-project queue. Same-project exclusion remains the
  native OS lease contract, while distinct projects may overlap subject only to Task
  3's module-global helper cap.

### Shared startup derivation

- `deriveProjectLeaseRoot` accepts only an absolute NUL-free trusted user-data root,
  normalizes it, and derives exactly `<userDataRoot>/onepix/project-leases`.
- `nativeFsGuardTarget` permits exactly `darwin-x64`, `darwin-arm64`, `win32-x64`, and
  `linux-x64`. There is no host or Windows fallback.
- Main and Utility import those same two functions, create the fixed lease directory
  recursively with mode `0700`, and construct their native clients with the same
  `resourcesRoot`, lease root, and target mapping. The native resolver remains the
  final no-follow/identity/mode authority.

### Project mutation ordering and side effects

- Public project ID and expected revision are validated before acquiring a lease and
  without a pre-lease repository read.
- Relocation ordering is: lease acquisition, cancellation check, folder picker,
  cancellation check, canonical directory validation, cancellation check, trusted
  timestamp, under-lease project/revision re-read, cancellation check, one repository
  relocation, file-grant invalidation, safe summary projection. Picker cancellation
  returns `undefined` and still releases the lease.
- Removal ordering is: lease acquisition, cancellation check, under-lease
  project/revision re-read, cancellation check, one repository removal, successful
  result check, file-grant invalidation. A missing project, stale revision, repository
  exception, or false removal result is a conflict with no invalidation.
- Invalidation happens inside the leased operation after repository success. It
  therefore still happens when later native release fails, without pretending the
  already-linearized repository mutation can be rolled back.
- Rename, folder-open, folder-pick, list, and file-list paths never request a root
  mutation lease. Project removal still invokes no user-folder deletion API.

### Sender destruction and navigation

- Each active sender owns a set of internal project-request `AbortController`s.
  Destruction, navigation, registration retirement, or disposal aborts and clears all
  of them.
- Relocation/removal receive only the internal signal; no Electron type enters the
  service/domain contracts. If cancellation occurs while Task 3 is waiting for the OS
  lease, Main does not abandon the reviewed client promise. Once acquired, the leased
  operation checks cancellation immediately, performs no picker/repository work, and
  `finally` releases the helper through actual exit.
- Cancellation while the picker is open is checked as soon as the picker returns and
  before canonicalization or repository reads. Cancellation before the repository
  atomic point prevents mutation.
- Cancellation after a repository mutation has linearized does not invent rollback or
  skip successful invalidation. The IPC liveness fence suppresses the stale success and
  returns only the fixed unavailable response in deterministic handler tests.

## Security self-review

- **Authority:** opaque Task 3 lease authority is local to the wrapper and consumed by
  exactly one awaited release. The operation receives no lease argument or native
  identity. Foreign/forged/cloned/double release remains rejected by Task 3 and is not
  added to Main's surface.
- **Ordering:** neither relocate nor remove trusts a pre-lease project read. Relocate
  deliberately takes the lease before the picker so cancellation/error paths also
  exercise release. The final re-read and revision comparison precede exactly one
  repository mutation.
- **Liveness:** waiting acquisition is never detached with `Promise.race`; a destroyed
  sender cannot mutate after eventual acquisition. Picker-return and pre-mutation
  checks prevent stale operations, while post-linearization behavior preserves the
  committed metadata mutation and invalidation.
- **Side effects:** invalidation is absent for picker cancellation, project missing,
  revision conflict, lease/helper failure, repository exception, and false removal.
  It occurs once after successful relocation/removal, including when release later
  fails. No project removal path touches the selected user directory.
- **Errors:** Task 3 acquisition/release errors, picker/canonicalization failures,
  repository failures, and liveness cancellation cross IPC only as existing fixed
  project/unavailable/conflict codes. Tests include forbidden native/picker path text.
- **Startup:** Main and Utility use one repository source for lease-root/target
  derivation and the exact same canonical resources argument. No Renderer/native path
  export, environment-selected helper, path mutation fallback, or Windows adapter was
  introduced.

## Verification

Fresh focused Task 5 gate after all boundary additions:

```text
pnpm vitest run apps/desktop/test/project-mutation-lease.test.ts \
  apps/desktop/test/project-service.test.ts \
  apps/desktop/test/ipc-handlers.test.ts
PASS: 3 files, 151 tests

pnpm typecheck
PASS
```

Fresh adjacent startup/Utility/native/publisher/repository/file-service evidence was
run strictly serially after confirming no residual Vitest process:

```text
project-file-service.test.ts --testTimeout=15000 --no-file-parallelism
PASS: 1 file, 29 tests

electron-utility-child.test.ts utility-runtime.test.ts
project-output-publisher.test.ts native-fs-guard-client.test.ts
project-repository.test.ts --testTimeout=15000 --no-file-parallelism
PASS: 5 files, 144 tests

native-fs-guard-manifest-bounds.test.ts native-fs-guard-manifest.test.ts
native-fs-guard-client.test.ts --no-file-parallelism
PASS: 3 files, 63 tests
```

Production and supply-chain gates:

```text
pnpm --filter @onepix/desktop build
PASS: main 1,685 modules; preload 181; renderer 1,953
Existing Vite dynamic/static media import warning only.

pnpm supply-chain:check
PASS: SUPPLY_CHAIN_CHECK_PASS components=262

git diff --check
PASS
```

An independent focused prereview of the complete working-tree change reported
`READY` with no Critical or Important correctness/security finding.

## Concerns and handoff

- Task 7 still supplies the packaged target binaries/manifests and reviewed Windows
  inherited-overlapped-pipe/ACL adapter. Current Windows production remains fail
  closed through Task 3; this task adds no fallback.
- Main cancellation cannot interrupt Task 3 while it is queued on the native OS lease
  because the reviewed acquire API intentionally exposes no abort signal. It therefore
  waits for acquisition, performs no operation after observing cancellation, releases,
  and awaits actual helper exit. This avoids abandoned/orphan authority.
- The `ProjectFileService` repeated-listing test requires its established 15-second
  per-test gate on this host. An earlier overlapping verification attempt hit the
  default five-second test timeout; after stopping all runs and confirming no residual
  process, the isolated serial gate passed all 29 tests.
- The controller-owned `ledger.md` modification was not edited, staged, or committed.
