import { createHash } from "node:crypto";

import { contractVersionSchema } from "@onepix/domain";
import {
  adapterIdentitySchema,
  modelIdSchema,
  type AdapterIdentity,
} from "@onepix/model-ports";
import type { ProviderFailure } from "@onepix/model-ports";
import { z } from "zod";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type { ProviderFailureContext } from "../core/failure.js";
import type { ProviderRetryPolicy } from "../core/operation.js";
import type { DirectMediaMaterializedResult } from "./materialization.js";
import type {
  DirectMediaTaskBindInput,
  DirectMediaTaskBindingStore,
  DirectMediaTaskRecovery,
  DirectMediaTaskTerminalObservation,
  DirectMediaTaskSubmissionInput,
} from "./task-bindings.js";

export interface AsyncDirectMediaAcceptedTask {
  readonly external_task_ref: string;
}

export type AsyncDirectMediaPollResult<Result> =
  | {
      readonly kind: "pending";
      readonly status: "queued" | "running";
    }
  | {
      readonly kind: "succeeded";
      readonly result: Result;
    }
  | {
      readonly failure: ProviderFailure;
      readonly kind: "failed";
    };

export interface AsyncDirectMediaProtocol<Result> {
  submit(signal: AbortSignal): Promise<AsyncDirectMediaAcceptedTask>;
  poll(
    externalTaskRef: string,
    signal: AbortSignal,
  ): Promise<AsyncDirectMediaPollResult<Result>>;
  cancel?(
    externalTaskRef: string,
    signal: AbortSignal,
  ): Promise<"cancelled" | "unsafe">;
  reconcile?(signal: AbortSignal): Promise<AsyncDirectMediaAcceptedTask | "unknown">;
}

export type AsyncDirectMediaExecution =
  | {
      /** Called only after the provider has accepted and returned an external task reference. */
      readonly bind_input: (accepted: AsyncDirectMediaAcceptedTask) => DirectMediaTaskBindInput;
      readonly reservation_input?: DirectMediaTaskSubmissionInput;
      readonly kind: "new";
    }
  | {
      /** An already persisted binding; recovery never invokes `submit`. */
      readonly kind: "recovery";
      readonly recovery: DirectMediaTaskRecovery;
    };

export interface AsyncDirectMediaRetry {
  readonly clock: { now(): number };
  readonly policy: ProviderRetryPolicy;
  readonly sleeper: {
    sleep(delayMs: number, signal: AbortSignal): Promise<void>;
  };
}

export interface AsyncDirectMediaFailureObservationInput {
  readonly failure: ProviderFailure;
  readonly recovery: DirectMediaTaskRecovery;
}

export type AsyncDirectMediaFailureContext = Omit<
  ProviderFailureContext,
  "phase"
>;

export type AsyncDirectMediaFailureObservation = Extract<
  DirectMediaTaskTerminalObservation,
  { readonly kind: "safe-failure" }
>;

export interface AsyncDirectMediaRequest<Result> {
  /** Observation of an accepted job never remotely cancels or detaches its receipt. */
  readonly local_cancel_only?: true;
  /** A scoped new submission leaves its accepted job and receipt intact on local interruption. */
  readonly preserve_accepted_on_interrupt?: true;
  /** Keep accepted identity on failed observation/download; explicit remote terminal results still settle. */
  readonly preserve_accepted_observation_failures?: true;
  readonly execution: AsyncDirectMediaExecution;
  readonly failure_context: AsyncDirectMediaFailureContext;
  readonly materialize: (
    result: Result,
    recovery: DirectMediaTaskRecovery,
    signal: AbortSignal,
  ) => Promise<DirectMediaMaterializedResult>;
  /** Persists a task-owned safe failure before the binding store may complete it. */
  readonly observe_failure: (
    input: AsyncDirectMediaFailureObservationInput,
  ) => Promise<AsyncDirectMediaFailureObservation>;
  /** Bounded delay between successful pending poll observations. */
  readonly poll_interval_ms: number;
  readonly protocol: AsyncDirectMediaProtocol<Result>;
  readonly retry: AsyncDirectMediaRetry;
  readonly store: DirectMediaTaskBindingStore;
}

export const directMediaInputRoleSchema = z.enum([
  "reference_image",
  "first_frame",
  "middle_frame",
  "last_frame",
  "first_clip",
  "reference_video",
  "reference_audio",
  "driving_audio",
  "driving_audio_left",
  "driving_audio_right",
]);
export type DirectMediaInputRole = z.infer<typeof directMediaInputRoleSchema>;

export const directMediaOperationSchema = z.enum([
  "llm-vision",
  "dashscope-vision",
  "ark-agent-plan-vision",
  "token-plan-vision",
  "dashscope-image",
  "token-plan-image",
  "dashscope-video",
  "token-plan-video",
  "openai-image",
  "ark-image",
  "ark-video",
  "kling-text-video",
  "kling-image-video",
  "wavespeed-avatar",
]);
export type DirectMediaOperation = z.infer<typeof directMediaOperationSchema>;

export const directMediaOutputPolicyIdSchema = z.enum([
  "none",
  "base64-only",
  "same-origin",
  "dashscope-managed",
  "ark-managed",
  "kling-managed",
  "wavespeed-managed",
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
// Hosted model IDs may have explicit namespace segments; no URL/query or traversal.
export const directMediaModelIdSchema = z.string().min(1).max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/u);
// Chat model IDs are only sent in JSON. Ollama tags, Cloudflare namespaces and
// OpenAI fine-tunes use punctuation that is invalid for media URL components.
const chatModelIdSchema = modelIdSchema.refine(value => value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value));
const providerIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const modelVersionSchema = z.string().min(1).max(128);

export const directMediaProtocolBindingBodySchema = z.object({
  adapter: adapterIdentitySchema,
  capability: directMediaCapabilitySchema,
  input_roles: z.array(directMediaInputRoleSchema).max(16),
  model_id: chatModelIdSchema,
  model_version: modelVersionSchema,
  operation: directMediaOperationSchema,
  output_policy: directMediaOutputPolicyIdSchema,
  protocol: identifierSchema,
  provider_id: providerIdSchema,
  submission: directMediaSubmissionSchema,
  supports_cancel: z.boolean(),
  version: contractVersionSchema,
}).strict().superRefine((value, context) => {
  if (value.operation !== "llm-vision" && value.operation !== "ark-agent-plan-vision" &&
      value.operation !== "token-plan-vision" && !directMediaModelIdSchema.safeParse(value.model_id).success) {
    context.addIssue({ code: "custom", message: "Invalid direct media model ID", path: ["model_id"] });
  }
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
  model_id: chatModelIdSchema,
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
    case "llm-vision":
    case "ark-agent-plan-vision":
    case "dashscope-vision":
    case "token-plan-vision":
      return capability === "vision";
    case "dashscope-image":
    case "token-plan-image":
    case "openai-image":
    case "ark-image":
      return capability === "image";
    case "dashscope-video":
    case "token-plan-video":
    case "ark-video":
    case "kling-text-video":
    case "kling-image-video":
    case "wavespeed-avatar":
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
