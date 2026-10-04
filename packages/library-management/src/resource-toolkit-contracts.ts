import { z } from "zod";
import { createResourceOwnerSchemas, resourceDefaultChangeSchema, resourceHistoryCursorSchema, resourceLifecycleIntentSchema } from "@onepix/application";
import { resourceAttachmentRefSchema, resourceCommitReceiptSchema, resourceDefaultSlotSchema, resourceErrorCodeSchema, resourceIdentitySchema, resourceRevisionMetadataSchema, resourceRevisionRefSchema, resourceStateSchema, sameResourceIdentity } from "@onepix/domain";

const index = z.number().int().safe().nonnegative();
export const resourceTextRangeSchema = z.object({ offset: index, limit: z.number().int().min(4).max(65_536) }).strict();
export const resourceTextPageSchema = z.object({
  text: z.string().max(65_536), offset: index, total_bytes: index, next_offset: index.optional(),
}).strict().superRefine((value, context) => {
  const length = new TextEncoder().encode(value.text).byteLength, end = value.offset + length;
  if (length > 65_536 || !Number.isSafeInteger(end) || end > value.total_bytes || value.next_offset !== (end < value.total_bytes ? end : undefined) || (end < value.total_bytes && length === 0)) context.addIssue({ code: "custom", message: "Text page must expose exact UTF-8 progress" });
});
export const resourceReadInputSchema = resourceTextRangeSchema.extend({ ref: resourceRevisionRefSchema }).strict();
export const resourceReadPageSchema = resourceTextPageSchema.safeExtend({
  format: z.literal("json"), ref: resourceRevisionRefSchema, metadata: resourceRevisionMetadataSchema,
  recorded_state: resourceStateSchema, current_state: resourceStateSchema.nullable(),
});
export const resourceCurrentSummarySchema = z.object({ metadata: resourceRevisionMetadataSchema, state: resourceStateSchema }).strict();
export const resourceHistoryInputSchema = z.object({ identity: resourceIdentitySchema, limit: z.number().int().min(1).max(64), cursor: resourceHistoryCursorSchema.optional() }).strict();
export const resourceMutationOutcomeSchema = z.object({
  receipt: resourceCommitReceiptSchema, settlement: z.enum(["not_required", "pending", "settled", "superseded"]), completion_receipt: resourceCommitReceiptSchema.optional(),
}).strict();
export const resourceTextSourcePageSchema = resourceTextPageSchema.safeExtend({ ref: resourceRevisionRefSchema, source: resourceAttachmentRefSchema.optional() });
const failureSchema = z.object({ code: resourceErrorCodeSchema, message: z.string().min(1).max(2_048), conflicts: z.array(resourceIdentitySchema), default_conflicts: z.array(resourceDefaultSlotSchema) }).strict();
export function resourceToolResultSchema<S extends z.ZodType>(value: S) {
  return z.discriminatedUnion("status", [z.object({ status: z.literal("ok"), value }).strict(), z.object({ status: z.literal("error"), error: failureSchema }).strict()])
    .refine(result => new TextEncoder().encode(JSON.stringify(result)).byteLength <= 262_144, "Resource tool result exceeds its byte boundary; request a smaller page");
}

/** Preserve the owner's exact codecs while exposing a single concrete kind to the model. */
export function resourceMutationInputSchema<T>(kind: z.infer<typeof resourceIdentitySchema>["kind"], body: z.ZodType<T>) {
  const identity = resourceIdentitySchema.extend({ kind: z.literal(kind) });
  const schemas = createResourceOwnerSchemas(body);
  const lifecycle = resourceLifecycleIntentSchema.options.map(option => {
    if (option.shape.action.value === "set_default") {
      return z.object({ schema_version: z.literal(1), action: z.literal("set_default"), change: resourceDefaultChangeSchema.safeExtend({ slot: resourceDefaultSlotSchema.extend({ kind: z.literal(kind) }) }), reason: schemas.create.shape.reason }).strict();
    }
    // safeExtend retains clone and lifecycle refinements from the owning contract.
    return (option as z.ZodObject).safeExtend({ identity });
  });
  return z.union([
    schemas.create.safeExtend({ identity }), schemas.update.safeExtend({ identity }), ...lifecycle,
    z.object({ schema_version: z.literal(1), action: z.literal("restore_content_version"), identity, source: resourceRevisionRefSchema, expected_revision: index, expected_state_revision: index, reason: schemas.create.shape.reason }).strict()
      .refine(value => sameResourceIdentity(value.identity, value.source), "Restore content from this same resource identity"),
  ]);
}
