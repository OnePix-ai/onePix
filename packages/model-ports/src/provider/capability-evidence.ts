import { z } from "zod";
import { textExecutionConfigV1Schema } from "../generation/reasoning.js";

import type { ModelDescriptor } from "./descriptor.js";

export const modelCapabilityFeatureSchema = z.enum(["json_object", "json_schema", "tools", "vision"]);
export const modelCapabilityStateSchema = z.enum(["unknown", "supported", "unsupported"]);
export const modelCapabilitySourceSchema = z.enum(["provider", "probe"]);
export const modelCapabilityReasonSchema = z.enum([
  "verified-json-object", "verified-image-input", "unsupported-image-input", "provider-declaration", "unsupported-response-format", "authentication",
  "rate-limited", "timeout", "cancelled", "invalid-output", "request-failed", "protocol-unavailable",
  "parameter-rejected", "model-unavailable", "network-unavailable",
]);
export const modelCapabilityObservationV1Schema = z.object({
  schema_version: z.literal(1),
  feature: modelCapabilityFeatureSchema,
  state: modelCapabilityStateSchema,
  source: modelCapabilitySourceSchema,
  execution_config: textExecutionConfigV1Schema.optional(),
  execution_fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  observed_at: z.string().datetime({ offset: true }),
  reason: modelCapabilityReasonSchema,
}).strict();

export type ModelCapabilityFeature = z.infer<typeof modelCapabilityFeatureSchema>;
export type ModelCapabilityState = z.infer<typeof modelCapabilityStateSchema>;
export type ModelCapabilitySource = z.infer<typeof modelCapabilitySourceSchema>;
export type ModelCapabilityReason = z.infer<typeof modelCapabilityReasonSchema>;
export type ModelCapabilityObservationV1 = z.infer<typeof modelCapabilityObservationV1Schema>;

/** Read only after the owner has removed observations for stale execution bindings. */
export function modelCapabilityState(model: Pick<ModelDescriptor, "capability_observations">, feature: ModelCapabilityFeature): ModelCapabilityState {
  return model.capability_observations?.find((observation) => observation.feature === feature)?.state ?? "unknown";
}
