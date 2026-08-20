import { z } from "zod";

export const providerCredentialKindSchema = z.enum([
  "none",
  "bearer",
  "api-key",
  "kling-access-secret",
]);

export type ProviderCredentialKind = z.infer<
  typeof providerCredentialKindSchema
>;
