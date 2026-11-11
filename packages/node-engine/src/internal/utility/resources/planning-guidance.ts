import {readCreationResourceDirectory} from "./creation-resource-discovery.js";
import { parseCreationAppliedResources, type AgentCitationV1, type AgentPlanningMethodProjectionV1, type AgentSkillMetadataV1, type CreationAppliedResourceV1 } from "@onepix/agent-contracts";
import { createHash } from "node:crypto";
import { agentPlanRequestHostSchema, taskSessionGenerateHostRequestSchema, type AgentPlanRequestHostV1, type TaskSessionGenerateHostRequestV1 } from "@onepix/contracts";
import type { FilePlanningAttachmentStore } from "@onepix/persistence";
import type { DocumentStore } from "@onepix/retrieval";
import { agentGoalRequestSchema, type AgentGoalRequestV1, type AgentPlanRequestV2 } from "@onepix/agent-contracts";
import { admittedRetrievalChunksSchema } from "@onepix/retrieval";
import { canonicalCreationValue, type TaskSessionStore } from "@onepix/application";
import { currentTaskComposition, type ResourceScope } from "@onepix/domain";
import { loadCreationResourceGuidance } from "../task-session/creation-resources.js";
import type { createDesktopCreationResourceSources } from "./sources.js";
import { loadPlanningKnowledge } from "./planning-knowledge.js";
import { loadPlanningMethods } from "./planning-methods.js";

const PLANNING_RESOURCE_BYTES = 128 * 1024;
/** One envelope charges required Style and Skill guidance and optional Knowledge evidence together. */
export function mergePlanningResourceContext<TCitation extends AgentCitationV1>(input: {
  readonly pageGroups: readonly (readonly CreationAppliedResourceV1[])[];
  readonly citations: readonly TCitation[];
  readonly max_context_bytes?: number;
  readonly method_metadata?: readonly AgentSkillMetadataV1[];
  readonly planning_methods?: readonly Pick<AgentPlanningMethodProjectionV1, "ref" | "role">[];
}) {
  const maximum = input.max_context_bytes ?? PLANNING_RESOURCE_BYTES;
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 256 * 1024) throw Error("context_limit");
  const pages: CreationAppliedResourceV1[] = [];
  const exact = new Map<string, CreationAppliedResourceV1>();
  for (const group of input.pageGroups) for (const page of group) {
    const key = canonicalCreationValue([page.ref, page.source, page.offset, page.next_offset ?? page.total_bytes]);
    const previous = exact.get(key);
    if (previous) {
      if (previous.page_digest !== page.page_digest || previous.text !== page.text || previous.total_bytes !== page.total_bytes) throw Error("planning_resource_source_changed");
      continue;
    }
    exact.set(key, page); pages.push(page);
  }
  if (pages.length > 32 || new TextEncoder().encode(canonicalCreationValue(pages)).byteLength > maximum) throw Error("context_limit");
  const required = parseCreationAppliedResources(pages);
  const metadata = input.method_metadata?.map(entry => {
    const method = input.planning_methods?.find(projection => projection.role === "method" && projection.ref.id === entry.id);
    if (!method) return entry;
    const sources = required.filter(page => canonicalCreationValue(page.ref) === canonicalCreationValue(method.ref) && page.source.kind === "skill_file" && page.source.path === "SKILL.md").sort((left, right) => left.offset - right.offset);
    let end = 0;
    for (const source of sources) {
      if (source.offset !== end) return entry;
      end = source.next_offset ?? source.total_bytes;
    }
    // Replace duplicated prose only when every original entry byte is supplied.
    if (!sources.length || end !== sources[0]!.total_bytes || sources.map(page => page.text).join("") !== entry.instructions) return entry;
    return { ...entry, instructions: `Read the exact SKILL.md instructions once in source_guidance, in byte-offset order. Resource: ${canonicalCreationValue(method.ref)}` };
  });
  const bytes = (citations: readonly AgentCitationV1[]) => new TextEncoder().encode(canonicalCreationValue({ pages: required, citations, ...(metadata ? { method_metadata: metadata } : {}) })).byteLength;
  if (bytes([]) > maximum) throw Error("context_limit");
  const citations: TCitation[] = [];
  const seen = new Set<string>();
  let omitted = 0;
  for (const citation of input.citations) {
    const key = "kind" in citation ? createHash("sha256").update(citation.supplied_text).digest("hex") : canonicalCreationValue(citation);
    if (seen.has(key)) continue;
    seen.add(key);
    if ("kind" in citation && required.some(page => page.ref.kind === "knowledge" && page.source.kind === "knowledge_section" && page.text.includes(citation.supplied_text))) continue;
    if (bytes([...citations, citation]) > maximum) { omitted++; continue; }
    citations.push(citation);
  }
  return { pages: required, citations, ...(metadata ? { method_metadata: metadata } : {}), omitted_citations: omitted, remaining_bytes: maximum - bytes(citations) };
}

/** Constructed only by the existing Utility generate owner, never accepted from IPC. */
export interface PlanningGenerateOrigin {
  readonly operation_id: string;
  readonly task_session_id: string;
  readonly request_digest: string;
  check(): Promise<void>;
}
/** The existing durable goal stores this host-only binding; restart never requires a process-local map. */
export class DesktopPlanningGuidance {
  constructor(readonly dependencies: {
    fileReferences?:{resolve(sessionId:string,references:readonly import("@onepix/domain").TaskAgentFileReference[],signal:AbortSignal):Promise<import("@onepix/agent-contracts").CreationFileContext[]>;verify(sessionId:string,references:readonly import("@onepix/domain").TaskAgentFileReference[],signal:AbortSignal):Promise<void>};
    analysisScope?:(id:string)=>Promise<import("@onepix/domain").CreationAnalysisScopeV1|undefined>;
    attachments: FilePlanningAttachmentStore;
    documents: DocumentStore;
    sessions: Pick<import("../agent/service.js").AgentUtilitySessionRepository, "get">;
    sources: () => ReturnType<typeof createDesktopCreationResourceSources>;
    tasks: Pick<TaskSessionStore, "get">;
    projectExists: (id: string) => Promise<boolean>;
    signal: AbortSignal;
  }) {}
  async bind(raw: AgentPlanRequestHostV1): Promise<NonNullable<AgentGoalRequestV1["source_guidance_context"]>> {
    const request = agentPlanRequestHostSchema.parse(raw);
    const scope: ResourceScope = request.workspace.project_id ? {
      kind: "project",
      project_id: request.workspace.project_id
    } : {
      kind: "global"
    };
    const binding = {
      scope,
      ...(request.task_session_id ? {
        task_session_id: request.task_session_id
      } : {}),
      attachment_selection: {
        owner_id: request.host_selection.owner_id,
        plan_operation_id: request.host_selection.plan_operation_id,
        selection_digest: request.host_selection.selection_digest
      }
    };
    if (canonicalCreationValue(scope) !== canonicalCreationValue(request.host_selection.scope) || request.task_session_id !== request.host_selection.task_session_id) throw Error("planning_attachment_selection_conflict");
    await this.dependencies.attachments.verifySelection(request.host_selection, this.dependencies.documents);
    await this.#check({
      ...request.request,
      source_guidance_context: binding
    }, this.dependencies.signal);
    await this.dependencies.attachments.verifySelection(request.host_selection, this.dependencies.documents);
    return binding;
  }
  async claim(raw: AgentPlanRequestHostV1, origin?: PlanningGenerateOrigin) {
    const request = agentPlanRequestHostSchema.parse(raw);
    await this.bind(request);
    const originalRequest = request.host_selection.host_request;
    if (originalRequest.kind === "task_session_generate") await this.verifyGenerateOrigin(request, origin);
    const sessionDigest = createHash("sha256").update(canonicalCreationValue({
      owner_id: request.host_selection.owner_id,
      plan_operation_id: request.host_selection.plan_operation_id
    })).digest("hex");
    const originalSession = await this.dependencies.sessions.get(`agt_${sessionDigest.slice(0, 32)}`);
    if (originalSession) {
      const originalSubmission = await this.dependencies.attachments.getPlanningSubmission(request.host_selection);
      if (!originalSubmission) throw Error("planning_original_submission_unknown");
      if (canonicalCreationValue(originalSession.planning_admission) !== canonicalCreationValue(originalSubmission.admission)) {
        throw Error("planning_original_request_conflict");
      }
    }
    const submission = await this.dependencies.attachments.reservePlanningSubmission(request.host_selection, originalRequest, request.request, this.dependencies.documents);
    if (originalRequest.kind === "task_session_generate") await this.verifyGenerateOrigin(request, origin);
    return submission;
  }
  async verifyGenerateOrigin(raw: AgentPlanRequestHostV1, origin?: PlanningGenerateOrigin) {
    const request = agentPlanRequestHostSchema.parse(raw);
    const original = request.host_selection.host_request;
    if (original.kind !== "task_session_generate" || !origin || typeof origin.check !== "function") throw Error("planning_generate_origin_missing");
    const digest = createHash("sha256").update(canonicalCreationValue(request)).digest("hex");
    if (origin.operation_id !== original.generate.idempotency_key || origin.task_session_id !== original.generate.task_session_id || request.task_session_id !== origin.task_session_id || origin.request_digest !== digest || canonicalCreationValue(request.workspace) !== canonicalCreationValue(original.workspace)) throw Error("planning_generate_origin_conflict");
    await origin.check();
    await this.bind(request);
    await origin.check();
  }
  async recoverGenerate(raw: TaskSessionGenerateHostRequestV1, origin: PlanningGenerateOrigin) {
    const trigger = taskSessionGenerateHostRequestSchema.parse(raw);
    const submission = await this.dependencies.attachments.getPlanningSubmission(trigger.host_selection);
    if (!submission) throw Error("planning_original_submission_unknown");
    const request = agentPlanRequestHostSchema.parse({
      task_session_id: trigger.task_session_id,
      workspace: trigger.host_selection.host_request.workspace,
      host_selection: trigger.host_selection,
      request: submission.admission.submitted_goal
    });
    await this.verifyGenerateOrigin(request, origin);
    if (canonicalCreationValue(await this.dependencies.attachments.getPlanningSubmission(trigger.host_selection)) !== canonicalCreationValue(submission)) throw Error("planning_original_submission_unknown");
    await this.verifyGenerateOrigin(request, origin);
    return {
      submission,
      request
    };
  }
  async lookupSelection(selection: import("@onepix/agent-contracts").PlanningAttachmentSelectionV1) {
    await this.dependencies.attachments.verifySelection(selection, this.dependencies.documents);
    let original;
    try {
      original = await this.dependencies.attachments.getPlanningSubmission(selection);
    } catch (error) {
      if (!(error instanceof Error) || !["planning_original_submission_unknown", "planning_attachment_control_unknown"].includes(error.message)) throw error;
    }
    await this.dependencies.attachments.verifySelection(selection, this.dependencies.documents);
    return original;
  }
  async #check(goal: AgentGoalRequestV1, signal: AbortSignal) {
    signal.throwIfAborted();
    const binding = goal.source_guidance_context;
    if (!binding) throw Error("planning_resource_scope_missing");
    if (binding.scope.kind === "project" && !(await this.dependencies.projectExists(binding.scope.project_id))) throw Error("planning_resource_project_missing");
    if (binding.task_session_id) {
      const task = await this.dependencies.tasks.get(binding.task_session_id);
      if (!task || task.project_id !== (binding.scope.kind === "project" ? binding.scope.project_id : undefined) || canonicalCreationValue(currentTaskComposition(task.agent_composition)?.source_selections) !== canonicalCreationValue(goal.source_guidance)) throw Error("planning_resource_task_changed");
      if(canonicalCreationValue(currentTaskComposition(task.agent_composition)?.file_references??[])!==canonicalCreationValue(goal.file_references??[]))throw Error("planning_file_selection_changed");
      if(goal.file_references?.length){if(!this.dependencies.fileReferences)throw Error("planning_file_native_owner_unavailable");await this.dependencies.fileReferences.verify(binding.task_session_id,goal.file_references,signal);}
    }
    else if(goal.file_references?.length)throw Error("planning_file_task_required");
    signal.throwIfAborted();
  }
  async verifyOriginal(rawGoal: AgentGoalRequestV1, originalSignal: AbortSignal | undefined, agentSessionId: string) {
    const goal = agentGoalRequestSchema.parse(rawGoal);
    const signal = originalSignal ? AbortSignal.any([originalSignal, this.dependencies.signal]) : this.dependencies.signal;
    const binding = goal.source_guidance_context;
    if (!binding) throw Error("planning_resource_scope_missing");
    const reference = binding.attachment_selection;
    signal.throwIfAborted();
    const session = await this.dependencies.sessions.get(agentSessionId);
    const admission = session?.planning_admission;
    if (!session || !admission) throw Error("planning_original_source_unknown");
    const selection = await this.dependencies.attachments.getSelection(reference.owner_id, reference.plan_operation_id);
    if (!selection || selection.selection_digest !== reference.selection_digest || canonicalCreationValue(selection) !== canonicalCreationValue(admission.host_selection) || canonicalCreationValue(selection.scope) !== canonicalCreationValue(binding.scope) || selection.task_session_id !== binding.task_session_id || canonicalCreationValue(session.goal_request) !== canonicalCreationValue(goal) || session.authoritative_goal_digest !== createHash("sha256").update(canonicalCreationValue(goal)).digest("hex")) {
      throw Error("planning_original_source_conflict");
    }
    const submission = await this.dependencies.attachments.getPlanningSubmission(selection);
    if (!submission || submission.agent_session_id !== agentSessionId || canonicalCreationValue(submission.admission) !== canonicalCreationValue(admission) || admission.submitted_goal_digest !== createHash("sha256").update(canonicalCreationValue(admission.submitted_goal)).digest("hex")) {
      throw Error("planning_original_source_unknown");
    }
    const chunks = await this.dependencies.attachments.verifySelection(selection, this.dependencies.documents);
    await this.#check(goal, signal);
    await this.dependencies.attachments.verifySelection(selection, this.dependencies.documents);
    const current = await this.dependencies.sessions.get(agentSessionId);
    if (!current || canonicalCreationValue(current.planning_admission) !== canonicalCreationValue(admission) || current.authoritative_goal_digest !== session.authoritative_goal_digest || canonicalCreationValue(current.goal_request) !== canonicalCreationValue(goal)) {
      throw Error("planning_original_source_conflict");
    }
    signal.throwIfAborted();
    return admittedRetrievalChunksSchema.parse(chunks);
  }
  async load(rawGoal: AgentGoalRequestV1, originalSignal: AbortSignal | undefined, agentSessionId: string, methodInput?: Pick<Parameters<typeof loadPlanningMethods>[0], "selected" | "primary" | "pipeline" | "registered_tools" | "original_owner"> & {
    readonly prepared_request: AgentPlanRequestV2;
    readonly model_digest: string;
    readonly retain_original_assessment: boolean;
    readonly current_research_policy?: () => {
      readonly policy_digest: string;
      readonly commands: readonly {
        readonly id: string;
        readonly version: string;
      }[];
    };
  }) {
    const goal = agentGoalRequestSchema.parse(rawGoal);
    const signal = originalSignal ? AbortSignal.any([originalSignal, this.dependencies.signal]) : this.dependencies.signal;
    const binding = goal.source_guidance_context;
    if (!binding) throw Error("planning_resource_scope_missing");
    const check = () => this.verifyOriginal(goal, signal, agentSessionId);
    const admittedChunks = await check();
    const saved = methodInput?.retain_original_assessment ? await this.dependencies.sessions.get(agentSessionId) : undefined;
    const retained = saved?.bundle?.planning_methods;
    const retainedResearchOwner = saved?.bundle?.planning_research_owner;
    const analysisScope=methodInput?.retain_original_assessment?saved?.bundle?.analysis_scope:binding.task_session_id?await this.dependencies.analysisScope?.(binding.task_session_id):undefined;
    if (methodInput?.retain_original_assessment && (!retained || !saved?.bundle?.planning_skill_selection)) throw Error("planning_original_method_proof_unknown");
    const verifyOwner = async (projection: import("@onepix/agent-contracts").AgentPlanningMethodProjectionV1) => {
      await check();
      const current = await this.dependencies.sessions.get(agentSessionId);
      if (!current?.bundle?.planning_methods || canonicalCreationValue(current.bundle.planning_methods) !== canonicalCreationValue(retained) || canonicalCreationValue(current.bundle.planning_skill_selection) !== canonicalCreationValue(saved?.bundle?.planning_skill_selection)) throw Error("planning_original_method_proof_unknown");
      const owner = projection.owner;
      const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
      if (owner && (!methodInput || owner.agent_session_id !== agentSessionId || owner.authoritative_goal_digest !== digest(goal) || owner.request_digest !== digest(methodInput.prepared_request) || owner.budget_digest !== digest(methodInput.prepared_request.budget) || owner.model_digest !== methodInput.model_digest)) {
        throw Error("planning_original_method_owner_stale");
      }
      if (owner?.research) {
        const policy = methodInput?.current_research_policy?.();
        if (!policy || canonicalCreationValue(policy) !== canonicalCreationValue(owner.research)) {
          throw Error("planning_original_research_policy_stale");
        }
      }
      await check();
    };
    const verifyResearchOwner = async () => {
      if (!retainedResearchOwner) return;
      await check();
      const current = await this.dependencies.sessions.get(agentSessionId);
      if (canonicalCreationValue(current?.bundle?.planning_research_owner) !== canonicalCreationValue(retainedResearchOwner)) {
        throw Error("planning_original_research_owner_unknown");
      }
      const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
      if (!methodInput || retainedResearchOwner.agent_session_id !== agentSessionId || retainedResearchOwner.authoritative_goal_digest !== digest(goal) || retainedResearchOwner.request_digest !== digest(methodInput.prepared_request) || retainedResearchOwner.budget_digest !== digest(methodInput.prepared_request.budget) || retainedResearchOwner.model_digest !== methodInput.model_digest) {
        throw Error("planning_original_research_owner_stale");
      }
      const policy = methodInput.current_research_policy?.();
      if (!policy || canonicalCreationValue(policy) !== canonicalCreationValue(retainedResearchOwner.research)) {
        throw Error("planning_original_research_policy_stale");
      }
      await check();
    };
    await verifyResearchOwner();
    const methods = methodInput ? await loadPlanningMethods({
      ...methodInput,
      selected_refs: goal.source_guidance?.skills ?? [],
      host: await this.dependencies.sources(),
      access: {
        actor: "agent",
        task_scope: binding.scope,
        allow_global: true
      },
      check: async () => {
        await check();
      },
      ...(retained ? {
        retained: {
          projections: retained,
          skill_selection: saved!.bundle!.planning_skill_selection!,
          verifyOwner
        }
      } : {})
    }) : undefined;
    const guidance = await loadCreationResourceGuidance({
      purpose: "selection",
      knowledge_content: "directory",
      max_context_bytes: PLANNING_RESOURCE_BYTES,
      planner_skill_guidance: Boolean(methods),
      sources: this.dependencies.sources,
      scope: binding.scope,
      signal,
      selections: goal.source_guidance ?? {
        knowledge: [],
        skills: []
      },
      stage: "brief",
      check: async () => {
        await check();
      }
    });
    const requiredContext = mergePlanningResourceContext({ pageGroups: [guidance.pages, methods?.pages ?? []], citations: [], ...(methods ? { method_metadata: methods.metadata, planning_methods: methods.projections } : {}) });
    const knowledge = await loadPlanningKnowledge({
      host: await this.dependencies.sources(),
      access: {
        actor: "agent",
        task_scope: binding.scope,
        allow_global: true
      },
      goal: goal.goal,
      selected: goal.source_guidance?.knowledge ?? [],
      max_context_bytes: Math.max(0, requiredContext.remaining_bytes - 128),
      constraints: goal.constraints,
      signal,
      check: async () => {
        await check();
      }
    });
    const resources = mergePlanningResourceContext({ pageGroups: [requiredContext.pages], citations: knowledge.citations, ...(requiredContext.method_metadata ? { method_metadata: requiredContext.method_metadata } : {}) });
    const resource_directory=await readCreationResourceDirectory(await this.dependencies.sources(),{actor:"agent",task_scope:binding.scope,allow_global:true},signal);
    const file_context=goal.file_references?.length&&binding.task_session_id?await this.dependencies.fileReferences!.resolve(binding.task_session_id,goal.file_references,signal):[];
    await check();
    return {
      resource_directory,
      ...(file_context.length?{file_context}:{}),
      ...guidance,
      ...(analysisScope?{analysis_scope:analysisScope}:{}),
      pages: resources.pages,
      citations: resources.citations,
      knowledge_query: { ...knowledge.report, supplied_count: resources.citations.length, remaining_hits: knowledge.report.remaining_hits + resources.omitted_citations },
      retrieval_mode: knowledge.retrieval_mode,
      admitted_chunks: admittedChunks,
      ...(methods ? {
        method_metadata: resources.method_metadata ?? methods.metadata,
        planning_methods: methods.projections,
        planning_skill_selection: methods.skill_selection
      } : {}),
      ...(retainedResearchOwner ? {
        planning_research_owner: retainedResearchOwner
      } : {}),
      recheckSources: async () => {
        await verifyResearchOwner();
        await methods?.recheckSources();
        await knowledge.recheck();
        await check();
      },
      recheck: async () => {
        await verifyResearchOwner();
        await methods?.recheck();
        await knowledge.recheck();
        await check();
      }
    };
  }
}
