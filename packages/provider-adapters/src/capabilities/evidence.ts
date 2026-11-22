import { usesOfficialOpenAiChat } from "../llm/chat-completion-body.js";
import { createHash } from "node:crypto";
import { describeTextReasoning, resolveTextReasoning, type ResolvedTextReasoning } from "./reasoning.js";

import {
  adapterIdentitySchema,
  credentialRefSchema,
  providerCredentialKindSchema,
  providerEndpointSchema,
  providerIdSchema,
  providerProfileConfigSchema,
  providerProfileIdSchema,
  providerTemplateIdSchema,
  textExecutionConfigV1Schema,
  textOutputTokenAllowance,
  type TextExecutionConfigV1,
  type ModelCapabilityFeature,
  type ModelCapabilityState,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
} from "@onepix/model-ports";
import { z } from "zod";

import { canonicalProviderJson } from "../core/canonical-json.js";
import {
  pinLlmModel,
  pinLlmProfile,
  snapshotLlmData,
} from "../llm/runtime-snapshot.js";

/** Version both the implemented execution protocol and the fixed verification contract. */
const verifiedExecutions = new Map<string, "supported">();
const EXECUTION_CONTRACT = "onepix-text-execution-v2";
const BINDING_FIELDS = [
  "adapter", "config", "credential_kind", "credential_ref", "credential_required",
  "endpoint", "profile_id", "provider_id", "template_id", "template_version",
] as const;
const executionBindingSchema = z.object({
  adapter: adapterIdentitySchema,
  config: providerProfileConfigSchema,
  credential_kind: providerCredentialKindSchema,
  credential_ref: credentialRefSchema.optional(),
  credential_required: z.literal(false).optional(),
  endpoint: providerEndpointSchema,
  profile_id: providerProfileIdSchema,
  provider_id: providerIdSchema,
  template_id: providerTemplateIdSchema,
  template_version: z.number().int().safe().positive(),
}).strict();
type ExecutionBinding = z.infer<typeof executionBindingSchema>;

export function modelCapabilityFingerprint(
  profileValue: SafeProviderProfileV4,
  modelValue: ModelDescriptor,
  config?: TextExecutionConfigV1,
): string {
  return fingerprintForBinding(pinExecutionBinding(profileValue), pinLlmModel(modelValue), config);
}

export function resolveModelCapability(
  profile: SafeProviderProfileV4,
  modelValue: ModelDescriptor,
  feature: ModelCapabilityFeature,
  config?: TextExecutionConfigV1,
): ModelCapabilityState {
  const model = pinLlmModel(modelValue);
  const observations = model.capability_observations?.filter(entry => entry.feature === feature);
  if (!observations?.length && config?.reasoning === undefined) return "unknown";
  const binding = pinExecutionBinding(profile);
  if (feature === "json_object") return resolveJsonExecution(binding, model, executionConfig(model, config)).state;
  const fingerprint = fingerprintForBinding(binding, model, config);
  return observations?.find(entry => entry.execution_fingerprint === fingerprint)?.state ?? (config?.reasoning === undefined ? "unknown" : verifiedExecutions.get(fingerprint) ?? "unknown");
}

/** Produces current state only; retained snapshots and caller descriptors remain intact. */
export function normalizeModelCapabilityEvidence(
  profileValue: SafeProviderProfileV4,
): SafeProviderProfileV4 {
  const profile = pinLlmProfile(profileValue);
  const binding = pinExecutionBinding(profile);
  const models = profile.models.map((model) => {
    const { capability_observations: previous, ...descriptor } = model;
    if (!previous?.length) return Object.freeze(descriptor);
    const observations = previous.filter((observation) =>
      observation.execution_fingerprint === fingerprintForBinding(binding, model, observation.execution_config)
    );
    return Object.freeze(observations.length
      ? { ...descriptor, capability_observations: Object.freeze(observations) }
      : descriptor);
  });
  // Every nested source value was pinned once above; only these containers are new.
  return Object.freeze({ ...profile, models: Object.freeze(models) });
}

/** Snapshot only consumed binding fields; catalog size must not affect a target digest. */
function pinExecutionBinding(profileValue: SafeProviderProfileV4): ExecutionBinding {
  try {
    if (profileValue === null || typeof profileValue !== "object" || Array.isArray(profileValue)) {
      throw new TypeError();
    }
    const prototype = Object.getPrototypeOf(profileValue);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError();
    const projected: Record<string, unknown> = Object.create(null);
    for (const name of BINDING_FIELDS) {
      const field = Object.getOwnPropertyDescriptor(profileValue, name);
      if (field === undefined) continue;
      if (!("value" in field) || !field.enumerable) throw new TypeError();
      projected[name] = field.value;
    }
    return executionBindingSchema.parse(snapshotLlmData(projected));
  } catch {
    throw new TypeError("Model capability execution binding is invalid");
  }
}

function executionConfig(model: ModelDescriptor, value?: TextExecutionConfigV1): TextExecutionConfigV1 {
  return textExecutionConfigV1Schema.parse(value ?? { schema_version: 1, protocol: "chat-completions", response_format: "json", max_output_tokens: textOutputTokenAllowance(32768, model.context_window_tokens) });
}

function requestedReasoning(profile: ExecutionBinding, model: ModelDescriptor, execution: TextExecutionConfigV1): ResolvedTextReasoning {
  return resolveTextReasoning(model, execution.reasoning, execution.protocol, execution.response_format, execution.max_output_tokens ?? 32768, profile);
}

function fingerprintForBinding(profile: ExecutionBinding, model: ModelDescriptor, value?: TextExecutionConfigV1): string {
  const execution = executionConfig(model, value);
  return fingerprintForRequest(profile, model, execution, requestedReasoning(profile, model, execution));
}

function fingerprintForRequest(profile: ExecutionBinding, model: ModelDescriptor, execution: TextExecutionConfigV1, reasoning: ResolvedTextReasoning): string {
  // The custom chat adapter consumes only base_path from its open-ended config.
  const config = profile.template_id === "openai-compatible"
    ? { base_path: profile.config.base_path ?? "/v1" }
    : profile.config;
  return createHash("sha256").update(canonicalProviderJson({
    execution_contract: EXECUTION_CONTRACT,
    ...(execution.protocol === "chat-completions" && usesOfficialOpenAiChat(profile)
      ? { chat_request_contract: "openai-chat-completions" }
      : {}),
    protocol: execution.protocol,
    response_format: execution.response_format,
    reasoning_parameters: reasoning.parameters,
    reasoning_capability: model.reasoning_capability ?? null,
    profile_id: profile.profile_id,
    provider_id: profile.provider_id,
    adapter: profile.adapter,
    template_id: profile.template_id,
    template_version: profile.template_version,
    endpoint: profile.endpoint,
    config,
    credential_kind: profile.credential_kind,
    credential_ref: profile.credential_ref ?? null,
    credential_required: profile.credential_required ?? true,
    model: {
      model_id: model.model_id,
      context_window_tokens: model.context_window_tokens ?? null,
      version: model.version,
      provider_id: model.provider_id,
      adapter: model.adapter,
    },
  }), "utf8").digest("hex");
}

interface JsonExecutionResolution {
  readonly candidateFingerprint: string;
  readonly effectiveFingerprint: string;
  readonly reasoning: ResolvedTextReasoning;
  readonly state: ModelCapabilityState;
  readonly rejectionReason?: "parameter-rejected";
}

function resolveJsonExecution(profile: ExecutionBinding, model: ModelDescriptor, execution: TextExecutionConfigV1): JsonExecutionResolution {
  const candidate = requestedReasoning(profile, model, execution);
  const fingerprint = fingerprintForRequest(profile, model, execution, candidate);
  const observations = model.capability_observations?.filter(entry => entry.feature === "json_object");
  const observation = observations?.find(entry => entry.execution_fingerprint === fingerprint);
  const state = observation?.state ?? (execution.reasoning === undefined ? "unknown" : verifiedExecutions.get(fingerprint) ?? "unknown");
  const original = {
    candidateFingerprint: fingerprint, effectiveFingerprint: fingerprint, reasoning: candidate, state,
    ...(observation?.state === "unsupported" && observation.reason === "parameter-rejected" ? { rejectionReason: "parameter-rejected" as const } : {}),
  };
  if (!candidate.inferred || execution.protocol !== "chat-completions" || execution.response_format !== "json" || observation?.state !== "unsupported" ||
      (observation.reason !== "parameter-rejected" && observation.reason !== "unsupported-response-format")) return original;

  // A rejection is proof about the candidate only. Fall back when the same
  // interface and JSON request have already succeeded with provider defaults.
  const fallback = requestedReasoning(profile, model, { ...execution, reasoning: undefined });
  const defaultFingerprint = fingerprintForRequest(profile, model, execution, fallback);
  const defaultState = observations?.find(entry => entry.execution_fingerprint === defaultFingerprint)?.state;
  return defaultState !== "supported" ? original : {
    candidateFingerprint: fingerprint,
    effectiveFingerprint: defaultFingerprint,
    reasoning: { ...fallback, diagnostics: [{ code: "REASONING_PROVIDER_DEFAULT", detail: "The provider rejected the requested thinking controls. Using the verified provider default.", retryable: false }] },
    state: defaultState,
  };
}

function requestExecutionConfig(request: Pick<TextGenerationRequest, "reasoning" | "response_format" | "max_output_tokens">, protocol: TextExecutionConfigV1["protocol"]): TextExecutionConfigV1 {
  return { schema_version: 1, protocol, response_format: request.response_format, reasoning: request.reasoning, max_output_tokens: request.max_output_tokens };
}

export function resolveTextExecutionReasoning(profile: SafeProviderProfileV4, model: ModelDescriptor, request: Pick<TextGenerationRequest, "reasoning" | "response_format" | "max_output_tokens">, protocol: TextExecutionConfigV1["protocol"] = "chat-completions"): ResolvedTextReasoning {
  const execution = requestExecutionConfig(request, protocol);
  if (request.response_format !== "json" || !model.capability_observations?.length) {
    return resolveTextReasoning(model, request.reasoning, protocol, request.response_format, request.max_output_tokens, profile);
  }
  return resolveJsonExecution(pinExecutionBinding(profile), model, execution).reasoning;
}

export function modelPlanningConfigurations(profile: SafeProviderProfileV4, modelValue: ModelDescriptor) {
  const model = pinLlmModel(modelValue);
  const binding = pinExecutionBinding(profile);
  const maxOutputTokens = textOutputTokenAllowance(32768, model.context_window_tokens);
  const configuration = (mode: "auto" | "fast" | "deep") => {
    const reasoning = { schema_version: 1 as const, mode, effort: "high" as const };
    const config = { schema_version: 1 as const, protocol: "chat-completions" as const, response_format: "json" as const, reasoning, max_output_tokens: maxOutputTokens };
    const resolved = resolveJsonExecution(binding, model, config);
    return {
      state: resolved.state,
      execution_fingerprint: resolved.candidateFingerprint,
      reasoning_effective: describeTextReasoning(reasoning, resolved.reasoning),
      ...(resolved.rejectionReason === undefined ? {} : { rejection_reason: resolved.rejectionReason }),
    };
  };
  return { auto: configuration("auto"), fast: configuration("fast"), deep: configuration("deep") };
}

/** Unknown explicit combinations are validated by their budgeted actual JSON call. */
export function textJsonExecutionAllowed(profile: SafeProviderProfileV4, model: ModelDescriptor, request: TextGenerationRequest, protocol: TextExecutionConfigV1["protocol"] = "chat-completions"): boolean {
  const state = resolveModelCapability(profile, model, "json_object", requestExecutionConfig(request, protocol));
  return state === "supported" || state === "unknown" && request.reasoning !== undefined;
}
export function rememberVerifiedTextExecution(profile: SafeProviderProfileV4, model: ModelDescriptor, request: TextGenerationRequest, response: unknown, protocol: TextExecutionConfigV1["protocol"] = "chat-completions"): void {
  if (request.response_format !== "json" || request.reasoning === undefined || response === null || typeof response !== "object" || Array.isArray(response)) return;
  const fingerprint = resolveJsonExecution(pinExecutionBinding(profile), pinLlmModel(model), requestExecutionConfig(request, protocol)).effectiveFingerprint;
  verifiedExecutions.set(fingerprint, "supported");
  if (verifiedExecutions.size > 512) verifiedExecutions.delete(verifiedExecutions.keys().next().value!);
}
