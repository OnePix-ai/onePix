import { z } from "zod";
import {
  credentialRefSchema,
  providerProfileIdSchema,
  type CredentialPurpose,
  type CredentialRef,
} from "@onepix/model-ports";
import {
  utilityCommandSchema,
  type UtilityCommand,
} from "@onepix/contracts";

const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9.-]{0,63}$/u;
const CREDENTIAL_REQUEST_ID_PATTERN =
  /^credential_request_[a-z0-9]{26}$/u;
const CREDENTIAL_BRIDGE_COMMAND_ID_PATTERN =
  /^credential_bridge_[a-z0-9]{26}$/u;
const MAX_SECRET_BYTES = 65_536;

export const credentialBridgeRequestIdSchema = z.string()
  .max(128)
  .regex(CREDENTIAL_REQUEST_ID_PATTERN);

export const credentialBridgeCommandRequestIdSchema = z.string()
  .max(128)
  .regex(CREDENTIAL_BRIDGE_COMMAND_ID_PATTERN);

export const credentialBridgeCommandSchema = z.object({
  request_id: credentialBridgeCommandRequestIdSchema,
  schema_version: z.literal(1),
  timestamp: z.iso.datetime({ offset: true }),
  type: z.literal("credential.bridge"),
}).strict();

const credentialPurposeSchema = z.object({
  authorization: z.literal("bearer"),
  kind: z.literal("provider-http"),
  profile_id: providerProfileIdSchema,
  provider_id: z.string().regex(PROVIDER_ID_PATTERN),
}).strict();

export const credentialBridgeRequestSchema = z.discriminatedUnion("type", [
  z.object({
    purpose: credentialPurposeSchema,
    reference: credentialRefSchema,
    request_id: credentialBridgeRequestIdSchema,
    type: z.literal("credential.resolve"),
  }).strict(),
  z.object({
    request_id: credentialBridgeRequestIdSchema,
    type: z.literal("credential.cancel"),
  }).strict(),
]);

export const credentialBridgeFailureCodeSchema = z.enum([
  "CREDENTIAL_ENCRYPTION_UNAVAILABLE",
  "CREDENTIAL_INVALID",
  "CREDENTIAL_NOT_FOUND",
  "CREDENTIAL_PERSISTENCE_FAILED",
  "CREDENTIAL_RESOLUTION_FAILED",
]);

export const credentialBridgeResponseSchema = z.discriminatedUnion("type", [
  z.object({
    request_id: credentialBridgeRequestIdSchema,
    secret: z.instanceof(Uint8Array).refine(
      (secret) =>
        secret.byteLength > 0 &&
        secret.byteLength <= MAX_SECRET_BYTES &&
        isValidUtf8(secret),
    ),
    type: z.literal("credential.resolved"),
  }).strict(),
  z.object({
    error: z.object({
      code: credentialBridgeFailureCodeSchema,
      message: z.literal("Provider credential operation failed"),
    }).strict(),
    request_id: credentialBridgeRequestIdSchema,
    type: z.literal("credential.failed"),
  }).strict(),
]);

function isValidUtf8(value: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(value);
    return true;
  } catch {
    return false;
  }
}

export type CredentialBridgeRequest = z.infer<
  typeof credentialBridgeRequestSchema
>;
export type CredentialBridgeResponse = z.infer<
  typeof credentialBridgeResponseSchema
>;
export type CredentialBridgeCommand = Extract<
  UtilityCommand,
  { type: "credential.bridge" }
>;

type CredentialBridgePortListener = (...args: unknown[]) => void;

export interface CredentialBridgeMessagePort {
  close(): void;
  off(
    event: "close" | "message",
    listener: CredentialBridgePortListener,
  ): void;
  on(
    event: "close" | "message",
    listener: CredentialBridgePortListener,
  ): void;
  postMessage(message: unknown): void;
  start(): void;
}

export function createCredentialBridgeCommand(
  requestId: string,
  clock: { now(): Date },
): CredentialBridgeCommand {
  const parsedRequestId = credentialBridgeCommandRequestIdSchema.parse(
    requestId,
  );
  const command = credentialBridgeCommandSchema.parse({
    request_id: parsedRequestId,
    schema_version: 1,
    timestamp: clock.now().toISOString(),
    type: "credential.bridge",
  });
  utilityCommandSchema.parse(command);
  return command;
}

export function createCredentialResolveRequest(
  requestId: string,
  reference: CredentialRef,
  purpose: CredentialPurpose,
): Extract<CredentialBridgeRequest, { type: "credential.resolve" }> {
  const request = credentialBridgeRequestSchema.parse({
    purpose,
    reference,
    request_id: requestId,
    type: "credential.resolve",
  });
  if (request.type !== "credential.resolve") {
    throw new TypeError("Invalid credential resolve request");
  }
  return request;
}
