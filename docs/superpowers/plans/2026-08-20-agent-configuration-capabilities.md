# Agent Configuration Capabilities Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make task templates, render styles, Memory, Knowledge, and Skills executable Agent capabilities with durable AgentRun state and evidence-driven automatic settlement.

**Architecture:** Existing configuration services remain authoritative. New strict onePix Tools expose typed task-template and render-style CRUD beside existing library Tools; a closed adapter admits those Tools to the manager/worker command registry. The orchestrator persists every meaningful run transition and emits bounded learning evidence that a two-phase settlement service may publish as Memory or draft Knowledge/Skill records.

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

### Task 3: Compose all configuration services into Agent execution

**Files:**
- Create: `apps/desktop/src/utility/agent/configuration-capabilities.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `packages/agent-execution/src/managed-start-port.ts`
- Modify: `resources/skills/*.v1.json`
- Test: `apps/desktop/test/utility/agent-configuration-capabilities.test.ts`
- Test: `packages/agent-execution/test/managed-start-port.test.ts`

**Interfaces:**
- Consumes: the shared task-template/render-style service ports, `LibraryManagementService`, and adapted command definitions.
- Produces: one immutable command catalog passed to each run plus Skill execution policies naming only registered commands.

- [ ] **Step 1: Write failing integration tests**

Prove real list/create/update/remove behavior, library draft creation, stale revision failure, approval denial before mutation, and that a Skill cannot name an unregistered configuration command.

- [ ] **Step 2: Verify RED**

Run: `CI=1 pnpm exec vitest run apps/desktop/test/utility/agent-configuration-capabilities.test.ts packages/agent-execution/test/managed-start-port.test.ts`

- [ ] **Step 3: Implement composition**

Construct shared service adapters from the same repository/compiler/project/library boundaries used by manual management. Pass adapted definitions into `ManagedAgentExecutionStartPort`. Extend only the built-in Skills that genuinely need configuration operations; do not grant every Skill every mutation.

- [ ] **Step 4: Verify GREEN**

Run the focused integration tests, Skill registry tests, and `CI=1 pnpm skill:check`.

---

### Task 4: Durable AgentRun snapshots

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

### Task 5: Evidence-driven automatic settlement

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

### Task 6: CLI, documentation, review, and release verification

**Files:**
- Modify: `packages/agent-execution/src/cli.ts`
- Modify: `docs/agent-planning.md`
- Modify: `README.md`
- Modify: `docs/superpowers/plans/2026-08-20-agent-configuration-capabilities.md`
- Regenerate: `resources/third-party/release/third-party.cdx.json`

- [ ] **Step 1: Add CLI capability assertions**

Update the catalog test to include exact configuration and library commands while keeping the CLI a bounded validator/catalog, not an unrestricted executor.

- [ ] **Step 2: Update architecture docs honestly**

Document the five resource families, approval matrix, durable ledger, settlement threshold, and the deterministic-vs-model-backed worker rule. Do not claim mid-run approval resume or arbitrary workflow synthesis.

- [ ] **Step 3: Run focused and full verification**

Run typecheck, Agent/Tool/Skill/library/template/style suites, supply-chain update/check, package configuration, and the full Vitest suite with required FFmpeg/Electron runtime assets.

- [ ] **Step 4: Request final code review and address verified findings**

Use the code-review workflow against the final diff, rerun affected tests after every accepted fix, then complete the plan checklist.

- [ ] **Step 5: Commit the completed increment**

Commit only after fresh verification evidence is green.
