# M5E Evidence And Release Candidate Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Seal M5 with one deduplicated offline final-candidate gate, exact Fixture and coverage evidence, and one attested DashScope media release-candidate smoke.

**Architecture:** M5E keeps local and trusted evidence in separate roots but parses both through strict candidate-bound schemas. The local runner reuses M5A process isolation and hardened M5B-M5D execution primitives; the trusted lane exercises the production DashScope Video, output download, and FFmpeg decode path exactly once, then the final audit combines that evidence with the existing three package-target attestations.

**Tech Stack:** TypeScript 7, Node.js 24, ESM, Vitest 4 with V8 coverage, Zod 4 production contracts, Electron 43, Playwright 1.61, FFmpeg/ffprobe 8.0.1, pnpm 11, GitHub Actions attestations, and `gh` attestation verification.

## Global Constraints

- Local phases perform zero external connections and zero paid operations; only the explicitly dispatched RC media lane may use either.
- The real lane is fixed to `dashscope`, `dashscope-media@1.0.0`, `wan2.7-t2v-2026-06-12@2026-06-12`, and `dashscope-video-text`.
- The real request uses a constant non-sensitive prompt, duration `2`, resolution `720P`, and exactly one non-idempotent submission attempt.
- No origin, result origin, model, protocol, proxy, or credential placement comes from workflow input or a general environment variable.
- Evidence contains no prompt, credential, authorization header, request/response body, Provider task/request id, URL, signed query, path, filename, or generated media.
- Trusted terminal statuses remain exactly `PASSED`, `FAILED`, `SKIPPED`, and `BUDGET_BLOCKED`; only `PASSED` can complete M5.
- Local evidence older than 24 hours, future-dated evidence, wrong-SHA evidence, extra files, symlinks, hard-link aliases, and contradictory records fail closed.
- Aggregate `packages/provider-adapters/src/**/*.ts` coverage, excluding only reviewed barrel/type-only files, must reach at least 85% lines and 80% branches.
- The supported package targets remain exactly `darwin-x64`, `darwin-arm64`, and `win32-x64`; M5E adds no Linux package target.
- `pnpm-workspace.yaml` `allowBuilds` remains exactly `electron`, `esbuild`, and `electron-winstaller`.
- M5E adds no Renderer route, modal, wizard, nested panel, or secondary window.
- No implementation task runs `git push`, workflow dispatch, or GitHub Actions. Remote work starts only after the complete clean local gate passes.
- Use red-green-refactor cycles, focused verification, and one intentional commit per task.

---

## File Map

### Evidence And Audit

- `scripts/m5e/local-evidence.mjs`: exact local identity, phase, coverage, Fixture matrix, repeat, gate, and audit records.
- `scripts/m5e/media-evidence.mjs`: exact safe media subject, phase statuses, output metadata, and GitHub wrapper records.
- `scripts/m5e/fixture-matrix.mjs`: committed semantic matrix and exact Vitest report accounting.
- `scripts/m5e/redaction.mjs`: bounded byte-level rejection scan for trusted evidence.
- `scripts/m5e-audit.runtime.mjs`: exact local/trusted trees, freshness, digest chain, M5A trusted package reuse, attestation verification, and final status.
- `scripts/m5e-audit.mjs`: guarded CLI wrapper.
- `scripts/write-m5e-trusted-record.mjs`: deterministic GitHub provenance wrapper writer.

### Local Runners

- `scripts/run-m5e-check.runtime.mjs`: one pre-guard typecheck/full-test preflight with a machine report.
- `scripts/run-m5e-tests.runtime.mjs`: phase execution, evidence store, final gate, Fixture validation, coverage, repeat, E2E, build, package, smoke, and scans.
- `scripts/run-m5e-tests.mjs`, `scripts/run-m5e-coverage.mjs`, `scripts/run-m5e-repeat.mjs`, and `scripts/run-m5e-gate.mjs`: public M5A-root-guard entry points.
- `vitest.m5e-coverage.config.ts`: all Provider Adapter production sources and complete Provider tests.

### Media RC Harness

- `tests/smoke/m5e-media-rc.ts`: safe phase state machine, budget/credential behavior, and evidence subject creation.
- `tests/smoke/m5e-dashscope-runtime.ts`: fixed production DashScope Registry, transport, task binding, output retriever, materializer, and FFmpeg composition.
- `tests/smoke/m5e-media-rc.smoke.spec.ts`: one opt-in trusted entry point and offline skip behavior.
- `tests/contract/m5e-media-rc.test.ts`: Fixture-backed success/failure/cleanup proof without external I/O.

### Contracts, Documentation, And CI

- `tests/contract/m5e-local-evidence.test.ts`, `m5e-media-evidence.test.ts`, `m5e-fixture-matrix.test.ts`, `m5e-audit.test.ts`, `m5e-gate.test.ts`, and `m5e-production-boundaries.test.ts`: strict RED/GREEN contracts.
- `package.json`: M5E local commands only.
- `.github/workflows/desktop-build.yml`: final-dispatch-only M5E local, media, and audit jobs reusing the existing package matrix.
- `tests/contract/package-config.test.ts`: exact workflow trigger, permissions, needs, secret, attestation, and artifact assertions.
- `README.md`, `docs/migration/m5e-completion-audit.md`, `docs/superpowers/plans/2026-07-11-electron-typescript-migration-program.md`, and `.superpowers/sdd/progress.md`: honest local/trusted completion state.

---

### Task 1: Define Strict Local Evidence Records

**Files:**
- Create: `scripts/m5e/local-evidence.mjs`
- Create: `tests/contract/m5e-local-evidence.test.ts`

**Interfaces:**
- Produces: `M5E_LOCAL_SCHEMA_VERSION`, `M5E_GATE_PHASES`, `M5E_REPEAT_ATTEMPTS`, `sameM5EIdentity()`, strict parse/create functions for every local record, and a canonical digest chain.
- Consumes: M5A candidate, timestamp, trust-scope, canonical JSON, and SHA-256 helpers.

- [x] **Step 1: Write failing exact-schema tests**

Assert the ordered phase contract and reject omitted, extra, reordered, wrong-candidate, nonzero-network, below-threshold, stale-shape, or unknown-key records:

```ts
expect(M5E_GATE_PHASES).toEqual([
  "check",
  "provider-compatibility",
  "provider-contracts",
  "fixture-matrix",
  "coverage",
  "repeat",
  "e2e",
  "desktop-build",
  "package-verification",
  "native-smoke",
  "production-scan",
]);
expect(() => parseM5ECoverageRecord({ ...coverage, branches: 79.99 })).toThrow();
expect(() => parseM5EPhaseRecord({ ...phase, external_connections: 1 })).toThrow();
expect(() => parseM5EGateRecord({ ...gate, phases: gate.phases.slice(1) })).toThrow();
```

- [x] **Step 2: Run the focused test and confirm RED**

Run:

```bash
pnpm vitest run tests/contract/m5e-local-evidence.test.ts
```

Expected: FAIL because `scripts/m5e/local-evidence.mjs` does not exist.

- [x] **Step 3: Implement exact local parsers and constructors**

Use exact own-key checks and immutable copies. Keep the audit outside the eleven hashed execution phases:

```js
export const M5E_LOCAL_SCHEMA_VERSION = 1;
export const M5E_REPEAT_ATTEMPTS = 20;
export const M5E_GATE_PHASES = Object.freeze([
  "check", "provider-compatibility", "provider-contracts",
  "fixture-matrix", "coverage", "repeat", "e2e", "desktop-build",
  "package-verification", "native-smoke", "production-scan",
]);

export function parseM5ECoverageRecord(value) {
  if (!exactKeys(value, COVERAGE_KEYS) || value.lines < 85 ||
      value.branches < 80 || value.external_connections !== 0 ||
      value.paid_operations !== 0 || value.status !== "PASS") {
    throw new TypeError("M5E coverage evidence is invalid");
  }
  return recursivelyFreeze(value);
}
```

Define audit fields `gate_path`, `gate_sha256`, `local_status`, and `trusted_evidence_status`; require `LOCAL_PASS` plus `TRUSTED_EVIDENCE_BLOCKED` for the local-only record.

- [x] **Step 4: Prove hostile values and digest binding**

Add table tests for proxies, getters, arrays, NaN, unsafe integers, duplicate JSON keys through `parseJsonExact`, future phase times, a phase outside gate bounds, and changed generation/safe-snapshot identity.

- [x] **Step 5: Run focused tests and commit**

```bash
pnpm vitest run tests/contract/m5e-local-evidence.test.ts
pnpm typecheck
git add scripts/m5e/local-evidence.mjs tests/contract/m5e-local-evidence.test.ts docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "test: define strict m5e local evidence"
```

---

### Task 2: Define Safe Media And Trusted Wrapper Evidence

**Files:**
- Create: `scripts/m5e/media-evidence.mjs`
- Create: `tests/contract/m5e-media-evidence.test.ts`

**Interfaces:**
- Produces: `M5E_MEDIA_PHASES`, `M5E_MEDIA_TERMINAL_STATUSES`, `parseM5EMediaSubject()`, `createM5EMediaSubject()`, and `parseM5ETrustedWrapper()`.
- Preserves: one Provider-neutral envelope with fixed M5 DashScope identity in the RC subject.

- [x] **Step 1: Write RED tests for phase and terminal semantics**

```ts
expect(M5E_MEDIA_PHASES).toEqual([
  "preflight", "authentication", "submission", "polling",
  "download", "decode", "cleanup",
]);
expect(parseM5EMediaSubject(passed).terminal_status).toBe("PASSED");
for (const terminal_status of ["FAILED", "SKIPPED", "BUDGET_BLOCKED"]) {
  expect(parseM5EMediaSubject({ ...blocked, terminal_status }).terminal_status)
    .toBe(terminal_status);
}
expect(() => parseM5EMediaSubject({ ...passed, provider_id: "kling" })).toThrow();
```

Require `authentication` and `submission` both `PASSED` only after the accepted authenticated request. Budget-blocked and missing-credential subjects have `preflight: PASSED`, later work `NOT_RUN`, zero paid operations, and zero external requests.

- [x] **Step 2: Run and confirm missing-module failure**

```bash
pnpm vitest run tests/contract/m5e-media-evidence.test.ts
```

- [x] **Step 3: Implement bounded safe subject parsing**

The successful output object is exactly:

```js
{
  bytes: 1,
  container: "mov,mp4,m4a,3gp,3g2,mj2",
  duration_ms: 2000,
  height: 720,
  mime_type: "video/mp4",
  sha256: "a".repeat(64),
  video_codec: "h264",
  width: 1280,
}
```

Allow bounded positive runtime values, but no free-form diagnostics. Require `paid_operations === 1` only after accepted submission and `external_connections > 0` only for an attempted live lane.

- [x] **Step 4: Implement exact GitHub wrapper parsing**

Wrapper lanes are exactly `local-gate` and `media-rc`; bind repository, workflow ref/SHA, run id/attempt, job, candidate, subject relative path/digest, producer result, and trusted scope. Reject a workflow other than `.github/workflows/desktop-build.yml` or a workflow SHA different from candidate.

- [x] **Step 5: Verify and commit**

```bash
pnpm vitest run tests/contract/m5e-media-evidence.test.ts
pnpm typecheck
git add scripts/m5e/media-evidence.mjs tests/contract/m5e-media-evidence.test.ts docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "test: define m5e trusted media evidence"
```

---

### Task 3: Validate Exact Local Evidence Trees And Audit Status

**Files:**
- Create: `scripts/m5e-audit.runtime.mjs`
- Create: `scripts/m5e-audit.mjs`
- Create: `tests/contract/m5e-audit.test.ts`

**Interfaces:**
- Produces: `validateM5ELocalEvidence()`, `assertFreshM5EEvidence()`, `auditM5E()`, `parseM5EAuditArgs()`, and `runM5EAudit()`.
- Consumes: Task 1 parsers and the hardened M5A evidence store.

- [x] **Step 1: Write filesystem rejection tests first**

Build a valid temporary evidence tree, then prove rejection of missing/extra files, symlinks, hard-link aliases, wrong hashes, reordered times, stale/future records, changed safe snapshot, and an audit that does not hash the exact gate.

```ts
await expect(validateM5ELocalEvidence({ candidate, evidenceRoot, now }))
  .resolves.toBe("pass");
await writeFile(join(localRoot, "unexpected.json"), "{}\n");
await expect(validateM5ELocalEvidence({ candidate, evidenceRoot, now }))
  .rejects.toThrow(/unexpected files/iu);
```

- [x] **Step 2: Confirm RED**

```bash
pnpm vitest run tests/contract/m5e-audit.test.ts
```

- [x] **Step 3: Implement exact-tree validation**

Use `createM5AEvidenceStore().listRegularFilesBounded()` with fixed file and byte caps. Follow `audit.json -> gate.json -> phase records -> phase outputs`, plus exact coverage, matrix, repeat summary, and twenty attempt records. Return `missing` only when the root evidence set is absent; malformed partial evidence is `invalid`.

- [x] **Step 4: Implement honest local/trusted dimensions**

```js
export function auditM5E(input) {
  const blockers = localBlockers(input);
  const localPass = blockers.length === 0;
  if (input.trusted !== "pass") blockers.push(trustedBlocker(input.trusted));
  return Object.freeze({
    blockers,
    local_status: localPass ? "LOCAL_PASS" : "LOCAL_FAILED",
    trusted_evidence_status:
      localPass && input.trusted === "pass"
        ? "TRUSTED_EVIDENCE_PASS"
        : "TRUSTED_EVIDENCE_BLOCKED",
  });
}
```

Without `--require-trusted`, local PASS exits zero while printing blocked trusted status. With it, anything except trusted PASS exits nonzero.

- [x] **Step 5: Verify CLI parsing and commit**

```bash
pnpm vitest run tests/contract/m5e-audit.test.ts tests/contract/m5e-local-evidence.test.ts
pnpm typecheck
git add scripts/m5e-audit.mjs scripts/m5e-audit.runtime.mjs tests/contract/m5e-audit.test.ts docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "test: enforce exact m5e local audit"
```

---

### Task 4: Make The Fixture Error Matrix Machine-Complete

**Files:**
- Create: `scripts/m5e/fixture-matrix.mjs`
- Create: `tests/contract/m5e-fixture-matrix.test.ts`
- Modify: selected existing Provider/Fixture tests only when an exact required row lacks evidence

**Interfaces:**
- Produces: `M5E_FIXTURE_REQUIREMENTS`, `M5E_FIXTURE_TEST_FILES`, `parseM5EFixtureVitestReport()`, and `createM5EFixtureMatrixRecord()`.
- Consumes: Vitest JSON assertion full names and Task 1 matrix-record parser.

- [x] **Step 1: Commit the exact semantic requirement IDs in a failing test**

Require these groups and exact IDs:

```js
const requiredIds = [
  "transport.auth.401", "transport.auth.403", "transport.rate.429",
  "transport.reject.4xx", "transport.upstream.5xx",
  "transport.close-before-headers", "transport.partial-body",
  "transport.stalled-body", "transport.total-timeout",
  "transport.cancel-backoff", "transport.malformed-json",
  "transport.duplicate-key", "transport.excessive-depth",
  "transport.oversized-body", "transport.redirect-submit-replay",
  "transport.redirect-cross-origin", "transport.dns-rebind",
  "transport.proxy-rebind",
  "async.submit.accepted", "async.submit.persisted",
  "async.submit.ambiguous", "async.poll.queued", "async.poll.running",
  "async.poll.transient", "async.poll.failed", "async.poll.task-mismatch",
  "async.recover.no-resubmit", "async.cancel.owned",
  "async.cancel.unsafe", "async.deadline.exhausted",
  "output.url.missing", "output.url.malformed",
  "output.url.credentials", "output.origin.disallowed",
  "output.address.private", "output.redirect.rejected",
  "output.download.closed", "output.bytes.oversized",
  "output.mime.mismatch", "output.container.truncated",
  "output.metadata.invalid", "output.task-ownership.mismatch",
  "text.choice.invalid", "text.json.invalid",
  "workflow.output.invalid", "workflow.cancel.exact-owned",
  "image.sync.success", "image.async.success",
  "video.async.success", "vision.decode.invalid",
  "speech.edge.frame-invalid", "speech.edge.cancel",
  "speech.workflow.output-invalid", "diagnostics.redacted",
];
expect(M5E_FIXTURE_REQUIREMENTS.map(({ id }) => id)).toEqual(requiredIds);
```

- [x] **Step 2: Run and confirm RED**

```bash
pnpm vitest run tests/contract/m5e-fixture-matrix.test.ts
```

- [x] **Step 3: Map every requirement to exact existing or new tests**

Each frozen manifest entry contains only `{ capability, id, phase, test_file, test_name }`. Use exact full names from Provider Fixture, HTTP/media transport, async runtime, Text, Workflow, direct-media, and Speech tests. One passing assertion may satisfy multiple IDs only when its body explicitly asserts every mapped behavior.

- [x] **Step 4: Parse a real machine report and reject omissions**

Run the selected files once with Vitest JSON output in a temporary directory. `parseM5EFixtureVitestReport()` must require one passed assertion for every mapped name, exact ID set equality, no skipped required assertion, and no duplicate ID.

```bash
pnpm vitest run --reporter=json --outputFile=/private/tmp/onepix-m5e-fixture.json packages/testing/test/provider-fixture.test.ts packages/provider-adapters/test tests/contract/provider-http.contract.test.ts
```

- [x] **Step 5: Add only concrete missing-row tests**

If the real report exposes a missing behavior, add a focused test to the owning existing test file using `startProviderFixtureServer`; do not add production fallback or a matrix-only fake.

- [x] **Step 6: Verify and commit**

```bash
pnpm vitest run tests/contract/m5e-fixture-matrix.test.ts packages/testing/test/provider-fixture.test.ts packages/provider-adapters/test tests/contract/provider-http.contract.test.ts
pnpm typecheck
git add scripts/m5e/fixture-matrix.mjs tests/contract/m5e-fixture-matrix.test.ts packages/testing/test packages/provider-adapters/test tests/contract/provider-http.contract.test.ts docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "test: prove complete provider fixture matrix"
```

---

### Task 5: Add Aggregate Provider Adapter Coverage

**Files:**
- Create: `vitest.m5e-coverage.config.ts`
- Modify: `tests/contract/m5e-local-evidence.test.ts`

**Interfaces:**
- Produces: `M5E_COVERAGE_INCLUDE`, `M5E_COVERAGE_EXCLUDE`, `M5E_COVERAGE_THRESHOLDS`, and canonical `coverage/m5e/coverage-summary.json`.
- Baseline evidence: all 29 current Provider Adapter test files pass with 963 tests; current aggregate is 89.54% lines and 80.70% branches.

- [x] **Step 1: Write a failing coverage-configuration contract**

```ts
expect(M5E_COVERAGE_INCLUDE).toEqual([
  "packages/provider-adapters/src/**/*.ts",
]);
expect(M5E_COVERAGE_EXCLUDE).toEqual(["**/index.ts"]);
expect(M5E_COVERAGE_THRESHOLDS).toEqual({ branches: 80, lines: 85 });
```

Assert there is no vendor-directory omission and that all Provider Adapter test files are selected.

- [x] **Step 2: Confirm RED**

```bash
pnpm vitest run tests/contract/m5e-local-evidence.test.ts
```

- [x] **Step 3: Implement the Vitest V8 configuration**

```ts
export default defineConfig({
  server: { host: "127.0.0.1" },
  test: {
    coverage: {
      enabled: true,
      exclude: [...M5E_COVERAGE_EXCLUDE],
      include: [...M5E_COVERAGE_INCLUDE],
      provider: "v8",
      reporter: ["text", "json", "json-summary"],
      reportsDirectory: "coverage/m5e",
      thresholds: M5E_COVERAGE_THRESHOLDS,
    },
    include: ["packages/provider-adapters/test/**/*.test.ts"],
    passWithNoTests: false,
    testTimeout: 20_000,
  },
});
```

- [x] **Step 4: Run the real aggregate gate**

```bash
pnpm vitest run --config vitest.m5e-coverage.config.ts
```

Expected: all selected tests PASS, lines >= 85, branches >= 80, and `coverage-summary.json` exists.

- [x] **Step 5: Commit the coverage contract**

Task 10 adds the guarded public wrapper after the central runtime exists. This
task owns only the independently runnable Vitest configuration and evidence
parser contract.

```bash
git add vitest.m5e-coverage.config.ts tests/contract/m5e-local-evidence.test.ts docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "test: enforce aggregate provider coverage"
```

---

### Task 6: Consolidate Twenty Cross-Slice Async Repeats

**Files:**
- Create: `scripts/m5e/repeat.mjs`
- Modify: `scripts/m5e/local-evidence.mjs`
- Modify: `tests/contract/m5e-local-evidence.test.ts`
- Create: `tests/contract/m5e-repeat.test.ts`

**Interfaces:**
- Produces: `M5E_REPEAT_TEST_NAMES`, `M5E_REPEAT_SCENARIOS`, `M5E_REPEAT_SAFE_RESULT_SHA256`, `parseM5ERepeatReport()`, and exactly twenty attempt records.
- Consumes: the existing exact M5B, M5C, and M5D repeat names rather than inventing weaker replacements.

- [x] **Step 1: Write RED tests for the combined repeat set**

The exact set is the four M5B Workflow names, four M5C async direct-media names, and three M5D Speech names. Assert eleven unique tests per attempt, attempts numbered 1-20, zero external connections, zero paid operations, and one canonical safe-result digest.

- [x] **Step 2: Confirm RED**

```bash
pnpm vitest run tests/contract/m5e-repeat.test.ts
```

- [x] **Step 3: Implement strict report parsing**

Import `M5B_REPEAT_TEST_NAMES`, `M5C_REPEAT_TEST_NAMES`, and `M5D_REPEAT_TEST_NAMES`; freeze their ordered concatenation. Parse the Vitest JSON report and require each full name exactly once with status `passed`.

- [x] **Step 4: Implement exact repeat parsing and runner inputs**

Export the owning exact test files, Vitest argument list, safe result digest,
and report parser from `scripts/m5e/repeat.mjs`. Task 10 uses these values to
run one guarded process per attempt and persist each raw JSON result.

- [x] **Step 5: Run one injected unit cycle and the real repeat**

```bash
pnpm vitest run tests/contract/m5e-repeat.test.ts tests/contract/m5e-local-evidence.test.ts
pnpm vitest run packages/provider-adapters/test/direct-media-async-runtime.test.ts packages/provider-adapters/test/comfyui-workflow.test.ts packages/provider-adapters/test/runninghub-workflow.test.ts tests/integration/m5d-speech-runtime.test.ts
```

Expected: every exact source assertion passes once; the contract parser proves
that Task 10 will require eleven exact assertions in each of twenty attempts.

- [x] **Step 6: Commit**

```bash
git add scripts/m5e/local-evidence.mjs scripts/m5e/repeat.mjs tests/contract/m5e-local-evidence.test.ts tests/contract/m5e-repeat.test.ts docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "test: consolidate m5 async repeats"
```

---

### Task 7: Build The Safe Media RC State Machine

**Files:**
- Create: `tests/smoke/m5e-media-rc.ts`
- Create: `tests/contract/m5e-media-rc.test.ts`
- Modify: `scripts/m5e/media-evidence.mjs`

**Interfaces:**
- Produces: `runM5EMediaRc(input, dependencies)` and a complete safe subject for every terminal outcome.
- Consumes: an injected `executeDashScope()` operation that emits typed phase events but never returns URLs, prompts, or Provider identifiers.

- [x] **Step 1: Write budget, secret, success, and failure RED tests**

```ts
await expect(runM5EMediaRc({ budgetApproved: false, apiKey: undefined }, deps))
  .resolves.toMatchObject({ terminal_status: "BUDGET_BLOCKED", paid_operations: 0 });
await expect(runM5EMediaRc({ budgetApproved: true, apiKey: undefined }, deps))
  .resolves.toMatchObject({ terminal_status: "SKIPPED", paid_operations: 0 });
await expect(runM5EMediaRc({ budgetApproved: true, apiKey: "secret" }, successDeps))
  .resolves.toMatchObject({ terminal_status: "PASSED", paid_operations: 1 });
```

Also assert authentication 401/403, submit rejection, poll timeout, unsafe URL, download failure, decode failure, and cleanup failure produce only safe phase status.

- [x] **Step 2: Confirm RED**

```bash
pnpm vitest run tests/contract/m5e-media-rc.test.ts
```

- [x] **Step 3: Implement a monotonic phase recorder**

The recorder accepts only the seven ordered phases, bounded elapsed integer milliseconds, and exact transitions. Cleanup runs in `finally`; earlier unvisited phases become `NOT_RUN`. Authentication is PASS only when the accepted submit response proves the Bearer request was not rejected.

- [x] **Step 4: Ensure secret and prompt never enter output**

Encode the API key only inside the credential-lease consumer, zero the byte buffer in `finally`, and test `JSON.stringify(subject)` against the secret, constant prompt, URL markers, authorization names, and failure objects.

- [x] **Step 5: Verify and commit**

```bash
pnpm vitest run tests/contract/m5e-media-rc.test.ts tests/contract/m5e-media-evidence.test.ts
pnpm typecheck
git add tests/smoke/m5e-media-rc.ts tests/contract/m5e-media-rc.test.ts scripts/m5e/media-evidence.mjs docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "test: add safe media rc state machine"
```

---

### Task 8: Compose The Production DashScope Video Smoke

**Files:**
- Create: `tests/smoke/m5e-dashscope-runtime.ts`
- Create: `tests/smoke/m5e-media-rc.smoke.spec.ts`
- Create: `tests/fixtures/media/m5e-rc-output.mp4`
- Modify: `tests/contract/m5e-media-rc.test.ts`
- Modify: `tests/smoke/m5e-media-rc.ts`
- Modify: `packages/media/src/node/process-supervisor.ts`
- Modify: `packages/media/test/process-supervisor.test.ts`

**Interfaces:**
- Produces: `executeLiveDashScopeVideo({ apiKey, candidate, outputRoot, signal })` and one opt-in Vitest smoke.
- Consumes: production Registry, DashScope binding/registration, Provider media boundary, endpoint policy, async binding store, output download policy, Utility result materializer, `FsArtifactStore`, `FfmpegRuntimeResolver`, and task-owned artifact verification.

- [x] **Step 1: Write a Fixture-backed production-composition test**

Use the real Adapter and transport against `startProviderFixtureServer` for accepted submit, queued/running polls, safe output retrieval, and verified tiny MP4 decode. Assert exact request sequence, one authorization-configured submit, persisted task binding, downloaded artifact digest, positive dimensions/duration, and final temporary-root removal.

- [x] **Step 2: Confirm RED**

```bash
pnpm vitest run tests/contract/m5e-media-rc.test.ts -t "production DashScope composition"
```

- [x] **Step 3: Implement the fixed live factory**

The live factory hard-codes:

```ts
const RC_PROMPT = "A white square moves slowly across a black background.";
const RC = Object.freeze({
  adapter: { id: "dashscope-media", version: "1.0.0" },
  model_id: "wan2.7-t2v-2026-06-12",
  model_version: "2026-06-12",
  origin: "https://dashscope.aliyuncs.com",
  protocol: "dashscope-video-text",
  provider_id: "dashscope",
  result_origin: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com",
});
```

Create a schema-v3 snapshot and resolve Video through `ImmutableProviderRegistrySnapshot`; do not instantiate a test-only Adapter path.

- [x] **Step 4: Use the complete production output path**

Wrap control/media request methods and `NodeDownloadHttpPort` only to count logical external requests. Use `createVerifiedDirectMediaOutputRetriever()` and `createUtilityDirectMediaResultMaterializer()` with the verified FFmpeg runtime. Read the published artifact back only to compute byte count/digest, zero owned bytes, then remove all task/workspace roots in `finally`.

- [x] **Step 5: Add the opt-in smoke entry**

The test is skipped unless `ONEPIX_M5E_MEDIA_RC=1`. It reads `ONEPIX_M5E_BUDGET_APPROVED`, `ONEPIX_M5E_CANDIDATE`, `ONEPIX_M5E_MEDIA_SUBJECT`, and `ONEPIX_RC_DASHSCOPE_API_KEY`; only the secret value is variable Provider authority. It atomically writes the parsed safe subject and expects `PASSED` only for an approved live run.

- [x] **Step 6: Run offline tests and typecheck**

```bash
pnpm vitest run tests/contract/m5e-media-rc.test.ts tests/smoke/m5e-media-rc.smoke.spec.ts
pnpm typecheck
```

Expected: offline contracts PASS and the genuine case is skipped without credentials.

- [x] **Step 7: Commit**

```bash
git add packages/media/src/node/process-supervisor.ts packages/media/test/process-supervisor.test.ts tests/fixtures/media/m5e-rc-output.mp4 tests/smoke/m5e-dashscope-runtime.ts tests/smoke/m5e-media-rc.ts tests/smoke/m5e-media-rc.smoke.spec.ts tests/contract/m5e-media-rc.test.ts docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "test: compose dashscope media rc smoke"
```

---

### Task 9: Redact, Wrap, Attest, And Validate Trusted Evidence

**Files:**
- Create: `scripts/m5e/redaction.mjs`
- Create: `scripts/write-m5e-trusted-record.mjs`
- Modify: `scripts/m5e-audit.runtime.mjs`
- Modify: `tests/contract/m5e-audit.test.ts`
- Modify: `tests/contract/m5e-media-evidence.test.ts`

**Interfaces:**
- Produces: `assertM5ESafeEvidenceBytes()`, `validateM5ETrustedEvidence()`, and trusted record writer CLI for `local-gate` and `media-rc`.
- Reuses: `validateM5ATrustedEvidence()` for the existing contract plus three package targets and `verifyM5AAttestation()` for reviewed workflow provenance.

- [x] **Step 1: Write redaction and provenance rejection tests**

Reject API key/raw and encoded forms, prompt fragments, `http://`, `https://`, signed-query markers, authorization names, Provider task/request-id shapes, absolute paths, temp-root names, unknown files, wrong job, wrong workflow, wrong run, wrong SHA, local wrapper trust scope, failed attestation, expired subject, and every non-PASSED media status.

- [x] **Step 2: Confirm RED**

```bash
pnpm vitest run tests/contract/m5e-audit.test.ts tests/contract/m5e-media-evidence.test.ts
```

- [x] **Step 3: Implement bounded byte-level scanning**

Scan only exact expected JSON files with a 1 MiB per-file and 16 MiB total cap. Parse first, canonicalize, require byte equality to canonical JSON plus newline, then scan both raw bytes and decoded strings. Never print offending content.

- [x] **Step 4: Implement deterministic trusted wrappers**

The writer reads GitHub environment only, verifies candidate equals workflow SHA, hashes the exact regular subject, and writes canonical JSON. It accepts only:

```bash
node scripts/write-m5e-trusted-record.mjs --lane local-gate --subject test-results/m5e/$SHA/local/audit.json --output test-results/m5e/trusted/local-gate.json
node scripts/write-m5e-trusted-record.mjs --lane media-rc --subject test-results/m5e/trusted/media-subject.json --output test-results/m5e/trusted/media-rc.json
```

- [x] **Step 5: Validate the full trusted set**

Require M5A trusted contract and exactly `darwin-x64`, `darwin-arm64`, `win32-x64` package evidence, M5E local-gate wrapper/subject, and M5E media wrapper/subject. Verify every wrapper and subject attestation. Map missing/skipped/budget/expired/untrusted states to distinct blockers while keeping final status blocked.

- [x] **Step 6: Verify and commit**

```bash
pnpm vitest run tests/contract/m5e-audit.test.ts tests/contract/m5e-media-evidence.test.ts
pnpm typecheck
git add scripts/m5e/redaction.mjs scripts/write-m5e-trusted-record.mjs scripts/m5e-audit.runtime.mjs tests/contract/m5e-audit.test.ts tests/contract/m5e-media-evidence.test.ts docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "test: enforce m5e trusted provenance"
```

---

### Task 10: Build The Deduplicated Local M5E Gate

**Files:**
- Create: `scripts/run-m5e-check.runtime.mjs`
- Create: `scripts/run-m5e-tests.runtime.mjs`
- Create: `scripts/run-m5e-tests.mjs`
- Create: `scripts/run-m5e-coverage.mjs`
- Create: `scripts/run-m5e-repeat.mjs`
- Create: `scripts/run-m5e-gate.mjs`
- Create: `tests/contract/m5e-gate.test.ts`
- Create: `tests/contract/m5e-production-boundaries.test.ts`
- Modify: `package.json`

**Interfaces:**
- Produces: `runM5ECheckPreflight()`, `runM5EPhase()`, `runM5EGate()`, `runM5ETests()`, and public `m5e:gate`, `m5e:audit`, `test:m5e`, `test:m5e:coverage`, `test:m5e:repeat` commands.
- Consumes: Tasks 1-9 evidence, matrix, coverage, repeat, audit, and hardened M5A/M5B process runners.

- [x] **Step 1: Write injected gate RED tests**

Assert one clean candidate, exact phase order, deadline bounds, hash chain, coverage/matrix/repeat side records, worktree checks before and after every phase, exact output files, post-gate audit, claim release, and no `gh`, push, dispatch, or external-provider command.

- [x] **Step 2: Confirm RED**

```bash
pnpm vitest run tests/contract/m5e-gate.test.ts tests/contract/m5e-production-boundaries.test.ts
```

- [x] **Step 3: Implement one pre-guard full check**

Run typecheck plus the complete Vitest suite once before the M5A root guard. Capture a bounded machine JSON report in memory as well as safe output. `provider-contracts` validates the report's exact passing test files and names instead of rerunning the full suite.

- [x] **Step 4: Implement the remaining exact phases**

- `provider-compatibility`: current repository-owned provider and compatibility fixtures through `pnpm test:compatibility`.
- `fixture-matrix`: selected Fixture/Provider tests plus exact report parser.
- `coverage`: `vitest.m5e-coverage.config.ts` and canonical summary.
- `repeat`: twenty combined M5B/C/D attempts.
- `e2e`: Provider Settings and Quick Create with one worker.
- `desktop-build`: Electron Vite build.
- `package-verification`: one unpacked current-target package and verifier.
- `native-smoke`: second verifier pass with packaged executable launch.
- `production-scan`: no secrets, live prompt, test grants, legacy-source runtime, fixture capability, raw response, or M5E script in production/package material.

- [x] **Step 5: Write evidence atomically and audit after gate close**

Use `test-results/m5e/${candidate}/local`, exact modes, the repeat claim,
generation transitions, and no broad cleanup outside that root. Write eleven
phase records, then `gate.json`, validate the tree, write `audit.json` with
gate digest, validate again, and require
`LOCAL_PASS / TRUSTED_EVIDENCE_BLOCKED`.

- [x] **Step 6: Add package scripts**

```json
{
  "m5e:audit": "node scripts/m5e-audit.mjs",
  "m5e:gate": "node scripts/run-m5e-gate.mjs",
  "test:m5e": "node scripts/run-m5e-tests.mjs",
  "test:m5e:coverage": "node scripts/run-m5e-coverage.mjs",
  "test:m5e:repeat": "node scripts/run-m5e-repeat.mjs"
}
```

- [x] **Step 7: Run focused contracts and wrappers**

```bash
pnpm vitest run tests/contract/m5e-local-evidence.test.ts tests/contract/m5e-fixture-matrix.test.ts tests/contract/m5e-repeat.test.ts tests/contract/m5e-gate.test.ts tests/contract/m5e-production-boundaries.test.ts
pnpm vitest run --config vitest.m5e-coverage.config.ts
pnpm typecheck
```

- [x] **Step 8: Commit**

```bash
git add package.json scripts/run-m5e-check.runtime.mjs scripts/run-m5e-tests.runtime.mjs scripts/run-m5e-tests.mjs scripts/run-m5e-gate.mjs scripts/run-m5e-coverage.mjs scripts/run-m5e-repeat.mjs tests/contract/m5e-gate.test.ts tests/contract/m5e-production-boundaries.test.ts docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "test: add consolidated m5e local gate"
```

- [x] **Step 9: Run the guarded coverage and repeat wrappers on the clean commit**

```bash
pnpm test:m5e:coverage
pnpm test:m5e:repeat
```

Expected: aggregate coverage passes and twenty attempts produce 220 exact
passing assertions with zero external connections and zero paid operations.

---

### Task 11: Document The Honest M5E Completion State

**Files:**
- Modify: `README.md`
- Create: `docs/migration/m5e-completion-audit.md`
- Modify: `docs/superpowers/plans/2026-07-11-electron-typescript-migration-program.md`
- Modify: `.superpowers/sdd/progress.md`
- Modify: `tests/contract/m5e-production-boundaries.test.ts`

**Interfaces:**
- Produces: exact local commands, trusted prerequisites, status meanings, secret name, cost/retention policy, and remaining remote blocker.
- Preserves: M5 is incomplete until trusted PASS; no local evidence is presented as full completion.

- [x] **Step 1: Write documentation contract assertions**

Require README and audit docs to contain `pnpm m5e:gate`, `pnpm m5e:audit`, `LOCAL_PASS`, `TRUSTED_EVIDENCE_BLOCKED`, `DASHSCOPE_API_KEY`, all three targets, and the no-generated-media rule.

- [x] **Step 2: Update documentation without claiming unrun evidence**

Document local usage, one final manual workflow, budget input, secret setup, attestation verification, and the exact distinction between locally implemented, locally verified, and trusted complete.

- [x] **Step 3: Update migration status**

Mark M5A-M5D complete, M5E implementation in progress until the final local gate, and the remote trusted lane deferred. Keep M6-M9 unchanged.

- [x] **Step 4: Verify and commit**

```bash
pnpm vitest run tests/contract/m5e-production-boundaries.test.ts
pnpm typecheck
git add README.md docs/migration/m5e-completion-audit.md docs/superpowers/plans/2026-07-11-electron-typescript-migration-program.md .superpowers/sdd/progress.md tests/contract/m5e-production-boundaries.test.ts docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "docs: document m5e release evidence"
```

---

### Task 12: Wire One Final-Dispatch GitHub Workflow

**Files:**
- Modify: `.github/workflows/desktop-build.yml`
- Modify: `tests/contract/package-config.test.ts`
- Modify: `tests/contract/m5e-production-boundaries.test.ts`

**Interfaces:**
- Produces: dispatch input `approve_paid_media_smoke` and jobs `m5e-local`, `m5e-media-rc`, and `m5e-audit`.
- Reuses: existing `package` matrix, `m5a-contract`, M5A trusted artifacts, pinned Actions SHAs, and `desktop-build.yml` attestation identity.

- [x] **Step 1: Write failing workflow-structure tests**

Assert no M5E job runs on pull request or ordinary push. For valid workflow dispatch, require candidate equality, exact needs, macOS x64 local/media runner, minimum permissions, no secret on local/audit jobs, secret only on media job, pinned actions, one-day artifacts, and final `if: always()` audit.

- [x] **Step 2: Confirm RED**

```bash
pnpm vitest run tests/contract/package-config.test.ts tests/contract/m5e-production-boundaries.test.ts
```

- [x] **Step 3: Add the local trusted lane**

`m5e-local` checks out the exact candidate and legacy source implementation reference, installs frozen dependencies, provisions/verifies `darwin-x64` FFmpeg, runs `pnpm m5e:gate`, writes `local-gate.json`, attests wrapper and local `audit.json`, and uploads only the exact M5E local evidence.

- [x] **Step 4: Add the single media lane**

The job needs successful `package`, `m5a-contract`, and `m5e-local`. Pass:

```yaml
env:
  ONEPIX_M5E_BUDGET_APPROVED: ${{ inputs.approve_paid_media_smoke }}
  ONEPIX_M5E_CANDIDATE: ${{ github.sha }}
  ONEPIX_M5E_MEDIA_RC: "1"
  ONEPIX_M5E_MEDIA_SUBJECT: test-results/m5e/trusted/media-subject.json
  ONEPIX_RC_DASHSCOPE_API_KEY: ${{ secrets.DASHSCOPE_API_KEY }}
```

Run the exact smoke once, write/scan the wrapper, attest subject and wrapper, remove temp media before upload, and upload only two JSON files. A false budget writes `BUDGET_BLOCKED` with zero Provider calls.

- [x] **Step 5: Add the final read-only audit**

Download M5A contract/package and M5E local/media artifacts into one isolated root. Pass job results and GitHub run metadata, then run:

```bash
pnpm m5e:audit -- --evidence trusted-evidence --trusted trusted-evidence --require-trusted
```

The media lane is outside the package matrix, so one dispatch creates at most one paid video.

- [x] **Step 6: Verify locally without dispatch**

```bash
pnpm vitest run tests/contract/package-config.test.ts tests/contract/m5e-production-boundaries.test.ts
pnpm typecheck
git diff --check
```

- [x] **Step 7: Commit workflow wiring**

```bash
git add .github/workflows/desktop-build.yml tests/contract/package-config.test.ts tests/contract/m5e-production-boundaries.test.ts docs/superpowers/plans/2026-08-03-m5e-evidence-release-candidate-gate.md
git commit -m "ci: add final m5e release candidate gate"
```

Do not push or dispatch yet.

---

### Task 13: Seal The Clean Local Candidate Once

**Files:**
- Verify only; no tracked source change after the candidate commit
- Produces ignored evidence under the candidate-specific
  `test-results/m5e/${candidate}/local` directory

**Interfaces:**
- Produces: fresh exact local gate and audit evidence for current HEAD.
- Requires: Tasks 1-12 committed and a clean worktree.

- [ ] **Step 1: Verify candidate cleanliness and scope**

```bash
git status --short --branch
git diff --check 18a8b81..HEAD
sed -n '1,80p' pnpm-workspace.yaml
```

Inspect `pnpm-workspace.yaml` directly and confirm its allowlist is unchanged.

- [ ] **Step 2: Run the one complete local gate**

```bash
pnpm m5e:gate
```

Expected: all eleven execution phases and post-gate audit PASS; full tests run once in preflight; coverage >= 85/80; twenty repeats; E2E, build, package verification, native smoke, and scans pass; external connections and paid operations are zero.

- [ ] **Step 3: Run the independent local audit**

```bash
pnpm m5e:audit
```

Expected exact dimensions: `LOCAL_PASS` and `TRUSTED_EVIDENCE_BLOCKED`, with the blocker identifying deferred trusted evidence only.

- [ ] **Step 4: Recheck the candidate**

```bash
git status --short --branch
git diff --check
```

Do not change tracked files after this evidence is generated. If a fix is required, commit it and rerun the complete gate once on the new candidate.

---

### Task 14: Push Once And Run The Centralized Trusted Gate

**Files:**
- External GitHub state only unless a verified failure requires a local TDD fix

**Interfaces:**
- Produces: pushed branch, updated Draft PR, one final workflow run, attested M5A package/local and M5E local/media evidence, and final M5 `PASS`.
- Requires: Task 13 PASS and repository secret `DASHSCOPE_API_KEY` configured.

- [ ] **Step 1: Confirm remote and secret name without exposing values**

```bash
git remote -v
gh auth status
gh secret list --repo OnePix-ai/onePix
```

If `DASHSCOPE_API_KEY` is absent, stop before dispatch and report `TRUSTED_EVIDENCE_BLOCKED`; never request the value in chat or shell history.

- [ ] **Step 2: Push the complete branch once**

```bash
git push -u origin codex/m2-deterministic-core
```

Update the existing Draft PR rather than creating a duplicate.

- [ ] **Step 3: Dispatch the exact candidate once**

```bash
gh workflow run desktop-build.yml --ref codex/m2-deterministic-core -f candidate_sha=$(git rev-parse HEAD) -f approve_public_distribution=false -f approve_paid_media_smoke=true
```

- [ ] **Step 4: Monitor without rerunning paid work automatically**

Use `gh run watch` and inspect failed logs only. If a local or package job fails, fix locally with RED/GREEN tests, rerun Task 13 on the new candidate, push once, and dispatch a new run. Never use automatic full-workflow rerun after an accepted paid submission.

- [ ] **Step 5: Download and independently audit trusted evidence**

```bash
RUN_ID="$(gh run list --workflow desktop-build.yml --branch codex/m2-deterministic-core --limit 1 --json databaseId --jq '.[0].databaseId')"
gh run download "$RUN_ID" --dir /private/tmp/onepix-m5e-trusted
pnpm m5e:audit -- --evidence /private/tmp/onepix-m5e-trusted --trusted /private/tmp/onepix-m5e-trusted --require-trusted
```

Expected: all three package targets, local gate, and media phases are candidate-bound and attested; final audit reports `PASS` with no blockers.

- [ ] **Step 6: Final completion audit**

Verify every M5E acceptance criterion against current HEAD, downloaded evidence, workflow conclusion, Draft PR state, and the migration program. Only then mark the overall migration goal complete.
