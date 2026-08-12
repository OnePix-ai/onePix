# M9 Local Verification

The consolidated Release Hardening/M9 candidate gate runs entirely locally. Do not
dispatch GitHub Actions from this command.

## Prerequisites

- Clean git commit (no uncommitted M9 source changes)
- Node, pnpm, Electron, and Playwright installed
- No Provider credentials required (fixture runtime covers E2E)

## Commands

| Command | Purpose |
|---------|---------|
| `pnpm m9:gate` | Runs the full local gate sequence |
| `pnpm m9:scan` | Production policy scan only |
| `pnpm m9:audit` | Bind candidate + evidence digests only |
| `pnpm m9:evaluate` | Six-mode evaluation only |

## Gate sequence

1. `pnpm typecheck`
2. `pnpm test:deterministic-core`
3. `pnpm release-hardening:gate`
4. `pnpm agent-skills:check`
5. `pnpm m9:evaluate`
6. `pnpm m9:scan`
7. `pnpm test:e2e -- agent-planning.electron.spec.ts`
8. `pnpm package:current && node scripts/m9/package-evidence.mjs`
9. `pnpm supply-chain:check && node scripts/m9/supply-chain-evidence.mjs`
10. `node scripts/m9/audit.mjs`

Each phase must exit 0 before the next runs. The audit binds the git
commit, lockfile, evaluation report, scan report, Release Hardening evidence, package
verification, and supply-chain report into a single candidate record.

## Protected CI

Only after the user supplies exact protected-publication authorization may
the release workflow be updated and a single protected three-platform CI
run be dispatched.
