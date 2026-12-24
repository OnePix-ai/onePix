import { resolveTextReasoning } from "../capabilities/reasoning.js";
import { encodeProviderTextBody, MAX_MULTIMODAL_GENERATION_BODY_BYTES } from "../http/text-request-body.js";
import { chatCompletionBody } from "../llm/chat-completion-body.js";
import { jsonObjectProbeBody, visionProbeBody } from "../capabilities/probe-contract.js";
import { resolveTextExecutionReasoning, textJsonExecutionAllowed } from "../capabilities/evidence.js";
import {
  safeProviderProfileV4Schema,
  TextGenerationImagesUnavailableError,
  textGenerationRequestSchema,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
  type TextExecutionConfigV1,
} from "@onepix/model-ports";

import { assertProfileMatchesTemplate } from "../catalog/profile-template.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import type {
  CanonicalProviderHttpRequest,
  ProviderHttpLimits,
  ProviderHttpRequestInput,
} from "../http/contracts.js";
import { composeProviderRequestTarget } from "../http/request-target.js";
import {
  TOKEN_PLAN_CHAT_BASE_PATH,
  TOKEN_PLAN_ORIGIN,
  tokenPlanModelBindingForDescriptor,
} from "./catalog.js";

export interface TokenPlanRequestDeadline {
  readonly deadline_at_ms: number;
  readonly now_ms: number;
}

export interface TokenPlanTextAuthority {
  readonly model: ModelDescriptor;
  readonly profile: SafeProviderProfileV4;
  readonly request: TextGenerationRequest;
}

export function validateTokenPlanTextAuthority(
  profileValue: unknown,
  modelValue: unknown,
  requestValue: unknown,
): TokenPlanTextAuthority {
  try {
    const profile = assertTokenPlanProfile(profileValue);
    const request = textGenerationRequestSchema.parse(requestValue);
    const models = profile.models.filter(({ model_id }) =>
      model_id === request.selection.model_id
    );
    const model = models[0];
    if (
      !profile.enabled ||
      request.function_proposal !== undefined ||
      profile.credential_ref === undefined ||
      profile.credential_kind !== "bearer" ||
      request.selection.profile_id !== profile.profile_id ||
      request.selection.provider_id !== profile.provider_id ||
      models.length !== 1 ||
      model === undefined ||
      canonicalProviderJson(model) !== canonicalProviderJson(modelValue) ||
      !model.capabilities.includes("text") ||
      (request.response_format === "json" &&
        !textJsonExecutionAllowed(profile, model, request))
    ) {
      throw invalidRequest();
    }
    const binding = tokenPlanModelBindingForDescriptor(model);
    if (
      !binding.protocols.includes("chat-completions") ||
      canonicalProviderJson(binding.capabilities) !==
        canonicalProviderJson(model.capabilities) ||
      canonicalProviderJson(binding.input_modalities) !==
        canonicalProviderJson(model.input_modalities) ||
      canonicalProviderJson(binding.output_modalities) !==
        canonicalProviderJson(model.output_modalities)
    ) {
      throw invalidRequest();
    }
    return Object.freeze({ model, profile, request });
  } catch {
    throw invalidRequest();
  }
}

export function assertTokenPlanProfile(value: unknown): SafeProviderProfileV4 {
  try {
    const profile = assertProfileMatchesTemplate(
      safeProviderProfileV4Schema.parse(value),
    );
    if (
      profile.adapter.id !== "aliyun-token-plan" ||
      profile.adapter.version !== "1.0.0" ||
      profile.provider_id !== "aliyun-token-plan" ||
      profile.template_id !== "aliyun-token-plan-personal" ||
      profile.template_version !== 1 ||
      profile.endpoint.kind !== "https" ||
      profile.endpoint.origin !== TOKEN_PLAN_ORIGIN ||
      profile.endpoint.proxy !== null ||
      Reflect.ownKeys(profile.config).length !== 0
    ) {
      throw invalidRequest();
    }
    return profile;
  } catch {
    throw invalidRequest();
  }
}

export function buildTokenPlanChatRequest(
  profileValue: unknown,
  modelValue: unknown,
  requestValue: unknown,
  deadlineValue: TokenPlanRequestDeadline,
): ProviderHttpRequestInput {
  return buildTokenPlanChatRequestFromAuthority(
    validateTokenPlanTextAuthority(profileValue, modelValue, requestValue), deadlineValue,
  );
}

/** Internal call after authority validation and optional local image preparation. */
export function buildTokenPlanChatRequestFromAuthority(
  authority: TokenPlanTextAuthority,
  deadlineValue: TokenPlanRequestDeadline,
  imageUrls?: readonly string[],
): ProviderHttpRequestInput {
  try {
    const deadline = snapshotDeadline(deadlineValue);
    const remainingMs = deadline.deadline_at_ms - deadline.now_ms;
    if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
      throw invalidRequest();
    }
    const limits: ProviderHttpLimits = Object.freeze({
      connect_timeout_ms: Math.min(
        authority.profile.limits.connect_timeout_ms,
        remainingMs,
      ),
      first_byte_timeout_ms: Math.min(
        authority.profile.limits.first_byte_timeout_ms,
        remainingMs,
      ),
      idle_timeout_ms: Math.min(
        authority.profile.limits.idle_timeout_ms,
        remainingMs,
      ),
      total_timeout_ms: remainingMs,
    });
    const body = encodeProviderTextBody(chatCompletionBody({
      contract: "token-plan",
      modelId: authority.model.model_id,
      prompt: authority.request.prompt,
      ...(imageUrls === undefined ? {} : { imageUrls }),
      json: authority.request.response_format === "json",
      reasoning: resolveTextExecutionReasoning(authority.profile, authority.model, authority.request).parameters,
      maxTokens: authority.request.max_output_tokens,
      stream: false,
      temperature: authority.request.temperature,
    }), imageUrls !== undefined);
    if (imageUrls !== undefined && body.byteLength > MAX_MULTIMODAL_GENERATION_BODY_BYTES) {
      throw new TextGenerationImagesUnavailableError();
    }
    const request: CanonicalProviderHttpRequest = {
      body,
      credential: Object.freeze({
        credential_ref: authority.profile.credential_ref!,
        placements: Object.freeze([{ kind: "bearer" as const }]),
        purpose: Object.freeze({
          authorization: "bearer" as const,
          kind: "provider-http" as const,
          profile_id: authority.profile.profile_id,
          provider_id: authority.profile.provider_id,
        }),
      }),
      headers: Object.freeze({
        accept: "application/json",
        "content-type": "application/json",
      }),
      limits,
      method: "POST",
      operation: "non-idempotent-submit",
      proxy: null,
      redirectPolicy: "reject",
      target: composeProviderRequestTarget(
        TOKEN_PLAN_ORIGIN,
        TOKEN_PLAN_CHAT_BASE_PATH,
        "/chat/completions",
      ),
    };
    return Object.freeze(request);
  } catch (error) {
    if (error instanceof TextGenerationImagesUnavailableError) throw error;
    throw invalidRequest();
  }
}

function snapshotDeadline(value: TokenPlanRequestDeadline): TokenPlanRequestDeadline {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Reflect.ownKeys(value).length !== 2 ||
    !Number.isSafeInteger(value.deadline_at_ms) ||
    !Number.isSafeInteger(value.now_ms)
  ) {
    throw invalidRequest();
  }
  return Object.freeze({
    deadline_at_ms: value.deadline_at_ms,
    now_ms: value.now_ms,
  });
}

function invalidRequest(): TypeError {
  return new TypeError("Token Plan Text request is invalid");
}

/** Token Plan exposes the same bounded chat probe independently of catalog modality hints. */
export function buildTokenPlanJsonObjectProbeRequest(profileValue: SafeProviderProfileV4, modelId: string, challenge: string | { readonly imageUrl: string }, deadlineValue: TokenPlanRequestDeadline, executionConfig?: TextExecutionConfigV1): ProviderHttpRequestInput {
  const profile = assertTokenPlanProfile(profileValue);
  const models = profile.models.filter((model) => model.model_id === modelId);
  const model = models[0];
  if (
    profile.credential_ref === undefined ||
    models.length !== 1 || model === undefined ||
    !model.verified || model.catalog_status === "pending" ||
    model.provider_id !== profile.provider_id ||
    model.adapter.id !== profile.adapter.id ||
    model.adapter.version !== profile.adapter.version
  ) throw invalidRequest();
  const deadline = snapshotDeadline(deadlineValue);
  const remaining = deadline.deadline_at_ms - deadline.now_ms;
  if (remaining <= 0) throw invalidRequest();
  const reasoning = resolveTextReasoning(model, executionConfig?.reasoning, "chat-completions", "json", executionConfig?.max_output_tokens ?? 32768, profile).parameters;
  return Object.freeze({
    body: typeof challenge === "string"
      ? jsonObjectProbeBody(modelId, challenge, "token-plan", executionConfig, reasoning)
      : visionProbeBody(modelId, challenge.imageUrl, "token-plan", executionConfig, reasoning),
    credential: { credential_ref: profile.credential_ref, placements: [{ kind: "bearer" as const }], purpose: { authorization: "bearer" as const, kind: "provider-http" as const, profile_id: profile.profile_id, provider_id: profile.provider_id } },
    headers: { accept: "application/json", "content-type": "application/json" },
    limits: { connect_timeout_ms: Math.min(profile.limits.connect_timeout_ms, remaining), first_byte_timeout_ms: Math.min(profile.limits.first_byte_timeout_ms, remaining), idle_timeout_ms: Math.min(profile.limits.idle_timeout_ms, remaining), total_timeout_ms: remaining },
    method: "POST" as const, operation: "non-idempotent-submit" as const, proxy: null, redirectPolicy: "reject" as const,
    target: composeProviderRequestTarget(TOKEN_PLAN_ORIGIN, TOKEN_PLAN_CHAT_BASE_PATH, "/chat/completions"),
  });
}
