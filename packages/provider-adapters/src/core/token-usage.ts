import { textTokenUsageSchema } from "@onepix/model-ports";
import { z } from "zod";

const count = z.number().int().safe().nonnegative();

// Only validated totals enter accounting. A partial or incompatible billing receipt
// supplies no usage, while the independently validated generation stays usable.
export const chatTokenUsageSchema = z.object({
  prompt_tokens: count,
  completion_tokens: count,
  total_tokens: count,
}).transform(({ prompt_tokens, completion_tokens, total_tokens }) => ({
  input_tokens: prompt_tokens,
  output_tokens: completion_tokens,
  total_tokens,
})).pipe(textTokenUsageSchema).optional().catch(undefined);

export const responseTokenUsageSchema = z.object({
  input_tokens: count,
  output_tokens: count,
  total_tokens: count,
}).pipe(textTokenUsageSchema).optional().catch(undefined);
