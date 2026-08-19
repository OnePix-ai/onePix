# Task 2 report — native lease and atomic publication

## Scope

Implemented only native plan Task 2 on base `bd068b0`: cross-process project leases,
handle-relative project/staging traversal, 32 fixed retained slots, streamed artifact
verification, platform-native atomic no-replace publication, and the executable
boundary for `publish` and `lease`. No TypeScript, Electron, packaging, legacy, crate
dependency, or lockfile changes were made.

## Genuine RED evidence

Before production modules existed, added `tests/lease.rs` and `tests/publication.rs`
and ran:

```text
cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --test lease --test publication
```

Observed expected compilation failures:

```text
error[E0432]: unresolved import `onepix_fs_guard::lease`
error[E0432]: unresolved import `onepix_fs_guard::fs_guard`
```

The failure was caused by the missing Task 2 capabilities, not a test typo. A second
RED cycle added process-level lease/publication tests; the lease lifecycle failed
because the old Task 1 CLI had no executor.

## Implemented behavior

- POSIX uses an opened lease-root handle, `openat(..., O_NOFOLLOW)`, a deterministic
  SHA-256 lock filename derived only from validated `project_id`, and non-blocking
  `flock`. Windows uses the same root-handle-relative adapter plus `LockFileEx`.
- Absolute roots are opened one component at a time without following links/reparse
  points. All output, staging, slot, directory, and artifact operations after root
  anchoring are relative to opened handles.
- `生成结果/.onepix-staging-v1/slot-00` through `slot-31` are created exclusively.
  Existing slots remain occupied across process restarts and are never adopted or
  recursively deleted.
- The canonical marker is created exclusively, synced, identity-bound, size-bound,
  and SHA-256 verified before commit.
- Artifacts are exclusively created and streamed; they are synced, reopened, and
  checked for regular type, same identity/volume, size, SHA-256, and one-link status.
  Intermediate directories are identity-bound and flushed leaf-to-root.
- Linux uses `renameat2(RENAME_NOREPLACE)`, macOS uses
  `renameatx_np(RENAME_EXCL)`, and Windows uses handle-relative
  `SetFileInformationByHandle(FileRenameInfo)` with replacement disabled.
- The final rename is the linearization point. A post-commit output-directory sync
  is best-effort and cannot convert committed publication to failed/retained.
- The strict CLI accepts only exact named absolute roots. Real protocol actions are
  acknowledged only after the native action succeeds. EOF, abort, malformed input,
  and native failure are sanitized and single-terminal; any created slot remains
  retained.

## Security self-review

- No shell, descendant process, caller-controlled final path, environment test hook,
  absolute path, artifact data, raw OS error, or file identity is written to stderr
  or protocol diagnostics.
- Process 33 is denied during the first artifact start/reservation, before any chunk
  bytes are accepted by the protocol.
- Deterministic tests cover existing targets and an insertion immediately before the
  no-replace syscall; the inserted directory remains unchanged and the staging slot
  remains retained.
- Tests cover root/output/staging/slot replacement; marker tamper; artifact content,
  size, digest, identity, hardlink, FIFO, symlink, and directory substitution; lease
  contention and crash release; abort/EOF; 32 cross-process slots; and multi-artifact
  process publication.
- The approved same-user limitation remains explicit: an actively hostile same-user
  process continuously racing every syscall is outside the claimed protection. Any
  detected identity ambiguity retains and never deletes.

## Fresh GREEN evidence

Pinned Rust 1.85.1 host commands:

```text
cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --check
PASS

cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PASS

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --test lease --test publication
PASS: 18 passed, 0 failed

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
PASS: 59 passed, 0 failed

pnpm supply-chain:check
SUPPLY_CHAIN_CHECK_PASS components=262

git diff --check
PASS
```

## Fix round 5 — permanent partial-output abandonment

### Round-5 RED evidence

- The deterministic production-output hook wrote the literal prefix `{"type`, held
  the write across the total deadline, and then returned an error. The full captured
  transcript failed its literal assertion because the old `Started -> Idle` failure
  transition let the watchdog append a complete `RETAINED/TIMEOUT` frame after the
  malformed prefix.

### Round-5 implementation and security self-review

- A nonterminal write that reached `Started` now has only two safe completions. Full
  success records the completed sequence and returns to `Idle`; every error becomes the
  permanent `Abandoned` phase. `Abandoned` never exposes a timeout sequence, so the
  watchdog exits without writing and the parent treats partial-frame/EOF as uncertain
  failure.
- `Prepared -> Stolen` remains the only replaceable state because its start CAS proves
  no write began. `Started` conservatively assumes bytes may have transferred on every
  platform error, including a Windows later-chunk timeout after earlier partial
  transfers. Only fully completed output advances the next sequence.
- The regression now captures only the exact malformed prefix, with no newline,
  terminal, duplicate, or later sequence. Release/acquire ordering publishes completed
  sequence before `Idle`; timeout observes `Started`/`Abandoned` with acquire ordering.
- Existing same-user limits, sanitized protocol output, retained-tree policy, and
  no-replace guarantees are unchanged. Windows runtime remains unclaimed on macOS.

### Fresh round-5 GREEN evidence

Pinned Rust 1.85.1 host commands after the final repair:

```text
cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --all -- --check
PASS

cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PASS

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --test lease --test publication --test deadlines --test supervisor --test windows_control_contract
PASS: 30 passed, 0 failed

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
PASS: 93 passed, 0 failed

pnpm supply-chain:check
SUPPLY_CHAIN_CHECK_PASS components=262

git diff --check
PASS
```

## Fix round 3 — lock-free terminal arbitration and strict Windows control pipes

### Round-3 RED evidence

- The new supervisor race tests initially failed to compile because lifecycle state had
  no atomic rename outcome or slot-ownership transition. This exposed that the previous
  watchdog could wait behind the same mutex as a stuck rename/output operation.
- The Windows source-contract test failed when decimal control handles were parsed with
  an unchecked pointer-width cast; parsing now rejects values that do not fit `isize`.
- Repeated parallel library runs exposed a pre-fork thread-local rename hook race. The
  replacement hook is process-scoped, armed only in the forked child, and blocks inside
  the real native no-replace adapter.

### Round-3 implementation and security self-review

- Terminal ownership is a compare-and-swap state machine independent of native action
  and output locks. At total expiry the watchdog atomically claims `TimedOut`, snapshots
  definite slot ownership, attempts one bounded terminal write, and exits the process.
  Normal output and the watchdog share atomic frame ownership, so a stuck writer cannot
  produce a duplicate terminal after timeout.
- The no-replace boundary checks terminal ownership immediately before the syscall and
  atomically claims `Committed` immediately after a successful return. If timeout wins
  while rename is in flight, success becomes a retained/uncertain outcome and cannot
  emit `committed`; exact read-only replay can recover it. If the rename wins, the
  watchdog is silent and cannot contradict the commit.
- Forked production-path tests block inside the actual macOS no-replace adapter and at
  the start of the actual bounded output writer. Writable output receives exactly one
  `RETAINED/TIMEOUT` after slot ownership; an intentionally full output pipe exits
  within the bound with no protocol terminal bytes. The slot or successfully renamed
  final tree remains available for exact replay, with no recursive cleanup.
- Slot ownership is recorded only after exclusive create succeeds or returns the
  explicit `CreatedButUnopened` uncertainty. Direct supervised tests prove existing and
  all-32-capacity outcomes remain pre-ownership `FAILED`, while post-create uncertainty
  is `RETAINED` and preserves the created slot.
- Exact-probe open, identity, mount, tree-enumeration, and revalidation outcomes now use
  the probe-specific category boundary throughout. Expected absence/type/identity
  mismatch is read-only `Conflict`; `Unsupported` remains
  `UNSUPPORTED_FILESYSTEM`; I/O and unexpected create/existence outcomes remain closed
  failures. The public target is never adopted, changed, or deleted.
- Windows requires explicit `--control-input-handle` and
  `--control-output-handle` values on both trusted commands. Handles must be inherited
  pipes opened for overlapped I/O, pass type/mode validation, be nonzero decimal values
  fitting `isize`, and replace standard handles entirely. Reads and writes use event-
  backed overlapped I/O with deadline wait, `CancelIoEx`, bounded cancellation, and
  single event cleanup. Broken pipe/handle EOF maps to parent EOF, cancellation maps to
  timeout, and other failures stay sanitized I/O.
- The same-user boundary remains explicit: continuously malicious same-user races are
  outside the protection claim. Every detected or uncertain replacement fails closed,
  and retained content is never recursively removed.

### Fresh round-3 GREEN evidence

Pinned Rust 1.85.1 host commands after all fixes:

```text
cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --all -- --check
PASS

cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PASS

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --test lease --test publication --test deadlines --test supervisor --test windows_control_contract
PASS: 29 passed, 0 failed

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
PASS: 88 passed, 0 failed

pnpm supply-chain:check
SUPPLY_CHAIN_CHECK_PASS components=262

git diff --check
PASS
```

The host remains macOS x64. The macOS rename/output races and all host protocol tests
were executed. Windows overlapped source and its strict CLI contract were reviewed by
cfg/source tests but were not cross-target compiled or run; Linux and Windows runtime
verification is not claimed in this round.

## Fix round 4 — contiguous timeout output and create/pending-I/O uncertainty

### Round-4 RED evidence

- The actual stalled-output child transcript parsed successfully but contained only a
  `retained` terminal at sequence 1. The new literal transcript assertion required its
  sole replacement terminal at sequence 0 and failed with `1 != 0`, proving the parent
  would reject the gap left by the never-written `ready` frame.
- The post-`mkdirat`/pre-open reservation test initially failed to compile because no
  production-platform hook existed at that exact boundary. Its required outcome is a
  retained timeout plus the still-existing slot directory.
- The Windows pending-I/O contract test failed because there was no centralized pending
  resolver or explicit wait/cancel failure state; current branches could return while
  the kernel still referenced the stack `OVERLAPPED`, event, or caller buffer.

### Round-4 implementation and security self-review

- Nonterminal output now moves through `Idle -> Prepared -> Started`, while the timeout
  path may atomically move only `Prepared -> Stolen`. A stolen frame has written zero
  bytes, so the watchdog emits its single timeout terminal at the same sequence and the
  original writer's start transition fails. The regression parses the complete emitted
  transcript and proves one `RETAINED/TIMEOUT` at sequence 0.
- Once output reaches `Started`, replacement is unsafe because bytes may be partial.
  The watchdog allows the bounded writer one terminal-write grace to finish; if it is
  still active, it exits without appending a terminal. A separate actual-writer hook
  proves bounded exit and an empty transcript rather than corrupt JSON, a duplicate, or
  a sequence gap. Completed output alone advances the watchdog's next sequence.
- Supervised reservation marks create uncertainty immediately before the exclusive
  create syscall. Definite `Exists` and definite pre-create errors clear it before exact
  `SLOT_OCCUPIED`/`CAPACITY_FULL`/I/O classification; success and
  `CreatedButUnopened` retain it. The hook immediately after successful `mkdirat` proves
  a concurrent timeout is retained and the helper never removes the slot.
- Windows pending overlapped operations now pass through a single resolver. Timeout and
  wait failure both request `CancelIoEx`; a signalled operation is always observed with
  `GetOverlappedResult` before returning. Cancel failure or failure to signal within the
  bounded drain grace terminates the process before the stack frame, event, or buffer
  can unwind. Unit fault-decision tests cover cancel failure, `WAIT_FAILED`, successful
  drain, and failed drain. macOS source-contract tests cover the cfg-gated Windows
  shape; Windows runtime remains explicitly unclaimed on this host.
- The same-user threat limit remains unchanged. No raw OS error/path enters protocol
  output, retained slots are not recursively cleaned, and existing final targets remain
  read-only/no-replace.

### Fresh round-4 GREEN evidence

Pinned Rust 1.85.1 host commands after all fixes:

```text
cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --all -- --check
PASS

cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PASS

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --test lease --test publication --test deadlines --test supervisor --test windows_control_contract
PASS: 30 passed, 0 failed

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
PASS: 92 passed, 0 failed

pnpm supply-chain:check
SUPPLY_CHAIN_CHECK_PASS components=262

git diff --check
PASS
```

## Fix round 2 — lifecycle watchdog and boundary categories

### Round-2 RED evidence

- `tests/supervisor.rs` initially failed to compile because the lifecycle supervisor,
  total-timeout ownership state, and bounded stdout adapter did not exist.
- Root and lease error-mapping unit tests initially failed to compile because native
  errors were still mapped inline and could not prove the closed category matrix.
- After the first GREEN step, the existing lock-entry replacement test caught the
  intentional category refinement from generic `Failed` to `IdentityChanged`.

### Round-2 implementation and security self-review

- A process-start monotonic total deadline now supervises the complete helper lifetime,
  independent of idle frames. A watchdog owns timeout termination and exits the helper
  after a bounded best-effort terminal write, so a native action or parent output stall
  cannot leave a helper or lease behind.
- A shared lifecycle mutex serializes normal output with timeout output, tracks whether
  a slot might exist, and allows exactly one terminal frame. Reservation marks possible
  ownership immediately before the exclusive slot syscall. The final no-replace rename
  runs while holding the same gate and marks commit at the successful syscall return;
  a timeout therefore cannot contradict a committed publication. Release and exact
  committed replay likewise become terminal before their receipt is written; receipt
  write failure never produces a second terminal.
- POSIX stdout is nonblocking and uses deadline-bounded `poll(POLLOUT)` plus partial
  writes. A full-pipe test proves bounded return. Windows stdin and stdout source use
  event-backed overlapped `ReadFile`/`WriteFile`, handle partial output, wait only to the
  deadline, call `CancelIoEx` on timeout, obtain the overlapped result, and close the
  event exactly once. Windows runtime verification remains Task 7 and is not claimed on
  this macOS x64 host.
- Deterministic forked tests block representative lease, root-open, write, fsync, probe,
  and rename phases. They prove bounded process exit, `FAILED/TIMEOUT` before possible
  ownership, `RETAINED/TIMEOUT` afterwards, exactly one terminal while writable, and no
  public publication. A separate real child process is terminated during an action by
  the same total-runtime watchdog.
- Root/open and lease acquisition now preserve `UNSUPPORTED_FILESYSTEM`,
  `IDENTITY_CHANGED`, `INVALID_REQUEST`, and `IO` rather than collapsing them. Probe
  absence/replacement stays a read-only conflict, while adapter unsupported and I/O
  failures remain explicit errors. No raw OS error or caller path reaches protocol
  output.
- The explicit same-user threat limit is unchanged: continuously malicious same-user
  races are outside the claim. Detected substitutions fail closed; retained trees are
  never recursively cleaned.

### Fresh round-2 GREEN evidence

Pinned Rust 1.85.1 host commands after all fixes:

```text
cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --check
PASS

cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PASS

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --test lease --test publication --test deadlines --test supervisor
PASS: 26 passed, 0 failed

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
PASS: 79 passed, 0 failed

pnpm supply-chain:check
SUPPLY_CHAIN_CHECK_PASS components=262

git diff --check
PASS
```

## Known target verification limits

The host is macOS x64. Host tests execute `renameatx_np(RENAME_EXCL)`, POSIX handle-
relative traversal, and `flock`. Linux and Windows implementations are real cfg-gated
native source and contain no path-based final-rename fallback, but were not run or
cross-target compiled in this task. Their native compile, tests, packaging, and
target evidence remain explicitly assigned to Task 7. The managed host sandbox denied
creating an AF_UNIX socket with `EPERM`, and unprivileged device-node creation was not
available; the same no-follow/non-blocking regular-file validation path that rejects the
host-tested FIFO and directory types handles those entries, while native socket/device
execution remains part of Task 7 platform verification.

## Fix round 1 — review findings

The round-1 review reported incomplete mount confinement, ambiguous post-`mkdirat`
slot creation, missing helper-owned deadlines, a lock-entry replacement race, erased
native error categories, missing boundary evidence, and no exact lost-response replay
surface. The approved design's exact replay rule was confirmed to govern the narrower
Task 2 brief.

### Round-1 RED evidence

- `exact_committed_probe_is_a_read_only_terminal_protocol_action` failed to compile
  because `ProbeCommitted`, `AlreadyCommittedExact`, and the explicit output frame did
  not exist.
- `total_and_idle_deadlines_advance_independently` and the real held-stdin child test
  failed to compile because the helper had no deadline module or timed input adapter.
- After the first implementation step, the injected deadline-window assertion caught an
  incorrect test timeline, and existing live lease tests exposed the unsafe interaction
  between `poll(2)` and Rust's buffered `StdinLock`; production reads were changed to
  direct handle reads after readiness instead of accepting the race.
- `exact_probe_revalidates_the_public_name_after_streaming` failed to compile before the
  final-entry identity revalidation hook and implementation existed.

### Round-1 implementation and security self-review

- `FileIdentity` now includes mount identity. Linux obtains `STATX_MNT_ID` with
  `statx(AT_EMPTY_PATH | AT_SYMLINK_NOFOLLOW)` and rejects kernels/filesystems that do
  not report it. macOS combines `fstatfs` filesystem ID with `st_dev`; every opened
  root/output/staging/slot/directory/file is checked against both identities. Windows
  uses volume serial plus file ID and rejects reparse points. The host cannot create a
  bind mount in the managed environment, so a same-volume/different-mount injection
  proves the decision boundary without claiming a host bind-mount execution.
- Slot creation distinguishes `CreatedButUnopened`; every error after successful
  `mkdirat` is retained, `reserved_ever` propagates retained state, and the deterministic
  post-mkdir/pre-open hook proves the slot remains without public visibility.
- Both `publish` and `lease` use independent 10-minute total and 2-second idle-frame
  deadlines. POSIX waits with `poll` then reads directly from the stdin descriptor;
  Windows waits with `WaitForSingleObject` then uses `ReadFile`. No worker thread is
  created. Real child tests keep stdin open, observe one `TIMEOUT` terminal, and prove a
  timed-out lease releases its kernel lock.
- Lease acquisition now records the opened lock identity, validates mount/volume,
  acquires the OS lock, and handle-relatively reopens/revalidates the lease-root entry.
  Deterministic post-open and post-lock replacement plus hardlink/symlink fixtures fail
  closed, preventing two holders on replaced inodes.
- The strict `NativeCode` enum preserves `TARGET_EXISTS`, `CAPACITY_FULL`,
  `SLOT_OCCUPIED`, `IDENTITY_CHANGED`, `UNSUPPORTED_FILESYSTEM`, `LEASE_BUSY`,
  `INVALID_REQUEST`, `PROTOCOL`, `IO`, `FAILED`, `RETAINED`, `ABORTED`, `TIMEOUT`, and
  `PARENT_CLOSED`; no raw path or OS error crosses stdout/stderr. Publish and lease EOF,
  abort, timeout, malformed input, contention, native failure, commit, and release paths
  emit at most one terminal while stdout is writable. A committed/released output-write
  failure never triggers a second terminal.
- The read-only exact committed probe is available through the Rust API and strict
  protocol. It opens the final tree handle-relatively; streams marker/artifact checks;
  validates exact protocol/project/task/attempt/slot/manifest binding, type/link/size/
  digest, directory set, and no extra entries; then revalidates project/output/final
  names. Exact matches yield `already-committed-exact`; mismatch, extra entry, link,
  content replacement, or entry replacement yields conflict without adopting, deleting,
  or modifying anything. Durable intent authority remains outside native code for Task 4.
- Unsupported no-replace evidence now reaches the platform adapter result. Every failure
  phase asserts retained marker/artifact contents appropriate to that phase and no public
  directory. The explicit threat limit is unchanged: a continuously malicious same-user
  process is outside the claim; one-shot substitutions and every detected ambiguity fail
  closed without recursive cleanup.
- Windows exact-tree enumeration is handle-relative using
  `GetFileInformationByHandleEx`; directory sync still returns `Unsupported` on failure,
  never optimistic durability. Windows/Linux source is real cfg-gated code with no path
  fallback, but was not cross-target compiled or run in this macOS-hosted round.

### Fresh round-1 GREEN evidence

Pinned Rust 1.85.1 host commands after all fixes:

```text
cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --check
PASS

cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PASS

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --test lease --test publication --test deadlines
PASS: 24 passed, 0 failed

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
PASS: 73 passed, 0 failed

pnpm supply-chain:check
SUPPLY_CHAIN_CHECK_PASS components=262

git diff --check
PASS
```

## Human-authorized exception — Prepared-to-Stolen cleanup ownership race

This section records the one-time exception authorized on 2026-08-14 after the normal
Task 2 SDD repair rounds were exhausted. The change is limited to the output lifecycle
state in `supervisor.rs`; it does not reset the five-round breaker or broaden Task 2.

### Exception RED evidence

A deterministic production-state test pauses the writer after it publishes sequence 0
and atomically changes `Idle -> Prepared`. It then lets timeout claim
`Open -> TimedOut`, pauses the watchdog after `Prepared -> Stolen`, lets the writer run
its terminal recheck and cleanup to completion, and only then lets the watchdog load the
stolen sequence. Four two-party barriers impose this ordering without sleeps or mocks.

Against the previous production cleanup, the pinned focused command ran one test and
failed only on the lost sequence:

```text
cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --lib writer_cleanup_cannot_erase_a_sequence_stolen_by_timeout -- --nocapture

FAILED: 0 passed, 1 failed
left: Some(18446744073709551615)
right: Some(0)
```

The old writer cleanup had overwritten watchdog-owned `Stolen` with `Idle` and then
stored `NO_OUTPUT_IN_FLIGHT`, so the timeout terminal could use `u64::MAX` instead of
the contiguous sequence 0.

### Exception implementation and self-review

- Terminal-recheck cleanup now changes `Prepared -> Idle` only with a compare-and-swap.
  It clears the in-flight sequence only when that CAS succeeds, proving the writer still
  owned `Prepared`. A failed CAS leaves watchdog-owned `Stolen` and its sequence intact.
- The writer stores the in-flight sequence with release ordering before its acquire-
  release `Idle -> Prepared` CAS. The watchdog's acquire-release
  `Prepared -> Stolen` CAS therefore acquires the published sequence before its acquire
  load. The writer's acquire terminal recheck observes `Open -> TimedOut`; its cleanup
  CAS failure acquires the competing `Stolen` transition and performs no stores.
- If the writer wins cleanup, the watchdog cannot steal that frame and observes `Idle`;
  only then does the writer release-clear the in-flight sequence. The single mutable
  `DeadlineOutput` writer contract prevents a second writer from entering this cleanup
  interval.
- `Prepared -> Stolen` same-sequence replacement, `Started -> Abandoned` partial-write
  behavior, completed-sequence-before-`Idle`, exactly-one terminal arbitration, bounded
  output, sanitization, and retained slot policy are unchanged. No filesystem, protocol,
  platform, Renderer, TypeScript, dependency, or legacy-runtime behavior changed.

The host remains macOS x64. This exception changes target-independent atomics and its
production-state regression ran on the host. Windows and Linux runtime verification is
still not claimed beyond the existing Task 2 target limits.

### Fresh exception GREEN evidence

Pinned Rust 1.85.1 host commands after the ownership fix:

```text
cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --lib writer_cleanup_cannot_erase_a_sequence_stolen_by_timeout -- --nocapture
PASS: 1 passed, 0 failed

cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --all -- --check
PASS

cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PASS

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --test lease --test publication --test deadlines --test supervisor --test windows_control_contract
PASS: 30 passed, 0 failed

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
PASS: 95 passed, 0 failed

pnpm supply-chain:check
SUPPLY_CHAIN_CHECK_PASS components=262

git diff --check
PASS
```
