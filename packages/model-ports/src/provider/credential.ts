import { z } from "zod";

import type { ProviderProfileId } from "./snapshot.js";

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
  | { readonly kind: "kling-jwt-hs256" }
  | { readonly field: "apiKey"; readonly kind: "json-string" }
  | { readonly field: "apiKey"; readonly kind: "multipart-string" };

export interface CredentialRequest {
  readonly credential_ref: CredentialRef;
  readonly placements: readonly CredentialPlacement[];
  readonly purpose: CredentialPurpose;
}

export interface CredentialPurpose {
  readonly authorization: "bearer";
  readonly kind: "provider-http";
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
}

export interface CredentialResolverPort {
  resolve(
    reference: CredentialRef,
    purpose: CredentialPurpose,
    signal: AbortSignal,
  ): Promise<CredentialLease>;
}
