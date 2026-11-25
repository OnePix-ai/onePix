import { z } from "zod";

import {
  modelCapabilityObservationV1Schema,
  textExecutionConfigV1Schema,
  modelIdSchema,
  providerProfileIdSchema,
  providerSnapshotIdSchema,
} from "@onepix/model-ports";

export const providerModelCapabilityProbeRequestV1Schema = z.object({
  probe_authorization: z.object({
    allow_unknown_cost: z.literal(true),
    max_calls: z.union([z.literal(1), z.literal(2)]),
  }).strict(),
  execution_config: textExecutionConfigV1Schema.optional(),
  reuse_verified: z.literal(true).optional(),
  model_id: modelIdSchema,
  profile_id: providerProfileIdSchema,
  schema_version: z.literal(1),
}).strict();

export const providerModelCapabilityProbeResultV1Schema = z.object({
  model_id: modelIdSchema,
  observation: modelCapabilityObservationV1Schema,
  vision_observation: modelCapabilityObservationV1Schema.refine(value => value.feature === "vision").optional(),
  profile_id: providerProfileIdSchema,
  schema_version: z.literal(1),
  snapshot_id: providerSnapshotIdSchema,
}).strict();

export type ProviderModelCapabilityProbeRequestV1 = z.infer<
  typeof providerModelCapabilityProbeRequestV1Schema
>;
export type ProviderModelCapabilityProbeResultV1 = z.infer<
  typeof providerModelCapabilityProbeResultV1Schema
>;
