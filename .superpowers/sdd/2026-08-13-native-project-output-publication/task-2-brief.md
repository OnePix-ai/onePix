## Task 2 brief — project lease, exclusive staging, and atomic no-replace publication

Plan: `docs/superpowers/plans/2026-08-13-native-project-output-publication.md`, Task 2 only.

Base: `3af5af5` (Task 1 protocol approved after independent round-4 PASS).

### Required files and scope

- Add `native/onepix-fs-guard/src/lease.rs`.
- Add `native/onepix-fs-guard/src/fs_guard.rs`.
- Add `native/onepix-fs-guard/src/platform/{mod,unix,linux,macos,windows}.rs`.
- Modify only native crate files needed to connect validated Task 1 actions to the native executor (`lib.rs`, `main.rs`, `protocol.rs`, `Cargo.toml` only if target features—not new crates—are required).
- Add `native/onepix-fs-guard/tests/lease.rs`, `publication.rs`, and deterministic private/unit race fixtures. Do not touch TypeScript, packaging, Electron, Renderer, or the legacy runtime.
- Keep the exact pinned dependency boundary. If an additional crate is genuinely required, report `NEEDS_CONTEXT` before changing `Cargo.toml`.

### Invariants

1. The project lease is cross-process and keyed only by already-validated `project_id`. Open a repository-owned lease root without following its leaf; open/create the fixed lock file handle-relatively with no-follow/exclusive type checks. POSIX uses `flock`; Windows uses `LockFileEx`. Hold it until helper/session exit. Same project blocks or returns the specified busy outcome; distinct projects do not block each other; crash/pipe close releases the OS lock.
2. Project/output/staging traversal is rooted at opened directory handles. Never use a path-based final rename or path traversal after the canonical project root is opened. Reject symlink/reparse points, non-directory components, mounts/identities that violate the platform contract, and unsupported primitives. Do not fall back.
3. Output layout is anchored `<project>/生成结果`. The private staging parent is a fixed onePix-owned name under that opened output handle. Reserve exactly `slot-00`…`slot-31` via atomic exclusive directory creation; invalid slot rejects. An existing slot is occupied and never adopted by marker/prefix/content. Process 33 fails before artifact bytes are read.
4. A reserved slot immediately receives a private, exclusively created canonical attempt marker binding protocol version, project/task/attempt IDs, slot, and manifest digest. Reserve an internal filename and reject an artifact that collides with it or other internal names before creating bytes.
5. Artifact traversal is segment-by-segment under the opened slot. Intermediate directories and final files are created exclusively and no-follow. Reject all links/reparse points, FIFO/socket/device/non-regular types, hardlinks (`nlink != 1`), duplicate entries, size/digest mismatch, and identity replacement. Stream at most Task 1 canonical chunks; do not retain full artifacts.
6. Before commit, flush files, reopen every artifact from the slot handle and stream-verify regular type, exact identity/size/SHA-256 and link count, flush directories leaves-to-root, and revalidate the exact project/output/staging/slot identities. Unsupported durability/no-replace semantics returns `UNSUPPORTED_FILESYSTEM`.
7. Final visibility is exactly one atomic no-replace directory rename from the opened staging parent/slot name to opened `生成结果`/`task_id`: Linux `renameat2(RENAME_NOREPLACE)`, macOS `renameatx_np(RENAME_EXCL)`, Windows handle-based rename with replace disabled. Existing target before or during the syscall remains byte-for-byte/identity unchanged and yields conflict. No `<task_id>` visibility occurs before the syscall.
8. The successful rename is the linearization point. After it succeeds, do not run any fallible validation that converts it into retained/failed and never delete/rollback the public directory. Return committed receipt bound to attempt/manifest.
9. Any failure/abort/timeout/pipe close after a slot may exist returns/records `Retained`; never recursively delete or automatically reuse it. Failure before reservation is `Failed`. No later run adopts or deletes retained slots. Preserve all slot contents on injected failures at marker, directory, artifact write/flush/verify, tree flush, and rename phases.
10. Same-user hostile races remain the approved explicit threat-model limit. Within the supported contract, identity ambiguity always retains and never deletes. Tests/hooks must not create a production environment-variable bypass.

### Protocol/executable boundary for this task

- Extend strict protocol 1.0 only as needed for actual execution: exact `lease` request, cooperative `abort`, and terminal `committed | retained | failed` frames. Keep exact keys/sequences/budgets and one terminal frame. Do not emit a success phase before its native action succeeds.
- `publish` command receives trusted absolute lease root and canonical project root as exact CLI values; `lease` receives the trusted lease root. Define one strict, documented CLI shape and reject missing/duplicate/unknown/extra flags. These paths never appear in stdout/stderr or protocol output.
- `publish` executes Task 1 `AcquireLease`, `StartArtifact`, `WriteChunk`, `FinishArtifact`, and `Commit` actions and acknowledges them only after the corresponding native step succeeds. EOF/abort after reservation emits retained if the output pipe remains writable, then exits nonzero; EOF before reservation fails sanitized. `lease` acquires and reports the lease, holds it until cooperative release/EOF, then exits without fabricating publication.
- Keep root identity opaque (device/inode or Windows volume/file ID encoded without paths) and bind it to the opened root handle.

### Required RED/GREEN evidence

- Cross-process same-project contention; distinct-project concurrency; crash/EOF release; invalid/symlinked lease root.
- 32 concurrent exclusive slots and 33rd pre-read denial; slot persistence across process restart; invalid/colliding internal marker paths.
- No final task visibility before commit; existing final entry and deterministic immediately-before-rename insertion remain unchanged.
- Project/output/staging/slot/component replacement and link/reparse insertion; hardlink/FIFO/socket/device rejection where host supports creation; size/digest mismatch; unsupported no-replace behavior.
- Failure injection at each phase proves retained content and no recursive cleanup/adoption.
- Host macOS tests exercise `renameatx_np(RENAME_EXCL)` and handle-relative primitives. Linux/Windows implementations must be real cfg-gated code, not path-based placeholders or fallbacks; their target-specific verification is completed again in Task 7.
- Exact native protocol process test completes a small multi-artifact publication and a lease lifecycle; malformed/abort/EOF cases are sanitized and single-terminal.

Run with the pinned PATH:

```text
cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --check
cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --test lease --test publication
cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
pnpm supply-chain:check
git diff --check
```

Create `.superpowers/sdd/2026-08-13-native-project-output-publication/task-2-report.md`, include genuine RED then fresh GREEN evidence, security self-review, known target verification limits, and commit `feat: publish project output with native guard`.
