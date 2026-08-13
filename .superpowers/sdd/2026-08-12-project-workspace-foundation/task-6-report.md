# Task 6 Report: Agent binding and managed project output

## Status

Implemented and verified against HEAD `577f2de`.

## Delivered

- Added the optional Application `TaskCompletionPort`. `pipeline.completed` is
  buffered until output finalization succeeds and the completed run is persisted.
  Finalization failure discards the buffered completion, persists a bounded
  `WORKFLOW_FAILED` result, and emits one sequenced `pipeline.failed` event.
- Added a strict Agent planning envelope containing the goal request and a safe
  workspace selection. Utility captures that selection with the successful
  bundle digest and binds it to the derived root/Batch-child task IDs before any
  deterministic execution begins. Missing or changed bindings fail closed.
- Agent workspace creation uses Task 5 ownership receipts and reverse cleanup for
  partial failures. Repeated starts are idempotent for the same digest/task pair.
  Since the selection is deliberately not added to the persisted Agent contract,
  restarted awaiting-approval sessions become stale instead of falling back to
  a global workspace.
- Added `ProjectOutputPublisher`. Global tasks do no copy. Project tasks load the
  JSON workspace/project/artifact records and publish only to the internally
  derived `生成结果/<task_id>` directory. Paths, bytes, digests, manifest order,
  duplicate names, and the existing artifact budget are validated.
- Publication uses guarded directory handles, no-follow opens, sibling temporary
  files/directories, fsync, and atomic rename. Symlinks, directory replacement,
  same-size file replacement, unexpected entries, partial writes, missing bytes,
  over-budget manifests, and unresolved projects fail with one sanitized warning
  and no alternate destination.
- Wired the publisher and Agent binder into Utility without exposing roots,
  handles, Node filesystem APIs, or FFmpeg to renderer contracts.

## TDD and review evidence

- RED/GREEN tests cover completion ordering/failure/non-completed outcomes,
  duplicate completion, Agent capture/bind ordering, Batch children, receipt
  rollback, restart staleness, global no-op, confined nested output, exact replay,
  replacement/extra-entry rejection, symlink rejection, partial failure cleanup,
  size limits, and sanitized missing-project warnings.
- Independent review found two Important lifecycle issues: completed transport
  failure could create a second terminal attempt, and restarted Agent sessions
  could retain an approvable plan without its in-memory workspace selection.
  Both were fixed and regression-tested. No Critical finding was reported.
- Security self-review confirmed a single deterministic Pipeline path, no caller
  absolute output path, bounded terminal sequencing, idempotent Agent starts,
  ownership-scoped rollback, and derived-path-only project publication.

## Verification

```text
pnpm vitest run packages/contracts/test apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/main/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx packages/application/test/task-coordinator.test.ts apps/desktop/test/project-output-publisher.test.ts packages/persistence/test/artifact-store.test.ts
```

Result: 16 files passed, 257 tests passed.

`pnpm typecheck` and pre/post `git diff --check` exited 0.

## Concerns

No known blocker. The portable POSIX same-UID replacement boundary remains the
documented platform limitation; every observable replacement is revalidated and
fails closed.

## Review Fix Round 1

Replaced the parent process's validate-then-mutate pathname operations with one
bounded Node helper per publication. The helper starts with the canonical project
root as its kernel-bound `cwd`, reports the bound device/inode for comparison to
the parent's pinned handle, enters and pins `生成结果`, and performs every mkdir,
open, write, fsync, rename, unlink, and rmdir through validated relative names
from that capability. It uses no shell, command interpolation, or caller-provided
absolute destination. The strict JSON-lines protocol caps frames/output/runtime,
streams artifact data in 256 KiB chunks, and verifies artifact byte counts and
SHA-256 in both parent and helper.

The helper retains exact final directory/file identities and cleanup authority
until parent fsync, reopen, exact-tree verification, project postcheck, root
stability checks, final parent accept, and a separate release handshake. Failure
after final rename performs anchored cleanup only when every entry still matches
its ownership identity and expected shape, with a fresh identity check directly
before each unlink/rmdir; otherwise it preserves the replacement and fails
closed. Artifact acceptance always requires `nlink === 1`; cleanup may unlink its
own verified inode after an outside hardlink is added without touching that
outside link. Project ID, revision, and root are re-read before rename,
immediately after rename, after tree verification, before accept, and before
release. Exact pre-existing output remains validation-only and is never cleanup
owned.

Coordinator terminal state is now recorded when a terminal journal append
succeeds, before subscriber publication. A second completed/failed/cancelled
terminal is rejected; completed execution without its buffered completed event
fails; failed/cancelled subscriber failure cannot synthesize another terminal;
and the persisted run remains consistent with a durable terminal.

### Review Fix Round 1 TDD Evidence

- Terminal REDs: duplicate failed/cancelled and mixed terminal pairs, missing
  completed, failed/cancelled subscriber rejection, and journal append rejection
  failed against the prior observer state. All 18 coordinator cases now pass.
- Publisher REDs: 11 initial races/failure cases failed against the path-based
  publisher. Expanded coverage now includes project-root, output-root, nested
  artifact ancestor, artifact rename, and final rename replacement windows;
  pre/post/final-accept/final-release project relocation; hardlinks in existing/temp/final
  files; every post-rename verification window; exact cleanup; and unrelated
  directory/file replacement preservation. All 28 publisher cases pass.

- Independent fix-round review reported three Important findings and no Critical:
  the accept/success authority window, deletion-time identity revalidation, and
  loose lifecycle phase parsing. The release handshake, identity-bound recursive
  cleanup, exact helper commands, and allowlisted exact phase shapes close all
  three. Regression coverage includes relocation during release, pre-existing
  output preservation, and artifact replacement immediately before cleanup.

### Review Fix Round 1 Verification

```text
pnpm vitest run packages/contracts/test apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/main/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx packages/application/test/task-coordinator.test.ts apps/desktop/test/project-output-publisher.test.ts packages/persistence/test/artifact-store.test.ts apps/desktop/test/project-service.test.ts packages/persistence/test/task-workspace-store.test.ts
```

Result: 18 files passed, 345 tests passed.

`pnpm --filter @onepix/desktop build`, `pnpm typecheck`, and pre/post
`git diff --check` exited 0. The production build includes the helper source in
the Utility bundle and exposes no helper, root path, handle, or filesystem API to
the renderer.

## Review Fix Round 2

Publication now uses a two-level capability boundary. The publication helper is
spawned with the exact `生成结果` inode as its kernel-held cwd; every nested
directory/file mutation is delegated to a bounded child whose cwd is the already
opened exact parent directory. The child first reports that pinned state, then
mutates one safe leaf only. Deterministic reparent/symlink races after pinning and
before mkdir, open, write, and rename prove that bytes stay in the held inode and
never enter the replacement tree. All helpers use relative leaf names, explicit
argv, `shell: false`, no `process.chdir`, and a minimal environment that excludes
Node/Electron preload and inspection variables.

Cleanup first checks the public root identity, atomically detaches the candidate
into one exclusive unpredictable recovery slot, verifies the moved root through
an open handle, and removes entries only inside that private namespace. Public
recreation and per-entry replacement are preserved. Recovery names are counted
against a fixed cap before any traversal, retries are bounded, and retained state
is represented only by the strict sanitized helper failure frame. A process-wide
atomic two-publication limiter reserves before project/helper filesystem work and
releases exactly once for success, rejection, timeout, and child failure.

The parent now validates an exact helper frame sequence, exact keys, monotonic
artifact indices, expected artifact paths, ordered parent directories, and every
post-rename phase. Duplicate/out-of-order frames fail closed. Artifact bytes are
sent only after the nested file helper has pinned its parent and opened its
exclusive leaf. The final protocol is one `verified -> commit -> success`
linearization: after the parent's final project revision/root read, the helper
rechecks cwd, final identity, the full exact single-link tree, and fsyncs before
success. A relocation before that read aborts and cleans; a relocation ordered
after that read is explicitly after the publication decision.

Coordinator regression tests cover a buffered completed event followed by a
failed or cancelled execution outcome. Both are coerced to one durable failed
terminal, discard the pending completion, never call completion, and preserve
the exact journal/publisher sequence.

### Review Fix Round 2 TDD Evidence

- Focused: 2 files passed, 69 tests passed (49 publisher, 20 coordinator).
- Adjacent Task 5/6 security matrix: 18 files passed, 367 tests passed.
- Publisher races cover held project/output/nested-parent cwd behavior, hostile
  preload environment, N/N+1 global permits and recovery, lifecycle timeout,
  recovery cap/retry/public recreation, hardlinks before commit, relocation on
  both sides of the final project read, forged/out-of-order frames, and every
  post-final-rename cleanup window.

### Review Fix Round 2 Verification

```text
pnpm vitest run packages/contracts/test apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/main/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts apps/desktop/test/renderer/agent-planning-workspace.test.tsx packages/application/test/task-coordinator.test.ts apps/desktop/test/project-output-publisher.test.ts packages/persistence/test/artifact-store.test.ts apps/desktop/test/project-service.test.ts packages/persistence/test/task-workspace-store.test.ts
```

Result: 18 files passed, 367 tests passed.

`pnpm vitest run apps/desktop/test/project-output-publisher.test.ts packages/application/test/task-coordinator.test.ts` (69 tests), `pnpm typecheck`,
`pnpm --filter @onepix/desktop build`, and `git diff --check` exited 0. The build
reported only the pre-existing Vite dynamic/static import chunk warning.
