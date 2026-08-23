import { z } from "zod";

export const managedToolNameSchema = z.enum([
  "web_search",
  "web_extractor",
  "code_interpreter",
  "web_search_image",
  "image_search",
]);
export type ManagedToolName = z.infer<typeof managedToolNameSchema>;
