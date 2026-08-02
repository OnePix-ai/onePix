import {
  generationArtifactRefSchema,
  generationResourceRefSchema,
  generationTaskIdSchema,
  imageMimeTypeSchema,
  videoMimeTypeSchema,
  type GenerationArtifactRef,
  type GenerationResourceRef,
  type ImageMimeType,
  type VideoMimeType,
} from "@onepix/model-ports";
import { z } from "zod";

export const directMediaKindSchema = z.enum(["image", "video"]);
export type DirectMediaKind = z.infer<typeof directMediaKindSchema>;

const maxBase64EncodedBytes = 89_478_488;
const strictBase64Schema = z.string()
  .min(4)
  .max(maxBase64EncodedBytes)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u);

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

export const directMediaResourceResolutionRequestSchema = z.object({
  expected_kind: directMediaKindSchema,
  resource: generationResourceRefSchema,
}).strict();
export type DirectMediaResourceResolutionRequest = z.infer<
  typeof directMediaResourceResolutionRequestSchema
>;

export interface DirectMediaResolvedResource {
  readonly content_type: string;
  readonly filename: string;
  readonly size: number;
  readonly stream: AsyncIterable<Uint8Array>;
}

export interface DirectMediaResourceResolver {
  resolve(
    resource: GenerationResourceRef,
    expected_kind: DirectMediaKind,
    signal: AbortSignal,
  ): Promise<DirectMediaResolvedResource>;
}

const dimensionSchema = z.number().int().positive().max(16_384);
const imageMaterializedResultSchema = z.object({
  artifact: generationArtifactRefSchema,
  height: dimensionSchema,
  kind: z.literal("image"),
  mime_type: imageMimeTypeSchema,
  width: dimensionSchema,
}).strict().superRefine((value, context) => {
  if (value.artifact.kind !== "image") {
    context.addIssue({ code: "custom", message: "Expected an image artifact", path: ["artifact", "kind"] });
  }
});

const videoMaterializedResultSchema = z.object({
  artifact: generationArtifactRefSchema,
  duration_seconds: z.number().finite().positive(),
  height: dimensionSchema,
  kind: z.literal("video"),
  mime_type: videoMimeTypeSchema,
  width: dimensionSchema,
}).strict().superRefine((value, context) => {
  if (value.artifact.kind !== "video") {
    context.addIssue({ code: "custom", message: "Expected a video artifact", path: ["artifact", "kind"] });
  }
});

export const directMediaMaterializedResultSchema = z.discriminatedUnion("kind", [
  imageMaterializedResultSchema,
  videoMaterializedResultSchema,
]);
export type DirectMediaMaterializedResult = z.infer<
  typeof directMediaMaterializedResultSchema
>;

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
