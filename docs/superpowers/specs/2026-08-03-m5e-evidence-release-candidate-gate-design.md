# M5E Evidence And Release Candidate Gate Design

**Date:** 2026-08-03
**Status:** Approved under the standing migration direction
**Milestone:** M5E Evidence + Release Candidate Gate
**Parent design:** `docs/superpowers/specs/2026-07-28-m5-provider-adapters-design.md`

## 1. Purpose

M5E seals the complete Provider milestone with one deterministic local
candidate gate and one genuine media Provider release-candidate smoke. It does
not add another Provider capability. It proves that M5A through M5D work
together on one exact commit and that the production DashScope Video path can
authenticate, submit, poll, download, and decode a real result.

M5E separates two trust domains:

- the local evidence plane is offline, deterministic, repeatable, and free of
  credentials and paid operations;
- the trusted RC evidence plane runs only in an explicit final GitHub Actions
  release-candidate workflow with a repository secret and an approved budget.

The complete M5 audit accepts only fresh evidence from both planes for the
same candidate SHA, Adapter identity, protocol binding, and model version.
Missing, skipped, expired, budget-blocked, failed, unrelated, or locally
forged trusted evidence can never count as completion.

## 2. Current State And Exact Gaps

The repository already provides:

- M5A Provider contracts, credentials, endpoint policy, HTTP transport,
  Registry lifecycle, Fixture Server, local network guard, and evidence
  primitives;
- M5B Workflow Provider execution, persistence, recovery, cancellation, and
  package boundaries;
- M5C direct Image, Video, and Vision Provider adapters, including the
  production `dashscope-media@1.0.0` async Video path;
- M5D Registry-native Edge and ComfyUI Speech plus production Utility runtime
  integration;
- candidate-bound local gates and audits for M5A through M5D;
- a real Text smoke that is opt-in through environment variables;
- desktop build, package verification, native smoke, legacy source implementation characterization,
  Electron E2E, and production-source scans.

The remaining gaps are concrete:

1. There is no M5E gate that proves all Provider slices on one final candidate
   without repeatedly invoking overlapping sub-milestone gates.
2. Existing coverage gates are slice-scoped; no final aggregate gate proves
   the parent requirement for the complete `@onepix/provider-adapters`
   production package.
3. The Fixture Server has broad coverage, but there is no exact, auditable
   manifest proving the complete Provider failure matrix has no omitted row.
4. The existing live smoke covers Text only and does not prove a media
   Provider lifecycle.
5. There is no strict media RC evidence schema or final audit that rejects
   missing, skipped, expired, budget-blocked, wrong-candidate, wrong-Adapter,
   wrong-model, or untrusted evidence.
6. The current workflow does not provide one centralized final M5 run that
   combines the three existing package targets with exactly one paid media
   smoke.

## 3. Required Outcomes

M5E must deliver all of the following:

- one deduplicated local M5E gate bound to a clean candidate SHA;
- complete local verification of M5A through M5D production behavior on that
  candidate;
- at least 85% line coverage and 80% branch coverage across all executable
  `packages/provider-adapters/src/**/*.ts` production source;
- an exact Fixture Server error-matrix manifest and evidence that every
  required scenario passed;
- zero external connections and zero paid operations in every local phase;
- one genuine DashScope Text-to-Video RC smoke through the production Adapter,
  transport, async task runtime, result policy, materializer, and media probe;
- candidate-, Adapter-, protocol-, and model-bound trusted evidence;
- strict provenance and freshness checks that cannot be replaced by local
  files or evidence from another GitHub run;
- a final M5 audit with honest `LOCAL_PASS`, `TRUSTED_EVIDENCE_BLOCKED`,
  `FAILED`, and `PASS` outcomes;
- one centralized final GitHub run after all local migration work is complete,
  rather than per-task GitHub Actions runs;
- no credential, prompt, provider task identifier, raw response, result URL,
  signed URL, or generated media in logs or uploaded artifacts.

## 4. Non-Goals

M5E does not add:

- a second real media Provider smoke, Provider racing, failover, or fallback;
- a runtime-selectable smoke Provider, origin, Adapter, protocol, or model;
- Provider administration, billing, quota dashboards, or usage history;
- generated-media retention or visual quality evaluation;
- a new Renderer page, modal, wizard, nested window, or release dashboard;
- Agent planning, Memory, RAG, Tools, Skills, or autonomous Provider choice;
- signing, notarization, updater, or release rollback, which remain M8 work;
- GitHub Actions execution during individual M5E implementation tasks.

## 5. Chosen Architecture

M5E uses a fixed DashScope RC lane with a Provider-neutral evidence envelope.
This keeps the paid path small while allowing a later milestone to add another
Provider without changing the trust model.

```text
clean candidate SHA
  |
  +-> offline M5E gate
  |     -> check and characterization
  |     -> Provider contracts and exact Fixture matrix
  |     -> aggregate Provider Adapter coverage
  |     -> deterministic repeat and Electron E2E
  |     -> build, package, native smoke, source/package scans
  |     -> candidate-bound local evidence
  |
  +-> explicit final RC workflow
        -> three-platform build/package jobs
        -> one budget-authorized DashScope media smoke
        -> GitHub-origin trusted evidence
        -> final M5 audit
```

The local and trusted runners do not call each other. They share only strict
schema and audit code. The trusted runner cannot rewrite local evidence, and
the final audit cannot synthesize missing trusted evidence.

Rejected alternatives:

- A runtime-selected DashScope, Volcengine, or Kling smoke would multiply
  credentials, request shapes, model drift, budget policy, and audit branches
  without strengthening the M5 acceptance criterion.
- A Kling-first lane would add two-secret JWT signing and either image upload
  or a separate text-to-video protocol branch to the smallest paid gate.
- A Seedance-first lane would make the smoke depend on a media input path while
  DashScope already exposes a reviewed text-to-video model.
- Treating Fixture Server evidence as a substitute for a genuine smoke would
  contradict the parent M5 design.
- Running every M5A-M5D gate again as a child command would duplicate builds,
  package work, and broad test suites. M5E instead records one consolidated
  final-candidate phase ledger with equivalent or stronger coverage.

## 6. Trust Domains And Ownership

### 6.1 Local Evidence Plane

The local plane runs under the existing M5A root process/network guard. It may
bind only the authorized loopback Fixture Server, must record all nested
process handoffs, and must fail if any external connection or paid operation is
attempted.

Local evidence lives under:

```text
test-results/m5e/<candidate-sha>/local/
```

The directory contains only the exact regular files listed by its manifest.
Symlinks, hard-link aliases, device files, extra files, wrong ownership modes,
path traversal, candidate drift, stale timestamps, or post-run worktree dirt
invalidate the complete local result.

### 6.2 Trusted RC Evidence Plane

The trusted plane runs only in a dedicated release-candidate GitHub Actions
job. It is not triggered by `pull_request`, ordinary `push`, or each local
implementation task. The job requires:

- an explicit workflow dispatch for the exact candidate;
- a positive budget authorization input;
- the repository-scoped DashScope API key secret;
- the checked-out SHA to equal the requested and recorded candidate;
- all required local and three-platform jobs for the same run to pass.

The trusted lane may contact only the fixed DashScope control origin and the
Adapter-authorized result origin. It does not accept an origin, model, result
origin, proxy, credential placement, or protocol from workflow inputs.

Trusted evidence is uploaded separately from local evidence. The final audit
uses the existing GitHub run/provenance verification pattern and accepts only
evidence produced by the reviewed workflow, repository, job, and candidate.

### 6.3 Final Audit Plane

The audit is read-only. It parses exact schemas, verifies canonical digests,
checks freshness, binds every record to one candidate, and produces one of:

- `PASS`: local, three-platform, and genuine media evidence all pass;
- `LOCAL_PASS`: local evidence passes and trusted evidence was not requested;
- `TRUSTED_EVIDENCE_BLOCKED`: local evidence passes but trusted evidence is
  missing, skipped, expired, budget-blocked, unrelated, or untrusted;
- `FAILED`: any required local or trusted phase ran and failed, or any evidence
  is malformed, contradictory, tampered, or candidate-mismatched.

Only `PASS` completes M5. `LOCAL_PASS` is useful development evidence but is
not a release result.

## 7. Consolidated Local Gate

The local gate starts from a clean commit and records one ordered execution
ledger followed by one post-gate audit record. It performs no push, workflow
dispatch, `gh` call, or remote-provider request.

Required phases are:

1. repository preflight and `pnpm check`;
2. frozen provider compatibility through `pnpm test:compatibility`;
3. complete Provider, Registry, persistence, workflow, direct-media, Speech,
   IPC, and production-composition contract suites;
4. exact Fixture Server error matrix;
5. aggregate Provider Adapter coverage;
6. twenty deterministic asynchronous lifecycle repeats;
7. Provider Settings and Quick Create Electron E2E at the required desktop and
   mobile viewports;
8. desktop build;
9. package verification twice against the same candidate;
10. native packaged application smoke;
11. production-source, package-content, credential, secret, fixture-capability,
    and legacy source implementation/runtime reference scans;
12. post-gate final local evidence audit.

The first eleven entries are hashed execution phases in `gate.json`. The final
audit runs only after that closed gate exists, validates the complete exact
file set, and writes `audit.json` with the digest of `gate.json`. The audit is
required evidence but is not a child phase of the gate it authenticates.

The gate reuses one install and shared build artifacts where this preserves
phase isolation. It does not invoke complete M5A-M5D gates as nested commands.
Each phase remains separately timed and separately auditable, so a performance
optimization cannot erase failure provenance.

Every phase record contains the exact command contract, start/completion time,
candidate SHA, safe configuration digest, result, and network/paid counters.
Raw stdout is not an evidence format.

## 8. Complete Fixture Error Matrix

M5E introduces one committed matrix manifest with stable scenario identifiers.
Tests report the identifiers they exercise, and the matrix gate requires exact
set equality. Adding a Provider protocol or failure branch requires adding or
explicitly mapping its applicable matrix rows.

The matrix covers these dimensions where applicable:

- capabilities: Text, Workflow, Image, Video, Vision, and Speech;
- phases: configure, authenticate, submit, poll, download, decode, cancel, and
  recover;
- HTTP outcomes: 401, 403, 408/timeout, 409 where used, 429 with bounded
  `Retry-After`, other 4xx rejection, 5xx, close before headers, partial body,
  stalled body, oversized headers/body, malformed JSON, duplicate sensitive
  keys, excessive nesting, and invalid content type;
- async outcomes: queued, running, succeeded, failed, canceled, unknown,
  mismatched task identity, repeated terminal response, deadline exhaustion,
  cancellation during backoff, and restart recovery;
- redirect and endpoint policy: allowed same-origin read redirect where the
  protocol permits it, rejected submit replay, cross-origin redirect,
  HTTPS downgrade, redirect-loop bound, DNS rebinding, private-address result,
  proxy rebinding, and environment-proxy ignorance;
- media output: absent URL, malformed URL, credential-bearing URL, disallowed
  origin, download failure, byte limit, MIME mismatch, truncated container,
  invalid dimensions/duration, decode failure, and task-ownership mismatch;
- diagnostics: secret-bearing upstream text, prompt fragments, raw response,
  local path, provider task reference, and signed URL never appear in public
  errors or evidence.

The matrix records behavioral coverage, not only source coverage. A passing
line-coverage report cannot substitute for a missing scenario identifier.

## 9. Aggregate Provider Adapter Coverage

The coverage gate includes every executable TypeScript production file under
`packages/provider-adapters/src`. It enables `all` coverage so an unimported
Adapter cannot disappear from the denominator. Generated declarations, source
maps, test helpers, and files containing only type exports are excluded by an
explicit reviewed list rather than a broad directory omission.

The exact minimums are:

- lines: 85%;
- branches: 80%.

Per-file low-water diagnostics are retained locally to guide test work, but
the parent M5 acceptance requirement is the aggregate package threshold. The
coverage JSON summary is canonicalized and bound to the candidate. HTML and
LCOV output are development artifacts and are not accepted as audit evidence.

## 10. DashScope Media RC Smoke

### 10.1 Fixed Identity

The single M5 media lane uses:

- Provider: `dashscope`;
- Adapter: `dashscope-media@1.0.0`;
- capability: `video`;
- model: `wan2.7-t2v-2026-06-12@2026-06-12`;
- protocol: `dashscope-video-text`;
- control origin: `https://dashscope.aliyuncs.com`;
- result policy: the production `dashscope-managed` policy and reviewed result
  origin from Provider settings.

The model and origins come from the production registration/settings catalog,
not environment variables. A model replacement is a reviewed source change
with updated contracts and evidence identity.

### 10.2 Minimum Paid Operation

The request uses the production parameter validator with one deterministic,
non-sensitive constant prompt, two-second duration, 720P output, watermark
disabled, and no input media. The prompt is never logged or written to
evidence. The lane has one submission attempt and bounded polling; it never
retries a non-idempotent submission.

The smoke must exercise the real production components:

1. resolve the repository secret through the credential lease;
2. create the exact safe profile, binding, snapshot, and Registry selection;
3. submit through `DashScopeVideoAdapter` and `ProviderMediaHttpTransport`;
4. persist and poll through the common async direct-media runtime;
5. validate the returned URL through the production output policy;
6. download through the production result materializer with byte and deadline
   bounds;
7. decode/probe through the reviewed media runtime;
8. verify positive bounded duration, dimensions, MIME type, artifact digest,
   task ownership, and resource cleanup;
9. delete all downloaded/generated bytes in `finally` before evidence upload.

The smoke does not call a vendor SDK or a parallel test-only HTTP client.

Authentication and task submission share the same production HTTP request.
The `authentication` phase may be marked `PASSED` only after DashScope accepts
the Bearer-authenticated request without a 401 or 403 response. The
`submission` phase may be marked `PASSED` only after the same response yields a
schema-valid async task reference. Resolving a credential lease by itself does
not prove authentication, and M5E does not add a separate vendor probe merely
to manufacture another network phase.

### 10.3 Budget And Trigger Policy

The job begins with a no-network preflight. If the budget authorization input
is absent or false, it emits `BUDGET_BLOCKED` evidence and performs zero
Provider calls. If the secret is absent, it emits `SKIPPED` with the safe reason
`credential-unavailable`. Neither status satisfies the audit.

Once submission succeeds, the lane records a paid operation even if a later
phase fails. The runner never loops the complete smoke automatically. A new
attempt requires another explicit workflow dispatch.

## 11. Evidence Model

### 11.1 Common Envelope

Every local and trusted record has an exact, versioned envelope containing:

- schema version;
- evidence kind and lane;
- candidate SHA;
- repository identity;
- Adapter id/version and source digest where applicable;
- Provider, capability, model id/version, and protocol digest where applicable;
- phase name and terminal status;
- started/completed timestamps and safe elapsed milliseconds;
- canonical payload digest;
- provenance kind;
- external-connection and paid-operation counters where applicable.

Unknown keys, duplicate keys, unsafe numbers, non-canonical timestamps,
unbounded strings, extra phases, omitted phases, or inconsistent digests are
rejected.

### 11.2 Trusted Phase Evidence

The trusted media evidence has exactly these ordered phases:

```text
preflight -> authentication -> submission -> polling -> download -> decode -> cleanup
```

It may record only:

- terminal status per phase;
- bounded elapsed time per phase;
- output byte count and SHA-256 after successful download;
- MIME type, container, video codec, width, height, and rounded duration after
  successful decode;
- total external connections and paid operations;
- GitHub provenance fields needed by the existing trusted-evidence verifier.

It must not contain prompts, credentials, authorization headers, request or
response bodies, Provider request/task ids, URLs, filenames, local paths,
generated bytes, textual diagnostics from the Provider, or environment dumps.

### 11.3 Status Semantics

Trusted lane terminal statuses are:

- `PASSED`;
- `FAILED`;
- `SKIPPED`;
- `BUDGET_BLOCKED`.

`EXPIRED` and `UNTRUSTED` are audit-derived states. Evidence older than 24
hours, completed in the future, or outside its GitHub run interval is expired.
Only `PASSED` from trusted provenance for the exact candidate is acceptable.

## 12. Secret And Artifact Safety

The trusted runner applies GitHub masking before any component can use the
secret. The secret exists only inside the credential lease, is converted to a
bounded byte buffer, and is zeroed when the lease consumer returns.

Generated media is written only to a private temporary directory with
owner-only permissions. The directory is removed in `finally`, including on
timeout, cancellation, decode failure, or evidence-write failure. Generated
media, coverage reports, raw logs, and provider responses are never uploaded
as trusted artifacts.

Before upload, the trusted evidence directory is scanned for:

- the API key and its encoded forms;
- the fixed prompt and prompt fragments;
- `http://` or `https://` values;
- signed-query markers;
- authorization/header names;
- Provider task/request id shapes;
- absolute paths and temporary-directory names;
- unexpected files and non-regular files.

Any match fails the lane and suppresses upload of the offending evidence.

## 13. Centralized GitHub Workflow

Workflow wiring is the last M5E implementation task and is not executed until
all local migration work and the complete local M5E gate pass.

The repository's three supported package/runtime targets remain exactly
`darwin-x64`, `darwin-arm64`, and `win32-x64`. M5E does not introduce a Linux
package target or imply Linux release support.

The centralized run contains:

1. candidate validation and dependency install;
2. the consolidated local M5E gate in the trusted macOS x64 environment;
3. `darwin-x64`, `darwin-arm64`, and `win32-x64` build/package/native-smoke
   jobs using the same candidate;
4. one macOS x64 DashScope media RC smoke after budget approval;
5. artifact download into isolated local/trusted roots;
6. one read-only final M5 audit.

The media smoke is not placed in the three-platform matrix, so one final run
creates exactly one paid video. A rerun of a failed package job must not
implicitly rerun the paid lane. Concurrency limits prevent overlapping RC runs
for the same candidate.

## 14. UI And Interaction Boundary

M5E is a gate and evidence milestone, not a new product workflow. It adds no
production Renderer route or window. Existing Provider settings remain the
only user-facing configuration surface.

If a future release status is shown in the application, it must use one inline
row in the existing Provider/status area with compact pending, blocked, failed,
or passed state. It must not add a modal, wizard, nested panel, secondary
window, or multi-step navigation. That future display is outside M5E scope.

## 15. Testing Strategy

### 15.1 Schema And Audit Tests

Contract tests prove exact parsing and rejection for:

- missing, extra, reordered, duplicated, or malformed records;
- wrong candidate, Adapter, model, protocol, repository, workflow, job, or run;
- local files presented as trusted evidence;
- failed, skipped, budget-blocked, expired, future-dated, or incomplete lanes;
- digest tampering, stale replay, symlink/hard-link substitution, and extra
  files;
- evidence containing prompts, secrets, URLs, task ids, paths, raw responses,
  or generated bytes;
- contradictory phase status, time, paid-operation, and network counters.

### 15.2 Fixture And Coverage Tests

Tests first fail on an absent matrix manifest and absent aggregate coverage
configuration. They then prove exact scenario-set equality, all applicable
failure mappings, redaction, cleanup, and the 85/80 package thresholds.

### 15.3 Smoke Harness Tests

The live harness is tested offline with the real Adapter and Fixture Server.
It covers successful phase ordering plus authentication failure, submit
rejection, bounded polling, malformed success, unsafe result URL, download
failure, decode failure, timeout, cancellation, cleanup, missing secret, and
budget block. Offline tests assert zero external and paid operations.

The genuine Provider invocation is executed only by the final trusted job.

### 15.4 Completion Verification

The final candidate must pass:

```bash
pnpm m5e:gate
pnpm m5e:audit
```

The local audit must report `LOCAL_PASS / TRUSTED_EVIDENCE_BLOCKED` before the
centralized workflow. After the trusted run, the same audit with isolated
trusted evidence and required provenance must report `PASS`.

## 16. Delivery Order

Implementation follows these reviewable boundaries:

1. strict evidence schema, statuses, filesystem store, and rejection tests;
2. exact Fixture Server matrix manifest and scenario accounting;
3. aggregate Provider Adapter coverage gate;
4. offline-tested DashScope media smoke harness and cleanup/redaction scan;
5. consolidated local M5E gate and candidate audit;
6. documentation and migration completion-state updates;
7. centralized GitHub workflow wiring;
8. one final local gate, then one centralized three-platform/trusted run.

Every implementation boundary uses TDD and a focused local verification. No
individual boundary triggers GitHub Actions.

## 17. Acceptance Criteria

M5E is locally complete only when:

- the worktree is clean and all local evidence binds to its HEAD candidate;
- every required phase and Fixture matrix scenario passes;
- aggregate Provider Adapter lines are at least 85% and branches at least 80%;
- repeat, Electron E2E, build, package verification, native smoke, and scans
  pass;
- local network audit reports zero external connections and zero paid
  operations;
- `pnpm m5e:audit` reports exactly
  `LOCAL_PASS / TRUSTED_EVIDENCE_BLOCKED` before remote execution.

M5 is complete only when, in addition:

- `darwin-x64`, `darwin-arm64`, and `win32-x64` jobs pass for the same
  candidate;
- one budget-authorized DashScope media lane reports every phase `PASSED`;
- the output is downloaded, decoded, validated, and deleted without upload;
- trusted evidence passes provenance, freshness, candidate, Adapter, model,
  protocol, phase, and redaction checks;
- the final audit reports `PASS` with no blockers.

GitHub capacity, missing secrets, or an unavailable paid budget is an honest
`TRUSTED_EVIDENCE_BLOCKED` release blocker, never a waiver or passing result.
