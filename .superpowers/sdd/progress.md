# Migration Progress

Updated: 2026-08-03

## M5E Release Evidence

- Tasks 1-12: implemented; focused contracts, aggregate coverage, twenty-repeat wrappers, and final-dispatch workflow contracts pass locally.
- Final local candidate: not sealed yet; `pnpm m5e:gate` remains Task 13.
- Trusted CI: `TRUSTED_EVIDENCE_BLOCKED`; the single final GitHub dispatch remains deferred until all local work is complete.

M5E separates implementation, local evidence, and trusted completion. Only the
clean-candidate gate followed by `pnpm m5e:audit` may establish `LOCAL_PASS`.
Only same-candidate attestations for `darwin-x64`, `darwin-arm64`, `win32-x64`,
the M5E local lane, and the one budget-approved media lane may complete M5.
Generated media is never uploaded under `NO_GENERATED_MEDIA_RETAINED`.

## M5A-M5D Provider Foundations

- M5A-M5D implementation and clean-candidate local gate development: complete.
- M5 milestone: incomplete until M5E local and trusted evidence pass.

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
