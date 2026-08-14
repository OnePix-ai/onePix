# Task 5A report: native lease liveness and root-mutation fences

## Status

DONE_WITH_CONCERNS. Protocol/client/Main behavior is implemented and all required gates pass. Verification ran on the available `darwin-x64` host; the liveness fence has only the bounded observational semantics approved in design section 4.4 and is not an OS transaction.

## Implementation

- Bumped the native filesystem guard protocol and all repository-owned bindings to exact version `1.1`, including manifests, publication fixtures, supervisor fixtures, and durable project-output intents. Persisted `1.0` intents are rejected as foreign bindings; they are never adopted or rewritten.
- Added strict native `keepalive` input and `lease-alive` output frames. They are accepted only in `LeaseHeld`, use the next exact input/output sequences, and leave the ten-minute total deadline unchanged. The two-second idle deadline is refreshed only after a complete frame decodes successfully.
- Kept the native lease value owned while acknowledging keepalives. A real helper-process test exchanges three heartbeats over more than two seconds, proves same-project exclusion remains active, releases, and proves a later acquisition succeeds.
- Extended the opaque client lease with non-enumerable `signal`, `verifyActive()`, and `release()`. One per-lease lane serializes the 500 ms unref'ed heartbeat, explicit verification, and release; only one command/acknowledgment is in flight.
- Installed the frame waiter before each write so a fast acknowledgment cannot be mistaken for unsolicited output. Wrong, missing, trailing, malformed, and forced-exit observations permanently mark the lease lost.
- Made loss publication synchronous: phase/timer/loss cleanup are fixed before `AbortController.abort()` invokes listeners. Cleanup is non-rejecting, waits the actual child exit through `abortAndWait`, and releases the module-global permit through one idempotent finalizer. Release waits any already-queued verification, rejects new verification after consumption, sends the exact next release frame, and waits the clean child exit.
- Kept native authority private in Main. `ProjectMutationLeasePort` supplies only a frozen `{ signal, verifyActive }` guard and preserves the primary operation error over release errors.
- Preserved picker-under-lease ordering. Relocation fences after picker return, after canonicalization, after the revision reread, and immediately before `projects.relocate`; removal fences after reread and immediately before `projects.remove`. IPC and lease abort signals are synchronously checked without racing or abandoning the operation. Grant invalidation remains strictly after a successful repository mutation.

## Exact RED evidence

The repository did not provide a callable rustup proxy as `cargo`, so Rust commands used the same pinned `1.85.1-x86_64-apple-darwin` toolchain by absolute path and a restricted `PATH`.

1. Native protocol RED:

   ```text
   PATH=/Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin:/usr/local/bin:/usr/bin:/bin /Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin/cargo test --manifest-path native/onepix-fs-guard/Cargo.toml --test protocol --test lease
   error[E0599] (8 errors): no variants KeepAlive / LeaseAlive on Action, ActionResult, and OutputFrame
   test build failed
   ```

2. Supervised-client RED:

   ```text
   pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts
   Test Files  1 failed (1)
   Tests  10 failed | 26 passed (36)
   ```

   Exact causes included strict parser rejection at `protocol.ts:125`, missing `lease.signal`, missing `lease.verifyActive`, and busy cascades from leases stranded without the new loss cleanup.

3. Durable intent RED:

   ```text
   pnpm vitest run packages/persistence/test/project-output-intent-store.test.ts -t 'protocol 1.1|protocol 1.0'
   Test Files  1 failed (1)
   Tests  2 failed (2)
   ```

   A new `1.1` prepare was rejected, while a pre-existing `1.0` intent incorrectly loaded.

4. Main guard RED:

   ```text
   pnpm vitest run apps/desktop/test/project-mutation-lease.test.ts
   Test Files  1 failed (1)
   Tests  2 failed | 10 passed (12)
   ```

   The operation received no guard, so `signal` / `verifyActive` were unavailable.

5. ProjectService fence RED:

   ```text
   pnpm vitest run apps/desktop/test/project-service.test.ts -t 'fences lease loss|awaits an open picker' --reporter=verbose
   Test Files  1 failed (1)
   Tests  4 failed | 35 skipped (39)
   ```

   All four operations incorrectly resolved and reached revision-1 relocation or `removed: true` after simulated lease loss.

6. Reentrant loss-cleanup RED:

   ```text
   pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts -t 'publishes loss cleanup before abort listeners'
   Test Files  1 failed (1)
   Tests  1 failed | 38 skipped (39)
   AssertionError: expected true to be false (`releaseSettled`)
   ```

   The loss promise had been published after synchronous abort listeners ran. It is now installed before abort notification.

7. Trailing-ack integration RED:

   ```text
   pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts apps/desktop/test/project-mutation-lease.test.ts apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts --no-file-parallelism
   Test Files  1 failed | 3 passed (4)
   Tests  1 failed | 195 passed (196)
   FAIL marks lease-trailing-ack as permanently lost and aborts its signal
   ```

   A second acknowledgment arriving in a later pipe data event escaped the synchronous trailing-buffer check. The frame channel now observes unsolicited output, and command waiters are installed before writes.

8. Late type-integration RED:

   ```text
   pnpm typecheck
   client.ts(380,9): error TS2367
   ipc-handlers.test.ts(3716,61): error TS2554: Expected 1 arguments, but got 0.
   ```

   The phase check now uses the non-narrowing loss predicate and the IPC test lease stub supplies the narrow guard.

## GREEN and regression evidence

```text
PATH=.../1.85.1-x86_64-apple-darwin/bin:... /Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin/cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml -- --check
PASS (exit 0, no output)

PATH=... /Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin/cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
Finished dev profile; PASS

PATH=... /Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin/cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
98 passed; 0 failed (26 unit + 72 integration/contract tests; doc tests 0)

pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts apps/desktop/test/project-mutation-lease.test.ts apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts
Test Files  4 passed (4)
Tests  196 passed (196)

pnpm typecheck
$ tsc -p tsconfig.json --noEmit --pretty false
PASS

pnpm --filter @onepix/desktop build
electron-vite main/preload/renderer builds PASS
```

Additional protocol-binding regression:

```text
pnpm vitest run apps/desktop/test/native-fs-guard-manifest-bounds.test.ts apps/desktop/test/native-fs-guard-manifest.test.ts apps/desktop/test/project-output-publisher.test.ts packages/persistence/test/project-output-intent-store.test.ts
Test Files  4 passed (4)
Tests  92 passed (92)
```

No gate reported an unhandled rejection, leaked timer/listener, or open handle. The desktop build retained its existing informational Vite warning about a media module being both statically and dynamically imported.

## Changed files

Production:

- `native/onepix-fs-guard/src/protocol.rs`
- `native/onepix-fs-guard/src/main.rs`
- `native/onepix-fs-guard/src/supervisor.rs`
- `apps/desktop/src/native-fs-guard/manifest.ts`
- `apps/desktop/src/native-fs-guard/protocol.ts`
- `apps/desktop/src/native-fs-guard/client.ts`
- `packages/persistence/src/project-output-intent-store.ts`
- `apps/desktop/src/main/project-mutation-lease.ts`
- `apps/desktop/src/main/project-service.ts`

Tests and behaviorally complete fixture:

- `native/onepix-fs-guard/tests/action_flow.rs`
- `native/onepix-fs-guard/tests/cli.rs`
- `native/onepix-fs-guard/tests/deadlines.rs`
- `native/onepix-fs-guard/tests/lease.rs`
- `native/onepix-fs-guard/tests/protocol.rs`
- `native/onepix-fs-guard/tests/publication.rs`
- `native/onepix-fs-guard/tests/rejection_matrix.rs`
- `native/onepix-fs-guard/tests/rejections.rs`
- `apps/desktop/test/fixtures/fake-native-fs-guard.mjs`
- `apps/desktop/test/ipc-handlers.test.ts`
- `apps/desktop/test/native-fs-guard-client.test.ts`
- `apps/desktop/test/native-fs-guard-manifest-bounds.test.ts`
- `apps/desktop/test/native-fs-guard-manifest.test.ts`
- `apps/desktop/test/project-mutation-lease.test.ts`
- `apps/desktop/test/project-output-publisher.test.ts`
- `apps/desktop/test/project-service.test.ts`
- `packages/persistence/test/project-output-intent-store.test.ts`

Report:

- `.superpowers/sdd/2026-08-13-native-project-output-publication/task-5a-report.md`

The controller-owned `.superpowers/sdd/2026-08-13-native-project-output-publication/ledger.md` was not edited by this task and will not be staged or committed.

## Security and concurrency self-review

- The native machine accepts heartbeat only under the held lease, requires exact monotonically increasing frame sequences, denies extra/duplicate/out-of-order frames, and preserves bounded input/output and single-terminal behavior.
- Malformed bytes no longer refresh the native idle deadline. Successful heartbeat decode refreshes idle only; neither native nor client heartbeat extends the fixed whole-process deadline.
- The client has one serialized command lane. An already-queued verification may finish while release is entering `releasing`; release waits it. Once release consumes the authority, a new `verifyActive()` fails immediately and cannot enqueue another command.
- Expected acknowledgment waiters are registered before input writes. Any decoded line or partial unsolicited output with no waiter is treated as loss, including a trailing acknowledgment split into a separate OS pipe event.
- `markLeaseLost` fixes phase and installs a non-rejecting cleanup promise before firing synchronous abort listeners. `abortAndWait` failure is caught inside cleanup; both release and verification expose only `NATIVE_FS_GUARD_FAILED`. The permit finalizer is idempotent and tests prove exactly four replacement leases fit while the fifth remains busy.
- The exit observer marks only an `active` lease lost. During release, `waitForCleanExit` remains authoritative, so dual exit observation cannot settle release before the actual child exit. Delayed-exit and reentrant-abort tests exercise this ordering.
- Main never exposes `release` to the mutation operation. It performs synchronous abort checks plus awaited fresh native verification and never uses `Promise.race` to abandon the picker, canonicalization, repository reread, or mutation.
- Repository calls and grant invalidation remain ordered: loss before mutation produces zero repository mutations and zero invalidations; release failure after a completed repository mutation cannot roll the mutation back and does not duplicate invalidation.
- This fence deliberately does not claim atomicity between the final successful `lease-alive` observation and the subsequent OS filesystem mutation. A helper/lock failure in that unobservable gap cannot be made transactional by this protocol; this is the explicit section 4.4 limitation.

## Concerns

- Runtime verification was performed on `darwin-x64`. Rust Windows control-contract tests pass, but live Windows/Linux helper execution was not available in this workspace.
- The approved liveness fence narrows the stale-lease window but is not an OS transaction; no stronger guarantee is claimed.

## Fix round 1: lease lifecycle review findings

Independent review identified three lifecycle gaps. Each was reproduced through a consumer-visible RED before its production change.

### Finding 1: publish pipe closure/error as lease loss

Root cause: `FrameChannel` tracked buffered/error data but not finished stdout as unexpected lease output. Its stdout `end` path and `#fail()` also did not notify the installed lease observer. An ACK could therefore resolve, stdout could end before the verification continuation, and the continuation could still succeed.

RED:

```text
pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts -t 'stdout EOF|stdout error' --no-file-parallelism --reporter=verbose
Test Files  1 failed (1)
Tests  2 failed | 39 skipped (41)
EOF: promise resolved "undefined" instead of rejecting
error: expected lease.signal.aborted true, received false
```

The error assertion waits for the real stdout `error` event and one microtask, so a later 500 ms heartbeat cannot make the test pass indirectly.

GREEN:

```text
pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts -t 'stdout EOF|stdout error' --no-file-parallelism --reporter=verbose
Test Files  1 passed (1)
Tests  2 passed | 39 skipped (41)
```

Implementation: finished stdout is now unexpected while a lease is active; both EOF and stream failure notify the observer. The observer itself owns only `active` loss publication. A release in `releasing` remains governed by its already-queued command and `waitForCleanExit`, avoiding a false loss on the expected release EOF.

### Finding 2: close the final IPC-abort await window

Root cause: relocation and removal checked IPC/lease signals before the final awaited `verifyActive()`, but not after it. IPC abort during that acknowledgment wait was therefore invisible before the repository call.

RED:

```text
pnpm vitest run apps/desktop/test/project-service.test.ts -t 'rechecks IPC abort after the final' --no-file-parallelism --reporter=verbose
Test Files  1 failed (1)
Tests  2 failed | 39 skipped (41)
relocation: resolved revision 1 instead of rejecting
removal: resolved { removed: true } instead of rejecting
```

GREEN:

```text
pnpm vitest run apps/desktop/test/project-service.test.ts -t 'rechecks IPC abort after the final' --no-file-parallelism --reporter=verbose
Test Files  1 passed (1)
Tests  2 passed | 39 skipped (41)
```

Implementation: both signals are synchronously rechecked after the final verification and immediately before `projects.relocate` / `projects.remove`. The real filesystem repository tests hold the final verification pending, abort IPC, then release the ACK and prove zero repository calls, unchanged revision, and zero grant invalidations.

### Finding 3: dispose stream/listener and authority ownership

Root cause: successful release and loss cleanup finalized only the global permit. The consumed WeakMap record retained the process, stream listeners, and unexpected-output callback.

RED:

```text
pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts -t 'disposes lease stream ownership' --no-file-parallelism --reporter=verbose
Test Files  1 failed (1)
Tests  2 failed | 41 skipped (43)
successful release: stdout data listenerCount was 1, expected 0
observed loss: stdout data listenerCount was 1, expected 0
```

GREEN:

```text
pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts -t 'disposes lease stream ownership' --no-file-parallelism --reporter=verbose
Test Files  1 passed (1)
Tests  2 passed | 41 skipped (43)
```

Implementation: one idempotent finalizer is shared by clean release and loss. It runs only after clean exit or `abortAndWait`, stops scheduling, clears the unexpected callback, detaches owned stdout `data/end/error` and stderr `data/error` listeners, rejects/clears retained frame state, deletes the WeakMap authority, and finally releases the permit exactly once. After cleanup, both `verifyActive()` and `release()` reject as `NATIVE_FS_GUARD_AUTHORITY_INVALID`. Reentrant abort-listener release remains fixed and still waits the shared loss cleanup.

### Focused and complete fix-round verification

Focused amended suites:

```text
pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts apps/desktop/test/project-service.test.ts --no-file-parallelism
Test Files  2 passed (2)
Tests  84 passed (84)
```

The first four-file run exposed one fixture timing issue rather than a production semantic gap:

```text
Test Files  1 failed | 3 passed (4)
Tests  1 failed | 201 passed (202)
FAIL marks lease-trailing-ack as permanently lost and aborts its signal
```

The fixture wrote its duplicate ACK through two separate stdout writes, permitting the verification continuation to complete before the future second pipe event existed. Because the protocol can fail closed only after an observation, the behaviorally complete fixture now emits both ACK lines in one stdout write. This deterministically exercises an ACK plus already-observed trailing frame without inventing a delay or claiming knowledge of future output. The focused trailing test then passed (`1 passed | 42 skipped`).

Fresh complete Task 5A gates after all fix-round changes:

```text
PATH=.../1.85.1-x86_64-apple-darwin/bin:... cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml -- --check
PASS (exit 0, no output)

PATH=... cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PASS (exit 0)

PATH=... cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
98 passed; 0 failed

pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts apps/desktop/test/project-mutation-lease.test.ts apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts
Test Files  4 passed (4)
Tests  202 passed (202)

pnpm typecheck
$ tsc -p tsconfig.json --noEmit --pretty false
PASS

pnpm --filter @onepix/desktop build
electron-vite main/preload/renderer builds PASS
```

No amended test or gate reported an unhandled rejection, open handle, or timer leak. The existing informational Vite mixed static/dynamic import warning remains unchanged.

Fix-round changed files:

- `apps/desktop/src/native-fs-guard/client.ts`
- `apps/desktop/src/main/project-service.ts`
- `apps/desktop/test/native-fs-guard-client.test.ts`
- `apps/desktop/test/project-service.test.ts`
- `apps/desktop/test/fixtures/fake-native-fs-guard.mjs`
- `.superpowers/sdd/2026-08-13-native-project-output-publication/task-5a-report.md`

The section 4.4 boundary is unchanged: a successful final liveness observation and the subsequent OS filesystem mutation are not one transaction.

## Fix round 2: late unsolicited lease output

Scoped re-review found that round 1 had made the existing trailing-ACK fixture deterministic by placing both frames in one stdout write, but that same-chunk branch did not prove the separate later-event behavior. The same-chunk test remains because it exercises trailing data already observed before the verification continuation. Round 2 adds the distinct temporal case without asking an already-completed verification to reject retroactively.

### TDD evidence

The client test was added before the late-output fixture behavior. It first acquires a lease, awaits a successful `verifyActive()`, confirms the signal is still active, and then waits for a real later abort event.

RED:

```text
pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts -t 'later unsolicited acknowledgment' --no-file-parallelism --reporter=verbose
Test Files  1 failed (1)
Tests  1 failed | 43 skipped (44)
AssertionError: expected false to be true (`abortObserved` after 1,000 ms)
```

The failure proves the test did not pass from the same-chunk branch, automatic heartbeat, or an assertion on the already-resolved verification.

The fixture then gained a separate behavior for `lease-late-trailing-ack`: its first expected `lease-alive` is written immediately, and only after an independent 100 ms timer event does a second stdout write emit the unsolicited ACK. The client production implementation was unchanged.

GREEN:

```text
pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts -t 'later unsolicited acknowledgment' --no-file-parallelism --reporter=verbose
Test Files  1 passed (1)
Tests  1 passed | 43 skipped (44)
```

The test observes these consumer-visible boundaries:

- the first `verifyActive()` resolves before loss and is not retroactively reinterpreted;
- the later independent output event fires the lease abort signal;
- an abort-listener verification waits the shared actual-exit cleanup and returns the fixed failure;
- after cleanup, the authority is absent and rejects as `NATIVE_FS_GUARD_AUTHORITY_INVALID`;
- owned stdout/stderr listeners are detached;
- four replacement leases consume exactly four restored permits while a fifth remains busy, and all four release cleanly.

### Round-2 verification

Focused client suite:

```text
pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts --no-file-parallelism
Test Files  1 passed (1)
Tests  44 passed (44)
```

The first typecheck exposed only a test-wrapper inference issue after capturing the real spawned child for listener inspection:

```text
pnpm typecheck
apps/desktop/test/native-fs-guard-client.test.ts(58,31): error TS2379
ChildProcess is not assignable to ChildProcessWithoutNullStreams
```

The mock spawn path uses the production client's fixed three-pipe stdio options, so the captured child is now explicitly narrowed to `ChildProcessWithoutNullStreams`.

Fresh final TS gates:

```text
pnpm typecheck
$ tsc -p tsconfig.json --noEmit --pretty false
PASS

pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts apps/desktop/test/project-mutation-lease.test.ts apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts
Test Files  4 passed (4)
Tests  203 passed (203)
```

Rust was untouched in this round and was not rerun, as authorized by the round-2 brief. Round-2 changed files are limited to:

- `apps/desktop/test/fixtures/fake-native-fs-guard.mjs`
- `apps/desktop/test/native-fs-guard-client.test.ts`
- `.superpowers/sdd/2026-08-13-native-project-output-publication/task-5a-report.md`

No stronger pipe guarantee is claimed: the test proves loss after a later output event is actually observed, not knowledge of future bytes.

## Controller verification stabilization

The controller's fresh full native gate supplied the RED for the existing test `fs_guard::tests::timeout_after_mkdir_before_open_is_retained_and_preserves_the_slot`:

```text
PATH=... cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
FAIL fs_guard::tests::timeout_after_mkdir_before_open_is_retained_and_preserves_the_slot
assertion `left == right` failed: child exit left 2, right 1
```

An immediate isolated rerun passed, confirming scheduling sensitivity. Root-cause tracing showed that the test watchdog guessed with a 40 ms sleep, while `LifecycleState::begin_slot_create()` and the slot mkdir run on the reserve thread. Under full-suite load, `claim_timeout()` could run before `begin_slot_create()` and correctly return `Failed`; the Unix test hook blocks for 30 seconds only after mkdir.

Test-only stabilization replaces the guessed delay with a bounded condition wait for the actual `slot-00` path. Path visibility proves `begin_slot_create()` has run and mkdir has completed, placing the reserve thread inside the intended post-mkdir/pre-open hook. The loop polls every 10 ms and exits the child with distinct status 3 if the condition is absent after 10 seconds, so failure remains bounded and diagnostic. Production behavior and the original retained/slot-preserved assertions are unchanged.

GREEN evidence:

```text
PATH=... cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml fs_guard::tests::timeout_after_mkdir_before_open_is_retained_and_preserves_the_slot -- --exact --nocapture
test result: ok. 1 passed; 0 failed; finished in 0.01s

PATH=... cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml -- --check
PASS (exit 0, no output)

PATH=... cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PASS (exit 0)

PATH=... cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
98 passed; 0 failed
```

Changed files are limited to test code in `native/onepix-fs-guard/src/fs_guard.rs` and this report.

## Test stabilization scoped fix round 1

Re-review correctly identified that the prior condition was still too early: `slot-00` path visibility proves mkdir returned successfully, but does not prove `create_dir_exclusive()` has evaluated the test hook and entered its post-mkdir/pre-open block. The watchdog could claim in that remaining window, so the test could pass from `slot_owned` without exercising the intended adapter boundary.

TDD RED changed the watchdog to wait for the exact wished-for hook acknowledgment before that acknowledgment existed:

```text
PATH=... cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml fs_guard::tests::timeout_after_mkdir_before_open_is_retained_and_preserves_the_slot -- --exact --nocapture
error[E0425]: cannot find function `created_directory_block_entered` in module `crate::platform`
could not compile `onepix-fs-guard` (lib test)
```

The Unix hook now has a second `cfg(test)` atomic signal. Arming the one-shot block resets the signal; the hook publishes it immediately before the 30-second post-mkdir/pre-open sleep; a test-only platform re-export exposes the query. The watchdog condition-waits on that exact signal, retaining the 10 ms polling interval, 10-second bounded exit 3, retained exit 1, and final slot-preserved assertion. No non-test build contains the synchronization state or API.

Fresh GREEN evidence:

```text
PATH=... cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml fs_guard::tests::timeout_after_mkdir_before_open_is_retained_and_preserves_the_slot -- --exact --nocapture
test result: ok. 1 passed; 0 failed; finished in 0.01s

PATH=... cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml -- --check
PASS (exit 0, no output)

PATH=... cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PASS (exit 0)

PATH=... cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
98 passed; 0 failed
```

Scoped changed files: test-only sections of `native/onepix-fs-guard/src/fs_guard.rs`, `native/onepix-fs-guard/src/platform/unix.rs`, the test-only re-export in `native/onepix-fs-guard/src/platform/mod.rs`, and this report.
