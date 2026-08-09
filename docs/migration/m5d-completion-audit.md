# M5D Speech Runtime Local Completion Audit

Updated: 2026-08-03

## Scope

M5D integrates credential-free Edge Speech and reviewed ComfyUI Speech through
task-bound Provider Registry leases. It includes closed FFmpeg audio
finalization, persisted Provider snapshots, settings activation, production
material policy, package evidence for `ws@8.21.0`, and offline runtime proof.

## Authoritative Local Gate

Only a clean, committed candidate may generate M5D local evidence:

```bash
pnpm m5d:gate
pnpm m5d:audit
git status --short --branch
```

The gate records these exact phases under
`test-results/m5d/<candidate>/local`:

1. `check`
2. `speech-contracts`
3. `focused-tests`
4. `coverage`
5. `repeat`
6. `e2e`
7. `desktop-build`
8. `package-verification`
9. `native-smoke`
10. `production-scan`

Every record is bound to one committed `HEAD`, safe snapshot, generation,
phase order, output SHA-256, and a maximum age of 24 hours. Missing, extra,
stale, symlinked, reordered, dirty, or different-candidate evidence fails
closed.

The full `check` runs in a bounded pre-guard process because its regression
tests exercise child-process policy themselves. Clean Git snapshots before and
after that phase are passed in memory to the root-guarded gate and must exactly
match the candidate consumed by the remaining nine audited phases.

## Acceptance Criteria

- Speech-scoped coverage is at least 80% branches and 85% functions, lines,
  and statements.
- Twenty machine-readable repeats have zero external connections, zero paid
  operations, and the exact reviewed safe-result digest.
- Quick Create activates Edge Speech through Provider IPC and records the
  exact task Provider snapshot while offline fixture execution produces audio,
  image, and video artifacts.
- Real offline integration covers Edge lease isolation/resume, reviewed
  ComfyUI `tts-edge`, explicit Workflow, cancellation, and closed FFmpeg
  processing.
- The package contains the exact `ws` license/source evidence, no unbundled
  third-party runtime import, and no production fallback, credential, legacy source implementation,
  fixture grant, sibling-repository path, or raw Speech bypass.
- Desktop build, current-platform package verification, and native unpacked
  smoke all pass for the same candidate.

## Trust Boundary

`pnpm m5d:audit` may report only `LOCAL_PASS / DEFERRED_NOT_RUN` for a valid
candidate. M5D does not push, dispatch workflows, or run GitHub Actions.
Cross-platform trusted CI remains deferred until all local migration work is
complete.

M5 is not complete at M5D. M5E and the deferred trusted evidence still remain.
