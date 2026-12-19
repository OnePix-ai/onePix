import type {
  CredentialRequest,
  ModelDescriptor,
  SafeProviderProfileV4,
  SpeechSynthesisRequest,
} from "@onepix/model-ports";

import { assertProfileMatchesTemplate } from "../catalog/profile-template.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { acceptsDashScopeVoice } from "../dashscope/speech.js";
import type {
  CanonicalProviderHttpRequest,
  ProviderHttpLimits,
  ProviderHttpRequestInput,
} from "../http/contracts.js";
import {
  composeProviderRequestTarget,
  composeProviderResourceActionTarget,
} from "../http/request-target.js";
import { composeLocalProviderRequestTarget } from
  "../internal/provider-local-http-authority.js";
import type { DirectTtsProtocolBinding } from "./binding.js";
import { directTtsProtocolBindingForProfile } from "./catalog.js";
import {
  buildAzureSpeechSsml,
  buildDashScopeTokenPlanTtsPayload,
  buildOpenAiSpeechPayload,
} from "./provider-codecs/index.js";
import {
  pinTtsBinding,
  pinTtsModel,
  pinTtsProfile,
  pinTtsRequest,
} from "./runtime-snapshot.js";

const MAX_TTS_REQUEST_BYTES = 1_024 * 1_024;

export interface TtsRequestDeadline {
  readonly deadline_at_ms: number;
  readonly now_ms: number;
}

interface TtsRequestAuthority {
  readonly binding: DirectTtsProtocolBinding;
  readonly model: ModelDescriptor;
  readonly profile: SafeProviderProfileV4;
  readonly request: SpeechSynthesisRequest;
}

export function buildTtsRequest(
  bindingValue: DirectTtsProtocolBinding,
  profileValue: SafeProviderProfileV4,
  requestValue: SpeechSynthesisRequest,
  deadlineValue: TtsRequestDeadline,
  modelValue?: ModelDescriptor,
): ProviderHttpRequestInput {
  try {
    const authority = validateTtsRequestAuthority(
      bindingValue,
      profileValue,
      requestValue,
      modelValue,
    );
    const deadline = snapshotDeadline(deadlineValue);
    const body = buildRequestBody(authority);
    const headers = requestHeaders(authority);
    return Object.freeze({
      ...buildRequestCommon(authority.binding, authority.profile, deadline),
      body,
      headers,
      method: "POST" as const,
      operation: "non-idempotent-submit" as const,
      redirectPolicy: "reject" as const,
      target: requestTarget(authority),
    });
  } catch {
    throw invalidTtsRequest();
  }
}

export function buildTtsVoiceCatalogRequest(
  bindingValue: DirectTtsProtocolBinding,
  profileValue: SafeProviderProfileV4,
  deadlineValue: TtsRequestDeadline,
): ProviderHttpRequestInput {
  try {
    const binding = pinTtsBinding(bindingValue);
    const profile = assertProfileMatchesTemplate(pinTtsProfile(profileValue));
    const deadline = snapshotDeadline(deadlineValue);
    const catalogBinding = directTtsProtocolBindingForProfile(profile);
    if (
      canonicalProviderJson(catalogBinding) !== canonicalProviderJson(binding) ||
      binding.template_id !== profile.template_id ||
      binding.template_version !== profile.template_version ||
      binding.provider_id !== profile.provider_id ||
      binding.voice_catalog !== "remote" ||
      profile.adapter.id !== "direct-tts" ||
      profile.adapter.version !== "1.0.0" ||
      !profile.enabled ||
      !endpointMatchesPolicy(profile, binding.endpoint_policy) ||
      !authMatchesProfile(binding, profile)
    ) {
      throw invalidTtsRequest();
    }
    const common = buildRequestCommon(binding, profile, deadline);
    if (binding.provider_id === "azure-ai-speech") {
      return Object.freeze({
        ...common,
        headers: Object.freeze({ accept: "application/json" }),
        method: "GET" as const,
        operation: "read" as const,
        redirectPolicy: "reject" as const,
        target: composeProviderRequestTarget(
          profile.endpoint.origin,
          "",
          "/cognitiveservices/voices/list",
        ),
      });
    }
    if (binding.provider_id === "elevenlabs") {
      return Object.freeze({
        ...common,
        headers: Object.freeze({ accept: "application/json" }),
        method: "GET" as const,
        operation: "read" as const,
        redirectPolicy: "reject" as const,
        target: composeProviderRequestTarget(
          profile.endpoint.origin,
          binding.base_path,
          "/voices",
        ),
      });
    }
    if (binding.provider_id === "minimax-tts") {
      return Object.freeze({
        ...common,
        body: jsonBody({ voice_type: "all" }),
        headers: Object.freeze({
          accept: "application/json",
          "content-type": "application/json",
        }),
        method: "POST" as const,
        operation: "read" as const,
        redirectPolicy: "reject" as const,
        target: composeProviderRequestTarget(
          profile.endpoint.origin,
          binding.base_path,
          "/get_voice",
        ),
      });
    }
    throw invalidTtsRequest();
  } catch {
    throw invalidTtsRequest();
  }
}

export function validateTtsRequestAuthority(
  bindingValue: DirectTtsProtocolBinding,
  profileValue: SafeProviderProfileV4,
  requestValue: SpeechSynthesisRequest,
  modelValue?: ModelDescriptor,
): TtsRequestAuthority {
  const binding = pinTtsBinding(bindingValue);
  const profile = assertProfileMatchesTemplate(pinTtsProfile(profileValue));
  const request = pinTtsRequest(requestValue);
  const catalogBinding = directTtsProtocolBindingForProfile(profile);
  if (
    canonicalProviderJson(catalogBinding) !== canonicalProviderJson(binding) ||
    binding.template_id !== profile.template_id ||
    binding.template_version !== profile.template_version ||
    binding.provider_id !== profile.provider_id ||
    !adapterMatchesBinding(profile, binding) ||
    !profile.enabled ||
    request.reference_audio !== undefined ||
    !binding.formats.includes(request.format) ||
    !endpointMatchesPolicy(profile, binding.endpoint_policy) ||
    !authMatchesProfile(binding, profile)
  ) {
    throw invalidTtsRequest();
  }
  const matching = profile.models.filter((model) =>
    model.provider_id === profile.provider_id &&
    model.adapter.id === profile.adapter.id &&
    model.adapter.version === profile.adapter.version &&
    model.capabilities.includes("speech") &&
    model.input_modalities.includes("text") &&
    model.output_modalities.includes("audio")
  );
  const model = modelValue === undefined
    ? matching.length === 1
      ? matching[0]
      : undefined
    : pinTtsModel(modelValue);
  if (
    model === undefined ||
    !model.verified ||
    matching.filter((candidate) =>
      canonicalProviderJson(candidate) === canonicalProviderJson(model)
    ).length !== 1
  ) throw invalidTtsRequest();
  if (binding.request_codec === "dashscope-tts" && !acceptsDashScopeVoice(profile, model, request.voice)) {
    throw invalidTtsRequest();
  }
  if (
    (binding.request_codec === "gemini-tts" || binding.request_codec === "mimo-audio-chat") &&
    request.speed !== 1
  ) {
    throw invalidTtsRequest();
  }
  if (
    binding.request_codec === "elevenlabs" &&
    (request.speed < 0.7 || request.speed > 1.2)
  ) {
    throw invalidTtsRequest();
  }
  return Object.freeze({ binding, model, profile, request });
}

function requestTarget(authority: TtsRequestAuthority): URL {
  const { binding, profile, request } = authority;
  if (profile.endpoint.kind === "local-http") {
    return composeLocalProviderRequestTarget(
      profile.endpoint.origin,
      binding.base_path,
      binding.synthesize_path,
      "POST",
      "non-idempotent-submit",
      { kind: "none" },
    );
  }
  if (binding.request_codec === "elevenlabs") {
    return composeProviderResourceActionTarget(
      profile.endpoint.origin,
      binding.base_path,
      binding.synthesize_path,
      request.voice,
    );
  }
  if (binding.request_codec === "gemini-tts") {
    return composeProviderRequestTarget(
      profile.endpoint.origin,
      binding.base_path,
      binding.synthesize_path,
    );
  }
  return composeProviderRequestTarget(
    profile.endpoint.origin,
    binding.base_path,
    binding.synthesize_path,
  );
}

function buildRequestBody(authority: TtsRequestAuthority): Uint8Array {
  const { binding, model, request } = authority;
  if (binding.request_codec === "ssml") {
    return boundedBody(buildAzureSpeechSsml(request));
  }
  switch (binding.request_codec) {
    case "openai-speech":
      return jsonBody(buildOpenAiSpeechPayload(model.model_id, request));
    case "dashscope-token-plan-binary":
      return jsonBody(buildDashScopeTokenPlanTtsPayload(model, request));
    case "dashscope-tts":
      // The media retriever validates MP3. The finalizer handles WAV requests.
      return jsonBody({
        model: model.model_id,
        input: {
          text: request.text,
          voice: request.voice,
          format: "mp3",
          sample_rate: 24_000,
          rate: request.speed,
        },
      });
    case "gemini-tts":
      return jsonBody({
        generation_config: {
          speech_config: [{ voice: request.voice }],
        },
        input: request.text,
        model: model.model_id,
        response_format: { type: "audio" },
      });
    case "mimo-audio-chat":
      return jsonBody({
        audio: { format: request.format, voice: request.voice },
        messages: [{ content: request.text, role: "assistant" }],
        model: model.model_id,
        stream: false,
      });
    case "minimax-t2a":
      return jsonBody({
        audio_setting: {
          bitrate: 128_000,
          channel: 1,
          format: request.format,
          sample_rate: 32_000,
        },
        model: model.model_id,
        output_format: "hex",
        stream: false,
        text: request.text,
        voice_setting: {
          pitch: 0,
          speed: request.speed,
          vol: 1,
          voice_id: request.voice,
        },
      });
    case "elevenlabs":
      return jsonBody({
        model_id: model.model_id,
        text: request.text,
        voice_settings: { speed: request.speed },
      });
  }
}

function requestHeaders(authority: TtsRequestAuthority): Readonly<Record<string, string>> {
  if (authority.binding.request_codec === "ssml") {
    const outputFormat = authority.request.format === "wav"
      ? "riff-24khz-16bit-mono-pcm"
      : "audio-24khz-48kbitrate-mono-mp3";
    return Object.freeze({
      accept: authority.request.format === "wav" ? "audio/wav" : "audio/mpeg",
      "content-type": "application/ssml+xml",
      "x-microsoft-outputformat": outputFormat,
    });
  }
  const accept = authority.binding.response_codec === "binary"
    ? "audio/mpeg"
    : "application/json";
  return Object.freeze({ accept, "content-type": "application/json" });
}

function buildRequestCommon(
  binding: DirectTtsProtocolBinding,
  profile: SafeProviderProfileV4,
  deadline: TtsRequestDeadline,
): Pick<CanonicalProviderHttpRequest, "credential" | "limits" | "proxy"> {
  const remainingMs = deadline.deadline_at_ms - deadline.now_ms;
  if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) throw invalidTtsRequest();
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
  binding: DirectTtsProtocolBinding,
  profile: SafeProviderProfileV4,
): CredentialRequest | undefined {
  if (binding.auth === "none") return undefined;
  if (profile.credential_ref === undefined || binding.credential_placement === null) {
    throw invalidTtsRequest();
  }
  return Object.freeze({
    credential_ref: profile.credential_ref,
    placements: Object.freeze([binding.credential_placement]),
    purpose: Object.freeze({
      authorization: binding.auth === "api-key" ? "api-key" as const : "bearer" as const,
      kind: "provider-http" as const,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    }),
  });
}

function authMatchesProfile(
  binding: DirectTtsProtocolBinding,
  profile: SafeProviderProfileV4,
): boolean {
  if (binding.auth === "none") {
    return binding.credential_placement === null &&
      profile.credential_kind === "none" &&
      profile.credential_ref === undefined;
  }
  if (binding.credential_placement === null || profile.credential_ref === undefined) return false;
  if (binding.auth === "bearer") {
    return profile.credential_kind === "bearer" &&
      binding.credential_placement.kind === "bearer";
  }
  return profile.credential_kind === "api-key" &&
    binding.credential_placement.kind === "header-api-key";
}

function endpointMatchesPolicy(
  profile: SafeProviderProfileV4,
  policy: DirectTtsProtocolBinding["endpoint_policy"],
): boolean {
  return policy === "loopback"
    ? profile.endpoint.kind === "local-http"
    : profile.endpoint.kind === "https";
}

function adapterMatchesBinding(
  profile: SafeProviderProfileV4,
  binding: DirectTtsProtocolBinding,
): boolean {
  if (binding.request_codec === "dashscope-tts") {
    return profile.adapter.id === "dashscope-media" && profile.adapter.version === "1.0.0" &&
      profile.provider_id === "dashscope" && profile.template_id === "dashscope-media";
  }
  if (binding.request_codec === "dashscope-token-plan-binary") {
    return profile.adapter.id === "aliyun-token-plan" &&
      profile.adapter.version === "1.0.0" &&
      profile.provider_id === "aliyun-token-plan" &&
      profile.template_id === "aliyun-token-plan-personal" &&
      profile.endpoint.kind === "https" &&
      profile.endpoint.origin ===
        "https://token-plan.cn-beijing.maas.aliyuncs.com" &&
      Reflect.ownKeys(profile.config).length === 0;
  }
  return profile.adapter.id === "direct-tts" &&
    profile.adapter.version === "1.0.0" &&
    profile.config.base_path === binding.base_path;
}

function snapshotDeadline(value: TtsRequestDeadline): TtsRequestDeadline {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw invalidTtsRequest();
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || !keys.includes("deadline_at_ms") || !keys.includes("now_ms")) {
    throw invalidTtsRequest();
  }
  const deadlineAtMs = ownEnumerableData(value, "deadline_at_ms");
  const nowMs = ownEnumerableData(value, "now_ms");
  if (
    typeof deadlineAtMs !== "number" ||
    typeof nowMs !== "number" ||
    !Number.isSafeInteger(deadlineAtMs) ||
    !Number.isSafeInteger(nowMs)
  ) {
    throw invalidTtsRequest();
  }
  return Object.freeze({ deadline_at_ms: deadlineAtMs, now_ms: nowMs });
}

function ownEnumerableData(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
    throw invalidTtsRequest();
  }
  return descriptor.value;
}

function jsonBody(value: unknown): Uint8Array {
  return boundedBody(new TextEncoder().encode(JSON.stringify(value)));
}

function boundedBody(body: Uint8Array): Uint8Array {
  if (body.byteLength < 1 || body.byteLength > MAX_TTS_REQUEST_BYTES) {
    body.fill(0);
    throw invalidTtsRequest();
  }
  return body;
}

function invalidTtsRequest(): TypeError {
  return new TypeError("Direct TTS request configuration is invalid");
}
