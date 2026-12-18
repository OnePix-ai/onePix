import { reportedModelIdSchema } from "@onepix/domain";
import { isCanonicalBase64 } from "../core/base64.js";
import {assertAssetMediaRoute} from "@onepix/application";
import {
  generationArtifactRefSchema,
  generationResourceRefSchema,
  generationTaskIdSchema,
  imageMimeTypeSchema,
  videoMimeTypeSchema,
  type GenerationArtifactRef,
  type ImageMimeType,
  type VideoMimeType,
} from "@onepix/model-ports";
import { z } from "zod";
import type { DirectMediaUploadGrant } from "../node/media-http-transport.js";

export const directMediaKindSchema = z.enum(["image", "video"]);
export type DirectMediaKind = z.infer<typeof directMediaKindSchema>;
export const directMediaResourceKindSchema = z.enum(["audio", "image", "video"]);
export type DirectMediaResourceKind = z.infer<typeof directMediaResourceKindSchema>;

const maxBase64EncodedBytes = 89_478_488;
const strictBase64Schema = z.string()
  .min(4)
  .max(maxBase64EncodedBytes)
  .refine(isCanonicalBase64, "Expected canonical Base64");

const httpsResultUrlSchema = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.hash === "" &&
      url.hostname !== "" &&
      url.origin !== "null"
    );
  } catch {
    return false;
  }
}, "Expected a credential-free HTTPS result URL without a fragment");

export const directMediaResultSourceSchema = z.discriminatedUnion("kind", [
  z.object({
    data: strictBase64Schema,
    kind: z.literal("base64"),
  }).strict(),
  z.object({
    kind: z.literal("url"),
    url: httpsResultUrlSchema,
  }).strict(),
]);
export type DirectMediaResultSource = z.infer<typeof directMediaResultSourceSchema>;

export const directMediaMaterializationRequestSchema = z.object({
  expected_kind: directMediaKindSchema,
  source: directMediaResultSourceSchema,
  task_id: generationTaskIdSchema,
}).strict();
export type DirectMediaMaterializationRequest = z.infer<
  typeof directMediaMaterializationRequestSchema
>;

const materializationFailureKindSchema = z.enum([
  "download-integrity",
  "download-policy-denied",
  "download-timeout",
  "download-unavailable",
  "input-invalid",
  "output-invalid",
  "verification-failed",
  "verification-cleanup-failed",
  "verification-content-invalid",
  "verification-decode-failed",
  "verification-input-invalid",
  "verification-integrity-failed",
  "verification-probe-failed",
  "verification-runtime-failed",
  "verification-storage-failed",
  "verification-workspace-invalid",
]);
export type DirectMediaMaterializationFailureKind = z.infer<typeof materializationFailureKindSchema>;

export class DirectMediaMaterializationError extends TypeError {
  readonly kind: DirectMediaMaterializationFailureKind;

  constructor(kind: DirectMediaMaterializationFailureKind) {
    super("Direct media result materialization is invalid");
    this.kind = kind;
    Object.freeze(this);
  }
}

/** Only copy enumerated data properties, never exception text, URLs or getters. */
export function safeDirectMediaMaterializationFailureKind(
  value: unknown,
): DirectMediaMaterializationFailureKind | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  try {
    if (!(value instanceof DirectMediaMaterializationError) &&
        Object.getOwnPropertyDescriptor(value, "name")?.value !== "DirectMediaMaterializationError") return undefined;
    const kind: unknown = Object.getOwnPropertyDescriptor(value, "kind")?.value;
    return materializationFailureKindSchema.safeParse(kind).data;
  } catch {
    return undefined;
  }
}

export const directMediaResourceResolutionRequestSchema = z.object({
  expected_kind: directMediaResourceKindSchema,
  resource: generationResourceRefSchema,
  task_id: generationTaskIdSchema,
}).strict().superRefine((value, context) => {
  if (value.resource.task_id !== value.task_id) {
    context.addIssue({
      code: "custom",
      message: "Resource task ID must match the resolution request",
      path: ["resource", "task_id"],
    });
  }
});
export type DirectMediaResourceResolutionRequest = z.infer<
  typeof directMediaResourceResolutionRequestSchema
>;

export interface DirectMediaResolvedResource {
  readonly content_type: string;
  readonly filename: string;
  /** A nominal capability issued by Utility for ProviderMediaHttpTransport. */
  readonly grant: DirectMediaUploadGrant;
  readonly size: number;
}

/** Publishes the selected videos for one model request and returns their URLs in input order. */
export type TemporaryVideoUpload = (resources: readonly DirectMediaResolvedResource[], signal: AbortSignal) => Promise<readonly string[]>;

export interface DirectMediaResourceResolver {
  resolveVideoUpload?(
    request: DirectMediaResourceResolutionRequest,
    signal: AbortSignal,
  ): Promise<DirectMediaResolvedResource>;
  /** Optional large-file path backed by verified, repeatable task-owned streams. */
  resolveHappyWan?(
    request: DirectMediaResourceResolutionRequest,
    signal: AbortSignal,
  ): Promise<DirectMediaResolvedResource>;
  resolve(
    request: DirectMediaResourceResolutionRequest,
    signal: AbortSignal,
  ): Promise<DirectMediaResolvedResource>;
}

const dimensionSchema = z.number().int().positive().max(16_384);
const imageMaterializedResultSchema = z.object({
  reported_model_id: reportedModelIdSchema,
  artifact: generationArtifactRefSchema,
  height: dimensionSchema,
  kind: z.literal("image"),
  mime_type: imageMimeTypeSchema,
  task_id: generationTaskIdSchema,
  width: dimensionSchema,
}).strict().superRefine((value, context) => {
  if (value.artifact.kind !== "image") {
    context.addIssue({ code: "custom", message: "Expected an image artifact", path: ["artifact", "kind"] });
  }
  if (value.artifact.task_id !== value.task_id) {
    context.addIssue({ code: "custom", message: "Artifact task ID must match the materialized result", path: ["artifact", "task_id"] });
  }
});

const videoMaterializedResultSchema = z.object({
  last_frame: generationArtifactRefSchema.optional(),
  reported_model_id: reportedModelIdSchema,
  artifact: generationArtifactRefSchema,
  duration_seconds: z.number().finite().positive(),
  height: dimensionSchema,
  kind: z.literal("video"),
  mime_type: videoMimeTypeSchema,
  task_id: generationTaskIdSchema,
  width: dimensionSchema,
}).strict().superRefine((value, context) => {
  if (value.last_frame && (value.last_frame.kind !== "image" || value.last_frame.task_id !== value.task_id || value.last_frame.id === value.artifact.id)) {
    context.addIssue({ code: "custom", path: ["last_frame"], message: "Invalid last-frame artifact" });
  }
  if (value.artifact.kind !== "video") {
    context.addIssue({ code: "custom", message: "Expected a video artifact", path: ["artifact", "kind"] });
  }
  if (value.artifact.task_id !== value.task_id) {
    context.addIssue({ code: "custom", message: "Artifact task ID must match the materialized result", path: ["artifact", "task_id"] });
  }
});

export const directMediaMaterializedResultSchema = z.discriminatedUnion("kind", [
  imageMaterializedResultSchema,
  videoMaterializedResultSchema,
]);
export type DirectMediaMaterializedResult = z.infer<
  typeof directMediaMaterializedResultSchema
>;

export function verifyDirectMediaMaterializedResult(
  request: DirectMediaMaterializationRequest,
  result: unknown,
): DirectMediaMaterializedResult {
  const parsedRequest = directMediaMaterializationRequestSchema.parse(request);
  const parsedResult = directMediaMaterializedResultSchema.parse(result);
  if (
    parsedResult.task_id !== parsedRequest.task_id ||
    parsedResult.kind !== parsedRequest.expected_kind
  ) {
    throw new TypeError("Materialized result does not match its request");
  }
  return parsedResult;
}

export interface DirectMediaResultMaterializer {
  materialize(
    input: DirectMediaMaterializationRequest,
    signal: AbortSignal,
  ): Promise<DirectMediaMaterializedResult>;
}

export type DirectMediaImageMaterializedResult = Extract<
  DirectMediaMaterializedResult,
  { readonly kind: "image" }
> & { readonly artifact: GenerationArtifactRef };
export type DirectMediaVideoMaterializedResult = Extract<
  DirectMediaMaterializedResult,
  { readonly kind: "video" }
> & { readonly artifact: GenerationArtifactRef };
export type DirectMediaImageMimeType = ImageMimeType;
export type DirectMediaVideoMimeType = VideoMimeType;

/** Current Utility upload resolution retains bounded bytes. Advertising a larger transport limit cannot widen it. */
export function assertDirectMediaInputRoute(input:{expected_kind:DirectMediaResourceKind;content_type:string;size:number}):void {
 assertAssetMediaRoute({kind:input.expected_kind,media_type:input.content_type,byte_count:input.size,purpose:"provider",consumers:[{id:"direct-media-resource-resolution",max_bytes:16*1024*1024,media_types:[input.content_type],streaming:false}]});
}
