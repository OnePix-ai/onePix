# Capability-Semantic Naming Design

**Date:** 2026-08-12
**Status:** Approved for implementation planning

## Context

onePix was built through numbered migration milestones. The milestone labels now
appear in active Vitest configurations, package scripts, runner modules, contract
tests, evidence schemas, generated evidence paths, and operational documentation.
Those assets are no longer temporary scaffolding: they enforce coverage,
candidate identity, network isolation, package policy, and release quality.

The active repository should describe lasting product capabilities rather than
the order in which those capabilities were migrated. Removing the files would
remove real quality gates. The safe change is therefore a behavior-preserving,
atomic semantic rename.

## Goals

- Remove numbered milestone names from active code, configuration, commands,
  tests, generated evidence paths, and current operational documentation.
- Replace the remaining active `migration` command and path names with durable
  quality and release terminology.
- Preserve every existing test selection, coverage boundary, threshold,
  timeout, candidate check, isolation policy, evidence validation rule, and
  fail-closed behavior.
- Make future capabilities discoverable by product responsibility instead of
  implementation chronology.
- Add a contract that prevents numbered milestone names from returning to the
  active surface.

## Non-goals

- Do not merge coverage configurations or generalize the specialized runners.
- Do not change production behavior, architecture, schemas beyond their naming
  identifiers, coverage thresholds, or release policy.
- Do not retain deprecated command aliases, wrapper scripts, symlinks, or
  fallback paths for the old names.
- Do not rewrite Git history.
- Do not rewrite historical plans, historical specifications, or completion
  audits. They remain records of the project state in which the old names were
  valid.

## Scope Boundary

### Included active surfaces

- root Vitest configuration profiles;
- root `package.json` commands;
- executable modules and declarations under `scripts/`;
- contract, integration, smoke, support, and fixture paths under `tests/`;
- active exported constants, types, schema identifiers, evidence fields, and
  generated evidence directories;
- current developer, release, and repository-operation documentation;
- active capability inventory and self-contained repository policy entrypoints;
- references from package, release, and aggregate quality gates.

### Preserved historical surfaces

- `docs/superpowers/plans/**`;
- historical specifications under `docs/superpowers/specs/**`, including this
  approved mapping design as the rationale for the transition;
- `docs/migration/*-completion-audit.md` and the final completion audit;
- Git commit messages and history.

Historical documents may continue to contain numbered milestone names and old
commands. They must be excluded explicitly from the active-name residue check.
The active `docs/migration/completion-inventory.json` is not a historical audit;
it moves to the quality documentation namespace and adopts capability IDs.

## Capability Taxonomy

| Historical label | Durable capability name |
| --- | --- |
| M0 | `compatibility-baseline` |
| M1 | `desktop-foundation` |
| M2 | `deterministic-core` |
| M3 | `media-resources` |
| M4 | `standard-pipeline` |
| M5A | `provider-core` |
| M5B | `workflow-providers` |
| M5C | `direct-media-providers` |
| M5D | `speech-providers` |
| M5E | `provider-verification` |
| consolidated M5 | `provider-platform` |
| M6A | `asset-pipeline` |
| M6B | `digital-human-pipeline` |
| M6C | `image-to-video-pipeline` |
| M6D | `action-transfer-pipeline` |
| consolidated M6 | `specialized-pipelines` |
| M7A | `history-storage` |
| M7B | `history-workbench` |
| M7C | `batch-creation` |
| M7D | `renderer-localization` |
| consolidated M7 | `desktop-workflows` |
| M8 | `release-hardening` |
| M9 | `agent-creation` |

Names use lower-case kebab case in paths and commands, and upper-case snake case
for exported constants. The capability terms above are the canonical mapping;
implementations must not invent shorter aliases.

## Naming Conventions

| Surface | Convention | Example |
| --- | --- | --- |
| Vitest coverage config | `vitest.<capability>.coverage.config.ts` | `vitest.deterministic-core.coverage.config.ts` |
| Package test command | `test:<capability>[:coverage\|repeat\|canonical]` | `test:provider-core:coverage` |
| Root runner | `scripts/run-<capability>-<purpose>.mjs` | `scripts/run-standard-pipeline-tests.mjs` |
| Capability module | `scripts/quality/<capability>/**` | `scripts/quality/release-hardening/check.mjs` |
| Contract test | `tests/contract/<capability>-*.test.ts` | `tests/contract/provider-core-gate-runner.test.ts` |
| Fixture directory | `tests/fixtures/<capability>/` | `tests/fixtures/image-to-video-pipeline/` |
| Exported constant | `<CAPABILITY>_<PURPOSE>` | `PROVIDER_CORE_COVERAGE_INCLUDE` |
| Generated evidence | `test-results/<capability>/` | `test-results/provider-verification/` |

The active repository-wide commands become:

- `migration:inventory` -> `quality:inventory`;
- `migration:scan` -> `quality:self-contained`;
- `scripts/migration/**` -> `scripts/quality/repository/**`;
- `docs/migration/completion-inventory.json` ->
  `docs/quality/capability-inventory.json`.

Current operational documents are renamed or updated to use the same
capability names. For example, active standard-pipeline verification and local
agent-creation release instructions must no longer expose M4 or M9 in their
paths or commands.

## Architecture and Data Flow

The execution model remains:

1. a root package command selects a product capability;
2. the capability runner verifies candidate identity and execution policy;
3. the runner invokes the same Vitest, Playwright, audit, package, or scanner
   workload as before;
4. the workload writes evidence under the renamed capability directory;
5. the capability audit validates the same evidence fields and digests;
6. aggregate release gates invoke the renamed capability commands in the same
   order with the same short-circuit behavior.

Every coverage profile remains a separate file. The exact `include`, `exclude`,
threshold, timeout, reporter, report-directory behavior, and test list are
preserved. Specialized runners remain specialized because they encode distinct
candidate, process, network, package, and evidence policies. This change does
not introduce a profile-driven mega-config or a generic gate engine.

## Evidence and Schema Handling

Active evidence schema and type identifiers adopt the capability names. Their
field structure, canonical serialization, digest inputs, trust checks, and
validation strictness do not change.

The capability inventory is the only schema exception. Its migration-specific
v1 shape becomes a durable v2 shape with ten `capability_groups`: the first five
individual capabilities, followed by `provider-platform`,
`specialized-pipelines`, `desktop-workflows`, `release-hardening`, and
`agent-creation`. It removes the migration task ID and historical audit anchors;
the owners, tests, gates, capability lists, and PASS status remain associated
with the same ten groups. No active inventory field may point back into
`docs/migration/**`.

Generated ignored evidence is recreated under the new directories. Any current
checked-in trusted record affected by an identifier or path rename must be
regenerated through its authoritative writer and revalidated through its
authoritative parser. Digest-bearing evidence must never be edited manually.

Historical audit documents and the evidence excerpts embedded in them remain
unchanged. They document completed milestone runs and are not accepted as
current release evidence.

## Atomic Migration Strategy

The implementation uses `git mv` for tracked path changes and updates all
imports, command references, declarations, schemas, tests, and operational docs
in the same branch. Old package commands and old executable entrypoints are
removed immediately; no compatibility layer is introduced.

The implementation may be split into reviewable commits by capability family,
but the branch is not eligible for merge until the repository contains a
single coherent naming system and all aggregate gates use only the new names.
No intermediate mixed-name state may reach `main`.

## Failure and Safety Rules

- A missing path update must fail through import resolution, an exact command
  contract, or the active-name residue scan.
- A changed test set, coverage boundary, threshold, timeout, reporter, phase
  order, candidate check, network restriction, or evidence predicate is outside
  this design and requires separate review.
- Existing parsers and scanners remain fail closed. Renaming must not add
  catch-and-ignore behavior or a fallback to an old path.
- Aggregate gates retain exact phase ordering and first-failure short circuit.
- Old command names must fail as unknown package scripts rather than redirecting
  to new commands.

## Verification Design

### Active-name residue contract

A repository contract scans active code, configuration, tests, fixtures, and
current operational documentation. It rejects numbered milestone path or
command forms such as `test:m2`, `vitest.m5a-*`, `scripts/m8/**`, milestone
constant prefixes, and active `migration:*` entrypoints.

The exclusions are fixed to the historical surfaces in this design. The test
must also include a synthetic forbidden file to prove the scanner detects a
violation; merely scanning a clean repository is not sufficient.

### Configuration equivalence contracts

Contracts lock every coverage profile's test list, source include/exclude set,
thresholds, timeout, reporters, and reports directory after the rename. Existing
runner and package contracts are renamed and continue to exercise candidate,
network, process, repeat, audit, package, and evidence behavior.

### Command contracts

The root package manifest is checked for the complete new command set and for
the absence of every old command. Aggregate gates are checked for exact new
phase commands, ordering, and first-failure short circuit.

### Final acceptance

The rename is complete only when all of the following pass on a clean tree:

- every renamed capability test and coverage command;
- all candidate, repeat, audit, package-policy, and evidence contracts;
- the full Vitest suite;
- root TypeScript typecheck;
- desktop build;
- package verifier and native smoke;
- `quality:inventory`;
- `quality:self-contained`;
- the active-name residue contract;
- `git diff --check` and final clean status after commit.

## Expected Outcome

The active repository presents onePix as a maintained product organized by
capabilities. Numbered milestones survive only in historical records, while all
executable interfaces, quality gates, and current documentation use stable
semantic names. Test and release behavior remains unchanged.
