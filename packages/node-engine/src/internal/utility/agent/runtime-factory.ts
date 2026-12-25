import type {CreationContextMetrics,AgentPlanningContextMetrics} from "@onepix/agent-runtime";
import { createHash } from "node:crypto";
import { z } from "zod";
import { canProposeFunction, resolveModelCapability, modelCapabilityFingerprint, modelImageProbeState, modelPlanningConfigurations } from "@onepix/provider-adapters";
import { verifyProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { textOutputTokenAllowance, isModelCapabilityCandidate, textGenerationRequestSchema, type ProviderConfigSnapshot, type TextReasoningMode, type TextGenerationRequest } from "@onepix/model-ports";
import { canonicalCreationValue, CreationSessionError } from "@onepix/application";

import {
  AgentPlanningFailure,
  creationExecutionInputsSchema, type CreationExecutionInputsV1,
  agentCapabilityCatalogSchema,
  agentManagedToolsSchema,
  agentPlanCandidateV2Schema,
  agentResolvedModelPolicyV2Schema,
  type AgentCapability,
  type AgentCapabilityCatalogV1,
  type AgentExactModelSelectionV1,
  type AgentExecutionModelCapability,
  type AgentExecutionModelSelectionsV1,
  type AgentManagedToolName,
  type AgentManagedToolsV1,
  type AgentModelOverrides,
  type AgentResolvedModelPolicy,
  type AgentContextV2,
  type AgentPlanResult,
  type AgentPlanRequestV2,
  type AgentRunOptions,
  type AgentRuntimePort,
  type CreationDecisionPort,
  type AgentConversationDecisionV1,
  type AgentConversationRequestV1,
} from "@onepix/agent-contracts";
import {
  createOnePixAgentsModelProvider,
  OpenAiAgentsCreationAdapter,
  OpenAiAgentsConversationAdapter,
  OpenAiAgentsPlanningAdapter,
  OpenAiPlanningResearchAdapter,
  type AgentConversationDecisionPort,
  type AgentConversationDecisionOptions,
  type AgentPlanningExecutionSchemaCatalog,
  type AgentPlanningExecutionRequestValidator,
  type AgentPlanningRuntimeTracePort,
} from "@onepix/agent-runtime";
import type { AgentAvailabilityV1 } from "@onepix/contracts";
import type { AgentPlanningResearchDecisionPort } from "@onepix/agent-planning";
import type {
  ManagedTextGenerationPort,
  ProviderRegistryLease,
  TextExecutionConfigV1,
  TextGenerationPort,
} from "@onepix/model-ports";
import { taskIdSchema, type TaskId } from "@onepix/domain";

import type { UtilityExecutionMode } from "../../utility-execution-mode.js";
import {
  desktopAgentPlanningExecutionSchemas,
  desktopAgentPlanningCompactExecutionSchemas,
  desktopSeriesRetainedRetryExecutionSchema,
  validateDesktopAgentPlanningExecutionRequest,
} from "./planning-schemas.js";

const fixtureProfileId = "provider_profile_00000000000000000000000000";
const fixtureDriftProfileId = "provider_profile_00000000000000000000000005";
const agentExecutionModelCapabilities = [
  "image",
  "speech",
  "text",
  "transcription",
  "video",
  "vision",
] as const satisfies readonly AgentExecutionModelCapability[];
const agentExecutionModelCapabilitySet = new Set<string>(agentExecutionModelCapabilities);
const fixtureCapabilityCatalog = deepFreeze(agentCapabilityCatalogSchema.parse([{
  alias: "Production",
  supports_structured_json: true,
  planning_capability: "supported",
  capabilities: ["image", "speech", "text", "video", "vision"],
  model_display_name: "fixture",
  model_id: "fixture",
  profile_id: fixtureProfileId,
  provider_display_name: "Deterministic",
  provider_id: "deterministic",
}]));
const fixtureDriftCapabilityCatalog = deepFreeze(agentCapabilityCatalogSchema.parse([{
  alias: "Staging",
  supports_structured_json: true,
  planning_capability: "supported",
  capabilities: ["image", "speech", "text", "video", "vision"],
  model_display_name: "fixture",
  model_id: "fixture",
  profile_id: fixtureDriftProfileId,
  provider_display_name: "Deterministic",
  provider_id: "deterministic",
}]));
const fixtureCapabilityDefaults = fixtureExecutionDefaults(fixtureProfileId);
const fixtureDriftCapabilityDefaults = fixtureExecutionDefaults(fixtureDriftProfileId);
export interface AgentRuntimeSelectionV1 {
  readonly reasoning?: TextGenerationRequest["reasoning"] | undefined;
  readonly context_window_tokens?: number | undefined;
  readonly capability_catalog: AgentCapabilityCatalogV1;
  readonly model_digest: string;
  readonly model_id: string;
  readonly planning_model_digest: string;
  readonly managed_tools?: readonly AgentManagedToolName[] | undefined;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly resolved_model_policy: AgentResolvedModelPolicy;
  readonly snapshot_id: string;
}

export interface AgentRuntimePlanningAttemptV1 extends AgentRuntimeSelectionV1 {
  assertActive(): void;
  release(): void;
  researchDecisions?(
    request: AgentPlanRequestV2,
  ): AgentPlanningResearchDecisionPort;
  readonly runtime: AgentRuntimePort;
}

export interface AgentRuntimeBuilderInput extends Omit<
  AgentRuntimeSelectionV1,
  "planning_model_digest" | "resolved_model_policy"
> {
  readonly execution_request_schemas: AgentPlanningExecutionSchemaCatalog;
  readonly compact_execution_request_schemas?: Partial<AgentPlanningExecutionSchemaCatalog>;
  readonly series_retained_retry_execution_request_schema?: AgentPlanningExecutionSchemaCatalog["series-production"];
  readonly recordContextMetrics?:(record:AgentPlanningContextMetrics)=>void;
  readonly managed_text_generation?: ManagedTextGenerationPort | undefined;
  readonly prompt_version: string;
  readonly text_generation: TextGenerationPort;
  readonly trace?: AgentPlanningRuntimeTracePort | undefined;
  readonly validate_execution_request: AgentPlanningExecutionRequestValidator;
}

import { creationModelIdentitySchema, skillEvaluationModelIdentitySchema, type CreationModelIdentityV1 } from "../../creation-model-identity.js";
export { creationModelIdentitySchema, skillEvaluationModelIdentitySchema, type CreationModelIdentityV1 } from "../../creation-model-identity.js";
export interface CreationModelLease {
  readonly identity: CreationModelIdentityV1;
  readonly decisions: CreationDecisionPort;
  readonly reviewText?: TextGenerationPort;
  readonly contextBudgetSource?: "declared" | "fallback";
  executionInputs(overrides?: AgentModelOverrides): Omit<CreationExecutionInputsV1,"standard_template"|"standard_template_issue">;
  evaluationIdentity(taskId: TaskId): SkillEvaluationModelIdentityV1;
  release(): void;
}
export type SkillEvaluationModelIdentityV1 = z.infer<typeof skillEvaluationModelIdentitySchema>;
export interface SkillEvaluationModelLease {
  readonly identity: SkillEvaluationModelIdentityV1;
  readonly text_generation: TextGenerationPort;
  release(): void;
}

export interface AgentRuntimeFactory {
  readonly runtime: AgentRuntimePort;
  beginSkillEvaluation(taskId: TaskId, overrides?: AgentModelOverrides): Promise<SkillEvaluationModelLease | undefined>;
  restoreSkillEvaluation(identity: SkillEvaluationModelIdentityV1): Promise<SkillEvaluationModelLease>;
  availability(): Promise<AgentAvailabilityV1>;
  beginPlanning(
    overrides?: AgentModelOverrides,
    trace?: AgentPlanningRuntimeTracePort,
  ): Promise<AgentRuntimePlanningAttemptV1 | undefined>;
  conversation(): AgentConversationDecisionPort;
  beginCreation(overrides?: AgentModelOverrides): Promise<CreationModelLease | undefined>;
  restoreCreation(identity: CreationModelIdentityV1): Promise<CreationModelLease>;
  managedToolDefaults(
    overrides?: AgentModelOverrides,
  ): Promise<AgentManagedToolsV1 | undefined>;
  selection(
    overrides?: AgentModelOverrides,
  ): Promise<AgentRuntimeSelectionV1 | undefined>;
}

export interface AgentRuntimeFactoryOptions {
  readonly recordCreationContextMetrics?:(record:CreationContextMetrics)=>void;
  readonly recordPlanningContextMetrics?:(record:AgentPlanningContextMetrics)=>void;
  readonly reservePlanningCall?:(agentSessionId:string,request:unknown)=>Promise<void>;
  readonly executionMode: UtilityExecutionMode;
  readonly fixtureCatalogDrifted?: (() => boolean) | undefined;
  readonly fixtureRuntime?: AgentRuntimePort;
  readonly providerHost: {
    listImageToVideoCapabilities?(lease: ProviderRegistryLease): Promise<readonly import("@onepix/contracts").ImageToVideoCapabilityEntry[]>;
    retainAgentCurrent(): ProviderRegistryLease;
    restore?(snapshot: ProviderConfigSnapshot, taskId: TaskId | undefined, scope: "agent-interactive"): Promise<ProviderRegistryLease>;
  };
  readonly resourceUsage?: {
    beginPlanning(agentSessionId: string): void;
    finishPlanning(agentSessionId: string): void;
    settlePlanning(agentSessionId: string, taskId: TaskId): Promise<void>;
    wrapManagedText(
      agentSessionId: string,
      port: ManagedTextGenerationPort,
    ): ManagedTextGenerationPort;
    wrapText(agentSessionId: string, port: TextGenerationPort): TextGenerationPort;
  };
  readonly runtimeBuilder?: (input: AgentRuntimeBuilderInput) => AgentRuntimePort;
  readonly useFixture?: boolean;
}

export function planningModelCallReservation(agentSessionId:string,raw:unknown) {
  const request=textGenerationRequestSchema.pick({correlation_id:true,selection:true}).strip().parse(raw);
  const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
  return {call_id:`planning_${hash([agentSessionId,request.correlation_id])}`,kind:"main" as const,request_digest:hash(raw),model_digest:hash(request.selection),estimated_cost:{kind:"unknown" as const}};
}

export function wrapPlanningModelBudget<T extends TextGenerationPort>(port:T,agentSessionId:string,reserve:AgentRuntimeFactoryOptions["reservePlanningCall"]):T {
  if(!reserve)return port;
  const admit=async(request:unknown,signal:AbortSignal)=>{
    signal.throwIfAborted();
    try{await reserve(agentSessionId,request);}
    catch(error){
      if(error instanceof CreationSessionError&&error.code==="BUDGET_EXCEEDED")throw new AgentPlanningFailure({code:"over_budget",diagnostic:{schema_version:1,stage:"model_planning",reason:"task_budget_exhausted"},retryable:false});
      throw error;
    }
    signal.throwIfAborted();
  };
  const managed= "generateManaged" in port?port as unknown as ManagedTextGenerationPort:undefined;
  return {...port,generate:async(request:Parameters<TextGenerationPort["generate"]>[0],signal:AbortSignal)=>{await admit(request,signal);return port.generate(request,signal);},...(managed?{generateManaged:async(request:Parameters<ManagedTextGenerationPort["generateManaged"]>[0],signal:AbortSignal)=>{await admit(request,signal);return managed.generateManaged(request,signal);}}:{})} as T;
}

export function createAgentRuntimeFactory(
  options: AgentRuntimeFactoryOptions,
): AgentRuntimeFactory {
  const fixtureEnabled = options.executionMode === "development" &&
    options.useFixture === true && options.fixtureRuntime !== undefined;
  const runtimeBuilder = options.runtimeBuilder ?? defaultRuntimeBuilder;

  const fixtureSelection = (
    overrides?: AgentModelOverrides,
  ): AgentRuntimeSelectionV1 | undefined => {
    const planning = overrides?.planning ?? {
      model_id: "fixture",
      profile_id: fixtureProfileId,
      provider_id: "deterministic",
    };
    if (
      planning.workflow_id !== undefined ||
      planning.model_id !== "fixture" ||
      planning.profile_id !== fixtureProfileId ||
      planning.provider_id !== "deterministic"
    ) return undefined;
    const executionPolicy = resolveExecutionPolicy(
      fixtureCapabilityCatalog,
      fixtureCapabilityDefaults,
      overrides?.execution,
    );
    if (executionPolicy === undefined) return undefined;
    const resolvedModelPolicy = deepFreeze(agentResolvedModelPolicyV2Schema.parse({
      ...executionPolicy,
      ...(overrides?.reasoning_mode === undefined ? {} : { reasoning_mode: overrides.reasoning_mode }),
      planning,
      schema_version: 2,
    }));
    return Object.freeze({
      capability_catalog: fixtureCapabilityCatalog,
      model_digest: digestSelection(
        fixtureProfileId,
        "deterministic",
        "fixture",
        "fixture",
        executionPolicy.execution,
      ),
      model_id: "fixture",
      planning_model_digest: digestSelection(
        fixtureProfileId,
        "deterministic",
        "fixture",
        "fixture",
      ),
      profile_id: fixtureProfileId,
      provider_id: "deterministic",
      resolved_model_policy: resolvedModelPolicy,
      snapshot_id: "fixture",
    });
  };

  const selection = async (
    overrides?: AgentModelOverrides,
  ): Promise<AgentRuntimeSelectionV1 | undefined> => {
    if (fixtureEnabled) {
      return fixtureSelection(overrides);
    }
    let lease: ProviderRegistryLease | undefined;
    try {
      lease = options.providerHost.retainAgentCurrent();
      return resolveRuntimeSelectionFromLease(lease, overrides, await scopedCapabilityCatalog(lease));
    } catch {
      return undefined;
    } finally {
      lease?.release();
    }
  };

  const managedToolDefaults = async (
    overrides?: AgentModelOverrides,
  ): Promise<AgentManagedToolsV1 | undefined> => {
    if (fixtureEnabled) return undefined;
    if (overrides?.schema_version === 2 && overrides.planning === null) {
      return undefined;
    }
    let lease: ProviderRegistryLease | undefined;
    try {
      lease = options.providerHost.retainAgentCurrent();
      const selected = resolvePlanningSelectionFromLease(
        lease,
        planningResolution(overrides),
      );
      const centralPlanning = lease.snapshot.agent_defaults.planning;
      const centralTools = lease.snapshot.agent_defaults.managed_tools;
      if (
        selected === undefined ||
        centralPlanning === undefined ||
        centralTools === undefined ||
        centralPlanning.workflow_id !== undefined ||
        selected.model_id !== centralPlanning.model_id ||
        selected.profile_id !== centralPlanning.profile_id ||
        selected.provider_id !== centralPlanning.provider_id ||
        selected.managed_tools === undefined ||
        centralTools.tools.some((tool) => !selected.managed_tools!.includes(tool))
      ) return undefined;
      return deepFreeze(agentManagedToolsSchema.parse(centralTools));
    } catch {
      return undefined;
    } finally {
      lease?.release();
    }
  };

  async function scopedCapabilityCatalog(lease: ProviderRegistryLease): Promise<AgentCapabilityCatalogV1> {
    const motion = await options.providerHost.listImageToVideoCapabilities?.(lease);
    return capabilityCatalogFromLease(lease, motion);
  }

  const planWithLease = async (
    lease: ProviderRegistryLease,
    request: AgentPlanRequestV2,
    context: AgentContextV2,
    runOptions: AgentRunOptions,
    trace?: AgentPlanningRuntimeTracePort,
  ): Promise<AgentPlanResult> => {
    const selected = resolvePlanningSelectionFromLease(
      lease,
      planningResolutionForRequest(request),
      await scopedCapabilityCatalog(lease),
    );
    if (selected === undefined) {
      return { reason: "agent_disabled", status: "disabled" };
    }
    const selection = {
      model_id: selected.model_id,
      profile_id: selected.profile_id,
      provider_id: selected.provider_id,
    } as const;
    let text: TextGenerationPort;
    let managedText: ManagedTextGenerationPort | undefined;
    if (request.managed_tools === undefined) {
      const rawText = wrapPlanningModelBudget(lease.resolveText(selection),request.agent_session_id,options.reservePlanningCall);
      text = options.resourceUsage?.wrapText(
        request.agent_session_id,
        rawText,
      ) ?? rawText;
    } else {
      if (
        selected.managed_tools === undefined ||
        request.managed_tools.tools.some((tool) =>
          !selected.managed_tools!.includes(tool)
        ) ||
        lease.resolveManagedText === undefined
      ) {
        throw new Error("agent_managed_tools_unavailable");
      }
      const rawManagedText = wrapPlanningModelBudget(lease.resolveManagedText(selection),request.agent_session_id,options.reservePlanningCall);
      managedText = options.resourceUsage?.wrapManagedText(
        request.agent_session_id,
        rawManagedText,
      ) ?? rawManagedText;
      text = managedText;
    }
    const modelDigest = digestSelection(
      selected.profile_id,
      selected.provider_id,
      selected.model_id,
      selected.snapshot_id,
      request.resolved_model_policy?.execution ?? {},
      selected.reasoning?.mode,
    );
    const adapter = runtimeBuilder({
      ...selected,
      execution_request_schemas: desktopAgentPlanningExecutionSchemas,
      compact_execution_request_schemas: desktopAgentPlanningCompactExecutionSchemas,
      series_retained_retry_execution_request_schema: desktopSeriesRetainedRetryExecutionSchema,
      ...(options.recordPlanningContextMetrics?{recordContextMetrics:options.recordPlanningContextMetrics}:{}),
      ...(managedText === undefined
        ? {}
        : { managed_text_generation: managedText }),
      model_digest: modelDigest,
      prompt_version: request.prompt_version,
      text_generation: text,
      validate_execution_request: validateDesktopAgentPlanningExecutionRequest,
      ...(trace === undefined ? {} : { trace }),
    });
    const result = await adapter.plan(request, context, runOptions);
    if (result.status !== "candidate") return result;
    return Object.freeze({
      candidate: agentPlanCandidateV2Schema.parse({
        ...result.candidate,
        model_digest: modelDigest,
      }),
      status: "candidate" as const,
    });
  };

  const runtime: AgentRuntimePort = Object.freeze({
    async plan(
      request: AgentPlanRequestV2,
      context: AgentContextV2,
      runOptions: AgentRunOptions,
    ): Promise<AgentPlanResult> {
      if (fixtureEnabled) {
        const selected = fixtureSelection(
          request.resolved_model_policy ?? request.model_overrides,
        );
        if (selected === undefined) {
          return { reason: "agent_disabled", status: "disabled" };
        }
        const requestedPlanning = effectivePlanningSelection(request);
        if (
          requestedPlanning !== undefined &&
          !samePlanningSelection(selected, requestedPlanning)
        ) {
          return { reason: "agent_disabled", status: "disabled" };
        }
        const result = await options.fixtureRuntime!.plan(request, context, runOptions);
        if (result.status !== "candidate") return result;
        return Object.freeze({
          candidate: agentPlanCandidateV2Schema.parse({
            ...result.candidate,
            model_digest: selected.model_digest,
          }),
          status: "candidate" as const,
        });
      }
      let lease: ProviderRegistryLease | undefined;
      try {
        lease = options.providerHost.retainAgentCurrent();
        return await planWithLease(lease, request, context, runOptions);
      } finally {
        lease?.release();
      }
    },
  });

  const beginPlanning = async (
    overrides?: AgentModelOverrides,
    trace?: AgentPlanningRuntimeTracePort,
  ): Promise<AgentRuntimePlanningAttemptV1 | undefined> => {
    if (fixtureEnabled) {
      const selected = fixtureSelection(overrides);
      if (selected === undefined) return undefined;
      return Object.freeze({
        ...selected,
        assertActive() {},
        release() {},
        runtime,
      });
    }
    let lease: ProviderRegistryLease | undefined;
    try {
      lease = options.providerHost.retainAgentCurrent();
      const selected = resolveRuntimeSelectionFromLease(lease, overrides, await scopedCapabilityCatalog(lease));
      if (selected === undefined) {
        lease.release();
        lease = undefined;
        return undefined;
      }
      const retainedLease = lease;
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        retainedLease.release();
      };
      const boundRuntime: AgentRuntimePort = Object.freeze({
        async plan(
          request: AgentPlanRequestV2,
          context: AgentContextV2,
          runOptions: AgentRunOptions,
        ) {
          if (released) throw new Error("agent_provider_snapshot_released");
          return planWithLease(retainedLease, request, context, runOptions, trace);
        },
      });
      const researchDecisions = (
        request: AgentPlanRequestV2,
      ): AgentPlanningResearchDecisionPort => {
        if (released) throw new Error("agent_provider_snapshot_released");
        const planning = resolvePlanningSelectionFromLease(
          retainedLease,
          planningResolutionForRequest(request),
        );
        if (planning === undefined) throw new Error("Agent research model is unavailable");
        const rawText = wrapPlanningModelBudget(retainedLease.resolveText({
          model_id: planning.model_id,
          profile_id: planning.profile_id,
          provider_id: planning.provider_id,
        }),request.agent_session_id,options.reservePlanningCall);
        const text = options.resourceUsage?.wrapText(
          request.agent_session_id,
          rawText,
        ) ?? rawText;
        return new OpenAiPlanningResearchAdapter({
          model_id: planning.model_id,
          model_provider: createOnePixAgentsModelProvider({
            ...(planning.reasoning === undefined ? {} : { reasoning: planning.reasoning }),
            ...(planning.context_window_tokens === undefined ? {} : { context_window_tokens: planning.context_window_tokens }),
            max_output_tokens: 16_384,
            model_id: planning.model_id,
            profile_id: planning.profile_id,
            provider_id: planning.provider_id,
            text_generation: text,
          }),
        });
      };
      lease = undefined;
      return Object.freeze({
        ...selected,
        assertActive() {
          if (released) throw new Error("agent_provider_snapshot_released");
          if (retainedLease.snapshot_id !== selected.snapshot_id) throw new Error("agent_provider_snapshot_conflict");
        },
        release,
        researchDecisions,
        runtime: boundRuntime,
      });
    } catch {
      lease?.release();
      return undefined;
    }
  };

  const retainedIdentity = (lease: ProviderRegistryLease, resolution: PlanningResolution): CreationModelIdentityV1 | undefined => {
    const snapshot = verifyProviderConfigSnapshot(lease.snapshot);
    if (snapshot.snapshot_id !== lease.snapshot_id) throw Error("skill_evaluation_snapshot_mismatch");
    const selected = resolvePlanningSelectionFromLease(lease, resolution);
    if (!selected) return undefined;
    return creationModelIdentitySchema.parse({ schema_version: 1,
      selection: { model_id: selected.model_id, profile_id: selected.profile_id, provider_id: selected.provider_id },
      reasoning_mode: selected.reasoning?.mode ?? "auto",
      provider_snapshot: snapshot, snapshot_id: selected.snapshot_id, model_digest: selected.planning_model_digest });
  };
  const creationLease = async (lease: ProviderRegistryLease, resolution: PlanningResolution): Promise<CreationModelLease | undefined> => {
    const identity = retainedIdentity(lease, resolution);
    if (!identity) return undefined;
    const selected = identity.selection;
    const catalog=await scopedCapabilityCatalog(lease);
    const defaults=capabilityDefaultsFromLease(lease,catalog);
    const inputs=deepFreeze(creationExecutionInputsSchema.parse({schema_version:1,
      provider_snapshot:{id:identity.snapshot_id,digest:identity.snapshot_id.slice("provider_snapshot_".length)},
      capability_catalog:catalog,capability_defaults:defaults}));
    const contextWindow = lease.snapshot.profiles.find(profile => profile.profile_id === selected.profile_id)?.models.find(model => model.model_id === selected.model_id)?.context_window_tokens;
    // Share planning's completion reserve; the bridge bounds it by the pinned model context.
    const profile = lease.snapshot.profiles.find(row => row.profile_id === selected.profile_id);
    const reviewText = lease.resolveText(selected);
    const decisions = new OpenAiAgentsCreationAdapter({ model_id: selected.model_id,
      nativeProposal: !!profile && canProposeFunction(profile, selected.model_id),
      ...(options.recordCreationContextMetrics?{recordContextMetrics:options.recordCreationContextMetrics}:{}),
      model_provider: createOnePixAgentsModelProvider({ max_output_tokens: 32_768, ...selected, reasoning: { schema_version: 1, mode: identity.reasoning_mode ?? "auto", effort: "high" }, ...(contextWindow === undefined ? {} : { context_window_tokens: contextWindow }), text_generation: reviewText }) });
    let released = false;
    return Object.freeze({ identity, decisions, reviewText, contextBudgetSource: contextWindow === undefined ? "fallback" : "declared",
      executionInputs(overrides?:AgentModelOverrides){
        if(released)throw Error("creation_model_released");
        const policy=resolveExecutionPolicy(catalog,defaults,overrides?.execution);
        if(!policy)throw Error("creation_execution_policy_unavailable");
        return deepFreeze(creationExecutionInputsSchema.parse({...inputs,capability_defaults:policy.execution,resolved_model_policy:{schema_version:2,planning:selected,...policy}}));
      },
      evaluationIdentity(taskId: TaskId) { return skillEvaluationModelIdentitySchema.parse({ ...identity, task_id: taskId }); },
      release() { if (released) return; released = true; lease.release(); },
    });
  };
  const evaluationLease = (lease: ProviderRegistryLease, taskId: TaskId, resolution: PlanningResolution): SkillEvaluationModelLease | undefined => {
    const original = retainedIdentity(lease, resolution);
    if (!original) return undefined;
    const identity = skillEvaluationModelIdentitySchema.parse({ ...original, task_id: taskId });
    const text = lease.resolveText(identity.selection);
    let released = false;
    return Object.freeze({ identity,
      text_generation: Object.freeze({ async generate(raw, signal) {
        if (released) throw Error("skill_evaluation_model_released");
        signal.throwIfAborted();
        const request = textGenerationRequestSchema.parse(raw), selection = request.selection;
        if (request.task_id !== identity.task_id || selection.workflow_id !== undefined ||
          selection.model_id !== identity.selection.model_id || selection.profile_id !== identity.selection.profile_id || selection.provider_id !== identity.selection.provider_id) {
          throw Error("skill_evaluation_request_identity_mismatch");
        }
        return text.generate(request, signal);
      } } satisfies TextGenerationPort),
      release() { if (released) return; released = true; lease.release(); },
    });
  };

  return Object.freeze({
    async beginSkillEvaluation(rawTaskId: TaskId, overrides?: AgentModelOverrides) {
      const taskId = taskIdSchema.parse(rawTaskId);
      if (fixtureEnabled) return undefined;
      let lease: ProviderRegistryLease | undefined;
      try {
        lease = options.providerHost.retainAgentCurrent();
        const retained = evaluationLease(lease, taskId, planningResolution(overrides));
        if (retained) lease = undefined;
        return retained;
      } finally { lease?.release(); }
    },
    async restoreSkillEvaluation(rawIdentity: SkillEvaluationModelIdentityV1) {
      const identity = skillEvaluationModelIdentitySchema.parse(rawIdentity);
      if (fixtureEnabled || !options.providerHost.restore) throw Error("skill_evaluation_restore_unavailable");
      let lease: ProviderRegistryLease | undefined;
      try {
        lease = await options.providerHost.restore(identity.provider_snapshot, identity.task_id, "agent-interactive");
        if (verifyProviderConfigSnapshot(lease.snapshot).snapshot_id !== identity.snapshot_id || lease.snapshot_id !== identity.snapshot_id) throw Error("skill_evaluation_snapshot_mismatch");
        const retained = evaluationLease(lease, identity.task_id, { explicit: identity.selection, skip_global: true, reasoning_mode: identity.reasoning_mode });
        if (!retained) throw Error("skill_evaluation_model_unavailable");
        lease = undefined;
        return retained;
      } finally { lease?.release(); }
    },
    async availability(): Promise<AgentAvailabilityV1> {
      if (fixtureEnabled) {
        const drifted = options.fixtureCatalogDrifted?.() === true;
        return {
          available: true,
          capability_defaults: drifted
            ? fixtureDriftCapabilityDefaults
            : fixtureCapabilityDefaults,
          capability_catalog: drifted
            ? fixtureDriftCapabilityCatalog
            : fixtureCapabilityCatalog,
          planning_default: {
            model_id: "fixture",
            profile_id: drifted ? fixtureDriftProfileId : fixtureProfileId,
            provider_id: "deterministic",
          },
        };
      }
      let lease: ProviderRegistryLease | undefined;
      try {
        lease = options.providerHost.retainAgentCurrent();
        const capabilityCatalog = await scopedCapabilityCatalog(lease);
        if (!capabilityCatalog.some(entry => entry.workflow === undefined && entry.capabilities.includes("text"))) {
          return { available: false, reason: "provider_unavailable" };
        }
        const planningDefault = exactCatalogSelection(
          capabilityCatalog,
          lease.snapshot.agent_defaults.planning,
          "text",
        );
        return {
          available: true,
          reasoning_default: lease.snapshot.agent_defaults.reasoning_mode ?? "auto",
          capability_defaults: capabilityDefaultsFromLease(lease, capabilityCatalog),
          capability_catalog: capabilityCatalog,
          ...(planningDefault === undefined
            ? {}
            : { planning_default: planningDefault }),
        };
      } catch (error) {
        return {
          available: false,
          reason: error instanceof AgentCatalogProjectionError
            ? "registry_invalid"
            : "provider_unavailable",
        };
      } finally {
        lease?.release();
      }
    },
    async beginCreation(overrides?: AgentModelOverrides) {
      let lease: ProviderRegistryLease | undefined;
      try {
        lease = options.providerHost.retainAgentCurrent();
        const retained = await creationLease(lease, planningResolution(overrides));
        if (retained) lease = undefined;
        return retained;
      } finally { lease?.release(); }
    },
    async restoreCreation(rawIdentity: CreationModelIdentityV1) {
      const identity = creationModelIdentitySchema.parse(rawIdentity);
      if (fixtureEnabled || !options.providerHost.restore) throw Error("creation_restore_unavailable");
      let lease: ProviderRegistryLease | undefined;
      try {
        lease = await options.providerHost.restore(identity.provider_snapshot, undefined, "agent-interactive");
        if (verifyProviderConfigSnapshot(lease.snapshot).snapshot_id !== identity.snapshot_id || lease.snapshot_id !== identity.snapshot_id) throw Error("creation_snapshot_mismatch");
        const retained = await creationLease(lease, { explicit: identity.selection, skip_global: true, reasoning_mode: identity.reasoning_mode });
        if (!retained) throw Error("creation_model_unavailable");
        lease = undefined;
        return retained;
      } finally { lease?.release(); }
    },
    conversation(): AgentConversationDecisionPort {
      if (fixtureEnabled) {
        return Object.freeze({
          async decide(
            request: AgentConversationRequestV1,
            runOptions: AgentConversationDecisionOptions,
          ): Promise<AgentConversationDecisionV1> {
            runOptions.signal.throwIfAborted();
            return {
              assistant_message: "方案已准备好，请确认后执行。",
              decision: "plan",
              rolling_summary: request.rolling_summary ?? request.latest_user_message,
              schema_version: 1,
            };
          },
        });
      }
      return Object.freeze({
        async decide(
          request: AgentConversationRequestV1,
          runOptions: AgentConversationDecisionOptions,
        ): Promise<AgentConversationDecisionV1> {
          let lease: ProviderRegistryLease | undefined;
          try {
            lease = options.providerHost.retainAgentCurrent();
            const selected = resolvePlanningSelectionFromLease(
              lease,
              planningResolution(runOptions.modelOverrides),
            );
            if (selected === undefined) {
              throw new Error("Agent conversation model is unavailable");
            }
            const text = lease.resolveText({
              model_id: selected.model_id,
              profile_id: selected.profile_id,
              provider_id: selected.provider_id,
            });
            return new OpenAiAgentsConversationAdapter({
              model_id: selected.model_id,
              model_provider: createOnePixAgentsModelProvider({
                reasoning: { schema_version: 1, mode: selected.reasoning?.mode ?? "auto", effort: "low" },
                ...(selected.context_window_tokens === undefined ? {} : { context_window_tokens: selected.context_window_tokens }),
                max_output_tokens: 4_096,
                model_id: selected.model_id,
                profile_id: selected.profile_id,
                provider_id: selected.provider_id,
                text_generation: text,
              }),
            }).decide(request, runOptions);
          } finally {
            lease?.release();
          }
        },
      });
    },
    beginPlanning,
    managedToolDefaults,
    runtime,
    selection,
  });
}

function fixtureExecutionDefaults(
  profileId: string,
): AgentExecutionModelSelectionsV1 {
  const selection = Object.freeze({
    model_id: "fixture",
    profile_id: profileId,
    provider_id: "deterministic",
  });
  return deepFreeze({
    image: selection,
    speech: selection,
    text: selection,
    video: selection,
    vision: selection,
  });
}

function resolvePlanningSelectionFromLease(
  lease: ProviderRegistryLease,
  resolution: PlanningResolution = { skip_global: false },
  capabilityCatalog: AgentCapabilityCatalogV1 = capabilityCatalogFromLease(lease),
): Omit<AgentRuntimeSelectionV1, "resolved_model_policy"> | undefined {
  const reasoningMode = resolution.reasoning_mode ?? lease.snapshot.agent_defaults.reasoning_mode ?? "auto";
  const selected = resolution.explicit ??
    (resolution.skip_global ? undefined : lease.snapshot.agent_defaults.planning) ??
    firstAutomaticPlanningSelection(lease, capabilityCatalog, reasoningMode);
  if (selected === undefined || selected.workflow_id !== undefined) return undefined;
  const model = capabilityCatalog.find((candidate) =>
    candidate.profile_id === selected.profile_id &&
    candidate.provider_id === selected.provider_id &&
    candidate.model_id === selected.model_id &&
    planningCandidateCapability(lease, candidate, reasoningMode) !== undefined
  );
  if (model === undefined) return undefined;
  const descriptor = lease.snapshot.profiles.find(profile => profile.profile_id === selected.profile_id)?.models.find(model => model.model_id === selected.model_id);
  return deepFreeze({
    reasoning: { schema_version: 1, mode: reasoningMode, effort: "high" },
    ...(descriptor?.context_window_tokens === undefined ? {} : { context_window_tokens: descriptor.context_window_tokens }),
    capability_catalog: capabilityCatalog,
    model_digest: digestSelection(
      selected.profile_id,
      selected.provider_id,
      selected.model_id,
      lease.snapshot_id,
      {}, reasoningMode,
    ),
    model_id: selected.model_id,
    planning_model_digest: digestSelection(
      selected.profile_id,
      selected.provider_id,
      selected.model_id,
      lease.snapshot_id,
      {}, reasoningMode,
    ),
    ...(model.managed_tools === undefined
      ? {}
      : { managed_tools: [...model.managed_tools] }),
    profile_id: model.profile_id,
    provider_id: selected.provider_id,
    snapshot_id: lease.snapshot_id,
  });
}

function resolveRuntimeSelectionFromLease(
  lease: ProviderRegistryLease,
  overrides?: AgentModelOverrides,
  capabilityCatalog: AgentCapabilityCatalogV1 = capabilityCatalogFromLease(lease),
): AgentRuntimeSelectionV1 | undefined {
  const planning = resolvePlanningSelectionFromLease(
    lease,
    planningResolution(overrides),
    capabilityCatalog,
  );
  if (planning === undefined) return undefined;
  const executionPolicy = resolveExecutionPolicy(
    planning.capability_catalog,
    lease.defaults,
    overrides?.execution,
  );
  if (executionPolicy === undefined) return undefined;
  const resolvedModelPolicy = deepFreeze(agentResolvedModelPolicyV2Schema.parse({
    ...executionPolicy,
    reasoning_mode: planning.reasoning?.mode ?? "auto",
    planning: {
      model_id: planning.model_id,
      profile_id: planning.profile_id,
      provider_id: planning.provider_id,
    },
    schema_version: 2,
  }));
  return deepFreeze({
    ...planning,
    model_digest: digestSelection(
      planning.profile_id,
      planning.provider_id,
      planning.model_id,
      planning.snapshot_id,
      executionPolicy.execution,
      planning.reasoning?.mode,
    ),
    resolved_model_policy: resolvedModelPolicy,
  });
}

function resolveExecutionPolicy(
  capabilityCatalog: AgentCapabilityCatalogV1,
  defaults: Readonly<{
    readonly [Capability in AgentExecutionModelCapability]?:
      AgentExactModelSelectionV1 | undefined;
  }>,
  explicit: Partial<Record<
    AgentExecutionModelCapability,
    AgentExactModelSelectionV1 | null | undefined
  >> | undefined,
): Readonly<{
  automatic_execution: readonly AgentExecutionModelCapability[];
  execution: AgentExecutionModelSelectionsV1;
}> | undefined {
  const resolved: Partial<
    Record<AgentExecutionModelCapability, AgentExactModelSelectionV1>
  > = {};
  const automatic: AgentExecutionModelCapability[] = [];
  for (const capability of agentExecutionModelCapabilities) {
    const hasExplicit = explicit !== undefined &&
      Object.prototype.hasOwnProperty.call(explicit, capability);
    const requested = explicit?.[capability];
    if (hasExplicit && requested === null) {
      automatic.push(capability);
      continue;
    }
    const selected = exactCatalogSelection(
      capabilityCatalog,
      requested ?? defaults[capability],
      capability,
    );
    if (selected === undefined && (hasExplicit && requested !== undefined ||
        capability === "text" && (requested ?? defaults[capability]) !== undefined)) return undefined;
    if (selected === undefined) automatic.push(capability);
    else resolved[capability] = selected;
  }
  return deepFreeze({
    automatic_execution: automatic,
    execution: resolved as AgentExecutionModelSelectionsV1,
  });
}

interface PlanningResolution {
  readonly reasoning_mode?: TextReasoningMode | undefined;
  readonly explicit?: AgentExactModelSelectionV1 | undefined;
  readonly skip_global: boolean;
}

function planningResolution(overrides?: AgentModelOverrides): PlanningResolution {
  if (overrides?.schema_version === 2 && overrides.planning === null) {
    return { skip_global: true, reasoning_mode: overrides.reasoning_mode };
  }
  const explicit = overrides?.planning;
  return {
    ...(explicit === undefined || explicit === null ? {} : { explicit }),
    skip_global: false,
    reasoning_mode: overrides?.reasoning_mode,
  };
}

function planningResolutionForRequest(request: AgentPlanRequestV2): PlanningResolution {
  if (request.resolved_model_policy !== undefined) {
    return { explicit: request.resolved_model_policy.planning, skip_global: true, reasoning_mode: request.resolved_model_policy.reasoning_mode };
  }
  return planningResolution(request.model_overrides);
}

function firstAutomaticPlanningSelection(
  lease: ProviderRegistryLease,
  capabilityCatalog: AgentCapabilityCatalogV1,
  mode: TextReasoningMode = "auto",
): AgentExactModelSelectionV1 | undefined {
  const entry = capabilityCatalog.find(candidate => planningCandidateCapability(lease, candidate, mode) === "supported") ??
    capabilityCatalog.find(candidate => planningCandidateCapability(lease, candidate, mode) === "unknown");
  return entry === undefined
    ? undefined
    : Object.freeze({
        model_id: entry.model_id,
        profile_id: entry.profile_id,
        provider_id: entry.provider_id,
      });
}

function planningCandidateCapability(lease: ProviderRegistryLease, entry: AgentCapabilityCatalogV1[number], mode: TextReasoningMode = "auto"): "supported" | "unknown" | undefined {
  if (entry.workflow !== undefined || !entry.capabilities.includes("text")) return undefined;
  for (const profile of lease.snapshot.profiles) {
    if (!profile.enabled || profile.profile_id !== entry.profile_id || profile.provider_id !== entry.provider_id) continue;
    for (const model of profile.models) {
      if (model.model_id !== entry.model_id || model.provider_id !== entry.provider_id || !isModelCapabilityCandidate(model, "text")) continue;
      const leasedModel = lease.catalog.find(candidate => candidate.profile_id === profile.profile_id && candidate.model.provider_id === model.provider_id && candidate.model.model_id === model.model_id)?.model;
      if (!leasedModel || !isModelCapabilityCandidate(leasedModel, "text")) return undefined;
      const executionConfig: TextExecutionConfigV1 = {
        schema_version: 1, protocol: "chat-completions", response_format: "json", reasoning: { schema_version: 1, mode, effort: "high" }, max_output_tokens: textOutputTokenAllowance(32768, model.context_window_tokens),
      };
      if (modelCapabilityFingerprint(profile, model, executionConfig) !== modelCapabilityFingerprint(profile, leasedModel, executionConfig)) return undefined;
      const state = resolveModelCapability(profile, model, "json_object", executionConfig);
      const leasedState = resolveModelCapability(profile, leasedModel, "json_object", executionConfig);
      // Both pinned sources must agree. Unknown permits the original budgeted
      // JSON request; it never becomes proof, and either unsupported observation
      // still rejects the selection before dispatch.
      if (state === leasedState && state !== "unsupported") return state;
      return undefined;
    }
  }
  return undefined;
}

function samePlanningSelection(
  selected: AgentRuntimeSelectionV1,
  explicit: AgentExactModelSelectionV1,
): boolean {
  return explicit.workflow_id === undefined &&
    explicit.profile_id === selected.profile_id &&
    explicit.provider_id === selected.provider_id &&
    explicit.model_id === selected.model_id;
}

function effectivePlanningSelection(
  request: AgentPlanRequestV2,
): AgentExactModelSelectionV1 | undefined {
  const selection = request.resolved_model_policy?.planning ?? request.model_overrides?.planning;
  return selection ?? undefined;
}

function capabilityDefaultsFromLease(
  lease: ProviderRegistryLease,
  capabilityCatalog: AgentCapabilityCatalogV1,
): AgentExecutionModelSelectionsV1 {
  const defaults: Partial<
    Record<AgentExecutionModelCapability, AgentExactModelSelectionV1>
  > = {};
  for (const capability of agentExecutionModelCapabilities) {
    const selection = exactCatalogSelection(
      capabilityCatalog,
      lease.defaults[capability],
      capability,
    );
    if (selection !== undefined) defaults[capability] = selection;
  }
  return deepFreeze(defaults) as AgentExecutionModelSelectionsV1;
}

function exactCatalogSelection(
  capabilityCatalog: AgentCapabilityCatalogV1,
  selection: Readonly<{
    model_id: string;
    profile_id: string;
    provider_id: string;
    workflow_id?: string | undefined;
  }> | undefined,
  capability: AgentExecutionModelCapability,
): AgentExactModelSelectionV1 | undefined {
  if (selection === undefined) return undefined;
  const entry = capabilityCatalog.find((candidate) =>
    candidate.profile_id === selection.profile_id &&
    candidate.provider_id === selection.provider_id &&
    candidate.model_id === selection.model_id &&
    candidate.workflow?.workflow_id === selection.workflow_id &&
    candidate.capabilities.includes(capability)
  );
  if (entry === undefined) return undefined;
  return Object.freeze({
    model_id: entry.model_id,
    profile_id: entry.profile_id,
    provider_id: entry.provider_id,
    ...(entry.workflow === undefined
      ? {}
      : { workflow_id: entry.workflow.workflow_id }),
  });
}

function productionCatalogEvidence(lease:ProviderRegistryLease,selection:import("@onepix/domain").CapabilitySelection,capabilities:readonly AgentCapability[]){
  const result:import("@onepix/domain").ProductionCapabilityV1[]=[];
  for(const capability of ["image","video","speech"] as const)if(capabilities.includes(capability)){
    try{const descriptor=lease.productionCapabilities?.(selection,capability);if(descriptor)result.push(descriptor);}catch{ /* Unknown retained production semantics remain unavailable, never guessed. */ }
  }
  return result.length?{production_capabilities:result}:{};
}

function capabilityCatalogFromLease(
  lease: ProviderRegistryLease,
  motionCatalog?: readonly import("@onepix/contracts").ImageToVideoCapabilityEntry[],
): AgentCapabilityCatalogV1 {
  const profiles = new Map(lease.snapshot.profiles.map((profile) => [profile.profile_id, profile]));
  const entries: unknown[] = [];
  for (const { model, profile_id: profileId } of lease.catalog) {
    const profile = profiles.get(profileId);
    if (
      profile === undefined ||
      !profile.enabled ||
      model.catalog_status === "pending" ||
      (!model.verified && !isModelCapabilityCandidate(model, "text")) ||
      model.provider_id !== profile.provider_id ||
      !profile.models.some((candidate) =>
        candidate.model_id === model.model_id &&
        candidate.provider_id === model.provider_id &&
        (candidate.verified || isModelCapabilityCandidate(candidate, "text"))
      )
    ) continue;
    const capabilities = model.capabilities
      .filter((capability): capability is AgentCapability =>
        agentExecutionModelCapabilitySet.has(capability) && isModelCapabilityCandidate(model, capability)
      )
      .sort(compareText);
    if (capabilities.length === 0) continue;
    const pinnedModel = profile.models.find(candidate => candidate.model_id === model.model_id && candidate.provider_id === model.provider_id)!;
    const observedState = resolveModelCapability(profile, model, "json_object");
    const pinnedState = resolveModelCapability(profile, pinnedModel, "json_object");
    const planningCapability = observedState === pinnedState ? observedState : "unknown";
    const pinnedImageState = modelImageProbeState(profile, pinnedModel);
    const observedImageState = modelImageProbeState(profile, model);
    const imageProbeState = pinnedImageState === undefined || observedImageState === undefined
      ? undefined
      : pinnedImageState === observedImageState ? pinnedImageState : "unknown";
    const planningConfigurations = modelPlanningConfigurations(profile, pinnedModel);
    const leasedConfigurations = modelPlanningConfigurations(profile, model);
    for (const mode of ["auto", "fast", "deep"] as const) {
      if (planningConfigurations[mode].execution_fingerprint !== leasedConfigurations[mode].execution_fingerprint || planningConfigurations[mode].state !== leasedConfigurations[mode].state) planningConfigurations[mode] = { ...planningConfigurations[mode], state: "unknown" };
    }
    let videoInputRoles:ReturnType<ProviderRegistryLease["videoInputRoles"]>|undefined;
    let directVideo: AgentCapabilityCatalogV1[number]["direct_video"];
    if(capabilities.includes("video")){
      const selection = {profile_id:profileId, provider_id:model.provider_id, model_id:model.model_id};
      try{
        videoInputRoles = lease.videoInputRoles(selection);
        directVideo = lease.directVideo?.(selection);
      }
      catch{ /* Missing retained protocol evidence stays unknown; never infer roles from a model name. */ }
    }
    const motion = motionCatalog?.find(row => row.source === "direct" && row.selection.model_id === model.model_id &&
      row.selection.profile_id === profileId && row.selection.provider_id === model.provider_id);
    entries.push({
      ...productionCatalogEvidence(lease,{profile_id:profileId,provider_id:model.provider_id,model_id:model.model_id},capabilities),
      alias: profile.alias,
      ...(capabilities.includes("text") ? {
        planning_capability: planningCapability,
        ...(imageProbeState === undefined ? {} : { image_probe_state: imageProbeState }),
        planning_verification_key: modelCapabilityFingerprint(profile, pinnedModel),
        planning_configurations: planningConfigurations,
        ...(pinnedModel.context_window_tokens === undefined ? {} : { context_window_tokens: pinnedModel.context_window_tokens }),
        ...(pinnedModel.reasoning_capability === undefined ? {} : { reasoning_capability: pinnedModel.reasoning_capability }),
        supports_structured_json: planningCapability === "supported",
      } : {}),
      capabilities,
      ...(model.managed_tools === undefined
        ? {}
        : { managed_tools: [...model.managed_tools] }),
      ...(capabilities.includes("image")&&lease.imageConfiguration?.({profile_id:profileId,provider_id:model.provider_id,model_id:model.model_id})?{image_configuration:lease.imageConfiguration!({profile_id:profileId,provider_id:model.provider_id,model_id:model.model_id})!}:{}),
      ...(capabilities.includes("speech")&&lease.speechConfiguration?.({profile_id:profileId,provider_id:model.provider_id,model_id:model.model_id})?{speech_configuration:lease.speechConfiguration!({profile_id:profileId,provider_id:model.provider_id,model_id:model.model_id})!}:{}),
      ...(videoInputRoles===undefined?{}:{video_input_roles:[...videoInputRoles]}),
      ...(motion?.local_audio_upload === undefined ? {} : {local_audio_upload:motion.local_audio_upload}),
      ...(motion?.local_video_upload === undefined ? {} : {local_video_upload:motion.local_video_upload}),
      ...(directVideo ? {direct_video: directVideo} : {}),
      model_display_name: model.model_id,
      model_id: model.model_id,
      profile_id: profile.profile_id,
      provider_display_name: profile.display_name,
      provider_id: profile.provider_id,
    });
  }
  for (const { profile_id: profileId, workflow } of lease.workflow_catalog) {
    const profile = profiles.get(profileId);
    const model = profile?.models.find((candidate) =>
      candidate.model_id === workflow.model_id &&
      candidate.provider_id === workflow.provider_id &&
      candidate.verified &&
      candidate.capabilities.includes("workflow")
    );
    if (profile === undefined || !profile.enabled || model === undefined) continue;
    entries.push({
      ...productionCatalogEvidence(lease,{profile_id:profileId,provider_id:model.provider_id,model_id:model.model_id,workflow_id:workflow.workflow_id},workflow.capabilities),
      alias: profile.alias,
      capabilities: [...workflow.capabilities].sort(compareText),
      model_display_name: model.model_id,
      model_id: model.model_id,
      profile_id: profile.profile_id,
      provider_display_name: profile.display_name,
      provider_id: profile.provider_id,
      workflow: {
        display_name: workflow.display_name,
        workflow_id: workflow.workflow_id,
      },
    });
  }
  entries.sort((left, right) => {
    const a = left as {
      readonly model_id: string;
      readonly profile_id: string;
      readonly workflow?: { readonly workflow_id: string } | undefined;
    };
    const b = right as typeof a;
    return compareText(a.profile_id, b.profile_id) ||
      compareText(a.model_id, b.model_id) ||
      compareText(a.workflow?.workflow_id ?? "", b.workflow?.workflow_id ?? "");
  });
  const parsed = agentCapabilityCatalogSchema.safeParse(entries);
  if (!parsed.success) throw new AgentCatalogProjectionError();
  return deepFreeze(parsed.data);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) return value;
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) deepFreeze(descriptor.value, visited);
  }
  return Object.freeze(value);
}

class AgentCatalogProjectionError extends Error {}

function digestSelection(
  profileId: string,
  providerId: string,
  modelId: string,
  snapshotId: string,
  execution: AgentExecutionModelSelectionsV1 = {},
  reasoningMode?: TextReasoningMode,
): string {
  const hash = createHash("sha256")
    .update(`${profileId}\u0000${providerId}\u0000${modelId}\u0000${snapshotId}`, "utf8");
  for (const capability of agentExecutionModelCapabilities) {
    const selection = execution[capability];
    if (selection === undefined) continue;
    hash.update(
      `\u0000${capability}\u0000${selection.profile_id}\u0000${selection.provider_id}` +
      `\u0000${selection.model_id}\u0000${selection.workflow_id ?? ""}`,
      "utf8",
    );
  }
  if (reasoningMode !== undefined && reasoningMode !== "auto") hash.update(`\u0000reasoning:${reasoningMode}`, "utf8");
  return hash.digest("hex");
}

function defaultRuntimeBuilder(input: AgentRuntimeBuilderInput): AgentRuntimePort {
  const modelProvider = createOnePixAgentsModelProvider({
    ...(input.managed_text_generation === undefined
      ? {}
      : { managed_text_generation: input.managed_text_generation }),
    ...(input.reasoning === undefined ? {} : { reasoning: input.reasoning }),
    ...(input.context_window_tokens === undefined ? {} : { context_window_tokens: input.context_window_tokens }),
    max_output_tokens: 32_768,
    model_id: input.model_id,
    profile_id: input.profile_id,
    provider_id: input.provider_id,
    text_generation: input.text_generation,
  });
  return new OpenAiAgentsPlanningAdapter({
    execution_request_schemas: input.execution_request_schemas,
    ...(input.compact_execution_request_schemas?{compact_execution_request_schemas:input.compact_execution_request_schemas}:{}),
    ...(input.series_retained_retry_execution_request_schema?{series_retained_retry_execution_request_schema:input.series_retained_retry_execution_request_schema}:{}),
    ...(input.recordContextMetrics?{recordContextMetrics:input.recordContextMetrics}:{}),
    model_digest: input.model_digest,
    model_id: input.model_id,
    model_provider: modelProvider,
    prompt_version: input.prompt_version,
    validate_execution_request: input.validate_execution_request,
    ...(input.trace === undefined ? {} : { trace: input.trace }),
  });
}
