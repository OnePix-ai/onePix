import { textOutputTokenAllowance, textExecutionConfigV1Schema, type TextExecutionConfigV1 } from "@onepix/model-ports";
import { randomBytes } from "node:crypto";

import { ProviderOperationError, modelCapabilityObservationV1Schema, type ModelCapabilityObservationV1, type ModelCapabilityReason, type ModelCapabilityState, type ModelDescriptor, type ProviderFailureCode, type SafeProviderProfileV4 } from "@onepix/model-ports";
import { z } from "zod";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type { ProviderHttpRequestInput, ProviderHttpResponse } from "../http/contracts.js";
import type { LlmAdapterDependencies } from "../llm/adapter.js";
import { supportsLlmImageInput } from "../llm/binding.js";
import { normalizeDashScopeChat, usesDashScopeChat } from "../llm/bailian.js";
import { llmProtocolBindingForProfile } from "../llm/catalog.js";
import { openAiCompatibleLlmBinding } from "../llm/openai-compatible-binding.js";
import { buildLlmJsonObjectProbeRequest } from "../llm/request.js";
import { parseBoundedProviderJson, snapshotLlmHttpResponse } from "../llm/response.js";
import { pinLlmModel, pinLlmProfile } from "../llm/runtime-snapshot.js";
import { normalizeOpenAiCompatibleProfile } from "../openai-compatible/binding.js";
import { buildTokenPlanJsonObjectProbeRequest } from "../token-plan/chat-request.js";
import { modelCapabilityFingerprint, resolveModelCapability } from "./evidence.js";
import { resolveTextReasoning } from "./reasoning.js";
import { createVisionProbeImage } from "./vision-probe-image.js";

const probeWireSchema = z.object({
  choices: z.array(z.object({ index: z.literal(0), finish_reason: z.literal("stop"),
    message: z.object({ role: z.literal("assistant"), content: z.string().max(4096), refusal: z.union([z.null(), z.literal("")]).optional(),
      tool_calls: z.array(z.never()).max(0).nullish(), function_call: z.null().optional(), audio: z.null().optional() }),
  })).length(1),
});

const transportFailureReasons: Partial<Record<ProviderFailureCode, ModelCapabilityReason>> = {
  AUTHENTICATION_FAILED: "authentication",
  RATE_LIMITED: "rate-limited",
  TIMEOUT: "timeout",
  CANCELLED: "cancelled",
  NETWORK_UNAVAILABLE: "network-unavailable",
};

const providerErrorSchema = z.object({ error: z.object({
  code: z.string().nullish(), param: z.string().nullish(), message: z.string().optional(),
}) });

function probeBinding(profile: SafeProviderProfileV4) {
  return profile.template_id === "aliyun-token-plan-personal" ? undefined
    : profile.template_id === "openai-compatible" ? openAiCompatibleLlmBinding
    : llmProtocolBindingForProfile(profile);
}

export function modelImageProbeState(profile: SafeProviderProfileV4, model: ModelDescriptor): ModelCapabilityState | undefined {
  if (!model.capabilities.includes("text") || model.catalog_status === "pending") return undefined;
  let binding: ReturnType<typeof probeBinding>;
  try { binding = probeBinding(profile); } catch { return undefined; }
  return (!binding || supportsLlmImageInput(binding)) ? resolveModelCapability(profile, model, "vision") : undefined;
}

/** Explicit native-only operation: one fixed chat submission, no retries or managed tools. */
export function verifyModelJsonObjectCapability(profileValue: SafeProviderProfileV4, modelValue: ModelDescriptor, dependencies: LlmAdapterDependencies, signal: AbortSignal, configValue?: TextExecutionConfigV1): Promise<ModelCapabilityObservationV1> {
  return verifyModelCapability("json_object", profileValue, modelValue, dependencies, signal, configValue);
}

/** Verify the selected Chat Completions endpoint can answer from image pixels. */
export function verifyModelVisionCapability(profileValue: SafeProviderProfileV4, modelValue: ModelDescriptor, dependencies: LlmAdapterDependencies, signal: AbortSignal, configValue?: TextExecutionConfigV1): Promise<ModelCapabilityObservationV1> {
  return verifyModelCapability("vision", profileValue, modelValue, dependencies, signal, configValue);
}

async function verifyModelCapability(feature: "json_object" | "vision", profileValue: SafeProviderProfileV4, modelValue: ModelDescriptor, dependencies: LlmAdapterDependencies, signal: AbortSignal, configValue?: TextExecutionConfigV1): Promise<ModelCapabilityObservationV1> {
  let executionConfig = configValue === undefined ? undefined : textExecutionConfigV1Schema.parse(configValue);
  const originalProfile = pinLlmProfile(profileValue);
  const profile = originalProfile.template_id === "openai-compatible" ? normalizeOpenAiCompatibleProfile(originalProfile) : originalProfile;
  const model = pinLlmModel(modelValue);
  const matches = profile.models.filter((entry) => entry.model_id === model.model_id);
  if (matches.length !== 1 || canonicalProviderJson(matches[0]) !== canonicalProviderJson(model)) throw new TypeError("Capability probe model selection is invalid");
  if (executionConfig !== undefined) executionConfig = { ...executionConfig, max_output_tokens: textOutputTokenAllowance(executionConfig.max_output_tokens ?? 32768, model.context_window_tokens) };
  const outputAllowance = textOutputTokenAllowance(32768, model.context_window_tokens);
  // Recent Model Studio models count hidden reasoning against the answer limit.
  const probeLimit = profile.template_id === "alibaba-qwen" ? Math.min(outputAllowance, 2048) : outputAllowance;
  const wireConfig = executionConfig ?? (probeLimit < 32768 ? { schema_version: 1 as const, protocol: "chat-completions" as const, response_format: "json" as const, max_output_tokens: probeLimit } : undefined);
  const fingerprint = modelCapabilityFingerprint(originalProfile, model, executionConfig);
  const observation = (state: ModelCapabilityState, reason: ModelCapabilityReason): ModelCapabilityObservationV1 => Object.freeze(modelCapabilityObservationV1Schema.parse({
    schema_version: 1, ...(executionConfig === undefined ? {} : { execution_config: executionConfig }), feature, source: "probe", state, reason, execution_fingerprint: fingerprint, observed_at: new Date().toISOString(),
  }));
  if (executionConfig?.protocol === "responses" || executionConfig?.response_format === "text") return observation("unknown", "protocol-unavailable");
  if (signal.aborted) return observation("unknown", "cancelled");
  const now = dependencies.clock.now();
  const deadline = now + Math.min(30_000, profile.limits.total_timeout_ms);
  let input: ProviderHttpRequestInput;
  let validateAnswer: (value: unknown) => void;
  try {
    const requestDeadline = { now_ms: now, deadline_at_ms: deadline };
    const binding = probeBinding(profile);
    if (feature === "vision") {
      if ((binding && !supportsLlmImageInput(binding)) || !model.capabilities.includes("text") || model.catalog_status === "pending") {
        return observation("unknown", "protocol-unavailable");
      }
      const image = createVisionProbeImage();
      input = binding === undefined
        ? buildTokenPlanJsonObjectProbeRequest(profile, model.model_id, image, requestDeadline, wireConfig)
        : buildLlmJsonObjectProbeRequest(binding, profile, model.model_id, image, requestDeadline, wireConfig);
      validateAnswer = value => {
        const { colors } = z.object({ colors: z.array(z.string()).length(image.colors.length) }).strict().parse(value);
        if (!colors.every((color, index) => color === image.colors[index])) throw new Error("Image probe response does not match the challenge");
      };
    } else {
      const nonce = randomBytes(16).toString("hex");
      input = binding === undefined
        ? buildTokenPlanJsonObjectProbeRequest(profile, model.model_id, nonce, requestDeadline, wireConfig)
        : buildLlmJsonObjectProbeRequest(binding, profile, model.model_id, nonce, requestDeadline, wireConfig);
      validateAnswer = value => {
        z.object({ nonce: z.literal(nonce), result: z.object({ ok: z.literal(true), values: z.tuple([z.literal(1), z.literal(2)]) }).strict() }).strict().parse(value);
      };
    }
  } catch {
    return observation("unknown", "protocol-unavailable");
  }
  const reasoning = resolveTextReasoning(model, wireConfig?.reasoning, "chat-completions", "json", wireConfig?.max_output_tokens ?? outputAllowance, profile);
  const inferredParameters = reasoning.inferred ? Object.keys(reasoning.parameters) : [];
  const controller = new AbortController();
  let stopped: "cancelled" | "timeout" | undefined;
  let rejectStopped: ((reason: unknown) => void) | undefined;
  const stop = (reason: "cancelled" | "timeout"): void => { stopped ??= reason; controller.abort(); rejectStopped?.(new Error("Capability probe stopped")); };
  const abort = (): void => stop("cancelled");
  const stoppedPromise = new Promise<never>((_resolve, reject) => { rejectStopped = reject; });
  const timer = dependencies.clock.setTimeout(() => stop("timeout"), Math.max(0, deadline - dependencies.clock.now()));
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) abort();
    const response = await Promise.race([stoppedPromise, dependencies.concurrency.run(
      `${dependencies.snapshot_id}:${profile.profile_id}:text`, profile.limits.concurrency,
      { deadline_at_ms: deadline, signal: controller.signal }, () => dependencies.http.request(input, controller.signal),
    )]);
    if (stopped !== undefined || signal.aborted) return observation("unknown", stopped ?? "cancelled");
    if (dependencies.clock.now() >= deadline) return observation("unknown", "timeout");
    const safe = snapshotLlmHttpResponse(response);
    if (safe.status < 200 || safe.status >= 300) {
      if (feature === "vision" && isUnsupportedImageInput(safe)) return observation("unsupported", "unsupported-image-input");
      const { reason, rejectsInferredReasoning } = httpFailureReason(safe, inferredParameters);
      return observation(feature === "json_object" && (reason === "unsupported-response-format" || rejectsInferredReasoning) ? "unsupported" : "unknown", reason);
    }
    try {
      if (safe.body.byteLength > 16384) throw new Error();
      const raw = parseBoundedProviderJson(safe.body);
      const wire = probeWireSchema.parse(usesDashScopeChat(profile) ? normalizeDashScopeChat(raw) : raw);
      const value = parseBoundedProviderJson(new TextEncoder().encode(wire.choices[0]!.message.content));
      validateAnswer(value);
      return observation("supported", feature === "vision" ? "verified-image-input" : "verified-json-object");
    } catch { return observation("unknown", "invalid-output"); }
  } catch (error) {
    if (stopped !== undefined || signal.aborted) return observation("unknown", stopped ?? "cancelled");
    const reason = error instanceof ProviderOperationError ? transportFailureReasons[error.failure.code] : undefined;
    return observation("unknown", reason ?? "request-failed");
  } finally { dependencies.clock.clearTimeout(timer); signal.removeEventListener("abort", abort); }
}

function isUnsupportedImageInput(response: ProviderHttpResponse): boolean {
  if (![400, 422].includes(response.status) || response.body.byteLength > 16384) return false;
  try {
    const { error } = providerErrorSchema.parse(parseBoundedProviderJson(response.body));
    if (error.code === "unsupported_image_input" || error.code === "image_input_not_supported") return true;
    return typeof error.param === "string" && /^messages\[0\]\.content\[1\](?:\.(?:type|image_url))?$/u.test(error.param) &&
      typeof error.message === "string" && /\b(?:image[ _]input|image_url|images|vision)\b/iu.test(error.message) &&
      /\b(?:unsupported|not support(?:ed)?|only supported by)\b/iu.test(error.message);
  } catch { return false; }
}

function httpFailureReason(response: ProviderHttpResponse, inferredParameters: readonly string[]): {
  readonly reason: ModelCapabilityReason;
  readonly rejectsInferredReasoning?: boolean;
} {
  if (response.status === 401 || response.status === 403) return { reason: "authentication" };
  if (response.status === 429) return { reason: "rate-limited" };
  if (![400, 404, 422].includes(response.status) || response.body.byteLength > 16384) return { reason: "request-failed" };
  try {
    const { error } = providerErrorSchema.parse(parseBoundedProviderJson(response.body));
    if (response.status === 404) return { reason: error.code === "model_not_found" ? "model-unavailable" : "request-failed" };
    const exactCode = error.code === "unsupported_response_format" || error.code === "response_format_not_supported";
    const exactParam = error.param === "response_format" || error.param === "response_format.type";
    if ((exactCode || exactParam) && error.message && /(?:json_object|response_format)/iu.test(error.message) && /(?:not supported|unsupported|does not support)/iu.test(error.message)) {
      return { reason: "unsupported-response-format" };
    }
    const inferredField = inferredParameters.includes(error.param?.split(".", 1)[0] ?? "");
    const unsupportedParameter = error.code === "unsupported_parameter" || error.code === "unsupported_value";
    if (unsupportedParameter || inferredField && (error.code === "InvalidParameter" || error.code === "invalid_parameter_error")) {
      return { reason: "parameter-rejected", rejectsInferredReasoning: inferredField };
    }
  } catch { /* Ignore unrecognized error bodies. */ }
  return { reason: "request-failed" };
}
