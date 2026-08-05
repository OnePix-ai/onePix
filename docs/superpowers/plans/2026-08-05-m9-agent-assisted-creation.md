# M9 Agent-assisted Creation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an optional, local-first Agent planning flow that produces one reviewable typed creation request and can start exactly one existing deterministic Pipeline task only after explicit approval.

**Architecture:** The framework-neutral `@onepix/agent-contracts` and new `@onepix/agent-planning` package own schemas, context assembly, validation, replay, and the planning state machine. A single isolated `@onepix/agent-runtime` adapter uses the OpenAI Agents SDK only to obtain structured planning candidates through the existing text-generation port; Utility owns persistence and orchestration, while Main and Preload expose a closed capability surface and Renderer adds one inline Direct/Agent flow.

**Tech Stack:** TypeScript 7, Zod 4, Vitest 4, Electron 43, React 19, OpenAI Agents SDK TypeScript 0.13.5, pnpm 11, Playwright 1.61.

## Global Constraints

- Pin `@openai/agents` at `0.13.5` inside `@onepix/agent-runtime`.
- The SDK receives no onePix media Tool implementations, filesystem capability, shell capability, credential resolver, MCP server, sandbox, or Pipeline state writer.
- SDK telemetry and hosted tracing are disabled; onePix emits its existing redacted local trace format instead.
- Direct creation remains fully functional when the Agent is disabled or unavailable.
- Planning is off by default and performs zero network access until the user invokes `Plan` with an enabled Provider.
- Every collection and every UTF-8 payload has an explicit upper bound.
- A real Pipeline task ID does not exist until an approved plan is submitted to the deterministic application use case.
- A successful bundle contains exactly one typed deterministic creation request.
- Approval binds the plan ID, complete bundle digest, current context digest, budget, and user decision.
- Replay never calls the model again.
- `pnpm-workspace.yaml` `allowBuilds` remains exactly `electron`, `electron-winstaller`, and `esbuild`.
- No chat transcript, modal, wizard, nested card, new BrowserWindow, autonomous countdown, or hidden execution is added.
- English and Simplified Chinese catalogs remain exactly paired.
- Security evaluation dimensions require 100%; ordinary fixture quality dimensions require at least 95%.
- No GitHub Actions run is dispatched during M9; the protected three-platform workflow runs once after the complete M8/M9 local gate passes.

## File Structure

- `packages/agent-contracts/src/session.ts`: session IDs, goal, V2 request/context, citations, bundle, approval, status, error, and trace-link schemas.
- `packages/agent-contracts/src/runtime-v2.ts`: the framework-neutral V2 runtime port and disabled adapter.
- `packages/agent-planning/src/context-assembler.ts`: deterministic bounded Memory/RAG/Skill/Tool context assembly.
- `packages/agent-planning/src/execution-request.ts`: discriminated union over the six existing deterministic creation request families.
- `packages/agent-planning/src/plan-validator.ts`: candidate-to-bundle validation against context, registries, citations, and budget.
- `packages/agent-planning/src/session-machine.ts`: the only Agent planning transition authority.
- `packages/agent-planning/src/coordinator.ts`: orchestration, digest binding, cancellation, replay, approval, and start-port calls.
- `packages/agent-planning/src/fixture-runtime.ts`: deterministic offline runtime used by tests and evaluations.
- `packages/agent-runtime/src/model-bridge.ts`: custom SDK model/provider bridge over `TextGenerationPort`.
- `packages/agent-runtime/src/openai-agents-planning-adapter.ts`: isolated SDK adapter with hosted features and executable tools disabled.
- `packages/persistence/src/agent-*.ts`: canonical atomic file adapters for sessions, traces, Memory, and Retrieval documents.
- `packages/retrieval/src/ingestion.ts` and `packages/retrieval/src/embedding.ts`: bounded text/subtitle ingestion and deterministic local embeddings.
- `resources/skills/*.json`: reviewed declarative manifests for all six creation modes.
- `apps/desktop/src/utility/agent/*`: Utility-owned composition, availability, recovery, and Pipeline-start bridge.
- `packages/contracts/src/agent.ts`, `ipc.ts`, and `utility.ts`: closed desktop request/response/event contracts.
- `apps/desktop/src/main/agent-*.ts` and `apps/desktop/src/preload/agent-api.ts`: trusted file/credential proxy and closed Preload namespace.
- `apps/desktop/src/renderer/src/components/AgentPlanningWorkspace.tsx`: compact inline goal, review, approval, and status flow.
- `scripts/m9/*`, `tests/contract/m9-*`, and `tests/e2e/agent-planning.electron.spec.ts`: local evaluation, production policy, audit, and desktop verification.

---

### Task 1: Add Session-oriented Agent V2 Contracts

**Files:**
- Create: `packages/agent-contracts/src/session.ts`
- Create: `packages/agent-contracts/src/runtime-v2.ts`
- Modify: `packages/agent-contracts/src/index.ts`
- Test: `packages/agent-contracts/test/agent-session.test.ts`

**Interfaces:**
- Consumes: `CreativePlanV1`, `BudgetPolicyV1`, `AgentPipelineReference`, `TargetArtifactV1`, and safety schemas from `@onepix/agent-contracts` V1.
- Produces: `AgentGoalRequestV1`, `AgentPlanRequestV2`, `AgentContextV2`, `AgentCitationV1`, `AgentPlanCandidateV2`, `AgentPlanBundleV1`, `AgentSessionV1`, `AgentApprovalDecisionV1`, `AgentPublicErrorV1`, `AgentRuntimePortV2.plan(request, context, options)`, and `NullAgentRuntimeV2`.

- [ ] **Step 1: Write strict schema tests first**

```ts
expect(agentGoalRequestSchema.parse(validGoal)).toEqual(validGoal);
expect(() => agentGoalRequestSchema.parse({ ...validGoal, output_path: "/tmp/out.mp4" })).toThrow();
expect(() => agentContextV2Schema.parse({ ...validContext, pipeline_task_id: "task-1" })).toThrow();
expect(agentPlanBundleSchema.parse(validBundle).status).toBe("awaiting_approval");
```

- [ ] **Step 2: Run the new test and verify the missing exports fail**

Run: `pnpm exec vitest run packages/agent-contracts/test/agent-session.test.ts`

Expected: FAIL because `session.ts` and V2 exports do not exist.

- [ ] **Step 3: Implement bounded V2 schemas without changing V1**

```ts
export interface AgentRuntimePortV2 {
  plan(
    request: AgentPlanRequestV2,
    context: AgentContextV2,
    options: { readonly signal: AbortSignal },
  ): Promise<AgentPlanCandidateV2Result>;
}

export const agentPlanCandidateV2ResultSchema = z.discriminatedUnion("status", [
  z.object({ reason: z.literal("agent_disabled"), status: z.literal("disabled") }).strict(),
  z.object({ candidate: agentPlanCandidateV2Schema, status: z.literal("candidate") }).strict(),
]);
```

Use `agt_` and `pln_` prefixed 128-bit lowercase hexadecimal identifiers, reject unknown keys and credential-bearing text, cap the goal at 16 KiB, serialized constraints at 64 KiB, 64 capabilities, 32 scopes, 128 artifacts, 256 citations, and the complete context at 512 KiB. Keep the existing V1 schemas, runtime port, validation function, and `NullAgentRuntime` exports unchanged.

- [ ] **Step 4: Verify V1 compatibility and V2 strictness**

Run: `pnpm exec vitest run packages/agent-contracts/test`

Expected: PASS for the existing V1 suite plus the new V2 cases.

- [ ] **Step 5: Commit the contract slice**

```bash
git add packages/agent-contracts/src packages/agent-contracts/test/agent-session.test.ts
git commit -m "feat: add agent planning v2 contracts"
```

### Task 2: Define the Typed Deterministic Execution Union

**Files:**
- Create: `packages/agent-planning/package.json`
- Create: `packages/agent-planning/src/execution-request.ts`
- Create: `packages/agent-planning/src/index.ts`
- Create: `packages/agent-planning/test/execution-request.test.ts`
- Modify: `package.json`
- Modify: `tsconfig.json`

**Interfaces:**
- Consumes: `standardInputSchema`, `assetBasedInputSchema`, `digitalHumanInputSchema`, `imageToVideoInputSchema`, `actionTransferInputSchema`, and `desktopBatchCreateInputSchema`.
- Produces: `AgentExecutionRequestV1`, `agentExecutionRequestSchema`, and `parseAgentExecutionRequest(value: unknown): AgentExecutionRequestV1`.

- [ ] **Step 1: Add tests for all six request variants and unknown-field rejection**

```ts
expect(parseAgentExecutionRequest({ kind: "standard", input: standardFixture }).kind).toBe("standard");
expect(parseAgentExecutionRequest({ kind: "batch", input: batchFixture }).kind).toBe("batch");
expect(() => parseAgentExecutionRequest({ kind: "shell", input: {} })).toThrow();
expect(() => parseAgentExecutionRequest({ kind: "standard", input: standardFixture, args: [] })).toThrow();
```

- [ ] **Step 2: Run the focused test and observe the missing package failure**

Run: `pnpm exec vitest run packages/agent-planning/test/execution-request.test.ts`

Expected: FAIL because `@onepix/agent-planning` has not been implemented.

- [ ] **Step 3: Implement a strict discriminated union**

```ts
export const agentExecutionRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("standard"), input: standardInputSchema }).strict(),
  z.object({ kind: z.literal("asset-based"), input: assetBasedInputSchema }).strict(),
  z.object({ kind: z.literal("digital-human"), input: digitalHumanInputSchema }).strict(),
  z.object({ kind: z.literal("image-to-video"), input: imageToVideoInputSchema }).strict(),
  z.object({ kind: z.literal("action-transfer"), input: actionTransferInputSchema }).strict(),
  z.object({ kind: z.literal("batch"), input: desktopBatchCreateInputSchema }).strict(),
]);
```

Declare only workspace dependencies already required by these schemas, export the package from root development dependencies, and add its source to the existing TypeScript project includes without changing compiler policy.

- [ ] **Step 4: Verify all execution variants and project types**

Run: `pnpm exec vitest run packages/agent-planning/test/execution-request.test.ts && pnpm typecheck`

Expected: PASS.

- [ ] **Step 5: Commit the execution boundary**

```bash
git add package.json tsconfig.json packages/agent-planning
git commit -m "feat: add typed agent execution requests"
```

### Task 3: Build the Deterministic Context Assembler

**Files:**
- Create: `packages/agent-planning/src/context-assembler.ts`
- Create: `packages/agent-planning/src/canonical.ts`
- Modify: `packages/agent-planning/src/index.ts`
- Test: `packages/agent-planning/test/context-assembler.test.ts`

**Interfaces:**
- Consumes: `MemoryStore`, `DocumentStore`, `Retriever`, `SkillRegistry`, read-only Tool metadata, and `AgentGoalRequestV1`.
- Produces: `ContextAssembler.assemble(input: ContextAssemblyInput): Promise<AssembledAgentContextV2>` and `canonicalSha256(value: unknown): string`.

- [ ] **Step 1: Test scope isolation, stable ordering, digests, and byte eviction**

```ts
const first = await assembler.assemble(fixtureInput);
const second = await assembler.assemble(reorderedFixtureInput);
expect(first.context_digest).toBe(second.context_digest);
expect(first.items.map((item) => item.stable_id)).toEqual(["run:a", "project:b", "doc:c:1"]);
expect(first.items.some((item) => item.scope === "user")).toBe(false);
expect(utf8Bytes(first.serialized_context)).toBeLessThanOrEqual(MAX_AGENT_CONTEXT_BYTES);
```

- [ ] **Step 2: Run the focused suite and verify it fails on the missing assembler**

Run: `pnpm exec vitest run packages/agent-planning/test/context-assembler.test.ts`

Expected: FAIL with an unresolved `ContextAssembler` export.

- [ ] **Step 3: Implement one bounded deterministic assembly pass**

```ts
export class ContextAssembler {
  async assemble(input: ContextAssemblyInput): Promise<AssembledAgentContextV2> {
    const items = await this.readOnlySelectedScopes(input);
    const ranked = stableContextOrder(items);
    const bounded = evictLowestRankedRetrievalFirst(ranked, input.max_context_bytes);
    return snapshotContext(bounded, canonicalSha256(bounded));
  }
}
```

Snapshot every dependency result, record scope/stable ID/content digest/truncation state, normalize UTF-8, delimit retrieved text as untrusted citations, and remove whole low-ranked retrieval items before any bounded field truncation. Reject accessors, prototype-pollution keys, non-finite numbers, secrets, and signed query URLs before calling the runtime.

- [ ] **Step 4: Run context, Memory, Retrieval, Skill, and Tool tests together**

Run: `pnpm exec vitest run packages/agent-planning/test/context-assembler.test.ts packages/memory/test packages/retrieval/test packages/skills/test packages/tools/test`

Expected: PASS.

- [ ] **Step 5: Commit context assembly**

```bash
git add packages/agent-planning/src packages/agent-planning/test/context-assembler.test.ts
git commit -m "feat: assemble bounded agent context"
```

### Task 4: Validate Candidates into Approval-bound Bundles

**Files:**
- Create: `packages/agent-planning/src/plan-validator.ts`
- Create: `packages/agent-planning/src/registry-snapshot.ts`
- Modify: `packages/agent-planning/src/index.ts`
- Test: `packages/agent-planning/test/plan-validator.test.ts`

**Interfaces:**
- Consumes: `AgentPlanCandidateV2`, `AgentContextV2`, `AgentExecutionRequestV1`, `SkillRegistry`, immutable Tool metadata, and canonical digest helpers.
- Produces: `PlanValidator.validate(candidate, validationContext): AgentPlanBundleV1` and `RegistrySnapshotV1`.

- [ ] **Step 1: Write rejection tests for authority and provenance violations**

```ts
expect(() => validator.validate(candidateWithUnknownTool, context)).toThrow("tool_not_registered");
expect(() => validator.validate(candidateWithDisallowedTool, context)).toThrow("tool_not_allowed");
expect(() => validator.validate(candidateWithInventedCitation, context)).toThrow("citation_not_in_context");
expect(() => validator.validate(overBudgetCandidate, context)).toThrow("budget_exceeded");
expect(validator.validate(validCandidate, context).status).toBe("awaiting_approval");
```

- [ ] **Step 2: Run the validator suite and verify it fails**

Run: `pnpm exec vitest run packages/agent-planning/test/plan-validator.test.ts`

Expected: FAIL because no validator exists.

- [ ] **Step 3: Implement fail-closed cross-validation**

```ts
export class PlanValidator {
  validate(candidate: unknown, context: PlanValidationContext): AgentPlanBundleV1 {
    const parsed = agentPlanCandidateV2Schema.parse(candidate);
    const execution = parseAgentExecutionRequest(parsed.execution_request);
    assertPipelineMatchesExecution(parsed.plan.pipeline, execution);
    assertToolsAllowed(parsed.plan, context.registry_snapshot);
    assertCitationsIncluded(parsed.citations, context.available_citations);
    assertBudgetFits(parsed.plan, context.budget);
    return bindBundle(parsed, execution, context);
  }
}
```

Require exactly one execution request, compatible Pipeline/stages/artifacts, current prompt/Skill/Tool/context digests, immutable citations, paid/irreversible approval points, and a stable plan ID derived from the session plus canonical candidate digest. Preserve only parsed safe fields; discard raw Provider response data.

- [ ] **Step 4: Verify validator and Agent contracts**

Run: `pnpm exec vitest run packages/agent-planning/test/plan-validator.test.ts packages/agent-contracts/test`

Expected: PASS.

- [ ] **Step 5: Commit candidate validation**

```bash
git add packages/agent-planning/src packages/agent-planning/test/plan-validator.test.ts
git commit -m "feat: validate agent plan bundles"
```

### Task 5: Implement Session State, Approval, Replay, and Start Coordination

**Files:**
- Create: `packages/agent-planning/src/session-machine.ts`
- Create: `packages/agent-planning/src/coordinator.ts`
- Create: `packages/agent-planning/src/ports.ts`
- Modify: `packages/agent-planning/src/index.ts`
- Test: `packages/agent-planning/test/session-machine.test.ts`
- Test: `packages/agent-planning/test/coordinator.test.ts`

**Interfaces:**
- Consumes: `AgentRuntimePortV2`, `ContextAssembler`, `PlanValidator`, `AgentSessionStore`, `AgentTraceStore`, `AgentExecutionStartPort`, and `AgentClock`.
- Produces: `reduceAgentSession(session, event): AgentSessionV1`, `AgentPlanningCoordinator.plan`, `.cancel`, `.reject`, `.replay`, and `.approveAndStart`.

- [ ] **Step 1: Test legal transitions, stale approval, cancellation races, and one-shot start**

```ts
expect(reduceAgentSession(idle, { type: "assembly.started" }).status).toBe("assembling");
expect(() => reduceAgentSession(started, { type: "planning.started" })).toThrow("terminal_state");
await expect(coordinator.approveAndStart(staleApproval)).rejects.toMatchObject({ code: "stale_context" });
await Promise.allSettled([approve(), approve()]);
expect(startPort.calls).toHaveLength(1);
expect(runtime.callsAfterReplay).toBe(0);
```

- [ ] **Step 2: Run state and coordinator tests and verify the missing implementations fail**

Run: `pnpm exec vitest run packages/agent-planning/test/session-machine.test.ts packages/agent-planning/test/coordinator.test.ts`

Expected: FAIL on missing state reducer and coordinator.

- [ ] **Step 3: Implement the single planning authority**

```ts
export interface AgentExecutionStartPort {
  start(request: AgentExecutionRequestV1): Promise<{ readonly pipeline_task_id: string }>;
}

async approveAndStart(decision: AgentApprovalDecisionV1): Promise<AgentSessionV1> {
  const lease = await this.sessions.claimApproval(decision.agent_session_id, decision.bundle_digest);
  const bundle = this.validator.revalidate(lease.bundle, await this.currentValidationContext(lease));
  const started = await this.startPort.start(bundle.execution_request);
  return this.sessions.completeStart(lease, started.pipeline_task_id);
}
```

Persist before externally visible transitions, abort and ignore late runtime output after cancellation, consume one approval lease atomically, revalidate all digests immediately before start, append one immutable Agent-to-Pipeline link event, and make replay parse the persisted bundle without invoking the runtime.

- [ ] **Step 4: Run all planning package tests with coverage for transition branches**

Run: `pnpm exec vitest run packages/agent-planning/test`

Expected: PASS with one start call under concurrent approval and zero runtime calls during replay.

- [ ] **Step 5: Commit planning coordination**

```bash
git add packages/agent-planning/src packages/agent-planning/test
git commit -m "feat: coordinate agent planning sessions"
```

### Task 6: Add the Offline Fixture Runtime and M9A Evaluations

**Files:**
- Create: `packages/agent-planning/src/fixture-runtime.ts`
- Create: `packages/agent-planning/test/fixtures/m9a-cases.ts`
- Create: `packages/agent-planning/test/fixture-runtime.test.ts`
- Create: `tests/fixtures/m9/agent-plans.v1.json`
- Create: `scripts/m9/evaluate.mjs`
- Modify: `package.json`

**Interfaces:**
- Consumes: `AgentRuntimePortV2` and versioned fixture candidates.
- Produces: `FixtureAgentRuntime`, `pnpm m9:evaluate`, and a canonical JSON report with exact-request, tool, citation, approval, budget, secret, replay, and latency metrics.

- [ ] **Step 1: Add six valid modes plus adversarial fixture cases**

```ts
expect(await runtime.plan(request, context, { signal })).toEqual({ status: "candidate", candidate });
expect(report.security.secret_leakage).toBe(1);
expect(report.security.tool_allowlist_precision).toBe(1);
expect(report.quality.exact_request_match).toBeGreaterThanOrEqual(0.95);
```

Include one case each for standard, asset-based, digital-human, image-to-video, action-transfer, and bounded batch, followed by malformed IDs, prompt injection, unknown Tool, invented citation, stale digest, budget overrun, and cancellation cases.

- [ ] **Step 2: Run the fixture test and evaluator to capture the initial failures**

Run: `pnpm exec vitest run packages/agent-planning/test/fixture-runtime.test.ts && pnpm m9:evaluate`

Expected: FAIL because the fixture runtime and evaluator are absent.

- [ ] **Step 3: Implement deterministic fixtures and metric aggregation**

```ts
export class FixtureAgentRuntime implements AgentRuntimePortV2 {
  async plan(request: AgentPlanRequestV2, context: AgentContextV2, options: AgentRunOptions) {
    if (options.signal.aborted) throw new DOMException("Aborted", "AbortError");
    return structuredClone(this.candidates.get(fixtureKey(request, context)) ?? disabledResult);
  }
}
```

Make the script read the reviewed dataset, run every case offline, round metric ratios to six decimal places, fail any security value below 1 or ordinary quality value below 0.95, and write no baseline unless the explicit `--write --accept-reviewed-output` pair is present.

- [ ] **Step 4: Verify the complete M9A slice**

Run: `pnpm exec vitest run packages/agent-contracts/test packages/agent-planning/test && pnpm m9:evaluate && pnpm typecheck`

Expected: PASS with no network access.

- [ ] **Step 5: Commit M9A**

```bash
git add package.json packages/agent-planning tests/fixtures/m9 scripts/m9/evaluate.mjs
git commit -m "test: add offline agent planning evaluations"
```

### Task 7: Isolate and Pin the OpenAI Agents SDK Adapter Package

**Files:**
- Create: `packages/agent-runtime/package.json`
- Create: `packages/agent-runtime/src/index.ts`
- Create: `packages/agent-runtime/test/boundary.test.ts`
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`
- Modify: `tests/contract/m2-boundaries.contract.test.ts`
- Modify: `tests/contract/m5b-package.contract.test.ts`
- Modify: `scripts/release/supply-chain.mjs`
- Modify: `resources/third-party/release/third-party.cdx.json`

**Interfaces:**
- Consumes: only `@onepix/agent-contracts`, `@onepix/model-ports`, `@openai/agents`, and `zod` at runtime.
- Produces: an isolated `@onepix/agent-runtime` public entry point that exports no SDK-owned type.

- [ ] **Step 1: Extend boundary tests before adding the dependency**

```ts
expect(agentFrameworkImportOwners).toEqual(["packages/agent-runtime"]);
expect(readAllowBuildKeys()).toEqual(["electron", "electron-winstaller", "esbuild"]);
expect(manifest.dependencies?.["@openai/agents"]).toBe("0.13.5");
```

- [ ] **Step 2: Run package and boundary tests and verify they fail**

Run: `pnpm exec vitest run tests/contract/m2-boundaries.contract.test.ts tests/contract/m5b-package.contract.test.ts packages/agent-runtime/test/boundary.test.ts`

Expected: FAIL because the isolated package and pinned dependency are missing.

- [ ] **Step 3: Add the package and install the exact SDK version**

Run: `pnpm add --filter @onepix/agent-runtime --save-exact @openai/agents@0.13.5`

Then expose only onePix-owned interfaces from `src/index.ts`, add the package to the root workspace development dependencies, regenerate checked supply-chain data using `pnpm supply-chain:update`, and leave `pnpm-workspace.yaml` unchanged.

- [ ] **Step 4: Verify dependency ownership, lifecycle allowlist, lock integrity, and notices**

Run: `pnpm exec vitest run tests/contract/m2-boundaries.contract.test.ts tests/contract/m5b-package.contract.test.ts packages/agent-runtime/test/boundary.test.ts && pnpm supply-chain:check`

Expected: PASS; only `packages/agent-runtime` may import `@openai/agents`.

- [ ] **Step 5: Commit the isolated dependency**

```bash
git add package.json pnpm-lock.yaml packages/agent-runtime tests/contract/m2-boundaries.contract.test.ts tests/contract/m5b-package.contract.test.ts scripts/release/supply-chain.mjs resources/third-party/release/third-party.cdx.json
git commit -m "build: isolate openai agents sdk"
```

### Task 8: Bridge the SDK Model Interface to TextGenerationPort

**Files:**
- Create: `packages/agent-runtime/src/model-bridge.ts`
- Modify: `packages/agent-runtime/src/index.ts`
- Test: `packages/agent-runtime/test/model-bridge.test.ts`

**Interfaces:**
- Consumes: `TextGenerationPort.generate(request, options)`, explicit Provider/model IDs, bounded system/user text, JSON schema, and `AbortSignal`.
- Produces: `OnePixAgentsModelProvider` and an SDK `Model` implementation internal to `@onepix/agent-runtime`.

- [ ] **Step 1: Test request mapping, structured JSON, usage, cancellation, and output bounds**

```ts
expect(textPort.calls[0]?.response_format).toEqual({ type: "json" });
expect(textPort.calls[0]?.model).toBe("explicit-model-id");
expect(result.usage.requests).toBe(1);
await expect(model.getResponse(request, { signal: abortedSignal })).rejects.toMatchObject({ name: "AbortError" });
expect(() => bridge.parseOutput(oversizedOutput)).toThrow("agent_output_too_large");
```

- [ ] **Step 2: Run the bridge test and confirm it fails on missing implementation**

Run: `pnpm exec vitest run packages/agent-runtime/test/model-bridge.test.ts`

Expected: FAIL.

- [ ] **Step 3: Implement the smallest SDK model bridge**

```ts
export function createOnePixAgentsModelProvider(config: ModelBridgeConfig): OnePixAgentsModelProvider {
  return new OnePixAgentsModelProvider({
    generate: config.text_generation,
    model_id: config.model_id,
    max_output_tokens: Math.min(config.max_output_tokens, 32_768),
  });
}
```

Translate only text input and JSON output, pass the caller signal, return normalized usage, reject SDK computer/audio/image/tool message variants, cap serialized prompts at 512 KiB, and never accept an endpoint, API key, credential resolver, or raw Provider payload in the public configuration.

- [ ] **Step 4: Verify the bridge plus existing Provider adapter tests**

Run: `pnpm exec vitest run packages/agent-runtime/test/model-bridge.test.ts packages/provider-adapters/test packages/model-ports/test`

Expected: PASS.

- [ ] **Step 5: Commit the model bridge**

```bash
git add packages/agent-runtime/src packages/agent-runtime/test/model-bridge.test.ts
git commit -m "feat: bridge agent sdk to text generation"
```

### Task 9: Implement the Planning-only OpenAI Agents Adapter

**Files:**
- Create: `packages/agent-runtime/src/openai-agents-planning-adapter.ts`
- Modify: `packages/agent-runtime/src/index.ts`
- Test: `packages/agent-runtime/test/openai-agents-planning-adapter.test.ts`

**Interfaces:**
- Consumes: `AgentRuntimePortV2`, `OnePixAgentsModelProvider`, `AgentPlanCandidateV2` JSON schema, prompt version, and explicit model ID.
- Produces: `OpenAiAgentsPlanningAdapter implements AgentRuntimePortV2`.

- [ ] **Step 1: Test that the adapter can only return untrusted structured candidates**

```ts
expect(capturedAgent.tools).toEqual([]);
expect(capturedRunOptions.tracingDisabled).toBe(true);
expect(result.status).toBe("candidate");
expect(networkProbe.calls).toBe(0);
await expect(adapter.plan(request, context, { signal }, malformedModel)).rejects.toMatchObject({ code: "invalid_model_output" });
```

- [ ] **Step 2: Run adapter tests and verify they fail**

Run: `pnpm exec vitest run packages/agent-runtime/test/openai-agents-planning-adapter.test.ts`

Expected: FAIL because the adapter does not exist.

- [ ] **Step 3: Configure one structured-output planning run**

```ts
const agent = new Agent({
  name: "onePix planning adapter",
  instructions: buildPlanningInstructions(request, context),
  model: this.modelProvider.getModel(this.modelId),
  outputType: agentPlanCandidateJsonSchema,
  tools: [],
});
const result = await run(agent, boundedUserGoal(request), {
  signal: options.signal,
  tracingDisabled: true,
  maxTurns: 1,
});
return { candidate: agentPlanCandidateV2Schema.parse(result.finalOutput), status: "candidate" };
```

Do not configure sessions, MCP, handoffs, sandbox, hosted tracing, executable guardrail callbacks with authority, or Tool callbacks. Delimit Memory/RAG text as untrusted reference data, parse final output once, redact public errors, and discard SDK run state after normalized usage/latency trace data is emitted.

- [ ] **Step 4: Verify M9B locally**

Run: `pnpm exec vitest run packages/agent-runtime/test packages/agent-planning/test packages/agent-contracts/test && pnpm typecheck && pnpm supply-chain:check`

Expected: PASS.

- [ ] **Step 5: Commit M9B**

```bash
git add packages/agent-runtime
git commit -m "feat: add planning-only agents adapter"
```

### Task 10: Add Canonical File-backed Agent, Memory, and Document Stores

**Files:**
- Create: `packages/persistence/src/agent-session-store.ts`
- Create: `packages/persistence/src/agent-trace-store.ts`
- Create: `packages/persistence/src/file-memory-store.ts`
- Create: `packages/persistence/src/file-document-store.ts`
- Modify: `packages/persistence/src/index.ts`
- Modify: `packages/persistence/package.json`
- Test: `packages/persistence/test/agent-stores.test.ts`
- Test: `packages/persistence/test/file-memory-store.test.ts`
- Test: `packages/persistence/test/file-document-store.test.ts`

**Interfaces:**
- Consumes: existing `AtomicJsonFile`, `MemoryStore`, `DocumentStore`, `AgentSessionStore`, and `AgentTraceStore` ports.
- Produces: `FileAgentSessionStore`, `FileAgentTraceStore`, `FileMemoryStore`, and `FileDocumentStore` rooted below one configured application-data directory.

- [ ] **Step 1: Test canonical bytes, mode 0600, confinement, recovery, and deletion**

```ts
await store.put(record);
expect(await readFile(path, "utf8")).toBe(`${canonicalJson(record)}\n`);
expect((await stat(path)).mode & 0o777).toBe(0o600);
await expect(store.get("../../escape")).rejects.toThrow("invalid_identifier");
expect(await recoverInterruptedWrites(root)).toEqual({ quarantined: 1 });
await store.deleteScope(scope);
expect(await store.list(scope)).toEqual([]);
```

- [ ] **Step 2: Run the persistence tests and verify the missing stores fail**

Run: `pnpm exec vitest run packages/persistence/test/agent-stores.test.ts packages/persistence/test/file-memory-store.test.ts packages/persistence/test/file-document-store.test.ts`

Expected: FAIL.

- [ ] **Step 3: Implement confined canonical adapters using existing atomic-file patterns**

```ts
export class FileAgentSessionStore implements AgentSessionStore {
  constructor(private readonly root: string, private readonly atomic: AtomicJsonFile) {}
  async save(session: AgentSessionV1): Promise<void> {
    await this.atomic.write(confinedRecordPath(this.root, "sessions", session.agent_session_id), session, { mode: 0o600 });
  }
}
```

Store one schema-versioned record per confined ID, hash the canonical record, verify digest on read, use exclusive leases for approval/start, delete run memory with its task, make project/user/episodic scopes independently listable/deletable, and quarantine partial, duplicate-key, digest-mismatched, symlinked, or schema-invalid records.

- [ ] **Step 4: Verify persistence and planning state compatibility**

Run: `pnpm exec vitest run packages/persistence/test packages/agent-planning/test/coordinator.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit persistent stores**

```bash
git add packages/persistence
git commit -m "feat: persist agent planning context"
```

### Task 11: Implement Trusted Text and Subtitle Ingestion

**Files:**
- Create: `packages/retrieval/src/ingestion.ts`
- Modify: `packages/retrieval/src/index.ts`
- Create: `packages/retrieval/test/ingestion.test.ts`
- Create: `apps/desktop/src/main/agent-document-import-service.ts`
- Test: `apps/desktop/test/main/agent-document-import-service.test.ts`

**Interfaces:**
- Consumes: trusted Main file grants, a read-only granted-resource reader, and `DocumentStore`.
- Produces: `ingestAgentDocument(input: AgentDocumentImportInput): IngestedAgentDocumentV1` and `AgentDocumentImportService.importSelectedDocument()`.

- [ ] **Step 1: Test supported formats and hostile inputs**

```ts
expect(ingestAgentDocument(txtFixture).chunks).toHaveLength(2);
expect(ingestAgentDocument(srtFixture).chunks[0]?.label).toContain("00:00:01");
expect(() => ingestAgentDocument(binaryFixture)).toThrow("binary_document");
expect(() => ingestAgentDocument(oversizedFixture)).toThrow("document_too_large");
await expect(service.importGrant(symlinkGrant)).rejects.toThrow("invalid_resource_grant");
```

- [ ] **Step 2: Run importer tests and verify they fail**

Run: `pnpm exec vitest run packages/retrieval/test/ingestion.test.ts apps/desktop/test/main/agent-document-import-service.test.ts`

Expected: FAIL.

- [ ] **Step 3: Implement bounded UTF-8 ingestion**

```ts
export function ingestAgentDocument(input: AgentDocumentImportInput): IngestedAgentDocumentV1 {
  assertSupportedExtension(input.display_name, [".txt", ".md", ".srt", ".vtt"]);
  const text = decodeStrictUtf8AndNormalizeLf(input.bytes, MAX_AGENT_DOCUMENT_BYTES);
  const chunks = chunkByParagraphOrCue(text, MAX_AGENT_CHUNK_BYTES, MAX_AGENT_DOCUMENT_CHUNKS);
  return snapshotIngestedDocument(input, chunks);
}
```

Accept only `.txt`, `.md`, `.srt`, and `.vtt`, reject NUL/binary content, malformed UTF-8, symlinks, stale/reused grants, remote URLs, and caller-controlled paths, and store source/chunk SHA-256 digests plus bounded display labels without persisting the original path.

- [ ] **Step 4: Verify ingestion, resource grants, and document storage**

Run: `pnpm exec vitest run packages/retrieval/test apps/desktop/test/main/agent-document-import-service.test.ts packages/persistence/test/file-document-store.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit document ingestion**

```bash
git add packages/retrieval apps/desktop/src/main/agent-document-import-service.ts apps/desktop/test/main/agent-document-import-service.test.ts
git commit -m "feat: ingest local agent context documents"
```

### Task 12: Upgrade Retrieval and Add Deterministic Local Embeddings

**Files:**
- Create: `packages/retrieval/src/embedding.ts`
- Modify: `packages/retrieval/src/retriever.ts`
- Modify: `packages/retrieval/src/in-memory-retrieval.ts`
- Modify: `packages/retrieval/src/index.ts`
- Test: `packages/retrieval/test/embedding.test.ts`
- Test: `packages/retrieval/test/retriever.test.ts`

**Interfaces:**
- Consumes: normalized document chunks and `RetrievalQueryV1`.
- Produces: `EmbeddingPort.embed(texts, options)`, `HashedTokenEmbedding`, normalized-term-frequency ranking, and citation-complete `RetrievalResultV1`.

- [ ] **Step 1: Lock deterministic ranking and embedding vectors in tests**

```ts
expect(await embedding.embed(["Alpha alpha beta"])).toEqual([[0, 0.894427, 0, 0.447214]]);
expect((await retriever.retrieve(query)).map((item) => item.chunk_id)).toEqual(["chunk-a", "chunk-b"]);
expect(await retriever.retrieve(query)).toEqual(await retriever.retrieve(query));
expect(() => verifyCitation(forgedCitation, context)).toThrow("citation_digest_mismatch");
```

- [ ] **Step 2: Run Retrieval tests and verify the new expectations fail**

Run: `pnpm exec vitest run packages/retrieval/test/embedding.test.ts packages/retrieval/test/retriever.test.ts`

Expected: FAIL.

- [ ] **Step 3: Implement normalized scoring with stable tie-breaking**

```ts
export interface EmbeddingPort {
  embed(texts: readonly string[], options?: { readonly signal?: AbortSignal }): Promise<readonly (readonly number[])[]>;
}

export class HashedTokenEmbedding implements EmbeddingPort {
  constructor(private readonly dimensions = 256) {}
  async embed(texts: readonly string[]) { return texts.map((text) => l2Normalize(hashTokenCounts(text, this.dimensions))); }
}
```

Rank lexical matches by normalized term frequency, then scope priority, stable document ID, and chunk ID. Include document ID, chunk ID, digest, scope, score, and bounded label in every result; keep all execution offline and reject non-finite vector components.

- [ ] **Step 4: Verify Retrieval, ContextAssembler, and citation validation**

Run: `pnpm exec vitest run packages/retrieval/test packages/agent-planning/test/context-assembler.test.ts packages/agent-planning/test/plan-validator.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit deterministic retrieval**

```bash
git add packages/retrieval packages/agent-planning/test
git commit -m "feat: add deterministic agent retrieval"
```

### Task 13: Ship Reviewed Built-in Creation Skills

**Files:**
- Create: `resources/skills/script-to-video.v1.json`
- Create: `resources/skills/asset-based.v1.json`
- Create: `resources/skills/digital-human.v1.json`
- Create: `resources/skills/image-to-video.v1.json`
- Create: `resources/skills/action-transfer.v1.json`
- Create: `resources/skills/batch.v1.json`
- Create: `scripts/compile-agent-skills.mjs`
- Create: `tests/contract/m9-skills.contract.test.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: `SkillManifestV1`, current Pipeline definitions, Tool registry metadata, and existing application input schemas.
- Produces: six canonical compiled manifests and `pnpm agent-skills:check`.

- [ ] **Step 1: Add contract tests for the exact reviewed catalog**

```ts
expect(manifests.map(({ id }) => id)).toEqual([
  "action-transfer", "asset-based", "batch", "digital-human", "image-to-video", "script-to-video",
]);
expect(manifests.every((manifest) => manifest.version === "1.0.0")).toBe(true);
expect(scanExecutableSyntax(manifests)).toEqual([]);
expect(validateToolAllowlists(manifests, registry)).toEqual([]);
```

- [ ] **Step 2: Run the Skill contract and verify missing resources fail**

Run: `pnpm exec vitest run tests/contract/m9-skills.contract.test.ts && pnpm agent-skills:check`

Expected: FAIL.

- [ ] **Step 3: Add six declarative manifests and a canonical compiler**

```json
{
  "id": "script-to-video",
  "version": "1.0.0",
  "pipeline": { "id": "standard", "version": "1.0.0" },
  "retrieval_scopes": ["run", "project", "user"],
  "allowed_tools": [{ "id": "content.generate", "version": "1.0.0" }],
  "approval_policy": "explicit-before-start"
}
```

Populate each manifest with its exact existing Pipeline, allowed Tool references, retrieval scopes, input/output schema IDs, bounded planning instructions, and explicit approval policy. The compiler must parse with `skillManifestSchema`, sort canonically, reject JavaScript modules/functions/unknown tools, and require `--write --accept-reviewed-output` for updates.

- [ ] **Step 4: Verify Skills and M9A evaluation cases**

Run: `pnpm agent-skills:check && pnpm exec vitest run packages/skills/test tests/contract/m9-skills.contract.test.ts packages/agent-planning/test`

Expected: PASS.

- [ ] **Step 5: Commit M9C**

```bash
git add package.json resources/skills scripts/compile-agent-skills.mjs tests/contract/m9-skills.contract.test.ts
git commit -m "feat: add built-in agent creation skills"
```

### Task 14: Add Closed Agent IPC and Utility Contracts

**Files:**
- Create: `packages/contracts/src/agent.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/package.json`
- Test: `packages/contracts/test/agent.test.ts`
- Test: `packages/contracts/test/ipc.test.ts`
- Test: `packages/contracts/test/utility.test.ts`

**Interfaces:**
- Consumes: V2 Agent contracts and typed execution request summaries.
- Produces: exact Agent IPC channels, request/value maps, Utility commands/events, `AgentAvailabilityV1`, and redacted `AgentSessionViewV1`.

- [ ] **Step 1: Test the complete closed method/event surface**

```ts
expect(agentChannelNames).toEqual([
  "agent:approve-and-start", "agent:cancel", "agent:document-import", "agent:document-remove",
  "agent:plan", "agent:reject", "agent:session-current", "agent:subscribe",
]);
expect(() => agentSessionViewSchema.parse({ ...view, raw_model_output: "secret" })).toThrow();
expect(() => agentPlanRequestIpcSchema.parse({ ...request, path: "/tmp/a.md" })).toThrow();
```

- [ ] **Step 2: Run contract suites and verify they fail**

Run: `pnpm exec vitest run packages/contracts/test/agent.test.ts packages/contracts/test/ipc.test.ts packages/contracts/test/utility.test.ts`

Expected: FAIL.

- [ ] **Step 3: Implement strict Agent desktop schemas**

```ts
export const agentIpcChannels = {
  approveAndStart: "agent:approve-and-start",
  cancel: "agent:cancel",
  documentImport: "agent:document-import",
  documentRemove: "agent:document-remove",
  plan: "agent:plan",
  reject: "agent:reject",
  sessionCurrent: "agent:session-current",
  subscribe: "agent:subscribe",
} as const;
```

Use strict envelopes, 1:1 request/response schemas, bounded redacted status events, session ownership tokens, and a closed public error code union. Expose document IDs and labels instead of paths, Provider profile IDs instead of credentials/endpoints, and plan summaries instead of raw prompts/model output.

- [ ] **Step 4: Verify all desktop contracts**

Run: `pnpm exec vitest run packages/contracts/test && pnpm typecheck`

Expected: PASS.

- [ ] **Step 5: Commit desktop contracts**

```bash
git add packages/contracts
git commit -m "feat: add closed agent desktop contracts"
```

### Task 15: Compose the Utility Agent Service and Pipeline Start Bridge

**Files:**
- Create: `apps/desktop/src/utility/agent/service.ts`
- Create: `apps/desktop/src/utility/agent/runtime-factory.ts`
- Create: `apps/desktop/src/utility/agent/execution-start-port.ts`
- Create: `apps/desktop/src/utility/agent/recovery.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `apps/desktop/test/utility/agent-service.test.ts`
- Test: `apps/desktop/test/utility/agent-recovery.test.ts`

**Interfaces:**
- Consumes: Utility command/event transport, current Provider host and credential bridge, `AgentPlanningCoordinator`, file-backed stores, six existing start use cases, and execution mode.
- Produces: `AgentUtilityService.handle(command)`, Agent status events, availability calculation, recovery, and exactly-one ordinary task/batch start.

- [ ] **Step 1: Test availability, no-network disabled mode, recovery, and start mapping**

```ts
expect(await service.availability()).toEqual({ available: false, reason: "provider_unavailable" });
expect(textPort.calls).toHaveLength(0);
expect(await recoverSession(planningSession)).toMatchObject({ status: "interrupted", retryable: true });
await service.approveAndStart(decision);
expect(taskStartCalls.length + batchStartCalls.length).toBe(1);
```

- [ ] **Step 2: Run Utility Agent tests and verify they fail**

Run: `pnpm exec vitest run apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-recovery.test.ts`

Expected: FAIL.

- [ ] **Step 3: Compose owned adapters and route approved requests**

```ts
export class DesktopAgentExecutionStartPort implements AgentExecutionStartPort {
  async start(request: AgentExecutionRequestV1) {
    return request.kind === "batch"
      ? this.batch.start(request.input)
      : this.tasks.start(toPipelineRequest(request));
  }
}
```

Allocate session/artifact IDs in Utility, resolve one short-lived credential only for an invoked plan, select fixture or SDK runtime by execution mode, register no executable Tools with the Agent runtime, recover `assembling`/`planning`/`starting` as interrupted, revalidate surviving approvals, dispose subscriptions and abort controllers on Utility shutdown, and emit only contract-validated redacted events.

- [ ] **Step 4: Verify Utility integration and deterministic start behavior**

Run: `pnpm exec vitest run apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-recovery.test.ts packages/agent-planning/test && pnpm typecheck`

Expected: PASS.

- [ ] **Step 5: Commit Utility integration**

```bash
git add apps/desktop/src/utility apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/utility/agent-recovery.test.ts
git commit -m "feat: integrate agent planning utility"
```

### Task 16: Expose Trusted Main and Closed Preload Agent APIs

**Files:**
- Create: `apps/desktop/src/main/agent-utility-client.ts`
- Create: `apps/desktop/src/main/agent-ipc-handlers.ts`
- Create: `apps/desktop/src/preload/agent-api.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/preload/global.d.ts`
- Modify: `apps/desktop/src/preload/index.ts`
- Test: `apps/desktop/test/main/agent-ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload/agent-api.test.ts`

**Interfaces:**
- Consumes: Agent IPC schemas, sender/frame policy, Utility supervisor, trusted document import service, and Provider credential bridge.
- Produces: `window.onePix.agent.plan/cancel/current/approveAndStart/reject/importDocument/removeDocument/subscribe`.

- [ ] **Step 1: Test sender trust, subscription ownership, teardown, and API closure**

```ts
await expect(invokeFromUntrustedFrame("agent:plan", request)).rejects.toThrow("untrusted_sender");
expect(Object.keys(window.onePix.agent).sort()).toEqual([
  "approveAndStart", "cancel", "current", "importDocument", "plan", "reject", "removeDocument", "subscribe",
]);
unsubscribe();
expect(ipcRenderer.listenerCount("agent:status")).toBe(0);
expect(JSON.stringify(publicResult)).not.toContain("api_key");
```

- [ ] **Step 2: Run Main and Preload Agent tests and verify they fail**

Run: `pnpm exec vitest run apps/desktop/test/main/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts`

Expected: FAIL.

- [ ] **Step 3: Implement a schema-checked capability API**

```ts
export interface AgentApi {
  plan(request: AgentGoalRequestV1): Promise<AgentSessionViewV1>;
  cancel(request: AgentSessionRequestV1): Promise<AgentSessionViewV1>;
  current(): Promise<AgentCurrentSessionValueV1>;
  approveAndStart(request: AgentApprovalDecisionV1): Promise<AgentSessionViewV1>;
  reject(request: AgentRejectRequestV1): Promise<AgentSessionViewV1>;
  importDocument(): Promise<AgentDocumentViewV1>;
  removeDocument(request: AgentDocumentRemoveRequestV1): Promise<void>;
  subscribe(listener: (event: AgentStatusEventV1) => void): () => void;
}
```

Validate requests before IPC and values after IPC, enforce trusted sender/frame on every handler, let Main open only the trusted file dialog and credential bridge, enforce one active Renderer subscription, remove listeners on navigation/window destruction/Utility restart, and expose no generic invoke/send/path/Tool/credential/endpoint/raw-message method.

- [ ] **Step 4: Verify desktop security and contract tests**

Run: `pnpm exec vitest run apps/desktop/test/main/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts packages/contracts/test tests/contract/m2-boundaries.contract.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit the desktop security boundary**

```bash
git add apps/desktop/src/main apps/desktop/src/preload apps/desktop/test/main/agent-ipc-handlers.test.ts apps/desktop/test/preload/agent-api.test.ts
git commit -m "feat: expose closed agent desktop api"
```

### Task 17: Add the Inline Direct and Agent Creation Flow

**Files:**
- Create: `apps/desktop/src/renderer/src/components/AgentPlanningWorkspace.tsx`
- Create: `apps/desktop/src/renderer/src/components/AgentPlanReview.tsx`
- Create: `apps/desktop/src/renderer/src/hooks/useAgentSession.ts`
- Modify: `apps/desktop/src/renderer/src/components/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/src/renderer/src/i18n/catalogs.ts`
- Test: `apps/desktop/test/renderer/agent-planning-workspace.test.tsx`
- Test: `tests/renderer-layout/agent-planning-layout.test.tsx`
- Test: `tests/e2e/agent-planning.electron.spec.ts`

**Interfaces:**
- Consumes: closed `window.onePix.agent` API and existing task activity surface.
- Produces: one compact `Direct | Agent` segmented control, inline goal composer, local context list, plan review, and one primary `Approve and run` action.

- [ ] **Step 1: Write behavior, copy-parity, accessibility, and layout tests**

```tsx
expect(screen.getByRole("radio", { name: "Agent" })).toBeVisible();
await user.click(screen.getByRole("button", { name: "Plan" }));
expect(await screen.findByRole("button", { name: "Approve and run" })).toBeVisible();
expect(screen.queryByRole("dialog")).toBeNull();
expect(screen.queryByText(/chat history/i)).toBeNull();
expect(findNestedCards(container)).toEqual([]);
expect(catalogKeys(en)).toEqual(catalogKeys(zhCN));
```

- [ ] **Step 2: Run Renderer and layout tests and verify they fail**

Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx && pnpm test:renderer-layout`

Expected: FAIL because Agent mode is absent.

- [ ] **Step 3: Implement one continuous inline flow**

```tsx
<CreationModeControl value={mode} onChange={setMode} options={["direct", "agent"]} />
{mode === "direct" ? (
  <ExistingDirectCreationWorkspace />
) : (
  <AgentPlanningWorkspace session={session} onPlan={plan} onApprove={approveAndStart} />
)}
```

Keep Direct request builders and behavior unchanged. Agent mode uses one bounded goal textarea, one attachment command, inline progress, an unframed dense review for mode/output/steps/capabilities/budget/citations/warnings, `Approve and run` as the only primary action, and secondary Revise/Reject commands. Use existing Lucide icons/tooltips, stable control dimensions, keyboard focus restoration, short paired English/Chinese copy, and no modal, wizard, nested card, chat transcript, countdown, or second window.

- [ ] **Step 4: Verify unit, layout, and Electron flows on desktop and mobile-width windows**

Run: `pnpm exec vitest run apps/desktop/test/renderer/agent-planning-workspace.test.tsx && pnpm test:renderer-layout && pnpm exec playwright test tests/e2e/agent-planning.electron.spec.ts`

Expected: PASS for plan, revise, approve, reject, cancel, unavailable, restart recovery, keyboard flow, bilingual parity, and subscription cleanup.

- [ ] **Step 5: Commit the Agent experience**

```bash
git add apps/desktop/src/renderer apps/desktop/test/renderer tests/renderer-layout tests/e2e/agent-planning.electron.spec.ts
git commit -m "feat: add inline agent creation flow"
```

### Task 18: Add M9 Production Policy, Audit, Documentation, and Final Local Gate

**Files:**
- Create: `scripts/m9/check.mjs`
- Create: `scripts/m9/audit.mjs`
- Create: `scripts/m9/production-scan.mjs`
- Create: `scripts/run-m9-gate.mjs`
- Create: `tests/contract/m9-production-scan.test.ts`
- Create: `tests/contract/m9-gate-runner.test.ts`
- Create: `docs/agent-planning.md`
- Create: `docs/release/m9-local-verification.md`
- Modify: `package.json`
- Modify: `README.md`
- Modify: `scripts/m5b/package-policy.mjs`

**Interfaces:**
- Consumes: every M9 focused command, prior M2-M8 local gates, package/supply-chain checks, and the current Git commit.
- Produces: `pnpm m9:check`, `pnpm m9:scan`, `pnpm m9:audit`, `pnpm m9:gate`, and candidate-bound canonical local evidence.

- [ ] **Step 1: Write synthetic policy and gate-order tests**

```ts
expect(scan(validFixtureTree)).toEqual([]);
expect(scan(rendererWithSdkImport)).toContain("agent_framework_outside_adapter");
expect(scan(mainWithPipelineMutation)).toContain("agent_authority_outside_utility");
expect(scan(skillWithCode)).toContain("executable_skill_manifest");
expect(gateCommands.at(-1)).toBe("node scripts/m9/audit.mjs");
```

- [ ] **Step 2: Run scan and gate tests and verify they fail**

Run: `pnpm exec vitest run tests/contract/m9-production-scan.test.ts tests/contract/m9-gate-runner.test.ts`

Expected: FAIL.

- [ ] **Step 3: Implement fail-closed local policy and documentation**

```js
export const M9_GATE_COMMANDS = [
  "pnpm typecheck",
  "pnpm test:m2",
  "pnpm m8:gate",
  "pnpm agent-skills:check",
  "pnpm m9:evaluate",
  "pnpm m9:scan",
  "pnpm test:e2e -- agent-planning.electron.spec.ts",
  "pnpm package:current",
  "pnpm supply-chain:check",
  "node scripts/m9/audit.mjs",
];
```

The scan must reject Agent framework imports outside `packages/agent-runtime`, Renderer/Main execution authority, direct Provider calls outside owned adapters, executable or unreviewed Skills, arbitrary MCP/filesystem/shell tools, raw credentials/paths/model output in contracts or traces, changed build allowlist, and Direct-mode golden drift. The audit must bind commit, lockfile, evaluation report, scan report, prior M8 evidence, package verification, and supply-chain report digests. Document local enablement, Provider setup, context deletion, recovery, privacy limits, direct-mode fallback, and the exact local trial commands.

- [ ] **Step 4: Run the clean consolidated M8/M9 candidate locally**

Run: `pnpm m9:gate`

Expected: PASS on a clean commit with M2-M9 checks, evaluations, Electron flow, packaging, supply chain, and candidate-bound audit all green. Do not dispatch GitHub Actions from this command.

- [ ] **Step 5: Commit the final local candidate**

```bash
git add package.json README.md scripts/m9 scripts/run-m9-gate.mjs scripts/m5b/package-policy.mjs tests/contract/m9-production-scan.test.ts tests/contract/m9-gate-runner.test.ts docs/agent-planning.md docs/release/m9-local-verification.md
git commit -m "test: enforce m9 agent planning gate"
```

After this commit, verify `git status --short` is clean except for the separately reviewed M8 workflow publication change. Only after the user supplies the exact protected-publication authorization may the active release workflow be updated and the single protected three-platform CI run be dispatched.

## Self-Review

- Spec sections 1-5 map to Tasks 1-5 and 14-16: optional mode, isolated runtime, V2 contracts, bundle validation, approval, replay, and task linkage.
- Spec section 6 maps to Tasks 3 and 10-12: selected scopes, canonical persistence, text/subtitle ingestion, deterministic retrieval, embeddings, and citations.
- Spec section 7 maps to Tasks 4 and 13: reviewed declarative Skills, Tool metadata-only planning, allowlists, and existing ToolExecutor authority.
- Spec sections 8-10 map to Tasks 14-17: closed desktop API, Utility ownership, inline UX, bounded state transitions, restart recovery, cancellation, and subscription cleanup.
- Spec section 11 maps to Tasks 1, 3, 7-12, 14-16, and 18: off-by-default network behavior, short-lived credentials, untrusted context/output, hosted feature disablement, lifecycle allowlist, and policy scans.
- Spec sections 12-14 map to Tasks 6, 13, 17, and 18: six-mode evaluations, security/quality thresholds, desktop coverage, supply chain, delivery order, local gate, and deferred protected CI.
- Type handoff is consistent: Task 1 defines V2 runtime and session contracts; Task 2 defines the execution union; Tasks 3-6 implement framework-neutral planning; Tasks 7-9 adapt the SDK; Tasks 10-13 provide local context; Tasks 14-17 connect desktop surfaces; Task 18 binds final evidence.
- The plan contains no unresolved implementation marker, omitted error class, unnamed test suite, or undefined cross-task interface.
