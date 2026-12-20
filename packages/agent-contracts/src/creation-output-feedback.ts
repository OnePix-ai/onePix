import { z } from "zod";
import { creationDocumentConstraintSchema } from "@onepix/domain";
import { productionConstraintSchema } from "./planning-feedback.js";

const identifier = z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
const issue = z.object({
  code: z.enum(["invalid_type", "too_big", "too_small", "invalid_format", "not_multiple_of", "unrecognized_keys", "invalid_union", "invalid_key", "invalid_element", "invalid_value", "custom", "invalid_json"]),
  path: z.array(z.union([z.string().max(64).regex(/^[A-Za-z_][A-Za-z0-9_-]*$/u), z.number().int().safe().nonnegative()])).max(16),
  expected_type: z.enum(["string", "number", "boolean", "object", "array", "null"]).optional(),
  constraint: creationDocumentConstraintSchema.optional(),
  production: productionConstraintSchema.optional(),
}).strict();
export const creationOutputDecisionTypeSchema = z.enum(["reply", "command", "revise_document", "submit_review"]);
/** Host validation facts and a finite proposal type only; free-form rejected output is excluded. */
export const creationOutputDiagnosticSchema = z.object({ schema_version: z.literal(1), decision_type: creationOutputDecisionTypeSchema.optional(), issues: z.array(issue).min(1).max(16) }).strict();
export const creationOutputFeedbackSchema = creationOutputDiagnosticSchema.extend({ failed_request_event_id: identifier }).strict();
export const creationOutputRepairSchema = z.object({ message_event_id: identifier, context_digest: z.string().regex(/^[a-f0-9]{64}$/u), trusted_sequence: z.number().int().safe().nonnegative(), feedback: creationOutputFeedbackSchema }).strict();
export type CreationOutputDiagnostic = z.infer<typeof creationOutputDiagnosticSchema>;
export type CreationOutputFeedback = z.infer<typeof creationOutputFeedbackSchema>;
export type CreationOutputRepair = z.infer<typeof creationOutputRepairSchema>;
