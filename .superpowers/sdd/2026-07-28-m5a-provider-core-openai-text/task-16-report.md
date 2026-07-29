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

## Fix Round 1/5

### Status And Commit

- Status: `DONE_WITH_CONCERNS`.
- Fix commit subject: `fix: harden M5A gate integrity`; the resulting SHA is
  reported in the task handoff after this report is committed.
- Base reviewed for this round: `1687322` (`test: seal M5A provider gates`).
- No push, PR operation, live provider request, or external network access was
  performed.

### RED Evidence

- Initial focused guard command:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts`.
  Result: 6 failed, 17 passed. Failures proved the PATH pnpm fallback, loose
  audit schemas, missing promise Resolver coverage, unrestricted child
  launches, empty nested audit, and accepted nested tampering.
- Canonical-focused rerun: 8 failed, 23 passed. Failures proved absent guarded
  version evidence, absent nested-session contract, unsafe run IDs, and
  symlinked evidence paths.
- Repeat-focused rerun: 2 failed, 31 passed. Failures proved stale evidence
  generation retention and repeat nonce traversal reaching the child runner.
- Package-focused command:
  `pnpm vitest run tests/contract/m5a-package.contract.test.ts`.
  Result: 6 failed, 13 passed. Failures covered JSON and JavaScript sensitive
  properties missed by assignment-only matching.
- Direct CLI regression rerun: 3 failed, 31 passed. Failures proved the focused
  test and coverage runners still used pnpm PATH execution and that the
  package-declared Node CLI resolver was absent.
- Canonical CLI mapping RED: 1 failed, 34 passed because
  `resolveM5ACanonicalInvocation` did not exist.
- Package-context esbuild RED: 1 failed, 35 passed because the exact
  `electron-vite`-owned esbuild 0.25.12 binary was not in the authenticated
  executable policy.
- Real integration RED: `pnpm test:m5a` failed closed after pnpm attempted PATH
  launches of `vitest` and `ps`; a later guarded desktop build failed closed on
  the exact `electron-vite`-owned esbuild binary. No denied child reached the
  network.

### GREEN Evidence

- Final focused adversarial guard suite: 1 file, 36 tests passed.
- Exact required Task 16 command:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts tests/contract/m5a-audit.test.ts tests/contract/m5a-package.contract.test.ts tests/contract/package-config.test.ts tests/contract/m2-boundaries.contract.test.ts`.
  Final result: 5 files passed, 177 tests passed, 1 expected skip, duration
  280.70s.
- `pnpm test:m5a`: 35 files passed, 728 tests passed; 36 guard-ready
  processes, 189 loopback connections, zero external connections.
- `pnpm test:m5a:coverage`: 35 files passed, 728 tests passed; 36 guard-ready
  processes, 189 loopback connections, zero external connections.
- `pnpm typecheck`: PASS.
- `git diff --check`: PASS.
- Guarded direct desktop build: PASS; Main 564 modules, Preload 112 modules,
  Renderer 1896 modules; one guard-ready Node process, zero loopback
  connections, zero external connections.
- Compiled `apps/desktop/out` package-material scan: PASS.

### Finding Closure

1. DNS bypass: CLOSED. Callback globals, promise globals, callback Resolver,
   and the distinct promise Resolver are patched from their actual method
   inventories, including `resolveTlsa` when present. Global lookup permits only
   literal `127.0.0.1`; Resolver methods fail closed. The real-preload
   adversarial test inventories and exercises every callback, promise, and
   Resolver operation.
2. Unguarded pnpm version and fallback: CLOSED. `pnpm --version` executes inside
   the authenticated audit and is bound to an exact hashed log. Resolution
   requires an absolute regular non-symlink pnpm CLI; no PATH fallback remains.
   Canonical logical commands retain their exact frozen pnpm evidence while
   executing package-declared Node CLIs directly.
3. Run-ID traversal: CLOSED. Canonical run IDs and repeat nonces use narrow
   schemas before filesystem access. Every evidence path is containment-checked
   and symlink ancestors are rejected before removal or replacement. Traversal,
   absolute, separator, stale-generation, and symlink-target preservation tests
   pass.
4. Nested guarded session: CLOSED. A random session key authenticates a
   one-use parent/child handoff and an HMAC-bound nested summary. Canonical test
   and coverage commands require nonempty nested evidence. Missing, stale,
   tampered, and replayed handoffs fail closed.
5. Structured child-process bypass: CLOSED. Shell APIs, shell mode, PATH
   commands, shims, interpreters, and direct network binaries are denied and
   counted. Structured APIs require exact absolute regular non-symlink
   executables from the authenticated allowlist. Node CLIs come from exact
   package manifest `bin` declarations; Electron and both installed,
   package-owned esbuild binaries are resolved exactly.
6. Freshness: CLOSED. Canonical, summary, version, every command, and all 20
   attempts are independently age-checked and interval-ordered. Fresh top-level
   evidence cannot mask stale, future, or out-of-record child evidence.
7. Exact evidence set and symlinks: CLOSED. Audit requires exactly one
   canonical record, one summary, 20 attempts, 21 declared run directories, and
   each exact version/command log, with no extra file, directory, attempt, or
   symlink. Evidence generation is replaced as a fresh directory by rename.
8. Exact audit schemas: CLOSED. Every accepted kind (`ready`, `bind`,
   `loopback`, `external`, `handoff`, `nested`) has exact keys and constrained
   value domains. Bind/loopback hosts are exactly `127.0.0.1`, ports are
   validated by kind, and malformed, extra, and spoofed values fail.
9. Package JSON/property scanning: CLOSED. JSON is recursively parsed and
   JavaScript object properties are parsed with Babel. Quoted, unquoted, and
   static computed Authorization credentials plus raw body/provider response
   properties are rejected; the real compiled output passes without false
   positives.

### Network Guard Threat Review

- Only exact IPv4 loopback destinations and exact fixture binds are permitted.
  Hostnames, `::1`, wildcard/omitted hosts, alternate 127/8 addresses, private
  addresses, and public addresses are denied and counted.
- The preload is first and rejects pre-existing import/require hooks. Child
  environments cannot remove the preload, session, executable policy, or audit
  binding.
- Child launch authorization covers spawn, spawnSync, execFile, execFileSync,
  fork, exec, and execSync. The allowlist is exact-path and no-shell; pnpm and
  `.bin` shims are not trusted.
- Nested inner and outer audits are both nonempty and cryptographically bound.
  Absent guard readiness, an incomplete handoff pair, a reused token, malformed
  records, or any external count rejects the run.

### Coverage

Frozen provider-adapter thresholds remain statements 85%, branches 80%,
functions 85%, and lines 85%; none was lowered.

| Metric | Actual | Required |
| --- | ---: | ---: |
| Statements | 92.05% (776/843) | 85% |
| Branches | 86.16% (492/571) | 80% |
| Functions | 98.06% (202/206) | 85% |
| Lines | 94.58% (716/757) | 85% |

Broad reporting aggregate: statements 85.97% (1735/2018), branches 78.83%
(924/1172), functions 91.96% (412/448), lines 88.21% (1655/1876).

### Packaging And Smoke

- The guarded desktop build and compiled-output scanner both pass with zero
  external connections.
- Runtime provider dependencies remain bundled. `@onepix/testing` remains a
  root-only dev dependency and is absent from desktop dependencies and packaged
  source.
- Fixture/test names, Authorization credential values, known key formats, raw
  body/provider response properties, and unexpected package material are
  rejected by contracts.
- Live Text smoke was explicitly not run. It remains opt-in only, and skipped
  or missing-secret smoke cannot become trusted evidence.

### Deferred Ledger Triage

- Task 2 boundary scan gaps: REMAINS DEFERRED IN PART. Existing concrete
  contracts cover dynamic imports and the direct filesystem module forms, but
  indirect Fetch alias/data-flow access is not proven. Task 17 should add
  bounded alias analysis or document the direct-call lexical trust boundary.
- Task 7 lstat-to-unlink window: REMAINS DEFERRED. This round hardens M5A
  evidence deletion and atomic generation replacement, not the provider
  snapshot store's separate replacement window. Task 17 should decide whether
  exclusive task-directory ownership makes same-user replacement out of scope.
- Task 14 exact-ID mismatch coverage: REMAINS DEFERRED. This round adds no
  persisted/activation-result/Utility-active mismatch matrix. Task 17 should
  add the focused parameterized matrix unless shared exact-ID assertions are
  accepted as sufficient.
- Task 15 cross-action pending coverage: REMAINS DEFERRED. Test-while-Save and
  Save-while-Test remain unparameterized. Task 17 should add both attempts
  against the shared pending guard.
- Task 15 `NO_COLOR`/`FORCE_COLOR` warning: CLOSED FOR M5A CANONICAL EVIDENCE.
  `normalizeColorEnvironment` removes only the conflicting `NO_COLOR` value
  when nonempty `FORCE_COLOR` is present, preserves unrelated environment
  values, and has direct contract coverage. No meaningful warning is globally
  suppressed.
- Task 16 force-tracked report minor: intentionally NOT FIXED in this round per
  instruction. No other SDD scratch artifact is force-added.

### Files Changed

- `scripts/m5a-network-guard.mjs`
- `scripts/run-m5a-tests.mjs`
- `scripts/run-m5a-coverage.mjs`
- `scripts/run-m5a-canonical.mjs`
- `scripts/run-m5a-repeat.mjs`
- `scripts/m5a-audit.mjs`
- `scripts/verify-package.mjs`
- `tests/contract/m5a-gate-runner.test.ts`
- `tests/contract/m5a-audit.test.ts`
- `tests/contract/m5a-package.contract.test.ts`
- `.superpowers/sdd/2026-07-28-m5a-provider-core-openai-text/task-16-report.md`

### Self-Review

- All nine Critical/Important findings have focused RED evidence, implemented
  fail-closed behavior, and final GREEN regression coverage.
- Canonical command names, order, command hashes, version evidence, candidate
  identity, snapshot identity, 20-attempt uniqueness, and summary hash binding
  remain immutable.
- All process launches added by this round use executable plus argv with
  `shell: false`; product scripts contain no shell string, shim, or eval
  fallback.
- Audit rejects missing outputs, changed/dirty candidate state, command drift,
  stale/future/out-of-order evidence, hash mismatch, extra evidence, symlinks,
  external network attempts, and untrusted smoke.
- Coverage scope and thresholds are unchanged; package dependencies and UI
  behavior from Tasks 11–15 are preserved.

### Concerns

- One final coverage rerun intermittently failed the existing in-flight
  cancellation assertion because the fixture observed zero requests. The same
  test passed in an isolated guarded coverage run, and the subsequent full
  guarded coverage run passed all 728 tests with the exact coverage values
  above. No product change was made for this timing-only observation; Task 17
  should watch it during the 20-run audit.

## Fix Round 2/5

### Status And Commit

- Status: DONE_WITH_CONCERNS.
- Base: `cdb27ad7ad0281d68a6af9947486fddf4f5efbe9`.
- Commit: this section is included in the Fix Round 2 commit with subject
  `fix: make M5A evidence lifecycle reachable`; the resulting SHA is reported
  in the task handoff.
- Scope: all one Critical and six Important review findings are closed with
  focused regressions. The three review-designated Minors remain deferred
  exactly as instructed.

### RED Evidence

Focused RED cycles were run before each implementation:

- The public canonical-then-repeat integration failed because repeat deleted
  canonical evidence and could not reach `LOCAL_PASS`; sequence, partial,
  mismatched, and injected-generation fixtures also exposed the missing
  production lifecycle.
- Child-process adversarial coverage first showed `fork` accepting caller
  `execPath`; a later regression visibly opened an inspector on
  `0.0.0.0:9229` before preload, proving `execArgv` also needed a fail-closed
  policy.
- Final audit rejected the new valid authenticated handoff fixture before the
  v2 handoff/summary binding was implemented; arbitrary, duplicate, replayed,
  and pair-swapped records supplied the tamper cases.
- The pnpm identity regression accepted an arbitrary absolute regular
  JavaScript file before package ownership, manifest version, and declared-bin
  checks were added.
- Static-computed package fixtures failed 6 tests while 19 existing package
  tests passed before the evaluator handled class members, concatenation, and
  interpolated templates.
- Timestamp fixtures initially allowed overlapping canonical command
  intervals and repeat intervals. Stale, future, reversed, and canonical-run-ID
  reuse cases were added around the same audit contract.
- An injected attempt artifact reached the repeat callback before exact
  generation-shape validation was moved ahead of state transition.
- The first real `pnpm test:m5a` integration after the fork hardening denied 35
  Vitest worker launches, identifying Vitest's package-owned preload contract;
  the final narrow package-contained preload policy restored the real gate.

### GREEN Evidence

- Focused adversarial suites:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts
  tests/contract/m5a-audit.test.ts
  tests/contract/m5a-package.contract.test.ts`: PASS, 3 files, 89 tests.
- Exact Task 16 contract command: PASS, 5 files, 193 tests passed, 1 expected
  skip, duration 262.04s.
- `pnpm test:m5a`: PASS, 35 files and 728 tests; 189 loopback connections,
  zero external connections, 36 guard-ready processes.
- `pnpm test:m5a:coverage`: PASS, 35 files and 728 tests; 189 loopback
  connections, zero external connections, 36 guard-ready processes.
- Guarded direct package-owned Electron Vite build: PASS; Main 564 modules,
  Preload 112 modules, Renderer 1896 modules; zero loopback, zero external,
  zero nested, one guard-ready process. `validateM5APackageOutput` returned
  `pass`.
- `pnpm typecheck`: PASS.
- `git diff --check`: PASS.

### Generation And Audit Integrity

- Standalone canonical atomically replaces candidate-local evidence exactly
  once and writes a unique generation record. Repeat never resets it: it
  requires the same candidate, safe snapshot, generation ID, canonical PASS,
  exact preliminary tree, and expected lifecycle state.
- Each repeat attempt is created exclusively and advances the generation
  cursor only after its exact candidate/snapshot/generation-bound record exists.
  Partial or mismatched generations remain fail-closed and require a fresh
  standalone canonical run.
- The real public `runM5ACanonical` then `runM5ARepeat` orchestration, using
  injected command execution only at the external command boundary, removed
  stale evidence, produced canonical plus 20 attempts plus the summary, and
  passed `validateM5AEvidence` and `auditM5A` as `LOCAL_PASS`.
- Audit requires the complete generation record, canonical record, summary,
  20 attempt records, and exactly 21 distinct run IDs/directories. Canonical
  cannot reuse an attempt run.
- Canonical ordering is record start, version interval, seven nonoverlapping
  command intervals, then record completion. Repeat ordering is summary start,
  20 nonoverlapping attempt intervals in numerical order, then summary
  completion. Every interval is also independently checked for age and future
  timestamps.

### Network And Process Threat Review

- `fork` validates the actual `execPath`, absolute regular non-symlink module,
  and a narrow `execArgv` grammar. Shell interpreters, shell mode, PATH shims,
  direct network binaries, eval/print, inspector/listen flags, arbitrary
  loaders/preloads, and executable substitution are denied across `spawn`,
  `spawnSync`, `execFile`, `execFileSync`, `fork`, `exec`, and `execSync`.
- The only fork preload exception is an absolute regular non-symlink file
  inside the same installed Vitest/Playwright/Tinypool package as the approved
  worker module. This preserves the real offline test tooling without a broad
  executable or preload bypass.
- Nested handoff v2 binds parent session and parent audit-path digest to one
  child session and child audit-path digest. The child summary HMAC includes
  the exact handoff. Final audit recomputes both MACs and rejects duplicate
  tokens, duplicate child sessions, duplicate child audit bindings, replay,
  arbitrary tokens, and pair swapping.
- The HMAC key is available to authenticated guarded parent and child
  processes. The implemented guarantee is tamper/replay detection for audit
  files and handoff records; it does not claim protection from malicious code
  already executing inside an authenticated guarded process.
- Verification also demonstrated fail-closed behavior outside the trusted CLI
  path: an incomplete managed-pnpm invocation attempted three fallback fetches,
  all denied and counted, and a pnpm package-script PATH launch was denied and
  counted. The final canonical direct-package CLI build recorded zero external
  attempts.

### Pnpm And Package Identity

- Pnpm resolution accepts only an absolute regular non-symlink JavaScript CLI
  owned by an installed package manifest named `pnpm`, with manifest version
  matching the pnpm user agent and `bin.pnpm` resolving exactly to that file.
  PATH, `.bin`, aliases, version drift, and arbitrary temporary scripts fail
  closed. This matches the Codex-managed wrapper's package-owned CLI while the
  wrapper itself is not trusted as an executable.
- Package scanning now conservatively evaluates bounded static string
  literals, template expressions, parenthesized expressions, and string
  concatenation for object properties/methods and class
  properties/accessors/methods. Statically derivable Authorization,
  `raw_body`, and provider-response keys/values are rejected; the real compiled
  desktop output passes.

### Coverage

Frozen provider-adapter thresholds remain statements 85%, branches 80%,
functions 85%, and lines 85%; none was lowered.

| Metric | Actual | Required |
| --- | ---: | ---: |
| Statements | 92.05% (776/843) | 85% |
| Branches | 86.16% (492/571) | 80% |
| Functions | 98.06% (202/206) | 85% |
| Lines | 94.58% (716/757) | 85% |

Broad aggregate: statements 85.97% (1735/2018), branches 78.83% (924/1172),
functions 91.96% (412/448), lines 88.21% (1655/1876).

### Smoke And Deferred Minors

- Live Text smoke was explicitly not run. No opt-in environment was supplied,
  no external provider was contacted, and skipped/missing-secret smoke remains
  ineligible as trusted evidence.
- Concurrent same-user ancestor replacement race between pathname `lstat` and
  rename/remove: REMAINS DEFERRED per instruction. Task 17 should decide
  whether directory ownership is a sufficient trust boundary or whether
  descriptor-relative filesystem operations are required.
- Fixed 10ms cancellation test timing: REMAINS DEFERRED per instruction. Task
  17 should replace timing dependence with an explicit synchronization point.
- Force-tracked Task 16 report: REMAINS DEFERRED per instruction. This tracked
  report is updated normally; no other SDD scratch artifact is force-added.

### Files Changed

- `scripts/m5a-audit.mjs`
- `scripts/m5a-network-guard.mjs`
- `scripts/run-m5a-canonical.mjs`
- `scripts/run-m5a-repeat.mjs`
- `scripts/verify-package.mjs`
- `tests/contract/m5a-audit.test.ts`
- `tests/contract/m5a-gate-runner.test.ts`
- `tests/contract/m5a-package.contract.test.ts`
- `.superpowers/sdd/2026-07-28-m5a-provider-core-openai-text/task-16-report.md`

### Concerns

- No new product concern. The three instructed Minors above remain explicitly
  deferred to Task 17. The existing Vite mixed static/dynamic import warning
  for `packages/media/src/planning/probe.ts` remains visible and was not
  suppressed.

## Fix Round 3/5

### Status And Commit

- Status: DONE_WITH_CONCERNS.
- Base: `0b3eea5117b742bb965b11ef2fd85e0bcff70617`.
- Commit: this section is included in the Fix Round 3 commit with subject
  `fix: anchor M5A gate trust roots`; the resulting SHA is reported in the task
  handoff.
- Scope: all five remaining Important findings plus the static repeat-root
  symlink omission are addressed. The tracked-report, descriptor-level TOCTOU,
  cancellation-delay, and concurrent-repeat-CAS Minors remain deferred exactly
  as instructed.

### RED Evidence

- Effective fork arguments:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts -t "rejects shell
  interpreters, shell mode, PATH shims, and direct network binaries"` failed
  1 test because omitted `options.execArgv` inherited an injected
  `--inspect-port=0` from `process.execArgv` and the fork call returned.
- Installed fork ownership:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts -t "authenticates
  fork workers and preloads against exact installed package roots"` failed
  because the repository-anchored ownership assertion was absent.
- Pnpm ownership:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts -t "anchors pnpm to
  the repository declaration and exact trusted installation"` first failed
  because a second self-declared temporary pnpm package was accepted. A later
  production-layout RED showed `createRequire` resolving a different package
  root than the trusted CLI, proving nearest-owner resolution was required.
- Canonical/repeat ordering:
  `pnpm vitest run tests/contract/m5a-audit.test.ts -t "enforces canonical
  completion before repeat summary start"` failed 2 cases while equality
  passed; a one-second overlap and a summary preceding canonical both returned
  `pass`.
- Static evaluator:
  `pnpm vitest run tests/contract/m5a-package.contract.test.ts` failed 4 tests
  while 26 passed. Long left/right-associated Authorization and
  `raw_provider_response` expressions plus the exhausted-budget key were
  accepted. A later focused RED failed 2 tests while 30 passed because
  unsupported dynamic keys with visible `raw_` or `Author` fragments were
  accepted when traversal reversed the fragment aggregate.
- Repeat static symlinks:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts -t "rejects a
  statically replaced repeat"` failed both `local` and `runs` cases because the
  repeat callback ran through the replaced symlink and generation state was
  writable.

### GREEN Evidence

- Combined focused adversarial suites: PASS, 3 files and 102 tests.
- Exact Task 16 command: PASS, 5 files, 206 tests passed, 1 expected skip,
  duration 264.08s.
- `pnpm test:m5a`: PASS, 35 files and 728 tests; 189 loopback connections,
  zero external connections, 36 guard-ready processes.
- A complete `pnpm test:m5a:coverage` run passed 35 files and 728 tests with
  189 loopback connections, zero external connections, and 36 guard-ready
  processes. The final source change affected only pnpm owner discovery;
  subsequent unchanged coverage retries hit the deferred fixed-delay HTTP
  timing family as detailed under Concerns.
- Guarded package-owned Electron Vite build: PASS; Main 564 modules, Preload
  112 modules, Renderer 1896 modules; zero loopback, zero external, zero
  nested, one guard-ready process. `validateM5APackageOutput` returned `pass`.
- `pnpm typecheck`: PASS.
- `git diff --check`: PASS.
- Live Text smoke was not run; no opt-in environment was supplied and no
  external provider was contacted.

### Fork And Child-Process Integrity

- Fork authorization now validates and explicitly forwards
  `options.execArgv ?? process.execArgv`. Omitted options cannot inherit
  inspector/listen, eval/print, loader/import/require, or another unapproved
  Node flag before preload.
- Approved preload forms require the worker module's exact nearest installed
  owner from repository-resolved Vitest or Playwright package contexts. Name,
  version, and root must match the trusted installed identity, and the
  preload's nearest owner must be the same exact root.
- Package-root-to-file components are checked with `lstat`; fake-name roots,
  mismatched versions/roots, nested unrelated packages, and symlink ancestors
  are rejected. The real Vitest worker/preload pair and the complete guarded
  M5A test gate pass.
- Prior no-shell/no-shim handling, exact executable allowlisting, nested
  handoff v2 authentication, DNS coverage, and zero-external audit behavior
  remain intact.

### Pnpm Trust Anchor

- The repository `packageManager` value is the version authority. The trusted
  ambient package-script CLI supplies a separate installation anchor; its
  nearest owning manifest must be exact `pnpm`, its version must equal the
  repository declaration and user agent, and its declared `bin.pnpm` must
  resolve exactly to both trusted and requested CLI paths.
- Every component from the exact package root to the CLI is `lstat`-checked.
  A nested nearest manifest, any `..` declaration, symlink directory, fake
  package outside the trusted installation, alias, or arbitrary file fails
  closed. No PATH, `.bin`, shell wrapper, or network lookup is used.
- Repository and CI evidence approve pnpm `11.7.0`. The local Codex-managed
  runtime currently contains pnpm `11.9.0`; direct validation deterministically
  returns `M5A installed pnpm 11.9.0 does not match repository packageManager
  pnpm@11.7.0`. The repository version was not changed because no approved
  lock/toolchain evidence authorizes 11.9.0.

### Evidence And Filesystem Integrity

- Final evidence audit now requires
  `canonical.completedAt <= repeat-summary.startedAt`. Equality passes;
  overlap and reversal fail, while all independent freshness, command,
  attempt, summary, and generation bounds remain enforced.
- Canonical exports its containment/no-symlink path assertion. Repeat invokes
  it before each generation/canonical/attempt/summary read or write phase,
  including before child attempt dispatch. Static replacement of candidate
  `local` or its `runs` ancestor is rejected before callback execution or
  generation mutation.
- This does not claim to close the deferred descriptor-level race between a
  successful pathname check and the immediately following operation.

### Static Package Evaluation

- Static strings are evaluated iteratively with one cumulative 512-node and
  512-depth budget plus a 4 KiB output bound. Left- and right-associated
  concatenation, nested templates, parentheses, class members, and object
  members share the same deterministic evaluator.
- A supported static expression that exhausts the budget fails closed for a
  computed key or known Authorization value. Unsupported computed expressions
  with visible sensitive fragments also fail; unrelated dynamic bundle
  machinery remains permitted. The real compiled desktop output passes.

### Coverage

Frozen provider-adapter thresholds remain statements 85%, branches 80%,
functions 85%, and lines 85%; none was lowered.

| Metric | Actual | Required |
| --- | ---: | ---: |
| Statements | 92.05% (776/843) | 85% |
| Branches | 86.16% (492/571) | 80% |
| Functions | 98.06% (202/206) | 85% |
| Lines | 94.58% (716/757) | 85% |

Broad aggregate: statements 85.97% (1735/2018), branches 78.83% (924/1172),
functions 91.96% (412/448), lines 88.21% (1655/1876).

### Deferred Minors

- Force-tracked Task 16 report: REMAINS DEFERRED. This already tracked report
  is updated normally; no other SDD scratch artifact is force-added.
- Descriptor-level pathname-check-to-operation TOCTOU: REMAINS DEFERRED. This
  round closes static repeat-root replacement only.
- Fixed cancellation delay: REMAINS DEFERRED. No timing change was made; Task
  17 should synchronize request receipt before cancellation.
- Concurrent repeat CAS/claim: REMAINS DEFERRED. Serial public orchestration
  remains `LOCAL_PASS`; this round adds no concurrent ownership protocol.

### Files Changed

- `scripts/m5a-audit.mjs`
- `scripts/m5a-network-guard.mjs`
- `scripts/run-m5a-canonical.mjs`
- `scripts/run-m5a-repeat.mjs`
- `scripts/verify-package.mjs`
- `tests/contract/m5a-audit.test.ts`
- `tests/contract/m5a-gate-runner.test.ts`
- `tests/contract/m5a-package.contract.test.ts`
- `.superpowers/sdd/2026-07-28-m5a-provider-core-openai-text/task-16-report.md`

### Concerns

- The local managed pnpm is 11.9.0 while the repository and pinned CI workflow
  require 11.7.0. A real canonical run correctly fails before execution until
  an approved pnpm 11.7.0 installation is used.
- Coverage retries after the final pnpm-only resolver correction produced
  727/728, 726/728, and 726/728 due to zero-request observations in the
  explicitly deferred fixed-delay Provider HTTP tests. An earlier unchanged
  full coverage run passed 728/728 with the exact values above. No excluded
  timing test or product behavior was changed.
- The existing Vite mixed static/dynamic import warning for
  `packages/media/src/planning/probe.ts` remains visible and unsuppressed.

## Fix Round 4/5

### Status And Commit

- Status: DONE_WITH_CONCERNS.
- Base: `4805e6a0040a52860772b2a284225547561ba84c`.
- Commit: this section is included in the Fix Round 4 commit with subject
  `fix: close M5A gate trust gaps`; the resulting SHA is reported in the task
  handoff.
- Scope: all four new implementation findings are closed while canonical
  ordering, repeat static symlink checks, handoff v2, 21 unique IDs, exact
  evidence-set enforcement, DNS and child API coverage, serial `LOCAL_PASS`,
  package scanning, and zero-external evidence remain green.

### RED Evidence

- Mutable `execArgv`:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts -t "snapshots
  explicit and inherited fork execArgv getters before validation"` failed
  because the explicit getter was read more than once, allowing its second
  inspector-bearing value to reach forwarding.
- Root-anchored fork tooling:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts -t "anchors fork
  tooling resolution at the repository package root and lockfile"` failed
  because the valid temporary repository root was ignored in favor of
  script-relative resolution.
- Repository pnpm policy:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts -t "derives pnpm
  evidence only from repository package and workflow policy"` first failed
  because `scripts/m5a-toolchain-policy.mjs` did not exist.
- Canonical policy probe:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts -t "records approved
  pnpm from a guarded repository policy probe before canonical commands"`
  failed because canonical execution still called the injected ambient-pnpm
  resolver.
- Evidence schema:
  `pnpm vitest run tests/contract/m5a-audit.test.ts` failed the valid-evidence
  case because the audit still required a `$ pnpm --version` probe rather than
  the repository-policy record.
- Static assignments:
  `pnpm vitest run tests/contract/m5a-package.contract.test.ts -t "rejects
  packaged member assignment"` failed 7 cases while 1 existing text-regex
  case passed and 32 tests were skipped. Computed and dot Authorization
  writes, computed raw-response writes, template/concatenated forms, exhausted
  key/value budgets, and dynamic sensitive fragments escaped the AST scan.
- Typecheck integration exposed the new executable `.mjs` dynamic import as
  intentionally declaration-free; the import received the existing
  executable-script annotation and the focused policy test stayed green.

### GREEN Evidence

- Focused policy/audit suites: PASS, 2 files and 73 tests.
- Focused assignment suite: PASS, 8 tests; complete package contract: PASS,
  40 tests.
- Exact Task 16 command: PASS, 5 files, 217 tests passed, 1 expected skip.
  The final-source rerun completed in 286.93s.
- `pnpm test:m5a`: PASS, 35 files and 728 tests; 189 loopback connections,
  zero external connections, 36 guard-ready processes.
- `pnpm test:m5a:coverage`: PASS on the first round attempt, 35 files and 728
  tests; 189 loopback connections, zero external connections, 36 guard-ready
  processes.
- Guarded package-owned Electron Vite build: PASS; Main 564 modules, Preload
  112 modules, Renderer 1896 modules; zero loopback, zero external, zero
  nested, one guard-ready process. The freshly compiled
  `validateM5APackageOutput` scan returned `pass`.
- The real repository policy probe returned pnpm `11.7.0`, action-setup SHA
  `f40ffcd9367d9f12939873eb1018b921a783ffaa`, and 6 matching workflow setup
  steps. The managed local pnpm `11.9.0`, fake ambient package values, PATH,
  and `.bin` shims are not read or executed by canonical evidence.
- `pnpm typecheck`: PASS.
- `git diff --check`: PASS.
- Live Text smoke was not run; no opt-in environment was supplied and no
  external provider was contacted.

### Mutable Fork Arguments

- Fork handling materializes `options.execArgv ?? process.execArgv` once with
  `Array.from`, freezes the resulting plain array, validates that exact
  snapshot, and installs the same snapshot as a plain own property for the
  original fork call.
- Explicit getters, inherited getters, and proxied array elements are observed
  exactly once. A later getter or proxy value cannot replace an approved flag
  with an inspector/listen flag between validation and forwarding.

### Fork Tooling Trust

- Fork package resolution is anchored at the canonical repository package
  root. Vitest and Playwright identities must match exact root
  `package.json` declarations, root lockfile importer entries, lockfile package
  entries, installed manifests, and nearest package roots.
- A nearer malformed, symlinked, or identity-mismatched manifest fails closed.
  Script-local `node_modules` shadows, untracked matching-version packages,
  unrelated nested packages, and symlink components are rejected.
- Real installed Vitest worker/preload and Playwright worker/ESM-loader layouts
  pass. No PATH, `.bin`, network lookup, or script-relative dependency
  resolution is used.

### Repository Toolchain Policy

- Canonical evidence no longer authenticates or executes ambient pnpm. The new
  tracked `scripts/m5a-toolchain-policy.mjs` reads root `packageManager` and
  every workflow `pnpm/action-setup` step, requiring one exact 40-hex action
  SHA and the same exact pnpm version in all setup steps.
- The policy script runs as a package-owned Node command under the existing
  network/child guard. Canonical records an honest
  `pnpmVersionSource: "repository-policy"` and a strict policy-probe record
  while preserving the frozen seven-command logical canonical list.
- Audit validation binds the exact policy JSON, action SHA, workflow count,
  pnpm version, command hash, output hash, timestamps, and zero-external
  network evidence. Old ambient-pnpm evidence fails closed.

### Static Package Assignments

- The existing single AST walk now derives a shared sensitive-property
  candidate from object/class members and `AssignmentExpression` member
  writes. Computed and noncomputed member keys use the same bounded static
  key/value evaluator.
- Concatenations, templates, Authorization credential values, raw-provider
  property names, budget exhaustion, and unsupported expressions with visible
  sensitive fragments fail closed. Dynamic runtime Authorization values
  remain allowed, and the real compiled desktop build scan passes.

### Coverage

Frozen provider-adapter thresholds remain statements 85%, branches 80%,
functions 85%, and lines 85%; none was lowered.

| Metric | Actual | Required |
| --- | ---: | ---: |
| Statements | 92.05% (776/843) | 85% |
| Branches | 86.16% (492/571) | 80% |
| Functions | 98.06% (202/206) | 85% |
| Lines | 94.58% (716/757) | 85% |

Broad aggregate: statements 85.97% (1735/2018), branches 78.83% (924/1172),
functions 91.96% (412/448), lines 88.21% (1655/1876).

### Deferred Minors

- Force-tracked Task 16 report: REMAINS DEFERRED. This already tracked report
  is updated normally; no other SDD scratch artifact is force-added.
- Descriptor-level pathname-check-to-operation TOCTOU: REMAINS DEFERRED.
- Fixed cancellation delay: REMAINS DEFERRED. The known timing-sensitive test
  family was unchanged; this round's required coverage run passed on its first
  attempt.
- Concurrent repeat CAS/claim: REMAINS DEFERRED. Serial public orchestration
  remains `LOCAL_PASS`.

### Files Changed

- `scripts/m5a-audit.mjs`
- `scripts/m5a-network-guard.mjs`
- `scripts/m5a-toolchain-policy.mjs`
- `scripts/run-m5a-canonical.mjs`
- `scripts/verify-package.mjs`
- `tests/contract/m5a-audit.test.ts`
- `tests/contract/m5a-gate-runner.test.ts`
- `tests/contract/m5a-package.contract.test.ts`
- `.superpowers/sdd/2026-07-28-m5a-provider-core-openai-text/task-16-report.md`

### Concerns

- The clean-candidate canonical runner is executed after this evidence-bearing
  commit because the runner correctly rejects dirty tracked worktrees. Its
  result is reported in the task handoff rather than written back into its own
  candidate commit.
- The existing Vite mixed static/dynamic import warning for
  `packages/media/src/planning/probe.ts` remains visible and unsuppressed.

## Fix Round 5/5

### Status And Commit

- Status: DONE_WITH_CONCERNS.
- Base: `56110558113bfb27d9c5081ebc4d1f07d97b2001`.
- Commit: this section is included in the final Fix Round 5 commit with subject
  `fix: close final M5A trust gaps`; the resulting SHA is reported in the task
  handoff.
- Scope: all remaining Critical and Important findings are closed. Exact DNS
  surfaces, nested handoff v2, strict evidence schemas, serial generation to
  `LOCAL_PASS`, timestamp ordering, all 21 run identities, repeat symlink
  checks, package scans, frozen coverage thresholds, and zero-external
  evidence remain green.
- No push, PR operation, live provider request, or external network access was
  performed.

### RED Evidence

- Ambient Node options: the initial focused policy accepted
  `--trace-warnings`, loader/import/require hooks, inspector/listen options,
  policy hooks, and a guard import followed by another token. A real-child
  regression demonstrated that an early loader or preload could create a
  marker before the guarded entry point.
- Child argv: the prior guard explicitly accepted
  `spawnSync(process.execPath, ["-e", ...])`; getters and proxied argv/options
  could also return one approved value during validation and another during
  forwarding. Real Node and Electron inspector, loader, import, require,
  preload, and remote-debugging attempts supplied the pre-entry attack cases.
- Installed package trust: a matching regular root `node_modules/vitest`
  shadow and substituted `.pnpm` roots were accepted before ownership was
  derived from the root lock entry and exact virtual-store path. Focused cases
  also exposed an intermediate CLI symlink and malformed peer suffix.
- Candidate policy: canonical and audit initially trusted self-reported policy
  fields. Candidate blob mutation, untracked workflows, a shadow YAML parser,
  old schema, one-record forgery, and an all-21 fully rehashed forgery supplied
  the adversarial matrix. Self-review additionally found that local Git
  `refs/replace` could substitute a different candidate tree while preserving
  the requested commit SHA; the real-repository regression returned
  `pnpm@99.0.0` instead of the original `pnpm@11.7.0`.
- Candidate parsing: a nested `env.with.version` shape and cumulative source
  larger than 8 MiB were initially accepted or read beyond the aggregate
  bound.
- Sensitive assignments: short and gapped object, class, member-assignment,
  template, left-associated, and right-associated keys escaped the prior
  fragment collector, including `au + unknown + thorization`,
  `raw_ + unknown + provider_response`, `a + unknown + n`, and
  `r + unknown + e`.
- Cancellation determinism: the first complete `pnpm test:m5a` attempt failed
  three Provider HTTP cases because the fixture observed zero requests before
  a fixed-delay abort. This reproduced the ledgered cancellation Minor.
- Verification timing: stronger package authentication made multi-process
  guard tests exceed Vitest's generic 5 second unit-test timeout, and
  multi-file contention pushed already-explicit package verifier tests past
  30 seconds.
  The security assertions passed in isolation. Only those integration tests
  received explicit bounded 30/60 second budgets; the default unit-test timeout
  and product behavior were not changed.

### GREEN Evidence

- Complete focused gate-runner: PASS, 54/54 tests. This includes ambient
  `NODE_OPTIONS`, real child hooks/listeners, argv getter/proxy snapshots,
  physical pnpm ownership, candidate policy, Git replacement refs, DNS,
  nested handoff, and prior child-process regressions.
- Complete package-config file: PASS, 68 tests and 1 expected skip.
- Exact Task 16 command:
  `pnpm vitest run tests/contract/m5a-gate-runner.test.ts tests/contract/m5a-audit.test.ts tests/contract/m5a-package.contract.test.ts tests/contract/package-config.test.ts tests/contract/m2-boundaries.contract.test.ts`.
  Final result: PASS, 5 files, 237 tests passed, 1 expected skip, duration
  291.11s.
- `pnpm test:m5a`: PASS, 35 files and 729 tests; 192 loopback connections,
  zero external connections, 36 guard-ready processes.
- `pnpm test:m5a:coverage`: PASS in one complete final run, 35 files and 729
  tests; 192 loopback connections, zero external connections, 36 guard-ready
  processes.
- Dependency-injected canonical plus repeat integration: PASS and final
  `auditM5A` status `LOCAL_PASS`.
- Guarded immutable-candidate policy probe: PASS with candidate
  `52a3b3ed22774adfdd861acff46e7d5064c485d6`, pnpm `11.7.0`, action SHA
  `f40ffcd9367d9f12939873eb1018b921a783ffaa`, six setup steps, exact
  package/lock/manifest blob IDs, exact source/workflow digests, empty stderr,
  zero loopback, zero external, zero nested, and one guard-ready process.
- Guarded package-owned Electron Vite build: PASS; Main 564 modules, Preload
  112 modules, Renderer 1896 modules; zero loopback, zero external, zero
  nested, one guard-ready process. The fresh compiled-output scan returned
  `pass`.
- `pnpm typecheck`: PASS.
- `git diff --check`: PASS.
- Live Text smoke was not run; no opt-in environment was supplied and no
  external provider was contacted.

### Strict Node Environment

- `createM5ANetworkEnvironment` accepts only an absent/empty `NODE_OPTIONS`
  value or the one exact already-installed guard import used by nested
  propagation. Every other pre-existing token fails closed, including benign
  options for which no requirement was proven.
- Loader, experimental-loader, require, import, eval/print, inspect,
  inspect-brk, inspect-port, policy/module-resolution hooks, extra tokens, and
  malformed quoting are rejected before a child can start.
- Real-child regressions prove loader/preload/import markers remain absent and
  the denied inspector port remains bindable. Nested guard propagation keeps
  the exact single guard import.

### Executable-Specific Child Policy

- `spawn`, `spawnSync`, `execFile`, `execFileSync`, and `fork` materialize
  argv, known options, environment, stdio, execArgv, and execPath into frozen
  plain snapshots before validation. Getter and proxy elements are observed
  once, and the validated snapshots are the values forwarded.
- Node requires an exact absolute regular approved script or lock-owned CLI as
  argv zero. Pre-entry eval/print, inspector/listen, import/require/loader, and
  option-only invocations are denied. Post-entry arguments remain application
  arguments for the exact approved script.
- Electron accepts only the existing Playwright layout fixture tuple:
  `--inspect=0`, `--remote-debugging-port=0`, the exact tracked fixture,
  loopback origin, absolute profile directory, dimensions, and desktop cwd.
  Caller-controlled nonzero debug/listen ports and preload overrides are
  denied. This fixed ephemeral tuple is the sole Electron debug-flag exception
  needed by the existing E2E workflow.
- Native esbuild accepts only an exact lock-owned platform binary with
  `--service=<owner-version>` and its optional `--ping`. Fork retains the
  prior package-owned preload grammar and immutable effective `execArgv`
  policy. Shell mode, interpreters, PATH commands, and shims remain denied.

### Lock-Derived Package Ownership

- The root package version and importer reference select the exact lock
  package entry and snapshot. The accepted physical root is derived under
  `root/node_modules/.pnpm` using pnpm's peer-suffix filename grammar.
- The root and virtual-store lockfiles must be byte-identical. Package
  integrity, snapshot identity, manifest name/version, nearest owner, resolved
  root symlink/junction target, and every package-internal path component are
  checked.
- A normal pnpm root symlink or Windows junction is accepted only when its
  real target is the exact lock-derived physical root. Regular root shadows,
  scripts/untracked shadows, fake suffix paths, malformed peers, nearer
  malformed or symlinked manifests, unrelated nested packages, and component
  substitutions fail closed.
- Real installed Vitest and Playwright worker/preload layouts, both esbuild
  ownership contexts, and the package-owned Electron Vite build pass.
- The YAML parser used for local lock interpretation is loaded only from its
  own exact lock-derived physical package root with matching declaration,
  integrity, name, version, and resolved manifest.

### Candidate-Derived Policy

- The tracked `scripts/m5a-toolchain-policy.json` is the explicit policy source:
  pnpm `11.7.0`, lockfile `9.0`, exact action SHA, and the complete sorted
  tracked workflow set with content hashes and setup counts.
- Candidate policy reads only `git ls-tree` and exact candidate blob IDs for
  package.json, pnpm-lock.yaml, the policy manifest, and tracked workflows.
  Blob bytes are independently rehashed, per-file and aggregate bounds are
  enforced, untracked files are never enumerated, and local Git replacement
  objects are disabled.
- Workflow setup parsing is bounded and lexical, recognizes only a direct
  step-level `with.version`, and requires every raw action occurrence to be
  accounted for. Policy derivation does not load YAML or any repository
  shadow parser.
- Schema 2 policy binds candidate, package/lock/manifest blob IDs, complete
  source digest, workflow-tree digest, action SHA, pnpm version, and setup
  count into canonical, every attempt, the guarded policy probe, and its log.
- `m5a-audit` derives expected policy once from the actual repository candidate
  source and requires canonical plus all 20 attempts to match it exactly. A
  self-consistent forged SHA/version/count with rehashed logs and summaries is
  rejected even when all 21 records are rewritten.
- Ambient pnpm, PATH, npm user-agent values, `.bin` shims, untracked workflows,
  and shadow parsers do not supply policy evidence. The pinned CI value remains
  11.7.0 while local package-script pnpm 11.9.0 can run the gate without
  becoming evidence.

### Sensitive Assignment Fragments

- Unsupported computed keys now use an iterative bounded evaluator that
  preserves lexical fragment order and explicit unknown gaps across
  concatenations, templates, and parentheses.
- Ordered visible fragments are normalized only after their positions are
  retained. Short prefix/suffix pairs that can bracket Authorization or raw
  provider-response names are rejected rather than discarded by a minimum
  fragment length.
- Object/class fields and methods plus assignment-member left sides share the
  same sensitive-key decision. Budget exhaustion still fails closed and the
  real compiled desktop output passes without a false positive.

### Cancellation Minor Closure

- `ProviderFixtureServer.waitForRequests(count)` supplies a bounded,
  close-aware receipt barrier. Cancellation tests now wait for recorded
  request receipt before aborting.
- The total-deadline case uses fake timers only after request receipt and
  installs its rejection observer before advancing time. Fixture shutdown
  precedes timer restoration.
- The prior fixed-delay cancellation Minor is CLOSED this round. Both final
  complete M5A and coverage runs passed all 729 tests without retry.

### Coverage

Frozen provider-adapter thresholds remain statements 85%, branches 80%,
functions 85%, and lines 85%; none was lowered.

| Metric | Actual | Required |
| --- | ---: | ---: |
| Statements | 92.05% (776/843) | 85% |
| Branches | 86.16% (492/571) | 80% |
| Functions | 98.06% (202/206) | 85% |
| Lines | 94.58% (716/757) | 85% |

Broad aggregate: statements 85.97% (1735/2018), branches 78.83% (924/1172),
functions 91.96% (412/448), lines 88.21% (1655/1876).

### Prior Closure Self-Review

- Exact DNS callback/promise/Resolver inventories and literal
  `127.0.0.1`-only destinations remain covered.
- Handoff v2 HMACs, one-use tokens, nonempty inner/outer audits, exact record
  schemas, and zero-external summaries remain covered.
- Fresh generation replacement, serial canonical/repeat progression to
  `LOCAL_PASS`, exact 21 run IDs/directories, canonical-before-repeat ordering,
  strict interval timestamps, and repeat static symlink checks remain covered.
- Package material scanning, runtime dependency sealing, provider credential
  rejection, frozen coverage scope/thresholds, and fresh desktop output
  scanning remain covered.
- No previous Critical or Important finding is reopened by this round.

### Deferred Minors

- Force-tracked Task 16 report: REMAINS DEFERRED. This already tracked report
  is updated normally; no other SDD scratch artifact is force-added.
- Descriptor-level pathname-check-to-operation TOCTOU: REMAINS DEFERRED.
- Concurrent repeat CAS/claim: REMAINS DEFERRED. Serial public orchestration
  remains `LOCAL_PASS`.

### Files Changed

- `packages/testing/src/provider-fixture/server.ts`
- `packages/testing/test/provider-fixture.test.ts`
- `scripts/m5a-audit.mjs`
- `scripts/m5a-network-guard.mjs`
- `scripts/m5a-toolchain-policy.mjs`
- `scripts/m5a-toolchain-policy.json`
- `scripts/run-m5a-canonical.mjs`
- `scripts/verify-package.mjs`
- `tests/contract/m5a-audit.test.ts`
- `tests/contract/m5a-gate-runner.test.ts`
- `tests/contract/m5a-package.contract.test.ts`
- `tests/contract/package-config.test.ts`
- `tests/contract/provider-http.contract.test.ts`
- `.superpowers/sdd/2026-07-28-m5a-provider-core-openai-text/task-16-report.md`

### Concerns

- The clean-candidate canonical runner correctly rejects a dirty tracked
  worktree, so the pre-commit probe used an immutable temporary candidate
  commit containing this round's tracked policy sources. The final committed
  HEAD probe is reported in the handoff.
- One guarded desktop build attempt terminated in native Vite/esbuild startup
  with `SIGSEGV`; no child remained, and an immediate clean-state rerun passed
  all three bundles with zero external network. No source or configuration
  change was made between attempts.
- The existing Vite mixed static/dynamic import warning for
  `packages/media/src/planning/probe.ts` remains visible and unsuppressed.
