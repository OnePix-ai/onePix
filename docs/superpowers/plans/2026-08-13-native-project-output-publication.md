# Native Project Output Publication Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the path-racy Node project-output helper with a packaged Rust guard that atomically publishes complete artifact trees without replacement, coordinates project mutations, retains ambiguous staging safely, and preserves exact Agent Batch rollback authority.

**Architecture:** TypeScript keeps project, task, artifact, persistence, and user-facing policy. A standalone `onepix-fs-guard` process supplies a strict versioned protocol, cross-process project lease, root-handle-relative traversal, exclusive staging, and the platform-specific atomic no-replace final rename. Publication intents live in repository-owned Persistence; a failed or uncertain staging tree is retained in one of 32 fixed slots and is never automatically adopted or recursively deleted.

**Tech Stack:** Rust 1.85.1, Cargo edition 2021, `serde`/`serde_json`, `sha2`, `libc`, `windows-sys`, Node.js 24+, Electron 43, strict TypeScript, Zod, Vitest, pnpm, electron-builder, GitHub Actions.

## Global Constraints

- Product-facing copy must use exactly `onePix` and `一素`; never introduce `OnePix`, `onePIX`, or `One Pixel`.
- The legacy source outside this repository is read-only and must not be bundled or invoked.
- Renderer code must not access Node.js, arbitrary IPC, provider secrets, FFmpeg, unrestricted filesystem APIs, absolute paths, native helper paths, or raw filesystem handles.
- Domain, Application, Pipeline, model-port, and Agent contracts must not depend on Electron, React, provider SDKs, Rust FFI, or concrete storage.
- Agent planning, memory, retrieval, tools, and skills remain above the deterministic Pipeline kernel and cannot bypass it.
- JSON task artifacts remain the first-release source of truth.
- Project publication is confined to the selected project root's managed `生成结果/<task_id>` path and never accepts a caller-controlled output path.
- Global output never invokes `onepix-fs-guard`.
- Final project publication is one atomic no-replace directory rename; an existing `<task_id>` entry is never overwritten or removed.
- The explicit threat model and same-user limitation in `docs/superpowers/specs/2026-08-13-native-project-output-publication-design.md` must be preserved verbatim in security-facing documentation and tests.
- Ambiguous, timed-out, identity-mismatched, or failed staging is retained; later runs never adopt or recursively delete a directory by prefix or manifest content.
- Native dependencies and the Rust toolchain are pinned; the helper is hashed, target-bound, packaged outside ASAR, and included in signing, licenses, SBOM, and release evidence.
- The native protocol version is `1.1`; lease keepalive is fixed at 500 ms, the helper idle-frame deadline remains 2 seconds, and the whole-process deadline remains 10 minutes.
- Use test-first development, strict TypeScript, narrow exports, strict protocol allowlists, bounded resources, and sanitized errors.

---

## File and Responsibility Map

- `native/onepix-fs-guard/Cargo.toml` — pinned native crate dependencies and binary metadata.
- `native/onepix-fs-guard/rust-toolchain.toml` — exact supported Rust toolchain.
- `native/onepix-fs-guard/src/protocol.rs` — exact protocol frames, validation, bounds, and state machine.
- `native/onepix-fs-guard/src/lease.rs` — cross-process project lease on POSIX and Windows.
- `native/onepix-fs-guard/src/fs_guard.rs` — opened-root traversal, exclusive staging, artifact streaming, durability, recovery receipt, and platform-neutral orchestration.
- `native/onepix-fs-guard/src/platform/{mod,unix,macos,linux,windows}.rs` — platform-specific no-follow opens and atomic no-replace publication.
- `native/onepix-fs-guard/src/main.rs` — minimal process entry point; no descendants or business logic.
- `native/onepix-fs-guard/tests/*.rs` — protocol, lease, filesystem, race, and recovery integration tests.
- `packages/persistence/src/project-output-intent-store.ts` — repository-owned durable publication intent and exact state transitions.
- `apps/desktop/src/native-fs-guard/{manifest,resolver,client,protocol}.ts` — shared trusted Main/Utility packaged-binary verification and strict supervised native client.
- `apps/desktop/src/utility/project-output-publisher.ts` — artifact/workspace orchestration through the native client.
- `apps/desktop/src/main/project-mutation-lease.ts` — Main-side lease client used by relocate/remove.
- `apps/desktop/src/main/project-service.ts` — revalidate and mutate project records while holding the lease.
- `apps/desktop/src/utility/agent/service.ts` — retryable aggregate Agent Batch ownership rollback.
- `scripts/native-fs-guard/*.mjs` — pinned target build, manifest generation, and verification.
- `resources/native/onepix-fs-guard/policy.json` — committed protocol, binary-name, target, and manifest-schema policy without foreign binary hashes.
- `.cache/native-fs-guard/<runtime-target>/manifest.json` — ignored target/version/digest inventory generated from the exact target binary and packaged with it.
- `electron-builder*.yml`, release scripts, and CI — target packaging, signing, SBOM, smoke, and evidence.

## Task 1: Versioned native protocol and Rust workspace

**Files:**
- Create: `native/onepix-fs-guard/Cargo.toml`
- Create: `native/onepix-fs-guard/Cargo.lock`
- Create: `native/onepix-fs-guard/rust-toolchain.toml`
- Create: `native/onepix-fs-guard/src/main.rs`
- Create: `native/onepix-fs-guard/src/protocol.rs`
- Create: `native/onepix-fs-guard/tests/protocol.rs`
- Modify: `.gitignore`
- Modify: `resources/third-party/release/THIRD_PARTY_NOTICES.md`
- Modify: `resources/third-party/release/third-party.cdx.json`

**Interfaces:**
- Consumes: trusted command-line values `publish | lease`, repository-owned lease root, canonical project root, validated `project_id`, `task_id`, `attempt_id`, expected revision, slot number, manifest digest, and protocol `1.1`.
- Produces: strict stdin/stdout NDJSON frames represented by `InputFrame` and `OutputFrame`; `ProtocolMachine::accept(InputFrame) -> Result<Action, GuardError>`; bounded `ArtifactSpec` values.

- [ ] **Step 1: Provision and verify the pinned Rust toolchain**

Run `rustup --version`. If `rustup` is not installed, stop and request explicit
approval to install the official Rust toolchain manager; do not curl-pipe an
unverified installer or substitute an unpinned system compiler. Then run:

```bash
rustup toolchain install 1.85.1 --profile minimal
rustup component add --toolchain 1.85.1 rustfmt clippy
rustc +1.85.1 --version
cargo +1.85.1 --version
```

Expected: both version commands report exactly `1.85.1`.

- [ ] **Step 2: Write protocol RED tests**

Add table-driven Rust tests that assert only these exact sequences are accepted:

```rust
hello(1.1) -> ready(1.1)
publish(meta) -> lease_acquired(root_identity)
manifest([artifact...]) -> artifact_ready(index)
chunk(index, sequence, base64) ... -> artifact_verified(index)
commit -> committed(attempt_id, manifest_sha256)
```

Add rejection cases for unknown or duplicate keys, wrong protocol, absolute or
backslash paths, empty/`.`/`..`/reserved segments, segment >255 bytes, relative
path >4096 bytes, artifact index/order changes, chunk >256 KiB decoded, invalid
base64, duplicate terminal frames, >16,384 artifacts, integer overflow, and
input/output budget exhaustion.

- [ ] **Step 3: Run the protocol test and verify RED**

Run:

```bash
cargo +1.85.1 test --manifest-path native/onepix-fs-guard/Cargo.toml --test protocol
```

Expected: FAIL because the crate and protocol machine do not exist.

- [ ] **Step 4: Create the minimal pinned crate and exact protocol machine**

Use this dependency boundary in `Cargo.toml` and commit the generated lockfile:

```toml
[package]
name = "onepix-fs-guard"
version = "0.1.0"
edition = "2021"
license = "Apache-2.0"
publish = false

[dependencies]
base64 = "=0.22.1"
libc = "=0.2.180"
serde = { version = "=1.0.228", features = ["derive"] }
serde_json = "=1.0.149"
sha2 = "=0.10.9"

[target.'cfg(windows)'.dependencies]
windows-sys = { version = "=0.61.2", features = [
  "Win32_Foundation",
  "Win32_Storage_FileSystem",
  "Win32_System_IO",
] }
```

Pin `channel = "1.85.1"`, `profile = "minimal"`, and the matching target for
each CI job in `rust-toolchain.toml`. Implement enums with `#[serde(deny_unknown_fields)]`,
explicit string protocol values, a monotonic frame sequence, and checked integer
arithmetic. `main.rs` must only parse trusted CLI mode, construct the machine,
read bounded lines, write bounded frames, and exit nonzero on every closed error.

- [ ] **Step 5: Run Rust formatting, lint, and protocol GREEN tests**

Run:

```bash
cargo +1.85.1 fmt --manifest-path native/onepix-fs-guard/Cargo.toml --check
cargo +1.85.1 clippy --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
cargo +1.85.1 test --manifest-path native/onepix-fs-guard/Cargo.toml --test protocol
```

Expected: PASS; malformed frames never reach a filesystem action.

- [ ] **Step 6: Update dependency inventory and commit**

Add exact Rust dependency licenses and package URLs to the existing third-party
notices and CycloneDX JSON, ignoring only `native/onepix-fs-guard/target/`.

```bash
git add native/onepix-fs-guard .gitignore resources/third-party/release
git commit -m "feat: define native filesystem guard protocol"
```

## Task 2: Project lease, exclusive staging, and atomic no-replace publication

**Files:**
- Create: `native/onepix-fs-guard/src/lease.rs`
- Create: `native/onepix-fs-guard/src/fs_guard.rs`
- Create: `native/onepix-fs-guard/src/platform/mod.rs`
- Create: `native/onepix-fs-guard/src/platform/unix.rs`
- Create: `native/onepix-fs-guard/src/platform/linux.rs`
- Create: `native/onepix-fs-guard/src/platform/macos.rs`
- Create: `native/onepix-fs-guard/src/platform/windows.rs`
- Modify: `native/onepix-fs-guard/src/main.rs`
- Test: `native/onepix-fs-guard/tests/lease.rs`
- Test: `native/onepix-fs-guard/tests/publication.rs`
- Test: `native/onepix-fs-guard/tests/fixtures/race_driver.rs`

**Interfaces:**
- Consumes: validated protocol actions from Task 1.
- Produces: `ProjectLease::acquire(lease_root, project_id)`, `GuardedProjectRoot::open(canonical_root)`, `PublicationSession::reserve(slot)`, `write_artifact`, and `commit_no_replace`; terminal outcome `Committed | Retained | Failed`.

- [ ] **Step 1: Add deterministic lease and publication RED tests**

Test two processes contending on one `project_id`, different project IDs not
blocking one another, crash/pipe-close lock release, and invalid lease roots.
Test 32 fixed staging slots across concurrent processes and prove process 33
fails before artifact bytes are read.

Add platform-native race hooks immediately before final rename. Prove an entry
created at `生成结果/<task_id>` in that hook remains byte-for-byte/inode-identical
and commit fails. Test output/root replacement, link/reparse insertion, artifact
hardlinks, FIFO/device/socket entries, digest/size mismatch, unsupported
filesystem semantics, and no visibility of `<task_id>` before commit.

Add a failure at each build phase and assert the staging slot remains retained;
the helper must perform no recursive cleanup and a later run must treat every
existing slot as occupied, never as adoptable ownership.

- [ ] **Step 2: Run platform tests and verify RED**

Run:

```bash
cargo +1.85.1 test --manifest-path native/onepix-fs-guard/Cargo.toml --test lease --test publication
```

Expected: FAIL because the lease and native filesystem implementation are absent.

- [ ] **Step 3: Implement handle-relative platform adapters**

Implement a narrow platform trait:

```rust
trait PlatformFs {
    type Root;
    fn open_root(path: &OsStr) -> Result<Self::Root, GuardError>;
    fn identity(root: &Self::Root) -> Result<FileIdentity, GuardError>;
    fn reserve_slot(root: &Self::Root, slot: u8) -> Result<Slot, GuardError>;
    fn create_artifact(slot: &Slot, path: &PortablePath) -> Result<ArtifactWriter, GuardError>;
    fn flush_tree(slot: &Slot) -> Result<(), GuardError>;
    fn rename_no_replace(slot: Slot, output: &Self::Root, task: &TaskId) -> Result<(), GuardError>;
}
```

On Linux use `openat`/`mkdirat`/`fstatat` with no-follow checks and
`renameat2(RENAME_NOREPLACE)`. On macOS use the corresponding `*at` traversal and
`renameatx_np(RENAME_EXCL)`. On Windows use reparse-safe directory handles,
file-ID checks, and `SetFileInformationByHandle` rename information with the
replace flag absent. An unavailable primitive or filesystem guarantee returns
`UNSUPPORTED_FILESYSTEM`; do not fall back to path-based rename.

The staging tree must be created in fixed `slot-00` through `slot-31` names,
contain an exact attempt marker, create every component exclusively, reject all
links/reparse points and non-regular artifacts, flush all artifacts and
directories, and perform no destructive cleanup. A retained slot consumes
capacity until the user removes it outside onePix.

- [ ] **Step 4: Implement the cross-process lease**

Derive a fixed lock filename from the validated `project_id` only. Use `flock`
on a repository-owned opened lease file on POSIX and `LockFileEx` on Windows.
Hold the lock for the entire helper lifetime. Close the helper when stdin closes,
after emitting a retained terminal if a slot was reserved but not committed.

- [ ] **Step 5: Run native GREEN tests and sanitizer-friendly checks**

Run:

```bash
cargo +1.85.1 fmt --manifest-path native/onepix-fs-guard/Cargo.toml --check
cargo +1.85.1 clippy --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
cargo +1.85.1 test --manifest-path native/onepix-fs-guard/Cargo.toml
```

Expected: PASS on the host; platform-gated tests compile only for their target.

- [ ] **Step 6: Commit native publication**

```bash
git add native/onepix-fs-guard
git commit -m "feat: publish project output with native guard"
```

## Task 3: Packaged-helper manifest, resolver, and supervised TypeScript client

**Files:**
- Create: `apps/desktop/src/native-fs-guard/manifest.ts`
- Create: `apps/desktop/src/native-fs-guard/protocol.ts`
- Create: `apps/desktop/src/native-fs-guard/resolver.ts`
- Create: `apps/desktop/src/native-fs-guard/client.ts`
- Create: `apps/desktop/test/native-fs-guard-manifest.test.ts`
- Create: `apps/desktop/test/native-fs-guard-client.test.ts`
- Create: `apps/desktop/test/fixtures/fake-native-fs-guard.mjs`

**Interfaces:**
- Consumes: target-bound resource manifest and a production resources root supplied by trusted Utility startup.
- Produces: `NativeFsGuardClient.acquireLease(request)`, `publish(request, artifacts)`, `NativeFsGuardOutcome`, and a runtime-opaque `ProjectMutationLease` whose release is single-use and client-bound.

- [ ] **Step 1: Add resolver and client RED tests**

Test exact manifest schema/version/target, duplicate targets, wrong digest/size,
symlinked helper or manifest, group/world-writable POSIX helper, unsafe Windows
ACL/reparse-point helper, wrong executable type, resources
escape, unexpected target, and production rejection of injected paths.

Using the fake helper, test exact frame sequence and artifact binding, scrubbed
environment, no shell, no descendants, stdout/stderr/line budgets, idle and
total timeouts, cooperative abort then forced kill, wait-for-exit before permit
release, malformed/trailing frames, missing terminal, duplicate terminal,
protocol/version mismatch, and cross-instance N/N+1 no-queue capacity.

- [ ] **Step 2: Run focused TypeScript tests and verify RED**

Run:

```bash
pnpm vitest run apps/desktop/test/native-fs-guard-manifest.test.ts apps/desktop/test/native-fs-guard-client.test.ts
```

Expected: FAIL because the resolver and client do not exist.

- [ ] **Step 3: Implement narrow manifest and protocol parsers**

Use strict Zod objects with exact target enum
`darwin-x64 | darwin-arm64 | win32-x64 | linux-x64`, protocol literal `1.1`,
SHA-256, byte size, relative packaged path, and binary version. Do not export an
absolute path. Resolve and hash the binary from the trusted resources root,
reject symlinks, verify containment and target, then return a WeakMap-backed
runtime-opaque launch authority accepted only by the same client.

- [ ] **Step 4: Implement the supervised native client**

Spawn the verified executable directly with `shell: false`, closed extra
descriptors, minimal locale/system variables only, bounded pipes, and no
`NODE_OPTIONS`, `NODE_PATH`, provider credentials, user shell variables, or task
environment. Implement one module-global permit shared across client instances.
Reserve it before manifest resolution or artifact reads and release it after the
single helper exits and the outcome is durably acknowledged.

Parse every frame against an expected exact state containing phase, frame
sequence, artifact index, path, size, digest, and byte sequence. Timeout races
all lifecycle hooks and pipe operations. Dispose sends `abort`, waits the short
grace period, kills the one descendant-free process, waits for exit, and returns
`retained` when a slot might exist.

- [ ] **Step 5: Run client GREEN tests, typecheck, and build**

Run:

```bash
pnpm vitest run apps/desktop/test/native-fs-guard-manifest.test.ts apps/desktop/test/native-fs-guard-client.test.ts
pnpm typecheck
pnpm --filter @onepix/desktop build
```

Expected: PASS; the production client cannot spawn an unverified helper.

- [ ] **Step 6: Commit the native client**

```bash
git add apps/desktop/src/native-fs-guard apps/desktop/test/native-fs-guard-*.test.ts apps/desktop/test/fixtures/fake-native-fs-guard.mjs
git commit -m "feat: supervise native filesystem guard"
```

## Task 4: Durable publication intents and native ProjectOutputPublisher

**Files:**
- Create: `packages/persistence/src/project-output-intent-store.ts`
- Modify: `packages/persistence/src/index.ts`
- Test: `packages/persistence/test/project-output-intent-store.test.ts`
- Modify: `apps/desktop/src/utility/project-output-publisher.ts`
- Delete: `apps/desktop/src/utility/project-output-helper-source.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/test/project-output-publisher.test.ts`

**Interfaces:**
- Consumes: `TaskWorkspaceStore`, `ProjectRepository`, `ArtifactStore`, `NativeFsGuardClient`, and repository-owned `ProjectOutputIntentStore`.
- Produces: `prepare`, `markCommitted`, and `markRetained` intent transitions; `ProjectOutputPublisher.complete(taskId)` with global no-op and native project publication.

- [ ] **Step 1: Add intent-store RED tests**

Define a strict record with `schema_version: 1`, protocol `1.1`, task/project IDs,
expected project revision, random attempt ID, manifest digest, artifact count,
total bytes, slot `0..31`, timestamps, and state
`prepared | committed | retained`.

Test canonical atomic persistence, exact task/project binding, immutable manifest,
allowed transition graph, stale revision rejection, overlapping transition
serialization, process restart, corrupt/duplicate data, symlink/root replacement,
and no absolute path in serialized JSON or errors.

- [ ] **Step 2: Run persistence tests and verify RED**

Run:

```bash
pnpm vitest run packages/persistence/test/project-output-intent-store.test.ts
```

Expected: FAIL because the intent store does not exist.

- [ ] **Step 3: Implement the intent store**

Use existing `writeAtomicCanonicalJson` and repository-owned roots. Keep exports
narrow: `ProjectOutputIntentStore`, `FsProjectOutputIntentStore`, and the strict
record/outcome types. Serialize transitions by task ID and never expose storage
paths or native identities.

- [ ] **Step 4: Rewrite publisher RED tests around the native boundary**

Replace Node-helper implementation tests with contract tests proving:

- global returns before helper resolution/artifact reads;
- project intent is prepared before helper launch;
- helper lease is acquired before the project revision/root recheck;
- artifacts are ordered, exact, bounded, and streamed once;
- `committed` marks the same attempt committed and completes the task;
- lost-response replay accepts only an exact committed attempt/manifest;
- retained, timeout, conflict, changed project, unsupported filesystem, or
  malformed response marks retained/failed and never falls back to global;
- a success mark failure is recoverable without deleting final output;
- only one durable task terminal remains through `TaskCoordinator`.

- [ ] **Step 5: Implement the native publisher and remove the Node helper**

Load and validate artifacts using the existing 16,384 count and publication byte
budget. Compute one canonical manifest digest. Prepare the durable attempt,
invoke `NativeFsGuardClient.publish`, re-read the project immediately after
`lease-acquired`, and transition the same attempt based on the terminal outcome.
Do not retain any path-based mutation fallback or import the removed helper
source.

- [ ] **Step 6: Run focused and adjacent tests**

Run:

```bash
pnpm vitest run packages/persistence/test/project-output-intent-store.test.ts apps/desktop/test/project-output-publisher.test.ts packages/application/test/task-coordinator.test.ts packages/persistence/test/artifact-store.test.ts
pnpm typecheck
pnpm --filter @onepix/desktop build
```

Expected: PASS; all project mutation is behind the native client.

- [ ] **Step 7: Commit publisher replacement**

```bash
git add packages/persistence/src/project-output-intent-store.ts packages/persistence/src/index.ts packages/persistence/test/project-output-intent-store.test.ts apps/desktop/src/utility/project-output-publisher.ts apps/desktop/src/utility/index.ts apps/desktop/test/project-output-publisher.test.ts
git rm apps/desktop/src/utility/project-output-helper-source.ts
git commit -m "feat: publish project artifacts through native guard"
```

## Task 5: Lease project relocation/removal and preserve project invariants

**Files:**
- Create: `apps/desktop/src/main/project-mutation-lease.ts`
- Modify: `apps/desktop/src/main/project-service.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/test/project-service.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `apps/desktop/test/project-mutation-lease.test.ts`

**Interfaces:**
- Consumes: the same packaged helper resolver/protocol and repository-owned lease root as Utility.
- Produces: `ProjectMutationLeasePort.withLease(projectId, operation)`; relocate/remove re-read the project and expected revision only after lease acquisition.

- [ ] **Step 1: Add Main lease RED tests**

Test relocate and remove blocked behind an active publish lease, cancelled folder
selection releasing the lease, expected-revision changes while waiting, helper
timeout/failure, sender destruction during picker or mutation, rename not taking
a root-mutation lease, folder-open not taking a mutation lease, and distinct
projects proceeding independently.

- [ ] **Step 2: Run Main tests and verify RED**

Run:

```bash
pnpm vitest run apps/desktop/test/project-mutation-lease.test.ts apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts
```

Expected: FAIL because relocation/removal are not lease-linearized.

- [ ] **Step 3: Implement the narrow Main lease port**

Create a Main-owned wrapper around the verified native client. Expose only:

```ts
interface ProjectMutationLeasePort {
  withLease<T>(projectId: ProjectId, operation: () => Promise<T>): Promise<T>;
}
```

The opaque native authority must stay inside the wrapper, reject clone/forgery/
double release, and hold the lease until `operation` settles and the helper exits.

- [ ] **Step 4: Reorder relocate and remove under the lease**

Validate public inputs, acquire the project lease, re-read the current project,
compare `expectedRevision`, then perform exactly one repository mutation.
Invalidate file grants only after success. Picker cancellation returns undefined
without a mutation; project removal still never deletes the user's folder.

- [ ] **Step 5: Run Main GREEN tests and commit**

Run:

```bash
pnpm vitest run apps/desktop/test/project-mutation-lease.test.ts apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts
pnpm typecheck
```

```bash
git add apps/desktop/src/main/project-mutation-lease.ts apps/desktop/src/main/project-service.ts apps/desktop/src/main/index.ts apps/desktop/test/project-mutation-lease.test.ts apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts
git commit -m "fix: lease project root mutations"
```

## Task 5A: Keep native leases alive and fence root mutations

**Files:**
- Modify: `native/onepix-fs-guard/src/protocol.rs`
- Modify: `native/onepix-fs-guard/src/main.rs`
- Modify: `native/onepix-fs-guard/tests/protocol.rs`
- Modify: `native/onepix-fs-guard/tests/lease.rs`
- Modify: `apps/desktop/src/native-fs-guard/manifest.ts`
- Modify: `apps/desktop/src/native-fs-guard/protocol.ts`
- Modify: `apps/desktop/src/native-fs-guard/client.ts`
- Modify: `packages/persistence/src/project-output-intent-store.ts`
- Modify: `packages/persistence/test/project-output-intent-store.test.ts`
- Modify: `apps/desktop/src/main/project-mutation-lease.ts`
- Modify: `apps/desktop/src/main/project-service.ts`
- Modify: `apps/desktop/test/native-fs-guard-client.test.ts`
- Modify: `apps/desktop/test/project-mutation-lease.test.ts`
- Modify: `apps/desktop/test/project-service.test.ts`

**Interfaces:**
- Consumes: the reviewed opaque lease authority, native process supervisor,
  project picker, project repository, and exact protocol schemas from Tasks 2,
  3, and 5.
- Produces: protocol `1.1` frames `keepalive` and `lease-alive`; a
  `ProjectMutationLease.verifyActive(): Promise<void>` liveness fence and
  `signal: AbortSignal`; and
  `ProjectMutationLeasePort.withLease(projectId, operation)` where `operation`
  receives a Main-only `ProjectMutationLeaseGuard` with the same two narrow
  capabilities.

- [ ] **Step 1: Add native lease-liveness RED tests**

Add literal protocol tests proving that `keepalive` is accepted only in
`LeaseHeld`, consumes the next exact input sequence, emits `lease-alive` at the
next exact output sequence, rejects duplicates/out-of-order/extra keys, and does
not reset the ten-minute total deadline. Add a real process test that acquires a
lease, exchanges keepalives for more than the two-second idle deadline, and
proves a second process cannot acquire the same project until the first releases
or exits.

- [ ] **Step 2: Run native RED tests**

Run:

```bash
cargo +1.85.1 test --manifest-path native/onepix-fs-guard/Cargo.toml --test protocol --test lease
```

Expected: FAIL because protocol `1.1`, `keepalive`, and `lease-alive` do not
exist and the current helper drops the lease after two idle seconds.

- [ ] **Step 3: Implement the native heartbeat state**

Add strict `KeepAlive` input/output/action/result variants. In `run_lease`,
acknowledge keepalive only while the `ProjectLease` value is still owned. Keep
the two-second `DeadlineReader` idle limit and ten-minute `TotalDeadline`
unchanged; only a successfully decoded next frame resets idle. Preserve the
single terminal/output-sequence and bounded input/output rules.

- [ ] **Step 4: Add supervised-client RED tests**

Using the real packaged-helper resolver boundary or the existing behaviorally
complete helper fixture, prove: automatic 500 ms keepalive holds the same
project lease beyond two seconds; one keepalive is in flight; release waits for
an in-flight acknowledgment; wrong/missing/trailing acknowledgments and forced
helper exit abort `signal`, make `verifyActive()` reject with a sanitized code,
wait for actual exit, and release the module-global permit once; total timeout
is not extended by keepalive; clone/foreign/double release remain rejected.

- [ ] **Step 5: Run TypeScript client RED tests**

Run:

```bash
pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts
```

Expected: FAIL because the current client sends no keepalive and exposes only
`release()`.

- [ ] **Step 6: Implement serialized client liveness**

Bump `NATIVE_FS_GUARD_PROTOCOL_VERSION` to `1.1`. Extend the strict Zod output
schema with `lease-alive`. Give each WeakMap lease record a single serialized
command lane, a 500 ms unref'ed timer, an `AbortController`, and exact next
sequence state. `verifyActive()` enqueues an immediate keepalive and waits for
its acknowledgment. `release()` closes scheduling, waits for the current lane,
sends the next exact release frame, waits for actual exit, and disposes timer,
listeners, controller, and permit exactly once. A loss path aborts the signal,
stops scheduling, waits for actual exit, and never fabricates `released`.
Update the durable project-output intent protocol literal to `1.1`; an existing
`1.0` intent is a foreign binding and remains fail-closed rather than being
silently upgraded or adopted.

- [ ] **Step 7: Add Main mutation-fence RED tests**

Add real-boundary tests in which relocation's picker stays open for more than
two seconds while a competing same-project lease remains excluded. Add
deterministic helper-loss tests before picker return and immediately before the
repository mutation; both must yield zero repository mutations and zero grant
invalidations. Verify distinct projects still proceed, picker cancellation
releases cleanly, and the operation remains awaited after signal abort rather
than being abandoned through `Promise.race`.

- [ ] **Step 8: Implement the Main-only guard**

Change the port to:

```ts
interface ProjectMutationLeaseGuard {
  readonly signal: AbortSignal;
  verifyActive(): Promise<void>;
}

interface ProjectMutationLeasePort {
  withLease<T>(
    projectId: ProjectId,
    operation: (guard: ProjectMutationLeaseGuard) => Promise<T>,
  ): Promise<T>;
}
```

Keep the native authority private to the wrapper. In relocate, call
`verifyActive()` after picker return, after canonicalization, after project
revision re-read, and directly before `projects.relocate`. In remove, call it
after revision re-read and directly before `projects.remove`. Merge the IPC
abort signal with the lease signal only for checks; do not race or abandon the
operation. Preserve the original operation error over cleanup errors and keep
success invalidation after the repository mutation.

- [ ] **Step 9: Run GREEN and regression gates**

Run:

```bash
cargo +1.85.1 fmt --manifest-path native/onepix-fs-guard/Cargo.toml -- --check
cargo +1.85.1 clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
cargo +1.85.1 test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
pnpm vitest run apps/desktop/test/native-fs-guard-client.test.ts apps/desktop/test/project-mutation-lease.test.ts apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts
pnpm typecheck
pnpm --filter @onepix/desktop build
```

Expected: PASS with no unhandled process, timer, listener, or open-handle output.

- [ ] **Step 10: Commit the cross-task repair**

```bash
git add native/onepix-fs-guard apps/desktop/src/native-fs-guard packages/persistence/src/project-output-intent-store.ts packages/persistence/test/project-output-intent-store.test.ts apps/desktop/src/main/project-mutation-lease.ts apps/desktop/src/main/project-service.ts apps/desktop/test/native-fs-guard-client.test.ts apps/desktop/test/project-mutation-lease.test.ts apps/desktop/test/project-service.test.ts docs/superpowers/specs/2026-08-13-native-project-output-publication-design.md docs/superpowers/plans/2026-08-13-native-project-output-publication.md
git commit -m "fix: keep project mutation leases alive"
```

## Task 6: Retryable Agent Batch workspace rollback

**Files:**
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `apps/desktop/test/utility/agent-service.test.ts`
- Modify: `apps/desktop/src/utility/agent/execution-start-port.ts`
- Test: `apps/desktop/test/utility/agent-execution-start-port.test.ts`

**Interfaces:**
- Consumes: store-bound opaque `TaskWorkspaceOwnership` values and their existing retryable-delete semantics.
- Produces: one WeakMap-backed aggregate rollback receipt per Agent binding; exact reverse retry without task-ID authority or swallowed cleanup failure.

- [ ] **Step 1: Add deterministic aggregate rollback RED tests**

Cover root/child create failure at every index, multiple cleanup failures, exact
reverse ordering, primary creation error preservation, retryable versus terminal
delete outcomes, partial retry, process-local clone/forgery rejection, store/
service binding, overlapping calls rejected synchronously, double use, accepted
binding discarding deletion authority, and exact deterministic task IDs becoming
creatable after a successful retry.

- [ ] **Step 2: Run Agent tests and verify RED**

Run:

```bash
pnpm vitest run apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-execution-start-port.test.ts
```

Expected: FAIL because `deleteIfOwned` rejection is swallowed and receipts are lost.

- [ ] **Step 3: Implement aggregate claim and retry state**

Store opaque receipt state in a service-bound WeakMap:

```ts
interface AgentWorkspaceRollbackState {
  readonly primary: Error;
  readonly pending: TaskWorkspaceOwnership[];
  status: "available" | "in_flight" | "consumed";
}
```

Claim before the first await. Attempt every pending ownership in reverse order,
remove only terminal/successful entries, return failed retry authority internally,
and throw a sanitized error that preserves the primary error as `cause` without
paths. The execution-start port retains and retries the aggregate before allowing
the same deterministic binding to start again.

- [ ] **Step 4: Run Agent GREEN and adjacent persistence tests**

Run:

```bash
pnpm vitest run apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-execution-start-port.test.ts packages/persistence/test/task-workspace-store.test.ts packages/persistence/test/agent-stores.test.ts
pnpm typecheck
```

Expected: PASS; no owned workspace cleanup failure is swallowed.

- [ ] **Step 5: Commit Agent rollback**

```bash
git add apps/desktop/src/utility/agent/service.ts apps/desktop/src/utility/agent/execution-start-port.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-execution-start-port.test.ts
git commit -m "fix: retain agent workspace rollback authority"
```

## Task 7: Native build, target manifest, packaging, signing, and Linux lane

**Files:**
- Create: `scripts/native-fs-guard/build.mjs`
- Create: `scripts/native-fs-guard/manifest.mjs`
- Create: `scripts/native-fs-guard/verify.mjs`
- Create: `scripts/native-fs-guard/smoke.mjs`
- Create: `scripts/test/native-fs-guard-build.test.mjs`
- Create: `resources/native/onepix-fs-guard/policy.json`
- Modify: `package.json`
- Modify: `apps/desktop/package.json`
- Modify: `electron-builder.yml`
- Modify: `electron-builder.release.yml`
- Modify: `.github/workflows/desktop-build.yml`
- Modify: `scripts/release/package-policy.mjs`
- Modify: `scripts/release/verify-target.mjs`
- Modify: `scripts/release/supply-chain-policy.mjs`
- Modify: `scripts/m8/trusted-evidence.mjs`
- Modify: `packages/release/src/budgets.ts`
- Modify: `packages/release/test/budgets.test.ts`
- Test: `scripts/test/release-package-policy.test.mjs`
- Test: `scripts/test/release-verify-target.test.mjs`

**Interfaces:**
- Consumes: reviewed native source, pinned toolchain/lockfile, target triple, and protected release environment.
- Produces: target binary cache, canonical signed helper manifest, electron-builder resources, release evidence, and smoke result for `darwin-x64`, `darwin-arm64`, `win32-x64`, and `linux-x64`.

- [ ] **Step 1: Add build/packaging policy RED tests**

Test exact target allowlist, target-to-Rust-triple mapping, frozen lockfile,
reviewed-source digest input, no host fallback, missing/wrong binary rejection,
manifest canonicalization, duplicate/writable/symlink binary rejection, binary
budget, helper outside ASAR, exactly one target binary, and release evidence/SBOM
inventory. Add Linux package-policy and verification record cases without
weakening macOS notarization or Windows Authenticode requirements.

- [ ] **Step 2: Run script tests and verify RED**

Run:

```bash
node --test scripts/test/native-fs-guard-build.test.mjs scripts/test/release-package-policy.test.mjs scripts/test/release-verify-target.test.mjs
```

Expected: FAIL because native build and Linux target policy are absent.

- [ ] **Step 3: Implement deterministic native build and manifest scripts**

`build.mjs` invokes `cargo +1.85.1 build --locked --release --target <triple>`
with `shell: false`, a minimal environment, explicit cwd, and bounded output.
It copies only the exact executable into `.cache/native-fs-guard/<runtime-target>/`.
`manifest.mjs` hashes bytes and writes a canonical target record beside the
exact built binary in `.cache/native-fs-guard/<runtime-target>/`; neither binary
nor generated target manifest is committed. The committed `policy.json` fixes
protocol `1.1`, allowed runtime targets, binary names, and target-manifest schema
without foreign-platform hashes. `verify.mjs` checks target, version, digest,
size, type, safe platform permissions/ACL, and protocol self-test.
`smoke.mjs` publishes one two-file tree, proves existing-target no-overwrite, and
uses a fresh temporary root.

- [ ] **Step 4: Package the helper and extend release evidence**

Add the target helper and manifest as `extraResources` outside ASAR. Extend the
package size budget by a separately reviewed `native_fs_guard` subject rather
than silently enlarging `app_asar`. Include the helper in signature/notarization
verification, third-party notices, CycloneDX, target checksums, attestation, and
trusted evidence.

Add root/Desktop scripts:

```json
"native-fs-guard:build": "node scripts/native-fs-guard/build.mjs",
"native-fs-guard:verify": "node scripts/native-fs-guard/verify.mjs",
"package:release:linux:x64": "pnpm --filter @onepix/desktop package:release:linux:x64"
```

- [ ] **Step 5: Add the Linux x64 CI target**

Add `ubuntu-24.04` / `linux-x64` to the protected matrix, install Rust 1.85.1
with the exact target, build/test/verify the helper before desktop build, package
the Linux target, run native smoke, and upload the same checksum/attestation
evidence. Add equivalent pinned Rust setup and native steps to macOS x64/arm64
and Windows x64 jobs.

- [ ] **Step 6: Run local policy, build, package-config, and desktop checks**

Run on the host target:

```bash
pnpm native-fs-guard:build -- --target darwin-arm64
pnpm native-fs-guard:verify -- --target darwin-arm64
node --test scripts/test/native-fs-guard-build.test.mjs scripts/test/release-package-policy.test.mjs scripts/test/release-verify-target.test.mjs
pnpm --filter @onepix/desktop build
pnpm typecheck
```

On non-arm64 hosts substitute the exact host runtime target. Expected: PASS;
cross-target native smoke remains a CI responsibility.

- [ ] **Step 7: Commit packaging and supply-chain integration**

```bash
git add native/onepix-fs-guard/Cargo.lock scripts/native-fs-guard scripts/test resources/native resources/third-party package.json apps/desktop/package.json electron-builder.yml electron-builder.release.yml .github/workflows/desktop-build.yml scripts/release scripts/m8/trusted-evidence.mjs packages/release
git commit -m "build: package native filesystem guard"
```

## Task 8: Foundation security gate and plan reconciliation

**Files:**
- Modify: `docs/superpowers/plans/2026-08-12-project-workspace-foundation.md`
- Modify: `docs/superpowers/specs/2026-08-12-project-workspace-ui-design.md`
- Modify: `.superpowers/sdd/2026-08-12-project-workspace-foundation/task-6-report.md`
- Modify: `.superpowers/sdd/2026-08-12-project-workspace-foundation/ledger.md`
- Test: all focused native/Foundation suites from Tasks 1–7

**Interfaces:**
- Consumes: all native publication, lease, persistence, Agent rollback, and packaging deliverables.
- Produces: one reviewed Foundation Task 6 completion boundary and updated source-of-truth plan/spec language matching the approved native threat model.

- [ ] **Step 1: Reconcile the original Foundation plan and UI spec**

Replace Task 6's impossible “directory handles in Node plus automatic cleanup”
wording with the approved native guard, cross-process project lease, no-replace
linearization point, retained staging, and explicit same-user threat-model limit.
Keep project output recommended/default and preserve all UI acceptance criteria.

- [ ] **Step 2: Run fresh native, Foundation, and boundary verification**

Run:

```bash
cargo +1.85.1 fmt --manifest-path native/onepix-fs-guard/Cargo.toml --check
cargo +1.85.1 clippy --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
cargo +1.85.1 test --manifest-path native/onepix-fs-guard/Cargo.toml
pnpm vitest run packages/application/test/task-coordinator.test.ts packages/persistence/test/project-output-intent-store.test.ts packages/persistence/test/task-workspace-store.test.ts packages/persistence/test/agent-stores.test.ts apps/desktop/test/native-fs-guard-manifest.test.ts apps/desktop/test/native-fs-guard-client.test.ts apps/desktop/test/project-output-publisher.test.ts apps/desktop/test/project-mutation-lease.test.ts apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-execution-start-port.test.ts
node --test scripts/test/native-fs-guard-build.test.mjs scripts/test/release-package-policy.test.mjs scripts/test/release-verify-target.test.mjs
pnpm typecheck
pnpm --filter @onepix/desktop build
git diff --check
```

Expected: PASS. Record exact counts, target, versions, build result, known baseline
failures outside the focused matrix, and worktree status in the Task 6 report.

- [ ] **Step 3: Perform security self-review**

Audit every path/handle crossing, no-replace syscall, target/manifest decision,
protocol state, environment variable, process lifecycle, permit release, lease
lifecycle, intent transition, retained slot, error payload, Agent receipt, and
Renderer boundary. Confirm the old Node mutation helper is absent from source and
release output.

- [ ] **Step 4: Request independent task review**

Provide the reviewer the approved native design, this plan, Task 6 brief/report,
and a bounded diff from the last approved Task 6 base. Require explicit review of
platform syscall semantics, unsupported-filesystem fail-closed behavior,
same-user threat-model wording, retained staging, process lifecycle, project
lease linearization, Agent rollback, and packaging evidence. Resolve every
Critical/Important finding before marking Task 6 complete.

- [ ] **Step 5: Commit reconciliation and gate evidence**

```bash
git add docs/superpowers/plans/2026-08-12-project-workspace-foundation.md docs/superpowers/specs/2026-08-12-project-workspace-ui-design.md .superpowers/sdd/2026-08-12-project-workspace-foundation/task-6-report.md .superpowers/sdd/2026-08-12-project-workspace-foundation/ledger.md
git commit -m "docs: close native project output security gate"
```

After Task 8 is independently approved, resume Foundation Task 7 (group-aware
History and task lifecycle), Foundation Task 8 (verification gate), then execute
the approved Renderer and configuration-library plans without changing their UI
scope.
