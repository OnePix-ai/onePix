import { createHash } from "node:crypto";

import { contractVersionSchema } from "@onepix/domain";
import {
  adapterIdentitySchema,
  type AdapterIdentity,
} from "@onepix/model-ports";
import { z } from "zod";

import { canonicalProviderJson } from "../core/canonical-json.js";

export const directMediaInputRoleSchema = z.enum([
  "reference_image",
  "first_frame",
  "last_frame",
  "first_clip",
  "reference_video",
  "reference_audio",
  "driving_audio",
]);
export type DirectMediaInputRole = z.infer<typeof directMediaInputRoleSchema>;

export const directMediaOperationSchema = z.enum([
  "dashscope-vision",
  "dashscope-image",
  "dashscope-video",
  "openai-image",
  "ark-image",
  "ark-video",
  "kling-text-video",
  "kling-image-video",
]);
export type DirectMediaOperation = z.infer<typeof directMediaOperationSchema>;

export const directMediaOutputPolicyIdSchema = z.enum([
  "none",
  "base64-only",
  "same-origin",
  "dashscope-managed",
  "ark-managed",
  "kling-managed",
]);
export type DirectMediaOutputPolicyId = z.infer<typeof directMediaOutputPolicyIdSchema>;

export const directMediaCapabilitySchema = z.enum(["vision", "image", "video"]);
export type DirectMediaCapability = z.infer<typeof directMediaCapabilitySchema>;

export const directMediaSubmissionSchema = z.enum([
  "synchronous",
  "async-task",
  "async-external-id",
]);
export type DirectMediaSubmission = z.infer<typeof directMediaSubmissionSchema>;

export interface DirectMediaProtocolBindingBody {
  readonly adapter: AdapterIdentity;
  readonly capability: DirectMediaCapability;
  readonly input_roles: readonly DirectMediaInputRole[];
  readonly model_id: string;
  readonly model_version: string;
  readonly operation: DirectMediaOperation;
  readonly output_policy: DirectMediaOutputPolicyId;
  readonly protocol: string;
  readonly provider_id: string;
  readonly submission: DirectMediaSubmission;
  readonly supports_cancel: boolean;
  readonly version: string;
}

export interface DirectMediaProtocolBinding extends DirectMediaProtocolBindingBody {
  readonly digest: string;
}

const identifierSchema = z.string().min(1).max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
const providerIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const modelVersionSchema = z.string().min(1).max(128);

export const directMediaProtocolBindingBodySchema = z.object({
  adapter: adapterIdentitySchema,
  capability: directMediaCapabilitySchema,
  input_roles: z.array(directMediaInputRoleSchema).max(16),
  model_id: identifierSchema,
  model_version: modelVersionSchema,
  operation: directMediaOperationSchema,
  output_policy: directMediaOutputPolicyIdSchema,
  protocol: identifierSchema,
  provider_id: providerIdSchema,
  submission: directMediaSubmissionSchema,
  supports_cancel: z.boolean(),
  version: contractVersionSchema,
}).strict().superRefine((value, context) => {
  if (new Set(value.input_roles).size !== value.input_roles.length) {
    context.addIssue({
      code: "custom",
      message: "Direct media input roles must be unique",
      path: ["input_roles"],
    });
  }
  if (!operationSupportsCapability(value.operation, value.capability)) {
    context.addIssue({
      code: "custom",
      message: "Direct media operation does not support the capability",
      path: ["operation"],
    });
  }
  if (value.submission === "synchronous" && value.supports_cancel) {
    context.addIssue({
      code: "custom",
      message: "Synchronous direct media protocols cannot support cancellation",
      path: ["supports_cancel"],
    });
  }
});

const rawDirectMediaProtocolBindingSchema = z.object({
  adapter: adapterIdentitySchema,
  capability: directMediaCapabilitySchema,
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
  input_roles: z.array(directMediaInputRoleSchema).max(16),
  model_id: identifierSchema,
  model_version: modelVersionSchema,
  operation: directMediaOperationSchema,
  output_policy: directMediaOutputPolicyIdSchema,
  protocol: identifierSchema,
  provider_id: providerIdSchema,
  submission: directMediaSubmissionSchema,
  supports_cancel: z.boolean(),
  version: contractVersionSchema,
}).strict().superRefine((value, context) => {
  const { digest, ...body } = value;
  const parsedBody = directMediaProtocolBindingBodySchema.safeParse(body);
  if (!parsedBody.success) {
    context.addIssue({
      code: "custom",
      message: "Direct media protocol binding body is invalid",
    });
    return;
  }
  if (digest !== digestBody(parsedBody.data)) {
    context.addIssue({
      code: "custom",
      message: "Direct media protocol binding digest mismatch",
      path: ["digest"],
    });
  }
});

export const directMediaProtocolBindingSchema = rawDirectMediaProtocolBindingSchema
  .transform((value) => freezeValue(value) as DirectMediaProtocolBinding);

export function createDirectMediaProtocolBinding(
  value: DirectMediaProtocolBindingBody,
): DirectMediaProtocolBinding {
  const body = directMediaProtocolBindingBodySchema.parse(value);
  return directMediaProtocolBindingSchema.parse({
    ...body,
    digest: digestBody(body),
  });
}

export function verifyDirectMediaProtocolBinding(value: unknown): DirectMediaProtocolBinding {
  return directMediaProtocolBindingSchema.parse(value);
}

export function directMediaProtocolBindingDigest(
  value: DirectMediaProtocolBindingBody,
): string {
  return digestBody(directMediaProtocolBindingBodySchema.parse(value));
}

function digestBody(value: z.infer<typeof directMediaProtocolBindingBodySchema>): string {
  return createHash("sha256")
    .update("onepix-direct-media-protocol-binding-v1\0", "utf8")
    .update(canonicalProviderJson(value), "utf8")
    .digest("hex");
}

function operationSupportsCapability(
  operation: DirectMediaOperation,
  capability: DirectMediaCapability,
): boolean {
  switch (operation) {
    case "dashscope-vision":
      return capability === "vision";
    case "dashscope-image":
    case "openai-image":
    case "ark-image":
      return capability === "image";
    case "dashscope-video":
    case "ark-video":
    case "kling-text-video":
    case "kling-image-video":
      return capability === "video";
  }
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
