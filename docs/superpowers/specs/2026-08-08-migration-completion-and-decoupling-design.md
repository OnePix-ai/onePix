# onePix Migration Completion and Decoupling Design

## Purpose

This work closes the migration that originated in Codex task
`019fe078-4053-7d01-9f44-0aa8e091a512`. The implementation already delivered
M0-M9 across the remote `main` history, but the current repository still
contains temporary agent artifacts, legacy source implementation characterization infrastructure,
commands that execute a sibling checkout, and documentation that presents the
legacy checkout as an active dependency.

The final repository must be independently buildable, testable, packageable,
and maintainable with Node.js, pnpm, Electron, TypeScript, repository-owned
fixtures, and repository-owned media/tooling inputs. The released application
must not bundle or invoke legacy source implementation. The legacy repository remains read-only
during this audit and is not a final build, test, or CI dependency.

## Confirmed Scope

- Preserve the reviewed migration specifications and implementation plans as
  engineering history.
- Remove transient SDD reports, nested worktrees, caches, generated evidence,
  build output, and stale local worktree metadata after their commits have been
  proven merged or patch-equivalent.
- Keep the legacy repository read-only. Do not amend, reset, clean, or commit in
  it.
- Preserve one historical source statement in the root `README.md`. Outside the
  README, repository content must not require or directly name the sibling
  repository.
- Move every compatibility test, comparator, fixture, Golden file, workflow
  input, and gate implementation required by onePix into TypeScript/JavaScript
  or static repository-owned data.
- Preserve observable behavior unless a reviewed compatibility fixture or
  existing TypeScript contract explicitly documents an intentional security
  divergence.
- Keep JSON task artifacts as the first-release source of truth.

## Current-State Evidence

The local `main` initially stopped at M1 commit `5fbd7dd`. Remote `main` already
contained the completed M2-M9 program and protected release fixes at
`63aaeea`; the local branch was safely fast-forwarded to that commit before this
document was written.

The source task records implementation through M9, including deterministic
pipelines, media rendering, provider adapters, speech, specialized workflows,
history, batch creation, localization, release hardening, and Agent-assisted
creation. It also records incomplete cleanup and repeated protected-CI repair.
Therefore task messages are discovery evidence, not completion evidence. Only
the current Git tree and fresh verification results can prove completion.

The pre-change tree contains these known cleanup and decoupling targets:

- ignored `.cache/` and `.worktrees/` directories occupying several gigabytes;
- committed `.superpowers/sdd/**` progress and task reports;
- the removed legacy source implementation's tests, scripts, Golden generators, and
  fixtures mixed together under its former ownership boundary;
- M3-M6 gate phases named for the retired source-specific test and lint tools;
- scripts that resolve a sibling checkout, accept a legacy reference-root
  environment variable, or run the retired environment, test, lint, and scenario programs;
- GitHub Actions steps that checkout the legacy repository or create a sibling
  symlink;
- workflow import write mode that can read the sibling checkout;
- migration documents and operational guides containing obsolete absolute and
  sibling paths.

## Chosen Approach

Use a self-contained cutover. Retain reviewed normalized results as immutable
compatibility fixtures, replace their legacy source implementation producers and validators with
TypeScript/Node implementations, and make every active gate consume only the
onePix tree. Do not vendor the legacy production source and do not retain a
legacy source implementation test environment.

Two alternatives were rejected:

1. Vendoring a legacy source snapshot would remove the sibling path but preserve two
   runtimes and allow the compatibility layer to drift into production.
2. Deleting only transient artifacts would leave normal development and CI
   dependent on a separately provisioned repository.

## Architecture

### 1. Migration inventory and evidence matrix

Create a machine-readable migration inventory plus a human-readable completion
audit. The inventory maps M0-M9 capabilities to their production owner, focused
tests, gate commands, fixtures, packaging boundary, and fresh verification
result. The audit must distinguish:

- `PASS`: directly proven by a fresh command or inspected artifact;
- `FAIL`: contradicted by current evidence;
- `NOT_AVAILABLE`: requires protected credentials, signing identities, or a
  different native target and is not locally claimable;
- `REPLACED`: a legacy legacy source implementation check whose behavior is now covered by named
  TypeScript contracts and frozen fixtures.

No milestone may be marked complete solely because a source-task message or old
report said it passed.

### 2. Compatibility asset cutover

Separate immutable data from executable characterization code:

- Move retained JSON, media, template, history, provider, and workflow fixtures
  to `tests/fixtures/compatibility/**` or an existing milestone-specific fixture
  directory when that directory is already the canonical consumer.
- Move retained Golden manifests to `tests/fixtures/compatibility/golden/**` and
  continue verifying every indexed file by SHA-256 before semantic parsing.
- Reuse `tests/support/semantic-comparator.ts` for path, timestamp, identifier,
  float, and allowlisted compatibility normalization. Extend it only through
  failing tests.
- Translate any still-unique legacy source implementation assertions into focused Vitest contract
  tests. Delete a legacy source implementation test only after its behavior appears in the evidence
  matrix with an exact TypeScript replacement.
- Treat fixture regeneration as a reviewed maintenance operation. Normal gates
  verify committed bytes and never need the legacy repository.

The compatibility layer remains outside production packages. Electron builder
and package scans continue rejecting legacy source implementation files, sibling paths, test grants,
and characterization material.

### 3. Self-contained gate orchestration

Keep milestone names and coverage/security thresholds stable, but replace
legacy phases with repository-owned checks:

- M3 verifies templates, media fixtures, FFmpeg supply-chain material, visual
  baselines, and migrated compatibility contracts using pnpm and Node.
- M4 verifies deterministic standard-pipeline Golden output, repeatability,
  network denial, coverage, and audit identity without creating a legacy source implementation
  snapshot.
- M5A-M5E verify provider mapping, fixture-only network behavior, repeats,
  package boundaries, media evidence, and trusted-evidence schemas without
  running legacy source implementation provider tests.
- M6A-M6D compare TypeScript outputs to committed compatibility fixtures; the
  `run-*-python.py` programs and legacy source implementation-side repeat hashes are removed.
- M7-M9 retain their existing TypeScript contracts, E2E coverage, release
  checks, and Agent safety scans while losing obsolete prerequisite phase names.

Gate audit schemas must version any intentional phase-list change. Tests must
reject stale schemas and prove the new self-contained sequence.

### 4. Workflow and resource ownership

`resources/workflows/source/**` is the only source inventory for normal workflow
compilation. `workflow:import:check` verifies repository-owned source and
manifest bytes. If an explicit reviewed import/update mode remains useful, it
accepts only a caller-supplied directory and must not default to or name the
legacy checkout.

GitHub Actions installs pnpm/Node/Electron/FFmpeg inputs required by onePix and
does not checkout, link, cache, or execute the sibling project. Protected
release behavior, three native targets, signing policies, candidate binding,
and evidence attestation remain unchanged.

### 5. Documentation and naming

The README receives the single historical statement naming the source project
and must describe the migration as complete when the final audit passes.
Operational links point to self-contained TypeScript verification.

Formal migration specifications and plans are retained, but obsolete commands,
absolute user paths, and direct sibling-repository names are rewritten as
historical descriptions or current onePix commands. Generated SDD reports are
removed because they duplicate Git history and are not authoritative.

All product-facing copy continues to use `onePix`, `一素`, `@onepix/*`, and
`ai.onepix.desktop` exactly.

## Data Flow

The final compatibility flow is:

1. A gate selects committed fixture and Golden manifests from the onePix tree.
2. SHA-256 verification proves the expected bytes were reviewed.
3. A TypeScript fixture runner executes the relevant domain, pipeline, provider,
   renderer, or persistence boundary offline.
4. The semantic comparator normalizes only explicitly unstable fields.
5. A contract test compares the normalized output and trace to the committed
   expected data.
6. The gate writes ignored local evidence bound to the current clean commit.
7. Package scans prove compatibility/test assets do not enter the application.

There is no runtime or test edge from onePix to a legacy-source interpreter or sibling
checkout.

## Error Handling and Safe Cleanup

- A missing replacement assertion blocks deletion of its legacy source implementation predecessor.
- A changed Golden file fails closed until its manifest hash and reviewed
  expectation are intentionally updated.
- Unexpected network access, subprocess execution, absolute paths, credentials,
  signed URLs, or output outside the test root fail the applicable gate.
- Protected CI evidence that cannot be produced locally remains
  `NOT_AVAILABLE`; local success must not be relabeled as trusted completion.
- Worktree directories and local scratch branches are removed only after an
  ancestor or `git cherry` patch-equivalence check against `main` proves that no
  unique work would be lost.
- Remote branches are outside cleanup scope.
- The legacy repository is inspected read-only and its status is recorded before
  and after the work to prove it was not modified.

## Test-First Implementation

Every runtime, script, or gate change follows red-green-refactor:

1. Add or update a Vitest contract that fails because a legacy source implementation phase, sibling
   path, stale schema, or uncovered legacy behavior still exists.
2. Run the focused test and record the expected failure.
3. Make the smallest self-contained implementation change.
4. Run the focused test and adjacent milestone tests.
5. Commit a coherent replacement before moving to the next boundary.

Pure deletion is permitted only when existing or newly added tests already prove
the retained behavior and static scans prove the deleted material is unused.

## Verification Strategy

Fresh completion evidence must include:

- clean `git status` apart from deliberately ignored local dependencies;
- a repository scan proving the root README is the only tracked file that names
  the source repository;
- a repository scan proving no active script, workflow, package, or test invokes
  the legacy source runtime or its environment/test/lint tools, a sibling checkout, or a legacy reference-root
  environment variable;
- `pnpm typecheck`;
- the complete Vitest suite and renderer-layout suite;
- M2-M9 focused contract, coverage, repeat, audit, and production-scan commands
  applicable to the current host;
- Electron desktop build;
- representative offline Electron E2E for Quick Create, specialized workflows,
  history, batch, localization, update settings, and Agent planning;
- `pnpm package:current` plus package verification and smoke checks;
- workflow policy tests proving three protected native targets without a legacy
  checkout;
- before/after read-only status evidence for the legacy repository;
- a final migration audit that maps every original requirement to the command,
  file, or artifact that proves it.

Protected signing, notarization, and cross-platform attestations are reported
honestly when unavailable locally. Their workflow configuration must still pass
the policy tests.

## Completion Criteria

The work is complete only when all of the following are true:

1. Local `main` contains the complete M0-M9 history and no unmerged unique work
   remains in migration worktrees.
2. onePix builds, tests, packages, and runs its offline E2E without the sibling
   repository and without legacy source implementation.
3. All compatibility assets and validation code required by active gates are
   owned by onePix.
4. Transient process directories, reports, generated evidence, and stale local
   worktree metadata are removed.
5. The root README is the only tracked file that names the source repository.
6. Production packages contain no legacy source implementation, migration-only assets, credentials,
   unrestricted filesystem grants, or sibling paths.
7. The legacy repository's working tree and commits are unchanged by this work.
8. The final completion audit contains fresh, requirement-by-requirement
   evidence and makes no unsupported trusted-CI claim.
