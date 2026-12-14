import { z } from "zod";

import {
  providerBasePathSchema,
  providerTemplateIdSchema,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import {
  llmProviderCodecIds,
  type LlmProviderCodecId,
} from "./provider-codecs/contracts.js";

const requiredBindingFieldNames = Object.freeze([
  "auth",
  "base_path",
  "chat_path",
  "codec",
  "credential_placement",
  "endpoint_policy",
  "models_path",
  "provider_id",
  "stream",
  "template_id",
  "template_version",
] as const);
const optionalBindingFieldNames = Object.freeze([
  "redirect_policy",
] as const);

const canonicalOperationPathSchema = z.string().refine(
  isCanonicalOperationPath,
  "LLM operation path is invalid",
);
const providerIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const llmApiKeyHeaderNameSchema = z.enum([
  "api-key",
  "ocp-apim-subscription-key",
  "x-goog-api-key",
  "xi-api-key",
]);

export type LlmCredentialPlacement =
  | Readonly<{ kind: "bearer" }>
  | Readonly<{
      kind: "header-api-key";
      name: z.infer<typeof llmApiKeyHeaderNameSchema>;
    }>
  | Readonly<{ kind: "query-api-key"; name: "key" }>;

const llmCredentialPlacementSchema: z.ZodType<LlmCredentialPlacement> =
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("bearer") }).strict(),
    z.object({
      kind: z.literal("header-api-key"),
      name: llmApiKeyHeaderNameSchema,
    }).strict(),
    z.object({
      kind: z.literal("query-api-key"),
      name: z.literal("key"),
    }).strict(),
  ]) as z.ZodType<LlmCredentialPlacement>;

const llmProtocolBindingObjectSchema = z.object({
  auth: z.enum(["bearer", "api-key", "none", "optional-bearer"]),
  base_path: providerBasePathSchema,
  chat_path: canonicalOperationPathSchema,
  codec: z.enum(llmProviderCodecIds),
  credential_placement: llmCredentialPlacementSchema.nullable(),
  endpoint_policy: z.enum([
    "fixed-https",
    "resource-https",
    "https-or-loopback",
    "loopback",
  ]),
  models_path: canonicalOperationPathSchema.nullable(),
  provider_id: providerIdSchema,
  redirect_policy: z.literal("reject").optional(),
  stream: z.literal(false),
  template_id: providerTemplateIdSchema,
  template_version: z.literal(1),
}).strict().superRefine((binding, context) => {
  if (!placementMatchesAuth(binding.auth, binding.credential_placement)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "LLM credential placement does not match auth",
      path: ["credential_placement"],
    });
  }
  if (binding.template_id !== binding.provider_id) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Named LLM template identity must match provider identity",
      path: ["template_id"],
    });
  }
});

export interface LlmProtocolBinding {
  readonly auth: "bearer" | "api-key" | "none" | "optional-bearer";
  readonly base_path: string;
  readonly chat_path: string;
  readonly codec: LlmProviderCodecId;
  readonly credential_placement: LlmCredentialPlacement | null;
  readonly endpoint_policy:
    | "fixed-https"
    | "resource-https"
    | "https-or-loopback"
    | "loopback";
  readonly models_path: string | null;
  readonly provider_id: string;
  readonly redirect_policy?: "reject";
  readonly stream: false;
  readonly template_id: string;
  readonly template_version: 1;
}

export type LlmStreamingDialect = "openai-chat-completions-sse";

/** These bindings use the Chat Completions content-parts request format. */
export function supportsLlmImageInput(binding: Pick<LlmProtocolBinding, "codec">): boolean {
  return binding.codec === "openai-chat" || binding.codec === "azure-openai-v1" || binding.codec === "cloudflare-openai";
}

export function llmStreamingDialect(
  binding: Pick<LlmProtocolBinding, "codec">,
): LlmStreamingDialect | undefined {
  return binding.codec === "openai-chat" ? "openai-chat-completions-sse" : undefined;
}

export const llmProtocolBindingSchema: z.ZodType<LlmProtocolBinding> = z.preprocess(
  snapshotBindingInput,
  llmProtocolBindingObjectSchema.transform((binding) => deepFreeze(binding)),
) as z.ZodType<LlmProtocolBinding>;

export function llmBindingKey(templateId: string, templateVersion: number): string {
  const parsedId = providerTemplateIdSchema.safeParse(templateId);
  if (
    !parsedId.success ||
    !Number.isSafeInteger(templateVersion) ||
    templateVersion < 1
  ) {
    throw new TypeError("LLM binding identity is invalid");
  }
  return `${parsedId.data}@${String(templateVersion)}`;
}

export function snapshotLlmBindingProfileIdentity(
  profile: Pick<SafeProviderProfileV4, "template_id" | "template_version">,
): Readonly<{ template_id: string; template_version: number }> {
  try {
    if (profile === null || typeof profile !== "object") throw invalidProfile();
    const prototype = Object.getPrototypeOf(profile);
    if (prototype !== Object.prototype && prototype !== null) throw invalidProfile();
    Reflect.ownKeys(profile);
    const templateId = ownDataValue(profile, "template_id");
    const templateVersion = ownDataValue(profile, "template_version");
    if (typeof templateId !== "string" || typeof templateVersion !== "number") {
      throw invalidProfile();
    }
    return Object.freeze({ template_id: templateId, template_version: templateVersion });
  } catch {
    throw invalidProfile();
  }
}

function snapshotBindingInput(value: unknown): unknown {
  try {
    return snapshotBindingRecord(value);
  } catch {
    return null;
  }
}

function snapshotBindingRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("LLM binding is invalid");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("LLM binding is invalid");
  }
  const keys = Reflect.ownKeys(value);
  const allowedNames = [
    ...requiredBindingFieldNames,
    ...optionalBindingFieldNames,
  ];
  if (
    keys.length < requiredBindingFieldNames.length ||
    keys.length > allowedNames.length ||
    keys.some((key) =>
      typeof key !== "string" || !allowedNames.some((name) => name === key)
    ) ||
    requiredBindingFieldNames.some((name) => !keys.includes(name))
  ) {
    throw new TypeError("LLM binding is invalid");
  }
  if (
    keys.includes("redirect_policy") &&
    ownDataValue(value, "redirect_policy") === undefined
  ) {
    throw new TypeError("LLM binding is invalid");
  }
  return snapshotExactRecord(value, keys as string[]);
}

function snapshotExactRecord(
  value: unknown,
  expectedNames: readonly string[],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("LLM binding is invalid");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("LLM binding is invalid");
  }
  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== expectedNames.length ||
    keys.some((key) => typeof key !== "string" || !expectedNames.includes(key))
  ) {
    throw new TypeError("LLM binding is invalid");
  }
  const output: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const name of expectedNames) {
    const nested = ownDataValue(value, name);
    output[name] = name === "credential_placement" && nested !== null
      ? snapshotPlacement(nested)
      : nested;
  }
  return output;
}

function snapshotPlacement(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("LLM credential placement is invalid");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("LLM credential placement is invalid");
  }
  const keys = Reflect.ownKeys(value);
  if (
    keys.length < 1 ||
    keys.length > 2 ||
    keys.some((key) =>
      typeof key !== "string" || !["kind", "name"].includes(key)
    )
  ) {
    throw new TypeError("LLM credential placement is invalid");
  }
  const output: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    output[key as string] = ownDataValue(value, key as string);
  }
  return output;
}

function ownDataValue(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    !descriptor.enumerable
  ) {
    throw new TypeError("LLM binding is invalid");
  }
  return descriptor.value;
}

function placementMatchesAuth(
  auth: LlmProtocolBinding["auth"],
  placement: LlmCredentialPlacement | null,
): boolean {
  switch (auth) {
    case "none":
      return placement === null;
    case "bearer":
    case "optional-bearer":
      return placement?.kind === "bearer";
    case "api-key":
      return placement?.kind === "header-api-key" || placement?.kind === "query-api-key";
  }
}

function isCanonicalOperationPath(value: string): boolean {
  if (value === "/") return true;
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("//") ||
    value.endsWith("/") ||
    /[%\\?#\p{White_Space}\p{Cc}\p{Cf}]/u.test(value) ||
    !/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/u.test(value)
  ) {
    return false;
  }
  return !value.split("/").some((segment) => segment === "." || segment === "..");
}

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object") {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function invalidProfile(): TypeError {
  return new TypeError("Unknown LLM binding identity");
}
