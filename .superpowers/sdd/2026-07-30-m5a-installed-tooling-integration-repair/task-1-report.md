# Task 2B Report: Manifest-Root And Declared Tooling Identity

## Status And Commit

- Status: DONE_WITH_CONCERNS.
- Task base: `c049d9d` (`docs: plan M5A installed tooling repair`).
- Commit: this report is included in the Task 2B commit with subject
  `fix: authenticate M5A bin-only tooling`; the resulting SHA is reported in
  the task handoff.
- Scope: the manifest-root resolver repair, declared esbuild fail-closed
  behavior, direct regression coverage, package-config test-budget correction,
  package verification, and required Task 2 verification are complete.

## Root Cause

`resolveInstalledToolingIdentity()` authenticated a resolved manifest only
after unconditionally resolving the package's default entry. Legitimate
bin-only esbuild platform packages and worker-only Vitest/Playwright packages
therefore failed even when their direct manifest root and lock identity were
valid. `defaultAllowedExecutables()` then caught every
`installedEsbuildExecutables()` failure and silently returned an executable
environment without either declared esbuild platform binary.

The repair authenticates the direct resolved root manifest independently of a
default entry. A declared `main` or `exports` entry remains optional
corroborating evidence: when it resolves, its exact real path must walk to the
same authenticated manifest. Concrete worker, preload, and CLI bin paths remain
caller-level proofs.

## RED Evidence

The first invocation could not execute tests because sandboxed Vite was unable
to create `node_modules/.vite-temp`; it was rerun unchanged with approved
repository write access.

Required RED command:

```text
pnpm vitest run \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-gate-runner.test.ts \
  -t "bin-only package|worker-only package|direct installed package root|binds every approved esbuild binary|anchors fork tooling resolution|declared esbuild"
```

Behavioral RED result: FAIL, 2 files failed, 8 tests failed, 68 skipped.

- Bin-only and worker-only identities threw
  `M5A tooling package identity is invalid`.
- All three wrong-root manifests were incorrectly accepted.
- Both authenticated esbuild binaries were absent from the environment.
- A declared esbuild identity failure was suppressed.
- Repository-anchored fork ownership rejected the valid bin/worker-only
  fixture.

The declared-esbuild test initially used a computed Vite query import and
failed in the test harness. It was corrected to a literal query module ID and
the exact RED command was rerun before production changes; all eight failures
then represented missing behavior.

## GREEN Evidence

Focused regression selector:

```text
pnpm vitest run \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-gate-runner.test.ts \
  -t "bin-only package|worker-only package|direct installed package root|binds every approved esbuild binary|anchors fork tooling resolution|declared esbuild"
```

Result: PASS, 2 files passed, 8 tests passed, 68 skipped.

Complete resolver and gate suites:

```text
pnpm vitest run \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-gate-runner.test.ts
```

Result: PASS, 2 files passed, 76 tests passed.

Required full Task 2 combination:

```text
pnpm vitest run \
  tests/contract/m5a-bootstrap.test.ts \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-evidence-store.test.ts \
  tests/contract/m5a-gate-runner.test.ts \
  tests/contract/m5a-package.contract.test.ts \
  tests/contract/package-config.test.ts \
  packages/testing/test/provider-fixture.test.ts \
  tests/contract/provider-http.contract.test.ts
```

Final result: PASS, 8 files passed, 332 tests passed, 1 expected platform
skip, duration 683.42s.

Additional final verification:

- `pnpm typecheck`: PASS.
- `node scripts/verify-package.mjs release/mac/onePix.app/Contents`: PASS,
  `Verified 1 app.asar archive(s)`.
- `git diff --check`: PASS.

## Timeout Diagnosis

The first full Task 2 run reached 326 passed and 1 expected skip, but
`tests/contract/package-config.test.ts` timed out in this existing case:

```text
rejects standard Python runtime filenames from the package tree
```

The failure occurred at `tests/contract/package-config.test.ts:1934` after
5.031 seconds. The unchanged-timeout isolated command reproduced
deterministically:

```text
pnpm vitest run \
  tests/contract/package-config.test.ts \
  -t "rejects standard Python runtime filenames from the package tree"
```

Result before correction: FAIL, 1 test timed out after 5.019 seconds.

A diagnostic-only run used `--testTimeout=30000 --disableConsoleIntercept` to
measure phases, not as a green criterion. Every filename had the same cost:

| Filename | Fixture | Verifier | Cleanup |
| --- | ---: | ---: | ---: |
| `python311.dll` | 105.8ms | 989.7ms | 7.2ms |
| `python311.zip` | 25.2ms | 1051.9ms | 5.7ms |
| `libpython3.11.so` | 27.4ms | 1061.2ms | 5.3ms |
| `pythonw.exe` | 32.8ms | 1055.8ms | 4.5ms |
| `tool.pyw` | 46.0ms | 1043.6ms | 5.6ms |
| `module.pyd` | 23.3ms | 1014.4ms | 4.9ms |

No filename or verifier branch was pathological. The test placed six
independent full ASAR/verifier cases serially inside one default five-second
budget, producing a measured 6.54-second body.

The test was changed from one loop to `it.each`. Each filename still creates
its own archive, launches the real verifier, asserts its own filename in
stderr, and retains the unchanged default per-case timeout. No production
policy or timeout value changed.

Unchanged-timeout result after correction: PASS, 6 cases passed, 71 skipped,
duration 7.94s. The complete package-config suite then passed with 76 tests,
1 expected skip, duration 694.98s. Only after that load check passed was the
required eight-suite command rerun.

## Implementation

### Installed Tooling

- Added a structural direct-root proof requiring the real manifest path to end
  in `node_modules/<package-name>/package.json`.
- Preserved arbitrary pnpm peer-qualified, hashed, and long virtual-store
  prefixes without predicting virtual-store directory names.
- Checked manifest ancestry before and after realpath resolution.
- Parsed and compared exact manifest and lock identities and retained the
  committed-versus-active virtual-store lock check.
- Removed the mandatory default-entry dependency.
- Attempted nearest-manifest corroboration only when the authenticated
  manifest declares `main` or `exports`.
- Accepted only `MODULE_NOT_FOUND` and
  `ERR_PACKAGE_PATH_NOT_EXPORTED` as unavailable default entries; other
  resolution errors fail closed.
- Returned the exact authenticated direct manifest root.

### Declared Esbuild

- Made `installedEsbuildExecutables()` part of mandatory default executable
  candidate construction.
- Preserved Electron as optional outside desktop contexts.
- Preserved exact-file validation, realpath normalization, deduplication, and
  sorted environment output.
- Verified both root esbuild `0.28.1` and electron-vite-owned esbuild
  `0.25.12` through their distinct platform binary realpaths.
- Added a deterministic declared-esbuild identity failure proving environment
  construction throws rather than silently omitting esbuild.

### Caller Ownership

`assertM5AForkToolingOwnership()` and Node CLI bin validation were not changed.
They continue to prove concrete worker, preload, and bin paths against the
authenticated identity map.

## Package Artifact Freshness

The existing artifact was not rebuilt:

- `release/mac/onePix.app/Contents/Resources/app.asar` was created at
  `2026-07-30 12:46:48 +0800`.
- `package.json`, `pnpm-lock.yaml`, `apps/desktop/package.json`, and
  `apps/desktop/src/main/index.ts` were dated
  `2026-07-30 09:20:15 +0800`.
- Task 2B changed M5A gate scripts and contract tests only; none is a packaged
  desktop runtime build input.
- The actual verifier also revalidated the sealed build-input manifest against
  current governed sources and passed.

The artifact therefore remained current for package verification, so a desktop
build and `package:current` run were unnecessary.

## Files Changed

- `scripts/m5a/installed-tooling.mjs`
- `scripts/m5a/network-policy.mjs`
- `tests/contract/m5a-toolchain-policy.test.ts`
- `tests/contract/m5a-gate-runner.test.ts`
- `tests/contract/package-config.test.ts`
- `.superpowers/sdd/2026-07-30-m5a-installed-tooling-integration-repair/task-1-report.md`

## Self-Review

- The direct-root suffix handles scoped and unscoped package names and rejects
  nested, other-package, vendor, escaped, and symlinked manifests.
- Default-entry evidence cannot replace manifest-root authentication and
  cannot pull an ambient package into a manifest with no declared entry.
- Actual default entries still require exact nearest-manifest equality.
- Bin-only and worker-only packages do not need invented `main`, `exports`, or
  `bin` fields.
- Declared esbuild failures propagate before an executable environment can be
  returned.
- Root and electron-vite esbuild versions are represented by exact distinct
  platform executable realpaths.
- The package-config correction changes test budgeting only: six cases, six
  real verifier subprocesses, six filename-specific assertions, unchanged
  timeout.
- No Task 3, repeat-claim, sensitive-source policy, plan/spec, prior report, or
  virtual-store naming logic was modified.
- No temporary timing instrumentation or debug logging remains.
- The unrelated untracked `.cache` directory was not staged or modified.

## Concerns

- `tests/contract/package-config.test.ts` remains intentionally expensive:
  its complete passing run took 694.98 seconds. The corrected Python-runtime
  cases now use honest independent budgets without increasing any timeout.
- The final matrix contains one existing platform-gated skip. No required
  non-platform-gated test failed.
- No production concerns remain for Task 2B.
