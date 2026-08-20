# Task 4 Report: Exact Configuration Proposal and Capability Execution

## Summary

Task 4 is implemented on base `77a63f4` in implementation commit `8940e6f`.
Independent-review fixes are implemented in `012db1f`.

onePix now has a strict proposal-before-effect path for the closed task-template,
render-style, Memory, Knowledge, and Skill command catalog. A single no-authority
model turn receives only a bounded trusted catalog snapshot, portable command
schemas, the goal, and the budget. It returns an exact typed DAG whose canonical
digest binds every command, version, input, dependency, step identity, catalog
digest, budget, and goal. The model is not available to approved execution.

After an explicit root grant matches the plan digest, budget, and exact set of
effect-bearing commands, `AgentCapabilityRunner` re-reads the same query-bound
catalog snapshot and conservatively returns `replan_required` on drift. It then
uses the existing `AgentExecutionOrchestrator` and `AgentCommandRegistry` with a
deterministic manager and one pre-bound child worker per step. Each worker can
issue its exact command/input once, and keyed commands derive stable unique
idempotency keys from the plan digest and step identity. Completion requires a
validated command-specific receipt and a verified `configuration-receipt`
artifact.

Utility constructs one `ConfigurationAgent` from the Task 3 command registry,
the packaged `configuration-management` Skill policy, and the existing dynamic
model-provider host. `propose` and `executeApproved` are separate methods over
the same authoritative services. Registration remains inert. This task adds no
renderer filesystem access, arbitrary IPC, second configuration service, or
second mutation path.

The approved execution boundary now pre-admits every registered input and the
statically knowable one-command-per-step tool budget before a catalog read. The
configuration-planning model path uses a strict Agent session usage owner, the
existing resource-usage recorder/store, and the same explicit development-only
fixture guard as creative planning.

## Files

### Strict proposal contracts

- `packages/agent-contracts/src/configuration-plan.ts`
- `packages/agent-contracts/src/index.ts`
- `packages/agent-contracts/test/configuration-plan.test.ts`

The contract admits only the eleven Task 3 configuration/library command IDs at
version `1.0.0`. Goals, descriptions, catalog arrays, portable schemas, steps,
dependencies, individual JSON inputs, and complete documents are bounded. The
complete planning request and plan candidate are limited to 1 MiB, individual
step inputs to 512 KiB, catalogs to 500 entries per collection, and plans to 64
steps. Unknown fields, duplicate commands/steps/dependencies, unknown
dependencies, cycles, non-JSON values, unsupported commands, and digest drift
fail closed.

`AgentConfigurationCatalogSnapshotV1` includes a strict portable query identity
`{ library_scope, project_id? }`. The catalog digest therefore distinguishes
otherwise identical global/project or project-selection snapshots. No path,
secret, credential, provider, or arbitrary text field is admitted by this query.

### One-turn planning adapter

- `packages/agent-runtime/src/configuration-planning-adapter.ts`
- `packages/agent-runtime/src/index.ts`
- `packages/agent-runtime/test/configuration-planning-adapter.test.ts`

`OpenAiAgentsConfigurationPlanningAdapter` follows the existing onePix
`Agent`/`Runner`/`OnePixAgentsModelProvider` bridge. It uses exactly one turn,
temperature zero, tool choice `none`, `store: false`, empty Tools/handoffs/MCP
servers, disabled sensitive tracing, and caller cancellation. It captures only
command references and Zod input validators; no Tool definitions, execute
functions, registry, mutation port, filesystem authority, session, conversation,
or provider credentials enter the model request.

The portable JSON Schema projection intentionally over-approximates Zod unions
using merged optional object properties because the repository subset has no
union keyword. This projection is model guidance only. The registered Zod input
schema remains authoritative and every proposed input is validated before the
canonical digest is created.

### Deterministic manager/worker runner

- `packages/agent-execution/src/capability-runner.ts`
- `packages/agent-execution/src/contracts.ts`
- `packages/agent-execution/src/index.ts`
- `packages/agent-execution/test/capability-runner.test.ts`

The runner validates the frozen plan and approval before the stale read or any
effect. Approval rejects missing commands and supersets. Registry and Skill
admission are checked independently. A catalog mismatch returns the typed
`{ status: "replan_required", reason: "catalog_changed" }` result before an
orchestrator or worker can mutate state.

Command output first passes the registered output schema and then a
command-specific receipt classifier. `library.draft-upsert` requires `applied`;
`library.change-request` treats its intended `approval_required` result as a
successful request-registration receipt; `conflict` and `invalid` never complete
a step. Configuration CRUD/list and `library.read` rely on their registered
strict output schemas, with semantic failure statuses rejected. Receipt payloads
stay in bounded command observations; artifacts contain only their canonical
digest and bounded metadata.

`agentApprovalGrantSchema` now permits an empty `approved_commands` array. This
is a least-authority adjustment required by the brief's exact-set rule: a plan
containing only `list`/`read` commands has an empty set of effect-bearing
commands, so its exact root grant must also be empty. Duplicate and oversized
grants remain invalid, and an empty grant cannot authorize a write.

### Utility composition

- `apps/desktop/src/utility/agent/configuration-agent.ts`
- `apps/desktop/src/utility/agent/e2e-fixture-configuration-planning.ts`
- `apps/desktop/src/utility/agent/runtime-factory.ts`
- `apps/desktop/src/utility/task-resource-usage.ts`
- `apps/desktop/src/utility/index.ts`
- `apps/desktop/test/task-resource-usage.test.ts`
- `apps/desktop/test/utility/agent-service.test.ts`
- `apps/desktop/test/utility/configuration-agent.test.ts`

The catalog port performs only safe adapted reads through the same Task 3
`AgentCommandRegistry`: task-template list, render-style list, and bounded
Knowledge/Memory/Skill reads. Model-visible records are projected to IDs, kinds,
revisions, status, and update times; library bodies are not included. Catalog
queries are stored in a bounded 128-entry digest map so execution re-reads the
same scope/project selection. Missing or evicted mappings throw before effects;
different empty global/project snapshots have different digests and re-check
their own query.

`AgentRuntimeFactory.configurationPlanning` was the smallest correct extension
needed to reuse provider selection without duplicating it in Utility. Each
proposal retains the current provider lease, constructs the existing onePix
model bridge, wraps the resolved text port with the exact strict
`agent_session_id` usage owner, and releases the lease in `finally`. The command
catalog is captured without execute functions, and the usage owner is never
placed in model instructions or user input.

Configuration planning begins and finishes the existing provisional Agent
usage lifecycle and settles its bounded observations into the existing
`TaskResourceUsageStore` under a stable typed task ID derived from the owner.
Settlement includes active start/stop and actual model generation
request/response observations. A partial store failure retains the inactive
session, locks it to the original target task, and permits an idempotent retry;
cross-task retries fail closed. The factory surfaces a fixed settlement failure
even when planning also fails, so usage loss cannot be hidden by the primary
error.

The typed deterministic configuration fixture is selected only when the same
explicit development + fixture flags select the creative fixture. It never
retains a provider. Packaged mode ignores it, and an explicitly selected fixture
configuration without the typed port fails closed. Utility supplies the real
fixture alongside the creative fixture.

Utility resolves the real packaged Skill execution policy and constructs the
real agent from `configurationCapabilities.commands` and
`configurationCapabilities.commandRegistry`. The test suite exercises a real
`LibraryManagementService` mutation through those Task 3 capabilities and
proves proposal itself performs no mutation.

The instance is intentionally retained at the Utility composition root with no
new IPC in Task 4. It is not yet exposed as a conversational settings surface;
future exposure must reuse this instance/API rather than create another service
or writer.

## RED

All four required test files were created before production implementation.
The initial focused run failed as intended: 4 files failed and 13 tests failed
because the proposal contract, planning adapter, capability runner, Utility
agent, and their exports did not exist.

Additional TDD cycles supplied focused evidence for reviewed semantics:

- schema-valid configuration/library conflict results initially completed a
  step; the targeted receipt tests failed before the command-specific classifier
  was implemented;
- `library.change-request` initially rejected its valid `approval_required`
  registration result; one targeted test failed before the classifier was split
  by command;
- the real Task 3 catalog/service integration test failed before the safe-read
  catalog port existed;
- query binding failed in 2 files / 4 tests: strict catalog parsing rejected the
  new query field and identical empty global/project snapshots had the same
  digest;
- closed command admission and complete-document limits failed in 1 file / 2
  tests before the eleven-command schema and 1 MiB bound were implemented;
- the read-only exact-grant test failed in 1 file / 1 test because the shared
  approval schema required at least one approved command.

The independent-review repair followed new RED/GREEN cycles:

- a valid first write followed by a schema-invalid input initially executed the
  first command and read the catalog; the regression failed until the registry
  exposed a validation-only admission method and the runner preflighted all
  inputs;
- an underfunded two-step plan initially committed its first command before the
  orchestrator exhausted the budget, and an underfunded model candidate was
  accepted; both boundaries now reject before catalog/effect or approval;
- adding the strict usage owner initially produced 9 schema/composition failures;
  production planning then failed lifecycle tests until provider text was
  wrapped and begin/release/finish/settle ordering covered success, error, and
  cancellation;
- the development configuration fixture initially retained the production
  provider, and Utility did not supply a typed fixture; both regressions failed
  before the shared guard and deterministic fixture were composed;
- `settlePlanning` was absent in the recorder, then initially removed its
  session before asynchronous observations completed. A fault-injected RED
  proved partial persistence was lost. A second RED proved a retry could switch
  target tasks. Settlement now deletes only after complete persistence and
  binds retries to the original task;
- settlement failures initially leaked the underlying persistence message and
  were hidden by a simultaneous planner failure. Two runtime-factory RED cases
  now require one fixed lifecycle error while preserving internal causes.

The first `pnpm exec` retry attempted an interactive dependency-state repair and
did not reach Vitest. All recorded RED/GREEN evidence below uses `CI=1`, which
executes the installed workspace test runner without that prompt.

## GREEN

Fresh final focused and related verification after the review fixes:

```text
CI=1 pnpm exec vitest run \
  packages/agent-contracts/test/configuration-plan.test.ts \
  packages/agent-runtime/test/configuration-planning-adapter.test.ts \
  packages/agent-runtime/test/model-bridge.test.ts \
  packages/agent-runtime/test/openai-agents-planning-adapter.test.ts \
  packages/agent-execution/test/capability-runner.test.ts \
  packages/agent-execution/test/contracts.test.ts \
  packages/agent-execution/test/orchestrator.test.ts \
  packages/agent-execution/test/managed-start-port.test.ts \
  packages/agent-execution/test/tool-command-adapter.test.ts \
  packages/agent-execution/test/workspace-commands.test.ts \
  apps/desktop/test/utility/configuration-agent.test.ts \
  apps/desktop/test/utility/agent-service.test.ts \
  apps/desktop/test/task-resource-usage.test.ts \
  apps/desktop/test/utility/agent-configuration-capabilities.test.ts \
  apps/desktop/test/utility/library-service.test.ts \
  packages/application/test/configuration-services.test.ts \
  packages/tools/test/configuration-tools.test.ts \
  packages/tools/test/library-tools.test.ts

18 files passed, 209 tests passed
```

This selection covers the existing planning adapter and model bridge, Agent
contracts, orchestrator, managed start port, workspace commands, Tool adapter,
Utility Agent runtime factory, real resource-usage storage, Task 3 configuration
composition, application configuration services, configuration/library Tools,
and the real library service.

Required checks:

```text
CI=1 pnpm typecheck
tsc -p tsconfig.json --noEmit --pretty false

CI=1 pnpm agent-skills:check
AGENT_SKILLS_CHECK_PASS manifests=8

git diff --check
passed
```

## Controller Rulings Applied

- Planning is proposal-only. There is no model call after approval.
- The model has zero Tool, handoff, MCP, session, filesystem, provider-secret,
  or mutation authority.
- The complete exact DAG is validated and canonical-digested before approval.
- Planner inputs are normalized by the private registered schemas before that
  digest, without mutating the model output object.
- Root approval matches digest, budget, and the exact effect command set;
  supersets are rejected and read-only plans use an exact empty grant.
- Public approved execution revalidates every frozen input and rejects a
  statically insufficient tool budget before catalog freshness work or effects.
- Catalog drift invalidates the whole plan before any mutation.
- Catalog digests bind normalized library scope and optional project selection,
  preventing cross-query map collisions.
- Manager scheduling is deterministic; every frozen step has one child worker,
  one command reference, and one exact input.
- Stable keyed idempotency identities derive from plan digest plus step identity.
- Configuration Skill admission and `configuration-receipt` completion are both
  required.
- Semantic conflict/invalid results fail; the normal library change-request
  `approval_required` receipt succeeds.
- Utility uses the Task 3 command catalog/services and the existing provider
  selection/lease lifecycle. No second service, IPC, or writer was added.
- Paid configuration planning is measured through the existing resource usage
  store, while the explicit development fixture remains offline and provider-free.

## Self-review

- Authority: planner code contains no registry or executable command closure;
  execution code contains no planner/model reference.
- Admission order: digest, approval, registry, Skill, complete input-schema, and
  deterministic tool-budget checks occur before the catalog stale read; stale
  read occurs before orchestrator construction and effects. The input checks
  return frozen normalized JSON only for comparison and do not rewrite the plan.
- Catalog identity: strict query fields contain only typed scope/project IDs.
  Unknown, evicted, or process-lost query mappings fail closed with zero writes.
- Registration: constructors inspect metadata only. Safe catalog reads occur
  only when `propose` is called; provider leases are retained only for the
  actual proposal.
- Determinism: canonical plans sort step/dependency set-like ordering; manager
  selection and task/command/idempotency identities are deterministic.
- Receipts: registered output validation, semantic classification, canonical
  digesting, and artifact verification are separate gates. Later dependents do
  not execute after a failed receipt.
- Budgets/cancellation: orchestrator time/tool/turn limits and caller
  cancellation remain authoritative; pre-aborted execution returns cancelled
  without a catalog read or command call. Impossible tool-call budgets are
  rejected before any partial execution.
- Usage lifecycle: production configuration planning strictly parses a stable
  owner, wraps the exact retained text port, releases its provider lease, stops
  active timing, and persists provisional observations on success, error, and
  cancellation. Partial persistence remains retryable only against its bound
  task target; a fixed error prevents silent settlement loss.
- Fixture policy: development fixture selection is explicit and offline;
  packaged selection always uses the provider path and ignores injected fixture
  ports.
- Package boundaries: exports contain contracts, narrow ports, the adapter, and
  the runner only. Concrete Utility storage/service composition remains in the
  Desktop package.
- Scope: Tasks 5–7, durable run persistence, automatic learning settlement,
  CLI, and conversational IPC were not implemented.

## Interface Adjustments

- `apps/desktop/src/utility/agent/runtime-factory.ts` was added to the brief's
  effective change set so configuration planning can reuse the existing
  provider-selection and lease lifecycle. Duplicating provider selection in
  Utility would have created a second model path.
- `AgentConfigurationPlanningRequestV1` now carries a strict
  `agent_session_id`. It is lifecycle metadata for the existing resource usage
  recorder and is deliberately excluded from all model-visible prompt content.
- `AgentTaskResourceUsageRecorder.settlePlanning` is a narrow extension of the
  existing recorder and store rather than a parallel ledger. It commits bounded
  provisional observations under a typed derived task and supports idempotent
  same-target recovery after partial store failure.
- `AgentCommandRegistry.validateInput` is a validation-only admission API. It
  returns normalized frozen JSON but exposes neither registered definitions nor
  command execution authority.
- `packages/agent-execution/src/contracts.ts` now permits an empty root command
  grant so exact-set approval works for a zero-effect read-only plan.
- `packages/agent-runtime/package.json` did not require modification because it
  already declared every direct dependency used by the new adapter:
  `@onepix/agent-contracts`, `@onepix/model-ports`, `@openai/agents`, and `zod`.

## Commits

- `8940e6f` — `feat: add exact configuration capability runner`
- `012db1f` — `fix: close configuration capability runner review gaps`
- report commit — the commit containing this report

## Open Issues

- Task 4 does not expose a new configuration Agent IPC or conversational UI.
  The fully composed Utility instance is ready for a later approved surface;
  that surface must reuse it.
- Catalog query-to-digest mappings are intentionally bounded and in-memory in
  this non-durable task. An evicted mapping or Utility restart prevents an old
  plan from executing and requires re-proposal. Task 5 owns durable AgentRun
  state; no permissive fallback was added here.
- The portable schema subset cannot exactly encode Zod unions. The model sees a
  conservative object projection, while the private registered Zod schema is
  the final authority before digest and again at command execution.
- A failed usage-store settlement remains in bounded in-memory provisional state
  for explicit same-target retry and is surfaced to the caller. Durable recovery
  across Utility restarts is outside Task 4; no silent discard or permissive
  cross-target fallback is used.
