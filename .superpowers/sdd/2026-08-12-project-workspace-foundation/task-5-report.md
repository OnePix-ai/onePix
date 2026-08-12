# Task 5 Report: Project orchestration, IPC, and Preload API

## Status

Implemented the closed Main project service, trusted directory-picker grants,
workspace-aware task and batch starts, strict IPC routing, startup composition,
and renderer-safe `OnePixApi.project` surface.

## Implementation

- Added five-minute opaque, single-use folder selections. Main alone retains the
  selected path; create canonicalizes it before persistence, while relocate owns
  a fresh trusted native picker.
- Added project list/create/relocate/remove/rename orchestration and forwarding
  for the confined Task 4 file, preview, resource-reference, Agent-ingestion,
  folder-open, and task-rename operations.
- Bound project resource imports to the live current sender's prepared-task
  lease, and rechecked sender/frame liveness after asynchronous project work.
- Added strict workspace selections to the Task 2 `task.start` and `batch.start`
  wire requests. Preload alone temporarily defaults omitted selections to
  `{ display_title: "新任务", output_policy: "global" }`.
- Created immutable workspace JSON for direct tasks, batch roots, and children
  before Utility ownership transfer. Synchronous pre-transfer failures roll
  back only the newly created workspace records; accepted Utility requests are
  never rolled back.
- Composed `FsProjectRepository`, `FsTaskWorkspaceStore`, `ProjectFileService`,
  `ProjectPreviewProtocol`, native picker/shell ports, and bounded Agent document
  ingestion at desktop startup. Registered the `onepix-project` handler in the
  existing protocol ownership lifecycle.

## TDD Evidence

Initial service RED failed because `project-service.ts` did not exist. Initial
Preload RED failed because `OnePixApi.project` and workspace serialization were
absent. IPC REDs reproduced missing workspace-before-Utility ordering, rollback,
sanitized project errors, and prepared-task authorization for project resource
references. Each focused case was made GREEN before the broader verification.

## Final Verification

```text
pnpm vitest run apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/sender-policy.test.ts tests/contract/ipc.contract.test.ts
```

Result: 5 files passed, 148 tests passed.

```text
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/protocols.test.ts apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx
```

Result: 7 files passed, 299 tests passed.

`pnpm typecheck` and `git diff --check` both exited 0.

## Security Self-review

- Grants: exact five-minute expiry, monotonic time, single-use consumption, and
  ID-reuse rejection; picker cancellation creates no grant.
- Paths/capabilities: no project root, picker result, raw handle, Node API, or
  unrestricted IPC channel crosses Preload. Project errors expose only fixed
  allowlisted codes and generic messages.
- Revisions/files: stale mutations return `PROJECT_CONFLICT`; rename changes
  metadata only; remove touches repository metadata only and preserves the user
  directory; relocation invalidates prior file projections.
- Ownership/rollback: workspace records precede Utility transfer; only
  synchronous pre-transfer failures trigger exact-record rollback; partial
  batch creation is cleaned in reverse order.
- Sender policy: all project calls pass strict contract parsing plus trusted
  current-frame checks, with asynchronous liveness revalidation. Project file
  resource imports additionally require the sender-owned prepared task.

## Concerns

None. The optional workspace argument is intentionally temporary and exists only
in Preload for current Renderer call sites, as permitted by this foundation plan.
