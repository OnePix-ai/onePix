# M7C Batch Creation Completion Audit

Updated: 2026-08-04

## Scope

M7C connects the existing serial Batch Application use case to the desktop
runtime and adds Batch as the sixth Quick Create source. Renderer submits one
bounded immutable request, Main allocates opaque IDs, and Utility owns serial
execution, summary persistence, and History indexing.

M7C is locally complete only when a clean committed candidate passes
`pnpm m7c:check`. This audit is committed before that immutable evidence is
created. No remote workflow is part of the check.

## Delivered Contracts

- Preload exposes exactly three Batch methods: `start`, `cancel`, `subscribe`.
- Utility accepts two Batch commands and emits two bounded Batch event forms.
- Input accepts 1–100 ordered nonblank topics, at most 10,000 Unicode code
  points per topic and 100,000 in aggregate, plus a 200-code-point title prefix.
- Activity exposes aggregate phase/counts and ordered item status only. It has
  no child output, path, Provider payload, credential, or raw journal.
- Main allocates one Batch ID plus one child Task ID per topic. Renderer neither
  chooses nor receives unused child IDs.

## Runtime Behavior

- Utility runs one Batch at a time through `createBatchUseCase` and
  `DefaultTaskCoordinator`; child admission is strictly serial.
- A child failure is recorded and later children continue. Cancellation targets
  only the active child and marks all unadmitted topics `not_started`.
- Every terminal child run is added to History. Batch summaries are validated
  and atomically stored at
  `<userData>/onepix/batches/<batch_id>/batch.json` with mode `0600`.
- Renderer freezes submitted topics/configuration, uses one tagged subscription
  owner, ignores stale generations, and shows one flat bounded activity list.
- Single-task and Batch activity are mutually exclusive. Batch has one cancel
  command and no resume path in M7C.

## Verification Matrix

| Requirement | Primary evidence |
| --- | --- |
| Strict desktop/IPC/Utility contracts | `tests/contract/m7c-batch-contracts.contract.test.ts`, contracts tests |
| Serial execution, failure continuation, cancellation | Application Batch tests, `apps/desktop/test/utility-batch-service.test.ts` |
| Atomic summary security | `packages/persistence/test/batch-summary-store.test.ts` |
| Utility and Main ownership | Utility runtime and Main IPC handler tests |
| Safe Preload lifecycle | `apps/desktop/test/preload-api.test.ts` |
| Immutable compact workbench | `apps/desktop/test/renderer-app.test.tsx` |
| Production completion, History, failure continuation, cancellation | `tests/e2e/batch-create.electron.spec.ts` |
| 320, 390, 1280, and 3840 CSS-pixel geometry | Electron Renderer layout gate |
| Ownership, fixture, projection, legacy source implementation, and allowBuilds boundaries | `pnpm m7c:scan` |

The production E2E proves visible `succeeded / failed / succeeded` order for a
three-item Batch, at most one running row, all three Task IDs in History, one
visible BrowserWindow, and a second Batch ending `cancelled / not_started /
not_started` without creating later Task directories. Renderer diagnostics are
scanned for paths, fixture secrets, raw output, and unhandled rejections.

## Candidate Check

After committing all M7C changes and confirming a clean worktree, run exactly:

```bash
pnpm m7c:check
```

The seven local phases are formatting, typecheck, focused Vitest, build,
Electron E2E, responsive layout, and production scan. The runner rejects dirty
or malformed candidates, stops after the first failure, uses shell-free child
processes, and writes atomic mode-`0600` evidence to:

```text
test-results/m7c/<candidate>/local/check.json
```

Passing output is exactly:

```text
M7C_CHECK_LOCAL_PASS phases=7
```

## Completion Checklist

- [x] Batch contracts and strict Renderer projection are implemented.
- [x] Utility serial execution, failure continuation, cancellation, and History indexing pass.
- [x] Atomic summary persistence and symlink/path defenses pass.
- [x] Main/Preload sender ownership and subscription lifecycle pass.
- [x] Compact immutable Batch workbench and four viewport geometries pass.
- [x] Production E2E and production source scanning pass independently.
- [ ] The final clean candidate has seven passing local check phases.
- [x] No remote CI is dispatched by the M7C check.

The unchecked item is satisfied only by candidate-bound evidence generated
after this audit is committed. Editing the candidate afterward invalidates it.

## Remaining Migration

M7D localization/navigation and consolidated M7 evidence, M8 release
engineering, M9 Agent architecture and capability integration, the final local
audit, and one deferred three-platform GitHub Actions run remain pending.
