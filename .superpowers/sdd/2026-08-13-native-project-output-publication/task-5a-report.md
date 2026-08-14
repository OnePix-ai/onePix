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
