import { z } from "zod";
import { resourceIdentitySchema } from "./resources.js";
import { sha256Schema } from "./media-ref.js";
export const MAX_RESOURCE_ATTACHMENT_BYTES = 16 * 1_024 * 1_024;
export const RESOURCE_ATTACHMENT_PAGE_BYTES = 65_536;

/** Both the complete bytes and the ordered chunk manifest are immutable. */
export const resourceAttachmentRefSchema = z.object({
  schema_version: z.literal(1),
  id: z.string().regex(/^resource_file_[a-f0-9]{64}$/u),
  owner: resourceIdentitySchema,
  digest: sha256Schema,
  manifest_digest: sha256Schema,
  media_type: z.string().min(1).max(128).regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u),
  byte_length: z.number().int().safe().min(0).max(MAX_RESOURCE_ATTACHMENT_BYTES)
}).strict().refine(value => value.id === `resource_file_${value.manifest_digest}`, "Attachment identity must pin its manifest");
export type ResourceAttachmentRef = z.infer<typeof resourceAttachmentRefSchema>;
