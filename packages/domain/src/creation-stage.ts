import { z } from "zod";

export const creationStageSchema = z.enum([
  "brief",
  "research",
  "script",
  "storyboard",
  "assets",
  "rough_cut",
  "final",
]);
export type CreationStage = z.infer<typeof creationStageSchema>;
