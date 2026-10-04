# Agent-native Generation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade onePix from single-turn Agent planning to a tested manager/worker execution kernel with executable workflow/file commands and integrate it into the existing approved Pipeline start boundary.

**Architecture:** `@onepix/agent-execution` owns strict JSON run contracts, the task ledger, manager scheduling, worker isolation, and command admission. Commands depend on ports rather than Node or Pipeline implementations; Utility supplies a confined workspace adapter and the existing typed Pipeline start port, while the current `Direct | Agent` renderer remains the peer entry surface.

**Tech Stack:** TypeScript 7, Zod 4, Vitest 4, Node.js 24, pnpm 11, Electron 43, existing onePix Pipeline and Agent packages.

## Global Constraints

- Product-facing copy uses exactly `onePix` and `一素`.
- Domain, application, Pipeline, model-port, and Agent contracts do not depend on Electron, React, Provider SDKs, Node filesystem implementations, or concrete storage.
- Renderer receives no Node, arbitrary IPC, Provider secret, FFmpeg, or unrestricted filesystem authority.
- Agent planning, workers, tools, and Skills cannot bypass the deterministic Pipeline kernel.
- JSON task artifacts remain the source of truth.
- Paths are relative to one allocated run workspace; absolute paths, traversal, symlinks, URLs, and unallocated writes are rejected.
- The manager schedules effects; deterministic commands execute them.
- No backwards-compatibility requirement constrains the new V1 Agent execution contract.

## File structure

- `packages/agent-execution/src/contracts.ts`: strict run, task, decision, command, observation, and result schemas.
- `packages/agent-execution/src/command-registry.ts`: immutable command metadata and Skill admission.
- `packages/agent-execution/src/workspace-commands.ts`: confined list/read/write commands over an abstract workspace port.
- `packages/agent-execution/src/pipeline-command.ts`: typed `pipeline.execute` command over `AgentExecutionStartPort`.
- `packages/agent-execution/src/orchestrator.ts`: manager scheduling, worker execution, task ledger, budgets, cancellation, and completion checks.
- `packages/agent-execution/src/managed-start-port.ts`: existing Agent approval-to-start integration using one manager and one worker delegation.
- `packages/agent-execution/src/cli.ts`: JSON artifact validation and command catalog CLI boundary.
- `apps/desktop/src/utility/agent/workspace.ts`: Node adapter that confines atomic operations below a run root.
- `scripts/onepix-agent.mjs`: repository CLI entry.

---

### Task 1: Strict Agent execution contracts

**Files:**
- Create: `packages/agent-execution/package.json`
- Create: `packages/agent-execution/src/contracts.ts`
- Create: `packages/agent-execution/src/index.ts`
- Create: `packages/agent-execution/test/contracts.test.ts`
- Modify: `package.json`

**Interfaces:**
- Produces: `agentRunRequestSchema`, `agentTaskSchema`, `agentRunSchema`, `managerDecisionSchema`, `workerDecisionSchema`, `commandRequestSchema`, and inferred TypeScript types.
- Consumes: `budgetPolicySchema`, Domain Skill/Tool references, and `agentExecutionRequestSchema`.

- [x] **Step 1: Write failing schema tests**

Test a valid two-task dependency graph, reject cycles, duplicate task IDs, unknown keys, absolute paths, a worker command outside the task allowlist, and a completed run without required artifacts.

- [x] **Step 2: Run the contract test and observe the missing package failure**

Run: `pnpm exec vitest run packages/agent-execution/test/contracts.test.ts`

Expected: FAIL because `@onepix/agent-execution` does not exist.

- [x] **Step 3: Implement strict bounded schemas**

Use prefixed IDs (`run_`, `agtask_`, `cmd_`), maximum 128 tasks, 32 dependencies per task, 64 commands per Skill, 128 observations, and closed discriminated unions. Add graph validation in `parseAgentRunRequest(value)` after Zod parsing.

- [x] **Step 4: Verify contracts**

Run: `pnpm exec vitest run packages/agent-execution/test/contracts.test.ts`

Expected: PASS.

### Task 2: Command registry and confined workspace commands

**Files:**
- Create: `packages/agent-execution/src/command-registry.ts`
- Create: `packages/agent-execution/src/workspace-commands.ts`
- Create: `packages/agent-execution/test/workspace-commands.test.ts`
- Modify: `packages/agent-execution/src/index.ts`

**Interfaces:**
- Produces: `AgentCommandDefinition`, `AgentCommandRegistry`, `AgentWorkspacePort`, `createWorkspaceCommandDefinitions()`.
- Commands: `workspace.list@1.0.0`, `workspace.read-text@1.0.0`, and `workspace.write-text@1.0.0`.

- [x] **Step 1: Write failing command tests**

Assert stable catalog ordering, schema rejection, Skill allowlist denial, UTF-8 byte bounds, write allocation checks, digest output, and cancellation forwarding.

- [x] **Step 2: Run and observe missing exports**

Run: `pnpm exec vitest run packages/agent-execution/test/workspace-commands.test.ts`

Expected: FAIL on unresolved command registry exports.

- [x] **Step 3: Implement registry and port-backed commands**

The registry snapshots definitions and exposes `execute(request, context)` only after matching the task's allowed command references. `workspace.write-text` requires a keyed idempotency value and a path listed in `allocated_write_paths`.

- [x] **Step 4: Verify workspace commands**

Run: `pnpm exec vitest run packages/agent-execution/test/workspace-commands.test.ts`

Expected: PASS with zero real filesystem writes.

### Task 3: Pipeline command and manager/worker orchestration

**Files:**
- Create: `packages/agent-execution/src/pipeline-command.ts`
- Create: `packages/agent-execution/src/orchestrator.ts`
- Create: `packages/agent-execution/test/orchestrator.test.ts`
- Modify: `packages/agent-execution/src/index.ts`

**Interfaces:**
- Produces: `createPipelineCommandDefinition(start)`, `AgentManagerDecisionPort`, `AgentWorkerDecisionPort`, `AgentExecutionOrchestrator.run(request, options)`.
- Consumes: existing `AgentExecutionStartPort.start(request, { idempotency_key })`.

- [x] **Step 1: Write failing orchestration tests**

Cover two independent worker delegations, dependency ordering, command allowlist denial, deterministic event order, cancellation, retry ceiling, budget ceiling, worker completion, manager synthesis, and refusal to finish without required artifacts.

- [x] **Step 2: Run and observe missing orchestrator failure**

Run: `pnpm exec vitest run packages/agent-execution/test/orchestrator.test.ts`

Expected: FAIL on missing `AgentExecutionOrchestrator`.

- [x] **Step 3: Implement the minimal bounded manager loop**

The manager may delegate only declared tasks. A worker receives one task and requests one admitted command per turn. Completed observations are immutable; retries create new attempts; the manager cannot self-approve or inject command output.

- [x] **Step 4: Verify orchestration**

Run: `pnpm exec vitest run packages/agent-execution/test/orchestrator.test.ts`

Expected: PASS.

### Task 4: Executable Skill catalog and managed start integration

**Files:**
- Create: `packages/agent-execution/src/managed-start-port.ts`
- Create: `packages/agent-execution/test/managed-start-port.test.ts`
- Modify: `resources/skills/action-transfer.v1.json`
- Modify: `resources/skills/asset-based.v1.json`
- Modify: `resources/skills/batch.v1.json`
- Modify: `resources/skills/digital-human.v1.json`
- Modify: `resources/skills/image-to-video.v1.json`
- Modify: `resources/skills/script-to-video.v1.json`
- Modify: `packages/skills/src/manifest.ts`
- Modify: `packages/skills/test/skill-registry.test.ts`
- Modify: `apps/desktop/src/utility/index.ts`

**Interfaces:**
- Produces: manifest `execution` policy with worker role, turn/retry ceilings, completion artifact kinds, and allowed commands; `ManagedAgentExecutionStartPort` implementing `AgentExecutionStartPort`.
- Consumes: `DesktopAgentExecutionStartPort` as the child command implementation.

- [x] **Step 1: Write failing manifest and managed-start tests**

Require every built-in Skill to expose `pipeline.execute`; verify one approved M9 bundle becomes one manager-owned task, one worker command, and the same deterministic Pipeline task ID.

- [x] **Step 2: Run focused tests and observe failures**

Run: `pnpm exec vitest run packages/skills/test/skill-registry.test.ts packages/agent-execution/test/managed-start-port.test.ts`

Expected: FAIL until execution policies and managed start exist.

- [x] **Step 3: Implement and wire the managed boundary**

Wrap `agentStart` before injecting it into `AgentPlanningCoordinator`. Keep Pipeline start idempotency and cancellation behavior unchanged; add manager/worker trace events without exposing them to Renderer as raw payloads.

- [x] **Step 4: Verify Agent planning plus execution integration**

Run: `pnpm exec vitest run packages/agent-execution/test packages/agent-planning/test apps/desktop/test/utility/agent-service.test.ts`

Expected: PASS.

### Task 5: Node workspace adapter and CLI artifact boundary

**Files:**
- Create: `apps/desktop/src/utility/agent/workspace.ts`
- Create: `apps/desktop/test/utility/agent-workspace.test.ts`
- Create: `packages/agent-execution/src/cli.ts`
- Create: `packages/agent-execution/test/cli.test.ts`
- Create: `scripts/onepix-agent.mjs`
- Modify: `package.json`

**Interfaces:**
- Produces: `NodeAgentWorkspace`, `runAgentCli(args, io)`, commands `agent:cli capabilities` and `agent:cli validate <run.json>`.

- [x] **Step 1: Write failing adapter and CLI tests**

Reject traversal, absolute paths, symlink escape, oversized content, unknown CLI commands, and invalid JSON run artifacts. Verify atomic write/read/list and stable capability JSON.

- [x] **Step 2: Run focused tests and observe missing implementations**

Run: `pnpm exec vitest run apps/desktop/test/utility/agent-workspace.test.ts packages/agent-execution/test/cli.test.ts`

Expected: FAIL.

- [x] **Step 3: Implement the adapter and CLI**

Use `open`/`lstat`/`realpath` checks below one explicit root, write a sibling temporary file then rename, and never accept a root from a run artifact. The CLI reads only the explicitly named JSON input and does not execute Provider or Pipeline effects.

- [x] **Step 4: Verify CLI and filesystem confinement**

Run: `pnpm exec vitest run apps/desktop/test/utility/agent-workspace.test.ts packages/agent-execution/test/cli.test.ts && pnpm agent:cli capabilities`

Expected: PASS and deterministic JSON output.

### Task 6: Documentation and full verification

**Files:**
- Modify: `docs/agent-planning.md`
- Modify: `README.md`

**Interfaces:**
- Documents: Direct/Agent peer entrances, manager/worker authority, command catalog, file policy, CLI, recovery, and verification.

- [x] **Step 1: Update user and architecture documentation**

Replace planning-only claims with the manager/worker execution model and include exact CLI examples.

- [ ] **Step 2: Run focused and project checks**

Run: `pnpm exec vitest run packages/agent-execution/test packages/skills/test packages/agent-planning/test apps/desktop/test/utility/agent-workspace.test.ts apps/desktop/test/utility/agent-service.test.ts`

Run: `pnpm typecheck`

Run: `pnpm agent-skills:check`

Run: `pnpm test`

Expected: all commands PASS.
