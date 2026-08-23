import {
  providerSnapshotIdSchema,
  type ModelDescriptor,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type {
  ProviderAdapterContext,
  ProviderAdapterRegistration,
} from "../core/registry.js";
import {
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  directMediaModelBindingKey,
  directMediaModelBindingMatchesModel,
  verifyDirectMediaModelBinding,
  type DirectMediaModelBinding,
} from "../direct-media/index.js";
import {
  snapshotLlmAdapterDependencies,
  type LlmAdapterDependencies,
} from "../llm/adapter.js";
import { pinLlmModel } from "../llm/runtime-snapshot.js";
import { assertTokenPlanProfile } from "./chat-request.js";
import { tokenPlanModelBindingFor } from "./catalog.js";
import {
  TokenPlanTextAdapter,
  type TokenPlanTextAdapterDependencies,
} from "./text-adapter.js";
import { TokenPlanManagedTextAdapter } from "./managed-text-adapter.js";
import {
  TokenPlanVisionAdapter,
  type TokenPlanVisionAdapterDependencies,
} from "./vision-adapter.js";
import {
  DashScopeImageAdapter,
  type DashScopeImageAdapterDependencies,
} from "../dashscope/image-adapter.js";
import {
  DashScopeVideoAdapter,
  type DashScopeVideoAdapterDependencies,
} from "../dashscope/video-adapter.js";
import {
  tokenPlanImageParameterValidator,
  tokenPlanVideoParameterValidator,
} from "./media-parameters.js";
import {
  DirectTtsAdapter,
  type DirectTtsAdapterDependencies,
} from "../tts/adapter.js";
import { directTtsProtocolBindingForProfile } from "../tts/catalog.js";
import { ProviderSpeechAdapter } from "../speech/provider-speech-adapter.js";
import {
  TokenPlanAsrAdapter,
  type TokenPlanAsrAdapterDependencies,
} from "./asr-adapter.js";
import {
  TokenPlanRealtimeAdapter,
  type TokenPlanRealtimeAdapterDependencies,
} from "./realtime-adapter.js";

export interface CreateTokenPlanRegistrationInput
  extends TokenPlanTextAdapterDependencies {
  readonly profile: SafeProviderProfileV4;
  readonly realtime?: TokenPlanRealtimeAdapterDependencies;
  readonly image?: Omit<
    DashScopeImageAdapterDependencies,
    "clock" | "concurrency" | "control" | "media"
  >;
  readonly video?: Omit<
    DashScopeVideoAdapterDependencies,
    "clock" | "concurrency" | "control" | "media"
  >;
  readonly speech?: Pick<
    DirectTtsAdapterDependencies,
    "finalizer" | "http"
  >;
  readonly vision: Pick<
    TokenPlanVisionAdapterDependencies,
    "http" | "resources"
  >;
}

export function createTokenPlanVisionBindings(
  profileValue: unknown,
): readonly DirectMediaModelBinding[] {
  try {
    const profile = assertTokenPlanProfile(profileValue);
    return Object.freeze(profile.models
      .filter((model) => model.capabilities.includes("vision"))
      .map((model) => {
        const catalog = tokenPlanModelBindingFor(model.model_id);
        if (
          !catalog.capabilities.includes("vision") ||
          canonicalProviderJson(catalog.input_modalities) !==
            canonicalProviderJson(["text", "image", "video"])
        ) throw invalidRegistration();
        return createDirectMediaModelBinding({
          model,
          parameters: createDirectMediaParameterValidator({}),
          profile_id: profile.profile_id,
          protocol: createDirectMediaProtocolBinding({
            adapter: profile.adapter,
            capability: "vision",
            input_roles: ["reference_image", "reference_video"],
            model_id: model.model_id,
            model_version: model.version,
            operation: "token-plan-vision",
            output_policy: "none",
            protocol: "openai-chat-multimodal",
            provider_id: profile.provider_id,
            submission: "synchronous",
            supports_cancel: false,
            version: "1.0.0",
          }),
        });
      }));
  } catch {
    throw invalidRegistration();
  }
}

export function createTokenPlanImageBindings(
  profileValue: unknown,
): readonly DirectMediaModelBinding[] {
  try {
    const profile = assertTokenPlanProfile(profileValue);
    return Object.freeze(profile.models
      .filter((model) => model.capabilities.includes("image"))
      .map((model) => {
        const parameters = tokenPlanImageParameterValidator(model.model_id);
        const qwen = model.model_id === "qwen-image-3.0-pro";
        return createDirectMediaModelBinding({
          model,
          parameters,
          profile_id: profile.profile_id,
          protocol: createDirectMediaProtocolBinding({
            adapter: profile.adapter,
            capability: "image",
            input_roles: ["reference_image"],
            model_id: model.model_id,
            model_version: model.version,
            operation: "token-plan-image",
            output_policy: "dashscope-managed",
            protocol: qwen
              ? "token-plan-qwen-image-sync"
              : "token-plan-wan-image-sync",
            provider_id: profile.provider_id,
            submission: "synchronous",
            supports_cancel: false,
            version: "1.0.0",
          }),
        });
      }));
  } catch {
    throw invalidRegistration();
  }
}

export function createTokenPlanVideoBindings(
  profileValue: unknown,
): readonly DirectMediaModelBinding[] {
  try {
    const profile = assertTokenPlanProfile(profileValue);
    return Object.freeze(profile.models
      .filter((model) => model.capabilities.includes("video"))
      .map((model) => {
        const authority = tokenPlanVideoParameterValidator(model.model_id);
        const protocol = model.model_id === "happyhorse-1.1-t2v"
          ? "token-plan-video-text"
          : model.model_id === "happyhorse-1.1-i2v"
            ? "token-plan-video-first-frame"
            : "token-plan-video-reference";
        return createDirectMediaModelBinding({
          model,
          parameters: authority.parameters,
          profile_id: profile.profile_id,
          protocol: createDirectMediaProtocolBinding({
            adapter: profile.adapter,
            capability: "video",
            input_roles: authority.input_roles,
            model_id: model.model_id,
            model_version: model.version,
            operation: "token-plan-video",
            output_policy: "dashscope-managed",
            protocol,
            provider_id: profile.provider_id,
            submission: "async-task",
            supports_cancel: true,
            version: "1.0.0",
          }),
        });
      }));
  } catch {
    throw invalidRegistration();
  }
}

export function createTokenPlanRegistration(
  input: CreateTokenPlanRegistrationInput,
): ProviderAdapterRegistration {
  try {
    const profile = assertTokenPlanProfile(input.profile);
    const dependencies = snapshotLlmAdapterDependencies({
      clock: input.clock,
      concurrency: input.concurrency,
      http: input.http,
      snapshot_id: providerSnapshotIdSchema.parse(input.snapshot_id),
    });
    const bindings = pinBindings([
      ...createTokenPlanVisionBindings(profile),
      ...createTokenPlanImageBindings(profile),
      ...createTokenPlanVideoBindings(profile),
    ]);
    if (
      profile.models.length !== 17 ||
      profile.models.some((model) =>
        model.adapter.id !== profile.adapter.id ||
        model.adapter.version !== profile.adapter.version ||
        model.provider_id !== profile.provider_id ||
        !model.capabilities.some((capability) =>
          capability === "text" ||
          capability === "image" ||
          capability === "speech" ||
          capability === "transcription" ||
          capability === "realtime-speech" ||
          capability === "video"
        )
      )
    ) {
      throw invalidRegistration();
    }
    const profileJson = canonicalProviderJson(profile);
    const firstModel = profile.models[0]!;
    return Object.freeze({
      connection: profile.enabled
        ? Object.freeze({
          mode: "remote-safe" as const,
          probe: (signal: AbortSignal) => new TokenPlanTextAdapter(
            profile,
            firstModel,
            dependencies,
          ).testConnection(signal),
        })
        : Object.freeze({ mode: "local-validation" as const }),
      createText(modelValue: ModelDescriptor, context: ProviderAdapterContext) {
        const model = assertOperationalContext(
          context,
          modelValue,
          profile,
          profileJson,
          dependencies,
        );
        return new TokenPlanTextAdapter(profile, model, dependencies);
      },
      createManagedText(
        modelValue: ModelDescriptor,
        context: ProviderAdapterContext,
      ) {
        const model = assertOperationalContext(
          context,
          modelValue,
          profile,
          profileJson,
          dependencies,
        );
        if (model.managed_tools === undefined || model.managed_tools.length === 0) {
          throw invalidRegistration();
        }
        return new TokenPlanManagedTextAdapter(profile, model, dependencies);
      },
      createRealtimeSpeech(
        modelValue: ModelDescriptor,
        context: ProviderAdapterContext,
      ) {
        const model = assertOperationalContext(
          context,
          modelValue,
          profile,
          profileJson,
          dependencies,
        );
        if (
          input.realtime === undefined ||
          !input.realtime.protocol_verified ||
          !model.capabilities.includes("realtime-speech") ||
          model.model_id !== "qwen-audio-3.0-realtime-plus"
        ) throw invalidRegistration();
        return new TokenPlanRealtimeAdapter(profile, model, input.realtime);
      },
      createSpeech(
        modelValue: ModelDescriptor,
        context: ProviderAdapterContext,
      ) {
        const model = assertOperationalContext(
          context,
          modelValue,
          profile,
          profileJson,
          dependencies,
        );
        if (
          input.speech === undefined ||
          !model.capabilities.includes("speech") ||
          model.model_id !== "qwen-audio-3.0-tts-plus"
        ) throw invalidRegistration();
        const direct = new DirectTtsAdapter(
          profile,
          model,
          directTtsProtocolBindingForProfile(profile),
          {
            clock: input.clock,
            concurrency: dependencies.concurrency,
            finalizer: input.speech.finalizer,
            http: input.speech.http,
            snapshot_id: dependencies.snapshot_id,
          },
        );
        return new ProviderSpeechAdapter({
          adapter: profile.adapter,
          inner: direct,
          model_id: model.model_id,
          provider_id: profile.provider_id,
        });
      },
      createTranscription(
        modelValue: ModelDescriptor,
        context: ProviderAdapterContext,
      ) {
        const model = assertOperationalContext(
          context,
          modelValue,
          profile,
          profileJson,
          dependencies,
        );
        if (
          !model.capabilities.includes("transcription") ||
          model.model_id !== "qwen-audio-3.0-asr-flash"
        ) throw invalidRegistration();
        return new TokenPlanAsrAdapter(profile, model, {
          clock: input.clock,
          concurrency: dependencies.concurrency,
          http: input.vision.http,
          resources: input.vision.resources,
          snapshot_id: dependencies.snapshot_id,
        } satisfies TokenPlanAsrAdapterDependencies);
      },
      createImage(
        modelValue: ModelDescriptor,
        context: ProviderAdapterContext,
      ) {
        const model = assertOperationalContext(
          context,
          modelValue,
          profile,
          profileJson,
          dependencies,
        );
        const binding = bindingFor(bindings, model, "image");
        if (
          binding === undefined ||
          input.image === undefined ||
          !model.capabilities.includes("image")
        ) throw invalidRegistration();
        return new DashScopeImageAdapter(profile, model, binding, {
          ...input.image,
          clock: input.clock,
          concurrency: dependencies.concurrency,
          control: context.http,
          media: input.vision.http,
        });
      },
      createVideo(
        modelValue: ModelDescriptor,
        context: ProviderAdapterContext,
      ) {
        const model = assertOperationalContext(
          context,
          modelValue,
          profile,
          profileJson,
          dependencies,
        );
        const binding = bindingFor(bindings, model, "video");
        if (
          binding === undefined ||
          input.video === undefined ||
          !model.capabilities.includes("video")
        ) throw invalidRegistration();
        return new DashScopeVideoAdapter(profile, model, binding, {
          ...input.video,
          clock: input.clock,
          concurrency: dependencies.concurrency,
          control: context.http,
          media: input.vision.http,
        });
      },
      createVision(
        modelValue: ModelDescriptor,
        context: ProviderAdapterContext,
      ) {
        const model = assertOperationalContext(
          context,
          modelValue,
          profile,
          profileJson,
          dependencies,
        );
        const binding = bindingFor(bindings, model, "vision");
        if (
          binding === undefined ||
          !model.capabilities.includes("vision") ||
          !directMediaModelBindingMatchesModel(
            binding,
            profile.profile_id,
            model,
          )
        ) throw invalidRegistration();
        return new TokenPlanVisionAdapter(profile, model, binding, {
          clock: input.clock,
          concurrency: dependencies.concurrency,
          http: input.vision.http,
          resources: input.vision.resources,
          snapshot_id: dependencies.snapshot_id,
        });
      },
      descriptor: Object.freeze({
        adapter: profile.adapter,
        capabilities: Object.freeze([
          "text",
          "vision",
          "image",
          "video",
          "speech",
          "transcription",
          "realtime-speech",
        ] as const),
        config_schema_version: 1 as const,
        display_name: profile.display_name,
        provider_id: profile.provider_id,
        transport_kinds: Object.freeze(["https"] as const),
      }),
      directMediaBindings: bindings,
      dispose() {},
      models: profile.models,
      profile_id: profile.profile_id,
    });
  } catch {
    throw invalidRegistration();
  }
}

function pinBindings(
  bindings: readonly DirectMediaModelBinding[],
): readonly DirectMediaModelBinding[] {
  try {
    const pinned = bindings.map((binding) =>
      verifyDirectMediaModelBinding(binding)
    );
    if (
      pinned.length !== 9 ||
      new Set(pinned.map(directMediaModelBindingKey)).size !== pinned.length
    ) throw invalidRegistration();
    return Object.freeze(pinned);
  } catch {
    throw invalidRegistration();
  }
}

function bindingFor(
  bindings: readonly DirectMediaModelBinding[],
  model: ModelDescriptor,
  capability: "image" | "video" | "vision",
): DirectMediaModelBinding | undefined {
  return bindings.find(({ protocol }) =>
    protocol.model_id === model.model_id &&
    protocol.model_version === model.version &&
    protocol.capability === capability
  );
}

function assertOperationalContext(
  context: ProviderAdapterContext,
  modelValue: unknown,
  pinnedProfile: SafeProviderProfileV4,
  profileJson: string,
  dependencies: LlmAdapterDependencies,
): ModelDescriptor {
  try {
    const profile = assertTokenPlanProfile(context.profile);
    const model = pinLlmModel(modelValue);
    const models = profile.models.filter(({ model_id }) =>
      model_id === model.model_id
    );
    if (
      canonicalProviderJson(profile) !== profileJson ||
      canonicalProviderJson(profile) !== canonicalProviderJson(pinnedProfile) ||
      models.length !== 1 ||
      canonicalProviderJson(models[0]) !== canonicalProviderJson(model) ||
      context.concurrency !== dependencies.concurrency ||
      context.http !== dependencies.http ||
      providerSnapshotIdSchema.parse(context.snapshot_id) !== dependencies.snapshot_id
    ) {
      throw invalidRegistration();
    }
    return model;
  } catch {
    throw invalidRegistration();
  }
}

function invalidRegistration(): TypeError {
  return new TypeError("Token Plan registration is invalid");
}
