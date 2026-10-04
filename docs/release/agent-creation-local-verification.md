# Agent Creation Local Verification

The consolidated Release Hardening/Agent Creation candidate gate runs entirely locally. Do not
dispatch GitHub Actions from this command.

## Prerequisites

- Clean git commit (no uncommitted Agent Creation source changes)
- Node, pnpm, Electron, and Playwright installed
- No Provider credentials required (fixture runtime covers E2E)

## Commands

| Command | Purpose |
|---------|---------|
| `pnpm agent-creation:gate` | Runs the full local gate sequence |
| `pnpm agent-creation:scan` | Production policy scan only |
| `pnpm agent-creation:audit` | Bind candidate + evidence digests only |
| `pnpm agent-creation:evaluate` | Six-mode evaluation only |

## Gate sequence

1. `pnpm typecheck`
2. `pnpm test:deterministic-core`
3. `pnpm release-hardening:gate`
4. `pnpm agent-skills:check`
5. `pnpm agent-creation:evaluate`
6. `pnpm agent-creation:scan`
7. `pnpm test:e2e -- agent-planning.electron.spec.ts`
8. `pnpm package:current && node scripts/quality/agent-creation/package-evidence.mjs`
9. `pnpm supply-chain:check && node scripts/quality/agent-creation/supply-chain-evidence.mjs`
10. `node scripts/quality/agent-creation/audit.mjs`

Each phase must exit 0 before the next runs. The audit binds the git
commit, lockfile, evaluation report, scan report, Release Hardening evidence, package
verification, and supply-chain report into a single candidate record.

## Protected CI

Only after the user supplies exact protected-publication authorization may
the release workflow be updated and a single protected three-platform CI
run be dispatched.
