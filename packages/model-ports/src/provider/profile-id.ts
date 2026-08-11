import { z } from "zod";

export const providerProfileIdSchema = z.string()
  .regex(/^provider_profile_[a-z0-9]{26}$/u);
export type ProviderProfileId = z.infer<typeof providerProfileIdSchema>;
