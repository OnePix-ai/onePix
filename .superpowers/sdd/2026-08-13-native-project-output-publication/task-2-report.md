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
