# Task 3 report — packaged helper resolver and supervised client

## Scope

Implemented the desktop-side packaged-helper manifest parser, exact Rust 1.0 protocol
binding, filesystem resolver, and supervised native client. The production surface
accepts only trusted absolute resource/lease roots plus an exact target. Tests use a
Vitest-module-local spawn interception after exercising the production resolver and
verified packaged helper path. No production constructor, factory, return type, or
branch accepts an arbitrary executable, spawn dependency, platform, limit, or test
resource path.

## Genuine RED evidence

The first focused run, after adding imports and contract tests but before production
modules, was:

```text
pnpm vitest run apps/desktop/test/native-fs-guard-manifest.test.ts \
  apps/desktop/test/native-fs-guard-client.test.ts
FAIL: 2 suites, 0 tests collected; manifest/client modules did not exist
```

Subsequent test-first hardening produced these observed failures before fixes:

- exact target checking accepted `darwin-arm64` for a trusted `darwin/x64` host
  (31 passed, 1 failed in the manifest suite);
- retained ambiguity was flattened to `NATIVE_FS_GUARD_FAILED`, and stdin had no
  explicit raw-line/aggregate counters (49 passed, 10 failed of 59);
- a post-lease application hook failure was still classified pre-slot
  (59 passed, 1 failed of 60).

The fixes followed each failing run. The final focused suite contains 63 tests.

## Implemented behavior

- The release manifest is a strict, duplicate-key-free, schema-versioned target list.
  It permits exactly `darwin-x64`, `darwin-arm64`, `win32-x64`, and `linux-x64`, and
  binds protocol `1.0`, binary version, relative packaged path, positive exact byte
  size, and lowercase SHA-256. Duplicate targets and unknown members fail closed.
- Trusted startup target is checked against both the current platform and architecture.
  The fixed manifest is opened with `O_NOFOLLOW`, bounded at 1 MiB, and checked by
  lstat/open/fstat/post-fstat identity, regular type, and size before parsing.
- The resources root is canonicalized once. Every packaged ancestor is lstat-checked
  without following symlinks; containment is relative to the canonical root. The leaf
  is opened with `O_NOFOLLOW` and checked for identity, type, exact size, SHA-256, and
  safe executable mode. Windows requires the narrow handle-based ACL/reparse/type
  inspector and otherwise fails closed.
- Launch authority is a frozen, empty, WeakMap-backed object bound to the resolving
  client identity. Absolute executable paths remain inside resolver-private state and
  never appear in exported result values, spawn invocations, JSON, errors, Renderer/
  IPC data, or caller callbacks. The helper is revalidated immediately before direct
  spawn. The accepted verify-to-exec pathname gap is limited to the approved signed
  packaging boundary: continuously malicious same-user replacement is outside design
  section 2.2, and no stronger hostile-race claim or private-copy mechanism is made.
- Input/output parsing matches the Rust 1.0 frame schema and validates every sequence,
  phase, artifact index, attempt ID, and manifest digest. The canonical manifest SHA
  literal was independently confirmed by invoking Rust's existing
  `canonical_manifest_sha256` with the same UTF-8 fixture:
  `dc5a52a2d64f4bad2ccec88a8cb2e58a08edf49c8581e28b1d2e46f3c96ecf33`.
- The Rust framing formulas are reproduced exactly: 16,384 artifacts, 256 KiB chunks,
  512 MiB decoded input, 18,431 chunks, 70,058,113-byte max raw line,
  790,669,865-byte aggregate wire budget, and 4 MiB aggregate helper output. Stdin is
  preflighted before payload serialization and then counted using checked safe-integer
  addition including the newline. Stderr is independently bounded more tightly at
  64 KiB. UTF-8, per-line, trailing-frame, malformed, and missing-terminal errors close
  the session.
- The process uses no shell, no detached group or descendants, three pipe descriptors,
  and only `LANG`/`LC_ALL`. Every pipe operation and application hook is covered by the
  idle/total deadline. Disposal sends the exact next abort sequence, waits a bounded
  grace, kills the single process if needed, and always waits for exit.
- A module-global, cross-client, no-queue permit defaults to four and is acquired before
  request validation, manifest resolution, process work, or artifact reads. It is held
  through helper exit and outcome acknowledgment, and released once.
- `publish(request, artifacts, acknowledgeOutcome)` requires the Task 4 durable
  acknowledgment callback structurally. It invokes it once only after a validated
  terminal and helper exit. Callback pending retains the permit; callback rejection is
  sanitized and releases only after the stopped helper. Malformed/missing terminals do
  not invoke it. This contract means Task 4 must resolve only after storing the durable
  terminal transition or confirming its already-durable prepared recovery intent
  remains authoritative.
- Post-lease publication ambiguity, including malformed output, output budget failure,
  missing terminal, application-hook failure, or forced termination, throws the
  sanitized `NATIVE_FS_GUARD_RETAINED` classification. Pre-lease failures remain
  `NATIVE_FS_GUARD_FAILED`. Exact native retained/failed outcomes remain distinct and
  go through the acknowledgment callback.
- The read-only exact probe sends the protocol's `probe` action, never reads artifact
  bytes, and returns only the distinct `already-committed-exact` receipt. It grants no
  authority to adopt, delete, or overwrite; Task 4 durable intent decides authority.
- `ProjectMutationLease` is frozen, non-serializing, WeakMap-backed, client-bound, and
  single-use. A held lease deliberately retains its global permit until its explicit
  opaque release completes or the process exits.
- POSIX production launch is implemented. Windows production resolution and launch
  currently fail closed. Task 7 must add the required inherited overlapped-pipe handles
  as a trusted startup-owned capability derived from verified packaging; there is no
  request-selectable or test-constructor adapter in the production module.

## Security self-review

- Process: direct spawn only; minimal environment; no shell/descendants; no raw child,
  authority, handle, or path crosses the public outcome boundary. Spawn errors, hook
  errors, protocol details, stderr, and absolute paths are replaced with fixed messages.
- Filesystem: manifest and leaf reads use no-follow opened handles with pre/open/post
  identity/type/size checks. Ancestor symlinks, escape, target mismatch, bad mode/ACL,
  digest/size mismatch, and pre-spawn replacement fail closed. The same-user limitation
  is explicit and not overstated.
- Protocol: duplicate JSON keys and unknown members fail; every expected action/frame,
  sequence, index, terminal binding, exact exit, and trailing byte is checked. stdout
  completion is deadline-bounded after exit and before acknowledgment.
- Lifecycle: the global permit is reserved before attacker-influenced work and is not
  queued. All error paths abort, bounded-kill, and wait for exit before capacity release.
  Acknowledgment is mandatory and one-shot; lease authority rejects clone, forge,
  foreign client, and double release.
- Race/receipt: a validated native terminal alone is insufficient; clean helper exit
  precedes the mandatory durable callback. Missing/untrusted terminal never reaches the
  callback. Probe receipt is read-only and does not decide recovery authority.

## Verification

Fresh final commands:

```text
pnpm vitest run apps/desktop/test/native-fs-guard-manifest-bounds.test.ts \
  apps/desktop/test/native-fs-guard-manifest.test.ts \
  apps/desktop/test/native-fs-guard-client.test.ts --no-file-parallelism
PASS: 3 files, 63 tests

pnpm typecheck
PASS

pnpm --filter @onepix/desktop build
PASS (existing Vite dynamic/static import warning only)

pnpm supply-chain:check
PASS: SUPPLY_CHAIN_CHECK_PASS components=262

git diff --check
PASS
```

Adjacent desktop evidence:

```text
pnpm vitest run apps/desktop/test/project-file-service.test.ts --testTimeout=15000
PASS: 1 file, 29 tests

pnpm vitest run apps/desktop/test/provider-workflow-host.test.ts \
  -t 'rejects RunningHub connection-test redirect'
SANDBOX LIMITATION: both selected cases fail only because
listen(127.0.0.1) returns EPERM; no network escalation was requested.
```

No package manifest, lockfile, or dependency changed. The controller-owned ledger was
not edited, staged, or committed by this task.

## Concerns and handoff

- Task 4 must consume the mandatory acknowledgment callback exactly as described above
  and map `NATIVE_FS_GUARD_RETAINED` to durable prepared/recovery authority without
  claiming a native terminal receipt.
- Task 7 must supply and runtime-test the Windows inherited overlapped-pipe adapter and
  native handle ACL/reparse/type inspector. Current Windows production fails closed.
- Task 7 packaging must generate the concrete signed manifest records and run target
  smoke tests; this task defines and verifies the schema but does not commit release
  binary hashes.

## Receiving-review fix round 1

### Review adjudication and RED evidence

All three Important findings were reproduced before production fixes:

- Public/test bypass and operation binding: the first focused review run passed 62 and
  failed 3 of 65. `createForTests` was present on the runtime class, publish accepted an
  `already-committed-exact` terminal, and probe accepted a `committed` terminal.
- Exit observation: the deterministic four-child test made every force kill return
  `false` and emit a post-spawn `error`. Before the fix all four operations settled
  before an actual `exit` (`settledBeforeExit` was 4, expected 0), allowing capacity to
  be released from an error event rather than observed process exit.
- Manifest growth: the bounded-read RED exercised the same manifest inode growing by
  2 MiB after the first handle stat. The old `FileHandle.readFile()` grow-to-EOF path
  was invoked and could allocate beyond the validated 1 MiB size. This concern was
  therefore real even though it was not repeated in the final reviewer list.

The review test migration also exposed a fixture-only timing defect under load: the
N+1 test polled for only 500 ms, then resolved only acknowledgment callbacks already
registered and stranded later callbacks. A targeted run timed out even with a 15-second
test timeout; downstream cases then correctly observed the deliberately retained
permits as busy. The test now uses an explicit all-callbacks barrier with no polling or
sleep. No production timeout or lifecycle behavior changed for that diagnosis. The
targeted N+1 test then passed three consecutive runs (777 ms, 816 ms, and 756 ms).

### Round 1 implementation

- Removed `NativeFsGuardClient.createForTests`, its token/private-constructor branch,
  exported spawn/child/Windows test contracts, arbitrary executable path, injected
  limits/platform, and test spawn dependencies from production `client.ts`. The only
  constructor is the exact trusted `{ leaseRoot, resourcesRoot, target }` production
  constructor. Tests mock `node:child_process` only inside the Vitest module, construct
  an exact manifest and packaged helper, and pass through production resolver
  verification before redirecting the already-verified spawn call to the fixture.
- Bound successful receipts to the requested operation: publish accepts only
  `committed`, and probe accepts only `already-committed-exact`. Swapped terminals are
  rejected without acknowledgment or durable callback invocation.
- Separated pre-spawn spawn failure from observed exit. Only an `error` before `spawn`
  rejects launch; post-spawn `error`, failed/throwing kill, and protocol failure cannot
  settle `waitForExit`. The error listener remains installed to prevent an unhandled
  event, while the global permit stays occupied until the actual `exit` event.
- Replaced manifest `readFile()` with a positioned exact-size loop, a one-byte overflow
  probe, and the existing post-read identity/type/size check. The helper digest now uses
  the same exact-length rule with a fixed 64 KiB hashing buffer. The manifest allocation
  is bounded by the independently checked 1 MiB limit even if the inode grows.

### Round 1 public/bundle boundary evidence

The runtime surface test asserts that `createForTests` is absent, the constructor has
one argument, and unexpected production options are rejected. After a fresh production
desktop build, explicit source and bundle scans for `createForTests`, the old test token,
test fixture/helper markers, mode injection, and POSIX/Windows injected spawn names
reported:

```text
NATIVE_FS_GUARD_SOURCE_SURFACE_PASS
NATIVE_FS_GUARD_BUNDLE_SURFACE_PASS
```

No absolute executable path appears in a public/exported type, outcome, fixed error,
JSON/serialization value, Renderer/IPC value, or caller callback. The resolver retains
the executable path only in module-private WeakMap launch authority state.

### Round 1 final verification

```text
pnpm vitest run apps/desktop/test/native-fs-guard-manifest-bounds.test.ts \
  apps/desktop/test/native-fs-guard-manifest.test.ts \
  apps/desktop/test/native-fs-guard-client.test.ts --no-file-parallelism
PASS: 3 files, 63 tests

pnpm typecheck
PASS

pnpm --filter @onepix/desktop build
PASS (existing Vite dynamic/static import warning only)

pnpm supply-chain:check
PASS: SUPPLY_CHAIN_CHECK_PASS components=262

pnpm vitest run apps/desktop/test/project-file-service.test.ts --testTimeout=15000
PASS: 1 file, 29 tests

pnpm vitest run apps/desktop/test/provider-workflow-host.test.ts \
  -t 'rejects RunningHub connection-test redirect'
EXPECTED SANDBOX LIMITATION: 2 selected cases fail at listen(127.0.0.1) with EPERM
```

### Round 1 concerns and handoff

- Task 7 must introduce the Windows overlapped-pipe launch adapter only as a trusted,
  startup-owned capability tied to verified packaging. Current Windows production
  remains deliberately unavailable; arbitrary constructor/request/test injection must
  not be reintroduced.
- The verify-to-exec pathname replacement gap remains accepted only under the approved
  signed packaging/owner-writable resource threat boundary. Immediate pre-spawn
  revalidation remains in place; this task makes no continuously malicious same-user
  race-resistance claim.
- The provider redirect adjacent failures are an unchanged sandbox networking
  limitation, not a Task 3 import, process, or global-permit regression.
