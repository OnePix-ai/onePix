import { z } from "zod";

import {
  providerProfileIdSchema,
  type ProviderProfileId,
} from "./profile-id.js";

export const credentialRefSchema = z.string()
  .regex(/^credential_[a-z0-9]{26}$/u);
export type CredentialRef = z.infer<typeof credentialRefSchema>;

export const providerCredentialKindSchema = z.enum([
  "none",
  "bearer",
  "api-key",
  "kling-access-secret",
]);
export type ProviderCredentialKind = z.infer<
  typeof providerCredentialKindSchema
>;

export interface CredentialLease {
  use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T>;
}

export type CredentialPlacement =
  | { readonly kind: "bearer" }
  | {
      readonly kind: "header-api-key";
      readonly name:
        | "api-key"
        | "ocp-apim-subscription-key"
        | "x-goog-api-key"
        | "xi-api-key";
    }
  | { readonly kind: "kling-jwt-hs256" }
  | { readonly kind: "query-api-key"; readonly name: "key" }
  | { readonly field: "apiKey"; readonly kind: "json-string" }
  | { readonly field: "apiKey"; readonly kind: "multipart-string" };

const fixedApiKeyHeaderNameSchema = z.enum([
  "api-key",
  "ocp-apim-subscription-key",
  "x-goog-api-key",
  "xi-api-key",
]);

export const credentialPlacementSchema: z.ZodType<CredentialPlacement> =
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("bearer") }).strict(),
    z.object({
      kind: z.literal("header-api-key"),
      name: fixedApiKeyHeaderNameSchema,
    }).strict(),
    z.object({ kind: z.literal("kling-jwt-hs256") }).strict(),
    z.object({
      kind: z.literal("query-api-key"),
      name: z.literal("key"),
    }).strict(),
    z.object({
      field: z.literal("apiKey"),
      kind: z.literal("json-string"),
    }).strict(),
    z.object({
      field: z.literal("apiKey"),
      kind: z.literal("multipart-string"),
    }).strict(),
  ]);

export interface CredentialRequest {
  readonly credential_ref: CredentialRef;
  readonly placements: readonly CredentialPlacement[];
  readonly purpose: CredentialPurpose;
}

export interface CredentialPurpose {
  readonly authorization: "api-key" | "bearer";
  readonly kind: "provider-http";
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
}

export const credentialPurposeSchema: z.ZodType<CredentialPurpose> = z.object({
  authorization: z.enum(["bearer", "api-key"]),
  kind: z.literal("provider-http"),
  profile_id: providerProfileIdSchema,
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
}).strict();

export interface CredentialResolverPort {
  resolve(
    reference: CredentialRef,
    purpose: CredentialPurpose,
    signal: AbortSignal,
  ): Promise<CredentialLease>;
}
