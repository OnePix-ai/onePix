import {
  standardSafeJsonRecordSchema,
  standardSafeJsonValueSchema,
  type Clock,
  type JsonObject,
} from "@onepix/application";
import {
  artifactRefSchema,
  relativeArtifactPathSchema,
  resourceRefSchema,
  templateBundleRefSchema,
  type ArtifactRef,
  type RelativeArtifactPath,
  type ResourceRef,
  type TaskId,
  type TemplateBundleRef,
} from "@onepix/domain";
import { z } from "zod";

const registryIdentitySchema = z.string().regex(
  /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u,
  "Expected a registry identity",
);

export const standardTemplateDescriptorSchema = z.object({
  bundle: templateBundleRefSchema,
  canvas: z.object({ height: z.number().int().positive(), width: z.number().int().positive() }).strict(),
  category: z.enum(["static", "image", "video"]),
  compatible_resource_fields: z.array(registryIdentitySchema),
  default_parameters: standardSafeJsonRecordSchema,
  frame_template: registryIdentitySchema,
  media_workflow: registryIdentitySchema.nullable(),
  visual_prompt_prefix: z.string().max(2_000),
}).strict().superRefine((value, context) => {
  const safe = standardSafeJsonValueSchema.safeParse(value);
  if (!safe.success) {
    for (const issue of safe.error.issues) {
      context.addIssue({ code: "custom", message: "Template descriptor must contain only Standard-safe JSON", path: issue.path });
    }
  }
  if (value.category === "static" && value.media_workflow !== null) {
    context.addIssue({ code: "custom", message: "Static templates cannot have a media workflow", path: ["media_workflow"] });
  }
  if (value.category !== "static" && value.media_workflow === null) {
    context.addIssue({ code: "custom", message: "Visual templates require a media workflow", path: ["media_workflow"] });
  }
});

export type StandardTemplateDescriptor = z.output<typeof standardTemplateDescriptorSchema>;

export interface StandardNarrationPlanRequest {
  readonly max_words: number;
  readonly min_words: number;
  readonly n_scenes: number;
  readonly source_text: string;
}

export interface StandardTitlePlanRequest {
  readonly narrations: readonly string[];
  readonly source_text: string;
  readonly strategy: "automatic" | "characterized-llm";
}

export interface StandardVisualPromptPlanRequest {
  readonly category: "image" | "video";
  readonly max_words: number;
  readonly min_words: number;
  readonly narrations: readonly string[];
  readonly source_text: string;
}

export interface StandardContentPort {
  narrations(request: StandardNarrationPlanRequest, signal: AbortSignal): Promise<readonly string[]>;
  title(request: StandardTitlePlanRequest, signal: AbortSignal): Promise<string>;
  visualPrompts(request: StandardVisualPromptPlanRequest, signal: AbortSignal): Promise<readonly string[]>;
}

export interface StandardWorkspacePort {
  prepare(taskId: TaskId, signal: AbortSignal): Promise<void>;
}

export interface StandardTemplatePort {
  describe(bundle: TemplateBundleRef, signal: AbortSignal): Promise<StandardTemplateDescriptor>;
}

export interface StandardPublishedArtifact {
  readonly artifact: ArtifactRef;
  readonly path: RelativeArtifactPath;
  readonly size: number;
}

export interface StandardAssetPort {
  publish(input: {
    readonly artifact: ArtifactRef;
    readonly path: RelativeArtifactPath;
    readonly size: number;
  }, signal: AbortSignal): Promise<StandardPublishedArtifact>;
}

export interface StandardMediaPort {
  probe(artifact: ArtifactRef, signal: AbortSignal): Promise<JsonObject>;
}

export interface StandardPersistencePort {
  save(taskId: TaskId, path: RelativeArtifactPath, value: JsonObject, signal: AbortSignal): Promise<void>;
}

export interface StandardServices {
  readonly assets: StandardAssetPort;
  readonly content: StandardContentPort;
  readonly media: StandardMediaPort;
  readonly persistence: StandardPersistencePort;
  readonly templates: StandardTemplatePort;
  readonly workspace: StandardWorkspacePort;
}

export interface StandardPlanningRuntime {
  readonly clock: Clock;
  readonly taskId: TaskId;
}

export function parseStandardTemplateDescriptor(value: unknown): StandardTemplateDescriptor {
  return standardTemplateDescriptorSchema.parse(value);
}

export function parsePublishedArtifact(value: unknown): StandardPublishedArtifact {
  const parsed = z.object({
    artifact: artifactRefSchema,
    path: relativeArtifactPathSchema,
    size: z.number().int().min(0),
  }).strict().parse(value);
  return parsed;
}

export function parseCompatibleResource(value: unknown): ResourceRef {
  return resourceRefSchema.parse(value);
}
