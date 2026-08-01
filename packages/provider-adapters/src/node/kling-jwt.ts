import { createHmac } from "node:crypto";

import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

const MAX_KLING_CREDENTIAL_ENVELOPE_BYTES = 2 * 1024;
const KLING_JWT_TTL_SECONDS = 1_800;
const KLING_JWT_NBF_ALLOWANCE_SECONDS = 5;
const keySchema = z.string().min(1).max(256)
  .regex(/^[A-Za-z0-9._~+/=-]+$/u);
const klingCredentialEnvelopeSchema = z.object({
  access_key: keySchema,
  kind: z.literal("kling-access-secret"),
  schema_version: z.literal(1),
  secret_key: keySchema,
}).strict();

export class KlingCredentialError extends Error {}

export function assertSafeKlingJwtClock(nowMs: number): number {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    throw new KlingCredentialError();
  }
  const issuedAtSeconds = Math.floor(nowMs / 1_000);
  if (
    !Number.isSafeInteger(issuedAtSeconds) ||
    issuedAtSeconds > Number.MAX_SAFE_INTEGER - KLING_JWT_TTL_SECONDS
  ) {
    throw new KlingCredentialError();
  }
  return issuedAtSeconds;
}

export async function withKlingJwtAuthorization<T>(
  envelope: Uint8Array,
  issuedAtSeconds: number,
  consumer: (authorization: string) => Promise<T>,
): Promise<T> {
  let authorization: string | undefined = createKlingAuthorization(
    envelope,
    issuedAtSeconds,
  );
  try {
    return await consumer(authorization);
  } finally {
    authorization = undefined;
  }
}

function createKlingAuthorization(
  envelope: Uint8Array,
  issuedAtSeconds: number,
): string {
  const envelopeBytes = envelope.slice();
  let accessKeyBytes: Uint8Array | undefined;
  let secretKeyBytes: Uint8Array | undefined;
  let headerBytes: Uint8Array | undefined;
  let payloadBytes: Uint8Array | undefined;
  let signingBytes: Uint8Array | undefined;
  let signatureBytes: Uint8Array | undefined;
  let tokenBytes: Uint8Array | undefined;
  try {
    if (envelopeBytes.byteLength > MAX_KLING_CREDENTIAL_ENVELOPE_BYTES) {
      throw new KlingCredentialError();
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(envelopeBytes);
    let parsed: unknown;
    try {
      parsed = parseWithoutDuplicateKeys(text, false);
    } catch {
      throw new KlingCredentialError();
    }
    const credential = klingCredentialEnvelopeSchema.safeParse(parsed);
    if (!credential.success) throw new KlingCredentialError();

    accessKeyBytes = new TextEncoder().encode(credential.data.access_key);
    secretKeyBytes = new TextEncoder().encode(credential.data.secret_key);
    headerBytes = new TextEncoder().encode('{"alg":"HS256","typ":"JWT"}');
    payloadBytes = new TextEncoder().encode(JSON.stringify({
      iss: credential.data.access_key,
      iat: issuedAtSeconds,
      nbf: issuedAtSeconds - KLING_JWT_NBF_ALLOWANCE_SECONDS,
      exp: issuedAtSeconds + KLING_JWT_TTL_SECONDS,
    }));
    const encodedHeader = Buffer.from(headerBytes).toString("base64url");
    const encodedPayload = Buffer.from(payloadBytes).toString("base64url");
    signingBytes = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);
    signatureBytes = new Uint8Array(
      createHmac("sha256", secretKeyBytes).update(signingBytes).digest(),
    );
    const encodedSignature = Buffer.from(signatureBytes).toString("base64url");
    tokenBytes = new TextEncoder().encode(
      `${encodedHeader}.${encodedPayload}.${encodedSignature}`,
    );
    return `Bearer ${new TextDecoder().decode(tokenBytes)}`;
  } catch (error) {
    if (error instanceof KlingCredentialError) throw error;
    throw new KlingCredentialError();
  } finally {
    envelopeBytes.fill(0);
    accessKeyBytes?.fill(0);
    secretKeyBytes?.fill(0);
    headerBytes?.fill(0);
    payloadBytes?.fill(0);
    signingBytes?.fill(0);
    signatureBytes?.fill(0);
    tokenBytes?.fill(0);
  }
}
