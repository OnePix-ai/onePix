import { z } from "zod";

import { voiceCatalogSchema, type VoiceCatalog } from "@onepix/model-ports";

export const providerVoiceCatalogResultSchema = z.object({
  catalog: voiceCatalogSchema.nullable(),
  custom_voice_id_allowed: z.boolean(),
}).strict().transform((value) => Object.freeze({
  catalog: value.catalog,
  custom_voice_id_allowed: value.custom_voice_id_allowed,
}));

export interface ProviderVoiceCatalogResult {
  readonly catalog: VoiceCatalog | null;
  readonly custom_voice_id_allowed: boolean;
}
