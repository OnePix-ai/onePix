# Task 3 report — packaged helper resolver and supervised client

## Scope

Implemented the desktop-side packaged-helper manifest parser, exact Rust 1.0 protocol
binding, filesystem resolver, and supervised native client. The production surface
accepts only trusted absolute resource/lease roots plus an exact target. Tests use a
static factory whose private constructor path requires a module-owned runtime token;
production request data cannot select a helper, spawn adapter, platform, limit, or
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
- POSIX production launch is implemented. Windows demands explicit positive numeric
  `--control-input-handle`/`--control-output-handle` values from the narrow spawn
  adapter, verifies the exact augmented argv, and fails closed without it. Real Windows
  overlapped-pipe execution remains a Task 7 runtime gate and is not claimed here.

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
pnpm vitest run apps/desktop/test/native-fs-guard-manifest.test.ts \
  apps/desktop/test/native-fs-guard-client.test.ts
PASS: 2 files, 63 tests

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
pnpm vitest run apps/desktop/test
95/97 files and 1385/1388 tests passed.
Two provider redirect cases failed only because sandbox listen(127.0.0.1) returned
EPERM; isolated rerun reproduced the same EPERM. One project-file-service case hit its
5-second timeout; isolated with --testTimeout=15000 passed in 4.70 seconds.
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
