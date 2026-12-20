import {compositionPlanningLimits,usesNativeAudio,previewShotSplit} from "@onepix/application";
import {projectEpisodePlans} from "./episode-plans.js";
import { assertCreationPlanningAssetPreparation, assertCreationPlanningWorkReference, assertCreationPlanningWorkAuthoring, assertCreationPlanningWorkPipeline, assertCreationPlanningWorkNativeContinuity, assertCreationPlanningWorkNativeStyle, assertCreationPlanningWorkStandardContinuity } from "./creation-work-authoring.js";
import { sharedResourceContextPointer } from "./shared-resource-context.js";
import {
  creationAppliedResourceProof,
  agentContextV2Schema,
  agentPlanBundleSchema,
  agentPlanCandidateV2Schema,
  agentPlanRequestV2Schema,
  preflightSafeJsonValue,
  type CreationOutputDiagnostic,
  type AgentContextV2,
  type AgentCapabilityCatalogEntryV1,
  type AgentExecutionModelCapability,
  type AgentPlanBundleV1,
  type AgentPlanRequestV2,
  type JsonPreflightOptions,
} from "@onepix/agent-contracts";
import { sha256Utf8 } from "@onepix/retrieval";
import { z } from "zod";

import { canonicalJson, canonicalSha256 } from "./canonical.js";
import {
  projectAgentExecutionCapabilities,
  type AgentExecutionCapabilityProjection,
} from "./execution-capability-projection.js";
import {
  parseAgentExecutionRequest,
  type AgentExecutionRequestV1,
} from "./execution-request.js";
import { validateRegistrySnapshot } from "./registry-snapshot.js";
import { executionInputValidationFailure } from "./execution-input-validation.js";

const validationContextSafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 8_192,
  maxDepth: 128,
  maxNodes: 131_072,
  maxObjectKeys: 4_096,
  maxSerializedBytes: 3 * 1_024 * 1_024,
  maxStringBytes: 1024 * 1_024,
};

const validationContextDataSchema = z
  .object({
    context: agentContextV2Schema,
    expected_model_digest: z.string().regex(/^[a-f0-9]{64}$/u),
    request: agentPlanRequestV2Schema,
  })
  .strict();

export type PlanValidationContext = z.output<typeof validationContextDataSchema>;
export type ValidatedAgentPlanBundleV1 = Omit<AgentPlanBundleV1, "execution_request"> & {
  readonly execution_request: AgentExecutionRequestV1;
};

export class AgentExecutionModelUnavailableError extends Error {
  readonly capability: AgentExecutionModelCapability;

  constructor(capability: AgentExecutionModelCapability) {
    super(`Execution model unavailable for ${capability} capability`);
    this.capability = capability;
    Object.defineProperty(this, "name", {
      configurable: true,
      value: "AgentExecutionModelUnavailableError",
    });
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

function parseValidationContext(value: unknown): PlanValidationContext {
  const snapshot = preflightSafeJsonValue(value, validationContextSafetyOptions);
  if (!snapshot.ok) {
    throw new Error("Invalid plan validation context");
  }
  const parsed = validationContextDataSchema.safeParse(snapshot.value);
  if (!parsed.success) {
    throw new Error("Invalid plan validation context");
  }
  return parsed.data;
}

function referenceKey(reference: { readonly id: string; readonly version: string }): string {
  return `${reference.id}@${reference.version}`;
}

function artifactKey(artifact: { readonly kind: string; readonly path: string }): string {
  return `${artifact.kind}\u0000${artifact.path}`;
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === rightSet.size && [...leftSet].every((value) => rightSet.has(value));
}

function pipelineForExecution(request: AgentExecutionRequestV1): string {
  return request.kind === "batch" ? "standard" : request.kind;
}

interface ExactCapabilitySelectionValue {
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly workflow_id?: string | undefined;
}

function selectionMatchesCatalogEntry(
  selection: ExactCapabilitySelectionValue,
  entry: AgentCapabilityCatalogEntryV1,
): boolean {
  return entry.profile_id === selection.profile_id &&
    entry.provider_id === selection.provider_id &&
    entry.model_id === selection.model_id &&
    entry.workflow?.workflow_id === selection.workflow_id;
}

function sameExactSelection(
  left: ExactCapabilitySelectionValue,
  right: ExactCapabilitySelectionValue,
): boolean {
  return left.profile_id === right.profile_id &&
    left.provider_id === right.provider_id &&
    left.model_id === right.model_id &&
    left.workflow_id === right.workflow_id;
}

type ExecutionPolicyContext = Pick<AgentContextV2,"capability_catalog"|"resolved_model_policy">;

function unavailableCapability(
  use: AgentExecutionCapabilityProjection,
  context: ExecutionPolicyContext,
  candidates: ReadonlySet<AgentExecutionModelCapability> = new Set(),
): AgentExecutionModelCapability {
  const policy = context.resolved_model_policy?.execution;
  const exactPolicyCapability = use.candidate_capabilities.find((capability) => {
    const configured = policy?.[capability];
    return configured !== undefined && sameExactSelection(use.selection, configured);
  });
  return exactPolicyCapability ??
    use.candidate_capabilities.find((capability) => candidates.has(capability)) ??
    use.candidate_capabilities.find((capability) => policy?.[capability] !== undefined) ??
    use.candidate_capabilities[0]!;
}

function assertCapabilityPolicy(
  use: AgentExecutionCapabilityProjection,
  context: ExecutionPolicyContext,
): void {
  const catalogCapabilities = new Set<AgentExecutionModelCapability>();
  for (const entry of context.capability_catalog) {
    if (!selectionMatchesCatalogEntry(use.selection, entry)) continue;
    for (const capability of use.candidate_capabilities) {
      if (entry.capabilities.includes(capability)) catalogCapabilities.add(capability);
    }
  }
  if (catalogCapabilities.size === 0) {
    throw new AgentExecutionModelUnavailableError(
      unavailableCapability(use, context, catalogCapabilities),
    );
  }
  const policy = context.resolved_model_policy?.execution;
  const configured = [...catalogCapabilities].filter((capability) =>
    policy?.[capability] !== undefined
  );
  if (configured.some((capability) =>
    sameExactSelection(use.selection, policy![capability]!)
  )) {
    return;
  }
  const automatic = context.resolved_model_policy?.schema_version === 2
    ? new Set(context.resolved_model_policy.automatic_execution)
    : new Set<AgentExecutionModelCapability>();
  if ([...catalogCapabilities].some((capability) => automatic.has(capability))) {
    return;
  }
  throw new AgentExecutionModelUnavailableError(
    unavailableCapability(use, context, catalogCapabilities),
  );
}

export function assertExecutionSelectionsMatchPolicy(
  execution: AgentExecutionRequestV1,
  context: ExecutionPolicyContext,
): void {
  // Feed exact field paths back to planning. Never send rejected text or a locator.
  if (execution.kind==="series-production"||execution.kind==="short-drama") {
    const summaries=projectEpisodePlans(execution);
    const recipes=execution.kind==="short-drama"?[execution.input]:execution.input.episodes.map(row=>row.recipe);
    for(const [episode,recipe] of recipes.entries()){
      const prefix=execution.kind==="short-drama"?["input"]:["input","episodes",episode,"recipe"];
      const reject=(path:(string|number)[],fact:NonNullable<CreationOutputDiagnostic["issues"][number]["production"]>)=>{
        throw executionInputValidationFailure(new z.ZodError([{code:"custom",path,message:"Production route or composition capacity unavailable"}]),prefix,fact);
      };
      const summary=summaries[episode]!;
      if("blocked" in summary){
        const limits=compositionPlanningLimits, fps=recipe.output.fps;
        reject(["shots"],{
          reason:"episode_capacity",frames:summary.frames,
          max_frames:Math.min(limits.maxFrames,Math.floor(limits.maxDurationSeconds*fps.numerator/fps.denominator)),
          sources:summary.sources,max_sources:limits.maxSources,planes:summary.planes,max_planes:limits.maxRasterPlanes,
          audio_clips:summary.audio_clips,max_audio_clips:limits.maxAudioClips,
        });
      }
      for(const [index,shot] of recipe.shots.entries()){
        const original=usesNativeAudio(recipe,shot);
        const driven=!original&&recipe.video.dialogue_route!=="voiceover"&&shot.dialogue_cues.some(cue=>cue.delivery==="on_screen");
        if(driven&&recipe.video.fallback)continue; // The retained route pair is validated together by the host.
        const video=(!driven||recipe.video.dialogue_route==="postprocess")&&recipe.video.silent||recipe.video;
        const entry=context.capability_catalog.find(item=>item.capabilities.includes("video")&&selectionMatchesCatalogEntry(video.selection,item));
        const route=entry?.production_capabilities?.find(row=>row.capability==="video")?.routes.find(row=>row.id===video.route_id);
        const direct=entry?.direct_video;
        if(original&&direct&&!direct.native_audio)reject(["shots",index,"audio_mode"],{reason:"native_audio_unavailable"});
        const ceiling=route?.duration_seconds.length&&(driven||route.lip_sync==="none")?Math.max(...route.duration_seconds):direct?.max_duration_seconds;
        const proposal=ceiling ? previewShotSplit(shot,recipe.output.fps,ceiling) : undefined;
        if(proposal){
          const {frames,max_frames,locked,parts}=proposal;
          let cue_end=0;
          reject(["shots",index,"duration_frames"],{
            reason:"shot_duration",frames,max_frames,locked,
            ...(parts.length<=64 ? {proposed_cuts:parts.map(part=>{
              cue_end+=part.utterance_ids.length;
              return {end_frame:part.start_frame+part.duration_frames,cue_end};
            })} : {}),
          });
        }
      }
    }
  }
  const uses = projectAgentExecutionCapabilities(execution);
  for (const {selection,video_size} of uses) {
    if (video_size && !context.capability_catalog.some(entry =>
      selectionMatchesCatalogEntry(selection,entry) &&
      entry.direct_video?.output_sizes.some(size => size.width === video_size.width && size.height === video_size.height)
    )) {
      throw executionInputValidationFailure(new z.ZodError([{
        code: "invalid_value", values: [],
        path: ["authoring", "shots", video_size.shot_index, "video_size"],
        message: "Native video size is unavailable for the selected direct video model",
      }]), execution.kind === "batch" ? ["input", "configuration"] : ["input"]);
    }
  }
  if (context.resolved_model_policy === undefined) {
    for (const use of uses) {
      if (!context.capability_catalog.some((entry) =>
        selectionMatchesCatalogEntry(use.selection, entry) &&
        use.candidate_capabilities.some((capability) =>
          entry.capabilities.includes(capability)
        )
      )) {
        throw new AgentExecutionModelUnavailableError(
          unavailableCapability(use, context),
        );
      }
    }
    return;
  }
  for (const use of uses) {
    assertCapabilityPolicy(use, context);
  }
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) {
    return value;
  }
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) {
      deepFreeze(descriptor.value, visited);
    }
  }
  return Object.freeze(value);
}

function assertRequestAndContextMatch(
  request: AgentPlanRequestV2,
  context: AgentContextV2,
): void {
  if (request.agent_session_id !== context.agent_session_id) {
    throw new Error("Agent session does not match the planning context");
  }
  if (!context.available_pipelines.some((pipeline) => referenceKey(pipeline) === referenceKey(request.pipeline))) {
    throw new Error("Requested pipeline is not registered in the planning context");
  }
  if (!sameSet(
    request.target_artifacts.map(artifactKey),
    context.allocated_target_artifacts.map(artifactKey),
  )) {
    throw new Error("Allocated artifact snapshot does not match the planning request");
  }
  if (
    canonicalJson(request.resolved_model_policy ?? null) !==
    canonicalJson(context.resolved_model_policy ?? null)
  ) {
    throw new Error("Resolved model policy does not match the planning context");
  }
}

export class PlanValidator {
  async revalidateBundle(
    rawBundle: unknown,
    validation: PlanValidationContext,
  ): Promise<ValidatedAgentPlanBundleV1> {
    const bundle = agentPlanBundleSchema.parse(rawBundle);
    const parsedValidation = parseValidationContext(validation);
    const persistedPolicy = bundle.resolved_model_policy;
    const requestPolicy = parsedValidation.request.resolved_model_policy;
    const contextPolicy = parsedValidation.context.resolved_model_policy;
    if (
      canonicalJson(bundle.plan.budget) !== canonicalJson(parsedValidation.request.budget) ||
      (persistedPolicy === undefined) !== (requestPolicy === undefined) ||
      (persistedPolicy === undefined) !== (contextPolicy === undefined) ||
      (persistedPolicy !== undefined && (
        canonicalJson(persistedPolicy) !== canonicalJson(requestPolicy) ||
        canonicalJson(persistedPolicy) !== canonicalJson(contextPolicy)
      ))
    ) {
      throw new Error("Persisted Agent plan bundle is stale");
    }
    const revalidated = await this.validate({
      citations: bundle.citations,
      execution_request: bundle.execution_request,
      model_digest: bundle.model_digest,
      plan: bundle.plan,
      schema_version: 2,
      skill: bundle.skill,
    }, parsedValidation);
    if (canonicalJson(revalidated) !== canonicalJson(bundle)) {
      throw new Error("Persisted Agent plan bundle is stale");
    }
    return revalidated;
  }

  async validate(
    rawCandidate: unknown,
    rawValidationContext: PlanValidationContext,
  ): Promise<ValidatedAgentPlanBundleV1> {
    const validation = parseValidationContext(rawValidationContext);
    const candidateResult = agentPlanCandidateV2Schema.safeParse(rawCandidate);
    if (!candidateResult.success) {
      throw new Error("Invalid Agent planning candidate");
    }
    const proposed = candidateResult.data;
    const candidate = {
      ...proposed,
      plan: {
        ...proposed.plan,
        budget: { ...proposed.plan.budget, max_cost_microunits: validation.request.budget.max_cost_microunits },
      },
    };
    assertRequestAndContextMatch(validation.request, validation.context);
    await validateRegistrySnapshot(validation.context);

    if (candidate.model_digest !== validation.expected_model_digest) {
      throw new Error("Model digest does not match the selected planning model");
    }
    const selectedSkill = validation.context.skill_manifests.find(
      (skill) => referenceKey(skill) === referenceKey(candidate.skill),
    );
    if (selectedSkill === undefined) {
      throw new Error("Selected Skill is not registered in the planning context");
    }

    const execution = parseAgentExecutionRequest(candidate.execution_request);
    if(validation.request.constraints.current_work_ref!==undefined)assertCreationPlanningWorkReference(validation.request.constraints.current_work_ref,execution.kind,execution.kind==="short-drama"||execution.kind==="asset-preparation"||execution.kind==="series-production"?execution.input.work:undefined);
    if(execution.kind==="asset-preparation"&&(validation.request.constraints.native_work!==undefined||validation.request.constraints.current_work_ref!==undefined))assertCreationPlanningAssetPreparation(validation.request.constraints.native_work,validation.request.constraints.current_work_ref,execution.input);
    if(validation.request.constraints.creation_work!==undefined)assertCreationPlanningWorkPipeline(validation.request.constraints.creation_work,execution.kind,execution.kind==="short-drama"?execution.input:undefined,execution.kind==="short-drama"||execution.kind==="asset-preparation"||execution.kind==="series-production"?execution.input.work:undefined);
    if (validation.request.constraints.creation_work !== undefined && execution.kind === "short-drama") {
      assertCreationPlanningWorkNativeStyle(validation.request.constraints.creation_work, execution.input);
      assertCreationPlanningWorkNativeContinuity(validation.request.constraints.creation_work, execution.input);
    }
    if (validation.request.constraints.creation_work !== undefined && (execution.kind === "standard" || execution.kind === "asset-based")) {
      assertCreationPlanningWorkAuthoring(validation.request.constraints.creation_work, execution.input.authoring, execution.kind);
      if (execution.kind === "standard") assertCreationPlanningWorkStandardContinuity(validation.request.constraints.creation_work, execution.input, validation.context.capability_catalog);
    }
    assertExecutionSelectionsMatchPolicy(execution, validation.context);
    const expectedPipelineId = pipelineForExecution(execution);
    if (
      referenceKey(candidate.plan.pipeline) !== referenceKey(validation.request.pipeline) ||
      candidate.plan.pipeline.id !== expectedPipelineId
    ) {
      throw new Error("Candidate Pipeline does not match the request and typed execution request");
    }
    if (!sameSet(
      candidate.plan.target_artifacts.map(artifactKey),
      validation.request.target_artifacts.map(artifactKey),
    )) {
      throw new Error("Candidate artifacts do not match Utility-allocated artifacts");
    }
    if (canonicalJson(candidate.plan.budget) !== canonicalJson(validation.request.budget)) {
      throw new Error("Candidate budget does not match the caller-selected budget");
    }
    if (canonicalJson(candidate.plan.constraints) !== canonicalJson(validation.request.constraints)) {
      throw new Error("Candidate constraints do not match the planning request");
    }
    if (!sameSet(
      candidate.plan.capability_requirements,
      validation.request.capability_requirements,
    )) {
      throw new Error("Candidate capabilities do not match the planning request");
    }

    const registeredTools = new Map(
      validation.context.available_tools.map((tool) => [referenceKey(tool), tool]),
    );
    const allowedTools = new Set(selectedSkill.allowed_tools.map(referenceKey));
    const approvalStages = new Set(candidate.plan.approval_points.map((point) => point.stage));
    let actualToolCalls = 0;
    for (const step of candidate.plan.steps) {
      for (const toolReference of step.tools) {
        actualToolCalls += 1;
        const key = referenceKey(toolReference);
        const tool = registeredTools.get(key);
        if (tool === undefined) {
          throw new Error(`Candidate Tool is not registered: ${key}`);
        }
        if (!allowedTools.has(key)) {
          throw new Error(`Candidate Tool is not allowed by the selected Skill: ${key}`);
        }
        if (tool.stages !== undefined && !tool.stages.includes(step.stage)) {
          throw new Error(`Candidate Tool is not allowed in plan stage ${step.stage}: ${key}`);
        }
        const approvalRequired =
          tool.approval !== "never" ||
          tool.side_effect !== "none" ||
          tool.idempotency === "unsafe";
        if (approvalRequired && !approvalStages.has(step.stage)) {
          throw new Error(`Candidate Tool requires an approval point at stage ${step.stage}: ${key}`);
        }
      }
    }
    if (candidate.plan.estimates.tool_calls !== actualToolCalls) {
      throw new Error("Candidate Tool-call estimate does not match the plan");
    }
    if (candidate.plan.estimates.approval_points !== candidate.plan.approval_points.length) {
      throw new Error("Candidate approval estimate does not match the plan");
    }

    for (const item of validation.context.context_items) {
      const citation = item.citation;
      if (!citation || !("kind" in citation)) continue;
      if (item.content !== await sharedResourceContextPointer(citation) || await sha256Utf8(item.content) !== item.content_digest) throw Error("Shared resource citation differs from retained context bytes");
      const proof = citation.proof;
      if (await sha256Utf8(citation.supplied_text) !== (proof.kind === "indexed_excerpt" ? proof.chunk_digest : proof.page.page_digest)) throw Error("Shared resource citation text does not match its owner proof");
      if (proof.kind === "section_page" && !(validation.context.source_guidance ?? []).some(page => canonicalJson(creationAppliedResourceProof(page)) === canonicalJson(proof.page) && page.text === citation.supplied_text)) throw Error("Shared section citation is absent from retained source guidance");
    }
    const availableCitations = new Set(
      validation.context.context_items.flatMap((item) =>
        item.citation === undefined ? [] : [canonicalJson(item.citation)]
      ),
    );
    for (const citation of candidate.citations) {
      if (!availableCitations.has(canonicalJson(citation))) {
        throw new Error("Candidate citation is absent from the assembled context");
      }
    }

    const candidateDigest = await canonicalSha256(candidate);
    const planId = `pln_${(await sha256Utf8(`${validation.request.agent_session_id}:${candidateDigest}`)).slice(0, 32)}`;
    const bundleWithoutDigest = {
      agent_session_id: validation.request.agent_session_id,
      citations: candidate.citations,
      context_digest: validation.context.context_digest,
      execution_request: execution,
      model_digest: candidate.model_digest,
      plan: candidate.plan,
      plan_id: planId,
      prompt_digest: validation.context.prompt_digest,
      ...(validation.context.planning_methods ? { planning_methods: validation.context.planning_methods } : {}),
      ...(validation.context.planning_skill_selection ? { planning_skill_selection: validation.context.planning_skill_selection } : {}),
      ...(validation.context.analysis_scope?{analysis_scope:validation.context.analysis_scope}:{}),
      ...(validation.context.planning_research_owner ? { planning_research_owner: validation.context.planning_research_owner } : {}),
      ...(() => {
        const researchContextItems = validation.context.context_items.filter((item) =>
          item.scope.kind === "episodic" && item.scope.id === "external-research" &&
          item.stable_id.startsWith("research.")
        );
        return researchContextItems.length === 0
          ? {}
          : { research_context_items: researchContextItems };
      })(),
      registry_digest: validation.context.registry_digest,
      ...(validation.context.resolved_model_policy === undefined
        ? {}
        : { resolved_model_policy: validation.context.resolved_model_policy }),
      schema_version: 1 as const,
      skill: candidate.skill,
      skill_set_digest: validation.context.skill_set_digest,
      status: "awaiting_approval" as const,
    };
    const parsedBundle = agentPlanBundleSchema.parse({
      ...bundleWithoutDigest,
      bundle_digest: await canonicalSha256(bundleWithoutDigest),
    });
    return deepFreeze({
      ...parsedBundle,
      execution_request: execution,
    }) as ValidatedAgentPlanBundleV1;
  }
}
