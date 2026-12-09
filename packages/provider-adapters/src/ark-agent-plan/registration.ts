import { ProviderOperationError, visionAnalysisRequestSchema, visionAnalysisResultSchema, MAX_TEXT_GENERATION_IMAGES, type VisionAnalysisPort, type ModelDescriptor, type SafeProviderProfileV4 } from "@onepix/model-ports";
import { assertProfileMatchesTemplate } from "../catalog/profile-template.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import type { ProviderAdapterContext, ProviderAdapterRegistration } from "../core/registry.js";
import { createDirectMediaParameterValidator, createDirectMediaModelBinding, createDirectMediaProtocolBinding, directMediaModelBindingKey, type DirectMediaModelBinding } from "../direct-media/index.js";
import { LlmTextAdapter, snapshotLlmAdapterDependencies, type LlmAdapterDependencies } from "../llm/adapter.js";
import { llmProtocolBindingForProfile } from "../llm/catalog.js";
import { buildLlmChatRequest } from "../llm/request.js";
import { pinLlmProfile } from "../llm/runtime-snapshot.js";
import { SeedreamImageAdapter, type SeedreamImageAdapterDependencies } from "../volcengine-ark/image-adapter.js";
import { SeedanceVideoAdapter, type SeedanceVideoAdapterDependencies } from "../volcengine-ark/video-adapter.js";
import { ARK_AGENT_PLAN_ID, isArkAgentPlanVisionModel } from "./catalog.js";
import { agentPlanImageParameterValidator } from "./image-contracts.js";
import { agentPlanDirectVideoConfiguration, agentPlanVideoInputRoles, agentPlanVideoParameterValidator } from "./video-contracts.js";
import { arkAgentPlanProductionModel } from "./production-capability.js";
import { ArkAgentPlanSpeechAdapter, type ArkAgentPlanSpeechAdapterDependencies } from "./speech-adapter.js";
import { arkAgentPlanSpeechConfiguration } from "./speech-contracts.js";
import { ArkAgentPlanAsrAdapter, type ArkAgentPlanAsrAdapterDependencies } from "./asr-adapter.js";

export interface ArkAgentPlanRegistrationDependencies extends LlmAdapterDependencies {
  readonly image?: Omit<SeedreamImageAdapterDependencies, "clock" | "concurrency" | "snapshot_id">;
  readonly video?: Omit<SeedanceVideoAdapterDependencies, "clock" | "concurrency">;
  readonly speech?: Pick<ArkAgentPlanSpeechAdapterDependencies, "http" | "finalizer">;
  readonly transcription?: Pick<ArkAgentPlanAsrAdapterDependencies, "audio_source" | "transport">;
}

function assertPlanProfile(profile: SafeProviderProfileV4): SafeProviderProfileV4 {
  const pinned = pinLlmProfile(profile);
  // Template validation may fill catalog defaults; the runtime retains the exact snapshot identity.
  assertProfileMatchesTemplate(pinned);
  if (pinned.provider_id !== ARK_AGENT_PLAN_ID || pinned.adapter.id !== ARK_AGENT_PLAN_ID) throw invalidRegistration();
  return pinned;
}

const visionParameters = createDirectMediaParameterValidator({});

export function createArkAgentPlanBindings(value: SafeProviderProfileV4): readonly DirectMediaModelBinding[] {
  const profile = assertPlanProfile(value);
  return Object.freeze(profile.models.flatMap(model => {
    if (isArkAgentPlanVisionModel(model.model_id) && model.capabilities.includes("vision")) {
      return [createDirectMediaModelBinding({
        model, profile_id:profile.profile_id, parameters:visionParameters,
        protocol:createDirectMediaProtocolBinding({
          adapter:profile.adapter, capability:"vision", input_roles:["reference_image"], model_id:model.model_id,
          model_version:model.version, provider_id:profile.provider_id, operation:"ark-agent-plan-vision",
          output_policy:"none", protocol:"openai-chat", submission:"synchronous", supports_cancel:false, version:"1.0.0",
        }),
      })];
    }
    const capability = model.capabilities.includes("image") ? "image" : model.capabilities.includes("video") ? "video" : undefined;
    if (capability === undefined) return [];
    const image = capability === "image";
    const manual = model.catalog_status === "available";
    return [createDirectMediaModelBinding({
      model, profile_id: profile.profile_id,
      ...(!image ? {directVideo:agentPlanDirectVideoConfiguration(model.model_id, manual, model.input_modalities.includes("video"))} : {}),
      parameters: image ? agentPlanImageParameterValidator : agentPlanVideoParameterValidator(model.model_id, manual),
      protocol: createDirectMediaProtocolBinding({
        adapter: profile.adapter, capability, input_roles: image ? ["reference_image"] : agentPlanVideoInputRoles(manual, model.input_modalities.includes("video")),
        model_id: model.model_id, model_version: model.version, provider_id: profile.provider_id,
        operation: image ? "ark-image" : "ark-video", output_policy: image ? "base64-only" : "ark-managed",
        protocol: image ? "ark-agent-plan-image-v3-sync" : "ark-agent-plan-video-v3-async",
        submission: image ? "synchronous" : "async-task", supports_cancel: !image, version: "1.0.0",
      }),
    })];
  }));
}

export function createArkAgentPlanRegistration(
  value: SafeProviderProfileV4,
  bindingValues: readonly DirectMediaModelBinding[],
  dependencyValues: ArkAgentPlanRegistrationDependencies,
): ProviderAdapterRegistration {
  const dependencies = Object.freeze({ ...dependencyValues,
    ...(dependencyValues.image === undefined ? {} : { image: Object.freeze({ ...dependencyValues.image }) }),
    ...(dependencyValues.video === undefined ? {} : { video: Object.freeze({ ...dependencyValues.video }) }),
    ...(dependencyValues.speech === undefined ? {} : { speech: Object.freeze({ ...dependencyValues.speech }) }),
    ...(dependencyValues.transcription === undefined ? {} : { transcription: Object.freeze({ ...dependencyValues.transcription }) }),
  });
  const profile = assertPlanProfile(value);
  const bindings = createArkAgentPlanBindings(profile);
  // Rebuild from authority; caller-provided bindings cannot swap validators or protocols.
  if (bindings.length !== bindingValues.length || bindings.some((expected, i) => {
    const supplied = bindingValues[i];
    return supplied === undefined || directMediaModelBindingKey(expected) !== directMediaModelBindingKey(supplied) || expected.parameters !== supplied.parameters ||
      canonicalProviderJson(expected.directVideo ?? null) !== canonicalProviderJson(supplied.directVideo ?? null) || canonicalProviderJson(expected.protocol) !== canonicalProviderJson(supplied.protocol);
  })) throw invalidRegistration();
  const binding = llmProtocolBindingForProfile(profile);
  const textModel = profile.models.find(model => model.capabilities.includes("text"))!;
  const capabilities = (["text", "vision", "image", "video", "speech", "transcription"] as const)
    .filter(capability => profile.models.some(model => model.capabilities.includes(capability)));
  const manualModelIds = new Set(profile.models.filter(model => model.catalog_status === "available").map(model => model.model_id));
  const production = bindings.filter(binding => binding.protocol.capability !== "vision").map(binding => arkAgentPlanProductionModel(binding, manualModelIds.has(binding.protocol.model_id)));
  const textDependencies = snapshotLlmAdapterDependencies({ clock: dependencies.clock, concurrency: dependencies.concurrency, http: dependencies.http, snapshot_id: dependencies.snapshot_id });
  const probe = async (signal: AbortSignal): Promise<void> => {
    const correlation_id = "correlation_00000000000000000000000000";
    const now = dependencies.clock.now();
    const deadline_at_ms = now + Math.min(30_000, profile.limits.total_timeout_ms);
    const request = buildLlmChatRequest(binding, profile, {
      correlation_id, max_output_tokens: 8, prompt: "Reply OK.", response_format: "text", temperature: 0,
      selection: { profile_id: profile.profile_id, provider_id: profile.provider_id, model_id: textModel.model_id }, task_id: "task_00000000000000000000000000",
    }, { now_ms: now, deadline_at_ms });
    // A successful bounded chat response proves access, even when the tiny output
    // budget truncates a model's reasoning. No undocumented /models call is made.
    const response = await textDependencies.concurrency.run(`${dependencies.snapshot_id}:${profile.profile_id}:text`, profile.limits.concurrency,
      { deadline_at_ms, signal }, () => textDependencies.http.request(request, signal));
    if (response.status < 200 || response.status >= 300) throw new ProviderOperationError(createProviderFailure({
      adapter: profile.adapter, correlation_id, model_id: textModel.model_id, provider_id: profile.provider_id,
      code: response.status === 401 || response.status === 403 ? "AUTHENTICATION_FAILED" : response.status === 429 ? "RATE_LIMITED" : "UPSTREAM_REJECTED",
      detail: "Agent Plan connection test failed", phase: "submit", retryable: false,
    }));
  };
  const operational = (model: ModelDescriptor, context: ProviderAdapterContext, capability: typeof capabilities[number]) => {
    if (!profile.enabled || canonicalProviderJson(context.profile) !== canonicalProviderJson(profile) || context.snapshot_id !== dependencies.snapshot_id ||
      !model.capabilities.includes(capability) || !profile.models.some(entry => canonicalProviderJson(entry) === canonicalProviderJson(model))) throw invalidRegistration();
    return { clock: dependencies.clock, concurrency: context.concurrency, snapshot_id: context.snapshot_id };
  };
  const mediaBinding = (model: ModelDescriptor) => {
    const selected = bindings.find(entry => entry.protocol.model_id === model.model_id);
    if (selected === undefined) throw invalidRegistration();
    return selected;
  };
  const textAdapter = (model:ModelDescriptor, context:ProviderAdapterContext) => new LlmTextAdapter(profile, model, binding, {
    ...operational(model, context, "text"), http:context.http,
    ...(dependencies.resources === undefined ? {} : { resources:dependencies.resources }),
  });
  return Object.freeze({
    connection: profile.enabled && textModel ? Object.freeze({ mode: "remote-safe" as const, probe }) : Object.freeze({ mode: "local-validation" as const }),
    descriptor: Object.freeze({ adapter: profile.adapter, capabilities: Object.freeze(capabilities), config_schema_version: 1 as const, display_name: profile.display_name, provider_id: profile.provider_id, transport_kinds: Object.freeze(["https", "websocket"] as const) }),
    directMediaBindings: bindings, models: profile.models, profile_id: profile.profile_id,
    production_capabilities: Object.freeze(Object.fromEntries(production.map(entry => [entry.capability.model_id, entry.capability]))),
    image_configurations: Object.freeze(Object.fromEntries(production.flatMap(entry =>
      entry.image_configuration ? [[entry.capability.model_id, entry.image_configuration]] : []))),
    speech_configurations: Object.freeze(Object.fromEntries(profile.models
      .filter(model => model.capabilities.includes("speech"))
      .map(model => [model.model_id, arkAgentPlanSpeechConfiguration()]))),
    ...(capabilities.includes("text") ? {
      createText: textAdapter,
    } : {}),
    ...(capabilities.includes("vision") ? {
      createVision(model: ModelDescriptor, context: ProviderAdapterContext): VisionAnalysisPort {
        operational(model, context, "vision");
        if (mediaBinding(model).protocol.operation !== "ark-agent-plan-vision") throw invalidRegistration();
        const chat = textAdapter(model, context);
        return {async analyze(value, signal) {
          const parsed = visionAnalysisRequestSchema.parse(value);
          const {inputs, ...request} = parsed;
          if (!chat.generateWithImages || inputs.length > MAX_TEXT_GENERATION_IMAGES || inputs.some(input => input.kind !== "image")) {
            throw new ProviderOperationError(createProviderFailure({
              adapter:profile.adapter, provider_id:profile.provider_id, model_id:model.model_id,
              correlation_id:request.correlation_id, code:"CAPABILITY_UNAVAILABLE", phase:"configure", retryable:false,
              detail:"This vision request requires supported image inputs",
            }));
          }
          const result = await chat.generateWithImages({...request,images:inputs.map(input => input.resource)},signal);
          return visionAnalysisResultSchema.parse({
            adapter:result.adapter, response:result.response, response_format:result.response_format,
            diagnostics:result.diagnostics, usage:result.usage, reported_model_id:result.reported_model_id,
          });
        }};
      },
    } : {}),
    ...(capabilities.includes("image") ? {
      createImage(model: ModelDescriptor, context: ProviderAdapterContext) {
        const deps = operational(model, context, "image");
        if (dependencies.image === undefined) throw invalidRegistration();
        return new SeedreamImageAdapter(profile, model, mediaBinding(model), { ...dependencies.image, ...deps });
      },
    } : {}),
    ...(capabilities.includes("video") ? {
      createVideo(model: ModelDescriptor, context: ProviderAdapterContext) {
        const deps = operational(model, context, "video");
        if (dependencies.video === undefined || dependencies.video.snapshot.snapshot_id !== deps.snapshot_id) throw invalidRegistration();
        return new SeedanceVideoAdapter(profile, model, mediaBinding(model), { ...dependencies.video, clock: deps.clock, concurrency: deps.concurrency });
      },
    } : {}),
    ...(capabilities.includes("speech") ? {
      createSpeech(model: ModelDescriptor, context: ProviderAdapterContext) {
        const deps = operational(model, context, "speech");
        if (!dependencies.speech) throw invalidRegistration();
        return new ArkAgentPlanSpeechAdapter(profile, model, { ...dependencies.speech, ...deps });
      },
    } : {}),
    ...(capabilities.includes("transcription") ? {
      createTranscription(model: ModelDescriptor, context: ProviderAdapterContext) {
        const deps = operational(model, context, "transcription");
        if (!dependencies.transcription) throw invalidRegistration();
        return new ArkAgentPlanAsrAdapter(profile, model, { ...dependencies.transcription, ...deps });
      },
    } : {}),
    dispose() {},
  });
}

function invalidRegistration(): TypeError { return new TypeError("Ark Agent Plan registration configuration is invalid"); }
