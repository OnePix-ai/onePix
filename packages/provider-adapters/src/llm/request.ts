import { isBailianChatOrigin, TextGenerationImagesUnavailableError, type TextExecutionConfigV1 } from "@onepix/model-ports";
import { encodeProviderTextBody, MAX_MULTIMODAL_GENERATION_BODY_BYTES } from "../http/text-request-body.js";
import { resolveTextReasoning } from "../capabilities/reasoning.js";
import { dashScopeChatContract, dashScopeChatTarget, hasBailianWorkspace, usesDashScopeChat } from "./bailian.js";
import { chatCompletionBody, usesOfficialOpenAiChat, type ChatContract } from "./chat-completion-body.js";
import { jsonObjectProbeBody, visionProbeBody } from "../capabilities/probe-contract.js";
import { resolveTextExecutionReasoning, textJsonExecutionAllowed } from "../capabilities/evidence.js";
import type {
  CredentialRequest,
  ModelDescriptor,
  SafeProviderProfileV4,
  TextGenerationRequest,
} from "@onepix/model-ports";

import { assertProfileMatchesTemplate } from "../catalog/profile-template.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import type {
  CanonicalProviderHttpRequest,
  ProviderHttpLimits,
  ProviderHttpRequestInput,
} from "../http/contracts.js";
import type { LlmProtocolBinding } from "./binding.js";
import { BAILIAN_CHAT_MODELS, llmProtocolBindingForProfile } from "./catalog.js";
import { openAiCompatibleLlmBinding } from "./openai-compatible-binding.js";
import { codecFor } from "./provider-codecs/index.js";
import {
  pinLlmBinding,
  pinLlmProfile,
  pinLlmTextRequest,
} from "./runtime-snapshot.js";

export interface LlmRequestDeadline {
  readonly deadline_at_ms: number;
  readonly now_ms: number;
}

interface LlmRequestAuthority {
  readonly binding: LlmProtocolBinding;
  readonly model: ModelDescriptor;
  readonly profile: SafeProviderProfileV4;
  readonly request: TextGenerationRequest;
}

/** Routing hint only. The full binding and evidence checks still run on each submission. */
export function canProposeFunction(profile: SafeProviderProfileV4, modelId: string): boolean {
  if (!profile.enabled || profile.endpoint.kind !== "https" ||
      !profile.models.some(model => model.model_id === modelId && model.capabilities.includes("text"))) return false;
  const defaultCompatiblePath = profile.template_id === "openai-compatible" && profile.config.base_path === undefined;
  if (usesOfficialOpenAiChat(profile) && (profile.config.base_path === "/v1" || defaultCompatiblePath) &&
      ["openai", "openai-compatible"].includes(profile.template_id)) {
    return /^gpt-(?:4(?:\.1(?:-mini|-nano)?|o(?:-mini)?|-turbo)|5(?:\.[1-5])?(?:-mini|-nano)?)(?:-\d{4}-\d\d-\d\d)?$/u.test(modelId);
  }
  return profile.template_id === "alibaba-qwen" && profile.config.base_path === "/compatible-mode/v1" &&
    isBailianChatOrigin(profile.endpoint.origin) && BAILIAN_CHAT_MODELS.includes(modelId) &&
    /^qwen(?:3(?:\.[5-8])?|4)?-(?:plus|max|flash)(?:-\d{4}(?:-\d\d-\d\d)?)?$/u.test(modelId);
}

function chatRoute(binding: LlmProtocolBinding, profile: SafeProviderProfileV4, model: ModelDescriptor, withImages: boolean):
  { contract: ChatContract; target: URL } {
  if (usesDashScopeChat(profile)) {
    const contract = dashScopeChatContract(model, withImages);
    return { contract, target: dashScopeChatTarget(profile, contract) };
  }
  const contract = usesOfficialOpenAiChat(profile) ? "openai"
    : profile.template_id === "alibaba-qwen" ? "bailian-openai" : "chat-completions";
  return { contract, target: codecFor(binding).chatTarget(profile) };
}

export function buildLlmChatRequest(
  bindingValue: LlmProtocolBinding,
  profileValue: SafeProviderProfileV4,
  requestValue: TextGenerationRequest,
  deadlineValue: LlmRequestDeadline,
): ProviderHttpRequestInput {
  return buildLlmChatRequestWithMode(
    bindingValue,
    profileValue,
    requestValue,
    deadlineValue,
    false,
  );
}

export function buildLlmChatStreamRequest(
  bindingValue: LlmProtocolBinding,
  profileValue: SafeProviderProfileV4,
  requestValue: TextGenerationRequest,
  deadlineValue: LlmRequestDeadline,
): ProviderHttpRequestInput {
  return buildLlmChatRequestWithMode(
    bindingValue,
    profileValue,
    requestValue,
    deadlineValue,
    true,
  );
}

/** The image URLs are prepared from verified local resources inside the adapter. */
export function buildLlmImageChatRequest(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
  request: TextGenerationRequest,
  deadline: LlmRequestDeadline,
  imageUrls: readonly string[],
): ProviderHttpRequestInput {
  return buildLlmChatRequestWithMode(binding, profile, request, deadline, false, imageUrls);
}

function buildLlmChatRequestWithMode(
  bindingValue: LlmProtocolBinding,
  profileValue: SafeProviderProfileV4,
  requestValue: TextGenerationRequest,
  deadlineValue: LlmRequestDeadline,
  stream: boolean,
  imageUrls?: readonly string[],
): ProviderHttpRequestInput {
  try {
    const authority = validateLlmRequestAuthority(
      bindingValue,
      profileValue,
      requestValue,
    );
    const deadline = snapshotDeadline(deadlineValue);
    const common = buildRequestCommon(authority.binding, authority.profile, deadline);
    const { model, profile, request } = authority;
    const { contract, target } = chatRoute(authority.binding, profile, model, imageUrls !== undefined);
    const native = usesDashScopeChat(profile);
    const proposal = request.function_proposal;
    if (proposal && (stream || native || imageUrls !== undefined)) throw invalidChatRequest();
    const envelope = chatCompletionBody({
      contract,
      modelId: model.model_id,
      prompt: request.prompt,
      ...(imageUrls === undefined ? {} : { imageUrls }),
      json: request.response_format === "json" && !proposal,
      stream,
      reasoning: resolveTextExecutionReasoning(profile, model, request).parameters,
      maxTokens: request.max_output_tokens,
      temperature: request.temperature,
    });
    const submitted = proposal ? {
      ...envelope,
      tools: [{ type: "function", function: proposal }],
      tool_choice: { type: "function", function: { name: proposal.name } },
      parallel_tool_calls: false,
    } : envelope;
    const body = encodeProviderTextBody(submitted, imageUrls !== undefined);
    if (imageUrls !== undefined && body.byteLength > MAX_MULTIMODAL_GENERATION_BODY_BYTES) {
      throw new TextGenerationImagesUnavailableError();
    }
    return Object.freeze({
      ...common,
      body,
      headers: Object.freeze({
        accept: stream ? "text/event-stream" : "application/json",
        "content-type": "application/json",
        ...(native && stream && { "x-dashscope-sse": "enable" }),
      }),
      method: "POST" as const,
      operation: "non-idempotent-submit" as const,
      ...(native || proposal || imageUrls !== undefined || authority.binding.redirect_policy === "reject"
        ? { redirectPolicy: "reject" as const }
        : {}),
      target,
    });
  } catch (error) {
    if (error instanceof TextGenerationImagesUnavailableError) throw error;
    throw invalidChatRequest();
  }
}

export function buildLlmModelsRequest(
  bindingValue: LlmProtocolBinding,
  profileValue: SafeProviderProfileV4,
  deadlineValue: LlmRequestDeadline,
): ProviderHttpRequestInput {
  try {
    const binding = pinLlmBinding(bindingValue);
    const profile = pinLlmProfile(profileValue);
    assertBindingMatchesProfile(binding, profile);
    const deadline = snapshotDeadline(deadlineValue);
    if (hasBailianWorkspace(profile)) {
      return Object.freeze({
        ...buildRequestCommon(binding, profile, deadline),
        headers: Object.freeze({ accept: "application/json" }),
        method: "GET" as const, operation: "read" as const, redirectPolicy: "reject" as const,
        origin: profile.endpoint.origin, path: "/api/v1/models", query: Object.freeze({ page_size: "1" }),
      });
    }
    if (binding.models_path === null) throw invalidChatRequest();
    return Object.freeze({
      ...buildRequestCommon(binding, profile, deadline),
      headers: Object.freeze({ accept: "application/json" }),
      method: "GET" as const,
      operation: "read" as const,
      ...(binding.redirect_policy === "reject"
        ? { redirectPolicy: "reject" as const }
        : {}),
      target: codecFor(binding).modelsTarget(profile),
    });
  } catch {
    throw invalidChatRequest();
  }
}

export function validateLlmRequestAuthority(
  bindingValue: LlmProtocolBinding,
  profileValue: SafeProviderProfileV4,
  requestValue: TextGenerationRequest,
): LlmRequestAuthority {
  const binding = pinLlmBinding(bindingValue);
  const profile = pinLlmProfile(profileValue);
  const request = pinLlmTextRequest(requestValue);
  assertBindingMatchesProfile(binding, profile);
  const matching = profile.models.filter(({ model_id }) =>
    model_id === request.selection.model_id
  );
  if (
    !profile.enabled ||
    request.selection.profile_id !== profile.profile_id ||
    request.selection.provider_id !== profile.provider_id ||
    matching.length !== 1
  ) {
    throw invalidChatRequest();
  }
  const model = matching[0]!;
  if (
    model.provider_id !== profile.provider_id ||
    model.adapter.id !== profile.adapter.id ||
    model.adapter.version !== profile.adapter.version ||
    !model.capabilities.includes("text") ||
    (request.function_proposal !== undefined &&
      (request.response_format !== "json" || !canProposeFunction(profile, model.model_id))) ||
    (request.response_format === "json" &&
      !textJsonExecutionAllowed(profile, model, request))
  ) {
    throw invalidChatRequest();
  }
  return Object.freeze({ binding, model, profile, request });
}

export function assertBindingMatchesProfile(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): void {
  assertBindingProfileAuthority(binding, profile);
  if (!authMatchesProfile(binding, profile)) throw invalidChatRequest();
}

export function assertBindingMatchesAdapterProfile(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): void {
  assertBindingProfileAuthority(binding, profile);
  if (
    !authMatchesProfile(binding, profile) &&
    !hasOnlyMissingRequiredCredential(binding, profile)
  ) {
    throw invalidChatRequest();
  }
}

function assertBindingProfileAuthority(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): void {
  if (binding.template_id !== "openai-compatible") {
    assertProfileMatchesTemplate(profile);
    if (
      canonicalProviderJson(llmProtocolBindingForProfile(profile)) !==
        canonicalProviderJson(binding)
    ) {
      throw invalidChatRequest();
    }
  } else if (
    canonicalProviderJson(openAiCompatibleLlmBinding) !==
      canonicalProviderJson(binding)
  ) {
    throw invalidChatRequest();
  }
  if (
    binding.stream !== false ||
    binding.template_id !== profile.template_id ||
    binding.template_version !== profile.template_version ||
    (binding.template_id !== "openai-compatible" &&
      binding.provider_id !== profile.provider_id) ||
    (profile.config.base_path !== binding.base_path && !usesDashScopeChat(profile)) ||
    !endpointMatchesPolicy(profile, binding.endpoint_policy)
  ) {
    throw invalidChatRequest();
  }
}

function buildRequestCommon(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
  deadline: LlmRequestDeadline,
): Pick<CanonicalProviderHttpRequest, "credential" | "limits" | "proxy"> {
  const remainingMs = deadline.deadline_at_ms - deadline.now_ms;
  if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
    throw invalidChatRequest();
  }
  const limits: ProviderHttpLimits = Object.freeze({
    connect_timeout_ms: Math.min(profile.limits.connect_timeout_ms, remainingMs),
    first_byte_timeout_ms: Math.min(profile.limits.first_byte_timeout_ms, remainingMs),
    idle_timeout_ms: Math.min(profile.limits.idle_timeout_ms, remainingMs),
    total_timeout_ms: remainingMs,
  });
  const credential = credentialFor(binding, profile);
  return Object.freeze({
    ...(credential === undefined ? {} : { credential }),
    limits,
    proxy: profile.endpoint.proxy,
  });
}

function credentialFor(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): CredentialRequest | undefined {
  if (binding.auth === "none") return undefined;
  if (profile.credential_ref === undefined) {
    if (binding.auth === "optional-bearer") return undefined;
    throw invalidChatRequest();
  }
  const placement = binding.credential_placement;
  if (placement === null) throw invalidChatRequest();
  return Object.freeze({
    credential_ref: profile.credential_ref,
    placements: Object.freeze([placement]),
    purpose: Object.freeze({
      authorization: binding.auth === "api-key" ? "api-key" as const : "bearer" as const,
      kind: "provider-http" as const,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    }),
  });
}

function authMatchesProfile(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): boolean {
  if (binding.auth === "none") {
    return binding.credential_placement === null &&
      profile.credential_kind === "none" &&
      profile.credential_ref === undefined &&
      profile.credential_required === undefined;
  }
  if (binding.credential_placement === null) return false;
  if (binding.auth === "api-key") {
    return profile.credential_kind === "api-key" &&
      profile.credential_ref !== undefined &&
      profile.credential_required === undefined &&
      binding.credential_placement.kind !== "bearer";
  }
  if (profile.credential_kind !== "bearer" || binding.credential_placement.kind !== "bearer") {
    return false;
  }
  if (binding.auth === "bearer") {
    return profile.credential_ref !== undefined && profile.credential_required === undefined;
  }
  return profile.credential_required === false;
}

function hasOnlyMissingRequiredCredential(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
): boolean {
  if (
    profile.credential_ref !== undefined ||
    binding.credential_placement === null
  ) {
    return false;
  }
  if (binding.auth === "bearer") {
    return profile.credential_kind === "bearer" &&
      binding.credential_placement.kind === "bearer" &&
      (profile.credential_required === undefined ||
        profile.credential_required === false);
  }
  if (binding.auth === "api-key") {
    return profile.credential_kind === "api-key" &&
      binding.credential_placement.kind !== "bearer" &&
      profile.credential_required === undefined;
  }
  return false;
}

function endpointMatchesPolicy(
  profile: SafeProviderProfileV4,
  policy: LlmProtocolBinding["endpoint_policy"],
): boolean {
  if (policy === "loopback") return profile.endpoint.kind === "local-http";
  if (policy === "https-or-loopback") {
    return profile.endpoint.kind === "https" || profile.endpoint.kind === "local-http";
  }
  return profile.endpoint.kind === "https";
}

function snapshotDeadline(value: LlmRequestDeadline): LlmRequestDeadline {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw invalidChatRequest();
  }
  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== 2 ||
    !keys.includes("deadline_at_ms") ||
    !keys.includes("now_ms")
  ) {
    throw invalidChatRequest();
  }
  const deadlineAtMs = ownEnumerableData(value, "deadline_at_ms");
  const nowMs = ownEnumerableData(value, "now_ms");
  if (
    typeof deadlineAtMs !== "number" ||
    typeof nowMs !== "number" ||
    !Number.isSafeInteger(deadlineAtMs) ||
    !Number.isSafeInteger(nowMs)
  ) {
    throw invalidChatRequest();
  }
  return Object.freeze({
    deadline_at_ms: deadlineAtMs,
    now_ms: nowMs,
  });
}

function ownEnumerableData(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    !descriptor.enumerable
  ) {
    throw invalidChatRequest();
  }
  return descriptor.value;
}

function invalidChatRequest(): TypeError {
  return new TypeError("LLM chat request configuration is invalid");
}

/** Internal fixed probe bypasses only evidence admission, preserving native route/auth policy. */
export function buildLlmJsonObjectProbeRequest(bindingValue: LlmProtocolBinding, profileValue: SafeProviderProfileV4, modelId: string, challenge: string | { imageUrl: string }, deadlineValue: LlmRequestDeadline, executionConfig?: TextExecutionConfigV1): ProviderHttpRequestInput {
  const binding = pinLlmBinding(bindingValue);
  const profile = pinLlmProfile(profileValue);
  assertBindingMatchesProfile(binding, profile);
  const models = profile.models.filter((model) => model.model_id === modelId);
  const model = models[0];
  if (!model || models.length !== 1 || model.provider_id !== profile.provider_id || model.adapter.id !== profile.adapter.id || model.adapter.version !== profile.adapter.version) throw invalidChatRequest();
  const reasoning = resolveTextReasoning(model, executionConfig?.reasoning, "chat-completions", "json", executionConfig?.max_output_tokens ?? 32768, profile);
  const { contract, target } = chatRoute(binding, profile, model, typeof challenge !== "string");
  return Object.freeze({
    ...buildRequestCommon(binding, profile, snapshotDeadline(deadlineValue)),
    body: typeof challenge === "string"
      ? jsonObjectProbeBody(modelId, challenge, contract, executionConfig, reasoning.parameters)
      : visionProbeBody(modelId, challenge.imageUrl, contract, executionConfig, reasoning.parameters),
    headers: Object.freeze({ accept: "application/json", "content-type": "application/json" }),
    method: "POST" as const, operation: "non-idempotent-submit" as const, redirectPolicy: "reject" as const,
    target,
  });
}
