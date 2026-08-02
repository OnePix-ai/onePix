# Migration Progress

Updated: 2026-08-03

## M5D Speech Runtime Integration

- Tasks 1-12: implementation complete.
- Local evidence: generated only by `pnpm m5d:gate` from a clean committed candidate.
- Trusted CI: `DEFERRED_NOT_RUN`; GitHub Actions remain deferred until local migration work is complete.

The M5D gate owns ten isolated phases, 80/85/85/85 coverage thresholds,
twenty zero-network and zero-paid Speech runtime reports, Provider settings and
Quick Create Electron E2E, desktop build, exact package verification, native
smoke, and production scanning. `pnpm m5d:audit` is the authority for the
current candidate; M5 remains incomplete until M5E and deferred trusted
evidence pass.

## M5C Direct-Media Providers

- Tasks 1-17: implemented and locally verified.
- Task 18: consolidated local evidence gate implemented.
- Local evidence: generated only by `pnpm m5c:gate` from a clean committed candidate.
- Trusted CI: `DEFERRED_NOT_RUN`; no GitHub Actions dispatch is part of M5C development.

The M5C gate owns eleven isolated phases, 85/80 coverage thresholds, twenty
async lifecycle attempts, two-viewport Electron settings E2E, desktop build,
package verification, native smoke, and production material scanning. Run
`pnpm m5c:audit` to report the current candidate status; ignored evidence is
never treated as source-controlled milestone state.
