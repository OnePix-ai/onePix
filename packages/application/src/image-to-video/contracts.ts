export { isHappyWanSelection } from "@onepix/domain";
import { bailianPartnerVideo, validPartnerPrompt, supportsOrderedVideoSources, isDashScopeWan3Selection, happyWanRatios, happyWanResolutions, happyWanTaskTypes, happyWanFormats, happyWanDurations, isHappyWanSelection, isValidVideoSourceCombination, resourceRefSchema, videoGenerationSourceMediaSchema } from "@onepix/domain";
import { z } from "zod";

import { capabilitySelectionSchema } from "../capability.js";
import { standardSafeJsonRecordSchema } from "../standard/safety.js";

const maxPromptCodePoints = 25_000;

const motionPromptSchema = z.string().superRefine((value, context) => {
  if ([...value].length > maxPromptCodePoints) {
    context.addIssue({
      code: "custom",
      message: `Expected at most ${maxPromptCodePoints} Unicode code points`,
    });
  }
});

const imageListSchema = z.array(resourceRefSchema).max(16)
  .superRefine((images, context) => {
    const owner = images[0]?.task_id;
    const resourceIds = new Set<string>();
    for (const [index, image] of images.entries()) {
      if (image.task_id !== owner) {
        context.addIssue({
          code: "custom",
          message: "Image-to-Video resources must belong to one task",
          path: [index, "task_id"],
        });
      }
      if (resourceIds.has(image.id)) {
        context.addIssue({
          code: "custom",
          message: "Image-to-Video resources must be distinct",
          path: [index, "id"],
        });
      }
      resourceIds.add(image.id);
    }
  });

export const happyWanMediaRoles = ["first_frame", "last_frame", "reference_image", "reference_video", "reference_audio"] as const;
// Imported files must be owned by the task. Provider-only locators pass through
// without the renderer or engine fetching arbitrary network resources.
const [localMedia, remoteMedia] = videoGenerationSourceMediaSchema.options;
const orderedMediaSchema = z.array(z.union([
  localMedia.extend({ resource: resourceRefSchema }), remoteMedia,
])).max(70);
type Media = z.output<typeof orderedMediaSchema>;
type OrderedInput = {
  images: z.output<typeof imageListSchema>;
  media?: Media | undefined;
  prompt: string;
  selection: z.output<typeof capabilitySelectionSchema>;
  parameters?: z.output<typeof standardSafeJsonRecordSchema> | undefined;
};

export function motionMediaKind(role: Extract<Media[number], {resource: unknown}>["kind"]): "audio" | "video" | "image";
export function motionMediaKind(role: string): "audio" | "video" | "image" | "url";
export function motionMediaKind(role: string) {
  if (role === "file" || role === "link") return "url";
  if (role === "reference_video" || role === "first_clip") return "video";
  if (role === "reference_audio" || role === "driving_audio") return "audio";
  return "image";
}

const happyWanParameters = z.object({
  audio: z.boolean().optional(), duration: z.number().refine(value => happyWanDurations.includes(value)).optional(),
  output_format: z.enum(happyWanFormats).optional(), ratio: z.enum([...happyWanRatios, "UHD", "DCI"]).optional(), dynamic_range: z.enum(["sdr", "hdr"]).optional(),
  reference_task_type: z.enum(happyWanTaskTypes).optional(), resolution: z.enum([...happyWanResolutions, "4K"]).optional(),
  return_last_frame: z.boolean().optional(), watermark: z.boolean().optional(),
}).strict();

const wan3Parameters = z.object({
  audio: z.boolean().optional(),
  duration: z.union([z.literal(-1), z.number().int().min(2).max(30)]).optional(),
  prompt_extend: z.boolean().optional(),
  ratio: z.enum(["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]).optional(),
  resolution: z.enum(["480P", "720P", "1080P"]).optional(),
  seed: z.number().int().min(-1).max(2_147_483_647).optional(),
  watermark: z.boolean().optional(),
}).strict();

function checkMotionInput(input: OrderedInput, context: z.RefinementCtx): void {
  const { media, images, prompt, selection } = input;
  const partner = bailianPartnerVideo(selection);
  if (partner && !validPartnerPrompt(partner, prompt, media?.length ?? images.length)) {
    context.addIssue({code:"custom",path:["prompt"],message:"The prompt is missing or too long for this model"});
  }
  if (!partner && !isHappyWanSelection(selection) && [...prompt].length > 20_000) {
    context.addIssue({code:"custom",path:["prompt"],message:"Expected at most 20,000 Unicode code points"});
  }
  if (!isHappyWanSelection(selection) && supportsOrderedVideoSources(selection) &&
      (input.parameters?.reference_task_type !== undefined || input.parameters?.output_format !== undefined)) {
    context.addIssue({code:"custom",path:["parameters"],message:"This video model does not accept HappyWan mode or format controls"});
  }
  const parameters = isHappyWanSelection(selection) ? happyWanParameters : isDashScopeWan3Selection(selection) ? wan3Parameters : undefined;
  if (parameters) {
    const checked = parameters.safeParse(input.parameters ?? {});
    if (!checked.success) {
      for (const issue of checked.error.issues) context.addIssue({code:"custom",path:["parameters", ...issue.path],message:issue.message});
    }
  }
  if (media === undefined) {
    if (supportsOrderedVideoSources(selection) && !isValidVideoSourceCombination(selection, ["first_frame"], input.parameters ?? {})) {
      context.addIssue({code:"custom",path:["media"],message:"Select the required source media for this video model"});
    }
    if (!images.length) context.addIssue({code:"custom", path:["images"], message:"Select a source image"});
    if (!prompt.trim()) context.addIssue({code:"custom", path:["prompt"], message:"Enter a motion prompt"});
    return;
  }
  if (!supportsOrderedVideoSources(selection) || images.length) {
    context.addIssue({code:"custom", path:["media"], message:"Ordered media requires a supported direct model and an empty first-image list"});
    return;
  }
  if (!prompt.trim() && !media.length) context.addIssue({code:"custom",path:["prompt"],message:"Supply a prompt or media"});
  if (!isHappyWanSelection(selection) && !isDashScopeWan3Selection(selection) && !partner && !prompt.trim()) {
    context.addIssue({code:"custom",path:["prompt"],message:"Enter a motion prompt"});
  }
  if (selection.provider_id.startsWith("volcengine-") && media.some(item => "url" in item && !item.url.startsWith("https://"))) {
    context.addIssue({code:"custom",path:["media"],message:"Seedance requires HTTPS media URLs"});
  }
  if (media.some(item => "url" in item && item.url.startsWith("oss:")) &&
      selection.provider_id !== "dashscope" && !isHappyWanSelection(selection)) {
    context.addIssue({code:"custom",path:["media"],message:"This provider requires HTTP(S) media URLs"});
  }
  if (!isValidVideoSourceCombination(selection, media.map(item => item.kind), input.parameters ?? {})) {
    context.addIssue({code:"custom",path:["media"],message:"Incompatible generation mode, input roles, aspect ratio or duration"});
  }
  const resources = media.flatMap(item => "resource" in item ? [item.resource] : []);
  if (new Set(resources.map(item => item.task_id)).size > 1) {
    context.addIssue({code:"custom",path:["media"],message:"Local media must belong to one task"});
  }
}

export const imageToVideoDraftInputSchema = z.object({
  images: imageListSchema,
  media: orderedMediaSchema.optional().describe("Model-supported ordered source roles, preserving the positions referenced in the prompt. Use images: [] with this field."),
  parameters: standardSafeJsonRecordSchema.optional(),
  prompt: motionPromptSchema,
  schema_version: z.literal(2),
  selection: capabilitySelectionSchema,
}).strict().superRefine(checkMotionInput);

export const imageToVideoInputSchema = z.object({
  height: z.literal([720, 1_080]).describe("Match 720 to width 1280 or 1080 to width 1920."),
  images: imageListSchema,
  media: orderedMediaSchema.optional().describe("Model-supported ordered source roles, preserving the positions referenced in the prompt. Use images: [] with this field."),
  parameters: standardSafeJsonRecordSchema,
  prompt: motionPromptSchema,
  schema_version: z.literal(2),
  selection: capabilitySelectionSchema,
  width: z.literal([1_280, 1_920]),
}).strict().superRefine(checkMotionInput).refine(
  ({ width, height }) => width * 9 === height * 16,
  { message: "Image-to-Video requires a 1280×720 or 1920×1080 canvas", path: ["height"] },
);

export type ImageToVideoDraftInputV2 = z.output<
  typeof imageToVideoDraftInputSchema
>;
export type ImageToVideoInputV2 = z.output<typeof imageToVideoInputSchema>;
