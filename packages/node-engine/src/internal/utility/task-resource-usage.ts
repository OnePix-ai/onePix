import { createHash } from "node:crypto";

import { capabilitySelectionSchema, type CapabilitySelection } from "@onepix/application";
import { agentSessionIdSchema } from "@onepix/agent-contracts";
import {
  taskIdSchema,
  type PipelineEventV1,
  type TaskId,
  type TaskResourceUsageV1,
} from "@onepix/domain";
import {
  audioTranscriptionResultSchema,
  imageGenerationResultSchema,
  managedTextGenerationResultSchema,
  speechSynthesisResultSchema,
  textGenerationResultSchema,
  videoGenerationResultSchema,
  visionAnalysisResultSchema,
  workflowSubmissionSchema,
  type AudioTranscriptionPort,
  type ImageGenerationPort,
  type ManagedTextGenerationPort,
  type ProviderConfigSnapshot,
  type ProviderInvocationScope,
  type ProviderRegistryLease,
  type SpeechSynthesisPort,
  type TextGenerationPort,
  type VideoGenerationPort,
  type VisionAnalysisPort,
  type WorkflowExecutionPort,
} from "@onepix/model-ports";
import type {
  TaskResourceUsageMutationV1,
  TaskResourceUsageStore,
} from "@onepix/persistence";

export interface TaskResourceUsageMonotonicClock {
  now(): number;
}

export interface TaskResourceUsageRecorderOptions {
  readonly clock: TaskResourceUsageMonotonicClock;
  readonly epoch_id: string;
  readonly store: TaskResourceUsageStore;
}

export interface TaskUsageExecutionScope {
  readonly id: string;
  /** A verified resume that owns the same task and fenced its prior execution. */
  readonly resume: boolean;
}

interface GenerationStart {
  readonly idempotency_key: string;
  readonly request_key: string;
  readonly task_id: TaskId;
  readonly token_applicable: boolean;
}

interface GenerationResponse {
  readonly reported_model_id?: string | undefined;
  readonly idempotency_key: string;
  readonly request_key: string;
  readonly task_id: TaskId;
  readonly usage?: {
    readonly input_tokens: number;
    readonly output_tokens: number;
  };
}

interface ActiveStart {
  readonly idempotency_key: string;
  readonly interval_key: string;
  readonly task_id: TaskId;
  readonly resume_interrupted?: true;
}

interface ActivePause {
  readonly idempotency_key: string;
  readonly interval_key?: string;
  readonly task_id: TaskId;
}

type CacheObservation =
  | {
      readonly eligible: false;
      readonly idempotency_key: string;
      readonly task_id: TaskId;
    }
  | {
      readonly eligible: true;
      readonly hit: boolean;
      readonly idempotency_key: string;
      readonly task_id: TaskId;
    };

export class TaskResourceUsageRecorder {
  readonly #clock: TaskResourceUsageMonotonicClock;
  readonly #epochId: string;
  readonly #store: TaskResourceUsageStore;

  constructor(options: TaskResourceUsageRecorderOptions) {
    if (!/^task_usage_epoch_[a-z0-9]{26}$/u.test(options.epoch_id)) {
      throw new TypeError("Task resource usage epoch is invalid");
    }
    this.#clock = options.clock;
    this.#epochId = options.epoch_id;
    this.#store = options.store;
  }

  load(taskIdValue: TaskId): Promise<TaskResourceUsageV1 | undefined> {
    return this.#store.load(taskIdSchema.parse(taskIdValue));
  }

  startGeneration(input: GenerationStart): Promise<TaskResourceUsageV1> {
    const taskId = taskIdSchema.parse(input.task_id);
    return this.#store.observe(taskId, {
      epoch_id: this.#epochId,
      idempotency_key: input.idempotency_key,
      kind: "generation-request",
      monotonic_ms: this.#now(),
      request_key: input.request_key,
      token_applicable: input.token_applicable,
    });
  }

  validateGeneration(input: GenerationResponse): Promise<TaskResourceUsageV1> {
    const taskId = taskIdSchema.parse(input.task_id);
    return this.#store.observe(taskId, {
      epoch_id: this.#epochId,
      idempotency_key: input.idempotency_key,
      kind: "generation-response",
      monotonic_ms: this.#now(),
      request_key: input.request_key,
      ...(input.reported_model_id === undefined ? {} : { reported_model_id: input.reported_model_id }),
      ...(input.usage === undefined ? {} : { usage: input.usage }),
    });
  }

  startActive(input: ActiveStart): Promise<TaskResourceUsageV1> {
    const taskId = taskIdSchema.parse(input.task_id);
    return this.#store.observe(taskId, {
      epoch_id: this.#epochId,
      idempotency_key: input.idempotency_key,
      interval_key: input.interval_key,
      kind: "active-start",
      monotonic_ms: this.#now(),
      ...(input.resume_interrupted ? { resume_interrupted: true as const } : {}),
    });
  }

  pauseActive(input: ActivePause): Promise<TaskResourceUsageV1> {
    const taskId = taskIdSchema.parse(input.task_id);
    return this.#store.observe(taskId, {
      epoch_id: this.#epochId,
      idempotency_key: input.idempotency_key,
      ...(input.interval_key === undefined ? {} : { interval_key: input.interval_key }),
      kind: "active-stop",
      monotonic_ms: this.#now(),
    });
  }

  observeCache(input: CacheObservation): Promise<TaskResourceUsageV1> {
    const taskId = taskIdSchema.parse(input.task_id);
    return this.#store.observe(taskId, input.eligible
      ? {
          eligible: true,
          hit: input.hit,
          idempotency_key: input.idempotency_key,
          kind: "cache",
        }
      : {
          eligible: false,
          idempotency_key: input.idempotency_key,
          kind: "cache",
        });
  }

  async observePipelineEvent(taskId: TaskId, event: PipelineEventV1, scope?: TaskUsageExecutionScope): Promise<void> {
    const execution = scope === undefined ? undefined : pipelineUsageExecutionSeed(taskId, scope);
    const seed = `${execution ?? taskId}\u0000${event.type}\u0000${event.sequence}`;
    if (event.type === "pipeline.started" || event.type === "pipeline.resumed") {
      await this.startActive({
        idempotency_key: observationKey(`active-start\u0000${seed}`),
        interval_key: intervalKey(execution ?? seed),
        ...(scope?.resume ? { resume_interrupted: true as const } : {}),
        task_id: taskId,
      });
      return;
    }
    if (["pipeline.awaiting_review", "pipeline.cancelled", "pipeline.completed", "pipeline.failed"].includes(event.type)) {
      await this.pauseActive({
        idempotency_key: observationKey(`active-stop\u0000${seed}`),
        ...(execution === undefined ? {} : { interval_key: intervalKey(execution) }),
        task_id: taskId,
      });
    }
  }

  async pauseInterruptedExecution(taskId: TaskId, scope: TaskUsageExecutionScope): Promise<void> {
    const execution = pipelineUsageExecutionSeed(taskId, scope);
    await this.pauseActive({
      idempotency_key: observationKey(`active-interrupt\u0000${execution}`),
      interval_key: intervalKey(execution),
      task_id: taskId,
    });
  }

  #now(): number {
    const value = this.#clock.now();
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError("Task resource usage clock is invalid");
    }
    return value;
  }
}

interface ProvisionalAgentUsage {
  active: boolean;
  bound_task_id?: TaskId;
  bundle_digest?: string;
  readonly mutations: TaskResourceUsageMutationV1[];
  readonly observations: Map<string, string>;
}

const MAX_PROVISIONAL_AGENT_OBSERVATIONS = 256;
const AGENT_BUNDLE_DIGEST = /^[a-f0-9]{64}$/u;

export class AgentTaskResourceUsageRecorder {
  readonly #bundles = new Map<string, string>();
  readonly #clock: TaskResourceUsageMonotonicClock;
  readonly #epochId: string;
  readonly #sessions = new Map<string, ProvisionalAgentUsage>();
  readonly #store: TaskResourceUsageStore;

  constructor(options: TaskResourceUsageRecorderOptions) {
    if (!/^task_usage_epoch_[a-z0-9]{26}$/u.test(options.epoch_id)) {
      throw new TypeError("Task resource usage epoch is invalid");
    }
    this.#clock = options.clock;
    this.#epochId = options.epoch_id;
    this.#store = options.store;
  }

  beginPlanning(agentSessionIdValue: string): void {
    const agentSessionId = agentSessionIdSchema.parse(agentSessionIdValue);
    if (this.#sessions.has(agentSessionId)) return;
    const state: ProvisionalAgentUsage = {
      active: true,
      mutations: [],
      observations: new Map(),
    };
    this.#sessions.set(agentSessionId, state);
    this.#append(state, {
      epoch_id: this.#epochId,
      idempotency_key: observationKey(`agent-active-start\u0000${agentSessionId}`),
      interval_key: intervalKey(`agent-planning\u0000${agentSessionId}`),
      kind: "active-start",
      monotonic_ms: this.#now(),
    });
  }

  finishPlanning(agentSessionIdValue: string): void {
    const agentSessionId = agentSessionIdSchema.parse(agentSessionIdValue);
    const state = this.#sessions.get(agentSessionId);
    if (state === undefined || !state.active) return;
    this.#append(state, {
      epoch_id: this.#epochId,
      idempotency_key: observationKey(`agent-active-stop\u0000${agentSessionId}`),
      kind: "active-stop",
      monotonic_ms: this.#now(),
    });
    state.active = false;
  }

  async settlePlanning(
    agentSessionIdValue: string,
    taskIdValue: TaskId,
  ): Promise<void> {
    const agentSessionId = agentSessionIdSchema.parse(agentSessionIdValue);
    const taskId = taskIdSchema.parse(taskIdValue);
    const state = this.#sessions.get(agentSessionId);
    if (
      state === undefined ||
      state.active ||
      state.bundle_digest !== undefined
    ) throw new Error("agent_resource_usage_session_unavailable");
    if (state.bound_task_id !== undefined && state.bound_task_id !== taskId) {
      throw new Error("agent_resource_usage_settlement_binding_changed");
    }
    state.bound_task_id = taskId;
    for (const mutation of state.mutations) {
      await this.#store.observe(taskId, mutation);
    }
    this.#sessions.delete(agentSessionId);
  }

  wrapText(agentSessionIdValue: string, port: TextGenerationPort): TextGenerationPort {
    const agentSessionId = agentSessionIdSchema.parse(agentSessionIdValue);
    const state = this.#sessions.get(agentSessionId);
    if (state === undefined || !state.active || state.bundle_digest !== undefined) {
      throw new Error("agent_resource_usage_session_unavailable");
    }
    const wrapped: TextGenerationPort = {
      generate: async (request, signal) => {
        const keys = generationKeys(
          "agent-text",
          agentSessionId,
          request.correlation_id,
        );
        this.#append(state, {
          epoch_id: this.#epochId,
          idempotency_key: keys.idempotency_key,
          kind: "generation-request",
          monotonic_ms: this.#now(),
          request_key: keys.request_key,
          token_applicable: true,
        });
        const result = textGenerationResultSchema.parse(
          await port.generate(request, signal),
        );
        this.#append(state, {
          epoch_id: this.#epochId,
          idempotency_key: keys.response_key,
          kind: "generation-response",
          monotonic_ms: this.#now(),
          request_key: keys.request_key,
          ...(result.reported_model_id === undefined ? {} : { reported_model_id: result.reported_model_id }),
          ...(result.usage === undefined ? {} : {
            usage: {
              input_tokens: result.usage.input_tokens,
              output_tokens: result.usage.output_tokens,
            },
          }),
        });
        return result;
      },
    };
    return Object.freeze(wrapped);
  }

  wrapManagedText(
    agentSessionIdValue: string,
    port: ManagedTextGenerationPort,
  ): ManagedTextGenerationPort {
    const agentSessionId = agentSessionIdSchema.parse(agentSessionIdValue);
    const state = this.#sessions.get(agentSessionId);
    if (state === undefined || !state.active || state.bundle_digest !== undefined) {
      throw new Error("agent_resource_usage_session_unavailable");
    }
    const ordinary = this.wrapText(agentSessionId, port);
    const wrapped: ManagedTextGenerationPort = {
      generate: (request, signal) => ordinary.generate(request, signal),
      generateManaged: async (request, signal) => {
        const keys = generationKeys(
          "agent-managed-text",
          agentSessionId,
          request.correlation_id,
        );
        this.#append(state, {
          epoch_id: this.#epochId,
          idempotency_key: keys.idempotency_key,
          kind: "generation-request",
          monotonic_ms: this.#now(),
          request_key: keys.request_key,
          token_applicable: true,
        });
        const result = managedTextGenerationResultSchema.parse(
          await port.generateManaged(request, signal),
        );
        this.#append(state, {
          epoch_id: this.#epochId,
          idempotency_key: keys.response_key,
          kind: "generation-response",
          monotonic_ms: this.#now(),
          request_key: keys.request_key,
          ...(result.reported_model_id === undefined ? {} : { reported_model_id: result.reported_model_id }),
          ...(result.usage === undefined ? {} : {
            usage: {
              input_tokens: result.usage.input_tokens,
              output_tokens: result.usage.output_tokens,
            },
          }),
        });
        return result;
      },
    };
    return Object.freeze(wrapped);
  }

  capturePlan(agentSessionIdValue: string, bundleDigestValue: string): void {
    const agentSessionId = agentSessionIdSchema.parse(agentSessionIdValue);
    const bundleDigest = parseBundleDigest(bundleDigestValue);
    const state = this.#sessions.get(agentSessionId);
    if (state === undefined || state.active || state.bound_task_id !== undefined) {
      throw new Error("agent_resource_usage_session_unavailable");
    }
    if (state.bundle_digest !== undefined) {
      if (state.bundle_digest !== bundleDigest) {
        throw new Error("agent_resource_usage_binding_changed");
      }
      return;
    }
    const owner = this.#bundles.get(bundleDigest);
    if (owner !== undefined && owner !== agentSessionId) {
      throw new Error("agent_resource_usage_binding_changed");
    }
    state.bundle_digest = bundleDigest;
    this.#bundles.set(bundleDigest, agentSessionId);
  }

  /** Called only after the common approval owner authenticates the original durable plan. */
  restoreAuthenticatedPlan(agentSessionIdValue: string, bundleDigestValue: string): void {
    const agentSessionId = agentSessionIdSchema.parse(agentSessionIdValue);
    const bundleDigest = parseBundleDigest(bundleDigestValue);
    const state = this.#sessions.get(agentSessionId);
    if (state) {
      if (state.active) throw Error("agent_resource_usage_session_unavailable");
      if (state.bundle_digest !== bundleDigest || this.#bundles.get(bundleDigest) !== agentSessionId) throw Error("agent_resource_usage_binding_changed");
      return;
    }
    if (this.#bundles.has(bundleDigest)) throw Error("agent_resource_usage_binding_changed");
    this.#sessions.set(agentSessionId, {active:false, bundle_digest:bundleDigest, observations:new Map(), mutations:[{
      kind:"planning-unavailable", idempotency_key:observationKey(`planning-unavailable\u0000${agentSessionId}\u0000${bundleDigest}`)
    }]});
    this.#bundles.set(bundleDigest, agentSessionId);
  }

  async bindBeforeStart(bundleDigestValue: string, taskIdValue: TaskId): Promise<void> {
    const bundleDigest = parseBundleDigest(bundleDigestValue);
    const taskId = taskIdSchema.parse(taskIdValue);
    const agentSessionId = this.#bundles.get(bundleDigest);
    const state = agentSessionId === undefined
      ? undefined
      : this.#sessions.get(agentSessionId);
    if (state === undefined || state.bundle_digest !== bundleDigest || state.active) {
      throw new Error("agent_resource_usage_binding_missing");
    }
    if (state.bound_task_id !== undefined) {
      if (state.bound_task_id !== taskId) {
        throw new Error("agent_resource_usage_binding_changed");
      }
      return;
    }
    for (const mutation of state.mutations) {
      await this.#store.observe(taskId, mutation);
    }
    state.bound_task_id = taskId;
  }

  discard(agentSessionIdValue: string): void {
    const agentSessionId = agentSessionIdSchema.parse(agentSessionIdValue);
    const state = this.#sessions.get(agentSessionId);
    if (state?.bound_task_id !== undefined) return;
    if (state?.bundle_digest !== undefined) {
      this.#bundles.delete(state.bundle_digest);
    }
    this.#sessions.delete(agentSessionId);
  }

  dispose(): void {
    this.#bundles.clear();
    this.#sessions.clear();
  }

  #append(state: ProvisionalAgentUsage, mutation: TaskResourceUsageMutationV1): void {
    const identity = provisionalMutationIdentity(mutation);
    const existing = state.observations.get(mutation.idempotency_key);
    if (existing !== undefined) {
      if (existing !== identity) {
        throw new Error("agent_resource_usage_observation_changed");
      }
      return;
    }
    if (state.mutations.length >= MAX_PROVISIONAL_AGENT_OBSERVATIONS) {
      throw new Error("agent_resource_usage_limit_exceeded");
    }
    state.observations.set(mutation.idempotency_key, identity);
    state.mutations.push(Object.freeze(mutation));
  }

  #now(): number {
    const value = this.#clock.now();
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError("Task resource usage clock is invalid");
    }
    return value;
  }
}

export interface TaskProviderAccounting {
  transferResultProof?(from:unknown,to:unknown):void;
  run<T>(input:{capability:string;request:unknown;snapshot:ProviderConfigSnapshot;speech_configuration?:import("@onepix/model-ports").SpeechConfiguration|undefined;workflow_reference_inputs?:import("@onepix/model-ports").WorkflowReferenceInputs|undefined},signal:AbortSignal,dispatch:()=>Promise<T>):Promise<T>;
}
type AccountedProviderCall=<T>(capability:string,request:unknown,signal:AbortSignal,dispatch:()=>Promise<T>,parse:(value:unknown)=>T)=>Promise<T>;
export interface TaskResourceUsageProviderHostInput {
  readonly accounting:TaskProviderAccounting;
  readonly host: {
    retainAgentCurrent(): ProviderRegistryLease;
    retainCurrent(): ProviderRegistryLease;
    restore(
      snapshot: ProviderConfigSnapshot,
      taskId: TaskId,
      scope?: ProviderInvocationScope,
    ): Promise<ProviderRegistryLease>;
  };
  readonly recorder: TaskResourceUsageRecorder;
}

export function createTaskResourceUsageProviderHost(
  input: TaskResourceUsageProviderHostInput,
): TaskResourceUsageProviderHostInput["host"] {
  if(typeof input.accounting?.run!=="function")throw Error("creation_provider_accounting_required");
  return Object.freeze({
    retainAgentCurrent: () =>
      wrapLease(input.host.retainAgentCurrent(), input.recorder, input.accounting),
    retainCurrent: () => wrapLease(input.host.retainCurrent(), input.recorder, input.accounting),
    restore: async (snapshot, taskId, scope) =>
      wrapLease(
        await input.host.restore(snapshot, taskId, scope),
        input.recorder,
        input.accounting,
      ),
  });
}

function wrapLease(
  lease: ProviderRegistryLease,
  recorder: TaskResourceUsageRecorder,
  accounting:TaskProviderAccounting,
): ProviderRegistryLease {
  const account:AccountedProviderCall=async(capability,request,signal,dispatch,parse)=>{
    const speechWorkflow=capability==="workflow"&&(request as {parameters?:{operation?:unknown}}).parameters?.operation==="speech";
    const selected=capability=== "speech"||speechWorkflow?capabilitySelectionSchema.parse((request as {selection:unknown}).selection):undefined;
    const speech_configuration=selected?lease.speechConfiguration?.(selected):undefined;
    const workflow_reference_inputs=speechWorkflow&&selected?lease.workflowReferenceInputs?.(selected):undefined;
    const original=await accounting.run({capability,request,snapshot:lease.snapshot,...(speech_configuration?{speech_configuration}:{}),...(workflow_reference_inputs?{workflow_reference_inputs}:{})},signal,async()=>{
    const owner=request as {task_id:TaskId;correlation_id:string};
    await recorder.startGeneration({...generationKeys(capability,owner.task_id,owner.correlation_id),task_id:owner.task_id,token_applicable:capability==="text"||capability==="vision"});
    return parse(await dispatch());
  });const parsed=parse(original);accounting.transferResultProof?.(original,parsed);return parsed;};
  const wrapped: ProviderRegistryLease = {
    catalog: lease.catalog,
    defaults: lease.defaults,
    release: () => lease.release(),
    ...(lease.resolveManagedText === undefined
      ? {}
      : {
          resolveManagedText: (selection) =>
            lease.resolveManagedText!(selection),
        }),
    resolveImage: (selection) => wrapImage(lease.resolveImage(selection), recorder, account),
    resolveSpeech: (selection) => {
      const retainedSelection = Object.freeze(capabilitySelectionSchema.parse(selection));
      return wrapSpeech(lease.resolveSpeech(retainedSelection), recorder, account, retainedSelection);
    },
    resolveTranscription: (selection) =>
      wrapTranscription(lease.resolveTranscription(selection), recorder, account),
    resolveText: (selection) => wrapText(lease.resolveText(selection), recorder, account),
    resolveVideo: (selection) => wrapVideo(lease.resolveVideo(selection), recorder, account),
    resolveVision: (selection) => wrapVision(lease.resolveVision(selection), recorder, account),
    resolveWorkflow: (selection, workflowId) =>
      wrapWorkflow(lease.resolveWorkflow(selection, workflowId), recorder, account),
    retain: () => wrapLease(lease.retain(), recorder, accounting),
    snapshot: lease.snapshot,
    snapshot_id: lease.snapshot_id,
    videoInputRoles: (selection) => lease.videoInputRoles(selection),
    ...(lease.directVideo === undefined ? {} : {
      directVideo: (selection: CapabilitySelection) => lease.directVideo!(selection),
    }),
    ...(lease.productionCapabilities === undefined ? {} : {
      productionCapabilities: (selection, capability) => lease.productionCapabilities!(selection, capability),
    }),
    ...(lease.imageConfiguration === undefined ? {} : {
      imageConfiguration: (selection: CapabilitySelection) => lease.imageConfiguration!(selection),
    }),
    ...(lease.imageInputRoles === undefined ? {} : {
      imageInputRoles: (selection: CapabilitySelection) => lease.imageInputRoles!(selection),
    }),
    ...(lease.speechConfiguration === undefined ? {} : {
      speechConfiguration: (selection: CapabilitySelection) => lease.speechConfiguration!(selection),
    }),
    ...(lease.workflowReferenceInputs === undefined ? {} : {
      workflowReferenceInputs: (selection: CapabilitySelection) => lease.workflowReferenceInputs!(selection),
    }),
    workflow_catalog: lease.workflow_catalog,
  };
  return Object.freeze(wrapped);
}

function wrapText(
  port: TextGenerationPort,
  recorder: TaskResourceUsageRecorder,
  account:AccountedProviderCall,
): TextGenerationPort {
  const wrapped: TextGenerationPort = {
    async generate(request, signal) {
      const keys = generationKeys("text", request.task_id, request.correlation_id);
      const result = await account("text",request,signal,()=>port.generate(request,signal),value=>textGenerationResultSchema.parse(value));
      await recorder.validateGeneration({
        reported_model_id: result.reported_model_id,
        idempotency_key: keys.response_key,
        request_key: keys.request_key,
        task_id: request.task_id,
        ...(result.usage === undefined ? {} : {
          usage: {
            input_tokens: result.usage.input_tokens,
            output_tokens: result.usage.output_tokens,
          },
        }),
      });
      return result;
    },
  };
  return Object.freeze(wrapped);
}

function wrapVision(
  port: VisionAnalysisPort,
  recorder: TaskResourceUsageRecorder,
  account:AccountedProviderCall,
): VisionAnalysisPort {
  const wrapped: VisionAnalysisPort = {
    async analyze(request, signal) {
      const keys = generationKeys("vision", request.task_id, request.correlation_id);
      const result = await account("vision",request,signal,()=>port.analyze(request,signal),value=>visionAnalysisResultSchema.parse(value));
      await recorder.validateGeneration({
        reported_model_id: result.reported_model_id,
        idempotency_key: keys.response_key,
        request_key: keys.request_key,
        task_id: request.task_id,
        ...(result.usage === undefined ? {} : {
          usage: {
            input_tokens: result.usage.input_tokens,
            output_tokens: result.usage.output_tokens,
          },
        }),
      });
      return result;
    },
  };
  return Object.freeze(wrapped);
}

function wrapImage(
  port: ImageGenerationPort,
  recorder: TaskResourceUsageRecorder,
  account:AccountedProviderCall,
): ImageGenerationPort {
  const wrapped: ImageGenerationPort = {
    async generate(request, signal) {
      const keys = generationKeys("image", request.task_id, request.correlation_id);
      const result = await account("image",request,signal,()=>port.generate(request,signal),value=>imageGenerationResultSchema.parse(value));
      await recorder.validateGeneration({
        reported_model_id: result.reported_model_id,
        idempotency_key: keys.response_key,
        request_key: keys.request_key,
        task_id: request.task_id,
      });
      return result;
    },
  };
  return Object.freeze(wrapped);
}

function wrapVideo(
  port: VideoGenerationPort,
  recorder: TaskResourceUsageRecorder,
  account:AccountedProviderCall,
): VideoGenerationPort {
  const wrapped: VideoGenerationPort = {
    async generate(request, signal) {
      const keys = generationKeys("video", request.task_id, request.correlation_id);
      const result = await account("video",request,signal,()=>port.generate(request,signal),value=>videoGenerationResultSchema.parse(value));
      await recorder.validateGeneration({
        reported_model_id: result.reported_model_id,
        idempotency_key: keys.response_key,
        request_key: keys.request_key,
        task_id: request.task_id,
      });
      return result;
    },
  };
  return Object.freeze(wrapped);
}

function wrapSpeech(
  port: SpeechSynthesisPort,
  recorder: TaskResourceUsageRecorder,
  account:AccountedProviderCall,
  selection: CapabilitySelection,
): SpeechSynthesisPort {
  const wrapped: SpeechSynthesisPort = {
    async synthesize(request, signal) {
      const keys = generationKeys("speech", request.task_id, request.correlation_id);
      const result = await account("speech",{...request, selection},signal,()=>port.synthesize(request,signal),value=>speechSynthesisResultSchema.parse(value));
      await recorder.validateGeneration({
        reported_model_id: result.reported_model_id,
        idempotency_key: keys.response_key,
        request_key: keys.request_key,
        task_id: request.task_id,
      });
      return result;
    },
  };
  return Object.freeze(wrapped);
}

function wrapTranscription(
  port: AudioTranscriptionPort,
  recorder: TaskResourceUsageRecorder,
  account:AccountedProviderCall,
): AudioTranscriptionPort {
  const wrapped: AudioTranscriptionPort = {
    async transcribe(request, signal) {
      const keys = generationKeys(
        "transcription",
        request.task_id,
        request.correlation_id,
      );
      const result = await account("transcription",request,signal,()=>port.transcribe(request,signal),value=>audioTranscriptionResultSchema.parse(value));
      await recorder.validateGeneration({
        reported_model_id: result.reported_model_id,
        idempotency_key: keys.response_key,
        request_key: keys.request_key,
        task_id: request.task_id,
      });
      return result;
    },
  };
  return Object.freeze(wrapped);
}

function wrapWorkflow(
  port: WorkflowExecutionPort,
  recorder: TaskResourceUsageRecorder,
  account:AccountedProviderCall,
): WorkflowExecutionPort {
  const wrapped: WorkflowExecutionPort = {
    cancel: (request, signal) => port.cancel(request, signal),
    collect: (request, signal) => port.collect(request, signal),
    async submit(request, signal) {
      const keys = generationKeys("workflow", request.task_id, request.correlation_id);
      const result = await account("workflow",request,signal,()=>port.submit(request,signal),value=>workflowSubmissionSchema.parse(value));
      await recorder.validateGeneration({
        idempotency_key: keys.response_key,
        request_key: keys.request_key,
        task_id: request.task_id,
      });
      return result;
    },
  };
  return Object.freeze(wrapped);
}

function generationKeys(kind: string, taskId: string, correlationId: string) {
  const seed = `${kind}\u0000${taskId}\u0000${correlationId}`;
  return Object.freeze({
    idempotency_key: observationKey(`request\u0000${seed}`),
    request_key: requestKey(seed),
    response_key: observationKey(`response\u0000${seed}`),
  });
}

function observationKey(seed: string): string {
  return `task_usage_observation_${digest(seed)}`;
}

function requestKey(seed: string): string {
  return `task_usage_request_${digest(seed)}`;
}

function intervalKey(seed: string): string {
  return `task_usage_interval_${digest(seed)}`;
}

function pipelineUsageExecutionSeed(taskId: TaskId, scope: TaskUsageExecutionScope): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/u.test(scope.id) || typeof scope.resume !== "boolean") throw new TypeError("Task resource usage execution scope is invalid");
  return `${taskId}\u0000execution\u0000${scope.id}`;
}

function parseBundleDigest(value: string): string {
  if (!AGENT_BUNDLE_DIGEST.test(value)) {
    throw new TypeError("Agent resource usage bundle digest is invalid");
  }
  return value;
}

function provisionalMutationIdentity(mutation: TaskResourceUsageMutationV1): string {
  switch (mutation.kind) {
    case "generation-request":
      return JSON.stringify({
        kind: mutation.kind,
        request_key: mutation.request_key,
        token_applicable: mutation.token_applicable,
      });
    case "generation-response":
      return JSON.stringify({
        kind: mutation.kind,
        request_key: mutation.request_key,
        usage: mutation.usage ?? null,
      });
    case "active-start":
      return JSON.stringify({
        interval_key: mutation.interval_key,
        kind: mutation.kind,
      });
    case "planning-unavailable":
    case "active-stop":
      return JSON.stringify({ kind: mutation.kind });
    case "cache":
      return JSON.stringify(mutation.eligible
        ? { eligible: true, hit: mutation.hit, kind: mutation.kind }
        : { eligible: false, kind: mutation.kind });
  }
}

function digest(seed: string): string {
  return createHash("sha256").update(seed, "utf8").digest("hex");
}
