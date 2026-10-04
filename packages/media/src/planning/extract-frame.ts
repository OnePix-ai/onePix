import { z } from "zod";
import { artifactRefSchema } from "@onepix/domain";
import { mediaJobSchema, type IntendedArtifact, type MediaJob } from "../contracts/media-job.js";

export interface ExtractFramePlanInput {
  readonly output: IntendedArtifact;
  readonly video: z.input<typeof artifactRefSchema>;
}

export function planExtractFrame(
  input: ExtractFramePlanInput,
): Extract<MediaJob, { readonly kind: "extractFrame" }> {
  return Object.freeze(mediaJobSchema.parse({
    kind: "extractFrame",
    operation: "extract_final_frame",
    output: input.output,
    video: input.video,
  })) as Extract<MediaJob, { readonly kind: "extractFrame" }>;
}
