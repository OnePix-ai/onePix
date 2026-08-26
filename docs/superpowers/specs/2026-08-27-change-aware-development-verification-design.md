# onePix Change-Aware Development Verification Design

**Date:** 2026-08-27
**Status:** Approved direction, pending written-spec review
**Scope:** Local Agent development verification, affected-test selection, verification telemetry, and CI preflight routing

## 1. Problem

onePix currently uses milestone and release evidence gates as routine Agent task
completion checks. Those gates are correct for clean release candidates, but they
are too expensive for the edit-test loop and duplicate work when nested.

The current Agent Creation gate runs ten serial commands. It invokes the full
Release Hardening gate, then separately runs Agent E2E, packaging, supply-chain
verification, and audit. Release Hardening already runs typecheck,
supply-chain verification, two desktop builds, packaging, lifecycle checks,
performance checks, stability checks, and production scans. Several pipeline
gates similarly run typecheck and full Vitest before ending with `pnpm check`,
which repeats both operations.

The complete Electron E2E suite contains 47 tests across 19 files and uses one
worker. Running it for an isolated Agent contract, Renderer, localization, or
documentation change delays feedback without adding proportional confidence.

The development workflow needs a separate verification contract. It must select
tests from the actual change surface, explain every selection and omission, fail
closed for unknown or high-risk paths, and leave candidate-bound release evidence
unchanged.

## 2. Goals

- Preserve test-first development with the smallest relevant failing test in the
  edit loop.
- Give Agents one deterministic command for task-completion verification.
- Select unit, contract, layout, scan, build, and E2E checks from a reviewed
  repository-owned impact map.
- Run each planned command at most once per verification session.
- Make the selected scopes, commands, reasons, durations, and results visible.
- Keep the existing Agent Creation, Pipeline, Release Hardening, package,
  supply-chain, and trusted CI evidence commands strict and available.
- Escalate safely when a change cannot be classified or touches a verification,
  security, packaging, dependency, or release boundary.
- Establish enough telemetry to tune the impact map using measured misses rather
  than intuition.

## 3. Non-goals

- Do not weaken, rename, or silently cache existing candidate-bound gates.
- Do not allow development cache entries to satisfy local-fresh or trusted audit
  evidence.
- Do not make Playwright locally parallel by default. Electron test isolation must
  be demonstrated separately before changing `workers: 1`.
- Do not infer source-to-test relationships from imports at runtime in the first
  release. The reviewed impact map is the source of truth.
- Do not modify the legacy implementation or introduce it into the released
  application.
- Do not rewrite historical implementation plans. New plans and Agent behavior
  follow the new repository policy.

## 4. Alternatives Considered

### 4.1 Agent instructions only

Adding prose that asks Agents to run fewer tests is inexpensive, but selection
will drift between tasks and cannot be contract-tested. This is useful as a
behavioral front door, not as the enforcement mechanism.

### 4.2 Move every expensive check to CI

This maximizes local speed but delays important feedback, consumes remote runner
capacity, and is unsuitable for uncommitted task work. It also does not solve
duplicate commands inside composite gates.

### 4.3 Reviewed impact map plus one verification runner

This is the selected approach. Repository instructions define when the runner is
used; the runner classifies paths, creates an explainable execution plan, and
runs the plan. CI reuses the same classifier. Release gates remain separate.

## 5. Verification Levels

The repository recognizes four levels with distinct authority:

| Level | Entry point | Trigger | Authority |
|---|---|---|---|
| Focused | Direct Vitest or Playwright command | During TDD | Developer feedback only |
| Task | `pnpm verify:task` | Once after the final task change | Development completion evidence |
| Integration | `pnpm verify:full` | PR, merge queue, main, or scheduled run | Integration preflight |
| Candidate | Existing milestone and release gates | Clean committed candidate or approved release | Existing local-fresh/trusted evidence |

`verify:task` is the default Agent completion command. A normal Agent task does
not run a Candidate gate merely because it changed Agent-related code.

`verify:full` is not a release gate. It runs repository-wide static and unit
checks plus complete E2E when explicitly selected, but it does not mint or
replace package, supply-chain, stability, or trusted release evidence.

## 6. Architecture

### 6.1 Components

```text
Git candidate and working-tree changes
                  |
                  v
          change collector
                  |
                  v
       reviewed impact classifier
                  |
                  v
         verification planner
          /       |        \
     commands   reasons   escalation
          \       |        /
                  v
          serial task runner
                  |
                  v
      versioned development report
```

The initial implementation uses focused modules:

```text
scripts/quality/development-verification/
  change-set.mjs
  impact-map.mjs
  planner.mjs
  runner.mjs
  report.mjs
scripts/run-development-verification.mjs
```

Responsibilities are kept separate:

- `change-set.mjs` obtains bounded, normalized repository-relative paths.
- `impact-map.mjs` owns reviewed path rules, scopes, checks, and escalation flags.
- `planner.mjs` produces a deterministic, deduplicated command plan without
  executing processes.
- `runner.mjs` executes the immutable plan, stops on failure, and records timing.
- `report.mjs` validates and writes a canonical development-only JSON report.
- The top-level script parses CLI arguments and connects the modules.

### 6.2 Change collection

The task verifier supports both committed and uncommitted work. By default it
collects the union of:

1. paths changed between `merge-base(HEAD, base)` and `HEAD`;
2. staged paths;
3. unstaged paths;
4. non-ignored untracked paths.

Renames contribute both old and new paths. Deleted paths are classified by their
former path. Paths are decoded from NUL-delimited Git output and must be unique,
normalized, repository-relative, and free of `..` traversal.

The default base is resolved in this order:

1. explicit `--base <ref>`;
2. `origin/main` when it resolves locally;
3. `main` when it resolves locally;
4. `HEAD` for a repository without either ref.

No network fetch is performed by the verifier.

### 6.3 Impact map

Rules are ordered from most specific to most general. Each matched rule adds one
or more scopes. All matching scopes are retained; the first match does not hide
other impacts.

| Path class | Required task checks |
|---|---|
| Documentation only | `git diff --check`; documentation-owned contract tests when mapped |
| `packages/agent-contracts`, `agent-planning`, `agent-execution`, or `agent-runtime` | package tests, Agent-related contract tests, typecheck |
| Agent Renderer UI or localization | focused Renderer tests, Renderer layout, typecheck |
| Agent Main, Preload, Utility, or IPC | focused Desktop tests, typecheck, desktop build, Agent Planning E2E |
| Provider settings or provider registry | focused Provider tests, typecheck, relevant Provider Settings E2E |
| Templates, fonts, visual fixtures, or visual baselines | template checks and visual E2E |
| Shared contracts, persistence schemas, or deterministic pipeline boundaries | deterministic-core tests, affected consumer tests, typecheck |
| Electron startup, navigation, session isolation, global E2E fixtures, or Playwright config | typecheck, build, complete E2E |
| Lockfile, workspace config, Electron builder config, release, package, supply-chain, or quality-gate implementation | escalate development checks to Integration and report the named Candidate gate requirement |
| Unclassified production source | typecheck, full Vitest, build, complete E2E |

Documentation-only classification applies only when every changed path is
documentation or ordinary Markdown. Changes to plans/specifications that also
alter executable fixtures, generated manifests, quality inventories, or workflow
contracts are classified by those executable paths as well.

The impact map includes an explicit rule for its own implementation and contract
tests. Changing the classifier, planner, command catalog, or report schema forces
`verify:full` so a faulty selector cannot approve itself using only focused tests.

### 6.4 Command catalog and planning

Impact rules refer to command identifiers rather than shell strings. The command
catalog stores executable and argument arrays, working directory, supported
platforms, evidence authority, and dependency identifiers. Shell command strings
are not accepted.

The planner:

1. sorts and classifies the changed paths;
2. combines every scope's required command identifiers;
3. expands command dependencies;
4. removes duplicate identifiers;
5. sorts commands by a reviewed stable order;
6. records every path/rule/reason that selected each command;
7. applies escalation rules;
8. returns immutable plain data.

Initial task-mode ordering is:

1. formatting and generated-source checks;
2. focused unit and contract tests;
3. typecheck;
4. production and architecture scans;
5. desktop build when required;
6. focused layout, visual, and E2E checks.

Commands run serially in task mode. This avoids Electron fixture collisions and
keeps failure attribution simple. Independent non-Electron checks may be made
parallel in a later measured change.

### 6.5 CLI contract

The initial public commands are:

```text
pnpm verify:changed [-- --base <ref>] [--explain]
pnpm verify:task [-- --base <ref>] [--explain]
pnpm verify:full [-- --explain]
```

`verify:changed` and `verify:task` initially share the same planner. The separate
names communicate intent and leave room for an interactive watch-oriented fast
mode later without changing the completion contract.

The initial `verify:full` command set is exact and intentionally smaller than a
release gate:

1. `git diff --check`;
2. generated Agent skill, media fixture, template, and workflow compile checks;
3. `pnpm typecheck`;
4. `pnpm test`;
5. `pnpm quality:self-contained`;
6. `pnpm build`;
7. `pnpm test:renderer-layout`;
8. `pnpm test:e2e`.

Visual baseline comparison remains a scoped check because its platform-reviewed
artifacts have separate policy. Packaging, supply-chain generation, recovery,
performance, long-run stability, and Release Hardening remain Candidate checks.

`--explain` prints the plan but executes nothing. Normal execution prints the
same plan before the first command. An empty change set runs `git diff --check`
and reports `NO_RUNTIME_CHANGE`; it does not silently claim a full pass.

Unknown flags, missing base refs, invalid Git output, unknown command IDs,
unsupported platforms, or malformed plans fail before execution.

Task planning never launches a Candidate gate automatically. When a changed path
requires one, the plan runs Integration checks and records the exact command in
`candidate_requirements`, such as `pnpm release-hardening:gate`. The Agent must
state that requirement and run it only after reaching the existing clean-candidate
boundary. Ordinary task plans have an empty `candidate_requirements` array.

### 6.6 Development report

Every non-explain run writes a development-only report under:

```text
test-results/development-verification/latest.json
```

The canonical report contains:

```text
schema_version
mode
base
head
dirty
changed_paths
scopes
escalation
candidate_requirements
commands[]:
  id
  executable
  args
  reasons
  started_at
  completed_at
  duration_ms
  exit_code
  status
local_status
trust_scope: development-feedback-v1
```

The report never contains command output, environment values, credentials, file
contents, or provider responses. It is ignored build output and is not accepted
by Candidate audits.

The first implementation records telemetry but does not reuse cached results.
Content-addressed development caching is deferred until measured command timing
shows that selection alone is insufficient. This keeps cache invalidation out of
the initial correctness boundary.

## 7. Agent Development Policy

`AGENTS.md` gains a concise verification section:

- During TDD, run only the smallest focused failing test and its direct
  regression set.
- After the final code change, run `pnpm verify:task` once.
- Do not run full E2E, packaging, Release Hardening, Agent Creation, performance,
  stability, or supply-chain evidence gates during an ordinary task unless the
  verifier escalates, the task changes those systems, or the user explicitly
  requests them.
- Any code change after a pass invalidates the relevant result; rerun the task
  verifier.
- Completion reports list executed and omitted checks with their reasons.
- Candidate and trusted release requirements continue to override this
  development policy when the task is explicitly a release or evidence task.

New implementation plans reference this policy instead of embedding broad,
duplicated completion command lists.

## 8. CI Routing

CI consumes the same change classifier but retains separate authority.

### 8.1 Pull requests

A lightweight preflight job obtains the pull-request base/head change set and
runs the Integration plan selected by the classifier. High-risk or unclassified
changes run complete E2E. Ordinary scoped changes run the relevant E2E files.

The initial workflow is read-only, triggers for pull-request `opened`,
`synchronize`, and `reopened` events, and exposes a stable preflight job even
when only documentation changed. The documentation-only job runs the explained
plan and formatting checks so branch protection receives a conclusive result.

Windows visual comparison runs when either:

- the change classifier selects the visual scope; or
- the existing reviewed-baseline label event explicitly requests it.

The label path must remain available even when no visual file changed. Therefore
the implementation uses a job-level condition fed by the classifier rather than
a workflow-level `paths` filter that could suppress labeled review events.

### 8.2 Main and scheduled validation

A scheduled workflow and an explicit manual dispatch run `verify:full`, including
all 47 Electron E2E tests. Main may run the same Integration check if repository
policy requires it, but release publication remains in the existing manually
approved Desktop package workflow.

The existing Desktop package evidence workflow, legal approval inputs, native
matrix, attestations, and Release Hardening audit are unchanged.

## 9. Failure and Escalation Behavior

- The runner stops after the first failed command and writes the partial report.
- A focused failure does not automatically run broader suites; the failure is
  fixed and the affected plan is rerun.
- An unknown changed production path escalates to full Vitest, build, and complete
  E2E.
- A changed verification selector escalates to `verify:full`.
- A Candidate-sensitive change records the named Candidate command but never
  starts it implicitly from a dirty development checkout.
- A release or evidence command requested from a dirty worktree continues to fail
  under its existing clean-candidate policy.
- Missing platform-specific prerequisites produce a clear unsupported-platform
  failure. They are not reported as skipped passes.
- The runner must terminate child processes cleanly and propagate signals.

## 10. Security and Trust Invariants

- Renderer, IPC, Provider-secret, deterministic Pipeline, and filesystem
  boundaries remain unchanged.
- The verifier executes only reviewed executable/argument arrays from the command
  catalog.
- Changed paths and report fields are bounded before storage or display.
- Development reports cannot be consumed by Agent Creation, Release Hardening,
  package, supply-chain, or trusted evidence audits.
- Candidate gates retain their clean commit, candidate SHA, evidence freshness,
  command order, and trusted CI binding requirements.
- CI continues to pin third-party Actions by immutable commit SHA.

## 11. Test Strategy

Implementation follows test-first development.

### 11.1 Change-set contracts

- committed, staged, unstaged, untracked, renamed, and deleted paths are united;
- NUL-delimited unusual filenames are handled without shell parsing;
- escaped, absolute, duplicate, oversized, or malformed paths fail closed;
- explicit and fallback base resolution is deterministic and offline.

### 11.2 Impact-map contracts

- each documented path class selects the exact expected scopes;
- documentation-only changes never select runtime E2E;
- Agent Main/Utility/IPC changes select Agent Planning E2E;
- global Electron and E2E fixture changes select complete E2E;
- release, lockfile, and quality-selector changes escalate;
- unknown production paths escalate;
- rule order and command identifiers are stable.

### 11.3 Planner contracts

- duplicate commands collapse to one execution;
- dependency expansion and stable order are exact;
- every command has at least one human-readable reason;
- explain mode performs no command execution or report write;
- malformed definitions fail before a child process starts.

### 11.4 Runner and report contracts

- commands run serially and stop at first failure;
- exit code and duration are recorded;
- signals and spawn errors fail the run;
- the canonical report contains only the approved schema;
- the trust scope is always `development-feedback-v1`;
- no report can satisfy existing Candidate audit parsers.

### 11.5 Repository integration

- package scripts expose the three public commands;
- `AGENTS.md` contains the development-versus-candidate policy;
- workflow contracts preserve the reviewed Windows baseline label path and
  release workflow invariants;
- one documentation-only fixture, one Agent Renderer fixture, one Agent Utility
  fixture, and one high-risk fixture prove end-to-end plan selection.

## 12. Rollout

### Phase 1: Local policy and selector

- Add the development verification modules and contract tests.
- Add the three package scripts.
- Update `AGENTS.md` and development documentation.
- Record command timing without result caching.
- Keep every existing Candidate gate unchanged.

### Phase 2: PR and scheduled integration

- Reuse the classifier in a lightweight CI preflight.
- Route scoped E2E on pull requests.
- Preserve explicitly labeled Windows visual review.
- Add scheduled and manual complete Integration verification.

### Phase 3: Measured gate deduplication

- Review collected durations and duplicate command identifiers.
- Model composite Candidate gates as a command DAG only where existing evidence
  contracts can be preserved exactly or deliberately versioned.
- Add development-only caching only if selection and deduplication do not meet
  latency targets.

Each phase is independently reversible. Phase 1 provides the primary local
efficiency gain without changing release authority.

## 13. Success Criteria

- Documentation-only verification P95 is below 15 seconds.
- Package-only task verification P95 is below 90 seconds.
- Ordinary Desktop or Agent UI task verification P95 is below 5 minutes.
- An ordinary task selects no more than three E2E files unless a documented
  escalation rule applies.
- Each planned command executes at most once per verification session.
- Full E2E runs once per scheduled/full integration candidate rather than after
  every local task change.
- Less than 2% of failures found by complete Integration verification are due to
  a missing impact-map relationship; every miss adds a regression fixture.
- Existing release, package, supply-chain, stability, and trusted audit contract
  tests remain unchanged and green through Phases 1 and 2.

## 14. Delivery Boundary

The first implementation plan covers Phase 1 completely and Phase 2 only where
the current GitHub workflow contracts can preserve required checks and baseline
review behavior. Phase 3 remains a separate, metrics-driven change because it
alters candidate evidence orchestration.

No implementation may claim that faster development verification replaces a
release gate. The final user-facing completion report must state which
verification level ran and whether Candidate evidence was intentionally out of
scope.
