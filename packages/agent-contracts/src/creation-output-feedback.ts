import { z } from "zod";

const identifier = z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
const issue = z.object({
  code: z.enum(["invalid_type", "too_big", "too_small", "invalid_format", "not_multiple_of", "unrecognized_keys", "invalid_union", "invalid_key", "invalid_element", "invalid_value", "custom", "invalid_json"]),
  path: z.array(z.union([z.string().max(64).regex(/^[A-Za-z_][A-Za-z0-9_-]*$/u), z.number().int().safe().nonnegative()])).max(16),
}).strict();
/** Host validation facts only. Messages, values and rejected model output are excluded. */
export const creationOutputDiagnosticSchema = z.object({ schema_version: z.literal(1), issues: z.array(issue).min(1).max(16) }).strict();
export const creationOutputFeedbackSchema = creationOutputDiagnosticSchema.extend({ failed_request_event_id: identifier }).strict();
export const creationOutputRepairSchema = z.object({ message_event_id: identifier, context_digest: z.string().regex(/^[a-f0-9]{64}$/u), trusted_sequence: z.number().int().safe().nonnegative(), feedback: creationOutputFeedbackSchema }).strict();
export type CreationOutputDiagnostic = z.infer<typeof creationOutputDiagnosticSchema>;
export type CreationOutputFeedback = z.infer<typeof creationOutputFeedbackSchema>;
export type CreationOutputRepair = z.infer<typeof creationOutputRepairSchema>;
