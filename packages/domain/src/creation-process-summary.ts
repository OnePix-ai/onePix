import {z} from "zod";
const count=z.number().int().safe().nonnegative();
/** Measured intervals only. Timed execution can include local work and can be capped by policy. */
export const creationTimingSchema = z.union([
 z.object({kind:z.literal("request_gap"),elapsed_ms:count}).strict(),
 z.object({
  kind:z.enum(["model","tool"]),elapsed_ms:count,execution_ms:count,other_ms:count,at_limit:z.literal(true).optional(),
 }).strict().refine(t => t.elapsed_ms - t.execution_ms === t.other_ms),
]);
export const historyReadFailureSchema=z.enum(["history_offset_not_utf8_boundary","history_offset_out_of_range"]);
export const creationOperationDispositionSchema=z.enum([
 "not_sent","check_original","search_result_unavailable","browser_unavailable",
 "provider_quota_exceeded","provider_authentication_failed","provider_permission_denied","provider_configuration_invalid","provider_rate_limited",
 "provider_retry_disabled","provider_unavailable","provider_rejected","requires_attention",
]);
/** Presentation-only allowlist. Raw inputs, messages, paths and output bodies have no slot here. */
export const creationProcessSummarySchema=z.object({
 operation:z.enum(["command","revise_document","submit_review","model","continuation","compaction"]),
 tool:z.string().regex(/^[a-z][a-z0-9_.-]{0,95}$/iu).optional(),
 disposition:creationOperationDispositionSchema.optional(),
 context_budget:z.object({source:z.enum(["declared","fallback"]),input_budget_tokens:count.positive()}).strict().optional(),
 facts:z.array(z.union([
  z.object({kind:z.enum(["items","bytes","revision","resources","input_tokens","elapsed_ms","model_limit","tool_limit"]),value:count}).strict(),
  z.object({kind:z.literal("outcome"),value:z.enum(["saved","not_saved","applied","pending","superseded","updated"])}).strict(),
  z.object({kind:z.literal("error"),value:z.enum(["scope_denied","protected_resource","revision_conflict","dependency_conflict","not_found","operation_conflict","recovery_required","validation_failed","AUTHENTICATION_FAILED","RATE_LIMITED","QUOTA_EXCEEDED","CONFIG_INVALID","OUTPUT_INVALID"])}).strict(),
 ])).max(3),
}).strict();
export type CreationProcessSummary=z.infer<typeof creationProcessSummarySchema>;
