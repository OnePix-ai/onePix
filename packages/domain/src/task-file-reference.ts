import { z } from "zod";
import { resourceScopeSchema } from "./resources.js";
import { sha256Schema } from "./media-ref.js";

/** Native selection receipt. Renderer-supplied labels and digests never establish custody. */
export const taskAgentFileReferenceSchema = z.object({
 schema_version:z.literal(1), id:z.string().regex(/^agent_file_[a-f0-9]{32}$/u), digest:sha256Schema,
 display_name:z.string().min(1).max(255).refine(value=>!/[\\/\u0000-\u001f\u007f]/u.test(value)),
 kind:z.enum(["text","image","audio","video","directory"]), scope:resourceScopeSchema,
}).strict();
export type TaskAgentFileReference = z.infer<typeof taskAgentFileReferenceSchema>;
