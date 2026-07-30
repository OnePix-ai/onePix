# Task 3 Report: Schema-2 Evidence Lifecycle, Runner Integration, Trusted CI, Cleanup, and Task 16 Gate

## Outcome

- Base commit: `71857a3`
- Verified code candidate: `0fb88317eaf71ca175bc74b60ef3cbc1e51d8324`
- Branch: `codex/m5a-evidence-gate-redesign`
- Local result: `LOCAL_PASS`
- Trusted result: `TRUSTED_EVIDENCE_BLOCKED`
- Trusted blocker: `M5A_TRUSTED_EVIDENCE_MISSING`
- Final schema-2 generation:
  `m5a-generation-3bc27d01-6036-4761-ade5-8b40b6c6d911`
- Final lifecycle state: `audited`
- Final repeat result: 20 fresh sequential PASS attempts
- External connections reported by every M5A test/coverage phase: 0

The local result is intentionally not a trusted-CI result. No matching external
GitHub Actions artifact and attestation set exists in this local checkout, so
the honest terminal state is exactly
`LOCAL_PASS / TRUSTED_EVIDENCE_BLOCKED`.

The final report is committed separately from the verified code candidate.
That report-only commit does not change production, test, workflow, or README
behavior and is not presented as a new evidence candidate.

## Commit Ledger

Task 3 consists of the following nine code/test/docs/workflow commits after
base `71857a3`:

1. `16f0453700b720cce0ac64f1b2ece9cc307ca523`
   `test: rebuild M5A local evidence gate`
   - Added schema-2 records and lifecycle, atomic storage, canonical/repeat
     integration, dual audit dimensions, trusted writer/workflow, README trust
     model, cleanup, and the principal contract tests.
2. `20f4e862d3d75ef9528e1ad2532a294784407c3a`
   `fix: allow audited FFmpeg xattr checks`
   - Allowed only the exact read-only xattr query for provisioned media
     executables and added CI FFmpeg provisioning/verification.
3. `90299b1580a8402e7d088b3abf2ddb75104abc73`
   `fix: preserve guarded execFile promises`
   - Preserved the promisified `execFile` result contract while retaining
     child-process policy enforcement.
4. `8e51e8d8a8c2daae733f8da86896e7aaacd85836`
   `fix: bound M5A media runtime commands`
   - Allowed the exact bounded FFmpeg version probe and continued denying
     arbitrary/network-bearing FFmpeg invocations.
5. `4f062798248710b904a77edae9025fd7f5f5abf9`
   `fix: keep renderer layout gate on loopback`
   - Bound the renderer-layout Vite host to `127.0.0.1`.
6. `019df354a174985a57a0532775c123a737767b97`
   `fix: share M5A candidate snapshots`
   - Made repeat consume the canonical tracked-snapshot tuple rather than
     recapturing a semantically different Git view.
7. `36f9839eff4c0d12f485f28663aab2ec4b5c5a4f`
   `fix: clean interrupted M5A repeat claims`
   - Mapped CLI SIGINT/SIGTERM to an awaited abort path so the owner releases
     its repeat claim and the generation fails closed.
8. `03f523687e1ac3055efd1d74616be6a9c79c388f`
   `fix: verify Provider Settings preload surface`
   - Updated the package smoke verifier's closed preload allowlist to include
     the existing `providers` group.
9. `0fb88317eaf71ca175bc74b60ef3cbc1e51d8324`
   `fix: validate M5A audit package manifests`
   - Reused exact build-input manifest validation in local audit, retained
     generic scanning for every other path, and added direct single-`local`
     lifecycle regression coverage.

## RED and GREEN Evidence

### Initial Task 3 RED

Exact command:

```bash
pnpm vitest run \
  tests/contract/m5a-bootstrap.test.ts \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-evidence-store.test.ts \
  tests/contract/m5a-gate-runner.test.ts \
  tests/contract/m5a-audit.test.ts \
  tests/contract/m5a-package.contract.test.ts \
  tests/contract/package-config.test.ts
```

Relevant RED output:

```text
Test Files  5 failed | 2 passed (7)
Tests       2 failed | 201 passed | 1 skipped
```

The failures covered the absent schema-2 lifecycle/store interfaces, old
single-dimension audit contract, and missing trusted workflow/writer
contracts.

### Targeted Repair Cycles

Downloaded trusted bundle:

```bash
pnpm vitest run tests/contract/m5a-audit.test.ts \
  -t "audits both dimensions from a downloaded trusted artifact bundle"
```

- RED: complete downloaded evidence was reported missing rather than PASS.
- GREEN: exact contract and package wrapper set plus verified subjects passed.

Read-only xattr policy:

```bash
pnpm vitest run tests/contract/m5a-gate-runner.test.ts \
  -t "allows only the read-only xattr query for exact provisioned media executables"
```

- RED: the guarded child policy denied the exact audited xattr query.
- GREEN: the no-argument xattr query passed; `xattr -l` remained denied.

Promisified `execFile` result:

```bash
pnpm vitest run tests/contract/m5a-gate-runner.test.ts \
  -t "preserves promisified xattr output while allowing only exact read-only queries"
```

- RED: promisified calls no longer returned the expected
  `{ stdout, stderr }` shape.
- GREEN: the native promise contract was preserved while denied commands
  still failed closed.

Bounded FFmpeg probe:

```bash
pnpm vitest run tests/contract/m5a-gate-runner.test.ts \
  -t "preserves promisified xattr output while allowing only exact read-only queries"
```

- RED: the exact provisioned `ffmpeg -version` probe was denied.
- GREEN: only the exact version probe passed; an input URL invocation remained
  denied.

Renderer loopback host:

```bash
pnpm vitest run apps/desktop/test/renderer-layout-runtime.test.ts \
  -t "uses a separately provisioned project Electron layout gate"
```

- RED: `vitest.renderer-layout.config.ts` lacked
  `host: "127.0.0.1"`.
- GREEN: 1 test passed with the explicit loopback host.

Shared repeat snapshot:

```bash
pnpm vitest run tests/contract/m5a-gate-runner.test.ts \
  -t "captures the repeat candidate with the canonical tracked snapshot tuple"
```

- RED: repeat captured a different Git tuple.
- GREEN: the observed sequence became exactly `rev-parse`, clean status with
  `--untracked-files=no`, `ls-files -s -z`, and final `rev-parse`.

Interrupted CLI cleanup:

```bash
pnpm vitest run tests/contract/m5a-gate-runner.test.ts \
  -t "turns CLI termination into awaited owner-safe repeat cleanup"
```

RED:

```text
expected "function", received "undefined"
```

GREEN:

```text
Test Files  1 passed (1)
Tests       1 passed | 64 skipped (65)
```

Closed preload surface:

```bash
pnpm vitest run tests/contract/package-config.test.ts \
  -t "accepts smoke only after the closed Preload API reports healthy isolation"
```

- RED: the existing `providers` preload group was rejected as an unexpected
  surface.
- GREEN: 1 test passed and 77 were skipped; the allowlist remains exact at six
  groups.

### Final Audit Root Causes

Exact combined RED command:

```bash
pnpm vitest run tests/contract/m5a-audit.test.ts \
  -t "marks only the candidate local generation|validates the exact build-input manifest"
```

Relevant RED output:

```text
Test Files  1 failed (1)
Tests       2 failed | 38 skipped (40)

TypeError: markGenerationAudited is not a function
AssertionError: expected "invalid" to be "pass"
```

The package regression builds a real manifest from every governed provider
source and its current SHA-256. It proves:

- valid exact metadata passes;
- malformed top-level shape fails;
- an escaping path fails;
- a tampered digest fails;
- a missing governed provider source fails;
- an extra ungoverned provider source fails;
- the same bytes at any path other than
  `main/m5a-build-inputs.json` still hit the generic forbidden-material scan.

Initial GREEN:

```bash
pnpm vitest run tests/contract/m5a-audit.test.ts \
  -t "marks only the candidate local generation|validates the exact build-input manifest"
```

```text
Test Files  1 passed (1)
Tests       2 passed | 38 skipped (40)
```

The committed lifecycle code already contained one `local` segment. To prove
the new regression catches the previously reported exact defect, a temporary
mutation inserted a second segment and this command was run:

```bash
pnpm vitest run tests/contract/m5a-audit.test.ts \
  -t "marks only the candidate local generation"
```

Mutation RED:

```text
Test Files  1 failed (1)
Tests       1 failed | 39 skipped (40)
expected "audited", received "repeat-passed"
```

After restoring the one-segment implementation, the same command passed:

```text
Test Files  1 passed (1)
Tests       1 passed | 39 skipped (40)
```

The first post-change typecheck also caught an implicit-any test fixture:

```bash
pnpm typecheck
```

```text
tests/contract/m5a-audit.test.ts(302,16): error TS7006
tests/contract/m5a-audit.test.ts(302,22): error TS7006
```

After explicitly typing the manifest inputs, typecheck passed.

## State and Record Interfaces

### Shared local identity

Every local generation, canonical, attempt, and summary record exact-parses
these keys:

```js
{
  candidate,
  command_set_sha256,
  generation_id,
  lockfile_sha256,
  safe_snapshot_id,
  safe_snapshot_sha256,
  schema_version: 2,
  toolchain_policy_sha256,
  trust_scope: "local-controlled-checkout-v1",
}
```

Unknown and missing keys fail. Candidate, snapshot, lockfile, command-set,
toolchain-policy, generation, schema, and trust-scope values are immutable
across the generation.

### Generation lifecycle

```text
claimed -> canonical-running | failed
canonical-running -> canonical-passed | failed
canonical-passed -> repeat-running | failed
repeat-running -> repeat-passed | failed
repeat-passed -> audited | failed
audited -> terminal
failed -> terminal
```

`transitionM5AGeneration()` exact-compares the current stored generation with
the caller's expected record, validates the transition and immutable identity,
then writes atomically. It cannot skip states or overwrite another generation.

### Run and summary records

- Canonical and attempts each contain exactly seven command records and seven
  path/hash bindings in the frozen canonical order.
- Every command is PASS-only, exit code 0, and records exactly zero external
  connections.
- Attempt records add `repeatAttempt` in the closed range 1 through 20.
- Repeat summary contains exactly 20 ordered, unique PASS attempt summaries and
  binds the exact attempt set hash.
- Schema-1, dirty, stale, duplicate, partial, cross-generation,
  cross-candidate, and cross-snapshot records are rejected.

### Trusted wrapper record

The exact trusted record contains:

```text
candidate, created_at, job, lane, platform, repository, run_attempt, run_id,
runtime_target, schema_version, status, subject_path, subject_sha256,
trust_scope, workflow_ref
```

Its trust scope is `github-actions-attested-v1`. Contract wrappers require
Darwin x64 and no runtime target. Package wrappers require one exact current
runtime target from `darwin-x64`, `darwin-arm64`, or `win32-x64`. Run ID and
attempt must be positive decimal strings. The writer checks clean HEAD against
`ONEPIX_EVIDENCE_CANDIDATE`, hashes the bounded regular subject, writes only
the closed record, and does not serialize ambient environment.

### Atomic store

Public interfaces:

- `createM5AEvidenceStore(root, dependencies)`
- `writeM5AEvidenceAtomic(store, relativePath, value)`
- `readM5AEvidenceRecord(store, relativePath, parser)`
- `transitionM5AGeneration(store, expected, next)`
- `resetM5AEvidenceRoot(root)`

The store contains paths below an absolute candidate-local root, rejects
symlinks/non-regular targets, bounds file count and bytes, writes a
same-directory `wx` temporary file at mode `0600`, syncs and closes it,
rechecks root/parent/target/temp identities, renames atomically, and removes
only its own unchanged temporary file on failure.

### Audit result

```js
{
  blockers: ["M5A_TRUSTED_EVIDENCE_MISSING"],
  local_status: "LOCAL_PASS",
  trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
}
```

Default local audit exits zero for `LOCAL_PASS` even when trusted evidence is
absent. `--require-trusted` requires both dimensions. A local failure can never
produce trusted PASS.

## Implementation and Files Changed

The complete `71857a3..0fb8831` diff changes 24 paths with 5,133 insertions and
2,801 deletions:

- Workflow/docs:
  `.github/workflows/desktop-build.yml`, `README.md`
- Schema/store/tooling:
  `scripts/m5a/evidence-schema.mjs`,
  `scripts/m5a/evidence-store.mjs`,
  `scripts/m5a/candidate-toolchain.mjs`,
  `scripts/m5a/git-snapshot.mjs`,
  `scripts/m5a/network-policy.mjs`,
  `scripts/m5a-toolchain-policy.mjs`,
  `scripts/m5a-toolchain-policy.json`
- Runners/audit/package/trusted writer:
  `scripts/run-m5a-tests.mjs`,
  `scripts/run-m5a-coverage.mjs`,
  `scripts/run-m5a-canonical.mjs`,
  `scripts/run-m5a-repeat.mjs`,
  `scripts/m5a-audit.mjs`,
  `scripts/verify-package.mjs`,
  `scripts/write-m5a-trusted-record.mjs`
- Contracts:
  `tests/contract/m5a-evidence-store.test.ts`,
  `tests/contract/m5a-gate-runner.test.ts`,
  `tests/contract/m5a-audit.test.ts`,
  `tests/contract/m5a-package.contract.test.ts`,
  `tests/contract/package-config.test.ts`
- Renderer gate configuration/contract:
  `vitest.renderer-layout.config.ts`,
  `apps/desktop/test/renderer-layout-runtime.test.ts`
- Index-only removal:
  `.superpowers/sdd/2026-07-28-m5a-provider-core-openai-text/task-16-report.md`

No Provider Settings UI source, provider runtime contract, credential IPC,
Agent boundary, or flat editor workflow was changed.

`scripts/m5a-network-guard.mjs` remains a five-line preload/export facade.
`scripts/m5a-toolchain-policy.mjs` is a 24-line CLI/export facade over focused
candidate-toolchain, semantic-policy, and installed-tooling modules. No old
monolithic duplication was restored.

## Trusted Workflow

- `m5a-contract` runs on macOS x64 with only `contents: read`,
  `id-token: write`, and `attestations: write`.
- It installs with the frozen lockfile, provisions/verifies Darwin x64 FFmpeg,
  runs canonical and repeat, writes the exact contract wrapper, attests the
  wrapper and repeat summary, and uploads
  `onepix-m5a-contract-${run_id}-${run_attempt}`.
- Every package lane verifies its exact package, emits a machine-readable scan,
  writes the exact runtime-target wrapper, attests wrapper/scan/package
  subject, and uploads
  `onepix-m5a-package-${runtime_target}-${run_id}-${run_attempt}`.
- `m5a-audit` uses only `actions: read`, `attestations: read`, and
  `contents: read`, downloads only all four exact current-attempt names, and
  runs `pnpm m5a:audit -- --trusted trusted-evidence --require-trusted`.
- `GH_TOKEN` is scoped only to the audit step.
- All workflow Actions remain pinned to reviewed full commit SHAs. Semantic
  YAML tests reject movable tags and cross-attempt collector patterns.

## Removed Test and Trust Ruling

Exactly one test was removed:

```text
never accepts skipped, missing-secret, or prompt-bearing smoke as trusted evidence
```

Ruling: the test encoded the obsolete premise that a local/live provider smoke
record could become trusted evidence. Under the approved dual trust model,
local trust can produce only `LOCAL_PASS`. Trusted PASS is a separate
same-candidate, exact-run, exact-attempt GitHub wrapper plus subject-attestation
state. Therefore:

- live smoke is never a trusted lane;
- skipped, missing-secret, prompt-bearing, output-bearing, cancelled, partial,
  stale, cross-attempt, or unattested inputs remain blocked by the trusted
  wrapper/set/attestation contracts;
- removing the old smoke validator test does not turn any local record into
  trusted evidence.

No active same-user resistance test was removed. Active same-user resistance
is explicitly outside the local trust claim and is not silently represented as
provided.

## Interrupted Repeat Cleanup Evidence

The originally interrupted repeat exposed a real CLI ownership bug. Initial
public/evidence probe:

```json
{
  "candidate": "019df354a174985a57a0532775c123a737767b97",
  "generationId": "m5a-generation-efec2155-3edf-4d23-90b8-d97a263939ad",
  "generationStatus": "repeat-running",
  "localValidation": "invalid",
  "repeatClaimProbe": "rejected:M5A repeat generation is already claimed"
}
```

The interrupted generation could not contribute PASS because local validation
was `invalid`, the lifecycle never reached `repeat-passed`, and no valid
20-attempt summary existed.

After the signal-path TDD fix, cleanup was performed only through
`resetM5AEvidenceRoot()`, `acquireM5ARepeatClaim()`, and owner release:

```json
{
  "candidate": "019df354a174985a57a0532775c123a737767b97",
  "interruptedGenerationId": "m5a-generation-efec2155-3edf-4d23-90b8-d97a263939ad",
  "interruptedGenerationStatus": "repeat-running",
  "interruptedLocalValidation": "invalid",
  "cleanupInterface": "resetM5AEvidenceRoot",
  "postCleanupClaimProbe1": "acquired-and-owner-released",
  "postCleanupClaimProbe2": "acquired-and-owner-released",
  "finalLifecycleRoot": "reset-empty"
}
```

The final candidate repeat postcondition was also checked only through exported
evidence/claim interfaces:

```json
{
  "candidate": "0fb88317eaf71ca175bc74b60ef3cbc1e51d8324",
  "generationId": "m5a-generation-3bc27d01-6036-4761-ade5-8b40b6c6d911",
  "generationStatus": "repeat-passed",
  "summaryStatus": "PASS",
  "attempts": 20,
  "allAttemptsPass": true,
  "repeatClaimPostcondition": "acquired-and-owner-released"
}
```

After audit, the public evidence store reported the same generation as
`audited`.

## Focused Final Verification

Exact command:

```bash
pnpm vitest run \
  tests/contract/m5a-bootstrap.test.ts \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-evidence-store.test.ts \
  tests/contract/m5a-gate-runner.test.ts \
  tests/contract/m5a-audit.test.ts \
  tests/contract/m5a-package.contract.test.ts \
  tests/contract/package-config.test.ts \
  packages/testing/test/provider-fixture.test.ts \
  tests/contract/provider-http.contract.test.ts
```

Final result:

```text
Test Files  9 passed (9)
Tests       391 passed | 1 skipped (392)
Duration    299.06s
```

```bash
pnpm typecheck
```

```text
$ tsc -p tsconfig.json --noEmit --pretty false
exit 0
```

```bash
git diff --check
```

Result: exit 0, no output.

An earlier 10-file focused run including
`apps/desktop/test/renderer-layout-runtime.test.ts`, after the signal and
preload repairs but before the two final audit tests, also passed:

```text
Test Files  10 passed (10)
Tests       390 passed | 1 skipped (391)
```

## Full Final Verification on `0fb8831`

All commands below were run serially on committed candidate
`0fb88317eaf71ca175bc74b60ef3cbc1e51d8324`.

### 1. Standalone M5A tests

```bash
pnpm test:m5a
```

```text
Test Files  35 passed (35)
Tests       734 passed (734)
M5A loopback connections: 198
M5A external connections: 0
M5A guard ready processes: 36
```

### 2. Standalone M5A coverage

```bash
pnpm test:m5a:coverage
```

```text
Test Files  35 passed (35)
Tests       734 passed (734)
Statements : 85.99% (1737/2020)
Branches   : 78.83% (924/1172)
Functions  : 91.98% (413/449)
Lines      : 88.23% (1657/1878)
M5A coverage loopback connections: 198
M5A coverage external connections: 0
M5A coverage guard ready processes: 36
```

The configured adapter thresholds passed. Relevant governed adapter groups
included core at 94.30% statements/89.30% branches, HTTP at 91.30%/100%,
internal at 88.88%/88.46%, and OpenAI-compatible at 92.34%/87.34%.

### 3. Canonical

```bash
pnpm test:m5a:canonical
```

Result: exit 0 in the exact seven-command order:

1. M5A tests: 35 files, 734 tests, 198 loopback, 0 external, 36 ready.
2. Coverage: same 734 tests and coverage values above, 0 external.
3. Standard provider: 1/1 passed.
4. Renderer: 23/23 passed.
5. Renderer layout: 8/8 passed.
6. Desktop production build: passed.
7. Provider Settings Electron E2E: 1/1 passed.

### 4. Twenty fresh repeat attempts

```bash
pnpm test:m5a:repeat
```

Result: exit 0 after one uninterrupted process completed all 20 fresh
sequential attempts. Every attempt ran the same seven commands, every attempt
passed, and every M5A test/coverage phase reported 198 loopback and 0 external
connections. Public parsing and claim acquisition confirmed exactly 20 PASS
attempts, lifecycle `repeat-passed`, and no leaked active claim.

### 5. Standalone build

```bash
pnpm --filter @onepix/desktop build
```

Result: exit 0. Main, preload, and renderer bundles built. The existing Vite
notice about one module being both dynamically and statically imported was
non-failing.

### 6. Current-platform package

```bash
pnpm package:current
```

Result: exit 0. Darwin x64 unpacked package produced under `release/mac`.
Expected local notices: package author and custom icon are absent, and local
macOS signing is explicitly disabled.

### 7. Package verifier

```bash
node scripts/verify-package.mjs release
```

```text
Verified 1 app.asar archive(s) under .../release.
```

### 8. Smoke verifier

```bash
node scripts/verify-package.mjs --smoke release
```

```text
Verified 1 app.asar archive(s) under .../release.
Native unpacked-app smoke passed for .../release/mac/onePix.app/Contents/MacOS/onePix.
```

### 9. Local audit

```bash
pnpm m5a:audit
```

Result: exit 0.

```json
{
  "candidate": "0fb88317eaf71ca175bc74b60ef3cbc1e51d8324",
  "local": "pass",
  "packageScan": "pass",
  "trusted": "missing",
  "blockers": [
    "M5A_TRUSTED_EVIDENCE_MISSING"
  ],
  "local_status": "LOCAL_PASS",
  "trusted_evidence_status": "TRUSTED_EVIDENCE_BLOCKED"
}
```

## Superseded Full-Verification Findings

These failures were not skipped or hidden:

- Candidate `36f9839` completed canonical and all 20 repeat attempts, but
  standalone package smoke rejected the existing `providers` preload group.
  Commit `03f5236` added the closed-surface regression and exact allowlist
  repair.
- Candidate `03f5236` completed canonical, all 20 repeat attempts, build,
  package, package verification, and smoke. Its first local audit returned
  `packageScan: invalid`, `LOCAL_FAILED / TRUSTED_EVIDENCE_BLOCKED`.
  Diagnosis showed the generic source-text scan was incorrectly applied to
  `main/m5a-build-inputs.json`, whose governed source paths intentionally name
  test-seam files. The same review also required explicit protection of the
  one-segment audited path.
- Commit `0fb8831` added the strict regressions and repair. No evidence from
  either superseded candidate was reused after production code changed.

## Provider Settings Verification

Exact standalone commands:

```bash
pnpm playwright test tests/e2e/provider-settings.electron.spec.ts
```

```text
1 passed
```

```bash
pnpm vitest run apps/desktop/test/renderer-app.test.tsx
```

```text
Test Files  1 passed (1)
Tests       23 passed (23)
```

```bash
pnpm vitest run --config vitest.renderer-layout.config.ts
```

```text
Test Files  1 passed (1)
Tests       8 passed (8)
```

Required screenshots inspected at original detail:

- `test-results/playwright/e2e-provider-settings.elec-81a29-without-exposing-its-secret/provider-settings-1280x800.png`
  - viewport width 1280; full-page pixels 1280x1558.
- `test-results/playwright/e2e-provider-settings.elec-81a29-without-exposing-its-secret/provider-settings-390x844.png`
  - viewport width 390; full-page pixels 390x2166.

Visual findings on both:

- one flat inline OpenAI-compatible Text provider editor;
- Test Connection and Save Provider actions are adjacent;
- no nested dialog, modal, or secondary window;
- no clipping or horizontal overflow;
- long model text wraps inside its field;
- API key area shows no secret value or secret echo;
- successful connection status is visible without exposing credentials.

## Scratch Report and Worktree Hygiene

The old scratch report is absent from the Git index:

```bash
git ls-files .superpowers/sdd/2026-07-28-m5a-provider-core-openai-text/task-16-report.md
```

Result: no output.

The ignored local copy remains present:

```text
ignored-local-report-present
```

`git check-ignore -v` identifies `.gitignore:22:.superpowers/`.

Before this report was added, final status was exactly:

```text
?? .cache
```

The unrelated untracked `.cache` symlink was never staged, removed, rewritten,
or included in an evidence snapshot.

## Self-Review

- Reviewed all nine commits and the full `71857a3..0fb8831` diff.
- `git diff --check 71857a3..0fb8831` returned no output.
- Confirmed schema parsers use exact keys, bounded collections/strings, and
  immutable shared identity.
- Confirmed PASS summaries cannot be fabricated after command failure and
  failed generations are terminal.
- Confirmed repeat claim release remains owner-token and identity checked.
- Confirmed CLI abort waits for cleanup and removes its signal listeners.
- Confirmed package manifest handling is not a path-only exemption:
  validation runs first and malformed/tampered/wrong-path inputs fail.
- Confirmed audited transition targets exactly
  `test-results/m5a/<candidate>/local/generation.json`; the regression fails
  under an explicit `local/local` mutation.
- Confirmed local audit package validation receives the resolved candidate
  repository root.
- Confirmed trusted records cannot be synthesized from local records and every
  subject is attestation verified against candidate, repository, workflow, and
  digest.
- Confirmed workflow permissions are lane-minimal, Actions are full-SHA
  pinned, and artifact names include exact current `run_id` and `run_attempt`.
- Confirmed canonical public commands, seven-command order, 20-attempt count,
  package policy, and flat Provider Settings UI are preserved.
- Confirmed no Task 1, Task 2, or approved Task 2B regression was weakened.
- Confirmed controller-owned independent Task 16 reviewer dispatch is not
  represented as completed here.

## Concerns and Explicit Boundaries

1. Genuine matching trusted GitHub Actions artifacts and attestations cannot
   be produced locally. This is why the trusted dimension remains blocked.
2. Active same-user resistance is outside
   `local-controlled-checkout-v1`; local PASS does not claim protection from
   an actively malicious same-user process.
3. Local Darwin packaging is intentionally unsigned and uses the default icon;
   these are existing local packaging notices, not M5A verification failures.
4. Vite reports an existing dynamic/static import chunking warning for the
   media probe module; builds and all gates pass.
5. The final report-only commit advances branch HEAD beyond the evidence-bound
   code candidate. All PASS evidence and audit claims in this report remain
   explicitly bound to `0fb88317eaf71ca175bc74b60ef3cbc1e51d8324`.

## Task 3 Fix Round 1/5 (2026-07-31)

This round re-read the Task 3 brief and this report, then addressed only the
four open Critical/Important review findings. The deferred Minor concerning
expected build/package diagnostics was intentionally not changed.

Code/test commit:

```text
45ecab07ae50d58e52b97cd7e6db2d129c6425d0 fix: harden M5A evidence lifecycle bounds
```

### Finding 1: atomic generation compare-and-transition

The regression pauses transition A after it has read `repeat-passed`, starts
transition B against the same expected record, and requires B to lose without
removing A's lock. It then proves A publishes `audited`, the lock is removed,
and `failed` never contributes the stale state that A could overwrite.

RED:

```bash
pnpm vitest run tests/contract/m5a-evidence-store.test.ts -t "holds one owner-safe lock across generation compare and transition"
```

```text
Test Files  1 failed (1)
Tests       1 failed | 27 skipped (28)
AssertionError: expected 'fulfilled' to be 'rejected'
Expected: "rejected"
Received: "fulfilled"
```

Production correction:

- `createM5AEvidenceStore()` now exposes
  `withGenerationTransitionLock(operation)`.
- The lock is an exclusive `wx`, mode `0600`
  `.generation-transition.lock` in the exact local evidence root.
- Acquisition verifies the captured root identity; lock cleanup compares the
  exact lock inode before unlinking, so a losing contender cannot remove the
  owner's lock.
- `transitionM5AGeneration()` acquires the lock before reading
  `generation.json` and holds it through expected-record comparison,
  transition validation, atomic rename, and post-publish identity checking.

GREEN:

```bash
pnpm vitest run tests/contract/m5a-evidence-store.test.ts -t "holds one owner-safe lock across generation compare and transition"
```

```text
Test Files  1 passed (1)
Tests       1 passed | 27 skipped (28)
```

The final test additionally observes the exact owner lock after B loses and
confirms `ENOENT` only after A completes.

### Finding 2: destructive reset ancestry

The parameterized regression covers both reviewed static attacks:

1. `test-results` is a symlink to a separate outside root.
2. `test-results/m5a/<candidate>` is a symlink to a separate outside root.

Each outside local directory contains `keep.txt`.

RED:

```bash
pnpm vitest run tests/contract/m5a-gate-runner.test.ts -t "rejects a statically symlinked canonical"
```

```text
Test Files  1 failed (1)
Tests       2 failed | 65 skipped (67)
AssertionError: promise resolved ... instead of rejecting
```

Both vulnerable fixtures completed a canonical PASS through the symlink
instead of rejecting before reset.

Production correction:

- `runM5ACanonical()` resolves the selected evidence root with `realpath()`
  before deriving candidate-local paths.
- `resetM5AEvidenceRoot(root, trustedRoot)` now requires the trusted real
  evidence root and rejects escape, a symlink, or a non-directory at every
  existing component from that root through the reset target.
- Component validation completes before either recursive `rm` or recursive
  `mkdir`.
- The compatibility `resetEvidenceGeneration()` entry point applies the same
  real-root and containment contract.
- Active same-user mutation after validation remains outside the documented
  local trust claim; the reviewed static malformed-path attack is denied.

GREEN:

```bash
pnpm vitest run tests/contract/m5a-gate-runner.test.ts -t "rejects a statically symlinked canonical"
```

```text
Test Files  1 passed (1)
Tests       2 passed | 65 skipped (67)
```

Both outside sentinels remained exactly `keep\n`.

### Finding 3: bounded traversal before descent

The first RED established that empty directories were not counted and deep
empty trees completed:

```bash
pnpm vitest run tests/contract/m5a-evidence-store.test.ts tests/contract/m5a-audit.test.ts -t "counts empty directories|deeper than 64|bounds evidence traversal"
```

```text
Test Files  2 failed (2)
Tests       4 failed | 68 skipped (72)
audit: TypeError: collectM5AEvidenceTree is not a function
store entry case: promise resolved "[]" instead of rejecting
store depth case: promise resolved "[]" instead of rejecting
```

The existing audit collector was then exported without changing its behavior,
and the 513th sorted directory in both entry fixtures was given a nested
symlink. This makes pre-descent ordering directly observable. Sharpened RED:

```bash
pnpm vitest run tests/contract/m5a-evidence-store.test.ts tests/contract/m5a-audit.test.ts -t "counts empty directories|deeper than 64|bounds evidence traversal"
```

```text
Test Files  2 failed (2)
Tests       4 failed | 68 skipped (72)
audit entry case:
  Expected: "M5A evidence set exceeds bounds"
  Received: "M5A evidence cannot contain symbolic links"
audit depth case: promise resolved a 65-directory tree instead of rejecting
store entry case:
  Expected: "M5A evidence set exceeds bounds"
  Received: "M5A evidence path cannot contain symbolic links"
store depth case: promise resolved "[]" instead of rejecting
```

Production correction:

- The shared explicit depth ceiling is
  `M5A_EVIDENCE_MAXIMUM_DEPTH = 64`.
- Store traversal counts every file or directory against the existing
  512-entry ceiling before inspecting a child directory.
- Audit traversal records and checks each directory before recursion.
- Store reset traversal retains its pre-descent entry count and now applies
  the same depth ceiling.
- Total byte and per-file byte limits are unchanged.

GREEN:

```bash
pnpm vitest run tests/contract/m5a-evidence-store.test.ts tests/contract/m5a-audit.test.ts -t "counts empty directories|deeper than 64|bounds evidence traversal"
```

```text
Test Files  2 passed (2)
Tests       4 passed | 68 skipped (72)
```

### Finding 4: bounded schema strings

The fixtures remain regex-valid, exact-key valid, and hash-consistent at
max-plus-one. RED:

```bash
pnpm vitest run tests/contract/m5a-evidence-store.test.ts -t "bounds policy and run versions|bounds repeat-summary run ids|bounds trusted repositories"
```

```text
Test Files  1 failed (1)
Tests       3 failed | 30 skipped (33)
policy/run version: expected max-plus-one rejection; record was accepted
repeat-summary runId: expected max-plus-one rejection; record was accepted
trusted repository: expected max-plus-one rejection; record was accepted
```

Production correction uses `boundedString()` before each affected regex:

```text
candidate / action / blob SHA: 40
generation_id: 51
SHA-256: 64
safe_snapshot_id: 82
version: 64
local runId: 96
decimal run_id / run_attempt: 20
trusted repository: 256
trusted workflow_ref: 512
```

Existing timestamps, paths, args, executable/job/platform fields, and
canonical JSON keys retain their prior explicit bounds. Literal schema kinds,
statuses, lanes, targets, and trust scopes remain exact-value checks.

The first GREEN attempt correctly rejected the 65-byte policy fixture at the
run-record check, while the test expected the policy-specific diagnostic. The
fixture was corrected to keep the run pnpm version valid while independently
oversizing the policy pnpm version:

```text
Test Files  1 failed (1)
Tests       1 failed | 2 passed | 30 skipped (33)
Expected: "M5A toolchain policy evidence is invalid"
Received: "M5A canonical evidence record is invalid"
```

Final GREEN, including exact-max acceptance at version 64, runId 96,
repository 256, and workflow ref 512:

```bash
pnpm vitest run tests/contract/m5a-evidence-store.test.ts -t "bounds policy and run versions|bounds repeat-summary run ids|bounds trusted repositories"
```

```text
Test Files  1 passed (1)
Tests       3 passed | 30 skipped (33)
```

### Focused verification

Complete amended-code contract suite:

```bash
pnpm vitest run tests/contract/m5a-evidence-store.test.ts tests/contract/m5a-audit.test.ts tests/contract/m5a-gate-runner.test.ts
```

```text
Test Files  3 passed (3)
Tests       142 passed (142)
```

The complete suite was rerun after self-review adjustments with the same
`3 passed / 142 passed` result. After adding the final explicit owner-lock
cleanup assertions:

```bash
pnpm vitest run tests/contract/m5a-evidence-store.test.ts
```

```text
Test Files  1 passed (1)
Tests       33 passed (33)
```

Static verification:

```bash
pnpm typecheck
```

```text
$ tsc -p tsconfig.json --noEmit --pretty false
```

This passed on every final rerun.

```bash
git diff --check
git diff --cached --check
```

Both commands returned no output.

### Files changed in fix commit

```text
scripts/m5a-audit.mjs
scripts/m5a/evidence-schema.mjs
scripts/m5a/evidence-store.mjs
scripts/run-m5a-canonical.mjs
tests/contract/m5a-audit.test.ts
tests/contract/m5a-evidence-store.test.ts
tests/contract/m5a-gate-runner.test.ts
```

No public command name, seven-command order, 20-attempt count, local/trusted
separation, package behavior, Provider Settings UI, Task 1/2/2B regression,
workflow, README, or deferred diagnostic behavior changed in this round.

### Fix-round self-review and concerns

- Re-read the complete production/test diff after GREEN and corrected one
  indentation issue plus an exact-512 workflow acceptance assertion.
- Confirmed the transition lock coordinates separate store instances through
  one filesystem path, is acquired before the generation read, survives a
  losing contender, and is removed only by its inode owner.
- Confirmed static symlink ancestry is checked before any destructive or
  recursive filesystem operation.
- Confirmed the 513th-directory tests would encounter a nested symlink if
  either implementation descended before enforcing the entry budget.
- Confirmed every newly bounded regex checks string length before invoking the
  regex, and policy hashing occurs only after policy string validation.
- No Critical/Important concern remains in the requested four-finding scope.
- Full canonical/repeat/package/UI verification was not rerun in this focused
  review round; the user requested targeted GREEN and focused amended-code
  tests. The earlier full Task 3 evidence remains tied to its documented older
  candidate and is not claimed for commit `45ecab0`.
- `git status --short` immediately after the fix commit contained only the
  unrelated untracked `.cache` symlink. It was neither touched nor staged.
