# M7 Desktop Workbench Completion Audit

Updated: 2026-08-04

## Scope

M7 replaces the legacy desktop-facing workflow with one production Electron
document containing Tasks, Templates, History, and Settings. M7A supplies the
History data plane, M7B the inline History Workbench, M7C serial Batch creation,
and M7D exact English/Simplified Chinese localization plus template-to-Quick
Create handoff.

M7 is locally complete only when one clean committed candidate passes
`pnpm m7:gate`. This audit is committed before that immutable evidence is
created. The gate is local-only and does not push or dispatch GitHub Actions.

## Delivered Workbench

- The application remains one BrowserWindow and one scrollable document with
  exactly one Tasks, Templates, History, and Settings band in that order.
- Stable Renderer-owned copy and accessible names use typed `en-US` and
  `zh-CN` catalogs with exact key parity. Dynamic Provider, Utility, imported
  History, and storage data remain untranslated and unmodified.
- The ordinary `ui_language` preference accepts only `system`, `en-US`, and
  `zh-CN`, preserves unrelated sanitized settings, rolls back failed writes,
  and restores after restart.
- One exact immutable template identity (`id`, `version`, `digest`) can enter
  Quick Create when no workflow is active. No new IPC or path authority is
  introduced.
- Batch remains serial and Utility-owned. A completed template preview no
  longer releases a concurrent Batch subscription; the Main regression and
  production Batch E2E cover that shared-sender lifecycle.

## Verification Matrix

| Requirement | Primary local evidence |
| --- | --- |
| Catalog parity, locale resolution, interpolation | `apps/desktop/test/localization.test.ts` |
| Preference load/save concurrency and rollback | `apps/desktop/test/locale-provider.test.tsx` |
| Whole-workbench bilingual rendering | Renderer localization and App tests |
| Exact template handoff | template-entry and Renderer App tests |
| Provider editor localization | Provider Settings component tests |
| English/Chinese restart persistence and single-document cross-flow | `tests/e2e/localization-template.electron.spec.ts` |
| Batch completion, failure continuation, cancellation, History, subscription release | `tests/e2e/batch-create.electron.spec.ts` |
| Production History actions and path privacy | `tests/e2e/history-workbench.electron.spec.ts` |
| 320, 390, 1280, and 3840 geometry in both locales | Electron Renderer layout gate |
| Renderer line/branch coverage | `pnpm test:m7:coverage` |
| Consolidated boundary and injection scan | `pnpm m7:scan`, `tests/contract/m7-gate-runner.test.ts` |

The latest focused Task 7 run passed 119 Renderer tests with 86.4% line and
77% branch coverage, eight bilingual layout cases, and all three production
Electron workflows with one worker. The M7 gate contract has 16 passing tests,
including injected violations for catalogs, JSX copy, locale bounds, document
order, Renderer authority, BrowserWindow count, legacy-source runtime, `allowBuilds`,
and History/Batch Preload method counts.

## Candidate Gate

After committing this audit and confirming a clean worktree, run exactly:

```bash
pnpm m7:gate
```

The runner rejects a dirty or malformed candidate, stops at the first failing
phase, and uses `spawn` with `shell: false`. Its exact phases are:

1. formatting
2. typecheck
3. full-vitest
4. renderer-coverage
5. legacy-compatibility
6. build
7. electron-e2e
8. responsive-layout
9. production-scan
10. package-smoke

Evidence is written atomically with mode `0600` to:

```text
test-results/m7/<40-character-candidate>/local/gate.json
```

The evidence candidate must equal clean `HEAD`, status must be `LOCAL_PASS`,
and all ten phases must be `PASS`. The only success marker is:

```text
M7_GATE_LOCAL_PASS phases=10
```

## Security Invariants

- Renderer receives no native path, directory, credential, arbitrary URL, raw
  settings, generic IPC, filesystem, or dialog capability.
- Preload retains exactly six History methods and three Batch methods.
- Template entry contains only catalog-visible bundle identity.
- Context isolation, sandboxing, sender/frame validation, bounded schemas,
  capability grants, and one visible production window remain enforced.
- No legacy source implementation or legacy reference runtime is reachable from production sources.
- `pnpm-workspace.yaml` `allowBuilds` remains exactly `electron`,
  `electron-winstaller`, and `esbuild`.
- The M7 gate performs no remote request, push, PR mutation, or workflow
  dispatch.

## Completion Checklist

- [x] Tasks, Templates, History, and Settings are one ordered document.
- [x] English and Simplified Chinese catalogs, preferences, and restart behavior pass focused tests.
- [x] Exact template handoff and inactive-workflow guard pass.
- [x] Batch and History production workflows pass without path or secret leakage.
- [x] Renderer coverage exceeds 70% lines and 60% branches.
- [x] Four viewport geometries pass in both locales.
- [x] Consolidated production scan and every injected violation pass their contract tests.
- [ ] One clean committed candidate has ten passing `pnpm m7:gate` phases.
- [x] No remote CI is dispatched by the M7 gate.

The unchecked item is satisfied only by candidate-bound evidence generated
after this audit commit. Editing the candidate afterward invalidates it.

## Remaining Migration

M8 Release Hardening, M9 Agent-assisted Creation and capability integration,
the final local program audit, and one deferred three-platform GitHub Actions
run remain pending. This document does not claim the overall migration is
complete.
