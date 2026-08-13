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
