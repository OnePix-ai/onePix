import { z } from "zod";

import {
  providerBasePathSchema,
  providerIdSchema,
  providerTemplateIdSchema,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

const directBindingFieldNames = Object.freeze([
  "auth",
  "base_path",
  "credential_placement",
  "endpoint_policy",
  "formats",
  "kind",
  "provider_id",
  "redirect_policy",
  "request_codec",
  "response_codec",
  "stream",
  "synthesize_path",
  "template_id",
  "template_version",
  "voice_catalog",
] as const);

const canonicalOperationPathSchema = z.string().refine(
  isCanonicalOperationPath,
  "TTS operation path is invalid",
);
const ttsApiKeyHeaderNameSchema = z.enum([
  "api-key",
  "ocp-apim-subscription-key",
  "x-goog-api-key",
  "xi-api-key",
]);

export type DirectTtsCredentialPlacement =
  | Readonly<{ kind: "bearer" }>
  | Readonly<{
      kind: "header-api-key";
      name: z.infer<typeof ttsApiKeyHeaderNameSchema>;
    }>;

const directTtsCredentialPlacementSchema: z.ZodType<DirectTtsCredentialPlacement> =
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("bearer") }).strict(),
    z.object({
      kind: z.literal("header-api-key"),
      name: ttsApiKeyHeaderNameSchema,
    }).strict(),
  ]) as z.ZodType<DirectTtsCredentialPlacement>;

export interface DirectTtsProtocolBinding {
  readonly auth: "api-key" | "bearer" | "none";
  readonly base_path: string;
  readonly credential_placement: DirectTtsCredentialPlacement | null;
  readonly endpoint_policy: "fixed-https" | "resource-https" | "loopback";
  readonly formats: readonly ("mp3" | "wav")[];
  readonly kind: "direct-http";
  readonly provider_id: string;
  readonly redirect_policy: "reject";
  readonly request_codec:
    | "ssml"
    | "openai-speech"
    | "dashscope-token-plan-binary"
    | "dashscope-tts"
    | "gemini-tts"
    | "mimo-audio-chat"
    | "minimax-t2a"
    | "elevenlabs";
  readonly response_codec: "binary" | "json-base64" | "json-hex" | "audio-chat-json" | "json-audio-url";
  readonly stream: false;
  readonly synthesize_path: string;
  readonly template_id: string;
  readonly template_version: 1;
  readonly voice_catalog: "builtin" | "remote" | "validated-id";
}

export interface ExistingEdgeTtsBinding {
  readonly formats: readonly ["mp3", "wav"];
  readonly kind: "edge-existing";
  readonly provider_id: "edge-speech";
  readonly template_id: "edge-speech";
  readonly template_version: 1;
  readonly voice_catalog: "builtin";
}

export type TtsProviderBinding = DirectTtsProtocolBinding | ExistingEdgeTtsBinding;

const directTtsProtocolBindingObjectSchema = z.object({
  auth: z.enum(["api-key", "bearer", "none"]),
  base_path: providerBasePathSchema,
  credential_placement: directTtsCredentialPlacementSchema.nullable(),
  endpoint_policy: z.enum(["fixed-https", "resource-https", "loopback"]),
  formats: z.array(z.enum(["mp3", "wav"])).min(1).max(2),
  kind: z.literal("direct-http"),
  provider_id: providerIdSchema,
  redirect_policy: z.literal("reject"),
  request_codec: z.enum([
    "ssml",
    "openai-speech",
    "dashscope-token-plan-binary",
    "dashscope-tts",
    "gemini-tts",
    "mimo-audio-chat",
    "minimax-t2a",
    "elevenlabs",
  ]),
  response_codec: z.enum(["binary", "json-base64", "json-hex", "audio-chat-json", "json-audio-url"]),
  stream: z.literal(false),
  synthesize_path: canonicalOperationPathSchema,
  template_id: providerTemplateIdSchema,
  template_version: z.literal(1),
  voice_catalog: z.enum(["builtin", "remote", "validated-id"]),
}).strict().superRefine((binding, context) => {
  const dashScope = binding.provider_id === "dashscope" && binding.template_id === "dashscope-media";
  if (dashScope !== (binding.request_codec === "dashscope-tts") ||
      dashScope !== (binding.response_codec === "json-audio-url")) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "DashScope TTS requires its exact provider and codec pair",
      path: ["request_codec"],
    });
  }
  if (
    binding.template_id !== binding.provider_id &&
    !dashScope &&
    !(
      binding.provider_id === "aliyun-token-plan" &&
      binding.template_id === "aliyun-token-plan-personal" &&
      binding.request_codec === "dashscope-token-plan-binary"
    )
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Direct TTS template identity must match provider identity",
      path: ["template_id"],
    });
  }
  if (!placementMatchesAuth(binding.auth, binding.credential_placement)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Direct TTS credential placement does not match auth",
      path: ["credential_placement"],
    });
  }
  if (
    binding.request_codec === "dashscope-token-plan-binary" &&
    (
      binding.provider_id !== "aliyun-token-plan" ||
      binding.template_id !== "aliyun-token-plan-personal"
    )
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Token Plan TTS codec requires its exact provider identity",
      path: ["request_codec"],
    });
  }
  if (new Set(binding.formats).size !== binding.formats.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Direct TTS formats must be unique",
      path: ["formats"],
    });
  }
});

export const directTtsProtocolBindingSchema: z.ZodType<DirectTtsProtocolBinding> =
  z.preprocess(
    snapshotBindingInput,
    directTtsProtocolBindingObjectSchema.transform((binding) => deepFreeze(binding)),
  ) as z.ZodType<DirectTtsProtocolBinding>;

export function ttsBindingKey(templateId: string, templateVersion: number): string {
  const parsedId = providerTemplateIdSchema.safeParse(templateId);
  if (!parsedId.success || !Number.isSafeInteger(templateVersion) || templateVersion < 1) {
    throw new TypeError("TTS binding identity is invalid");
  }
  return `${parsedId.data}@${String(templateVersion)}`;
}

export function snapshotTtsBindingProfileIdentity(
  profile: Pick<SafeProviderProfileV4, "template_id" | "template_version">,
): Readonly<{ template_id: string; template_version: number }> {
  try {
    if (!isPlainRecord(profile)) throw invalidBinding();
    const keys = Reflect.ownKeys(profile);
    if (keys.some((key) => typeof key !== "string")) throw invalidBinding();
    const templateId = ownDataValue(profile, "template_id");
    const templateVersion = ownDataValue(profile, "template_version");
    if (typeof templateId !== "string" || typeof templateVersion !== "number") {
      throw invalidBinding();
    }
    return Object.freeze({ template_id: templateId, template_version: templateVersion });
  } catch {
    throw new TypeError("TTS profile binding identity is invalid");
  }
}

function snapshotBindingInput(value: unknown): unknown {
  try {
    if (!isPlainRecord(value)) throw invalidBinding();
    const keys = Reflect.ownKeys(value);
    if (
      keys.length !== directBindingFieldNames.length ||
      keys.some((key) =>
        typeof key !== "string" || !directBindingFieldNames.includes(
          key as (typeof directBindingFieldNames)[number],
        )
      )
    ) {
      throw invalidBinding();
    }
    const output: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const name of directBindingFieldNames) {
      const nested = ownDataValue(value, name);
      if (name === "credential_placement" && nested !== null) {
        output[name] = snapshotCredentialPlacement(nested);
      } else if (name === "formats") {
        output[name] = snapshotFormats(nested);
      } else {
        output[name] = nested;
      }
    }
    return output;
  } catch {
    return null;
  }
}

function snapshotCredentialPlacement(value: unknown): Record<string, unknown> {
  if (!isPlainRecord(value)) throw invalidBinding();
  const keys = Reflect.ownKeys(value);
  if (
    keys.length < 1 ||
    keys.length > 2 ||
    keys.some((key) => typeof key !== "string" || !["kind", "name"].includes(key))
  ) {
    throw invalidBinding();
  }
  const output: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys) output[key as string] = ownDataValue(value, key as string);
  return output;
}

function snapshotFormats(value: unknown): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw invalidBinding();
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  const length = lengthDescriptor !== undefined && "value" in lengthDescriptor
    ? lengthDescriptor.value
    : undefined;
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 1 || length > 2) {
    throw invalidBinding();
  }
  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== length + 1 ||
    !keys.includes("length") ||
    keys.some((key) =>
      typeof key !== "string" || (key !== "length" && !/^(?:0|1)$/u.test(key))
    )
  ) {
    throw invalidBinding();
  }
  return Array.from({ length }, (_, index) => ownDataValue(value, String(index)));
}

function ownDataValue(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
    throw invalidBinding();
  }
  return descriptor.value;
}

function isPlainRecord(value: unknown): value is object {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function placementMatchesAuth(
  auth: DirectTtsProtocolBinding["auth"],
  placement: DirectTtsCredentialPlacement | null,
): boolean {
  if (auth === "none") return placement === null;
  if (auth === "bearer") return placement?.kind === "bearer";
  return placement?.kind === "header-api-key";
}

function isCanonicalOperationPath(value: string): boolean {
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("//") ||
    value.endsWith("/") ||
    /[%\\?#\p{White_Space}\p{Cc}\p{Cf}]/u.test(value)
  ) {
    return false;
  }
  return /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/u.test(value) &&
    !value.split("/").some((segment) => segment === "." || segment === "..");
}

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function invalidBinding(): TypeError {
  return new TypeError("Direct TTS binding is invalid");
}
