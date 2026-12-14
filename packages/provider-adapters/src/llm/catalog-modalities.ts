import { z } from "zod";

// Ignore malformed optional hints on otherwise valid OpenAI-format model lists.
const modalities = z.array(z.string().max(32)).min(1).max(32).optional().catch(undefined);
const modelModalities = z.object({ input_modalities: modalities, output_modalities: modalities });
export const catalogModalities = modelModalities.extend({
  architecture: modelModalities.optional().catch(undefined),
});

export function catalogImageInput(entry: z.infer<typeof catalogModalities>): boolean | undefined {
  const inputs = entry.input_modalities ?? entry.architecture?.input_modalities;
  const outputs = entry.output_modalities ?? entry.architecture?.output_modalities;
  if (outputs && !outputs.includes("text")) return false;
  return inputs?.includes("image");
}
