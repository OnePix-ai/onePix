# Task 7 independent final review

## Review pass 1 — `c62db833`

- Date: 2026-08-20
- Implementation base: `b325ed7c`
- Reviewed candidate: `c62db833`
- Whole-increment scan: `78ef8f4..c62db833`
- Verdict: **NEEDS CHANGES**

No Critical finding was identified. Three Important findings prevent approval.

## Important findings

### 1. The advertised Agent CLI entrypoint does not run on a supported Node 25 runtime

`package.json:64` exposes `pnpm agent:cli`, and both `README.md` and
`docs/agent-planning.md` advertise that command. The script invokes Node's loader
without TypeScript transformation. `scripts/onepix-agent.mjs:3` imports the public
`@onepix/agent-execution` index, whose transitive application imports reach the
parameter-property constructor at
`packages/application/src/configuration/task-template-service.ts:25`.

Fresh entrypoint evidence:

```text
CI=1 pnpm agent:cli capabilities
SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]: TypeScript parameter property is not supported in strip-only mode
Node.js v25.9.0
exit 1
```

The same entrypoint with Node TypeScript transformation enabled prints the exact
sorted 15-command/eight-Skill catalogue and exits 0. This proves that the catalogue
implementation itself is correct while the shipped package entrypoint is not. The
unit tests at `packages/agent-execution/test/cli.test.ts:82-168` call `runAgentCli`
directly and therefore cannot catch the packaging/runtime failure.

Required invariant: the documented package entrypoint itself must execute both
catalogue and validator-only modes on every supported runtime, and entrypoint-level
regression evidence must cover that boundary. The Task 7 report's line 119 statement
that the Node 25 strip-only failures are unrelated and out of scope is not tenable
while this public Task 7 CLI fails from the same incompatibility.

### 2. Library Skill validation and activation discard the reviewed Agent command catalogue

The initial Utility catalogue is correctly constructed with
`registeredExecutionCommands` at `apps/desktop/src/utility/index.ts:1068-1079`.
However, `UtilitySkillCatalogService` has no command-catalogue dependency. It creates
`SkillRegistry` without commands in constructor validation
(`apps/desktop/src/utility/libraries/service.ts:139-153`), record validation
(`:81-115`), and final activation (`:262-268`). `SkillRegistry` only checks
`execution.allowed_commands` when its optional command set exists
(`packages/skills/src/registry.ts:32-48,121-140`). The startup call at
`apps/desktop/src/utility/index.ts:1119` consequently replaces the initially closed
catalogue with a registry that no longer retains this check.

Fresh behavioral evidence constructed a Utility catalogue whose only reviewed Agent
command was `content.generate@1.0.0`, then validated and activated a local Skill with
`execution.allowed_commands=[shell.exec@1.0.0]`:

```json
{"issues":[],"active":{"allowed_commands":[{"id":"shell.exec","version":"1.0.0"}],"completion_artifact_kinds":["generated-content"],"max_retries":1,"max_turns":1,"worker_role":"worker"}}
```

The managed execution start port still closes over its own command registry, so this
is not a demonstrated authority escalation. It nevertheless makes an accepted,
active Library Skill non-executable and violates Task 7's executable-Skill boundary.

Required invariant: every Library Skill validation and activation path must retain
and validate against the same reviewed, versioned Agent command catalogue used by
execution; an unregistered command policy must not become valid or active.

### 3. A live renderer/Electron fixture still accepts a valid Skill without required execution policy

`apps/desktop/test/fixtures/renderer-layout-electron-preload.cjs:317-359` defines the
active packaged `library-management` Skill with `validation_issues=[]`, but its
manifest has no `execution`. The fixture's strict manifest validator still lists only
the old required keys at `:534-584`, and its semantic validator at `:725-737` checks
tools, pipeline, and retrieval scopes but does not validate execution commands or
bounds. This preload is used by the renderer-layout runtime and Electron suites,
including the configuration-libraries E2E flow.

The later invalid agent-draft fixture at `:964-983` also omits the now-required field,
although its unknown-tool status already makes that record invalid. More importantly,
the packaged active record demonstrates that a valid fixture still models execution
as optional. Therefore `task-7-report.md:125` overstates that no valid Skill fixture
remains without `execution`.

Required invariant: every fixture that represents a schema-valid Skill must carry an
explicit execution policy, and fixture-side strict validation must reject omitted or
unregistered execution commands rather than preserving the former optional model.
The report must describe the resulting coverage accurately.

## Confirmed requirements and checks

The following reviewed behavior is sound within the candidate:

- `runAgentCli` is validator-only and, when its module graph can load, emits the exact
  sorted 15-command/eight-Skill catalogue.
- `SkillManifestV1.execution` is schema-required; reviewed resource manifests contain
  explicit policies. The compiler compares every policy field exactly and does not
  derive Agent commands from `allowed_tools`.
- The packaged `library-management` policy is narrowly limited to the three Library
  commands, the configuration receipt artifact, its reviewed worker role, and bounds.
- SkillWorkbench preserves policy on edit and conflict handling, exposes explicit JSON
  for creation, and does not infer authority.
- The SBOM contains the new `@onepix/agent-execution@0.1.0` component; template and
  paired workflow check scripts are consistent. All four workflow compile/import
  scripts opt into the required Node transformation mode.
- Task 6's review remains approved and its ledger entry remains complete. Task 7 is
  correctly left pending; plan Steps 3-5 remain unchecked.
- The net architecture scan found no new Electron, React, provider-SDK, unrestricted
  filesystem, or renderer-to-Node boundary dependency in the core packages.

Fresh verification for this review:

```text
Focused Vitest command from task-7-report.md: 30 files / 322 tests passed
CI=1 pnpm typecheck: pass
CI=1 pnpm agent-skills:check: AGENT_SKILLS_CHECK_PASS manifests=8
CI=1 pnpm supply-chain:check: SUPPLY_CHAIN_CHECK_PASS components=265
CI=1 pnpm templates:check: 31 bundles / 186 logical files / 47 unique blobs
CI=1 pnpm workflow:compile:check: 29 entries verified
CI=1 pnpm workflow:import:check: 29 sources verified
git diff --check b325ed7c..c62db833: pass
git diff --check 78ef8f4..c62db833: pass
```

The first focused run had one timeout while a duplicate package-configuration process
from this review was running concurrently. The timed-out file passed 5/5 in isolation,
and the exact suite then passed 322/322 sequentially; this is review-induced resource
contention rather than a candidate regression.

I did not repeat the complete 8,310-test run. I checked the report's 250-persistent
arithmetic and reproduced representative root causes: loopback tests fail with
`listen EPERM 127.0.0.1`, package configuration fails on the absent reviewed native
artifact, and the Action Transfer frozen-input failure also occurs at the Task 6 base.
Those groups are legitimate environment/baseline classifications. The report is
appropriately explicit that the suite is not green and that its later watchdog run
did not complete. The Node 25 category cannot, however, be dismissed wholesale as
out of scope because Important finding 1 reproduces the same class at Task 7's public
CLI boundary.

## Decision

**NEEDS CHANGES.** Approval requires the three invariants above, focused regression
coverage at the affected real boundaries, correction of the remaining report
overstatements, and a scoped independent re-review. This review history must be
preserved when that re-review is appended.

## Review pass 2 — `1ae18cbf`

- Date: 2026-08-20
- Re-review base: `c62db833`
- Fix implementation: `ef9ba000`
- Fix report: `1ae18cbf`
- Verdict: **APPROVED**

No Critical or Important finding remains in the scoped fix. The three pass-1
invariants are closed as follows.

### Pass-1 finding 1 — resolved

The root `agent:cli` script now supplies Node's required
`--experimental-transform-types` option. The new regression test launches the real
package script as a child process; the pre-existing direct boundary assertion still
checks the complete exact sorted 15-command/eight-Skill value rather than weakening
the catalogue contract to a subset.

Fresh real-entrypoint evidence on Node 25.9.0:

```text
CI=1 pnpm agent:cli capabilities
exit 0; exact sorted 15-command / 8-Skill JSON emitted

CI=1 pnpm agent:cli validate /tmp/onepix-task7-review-valid-run.json
{"ok":true,"run_id":"run_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","schema_version":1,"tasks":1}
exit 0

CI=1 pnpm agent:cli run /tmp/onepix-task7-review-valid-run.json
Usage: onepix-agent capabilities | validate <run.json>
exit 2
```

Thus the public Node 25 boundary loads, validates only the explicitly named bounded
JSON artifact, and continues to reject an execution command. The temporary review
artifact was removed after the check.

### Pass-1 finding 2 — resolved

`UtilitySkillCatalogService` now requires a versioned command catalogue, parses and
copies its members, rejects empty/duplicate/oversized catalogues, freezes the copied
snapshot, and supplies that same snapshot to packaged validation, local validation,
and final replacement-registry construction. Production composition passes the
existing exact `registeredExecutionCommands` value, which is the 11 configuration
commands plus `pipeline.execute` and the three workspace commands.

The tests additionally mutate the caller-owned input after construction to prove the
service retained its captured snapshot, reject an unknown command in packaged and
local validation, retain the previous catalogue on failed activation, and exercise
the real Library service draft path. A fresh independent dynamic probe reproduced the
formerly accepted `shell.exec@1.0.0` candidate and now returned:

```json
{"issues":["skill.invalid_manifest"],"activation":"skill.invalid_manifest","active":null}
```

An unknown-command draft is therefore retained as invalid and cannot enter the
active dynamic catalogue.

### Pass-1 finding 3 — resolved

The live renderer/Electron preload now gives its packaged `library-management` Skill
the exact reviewed three-command execution policy and asserts the fixture manifest at
initialization. Its strict validator requires `execution`, closes commands over the
three versioned Library members, rejects duplicates and extra fields, and checks
completion-artifact, retry, turn, and worker-role bounds. The invalid Agent draft also
contains an explicit policy.

The socket-free VM test executes the actual preload and covers the exact valid policy
plus omitted execution, an extra field, unknown/duplicate commands, empty artifacts,
out-of-range bounds, and invalid worker role. The Electron assertion exercises the
same SkillWorkbench edit path when loopback is available. An exhaustive source scan
now finds no fixture or manifest-bearing source file with `allowed_tools` but no
`execution`; the only remaining match is the production validation service itself.

### Report and verification

`task-7-report.md` now accurately distinguishes the five previously observed Node 25
failures from the separately governed Agent CLI defect, records that the public CLI
defect was found and fixed, lists the complete scoped implementation inventory, and
no longer relies on the omitted live preload policy. It continues to state plainly
that the historical full suite was not green and was not rerun. Task 7 remains
pending in the ledger and plan Steps 3-5 remain unchecked, so the documentation does
not convert focused evidence into a full-suite claim.

Fresh scoped verification:

```text
CI=1 pnpm exec vitest run --maxWorkers=1 <the 31 paths recorded in task-7-report.md>
31 files passed / 328 tests passed
CI=1 pnpm typecheck
pass
CI=1 pnpm agent-skills:check
AGENT_SKILLS_CHECK_PASS manifests=8
CI=1 pnpm agent:cli capabilities
exit 0; exact sorted 15-command / 8-Skill catalogue emitted
git diff --check c62db833..ef9ba000
pass
git diff --check c62db833..1ae18cbf
pass
git diff --check b325ed7c..1ae18cbf
pass
```

The complete suite was deliberately not repeated for this narrow correction. No
dependency, SBOM, template, workflow resource, Task 6 runtime, renderer production,
or IPC surface changed in `c62db833..1ae18cbf`; the earlier verified checks and the
documented environmental/baseline classifications are unaffected.

## Final decision

**APPROVED.** Task 7 and the reviewed `78ef8f4..1ae18cbf` Agent configuration
capability increment satisfy the requested final gate, subject to the report's
honest existing statement that the repository-wide historical full suite is not
green for the separately isolated environment/baseline groups.
