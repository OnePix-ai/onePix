# Agent Configuration Capabilities Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make task templates, render styles, Memory, Knowledge, and Skills executable Agent capabilities with durable AgentRun state and evidence-driven automatic settlement.

**Architecture:** A single Utility-owned configuration service boundary remains authoritative for manual and Agent callers. New strict onePix Tools expose typed task-template and render-style CRUD beside existing library Tools; a closed adapter admits those Tools to an exact, approval-bound capability plan executed by manager/worker Agents. Model planning is proposal-only: it reads trusted bounded snapshots and produces exact typed command inputs before approval. The orchestrator persists every meaningful run transition and emits bounded learning evidence that a two-phase settlement service may publish as Memory or draft Knowledge/Skill records.

**Tech Stack:** TypeScript 7 strict mode, Zod 4, pnpm workspaces, Vitest, atomic JSON persistence, existing onePix domain/application/library/Tool/Skill/Pipeline packages.

**Spec:** `docs/superpowers/specs/2026-08-20-agent-configuration-capabilities-design.md`

## Global Constraints

- Product-facing copy is exactly `onePix` and `一素`.
- JSON artifacts are the first-release source of truth.
- Agent code cannot depend on Electron, React, Provider SDKs, or concrete storage.
- Agent planning, Tools, Skills, Memory, and Knowledge remain above and cannot bypass the deterministic Pipeline.
- All runtime behavior is test-first; unknown fields and unbounded/non-JSON inputs fail closed.
- Packaged resources are immutable; Skill activation and destructive Agent mutations require human approval.

---

### Task 1: Typed task-template and render-style Tools

**Files:**
- Create: `packages/tools/src/configuration-tools.ts`
- Modify: `packages/tools/src/index.ts`
- Test: `packages/tools/test/configuration-tools.test.ts`

**Interfaces:**
- Consumes: existing `taskTemplate*Schema`, `renderStyle*Schema`, and narrow injected service ports.
- Produces: `createConfigurationToolDefinitions(port)` returning eight validated `ToolDefinition` values.

- [ ] **Step 1: Write failing schema and delegation tests**

Test exact command IDs, bounded lists, strict create/update/remove inputs, revision conflicts, cancellation before delegation, keyed mutation metadata, read metadata, and output validation. Use a real in-memory port rather than asserting mock call counts alone.

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `CI=1 pnpm exec vitest run packages/tools/test/configuration-tools.test.ts`

Expected: FAIL because `createConfigurationToolDefinitions` is absent.

- [ ] **Step 3: Implement the narrow port and definitions**

Define:

```ts
export interface AgentConfigurationManagementPort {
  listTaskTemplates(projectId: string | undefined, signal: AbortSignal): Promise<readonly TaskTemplateRecordV1[]>;
  createTaskTemplate(input: TaskTemplateCreateInputV1, signal: AbortSignal): Promise<TaskTemplateRecordV1>;
  updateTaskTemplate(input: TaskTemplateUpdateInputV1, signal: AbortSignal): Promise<TaskTemplateRecordV1>;
  removeTaskTemplate(input: TaskTemplateRemoveInputV1, signal: AbortSignal): Promise<{ readonly removed: true }>;
  listRenderStyles(signal: AbortSignal): Promise<RenderStyleServiceCatalogV1>;
  createRenderStyle(input: RenderStyleCreateInputV1, signal: AbortSignal): Promise<RenderStyleRecordV1>;
  updateRenderStyle(input: RenderStyleUpdateInputV1, signal: AbortSignal): Promise<RenderStyleRecordV1>;
  removeRenderStyle(input: RenderStyleRemoveInputV1, signal: AbortSignal): Promise<{ readonly removed: true }>;
}
```

Read Tools use `approval: "never"`, `idempotency: "safe"`, and `sideEffect: "none"`. Mutation Tools use `approval: "conditional"`, `idempotency: "keyed"`, and `sideEffect: "local-write"`.

- [ ] **Step 4: Run Tool tests and typecheck to GREEN**

Run: `CI=1 pnpm exec vitest run packages/tools/test/configuration-tools.test.ts && CI=1 pnpm typecheck`

---

### Task 2: Closed Tool-to-Agent command adapter

**Files:**
- Create: `packages/agent-execution/src/tool-command-adapter.ts`
- Modify: `packages/agent-execution/src/index.ts`
- Modify: `packages/agent-execution/package.json`
- Test: `packages/agent-execution/test/tool-command-adapter.test.ts`

**Interfaces:**
- Consumes: validated `ToolDefinition`, Agent task/approval/signal context, and a bounded trace sink.
- Produces: `adaptToolDefinitionsForAgent(definitions, trace)` as immutable `AgentCommandDefinition[]`.

- [ ] **Step 1: Write failing adapter tests**

Cover metadata preservation, cancellation, derived stable Pipeline task identity, zero-authority Tool context, trace forwarding, schema validation, unsafe-idempotency rejection, and a real library draft-upsert Tool invocation.

- [ ] **Step 2: Verify RED**

Run: `CI=1 pnpm exec vitest run packages/agent-execution/test/tool-command-adapter.test.ts`

- [ ] **Step 3: Implement the adapter**

The adapter supplies empty artifact/use-case capability sets, a stable task-scoped budget account, a cancellation facade over the Agent `AbortSignal`, and a trace emitter. It never invents media authority. It accepts only safe/keyed Tools and maps Tool side effects without widening approval.

- [ ] **Step 4: Verify GREEN and existing command-registry regressions**

Run: `CI=1 pnpm exec vitest run packages/agent-execution/test/tool-command-adapter.test.ts packages/agent-execution/test/workspace-commands.test.ts`

---

### Task 3: Centralize authoritative configuration services and command composition

**Files:**
- Create: `packages/application/src/configuration/*.ts`
- Modify: `packages/application/src/index.ts`
- Create: `packages/contracts/src/configuration-utility.ts`
- Modify: `packages/contracts/src/utility.ts`
- Create: `apps/desktop/src/main/configuration-utility-client.ts`
- Create: `apps/desktop/src/utility/agent/configuration-capabilities.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Delete: `apps/desktop/src/main/task-template-service.ts`
- Delete: `apps/desktop/src/main/render-style-service.ts`
- Modify: `resources/skills/*.v1.json`
- Test: `packages/application/test/configuration-services.test.ts`
- Test: `packages/contracts/test/configuration-utility.test.ts`
- Test: `apps/desktop/test/utility/agent-configuration-capabilities.test.ts`
- Test: `apps/desktop/test/main/configuration-utility-client.test.ts`

**Interfaces:**
- Consumes: repository/compiler/project ports, `LibraryManagementService`, and adapted command definitions.
- Produces: one Utility-owned mutation boundary used by both manual RPC and Agent Tools, plus one immutable command catalog containing all five resource families.

- [ ] **Step 1: Write failing integration tests**

Prove the services are process-neutral, manual RPC and Agent Tools reach the same instances, real list/create/update/remove behavior, library draft creation, stale revision failure, approval denial before mutation, and that a Skill cannot name an unregistered configuration command. Prove Main no longer constructs a second writable task-template/render-style service.

- [ ] **Step 2: Verify RED**

Run: `CI=1 pnpm exec vitest run packages/application/test/configuration-services.test.ts packages/contracts/test/configuration-utility.test.ts apps/desktop/test/utility/agent-configuration-capabilities.test.ts apps/desktop/test/main/configuration-utility-client.test.ts`

- [ ] **Step 3: Implement composition**

Move the pure task-template/render-style orchestration into `@onepix/application` behind local ports. Construct those services once in Utility. Route manual Main IPC through a strict request-correlated Utility client, and route Agent Tools directly to the same service objects. Existing atomic repositories remain the JSON source of truth; do not leave a second writable service in Main. Build one closed Tool/command catalog for task templates, render styles, Memory, Knowledge, and Skills. Add a `configuration-management` Skill whose execution policy names only this catalog; do not grant media Skills configuration writes.

- [ ] **Step 4: Verify GREEN**

Run the focused integration tests, Utility runtime/client tests, Skill registry tests, and `CI=1 pnpm agent-skills:check`.

---

### Task 4: Exact model proposal and manager/worker capability execution

**Files:**
- Create: `packages/agent-contracts/src/configuration-plan.ts`
- Modify: `packages/agent-contracts/src/index.ts`
- Create: `packages/agent-runtime/src/configuration-planning-adapter.ts`
- Modify: `packages/agent-runtime/src/index.ts`
- Modify: `packages/agent-runtime/package.json`
- Create: `packages/agent-execution/src/capability-runner.ts`
- Modify: `packages/agent-execution/src/index.ts`
- Create: `apps/desktop/src/utility/agent/configuration-agent.ts`
- Test: `packages/agent-contracts/test/configuration-plan.test.ts`
- Test: `packages/agent-runtime/test/configuration-planning-adapter.test.ts`
- Test: `packages/agent-execution/test/capability-runner.test.ts`
- Test: `apps/desktop/test/utility/configuration-agent.test.ts`

**Interfaces:**
- Produces: `AgentConfigurationPlanV1` with exact typed command inputs and a canonical digest, plus an executor that maps approved plan steps to manager/worker tasks.

- [ ] **Step 1: Write failing proposal and execution tests**

Prove the model receives only bounded trusted catalog snapshots and portable command schemas; cannot mutate during planning; exact command inputs are validated before approval; plan digest changes with any command/input/dependency change; root approval must match the digest and exact command set; the manager schedules dependencies; child workers execute one admitted command each; configuration receipts are verified; and catalog registration alone is not treated as callable behavior.

- [ ] **Step 2: Verify RED**

Run the four focused suites.

- [ ] **Step 3: Implement proposal-before-effect execution**

Use the existing onePix model bridge for one bounded structured-output planning turn. Read catalogs through safe configuration/library commands, then supply their bounded snapshots to the model with no Tool, filesystem, Provider, session, handoff, or mutation authority. Validate and canonical-digest the exact proposed DAG. After explicit approval, use deterministic manager scheduling and one worker per step to execute only the plan-bound command/input through `AgentCommandRegistry`. A catalog-dependent mutation is re-planned when its expected revision is stale; it is never improvised after approval.

- [ ] **Step 4: Verify GREEN**

Run planning-adapter, command-registry, orchestrator, configuration-capability, and real library/configuration execution regressions.

---

### Task 5: Durable AgentRun snapshots

**Files:**
- Modify: `packages/agent-execution/src/orchestrator.ts`
- Create: `packages/agent-execution/src/run-store.ts`
- Modify: `packages/agent-execution/src/index.ts`
- Create: `apps/desktop/src/utility/agent/run-store.ts`
- Test: `packages/agent-execution/test/orchestrator.test.ts`
- Test: `apps/desktop/test/utility/agent-run-store.test.ts`

**Interfaces:**
- Produces: `AgentRunStorePort.get(runId)` and `put(run)`; Desktop stores strict atomic JSON snapshots in a confined root.

- [ ] **Step 1: Write failing ordering and corruption tests**

Assert initial running state is stored before `run.started`, every later event observes an equal-or-newer stored revision, awaiting approval is stored without an event, malformed/duplicate-key JSON fails closed, and atomic writes never expose partial data.

- [ ] **Step 2: Verify RED**

Run the two focused run-store suites.

- [ ] **Step 3: Implement store-first transitions**

Inject a required run store, persist before public emission, and persist terminal/awaiting states even when no event sink exists. Keep event sequence run-local.

- [ ] **Step 4: Verify GREEN**

Run orchestrator, managed-start, run-store, cancellation, and time-budget tests.

---

### Task 6: Evidence-driven automatic settlement

**Files:**
- Create: `packages/agent-execution/src/sedimentation.ts`
- Modify: `packages/agent-execution/src/contracts.ts`
- Modify: `packages/agent-execution/src/index.ts`
- Create: `apps/desktop/src/utility/agent/sedimentation-store.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `packages/agent-execution/test/sedimentation.test.ts`
- Test: `apps/desktop/test/utility/agent-sedimentation-store.test.ts`

**Interfaces:**
- Produces: strict `AgentLearningEvidenceV1`, a durable evidence store, and `AgentSedimentationService.recordCompletedRun(run, signal)`.

- [ ] **Step 1: Write failing policy tests**

Cover replay deduplication, distinct-run evidence counts, threshold behavior, template/style reference extraction, secret/path exclusion, automatic Memory publication, Knowledge/Skill draft-only publication, and settlement failure isolation.

- [ ] **Step 2: Verify RED**

Run the focused settlement suites.

- [ ] **Step 3: Implement the minimal policy**

Canonicalize only structural facts from completed runs. Default threshold is two distinct successful runs. Publish through the existing Agent library port. Never auto-activate a Skill or issue destructive configuration commands.

- [ ] **Step 4: Verify GREEN**

Run settlement, library Tool, library service, and managed Agent integration tests.

---

### Task 7: CLI, documentation, review, and release verification

**Files:**
- Modify: `packages/agent-execution/src/cli.ts`
- Modify: `docs/agent-planning.md`
- Modify: `README.md`
- Modify: `docs/superpowers/plans/2026-08-20-agent-configuration-capabilities.md`
- Regenerate: `resources/third-party/release/third-party.cdx.json`

- [ ] **Step 1: Add CLI capability assertions**

Update the catalog test to include exact configuration and library commands while keeping the CLI a bounded validator/catalog, not an unrestricted executor.

- [ ] **Step 2: Update architecture docs honestly**

Document the five resource families, approval matrix, durable ledger, settlement threshold, and proposal-before-effect planning rule. Do not claim mid-run approval resume or arbitrary workflow synthesis.

- [ ] **Step 3: Run focused and full verification**

Run typecheck, Agent/Tool/Skill/library/template/style suites, supply-chain update/check, package configuration, and the full Vitest suite with required FFmpeg/Electron runtime assets.

- [ ] **Step 4: Request final code review and address verified findings**

Use the code-review workflow against the final diff, rerun affected tests after every accepted fix, then complete the plan checklist.

- [ ] **Step 5: Commit the completed increment**

Commit only after fresh verification evidence is green.
