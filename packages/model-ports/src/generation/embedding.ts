import { z } from "zod";

const encoder = new TextEncoder();
export const textEmbeddingBatchV1Schema = z.object({
  schema_version: z.literal(1),
  texts: z.array(
    z.string().min(1).refine(text =>
      text.trim().length > 0 && encoder.encode(text).byteLength <= 65_536
    ),
  ).min(1).max(64),
}).strict();

/** Each input is an independent document, never a multimodal fusion request. */
export interface TextEmbeddingPort {
  embed(
    texts: readonly string[],
    options?: { readonly signal?: AbortSignal },
  ): Promise<readonly (readonly number[])[]>;
}
