# onePix CI Trigger Deduplication Design

**Date:** 2026-07-23
**Status:** Approved direction, pending written-spec review
**Scope:** GitHub Actions trigger policy for the M3 desktop package and Windows visual workflows

## 1. Problem

Both M3 workflows currently run for a `codex/**` branch push and again for the
corresponding pull-request synchronization. A normal update to Draft PR #2
therefore starts duplicate macOS x64, macOS arm64, Windows x64, and Windows
visual jobs for the same candidate SHA.

The duplicate matrices do not add independent evidence. M3 audit authority
comes only from a successful trusted `main` push, while branch CI is preflight
evidence. The duplicate feature-branch push runs consumed the included GitHub
Actions allowance without strengthening the completion audit.

## 2. Event Policy

The workflows use this event matrix:

| Event | Desktop package evidence | Windows visual evidence | Purpose |
|---|---|---|---|
| Pull request opened, synchronized, or reopened | Run | Run | Feature-branch preflight |
| Pull request labeled | Do not add a run | Run | Explicit Windows baseline review |
| Push to `main` | Run | Run | Trusted M3 completion evidence |
| Push to `codex/**` or another feature branch | Do not run | Do not run | Avoid duplicate work already covered by the pull request |
| Desktop `workflow_dispatch` | Preserve | Not applicable | Legally approved package distribution for an exact `main` SHA |

No job, matrix target, command, permission, evidence schema, or legal release
gate changes as part of this work.

## 3. Workflow Changes

In both `.github/workflows/desktop-build.yml` and
`.github/workflows/m3-visual-windows.yml`, the `push.branches` allowlist becomes
exactly:

```yaml
push:
  branches:
    - main
```

The existing `pull_request` configuration remains unchanged. Desktop
`workflow_dispatch` inputs and the approved-package job remain unchanged.

This policy intentionally means that a feature branch without a pull request
does not receive automatic CI. Migration work is reviewed through Draft pull
requests, and the trusted completion path remains a `main` push.

## 4. Evidence And Security Invariants

- A pull-request run still checks out the exact pull-request head SHA.
- A `main` push still runs every native package target and both visual gates.
- `m3-audit.mjs` continues to accept only a successful `main` push from the
  fixed workflow path, candidate, job, and gate step.
- Ordinary pushes and pull requests still cannot publish application packages.
- The `accept-windows-visuals` label remains the only PR event that can produce
  a reviewed Windows baseline commit bundle.
- Workflow permissions remain `contents: read`.

## 5. Contract Tests

`tests/contract/package-config.test.ts` will parse both workflow files and
require:

1. `push.branches` is exactly `["main"]`.
2. `codex/**` is absent from every push allowlist.
3. Desktop `pull_request` and `workflow_dispatch` remain present.
4. Windows visual pull-request event types remain exactly
   `opened`, `synchronize`, `reopened`, and `labeled`.
5. Existing package matrix, provenance, legal publication, and Windows
   baseline-review assertions continue to pass.

The test must fail against the current duplicate-trigger configuration before
either workflow is changed.

## 6. Verification And Rollout

After the test-first change:

```bash
pnpm vitest run tests/contract/package-config.test.ts
pnpm check
pnpm build
git diff --check
```

The branch will be pushed once. That push should produce one pull-request
Desktop run and one pull-request Windows visual run, with no second pair of
feature-branch push runs. Once the organization Actions budget is restored,
the remaining M3 native and visual evidence can proceed without duplicate
matrix consumption.
