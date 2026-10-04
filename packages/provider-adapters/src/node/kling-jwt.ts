import { createHmac } from "node:crypto";

import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

import { snapshotExactOwnDataRecord } from "./untrusted-snapshot.js";

const MAX_KLING_CREDENTIAL_ENVELOPE_BYTES = 2 * 1024;
const KLING_JWT_TTL_SECONDS = 1_800;
const KLING_JWT_NBF_ALLOWANCE_SECONDS = 5;
const KLING_JWT_ENCODED_HEADER = Buffer.from(
  '{"alg":"HS256","typ":"JWT"}',
  "utf8",
).toString("base64url");
const reflectApply = Reflect.apply;
const uint8ArrayFill = Uint8Array.prototype.fill;
const accessKeySchema = z.string().min(1).max(256)
  .regex(/^[A-Za-z0-9._~+/=-]+$/u);
const secretKeySchema = z.string().min(1).max(512)
  .regex(/^[A-Za-z0-9._~+/=-]+$/u);
const klingCredentialEnvelopeSchema = z.object({
  access_key: accessKeySchema,
  kind: z.literal("kling-access-secret"),
  schema_version: z.literal(1),
  secret_key: secretKeySchema,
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
  let secretKeyBytes: Uint8Array | undefined;
  let payloadBytes: Uint8Array | undefined;
  let signatureBytes: Uint8Array | undefined;
  try {
    if (envelope.byteLength > MAX_KLING_CREDENTIAL_ENVELOPE_BYTES) {
      throw new KlingCredentialError();
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(envelope);
    let parsed: unknown;
    try {
      parsed = parseWithoutDuplicateKeys(text, false);
    } catch {
      throw new KlingCredentialError();
    }
    let snapshot: Readonly<Record<string, unknown>>;
    try {
      snapshot = snapshotExactOwnDataRecord(parsed, [
        "access_key",
        "kind",
        "schema_version",
        "secret_key",
      ]);
    } catch {
      throw new KlingCredentialError();
    }
    const credential = klingCredentialEnvelopeSchema.safeParse(snapshot);
    if (!credential.success) throw new KlingCredentialError();

    secretKeyBytes = new TextEncoder().encode(credential.data.secret_key);
    payloadBytes = new TextEncoder().encode(JSON.stringify({
      iss: credential.data.access_key,
      iat: issuedAtSeconds,
      nbf: issuedAtSeconds - KLING_JWT_NBF_ALLOWANCE_SECONDS,
      exp: issuedAtSeconds + KLING_JWT_TTL_SECONDS,
    }));
    const encodedPayload = Buffer.from(
      payloadBytes.buffer,
      payloadBytes.byteOffset,
      payloadBytes.byteLength,
    ).toString("base64url");
    signatureBytes = createHmac("sha256", secretKeyBytes)
      .update(KLING_JWT_ENCODED_HEADER, "ascii")
      .update(".", "ascii")
      .update(encodedPayload, "ascii")
      .digest();
    const encodedSignature = Buffer.from(
      signatureBytes.buffer,
      signatureBytes.byteOffset,
      signatureBytes.byteLength,
    ).toString("base64url");
    return `Bearer ${KLING_JWT_ENCODED_HEADER}.${encodedPayload}.${encodedSignature}`;
  } catch (error) {
    if (error instanceof KlingCredentialError) throw error;
    throw new KlingCredentialError();
  } finally {
    zeroBytes(envelope);
    if (secretKeyBytes !== undefined) zeroBytes(secretKeyBytes);
    if (payloadBytes !== undefined) zeroBytes(payloadBytes);
    if (signatureBytes !== undefined) zeroBytes(signatureBytes);
  }
}

function zeroBytes(bytes: Uint8Array): void {
  reflectApply(uint8ArrayFill, bytes, [0]);
}
