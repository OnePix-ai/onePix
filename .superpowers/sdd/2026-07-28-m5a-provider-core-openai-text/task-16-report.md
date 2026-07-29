# Task 16 Report: M5A Offline Gates, Coverage, Canonical Repeat, Packaging, And Audit

## Status And Commit

- Status: DONE_WITH_CONCERNS
- Task base: `7bc0a17`
- Commit: this report is included in the Task 16 commit with subject
  `test: seal M5A provider gates`; the resulting SHA is reported in the task
  handoff.
- Scope: implementation, focused offline verification, build-output scan, and
  audit contracts are complete. Per the brief, Task 17 owns the full clean
  candidate canonical run, 20-run repeat, packaged application verification,
  and broad whole-branch review.

## RED Evidence

Initial required RED command:

```text
pnpm vitest run tests/contract/m5a-gate-runner.test.ts tests/contract/m5a-audit.test.ts tests/contract/m5a-package.contract.test.ts tests/contract/package-config.test.ts tests/contract/m2-boundaries.contract.test.ts
```

Actual result after the sandbox-only Vite write failure was rerun with approved
repository write access: 3 failed files, 2 failed tests, 110 passed, 1 skipped.
The intended failures were missing `scripts/m5a-audit.mjs`, missing
`scripts/m5a-network-guard.mjs`, missing provider dependency bundling, and the
missing `assertNoProviderTestMaterial` verifier export.

Additional focused RED cycles:

- A real loopback `Socket.connect` regression exposed Node's nested normalized
  connect arguments before the guard parser was corrected.
- Package-audit integration failed because
  `validateM5APackageOutput` did not exist, then failed because a missing scan
  was classified as invalid instead of missing.
- An evidence-directory regression returned `invalid` when 257 unrelated files
  existed outside the candidate-local evidence subtree.
- Packaging contracts rejected neither `raw_body` assignment nor the expanded
  raw-provider form until the verifier was extended.

## GREEN Evidence

Required Step 8 command:

```text
pnpm vitest run tests/contract/m5a-gate-runner.test.ts tests/contract/m5a-audit.test.ts tests/contract/m5a-package.contract.test.ts tests/contract/package-config.test.ts tests/contract/m2-boundaries.contract.test.ts
```

Result: PASS, 5 files passed, 146 tests passed, 1 expected skip, duration
283.61s.

Other fresh results:

- `pnpm typecheck`: PASS.
- `git diff --check`: PASS.
- `pnpm test:m5a`: PASS, 35 files and 728 tests; 189 loopback connections,
  zero external connections, 37 guard-ready processes.
- `pnpm test:m5a:coverage`: PASS, 35 files and 728 tests; 189 loopback
  connections, zero external connections, 37 guard-ready processes.
- Guarded `pnpm --filter @onepix/desktop build`: PASS; Main 564 modules,
  Preload 112 modules, Renderer 1896 modules; zero external connections and
  two guard-ready Node processes.
- Built `apps/desktop/out` package-material scan: PASS.
- Default smoke coverage: smoke is skipped without opt-in; no live provider
  smoke was run and no external provider was contacted.

## Network Guard Threat Review

- Exact target authorization permits only host `127.0.0.1` and an integer port
  greater than zero. Fixture binds permit only `127.0.0.1`; bind port zero is
  allowed for kernel-assigned fixture ports.
- Hostnames, `::1`, `[::1]`, `0.0.0.0`, `127.0.0.2`, private addresses,
  public addresses, wildcard/omitted hosts, and invalid ports are denied and
  counted.
- The preload patches Net, TLS, HTTP, HTTPS, HTTP/2, Fetch, Dgram, callback
  DNS, promise DNS, and Resolver methods. Tests exercise real loopback traffic,
  alternate Resolver access, denied targets, exact binds, and audit counts.
- The guard is first in `NODE_OPTIONS`; earlier require/import hooks are
  rejected. Patched structured child-process APIs restore the guard variables
  even when a child supplies an environment without `NODE_OPTIONS`. Shell
  execution APIs are denied.
- Every run starts with a fresh session-tagged audit file. Missing records,
  missing ready evidence, malformed or wrong-session records, and any external
  record fail the runner. No shell command string, shim, `shell: true`, or
  `eval` is used by the M5A runners.

## Canonical, Repeat, Evidence, And Audit Integrity

- The seven canonical executable-plus-argv entries match the brief exactly,
  are deeply frozen, and are hashed as one immutable command set.
- Canonical checks full candidate SHA and tracked-worktree cleanliness before
  the run, before and after each command, and before and after atomic evidence
  publication.
- Evidence binds candidate, `dirty=false`, Node/pnpm versions, platform,
  architecture, safe snapshot ID/hash, command/command-set hashes, exit codes,
  output hashes, loopback counts, external zero, and PASS.
- Repeat removes each destination before execution, requires attempts 1-20,
  requires 20 unique run IDs, and hashes the ordered attempt summary.
- Audit accepts exact schemas only and rejects missing/stale/dirty/changed,
  command drift, output or attempt hash mismatch, reused attempts, skipped or
  missing-secret trusted smoke, prompt/output-bearing smoke, missing package
  output, package fixture leakage, and nonzero external evidence.
- Audit traversal is pinned to the current candidate-local evidence directory;
  unrelated repository files cannot cause evidence reuse or exhaust the audit
  file cap.
- Full canonical and repeat execution are intentionally not claimed here:
  their contract requires the post-commit clean candidate and Task 17 owns that
  final run.

## Packaging Review

- Desktop Main/Utility bundling excludes provider runtime dependencies from
  externalization: `@onepix/model-ports`, `@onepix/provider-adapters`,
  `json-dup-key-validator`, and `undici`.
- `@onepix/testing` remains a root `devDependency` only and is absent from
  desktop dependencies and production externalization.
- The verifier scans every text ASAR entry for fixture names/environment flags,
  fixture credentials, raw body/provider-response assignments, internal
  provider test grants/seams, credential-bearing Authorization values, known
  provider key forms, and provider test assets. The existing sealed inventory
  continues to reject unexpected assets.
- The guarded compiled output contained no `@onepix/testing`, fixture,
  test-grant, request-executor test seam, credential value, known key value, or
  raw provider material. The output scan returned PASS.
- The proxy-selection unit test now uses the existing hidden request-executor
  seam, so it proves proxy selection without opening a real proxy socket.

## Coverage

Adapter threshold scope is exactly `packages/provider-adapters/src/**/*.ts`
with `**/index.ts` excluded. Other specified provider/model/persistence/desktop
surfaces remain included for reporting without diluting adapter enforcement.

Adapter aggregate:

| Metric | Actual | Required |
| --- | ---: | ---: |
| Statements | 92.05% (776/843) | 85% |
| Branches | 86.16% (492/571) | 80% |
| Functions | 98.06% (202/206) | 85% |
| Lines | 94.58% (716/757) | 85% |

Broad reporting aggregate: statements 85.97% (1735/2018), branches 78.83%
(924/1172), functions 91.96% (412/448), lines 88.21% (1655/1876).

## Smoke Safety

- The real Text smoke requires `ONEPIX_LIVE_TEXT_PROVIDER=1` plus exact origin,
  model, and API-key variables. Without the complete opt-in it is skipped.
- The implementation performs a Models probe and one bounded Text request
  through the production policy/transport/adapter stack.
- Returned evidence contains only provider/model/adapter identity, PASS phase,
  token counts, and duration. Tests prohibit prompt, output, key, and full
  response retention.
- Skipped, missing-secret, malformed, prompt-bearing, or output-bearing smoke
  cannot be accepted as trusted audit evidence.
- The live smoke was not run during Task 16.

## Deferred Ledger Triage

- Task 2 boundary scan gaps: REMAINS DEFERRED IN PART. Dynamic import scanning
  already has concrete contract coverage, and Task 16 adds concrete coverage
  for `fs`, `fs/promises`, `node:fs`, and `node:fs/promises`. Indirect Fetch
  alias/data-flow access is not proven by the lexical boundary scan. Task 17
  should either add a bounded alias-analysis contract or explicitly retain the
  current direct-call boundary as the documented trust model.
- Task 7 lstat-to-unlink replacement window: REMAINS DEFERRED. Task 16 does not
  add an atomic unlink-by-handle primitive or new ownership proof. Task 17
  should review the immediate re-lstat plus exclusive task-directory ownership
  threat model and document whether same-user replacement is out of scope.
- Task 14 exact-ID mismatch coverage: REMAINS DEFERRED. Shared exact-ID
  assertions still exist, but Task 16 does not add a parameterized matrix for
  mismatched persisted, activation-result, and Utility-active IDs. Task 17
  should add that focused matrix if the shared assertions are not accepted as
  sufficient.
- Task 15 cross-action pending coverage: REMAINS DEFERRED. Existing tests cover
  duplicate Test and duplicate Save independently, not Test-while-Save and
  Save-while-Test. Task 17 should add both cross-action attempts against the
  implemented shared pending guard.
- Task 15 `NO_COLOR`/`FORCE_COLOR` warning: CLOSED FOR M5A CANONICAL EVIDENCE.
  `normalizeColorEnvironment` removes `NO_COLOR` only when a nonempty
  `FORCE_COLOR` is present, preserves unrelated values, and has direct contract
  coverage. This removes the known contradictory canonical Playwright
  environment without globally suppressing warnings.

## Files Changed

- Gate/audit scripts: `scripts/m5a-network-guard.mjs`,
  `scripts/run-m5a-tests.mjs`, `scripts/run-m5a-coverage.mjs`,
  `scripts/run-m5a-canonical.mjs`, `scripts/run-m5a-repeat.mjs`,
  `scripts/m5a-audit.mjs`.
- Configuration/package: `package.json`, `pnpm-lock.yaml`,
  `vitest.config.ts`, `vitest.m5a-coverage.config.ts`,
  `apps/desktop/package.json`, `apps/desktop/electron.vite.config.ts`,
  `scripts/verify-package.mjs`.
- Contracts/smoke: `tests/contract/m5a-gate-runner.test.ts`,
  `tests/contract/m5a-audit.test.ts`,
  `tests/contract/m5a-package.contract.test.ts`,
  `tests/contract/package-config.test.ts`,
  `tests/contract/m2-boundaries.contract.test.ts`,
  `tests/smoke/providers.smoke.spec.ts`.
- Supporting preservation/docs:
  `packages/provider-adapters/test/http-transport.test.ts`, `README.md`, and
  this report.

## Self-Review Against Brief Steps

1. RED gate/package contracts were added and observed failing for the missing
   M5A surfaces.
2. The exact RED command and actual failures are recorded above.
3. All five exact root commands and the exact coverage scope/thresholds exist.
4. The preload guard, fixture bind restriction, child propagation, fresh audit,
   denial accounting, and bypass regressions are implemented.
5. Canonical order, candidate/snapshot evidence, exactly 20 unique attempts,
   and hash-bound summary/audit validation are implemented.
6. Provider dependencies are bundled; testing capability remains dev-only;
   verifier and compiled-output scans are hardened.
7. Real Text smoke is opt-in, bounded, redacted, absent from normal gates, and
   not accepted when skipped/incomplete.
8. The exact GREEN contracts, typecheck, and diff check pass.
9. The approved Task 16 files and report are staged and committed after this
   report is finalized; no push or PR operation is performed.

## Concerns

- During lockfile-consistent offline dependency setup, the Codex-managed pnpm
  wrapper emitted blocked registry metadata requests despite the explicit
  offline command. It downloaded zero packages. All Task 16 guarded gates and
  the guarded desktop build independently recorded zero external connections.
- The four ledger items marked REMAINS DEFERRED above require Task 17 decisions;
  none was silently closed.
