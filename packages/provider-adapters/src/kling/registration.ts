import {
  safeProviderProfileV4Schema,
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
  createDirectMediaProtocolBinding,
  directMediaModelBindingKey,
  directMediaModelBindingMatchesModel,
  verifyDirectMediaModelBinding,
  type DirectMediaModelBinding,
} from "../direct-media/index.js";
import {
  KlingVideoAdapter,
  type KlingVideoAdapterDependencies,
} from "./adapter.js";
import { klingVideoParameterValidator } from "./schemas.js";

const ADAPTER = { id: "kling-video", version: "1.0.0" } as const;
const MODEL_VERSION = "2026-01-01";

export type KlingRegistration = ProviderAdapterRegistration;
export type KlingRegistrationDependencies = Omit<
  KlingVideoAdapterDependencies,
  "concurrency"
>;

export function createKlingBindings(
  profile: SafeProviderProfileV4,
): readonly DirectMediaModelBinding[] {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      parsed.adapter.id !== ADAPTER.id ||
      parsed.adapter.version !== ADAPTER.version ||
      parsed.provider_id !== "kling" ||
      parsed.endpoint.kind !== "https" ||
      parsed.credential_kind !== "kling-access-secret" ||
      parsed.models.length === 0
    ) throw invalidCatalog();

    const expectedModels = klingModels();
    const selected = new Set<string>();
    for (const model of parsed.models) {
      const expected = expectedModels.find((entry) => entry.model_id === model.model_id);
      if (
        expected === undefined ||
        selected.has(model.model_id) ||
        canonicalProviderJson(model) !== canonicalProviderJson(expected)
      ) throw invalidCatalog();
      selected.add(model.model_id);
    }

    return Object.freeze(expectedModels
      .filter((model) => selected.has(model.model_id))
      .map((model) => {
        const expected = protocolFor(model.model_id);
        if (expected === undefined) throw invalidCatalog();
        return createDirectMediaModelBinding({
          model,
          parameters: klingVideoParameterValidator,
          profile_id: parsed.profile_id,
          protocol: createDirectMediaProtocolBinding({
            adapter: ADAPTER,
            capability: "video",
            input_roles: ["first_frame"],
            model_id: model.model_id,
            model_version: MODEL_VERSION,
            operation: "kling-image-video",
            output_policy: "kling-managed",
            protocol: expected.protocol,
            provider_id: "kling",
            submission: expected.submission,
            supports_cancel: false,
            version: "1.0.0",
          }),
        });
      }));
  } catch {
    throw invalidCatalog();
  }
}

export function createKlingRegistration(
  profile: SafeProviderProfileV4,
  bindings: readonly DirectMediaModelBinding[],
  dependencies: KlingRegistrationDependencies,
): KlingRegistration {
  assertDependencies(dependencies);
  const pinnedBindings = pinBindings(bindings);
  const pinned = pinProfile(profile, pinnedBindings);
  const profileJson = canonicalProviderJson(pinned);
  return Object.freeze({
    connection: Object.freeze({ mode: "local-validation" as const }),
    createVideo(model: ModelDescriptor, context: ProviderAdapterContext) {
      assertOperational(
        context.profile,
        model,
        pinned,
        pinnedBindings,
        profileJson,
      );
      if (context.snapshot_id !== dependencies.snapshot.snapshot_id) {
        throw invalidRegistration();
      }
      const selected = bindingFor(pinnedBindings, model);
      if (selected === undefined) throw invalidRegistration();
      return new KlingVideoAdapter(context.profile, model, selected, {
        ...dependencies,
        concurrency: context.concurrency,
      });
    },
    descriptor: Object.freeze({
      adapter: ADAPTER,
      capabilities: Object.freeze(["video"] as const),
      config_schema_version: 1 as const,
      display_name: pinned.display_name,
      provider_id: pinned.provider_id,
      transport_kinds: Object.freeze(["https"] as const),
    }),
    directMediaBindings: pinnedBindings,
    dispose() {},
    models: pinned.models,
    profile_id: pinned.profile_id,
  });
}

function pinBindings(
  bindings: readonly DirectMediaModelBinding[],
): readonly DirectMediaModelBinding[] {
  try {
    const pinned = bindings.map((binding) => verifyDirectMediaModelBinding(binding));
    const keys = pinned.map(directMediaModelBindingKey);
    if (new Set(keys).size !== keys.length) throw invalidRegistration();
    return Object.freeze(pinned);
  } catch {
    throw invalidRegistration();
  }
}

function pinProfile(
  profile: SafeProviderProfileV4,
  bindings: readonly DirectMediaModelBinding[],
): SafeProviderProfileV4 {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      parsed.adapter.id !== ADAPTER.id ||
      parsed.adapter.version !== ADAPTER.version ||
      parsed.provider_id !== "kling" ||
      parsed.endpoint.kind !== "https" ||
      parsed.credential_kind !== "kling-access-secret" ||
      parsed.credential_ref === undefined ||
      parsed.models.length < 1 ||
      parsed.models.some((model) => !validModel(parsed, model, bindings)) ||
      bindings.length !== parsed.models.length
    ) throw invalidRegistration();
    return freezeValue(parsed) as SafeProviderProfileV4;
  } catch {
    throw invalidRegistration();
  }
}

function validModel(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  bindings: readonly DirectMediaModelBinding[],
): boolean {
  const selected = bindingFor(bindings, model);
  const expected = protocolFor(model.model_id);
  if (selected === undefined || expected === undefined) return false;
  try {
    const defaults = selected.parameters.parse({});
    return (
      model.adapter.id === ADAPTER.id &&
      model.adapter.version === ADAPTER.version &&
      model.provider_id === profile.provider_id &&
      model.version === MODEL_VERSION &&
      model.capabilities.length === 1 &&
      model.capabilities[0] === "video" &&
      model.input_modalities.length === 2 &&
      model.input_modalities[0] === "text" &&
      model.input_modalities[1] === "image" &&
      model.output_modalities.length === 1 &&
      model.output_modalities[0] === "video" &&
      model.verified &&
      directMediaModelBindingMatchesModel(selected, profile.profile_id, model) &&
      selected.protocol.operation === "kling-image-video" &&
      selected.protocol.output_policy === "kling-managed" &&
      selected.protocol.protocol === expected.protocol &&
      selected.protocol.submission === expected.submission &&
      !selected.protocol.supports_cancel &&
      selected.protocol.version === "1.0.0" &&
      canonicalProviderJson(selected.protocol.input_roles) ===
        canonicalProviderJson(["first_frame"]) &&
      canonicalProviderJson(selected.parameters.parameter_schema) ===
        canonicalProviderJson(klingVideoParameterValidator.parameter_schema) &&
      canonicalProviderJson(defaults) === canonicalProviderJson(
        klingVideoParameterValidator.parse({}),
      )
    );
  } catch {
    return false;
  }
}

function assertOperational(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  pinned: SafeProviderProfileV4,
  bindings: readonly DirectMediaModelBinding[],
  profileJson: string,
): void {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      canonicalProviderJson(parsed) !== profileJson ||
      !pinned.models.some((entry) =>
        canonicalProviderJson(entry) === canonicalProviderJson(model)
      ) ||
      !validModel(parsed, model, bindings)
    ) throw invalidRegistration();
  } catch {
    throw invalidRegistration();
  }
}

function bindingFor(
  bindings: readonly DirectMediaModelBinding[],
  model: ModelDescriptor,
): DirectMediaModelBinding | undefined {
  return bindings.find((entry) =>
    entry.protocol.model_id === model.model_id &&
    entry.protocol.model_version === model.version &&
    entry.protocol.capability === "video"
  );
}

function protocolFor(modelId: string): {
  readonly protocol: string;
  readonly submission: "async-external-id" | "async-task";
} | undefined {
  switch (modelId) {
    case "kling-v3":
      return {
        protocol: "kling-video-v3-external-id",
        submission: "async-external-id",
      };
    case "kling-v2-6":
      return { protocol: "kling-video-v2.6-task", submission: "async-task" };
    case "kling-v2-5-turbo":
      return {
        protocol: "kling-video-v2.5-turbo-task",
        submission: "async-task",
      };
    default:
      return undefined;
  }
}

function assertDependencies(dependencies: KlingRegistrationDependencies): void {
  if (
    dependencies === null ||
    typeof dependencies !== "object" ||
    dependencies.clock === null ||
    typeof dependencies.clock !== "object" ||
    typeof dependencies.clock.now !== "function" ||
    dependencies.control === null ||
    typeof dependencies.control !== "object" ||
    dependencies.media === null ||
    typeof dependencies.media !== "object" ||
    dependencies.materializer === null ||
    typeof dependencies.materializer !== "object" ||
    dependencies.resources === null ||
    typeof dependencies.resources !== "object" ||
    dependencies.store === null ||
    typeof dependencies.store !== "object"
  ) throw invalidRegistration();
}

function invalidRegistration(): TypeError {
  return new TypeError("Kling registration configuration is invalid");
}

function invalidCatalog(): TypeError {
  return new TypeError("Kling binding catalog is invalid");
}

function klingModels(): readonly ModelDescriptor[] {
  return Object.freeze([
    "kling-v2-5-turbo",
    "kling-v2-6",
    "kling-v3",
  ].map((modelId) => Object.freeze({
    adapter: ADAPTER,
    capabilities: Object.freeze(["video"] as const),
    input_modalities: Object.freeze(["text", "image"] as const),
    model_id: modelId,
    output_modalities: Object.freeze(["video"] as const),
    parameter_schema: klingVideoParameterValidator.parameter_schema,
    provider_id: "kling",
    verified: true,
    version: MODEL_VERSION,
  })));
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]),
    ));
  }
  return value;
}
