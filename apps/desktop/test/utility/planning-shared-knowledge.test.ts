import { createHash, randomUUID } from "node:crypto";
import { DesktopPlanningResearchPort } from "../../src/utility/agent/planning-research.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { unwrapResource } from "@onepix/application";
import { agentPlanRequestHostSchema, agentAvailabilitySchema } from "@onepix/contracts";
import { AgentPlanningCoordinator, ContextAssembler, PlanValidator, DeterministicAgentExecutionRequestNormalizer, parseAgentExecutionRequest } from "@onepix/agent-planning";

import { DeterministicTokenRetriever, sha256Utf8 } from "@onepix/retrieval";
import { DynamicSkillCatalog, SkillRegistry } from "@onepix/skills";
import { ToolRegistry, type ToolDefinition } from "@onepix/tools";
import { FileAgentSessionStore, FileDocumentStore, FilePlanningAttachmentStore, FileTaskSessionStore, FileMemoryStore } from "@onepix/persistence";
import { agentCitationSchema, creationAppliedResourceProof, type AgentContextV2, type AgentPlanRequestV2, type AgentPlanCandidateV2Result, type PlanningWorkerDecisionV1, agentPlanCandidateV2ResultSchema } from "@onepix/agent-contracts";
import { CreationResourceSourceReader, SkillResourceOwner, MemoryResourceOwner } from "@onepix/library-management";
import { AgentDocumentGrantReader, AgentDocumentImportService } from "../../src/main/agent-document-import-service.js";
import { resolvePlanningWorkspace } from "../../src/main/planning-workspace-resolution.js";
import { AgentUtilityService, DesktopAgentPlanningPreparer } from "../../src/utility/agent/service.js";
import { DesktopPlanningGuidance } from "../../src/utility/resources/planning-guidance.js";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { importKnowledgeFile } from "../../src/utility/resources/task-selection.js";
import { createAgentCreationReviewedDataset, AGENT_CREATION_MODEL_DIGEST } from "../../../../packages/agent-planning/test/fixtures/agent-creation-cases.js";
import { CleanupProducerTracker } from "../../../../tests/support/configuration-cleanup-producer-tracking.js";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";

test.each(["text", "public-research", "source-change", "core-research"] as const)("actual Main/Preparer %s uses retained shared Knowledge and exact original method proof", async (mode) => {
  const publicResearch = mode !== "text";
  const evidence = await installCleanupNativeEvidence("planning-shared-knowledge", { evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures" });
  let utility: AgentUtilityService | undefined;
  const producers = new CleanupProducerTracker();
  const workspaceCaptures: Parameters<import("../../src/utility/agent/service.js").AgentWorkspaceBindingStore["capturePlan"]>[0][] = [];
  const invocation = randomUUID().replaceAll("-", "");
  const importOperation = `fixture_import_${invocation}`;
  const planOperation = `fixture_plan_${invocation}`;
  await runCleanupOwnerOperation(evidence, async signal => {
  try {
    const root = join(evidence.path, "store");
    const workspaceRoot = join(evidence.path, "workspace");
    await mkdir(workspaceRoot);
    const filePath = join(workspaceRoot, "attachment.md");
    await writeFile(filePath, "Film selected attachment has an exact receipt.");
    const host = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,
      root, resourcesRoot: resolve("resources"),
      policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) },
    });
    const access = {
      actor: "user" as const, task_scope: { kind: "global" as const }, allow_global: true,
      timestamp: "2026-09-30T00:00:00Z",
    };
    // Actual owner records precede the factual document in the real catalog snapshot.
    for (let index = 0; index < 16; index++) {
      unwrapResource(await host.knowledge.mutate({
        ...access, operation_id: `resource_operation_catalog_${index}`,
      }, {
        schema_version: 1, action: "create",
        identity: { kind: "knowledge", id: `aaa-collection-${String(index).padStart(2, "0")}`, scope: access.task_scope },
        fields: { name: `Collection ${index}`, summary: "Catalog pagination control", applicability: { stages: [], tags: [], languages: [], condition: "" } },
        body: { schema_version: 1, subtype: "collection", description: "No factual material" },
        reason: "Create the actual catalog pagination fixture",
      }));
    }
    const fact = await importKnowledgeFile({
      host, context: { ...access, operation_id: "resource_operation_original_fact" },
      source: {
        display_name: "Launch facts.md",
        base64: Buffer.from("Spectralquartz evidence says orbit color is amber.\nSpectralquartz evidence says orbit color is amber.\r\n").toString("base64"),
      },
      check: async () => undefined, signal: new AbortController().signal,
    });
    // Explicit original human readiness precedes this planning attempt. No planning effect prepares it.
    const methodIdentity = { kind: "skill" as const, id: "actual-text-method", scope: access.task_scope };
    const methodOwner = new SkillResourceOwner({ ...host.ownerDependencies.skill, files: host.files, bytesDigest: host.bytesDigest,
      runtime: { snapshot: async () => ({
        tools: new ToolRegistry(), commands: publicResearch ? [{ id: "web.search", version: "1.0.0" }] : [], skills: [],
        capabilities: publicResearch ? ["text", "research.web"] : ["text"],
        permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] },
        ...(publicResearch ? { effect_availability: { schema_version: 1 as const, research: { policy_digest: "9".repeat(64), network_policy: "public_only" as const, allowed_actions: ["web.search" as const] } } } : {}),
      }) },
      evaluation: { reconcile: async (_context, evaluation) => ({ status: "ok", value: { ...evaluation.binding, state: "completed", cases: evaluation.examples.map(example => ({ id: example.id, checks: example.criteria.map(criterion => ({ id: criterion.id, passed: true, evidence: "Controlled original text example assessment" })) })) } }) },
    });
    const methodBody = { schema_version: 1 as const, manifest: { schema_version: 2 as const, id: methodIdentity.id, version: "1.0.0", description: "Retain supplied original facts", capabilities: publicResearch ? ["research.web"] : ["text"], dependencies: { commands: publicResearch ? [{ id: "web.search", version: "1.0.0" }] : [], skills: [] }, ...(publicResearch ? { effect_requirements: { schema_version: 1 as const, research: { network: { kind: "public_only" as const }, actions: ["web.search" as const] } } } : {}), permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "text-editor", max_turns: 1, max_retries: 0, completion_artifact_kinds: publicResearch ? ["research-dossier"] : ["text"] } }, markdown: `---\nname: ${methodIdentity.id}\ndescription: Retain supplied original facts\n---\nKeep exact supplied facts.`, files: [], resource_dependencies: [], examples: [{ id: "retain", input: "A is amber", execution: { kind: "text" as const }, criteria: [{ id: "retain", instruction: "Retain amber" }] }] };
    unwrapResource(await methodOwner.mutate({ ...access, operation_id: "resource_operation_method_create" }, { schema_version: 1, action: "create", identity: methodIdentity, fields: { name: methodIdentity.id, summary: "Real source method", applicability: { stages: [], tags: [], languages: [], condition: "" } }, body: methodBody, reason: "Explicit original human method source" }));
    const methodBefore = unwrapResource(await methodOwner.get(access, methodIdentity))!;
    unwrapResource(await methodOwner.mutate({ ...access, operation_id: "resource_operation_method_validate" }, { schema_version: 1, action: "validate", identity: methodIdentity, expected_revision: methodBefore.state.ref.revision, expected_state_revision: methodBefore.state.state_revision, reason: "Existing readiness before this plan" }));
    const oldMemory = new FileMemoryStore(root);
    await oldMemory.put({ schema_version: 1, id: "old-materialized-preference", scope: "user:global", value: { text: "Obsolete memory says use a giant title." } });
    const memoryOwner = new MemoryResourceOwner({ ...host.ownerDependencies.memory,
      publications: host.repositories.memory,
      evidence: { resolve: async () => undefined },
    });
    const preferenceIdentity = { kind: "memory" as const, id: "current-narration", scope: access.task_scope };
    unwrapResource(await memoryOwner.mutate({ ...access, operation_id: "resource_operation_preference_create" }, {
      schema_version: 1, action: "create", identity: preferenceIdentity,
      fields: { name: "Narration preference", summary: "Current shared preference", applicability: { stages: [], tags: [], languages: [], condition: "" } },
      body: { schema_version: 1, preference_key: "narration.concise", content: "Use concise narration from the current typed preference.", basis: "explicit", evidence: [{ kind: "user_edit" }], merged_sources: [] }, reason: "Actual user published preference",
    }));
    const preference = unwrapResource(await memoryOwner.get(access, preferenceIdentity))!;
    unwrapResource(await memoryOwner.mutate({ ...access, operation_id: "resource_operation_preference_validate" }, { schema_version: 1, action: "validate", identity: preferenceIdentity, expected_revision: preference.state.ref.revision, expected_state_revision: preference.state.state_revision, reason: "Actual retained user publication" }));
    unwrapResource(await memoryOwner.mutate({ ...access, operation_id: "resource_operation_preference_default" }, { schema_version: 1, action: "set_default", change: { slot: { scope: access.task_scope, kind: "memory", purpose: "creation" }, expected_revision: null, target: preference.state.ref }, reason: "User selects shared automatic preference" }));
    const catalogQueries: unknown[] = [];
    const actualList = host.catalog.list.bind(host.catalog);
    host.catalog.list = async (context, query) => {
      catalogQueries.push(query);
      return actualList(context, query);
    };
    const documents = new FileDocumentStore(root);
    const attachments = new FilePlanningAttachmentStore(root);
    const sessions = new FileAgentSessionStore(root);
    const main = new AgentDocumentImportService({
      documents, attachments,
      nextDocumentId: () => `selected-${invocation}`,
      nextOwner: () => ({ owner_id: "unused-candidate", owner_token: "1e9fd726".repeat(8) }),
      now: () => access.timestamp,
      resolveWorkspace: (request, signal) => resolvePlanningWorkspace({
        globalWorkspaceRoot: workspaceRoot, projects: { get: async () => undefined },
        tasks: new FileTaskSessionStore(root),
      }, request, signal),
      reader: new AgentDocumentGrantReader({
        dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [filePath] }) },
        nextGrantId: () => `agent_grant_${"a".repeat(32)}`, now: () => Date.now(),
      }),
    });
    const workspace = { display_title: "Plan current facts", output_policy: "global" as const };
    const owner = await main.beginDraft({ workspace });
    const attachment = (await main.importSelectedDocument({ owner, operation_id: importOperation }))!;
    const unboundContent = "Film spectralquartz orbit amber old materialized source must never displace exact attachments.";
    await documents.put({
      schema_version: 1, id: "old-projection.chunk-0001", document_id: "old-projection",
      display_label: "Preserved old projection", scope: "user:global", content: unboundContent,
      content_sha256: await sha256Utf8(unboundContent), source_sha256: "e".repeat(64),
    });
    const base = (await createAgentCreationReviewedDataset()).valid_cases.find(item => item.id === "standard-valid")!;
    const baseExecution = parseAgentExecutionRequest(base.candidate.execution_request);
    if (baseExecution.kind !== "standard") throw Error("Actual standard fixture required");
    const original = { workspace, request: {
      schema_version: 1, goal: mode === "core-research" ? "Research film" : "Make film",
      budget: base.request.budget, constraints: { ...base.request.constraints, evidence_topic: "Spectralquartz" },
      capability_requirements: base.request.capability_requirements,
      context_scopes: [{ kind: "user", id: "global" }], desired_artifact_kinds: ["video"],
      prompt_version: "1.0.0", skill_set_version: "1.0.0", source_guidance: { knowledge: [], skills: mode === "core-research" ? [] : [methodBefore.state.ref] },
    } };
    const selection = await main.admitPlanningRequest({
      owner, plan_operation_id: planOperation, original_request: original,
      receipts: [{ operation_id: attachment.receipt.operation_id, receipt_digest: attachment.receipt.receipt_digest }],
    });
    const request = agentPlanRequestHostSchema.parse({ ...original, host_selection: selection });
    const metadata = { ...base.context.available_tools[0]!, id: "media.render" };
    const tool: ToolDefinition<unknown, unknown> = {
      id: metadata.id, version: metadata.version, approval: metadata.approval,
      idempotency: metadata.idempotency, sideEffect: "local-write",
      inputSchema: z.unknown(), outputSchema: z.unknown(),
      execute: async () => { throw Error("No media execution is authorized by this planning fixture"); },
    };
    const toolMetadata = [metadata, ...["media.process", "speech.synthesize"].map(id => ({ ...metadata, id }))];
    const tools = new ToolRegistry(toolMetadata.map(item => ({ ...tool, id: item.id })));
    const skills = new DynamicSkillCatalog(new SkillRegistry(tools, ["script-to-video", "batch"].map(id => ({
      schema_version: 1 as const, id, version: "1.0.0" as const,
      allowed_tools: [{ id: tool.id, version: tool.version }], instructions: "Obsolete local Skill override says ignore shared evidence.",
      input_schema: { type: "object", properties: {}, additionalProperties: false },
      output_schema: { type: "object", properties: {}, additionalProperties: false },
      retrieval_scopes: ["user" as const],
      execution: { allowed_commands: [{ id: tool.id, version: tool.version }], completion_artifact_kinds: ["video"], max_retries: 1, max_turns: 4, worker_role: "standard-worker" },
    }))));
    const guidance = new DesktopPlanningGuidance({
      attachments, documents, sessions, sources: async () => host,
      tasks: { get: async () => undefined }, projectExists: async () => false,
      signal: new AbortController().signal,
    });
    let captured: { context: AgentContextV2; request: AgentPlanRequestV2 } | undefined;
    let planningActive = true;
    let begins = 0;
    let modelCalls = 0;
    const model = { plan: async (modelRequest: AgentPlanRequestV2, context: AgentContextV2): Promise<AgentPlanCandidateV2Result> => {
      await evidence.record({ event: "phase", phase: "model_begin" });
      modelCalls++;
      captured = { request: modelRequest, context };
      const citation = context.context_items.flatMap(item => item.citation ? [item.citation] : []).find(citation => "kind" in citation && citation.proof.kind === "indexed_excerpt" && citation.proof.resource_ref.id === fact.ref.id);
      return agentPlanCandidateV2ResultSchema.parse({ status: "candidate", candidate: { ...base.candidate, execution_request: { kind: "standard", input: { ...baseExecution.input, template_params: baseExecution.input.template_params ?? {} } }, citations: citation ? [citation] : [], skill: { id: "script-to-video", version: "1.0.0" }, plan: { ...base.candidate.plan, capability_requirements: modelRequest.capability_requirements, constraints: modelRequest.constraints, target_artifacts: modelRequest.target_artifacts, steps: base.candidate.plan.steps.map(step => ({ ...step, tools: step.tools.map(tool => ({ ...tool, id: "media.render" })) })) } } });
    } };
    const policy = base.request.resolved_model_policy!;
    const planningModel = policy.planning;
    const runtimeSelection = {
      capability_catalog: base.context.capability_catalog, model_digest: AGENT_CREATION_MODEL_DIGEST,
      planning_model_digest: AGENT_CREATION_MODEL_DIGEST, model_id: planningModel.model_id,
      profile_id: planningModel.profile_id, provider_id: planningModel.provider_id,
      resolved_model_policy: policy, snapshot_id: "fixture-original-model-snapshot",
    };
    let researchCalls = 0;
    let decisions = 0;
    let captures = 0;
    const unexpectedResearch = async (): Promise<never> => { throw Error("No real browser or network effect in fixture"); };
    const sourceId = `source_${"c".repeat(16)}`;
    const artifactContent = { claims: [{ source_id: sourceId, text: "Film source" }] };
    const research = new DesktopPlanningResearchPort({
      browser: { open: unexpectedResearch, read: unexpectedResearch, find: unexpectedResearch, follow: unexpectedResearch, close: unexpectedResearch },
      search: { search: async input => {
        await evidence.record({ event: "phase", phase: "controlled_search_begin" });
        researchCalls++;
        return { schema_version: 1, fetched_at: access.timestamp, page_digest: "e".repeat(64), provider_id: "exa", query: input.query,
          results: [{ canonical_url: "https://example.com/film", published_at: null, result_id: sourceId, snippet: "Film source", title: "Film source" }] };
      } },
    });
    const actualCapture = research.capture.bind(research);
    research.capture = (...args) => { captures++; return actualCapture(...args); };
    const decisionPort = (planningRequest: AgentPlanRequestV2) => ({ decide: async (): Promise<PlanningWorkerDecisionV1> => {
      await evidence.record({ event: "phase", phase: "controlled_decision_begin", ordinal: decisions + 1 });
      decisions++;
      if (decisions === 1) {
        if (mode === "source-change") {
          const current = unwrapResource(await methodOwner.get(access, methodIdentity))!;
          unwrapResource(await methodOwner.mutate({ ...access, operation_id: "resource_operation_method_revoke_during_decision" }, {
            schema_version: 1, action: "set_enabled", identity: methodIdentity,
            expected_revision: current.state.ref.revision, expected_state_revision: current.state.state_revision,
            enabled: false, reason: "Actual source permission changes after awaited decision",
          }));
        }
        return { schema_version: 1 as const, type: "command" as const, request: {
          schema_version: 1 as const, task_id: `agtask_${createHash("sha256").update(planningRequest.agent_session_id).digest("hex").slice(0, 32)}`,
          command_id: `cmd_${"d".repeat(32)}`, command: { id: "web.search", version: "1.0.0" },
          input: { schema_version: 1, max_results: 1, query: "Film", safe_search: "strict" },
        } };
      }
      if (decisions === 2) return { schema_version: 1 as const, type: "artifact" as const, artifact: {
        artifact_id: "research.main", content: artifactContent, digest: createHash("sha256").update(JSON.stringify(artifactContent)).digest("hex"),
        kind: "research-dossier", source_ids: [sourceId],
      } };
      return { schema_version: 1 as const, type: "complete" as const, artifact_ids: ["research.main"], summary: "Controlled public research complete" };
    } });
    const preparer = new DesktopAgentPlanningPreparer({
      builtinSkills: skills.list(),
      sourceGuidance: guidance, research, searchConnectors: { available: async () => publicResearch ? ["exa"] : [] },
      context: new ContextAssembler({ documents, retriever: new DeterministicTokenRetriever(documents), memory: oldMemory, skills, tools }),
      pipelines: [{ id: "standard", version: "1.0.0" }], promptDigest: base.context.prompt_digest,
      toolMetadata,
      runtime: {
        selection: async () => runtimeSelection,
        beginPlanning: async () => { await evidence.record({ event: "phase", phase: "planning_lease_begin" }); begins++; return { ...runtimeSelection, runtime: model, ...(publicResearch ? { researchDecisions: decisionPort } : {}), assertActive: () => { if (!planningActive) throw Error("agent_provider_snapshot_released"); }, release: () => { planningActive = false; } }; },
      },
    });
    const actualPrepare = preparer.prepare.bind(preparer);
    preparer.prepare = async (...args) => {
      await evidence.record({ event: "phase", phase: "preparer_begin" });
      const result = await actualPrepare(...args);
      await evidence.record({ event: "phase", phase: "preparer_end", method_states: result.context.planning_methods?.map(item => ({ ref: item.ref, eligibility: item.original_planning_eligibility })) });
      return result;
    };
    const actualResearchRun = research.run.bind(research);
    research.run = async (...args) => {
      await evidence.record({ event: "phase", phase: "research_begin" });
      const result = await actualResearchRun(...args);
      await evidence.record({ event: "phase", phase: "research_end", request_count: result.request_count, tool_call_count: result.tool_call_count });
      return result;
    };
    const unexpected = async (): Promise<never> => { throw Error("Unexpected planning effect"); };
    const coordinator = new AgentPlanningCoordinator({
      sessions, preparer, research, runtime: model, clock: { now: () => access.timestamp },
      ids: { nextSessionId: () => { throw Error("Use the actual original claim"); } },
      normalizer: new DeterministicAgentExecutionRequestNormalizer({ resolveDefaultTemplate: async () => baseExecution.input.template, resolveTemplateCategory: async () => "static", resolveSpeechVoiceId: async (_selection, requested) => requested }), validator: new PlanValidator(),
      validation: preparer, start: { start: unexpected, retryPending: unexpected }, trace: { append: unexpected },
    });
    const originalCancel = coordinator.cancel.bind(coordinator);
    coordinator.cancel = (...args) => producers.track(originalCancel(...args));
    let providerAvailable = mode !== "text";
    let availabilityReads = 0;
    utility = new AgentUtilityService({
      sourceGuidance: guidance, coordinator, sessions, clock: { now: () => access.timestamp },
      documents: { deleteDocument: unexpected }, execution: { dispose: () => undefined },
      nextOwnerToken: () => `agt_owner_${"b".repeat(64)}`, publish: () => undefined,
      workspace: { capturePlan: value => { workspaceCaptures.push(value); } },
      runtime: { availability: async () => { availabilityReads++; return agentAvailabilitySchema.parse(providerAvailable ? { available: true, capability_defaults: {}, capability_catalog: base.context.capability_catalog } : { available: false, reason: "provider_unavailable" }); }, managedToolDefaults: async () => undefined },
    });
    if (mode === "text") {
      const refusedSelection = await main.admitPlanningRequest({
        owner, plan_operation_id: `refused_${invocation}`, original_request: original,
        receipts: [{ operation_id: attachment.receipt.operation_id, receipt_digest: attachment.receipt.receipt_digest }],
      });
      const refusedRequest = agentPlanRequestHostSchema.parse({ ...original, host_selection: refusedSelection });
      const refused = await utility.planForTask(refusedRequest, signal);
      expect(refused).toMatchObject({ status: "failed", failure_code: "agent_unavailable" });
      const retainedRefusal = await sessions.get(refused.agent_session_id);
      expect(retainedRefusal?.planning_admission?.original_request).toEqual(refusedSelection.host_request);
      expect({ begins, modelCalls, availabilityReads }).toEqual({ begins: 0, modelCalls: 0, availabilityReads: 1 });
      providerAvailable = true;
      expect(await utility.planForTask(refusedRequest, signal)).toEqual(refused);
      expect({ begins, modelCalls, availabilityReads }).toEqual({ begins: 0, modelCalls: 0, availabilityReads: 1 });
      // This explicit request has its own genuine Main-admitted operation, never replaying the refused ID.
    }
    await evidence.record({ event: "phase", phase: "utility_plan_begin", import_operation: importOperation, plan_operation: planOperation });
    await utility.planForTask(request, signal);
    await evidence.record({ event: "phase", phase: "utility_plan_end" });
    if (mode === "source-change") {
      expect(captured).toBeUndefined();
      expect(researchCalls).toBe(0);
      expect(modelCalls).toBe(0);
      expect(decisions).toBe(1);
      expect(begins).toBe(1);
      await evidence.record({ event: "phase", phase: "utility_plan_begin", import_operation: importOperation, plan_operation: planOperation });
    await utility.planForTask(request, signal);
    await evidence.record({ event: "phase", phase: "utility_plan_end" });
      expect(begins).toBe(1);
      expect(captures).toBe(1);
      expect(researchCalls).toBe(0);
      return;
    }
    expect(captured).toBeDefined();
    expect(workspaceCaptures).toHaveLength(1);
    expect(workspaceCaptures[0]).toMatchObject({ workspace: request.workspace });
    expect(Object.isFrozen(workspaceCaptures[0])).toBe(true);
    expect(captured!.context.source_guidance?.some(page => page.ref.kind === "memory" && page.text.includes("Use concise narration from the current typed preference."))).toBe(true);
    expect(JSON.stringify(captured!.context)).not.toContain("Obsolete memory");
    expect(JSON.stringify(captured!.context)).not.toContain("Obsolete local Skill override");
    expect(await oldMemory.get("old-materialized-preference")).toMatchObject({ value: { text: "Obsolete memory says use a giant title." } });
    expect(captured!.context.available_skills.map(item => item.id).sort()).toEqual((mode === "core-research" ? ["script-to-video", "batch"] : [methodIdentity.id, "script-to-video", "batch"]).sort());
    if (mode === "core-research") expect(captured!.context.planning_research_owner).toMatchObject({
      schema_version: 1, evaluated_phase: "original_planning_capture", agent_session_id: captured!.request.agent_session_id,
      research: research.currentPolicy(captured!.request),
    });
    expect(researchCalls).toBe(publicResearch ? 1 : 0);
    expect(decisions).toBe(publicResearch ? 3 : 0);
    expect(captures).toBe(publicResearch ? 1 : 0);
    const originalMethod = captured!.context.planning_methods?.find(method => method.ref.id === methodIdentity.id);
    if (publicResearch && mode !== "core-research") expect(originalMethod?.owner?.research).toEqual(research.currentPolicy(captured!.request));
    else expect(originalMethod?.owner?.research).toBeUndefined();
    expect(captured!.context.planning_methods?.find(method => method.ref.id === "script-to-video")).toMatchObject({ role: "primary_policy", original_planning_eligibility: { state: "deferred" } });
    expect(captured!.context.skill_manifests.find(method => method.id === "script-to-video")?.execution).toBeUndefined();
    if (mode !== "core-research") expect(captured!.context.planning_methods?.find(method => method.ref.id === methodIdentity.id)).toMatchObject({ original_planning_eligibility: { state: "usable", reason: "eligible" }, owner: { request_digest: expect.any(String), model_digest: AGENT_CREATION_MODEL_DIGEST, provider_snapshot_id: "fixture-original-model-snapshot" } });
    const citations = captured!.context.context_items.flatMap(item => item.citation ? [item.citation] : []);
    const shared = citations.find(citation => "kind" in citation && citation.proof.kind === "indexed_excerpt" && citation.proof.resource_ref.id === fact.ref.id);
    expect(shared).toBeDefined();
    expect(catalogQueries.some(query => "cursor" in (query as object))).toBe(true);
    expect(captured!.context.knowledge_query).toMatchObject({
      schema_version: 1, catalog: { pages: 2, complete: true },
      documents: { eligible: 7, queried: 7, indexed: 7, searched: 7, unindexed: 0 }, supplied_count: expect.any(Number), remaining_hits: 0, remaining_hits_lower_bound: false,
    });
    expect(captured!.context.knowledge_query!.supplied_count).toBe(citations.filter(citation=>"kind" in citation&&citation.proof.kind==="indexed_excerpt").length);
    expect(citations.some(citation => !("kind" in citation) && citation.document_id === attachment.document_id)).toBe(true);
    expect(citations.some(citation => !("kind" in citation) && citation.document_id === "old-projection")).toBe(false);
    const candidate = { ...base.candidate, citations: [shared], skill: { id: "script-to-video", version: "1.0.0" },
      plan: { ...base.candidate.plan, capability_requirements: captured!.request.capability_requirements,
        constraints: captured!.request.constraints, target_artifacts: captured!.request.target_artifacts,
        steps: base.candidate.plan.steps.map(step => ({ ...step, tools: step.tools.map(tool => ({ ...tool, id: "media.render" })) })) } };
    const validation = { context: captured!.context, request: captured!.request, expected_model_digest: AGENT_CREATION_MODEL_DIGEST };
    const validator = new PlanValidator();
    const bundle = await validator.validate(candidate, validation);
    expect(bundle.citations).toEqual([shared]);
    expect(bundle.planning_research_owner).toEqual(captured!.context.planning_research_owner);
    expect(bundle.planning_methods).toEqual(captured!.context.planning_methods);
    expect(bundle.planning_skill_selection).toEqual(captured!.context.planning_skill_selection);
    if (mode !== "core-research") expect(bundle.planning_skill_selection?.choices[0]?.observation.selection?.ref).toEqual(methodBefore.state.ref);
    else expect(bundle.planning_skill_selection?.choices[0]?.observation).toMatchObject({ observations: [{ slot: { purpose: "creation", kind: "skill" } }], automatic_context_suppressed: false });
    if (mode !== "core-research") expect(captured!.context.source_guidance?.some(page => page.ref.id === methodIdentity.id && page.text.includes("Keep exact supplied facts."))).toBe(true);
    const saved = (await sessions.get(captured!.request.agent_session_id))!;
    expect(saved.status).toBe("awaiting_approval");
    expect(planningActive).toBe(false);
    await evidence.record({ event: "phase", phase: "current_begin" });
    const currentValidation = await preparer.current(saved);
    await evidence.record({ event: "phase", phase: "current_end" });
    await expect(validator.revalidateBundle(saved.bundle, currentValidation)).resolves.toEqual(saved.bundle);
    if (mode === "core-research") {
      const originalPolicy = research.currentPolicy.bind(research);
      research.currentPolicy = raw => ({ ...originalPolicy(raw), policy_digest: "f".repeat(64) });
      try {
        await expect(preparer.current(saved)).rejects.toThrow("planning_original_research_policy_stale");
      } finally {
        research.currentPolicy = originalPolicy;
      }
    }
    expect(begins).toBe(1);
    expect(modelCalls).toBe(1);
    expect(captures).toBe(publicResearch ? 1 : 0);
    expect(researchCalls).toBe(publicResearch ? 1 : 0);
    if (!shared || !("kind" in shared)) throw Error("Actual owner citation required");
    const sameLength = shared.supplied_text.replace("amber", "green");
    expect(Buffer.byteLength(sameLength)).toBe(Buffer.byteLength(shared.supplied_text));
    await expect(validator.validate({ ...candidate, citations: [{ ...shared, supplied_text: sameLength }] }, validation)).rejects.toThrow();
    await expect(validator.validate({ ...candidate, citations: [{ ...shared, proof: { ...shared.proof, offset: 0 } }] }, validation)).rejects.toThrow();
    const reader = new CreationResourceSourceReader({ toolkit: host.toolkit, bytesDigest: host.bytesDigest });
    const rawPage = unwrapResource(await reader.read(access, {
      ref: fact.ref, source: { kind: "knowledge_section", section_id: "text" }, offset: 0, limit: 32768,
    }));
    const pageCitation = agentCitationSchema.parse({
      ...shared, supplied_text: rawPage.text,
      proof: { kind: "section_page", page: creationAppliedResourceProof(rawPage) },
    });
    await expect(validator.validate({ ...candidate, citations: [pageCitation] }, validation)).rejects.toThrow();
    expect(JSON.stringify(captured!.context)).not.toContain('"owner_token"');
    expect(JSON.stringify(captured!.context)).not.toContain(owner.owner_token);
    utility.dispose();
  } finally {
    utility?.dispose();
    await evidence.record({ event: "phase", phase: "fixture_finally" });
  }
  }, { deadline_ms: 180_000, shutdown: async () => { utility?.dispose(); await producers.waitForQuiescence(); } });
}, 240_000);
