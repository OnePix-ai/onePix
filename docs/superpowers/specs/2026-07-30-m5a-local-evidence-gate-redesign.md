# M5A Local Evidence Gate Redesign

**Date:** 2026-07-30
**Status:** Approved
**Scope:** Task 16 recovery for M5A Provider Core + OpenAI-compatible Text

## 1. Decision

M5A will use a two-layer evidence model:

1. A pure JavaScript local gate proves a reproducible `LOCAL_PASS` for a
   controlled checkout.
2. GitHub Actions proves trusted candidate identity and supply-chain execution
   in a clean runner, with immutable Action references and attestations.

The local gate does not claim to resist an active same-user attacker who can
replace the running verifier, Node.js, Git, installed packages, or operating
system state. That claim cannot be established by scripts stored and executed
inside the same mutable checkout.

This decision preserves the approved M5 design: M5A can become locally complete,
while M5 remains `TRUSTED_EVIDENCE_BLOCKED` until all M5 slices and genuine
candidate-bound trusted evidence pass.

## 2. Context

Task 16 originally produced the M5A local commands, coverage, canonical and
repeat evidence, packaging checks, and audit. Five review/fix rounds expanded
the gate into roughly 9,000 lines across the guard, policy, audit, package
scanner, and contract tests.

The fifth scoped review still found three Critical and five Important issues:

- `fork()` could authorize one `process.execPath` value and dispatch another;
- package integrity metadata did not authenticate code loaded before guard
  installation;
- candidate checks trusted ambient Git executable and environment state;
- the Electron exception admitted pre-preload debug listeners and overly broad
  Node entrypoints;
- pnpm virtual-store paths copied platform-specific path shortening behavior;
- raw-text workflow scanning missed YAML-escaped Action names;
- the source count limit ran after per-file Git process fanout;
- conditional computed properties could hide sensitive package assignments.

Four deferred Minor items also remain:

- the Task 16 scratch report is tracked in the product tree;
- evidence filesystem operations retain an immediate same-user replacement
  window;
- repeat generation lacks an exclusive owner claim;
- fixture request waiters lack intrinsic timeout and waiter-count bounds.

The root problem is not eight unrelated conditionals. The implementation mixed
two different guarantees:

- deterministic local verification in a controlled development checkout; and
- tamper-resistant proof against an attacker who controls that checkout.

This redesign separates those guarantees and gives each component one explicit
responsibility.

## 3. Goals

- Preserve the public commands:
  - `pnpm test:m5a`
  - `pnpm test:m5a:coverage`
  - `pnpm test:m5a:canonical`
  - `pnpm test:m5a:repeat`
  - `pnpm m5a:audit`
- Preserve the exact canonical command order and exactly 20 fresh repeat
  attempts.
- Install network and child-process controls before any third-party package is
  loaded by the guarded process.
- Bind local evidence to one clean candidate, index snapshot, toolchain policy,
  command set, and evidence generation.
- Reject stale, incomplete, manually edited, cross-generation, or reused local
  evidence.
- Allow only expected `127.0.0.1` fixture and E2E infrastructure traffic; reject
  every observed non-loopback attempt.
- Keep production packages free of fixture capability, credentials, raw
  provider responses, and unexpected provider test assets.
- Remove pnpm path-algorithm duplication and raw YAML workflow scanning.
- Close all eight final review findings and all four deferred Minor items.
- Keep the implementation pure JavaScript/TypeScript and cross-platform across
  macOS, Windows, and Linux.
- Preserve the flat Provider Settings user experience and rerun its required
  desktop/mobile viewport checks in Task 17.

## 4. Non-goals

- The local gate is not an operating-system sandbox.
- The local gate does not defend against an attacker who can mutate the running
  Node process, replace the Node or Git binary, modify ignored `node_modules`
  during execution, or compromise the operating system.
- M5A local evidence does not complete M5 and does not replace missing M3/M4
  trusted evidence.
- This redesign does not add M5B-M5E provider capabilities.
- This redesign does not change Provider runtime contracts, credential
  ownership, Pipeline execution, Agent boundaries, or Renderer IPC.
- No new modal, nested window, settings route, or user-facing evidence UI is
  introduced.

## 5. Trust Model

### 5.1 Local assumptions

A local run assumes:

- the operating system, Node.js executable, and initial shell invocation are
  controlled by the developer;
- dependencies were installed with the committed lockfile;
- no same-user process actively changes the checkout, Git metadata,
  `node_modules`, or evidence directory during the run;
- native tooling behaves according to its documented interface.

Within those assumptions, the local gate detects:

- dirty or changed candidates;
- mismatched index snapshots;
- stale or reused evidence;
- command omission, reordering, mutation, or non-zero exit;
- unexpected child executable, entrypoint, or argument grammar;
- observed non-loopback network or DNS activity;
- malformed or incomplete workflow/toolchain policy;
- package inventory or sensitive-content violations;
- partial, duplicate, or cross-generation evidence.

### 5.2 Trusted assumptions

Trusted evidence is created only in GitHub Actions from:

- a clean checkout of the exact candidate SHA;
- Actions pinned by full immutable commit SHA;
- frozen lockfile installation;
- declared Node and pnpm versions;
- a unique `run_id`, `run_attempt`, job identity, and candidate tuple;
- attested evidence and package subjects.

Trusted validation rejects artifacts from a different candidate, run attempt,
job, platform lane, or evidence schema.

### 5.3 Explicit evidence labels

Every M5A evidence record contains:

```json
{
  "schema_version": 2,
  "trust_scope": "local-controlled-checkout-v1"
}
```

The audit reports two independent dimensions:

```text
local_status: LOCAL_PASS | LOCAL_FAILED
trusted_evidence_status: TRUSTED_EVIDENCE_BLOCKED | TRUSTED_EVIDENCE_PASS
```

A local record can establish only `LOCAL_PASS`. It cannot establish
`TRUSTED_EVIDENCE_PASS`, even when every local command succeeds.

## 6. Architecture

### 6.1 Stable entrypoints

The existing top-level scripts remain stable thin entrypoints. They parse CLI
arguments and delegate immediately to focused modules under `scripts/m5a/`.
There is one implementation path; the old monolithic branches are deleted after
the replacement passes.

```text
scripts/
  run-m5a-tests.mjs
  run-m5a-coverage.mjs
  run-m5a-canonical.mjs
  run-m5a-repeat.mjs
  m5a-audit.mjs
  m5a/
    bootstrap.mjs
    execution-context.mjs
    network-policy.mjs
    process-policy.mjs
    git-snapshot.mjs
    toolchain-policy.mjs
    evidence-schema.mjs
    evidence-store.mjs
    repeat-claim.mjs
```

The implementation plan may combine a pair of very small modules when their
responsibilities remain clear, but it may not recreate one shared gate
monolith.

### 6.2 Bootstrap

`bootstrap.mjs` and its bootstrap-only imports use only `node:*` modules and
local modules with the same restriction. It performs these operations in order:

1. resolve and realpath the repository root;
2. read `process.execPath` exactly once and realpath that snapshot;
3. copy allowed CLI arguments and child options into plain frozen data;
4. construct a minimal sanitized child environment;
5. install network, DNS, listen, and child-process controls;
6. dynamically import any module that can load a third-party dependency.

Bootstrap code never imports `yaml`, a test runner, Playwright, Electron,
esbuild, pnpm internals, or another package before step 5.

### 6.3 Immutable execution context

All downstream modules receive one immutable execution context. No policy
decision rereads ambient `process.env`, `process.execPath`, `PATH`, child option
getters, or mutable argument arrays.

The context contains:

- repository realpath;
- the one Node executable snapshot;
- one resolved Git executable realpath;
- the sanitized environment;
- allowed executable and Node-entrypoint identities;
- the candidate and safe index snapshot;
- the command-set digest;
- the toolchain-policy digest;
- the generation and run identifiers.

Only plain objects, arrays, strings, numbers, booleans, and null cross this
boundary. Context creation rejects accessors, proxies that throw, unexpected
keys, non-string environment values, and values outside documented bounds.

### 6.4 Process and network policy

The child-process wrapper snapshots command, arguments, options, environment,
`execArgv`, and `execPath` before authorization. The exact snapshots are passed
to the native call.

`fork()` always receives the bootstrap Node snapshot as an explicit `execPath`;
authorization checks that same value. A second read of `process.execPath` is
forbidden.

Executable policy is grammar-based:

- Node runs only exact allowed entrypoints with exact preload/import policy;
- esbuild runs only its bounded service grammar;
- Electron E2E runs only the exact Playwright Electron launcher, desktop
  working directory, and expected argument shape;
- shell execution, command strings, unknown options, and extra entrypoints are
  denied.

Playwright's Electron inspection transport is treated as explicit loopback E2E
infrastructure. It is admitted only during the Electron E2E phase and only with
the exact launcher grammar. It does not permit general Node entrypoints.

Network policy allows fixture listeners and requests only at `127.0.0.1` with a
valid non-zero application port. Expected Electron inspection setup may request
an ephemeral loopback port. Every observed hostname, wildcard bind, proxy,
external address, or non-loopback DNS operation increments the external count
and fails the phase.

### 6.5 Git snapshot

Bootstrap resolves Git once, freezes the realpath, and uses that absolute path
for every Git command. The Git environment:

- removes inherited `GIT_*` variables;
- disables system and global configuration for evidence commands;
- sets a deterministic locale and color policy;
- passes the repository root explicitly;
- never searches `PATH` again.

The candidate snapshot records:

- full `HEAD` SHA;
- full porcelain status including non-ignored untracked paths;
- `git ls-files -s` bytes and safe snapshot digest;
- lockfile digest;
- relevant workflow and policy source digests.

The local guarantee is consistency within a controlled run. Trusted CI also
requires the candidate to equal `GITHUB_SHA` in a clean checkout.

### 6.6 Candidate source and workflow policy

The source reader uses one bounded `git ls-tree -rz -l` operation. It parses and
validates the complete entry list before reading any blob:

- no more than 64 governed files;
- no more than 8 MiB total governed blob bytes;
- no path outside the exact policy allowlist;
- no duplicate or malformed tree entry.

Only after these checks pass does one `git cat-file --batch` operation read the
allowed blobs. The implementation never starts one process per file.

Workflow files are parsed semantically with `yaml` after guard installation.
The parser:

- uses decoded scalar values, so quoted and Unicode-escaped `uses` values count;
- rejects aliases, custom tags, duplicate keys, and multiple documents;
- walks every job and step;
- compares the exact normalized Action set and count with candidate-derived
  policy;
- requires full Action commit SHAs in trusted workflow lanes.

### 6.7 Installed tooling identity

The gate no longer predicts pnpm virtual-store directory names. After guard
installation, repository-scoped `createRequire()` resolves a package entry or
manifest. The gate then validates:

- realpath containment under the repository installation root;
- the nearest package manifest name and version;
- the committed root importer and lock snapshot;
- the virtual-store lock matching the committed lockfile;
- absence of unexpected symlink ancestry for the resolved target.

This works with Windows path limits and configured
`virtualStoreDirMaxLength` because the gate does not reproduce pnpm's naming
algorithm.

Local records include lockfile, pnpm version, and installation-state digests.
Trusted CI establishes dependency provenance by performing a fresh frozen
installation from the committed lockfile before execution.

### 6.8 Sensitive source and package policy

Semantic sensitive-property analysis runs over a bounded candidate-owned source
set: provider adapters, provider transport/composition, and package-verifier
owned modules. This preserves source-level binding names and avoids pretending
that arbitrary minified third-party JavaScript is statically provable.

The bounded string evaluator returns a finite set of possible strings and
supports:

- string literals;
- parenthesized expressions;
- string concatenation;
- template literals;
- conditional expressions;
- bounded logical and sequence expressions when all outcomes are finite.

Every possible property name is normalized and checked. An unknown or
budget-exhausted key in a provider header, request body, response capture, or
serialization assignment fails closed. Thus both branches of
`headers[flag ? "Author" + "ization" : "safe"]` are checked.

The sealed package scan separately verifies:

- the exact ASAR/package inventory and build-input manifest;
- absence of fixture package and fixture capability names;
- absence of credential values and known key formats;
- absence of raw provider response fields or captured payloads;
- absence of unexpected provider test assets and legacy-source runtime paths;
- production provider code and required runtime dependencies are present.

This is an accidental-sealing and build-integrity check for a controlled build,
not a JavaScript sandbox.

## 7. Evidence Lifecycle

### 7.1 Schema

Schema version 2 is exact-key validated. Canonical and repeat records include:

- schema version and trust scope;
- candidate and safe snapshot identity;
- generation ID and unique run ID;
- Node, pnpm, platform, and architecture;
- lockfile, toolchain policy, and command-set digests;
- command names, arguments, exit codes, and output digests;
- start/completion timestamps;
- loopback and external network counts;
- package scan result where applicable;
- final phase status.

Secrets, prompts, generated text/media, raw provider responses, signed URLs,
and credential references are forbidden.

### 7.2 State machine

Evidence generation follows:

```text
claimed -> canonical-running -> canonical-passed
        -> repeat-running -> repeat-passed -> audited
```

Any command, network, policy, snapshot, package, timeout, or write failure moves
the generation to a failed terminal state. A failed or partial generation never
contributes a PASS record.

### 7.3 Exclusive repeat claim

Repeat generation creates a claim atomically with exclusive-create semantics.
The claim contains a random owner token, candidate, generation, PID, and bounded
creation time.

- only the matching owner token may update or remove the claim;
- an active claim rejects a concurrent repeat;
- a stale claim is recoverable only after validating its bounded age and
  inactive process identity;
- cleanup after error, timeout, or cancellation is owner-checked;
- a losing process cannot delete another process's valid evidence.

### 7.4 Atomic storage

Every record is written to a same-directory temporary file, flushed, closed,
revalidated against the intended parent and target identity, and atomically
renamed. Before replacement, the store repeats containment, non-symlink, and
regular-file checks.

This narrows accidental and non-concurrent replacement errors. The local report
states explicitly that it does not eliminate an active same-user
descriptor-level replacement race.

Old schema records are rejected. There is no compatibility branch and no
automatic conversion.

## 8. Fixture Waiters

`ProviderFixtureServer.waitForRequests()` receives an explicit timeout or
deadline and supports cancellation. It:

- resolves after the requested count;
- rejects when the server closes first;
- rejects on timeout or abort;
- removes timers and listeners in every terminal path;
- enforces a small fixed maximum waiter count;
- remains deterministic under fake timers.

Cancellation tests synchronize on actual request receipt rather than sleeping
for a fixed duration.

## 9. Failure Semantics

All policy and evidence boundaries fail closed.

- Unknown keys or schema versions are invalid.
- Missing commands, reordered commands, duplicate runs, or reused run IDs are
  invalid.
- A changed candidate, index, lockfile, workflow policy, or command set
  invalidates the entire generation.
- Any external network attempt fails the phase even when the child exits zero.
- A denied child attempt fails the phase and is recorded without leaking full
  secrets or environment values.
- Package uncertainty in a governed provider-sensitive source is a package
  failure.
- Evidence cleanup failure is reported separately and cannot turn a failed run
  into PASS.

The audit output is deterministic and machine-readable. It reports blockers
without claiming trusted success from local evidence.

## 10. Testing Strategy

### 10.1 Focused RED tests

Each final review finding receives a failing regression test before its fix:

1. a changing `process.execPath` accessor cannot authorize and dispatch
   different executables;
2. a substituted `yaml` package cannot execute before guard installation;
3. fake `PATH` Git and inherited `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and related
   variables cannot change the frozen local snapshot;
4. Electron inspection arguments are accepted only for the exact E2E launcher
   and denied for every other Node entrypoint;
5. custom and Windows-like pnpm virtual-store layouts resolve without a copied
   path-length algorithm;
6. quoted and Unicode-escaped Action names are semantically counted;
7. a 65-entry policy tree is rejected after one listing operation and before
   any blob read;
8. conditional split `Authorization` and `raw_body` assignments fail package
   verification.

Minor regressions cover:

- claim ownership, contention, stale recovery, and losing-process cleanup;
- request waiter success, close, timeout, abort, capacity, and fake timers;
- pre-rename path identity revalidation;
- absence of the tracked Task 16 scratch report from the product commit.

### 10.2 Verification order

Implementation verification runs in this order:

1. focused M5A contract tests;
2. `pnpm typecheck`;
3. `git diff --check`;
4. `pnpm test:m5a`;
5. `pnpm test:m5a:coverage`;
6. `pnpm test:m5a:canonical`;
7. `pnpm test:m5a:repeat`;
8. desktop build and current-platform package;
9. package verification and smoke;
10. Electron Provider Settings E2E.

Provider adapter coverage remains at least 85% lines and 80% branches. Every
M5A network audit must report zero external attempts.

### 10.3 Task 17 regression and visual checks

Task 17 additionally runs:

- `pnpm check`;
- all M2, M3, and M4 local gates required by the approved plan;
- package verification and smoke;
- final full-diff review;
- Provider Settings inspection at `1280x800` and `390x844`.

The UI acceptance remains:

- one Settings page;
- one inline-expanded provider editor;
- adjacent Test and Save actions;
- no nested dialog, secondary window, horizontal overflow, clipping, or secret
  echo.

## 11. Trusted CI

The trusted lane uses the repository's existing full-SHA Action policy. M5A
evidence artifacts are uniquely named and selected by:

```text
candidate + workflow + run_id + run_attempt + job + platform
```

Collectors request only the current attempt's exact artifact names. They reject
missing, duplicate, cross-attempt, and cross-candidate lanes.

Trusted status requires:

- a clean `${{ github.sha }}` checkout for both push and pull-request
  workflows, using the synthetic merge commit for pull requests;
- frozen dependency installation;
- required local M5A commands;
- platform/package lanes required by the release plan;
- exact successful `m5a-contract` and `package` producer results;
- matching source digest, workflow SHA, run ID, run attempt, invocation ID,
  exact producer job, and workflow ref;
- exact evidence subject digests;
- successful attestation verification.

Budget-blocked, cancelled, skipped, expired, partial, or unrelated jobs remain
`TRUSTED_EVIDENCE_BLOCKED`.

## 12. Migration

The redesign replaces Task 16 in three independently reviewed implementation
units:

1. bootstrap, immutable execution context, process/network policy, and Git
   snapshot;
2. semantic toolchain/source policy, installed tooling resolution, sensitive
   scanning, fixture waiters, and repeat claim;
3. evidence schema/store/audit integration, old implementation removal,
   package verification, and trusted CI binding.

The public commands stay unchanged throughout. New schema evidence is generated
only after all replacement modules are connected. Old evidence is deleted or
ignored and cannot be accepted by the new audit.

The tracked Task 16 scratch report is removed from the product commit while the
ignored local coordination copy remains available to the SDD process.

Task 16 receives a fresh implementation review cycle against this specification.
Task 17 does not begin until every Critical and Important Task 16 finding is
closed or explicitly ruled non-load-bearing under this approved trust model.

## 13. Acceptance Criteria

The redesign is complete only when:

- all eight final Critical/Important findings have direct passing regression
  tests;
- all four deferred Minor items are fixed or explicitly represented by the
  approved local trust boundary;
- bootstrap loads no third-party package before guard installation;
- all child decisions use one immutable execution context;
- source policy bounds apply before blob reads and process fanout;
- workflow policy uses decoded YAML semantics;
- pnpm package identity does not derive virtual-store names;
- conditional sensitive properties are checked across every finite branch;
- schema version 2 evidence rejects old, stale, duplicate, dirty, partial, or
  cross-generation records;
- exactly 20 fresh repeat attempts pass;
- `pnpm test:m5a` and coverage pass with zero external attempts;
- build, package verification, smoke, and Provider Settings E2E pass;
- Task 17's M2-M4 regressions and both visual viewports pass;
- the report states `LOCAL_PASS / TRUSTED_EVIDENCE_BLOCKED` unless genuine
  matching trusted evidence exists;
- no result implies completion of M5B-M5E or M5 as a whole.
