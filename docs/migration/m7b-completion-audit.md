# M7B History Workbench Completion Audit

Updated: 2026-08-04

## Scope

M7B turns the M7A desktop history data plane into a production History
Workbench. It adds global statistics, query controls, responsive list/detail
navigation, bounded media presentation, legacy import, final-video save, ZIP
export, and approved deletion without exposing native paths to Renderer.

M7B is locally complete only when a clean committed candidate passes
`pnpm m7b:check`. This document intentionally does not claim that immutable
candidate evidence before the audit commit exists. Remote CI remains deferred.

## Delivered Behavior

- One inline workbench owns list, detail, query, selection, and mutation state.
- Search commits after 250 ms; filters, sorting, page size, pagination, refresh,
  and global status counts use strict versioned contracts.
- Separate request generations prevent stale list and detail responses from
  replacing newer state.
- Desktop uses a stable two-column list/detail layout. Widths through 859 px
  use a one-step compact flow with detail-heading focus and row-focus restore.
- Detail presents safe facts, warnings, terminal diagnostics, final video, and
  frames in bounded batches of 24 without autoplay or browser downloads.
- Failed media grants refresh automatically once per task; another attempt
  requires the explicit refresh control.
- Legacy import, MP4 save, ZIP export, and deletion are serialized. Native
  cancellation is a no-op and no destination path reaches Renderer.
- MP4 frame previews and final playback remain MIME/kind/purpose validated.
- E2E-only native picker hooks require development mode, E2E mode, and their
  explicit fixture flag. Packaged mode ignores them.

## Requirement Matrix

| Requirement | Production implementation | Primary evidence |
| --- | --- | --- |
| Strict list/query/global statistics | `packages/contracts/src/history.ts`, `apps/desktop/src/utility/history/project-history.ts` | `packages/contracts/test/history.test.ts`, `apps/desktop/test/history-services.test.ts` |
| Safe Utility/Main/Preload routing | `apps/desktop/src/utility/runtime.ts`, `apps/desktop/src/main/history-utility-client.ts`, `apps/desktop/src/preload/api.ts` | `apps/desktop/test/history-utility-client.test.ts`, `apps/desktop/test/ipc-handlers.test.ts`, `apps/desktop/test/preload-api.test.ts` |
| Verified MP4 save and cancellation | `apps/desktop/src/main/history-video-save-selection.ts`, `apps/desktop/src/utility/history/video-save-service.ts` | `apps/desktop/test/history-video-save-service.test.ts`, `tests/e2e/history-workbench.electron.spec.ts` |
| Deterministic query and stale-response control | `apps/desktop/src/renderer/src/features/history/history-controller.ts`, `HistoryWorkbench.tsx` | `apps/desktop/test/history-controller.test.ts`, `apps/desktop/test/history-workbench.test.tsx` |
| Inline list/detail and bounded media | `HistoryList.tsx`, `HistoryDetail.tsx`, `HistoryToolbar.tsx` | `apps/desktop/test/history-workbench.test.tsx` |
| Compact focus and responsive geometry | `HistoryWorkbench.tsx`, `apps/desktop/src/renderer/src/app.css` | `apps/desktop/test/renderer-layout.electron.spec.ts`, `apps/desktop/test/renderer-layout-runtime.test.ts` |
| Production import/save/export/delete flow | Renderer workbench plus strict History API | `tests/e2e/history-workbench.electron.spec.ts`, `tests/e2e/history-data.electron.spec.ts` |
| No paths, generic download authority, raw errors, legacy source implementation history runtime, or packaged fixture authority | Main/Preload/Renderer boundaries | `pnpm m7b:scan`, `tests/contract/m7b-check-runner.test.ts` |

## Candidate Check

Run only after committing all M7B changes and confirming a clean worktree:

```bash
pnpm m7b:check
```

The check rejects dirty or malformed candidates, stops after the first failed
phase, uses `spawn` with `shell: false`, and runs exactly:

1. formatting
2. typecheck
3. focused-vitest
4. build
5. electron-e2e
6. responsive-layout
7. production-scan

Passing evidence is written atomically with mode `0600` to:

```text
test-results/m7b/<candidate>/local/check.json
```

The candidate must equal the clean 40-character `HEAD`, all seven phases must
be `PASS`, and the terminal line must be:

```text
M7B_CHECK_LOCAL_PASS phases=7
```

## Completion Checklist

- [x] All required history parity controls are reachable in production UI.
- [x] Statistics remain global while list totals follow the active query.
- [x] List and detail reject stale asynchronous completions.
- [x] Desktop and compact flows remain one document with no modal or extra window.
- [x] Facts, diagnostics, final video, and frames are bounded and accessible.
- [x] Import, MP4 save, ZIP export, cancellation, and deletion expose no path.
- [x] Four viewport geometry and media readiness checks pass locally.
- [x] Production scanning preserves Renderer, fixture, legacy source implementation, and allowBuilds boundaries.
- [ ] The final clean candidate has seven passing local check phases.
- [x] No remote CI is dispatched by the M7B check.

The unchecked item is satisfied only by candidate-bound evidence generated
after this audit is committed. Editing this file afterward would invalidate
that clean candidate.

## Remaining Migration

M7C batch creation, M7D localization/navigation and consolidated M7 evidence,
M8 release engineering, M9 Agent architecture and capabilities, the final
local audit, and one deferred three-platform GitHub Actions run remain pending.
