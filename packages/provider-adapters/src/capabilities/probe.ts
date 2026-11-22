import { textOutputTokenAllowance, textExecutionConfigV1Schema, type TextExecutionConfigV1 } from "@onepix/model-ports";
import { randomBytes } from "node:crypto";

import { ProviderOperationError, modelCapabilityObservationV1Schema, type ModelCapabilityObservationV1, type ModelCapabilityReason, type ModelCapabilityState, type ModelDescriptor, type ProviderFailureCode, type SafeProviderProfileV4 } from "@onepix/model-ports";
import { z } from "zod";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type { ProviderHttpRequestInput, ProviderHttpResponse } from "../http/contracts.js";
import type { LlmAdapterDependencies } from "../llm/adapter.js";
import { llmProtocolBindingForProfile } from "../llm/catalog.js";
import { openAiCompatibleLlmBinding } from "../llm/openai-compatible-binding.js";
import { buildLlmJsonObjectProbeRequest } from "../llm/request.js";
import { parseBoundedProviderJson, snapshotLlmHttpResponse } from "../llm/response.js";
import { pinLlmModel, pinLlmProfile } from "../llm/runtime-snapshot.js";
import { normalizeOpenAiCompatibleProfile } from "../openai-compatible/binding.js";
import { buildTokenPlanJsonObjectProbeRequest } from "../token-plan/chat-request.js";
import { modelCapabilityFingerprint } from "./evidence.js";
import { resolveTextReasoning } from "./reasoning.js";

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

/** Explicit native-only operation: one fixed chat submission, no retries or managed tools. */
export async function verifyModelJsonObjectCapability(profileValue: SafeProviderProfileV4, modelValue: ModelDescriptor, dependencies: LlmAdapterDependencies, signal: AbortSignal, configValue?: TextExecutionConfigV1): Promise<ModelCapabilityObservationV1> {
  let executionConfig = configValue === undefined ? undefined : textExecutionConfigV1Schema.parse(configValue);
  const originalProfile = pinLlmProfile(profileValue);
  const profile = originalProfile.template_id === "openai-compatible" ? normalizeOpenAiCompatibleProfile(originalProfile) : originalProfile;
  const model = pinLlmModel(modelValue);
  const matches = profile.models.filter((entry) => entry.model_id === model.model_id);
  if (matches.length !== 1 || canonicalProviderJson(matches[0]) !== canonicalProviderJson(model)) throw new TypeError("Capability probe model selection is invalid");
  if (executionConfig !== undefined) executionConfig = { ...executionConfig, max_output_tokens: textOutputTokenAllowance(executionConfig.max_output_tokens ?? 32768, model.context_window_tokens) };
  const outputAllowance = textOutputTokenAllowance(32768, model.context_window_tokens);
  const wireConfig = executionConfig ?? (outputAllowance < 32768 ? { schema_version: 1 as const, protocol: "chat-completions" as const, response_format: "json" as const, max_output_tokens: outputAllowance } : undefined);
  const fingerprint = modelCapabilityFingerprint(originalProfile, model, executionConfig);
  const observation = (state: ModelCapabilityState, reason: ModelCapabilityReason): ModelCapabilityObservationV1 => Object.freeze(modelCapabilityObservationV1Schema.parse({
    schema_version: 1, ...(executionConfig === undefined ? {} : { execution_config: executionConfig }), feature: "json_object", source: "probe", state, reason, execution_fingerprint: fingerprint, observed_at: new Date().toISOString(),
  }));
  if (executionConfig?.protocol === "responses" || executionConfig?.response_format === "text") return observation("unknown", "protocol-unavailable");
  if (signal.aborted) return observation("unknown", "cancelled");
  const nonce = randomBytes(16).toString("hex");
  const now = dependencies.clock.now();
  const deadline = now + Math.min(30_000, profile.limits.total_timeout_ms);
  let input: ProviderHttpRequestInput;
  try {
    const requestDeadline = { now_ms: now, deadline_at_ms: deadline };
    input = profile.template_id === "aliyun-token-plan-personal"
      ? buildTokenPlanJsonObjectProbeRequest(profile, model.model_id, nonce, requestDeadline, wireConfig)
      : buildLlmJsonObjectProbeRequest(profile.template_id === "openai-compatible" ? openAiCompatibleLlmBinding : llmProtocolBindingForProfile(profile), profile, model.model_id, nonce, requestDeadline, wireConfig);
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
      const { reason, rejectsInferredReasoning } = httpFailureReason(safe, inferredParameters);
      return observation(reason === "unsupported-response-format" || rejectsInferredReasoning ? "unsupported" : "unknown", reason);
    }
    try {
      if (safe.body.byteLength > 16384) throw new Error();
      const wire = probeWireSchema.parse(parseBoundedProviderJson(safe.body));
      const value = parseBoundedProviderJson(new TextEncoder().encode(wire.choices[0]!.message.content));
      z.object({ nonce: z.literal(nonce), result: z.object({ ok: z.literal(true), values: z.tuple([z.literal(1), z.literal(2)]) }).strict() }).strict().parse(value);
      return observation("supported", "verified-json-object");
    } catch { return observation("unknown", "invalid-output"); }
  } catch (error) {
    if (stopped !== undefined || signal.aborted) return observation("unknown", stopped ?? "cancelled");
    const reason = error instanceof ProviderOperationError ? transportFailureReasons[error.failure.code] : undefined;
    return observation("unknown", reason ?? "request-failed");
  } finally { dependencies.clock.clearTimeout(timer); signal.removeEventListener("abort", abort); }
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
