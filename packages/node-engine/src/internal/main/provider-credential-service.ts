import {
  credentialRefSchema,
  credentialPurposeSchema,
  providerProfileIdSchema,
  type CredentialPurpose,
  type CredentialRef,
  type ProviderProfileId,
} from "@onepix/model-ports";
import type { ProviderRemovalReservationId } from "@onepix/contracts";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

import {
  withProviderRemovalLease,
  type ProviderRemovalLeaseOptions,
} from "./provider-removal-lease.js";

const MAX_SECRET_BYTES = 65_536;
const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9.-]{0,63}$/u;
const KLING_KEY_PATTERN = /^[A-Za-z0-9._~+/=-]+$/u;

interface CredentialStore {
  loadStrict(): Promise<string | undefined>;
  save(plaintext: string): Promise<void>;
}

interface ProviderCredentialRetainedReferences {
  protectRemovalReservation(
    reservationId: ProviderRemovalReservationId,
  ): Promise<void>;
  releaseRemovalReservation(
    reservationId: ProviderRemovalReservationId,
  ): Promise<void>;
  renewRemovalReservation(
    reservationId: ProviderRemovalReservationId,
  ): Promise<void>;
  reserveCredentialRemoval(
    reference: CredentialRef,
  ): Promise<ProviderRemovalReservationId>;
}

interface ProviderCredentialRecordV1 {
  readonly credential_kind?: "api-key" | "kling-access-secret" | "volcengine-access-secret";
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
  readonly secret: string;
}

export type ProviderCredentialInput =
  | string
  | {
      readonly kind: "api-key";
      readonly secret: string;
    }
  | {
      readonly access_key: string;
      readonly kind: "kling-access-secret" | "volcengine-access-secret";
      readonly secret_key: string;
    };

interface ProviderCredentialBundleV1 {
  readonly records: Readonly<Record<CredentialRef, ProviderCredentialRecordV1>>;
  readonly schema_version: 1;
}

export interface ProviderCredentialSummary {
  readonly records: readonly {
    readonly credential_ref: CredentialRef;
    readonly profile_id: ProviderProfileId;
    readonly provider_id: string;
  }[];
  readonly schema_version: 1;
}

export class ProviderCredentialServiceError extends Error {
  readonly code: string;

  constructor(code: string, message = "Provider credential operation failed") {
    super(message);
    this.code = code;
    this.name = "ProviderCredentialServiceError";
  }
}

export class PersistentProviderCredentialService {
  readonly #credentials: CredentialStore;
  readonly #nextCredentialRef: () => string;
  readonly #retainedReferences: ProviderCredentialRetainedReferences;
  readonly #removalLeaseOptions:
    | Omit<ProviderRemovalLeaseOptions, "settleFailure">
    | undefined;
  readonly #knownRefs = new Set<CredentialRef>();
  #bundleExpected = false;
  #writes: Promise<void> = Promise.resolve();

  constructor(
    credentials: CredentialStore,
    nextCredentialRef: () => string,
    retainedReferences: ProviderCredentialRetainedReferences = {
      async protectRemovalReservation() {
        throw new TypeError("Provider credential removal is unavailable");
      },
      async releaseRemovalReservation() {},
      async renewRemovalReservation() {
        throw new TypeError("Provider credential removal is unavailable");
      },
      async reserveCredentialRemoval() {
        throw new TypeError("Provider credential removal is unavailable");
      },
    },
    removalLeaseOptions?: Omit<ProviderRemovalLeaseOptions, "settleFailure">,
  ) {
    this.#credentials = credentials;
    this.#nextCredentialRef = nextCredentialRef;
    this.#retainedReferences = retainedReferences;
    this.#removalLeaseOptions = removalLeaseOptions;
  }

  set(
    profileId: ProviderProfileId,
    providerId: string,
    credential: ProviderCredentialInput,
  ): Promise<CredentialRef> {
    const operation = this.#writes.then(() =>
      this.#performSet(profileId, providerId, credential)
    );
    this.#writes = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  removeUnreferenced(
    reference: CredentialRef,
    liveReferences: readonly CredentialRef[],
  ): Promise<boolean> {
    const operation = this.#writes.then(() =>
      this.#performRemoveUnreferenced(reference, liveReferences)
    );
    this.#writes = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  async resolve(
    reference: CredentialRef,
    purpose: CredentialPurpose,
  ): Promise<Uint8Array> {
    await this.#writes;
    const parsedReference = parseCredentialRef(reference);
    const parsedPurpose = parsePurpose(purpose);
    const bundle = await this.#loadBundle(parsedReference);
    const record = bundle.records[parsedReference];
    if (record === undefined) {
      throw failure("CREDENTIAL_NOT_FOUND");
    }
    if (
      record.profile_id !== parsedPurpose.profile_id ||
      record.provider_id !== parsedPurpose.provider_id ||
      parsedPurpose.authorization !== authorizationForRecord(record) && !(record.credential_kind === undefined && record.provider_id === "volcengine-agent-plan" && parsedPurpose.kind === "provider-http" && parsedPurpose.authorization === "api-key")
    ) {
      throw failure("CREDENTIAL_INVALID");
    }
    return new TextEncoder().encode(record.secret);
  }

  async configured(reference: CredentialRef): Promise<boolean> {
    await this.#writes;
    const parsedReference = parseCredentialRef(reference);
    const bundle = await this.#loadBundle(parsedReference);
    return bundle.records[parsedReference] !== undefined;
  }

  async summary(): Promise<ProviderCredentialSummary> {
    await this.#writes;
    const bundle = await this.#loadBundle();
    return Object.freeze({
      records: Object.freeze(
        Object.entries(bundle.records).map(([reference, record]) =>
          Object.freeze({
            credential_ref: reference as CredentialRef,
            profile_id: record.profile_id,
            provider_id: record.provider_id,
          })
        ),
      ),
      schema_version: 1,
    });
  }

  async #performSet(
    profileId: ProviderProfileId,
    providerId: string,
    credential: ProviderCredentialInput,
  ): Promise<CredentialRef> {
    const parsedProfileId = parseProfileId(profileId);
    const parsedProviderId = parseProviderId(providerId);
    const parsedCredential = parseCredentialInput(credential);
    if (parsedCredential.kind === "volcengine-access-secret" && parsedProviderId !== "volcengine-agent-plan") throw failure("CREDENTIAL_INVALID");

    const bundle = await this.#loadBundle();
    const reference = parseCredentialRef(this.#nextCredentialRef());
    if (bundle.records[reference] !== undefined) {
      throw failure("CREDENTIAL_INVALID");
    }
    const updated: ProviderCredentialBundleV1 = {
      records: {
        ...bundle.records,
        [reference]: {
          ...(parsedCredential.kind === undefined
            ? {}
            : { credential_kind: parsedCredential.kind }),
          profile_id: parsedProfileId,
          provider_id: parsedProviderId,
          secret: parsedCredential.secret,
        },
      },
      schema_version: 1,
    };
    try {
      await this.#credentials.save(JSON.stringify(updated));
    } catch (error) {
      throw mapCredentialFailure(error);
    }
    this.#knownRefs.add(reference);
    this.#bundleExpected = true;
    return reference;
  }

  async #performRemoveUnreferenced(
    referenceValue: CredentialRef,
    liveReferenceValues: readonly CredentialRef[],
  ): Promise<boolean> {
    let reference: CredentialRef;
    let liveReferences: readonly CredentialRef[];
    try {
      reference = parseCredentialRef(referenceValue);
      if (!Array.isArray(liveReferenceValues)) {
        throw failure("CREDENTIAL_INVALID");
      }
      liveReferences = liveReferenceValues.map(parseCredentialRef);
    } catch {
      return false;
    }
    if (liveReferences.includes(reference)) return false;
    let reservationId: ProviderRemovalReservationId;
    try {
      reservationId = await this.#retainedReferences.reserveCredentialRemoval(
        reference,
      );
    } catch {
      return false;
    }
    try {
      let originalBundle: ProviderCredentialBundleV1 | undefined;
      let deletionAttempted = false;
      let recoveryState:
        | "coherent"
        | "incoherent"
        | "not-needed"
        | "restoring" = "not-needed";
      const settleFailure = async (): Promise<
        "safe-to-release" | "unsafe-to-release"
      > => {
        if (recoveryState === "incoherent" || recoveryState === "restoring") {
          return "unsafe-to-release";
        }
        if (recoveryState === "coherent") return "safe-to-release";
        if (!deletionAttempted) return "safe-to-release";
        if (originalBundle === undefined) return "unsafe-to-release";
        recoveryState = "restoring";
        try {
          await this.#credentials.save(JSON.stringify(originalBundle));
          this.#knownRefs.add(reference);
          this.#bundleExpected = true;
          recoveryState = "coherent";
          return "safe-to-release";
        } catch {
          recoveryState = "incoherent";
          return "unsafe-to-release";
        }
      };
      return await withProviderRemovalLease(
        this.#retainedReferences,
        reservationId,
        async (signal) => {
          let bundle: ProviderCredentialBundleV1;
          try {
            bundle = await this.#loadBundle(reference);
          } catch {
            return false;
          }
          originalBundle = bundle;
          signal.throwIfAborted();
          if (bundle.records[reference] === undefined) return false;
          const records: Record<CredentialRef, ProviderCredentialRecordV1> = {
            ...bundle.records,
          };
          delete records[reference];
          await this.#retainedReferences.renewRemovalReservation(
            reservationId,
          );
          signal.throwIfAborted();
          deletionAttempted = true;
          await this.#credentials.save(JSON.stringify({
            records,
            schema_version: 1,
          } satisfies ProviderCredentialBundleV1));
          signal.throwIfAborted();
          this.#knownRefs.delete(reference);
          this.#bundleExpected = true;
          return true;
        },
        {
          ...this.#removalLeaseOptions,
          settleFailure,
        },
      );
    } catch {
      return false;
    }
  }

  async #loadBundle(
    expectedReference?: CredentialRef,
  ): Promise<ProviderCredentialBundleV1> {
    let serialized: string | undefined;
    try {
      serialized = await this.#credentials.loadStrict();
    } catch (error) {
      throw mapCredentialFailure(error);
    }
    if (serialized === undefined) {
      if (
        this.#bundleExpected ||
        (expectedReference !== undefined &&
          this.#knownRefs.has(expectedReference))
      ) {
        throw failure("CREDENTIAL_PERSISTENCE_FAILED");
      }
      return emptyBundle();
    }
    this.#bundleExpected = true;
    try {
      return parseBundle(JSON.parse(serialized));
    } catch {
      throw failure("CREDENTIAL_PERSISTENCE_FAILED");
    }
  }
}

function emptyBundle(): ProviderCredentialBundleV1 {
  return { records: {}, schema_version: 1 };
}

export function validateProviderCredentialBundle(serialized: string): void {
  parseBundle(JSON.parse(serialized));
}

function parseBundle(value: unknown): ProviderCredentialBundleV1 {
  if (!hasExactKeys(value, ["records", "schema_version"])) {
    throw new TypeError("Invalid bundle");
  }
  if (value.schema_version !== 1 || !isPlainRecord(value.records)) {
    throw new TypeError("Invalid bundle");
  }
  const records: Record<CredentialRef, ProviderCredentialRecordV1> = {};
  for (const [candidateReference, candidateRecord] of Object.entries(
    value.records,
  )) {
    const reference = parseCredentialRef(candidateReference);
    const bearer = hasExactKeys(candidateRecord, [
      "profile_id",
      "provider_id",
      "secret",
    ]);
    const tagged = hasExactKeys(candidateRecord, [
      "credential_kind",
      "profile_id",
      "provider_id",
      "secret",
    ]);
    if (!bearer && !tagged) {
      throw new TypeError("Invalid bundle");
    }
    const secret = candidateRecord.secret;
    if (
      typeof secret !== "string" ||
      secret.length === 0 ||
      utf8ByteLength(secret) > MAX_SECRET_BYTES
    ) {
      throw new TypeError("Invalid bundle");
    }
    const credentialKind = candidateRecord.credential_kind;
    if (tagged) {
      if (
        credentialKind !== "api-key" &&
        credentialKind !== "kling-access-secret" && credentialKind !== "volcengine-access-secret"
      ) {
        throw new TypeError("Invalid bundle");
      }
      if (credentialKind === "kling-access-secret" || credentialKind === "volcengine-access-secret") parseKlingEnvelope(secret, credentialKind);
    }
    records[reference] = {
      ...(credentialKind === "api-key" || credentialKind === "kling-access-secret" || credentialKind === "volcengine-access-secret"
        ? { credential_kind: credentialKind }
        : {}),
      profile_id: parseProfileId(candidateRecord.profile_id),
      provider_id: parseProviderId(candidateRecord.provider_id),
      secret,
    };
  }
  return { records, schema_version: 1 };
}

function parseCredentialInput(input: unknown): {
  readonly kind?: "api-key" | "kling-access-secret" | "volcengine-access-secret";
  readonly secret: string;
} {
  if (typeof input === "string") {
    if (input.length === 0 || utf8ByteLength(input) > MAX_SECRET_BYTES) {
      throw failure("CREDENTIAL_INVALID");
    }
    return { secret: input };
  }
  if (hasExactKeys(input, ["kind", "secret"])) {
    if (
      input.kind !== "api-key" ||
      typeof input.secret !== "string" ||
      input.secret.length === 0 ||
      utf8ByteLength(input.secret) > MAX_SECRET_BYTES
    ) {
      throw failure("CREDENTIAL_INVALID");
    }
    return { kind: "api-key", secret: input.secret };
  }
  if (!hasExactKeys(input, ["access_key", "kind", "secret_key"])) {
    throw failure("CREDENTIAL_INVALID");
  }
  const accessKey = input.access_key;
  const secretKey = input.secret_key;
  if (
    (input.kind !== "kling-access-secret" && input.kind !== "volcengine-access-secret") ||
    typeof accessKey !== "string" ||
    typeof secretKey !== "string" ||
    accessKey.length < 1 ||
    accessKey.length > 256 ||
    !KLING_KEY_PATTERN.test(accessKey) ||
    secretKey.length < 1 ||
    secretKey.length > 512 ||
    !KLING_KEY_PATTERN.test(secretKey)
  ) {
    throw failure("CREDENTIAL_INVALID");
  }
  const serialized = JSON.stringify({
    access_key: accessKey,
    kind: input.kind,
    schema_version: 1,
    secret_key: secretKey,
  });
  const temporary = new TextEncoder().encode(serialized);
  try {
    if (temporary.byteLength > 2_048) throw failure("CREDENTIAL_INVALID");
  } finally {
    temporary.fill(0);
  }
  return { kind: input.kind, secret: serialized };
}

function parseKlingEnvelope(serialized: string, kind: "kling-access-secret" | "volcengine-access-secret" = "kling-access-secret"): void {
  let parsed: unknown;
  try {
    parsed = parseWithoutDuplicateKeys(serialized, false);
  } catch {
    throw new TypeError("Invalid bundle");
  }
  if (!hasExactKeys(parsed, [
    "access_key",
    "kind",
    "schema_version",
    "secret_key",
  ])) {
    throw new TypeError("Invalid bundle");
  }
  if (
    parsed.kind !== kind ||
    parsed.schema_version !== 1 ||
    typeof parsed.access_key !== "string" ||
    typeof parsed.secret_key !== "string" ||
    parsed.access_key.length < 1 ||
    parsed.access_key.length > 256 ||
    !KLING_KEY_PATTERN.test(parsed.access_key) ||
    parsed.secret_key.length < 1 ||
    parsed.secret_key.length > 512 ||
    !KLING_KEY_PATTERN.test(parsed.secret_key)
  ) {
    throw new TypeError("Invalid bundle");
  }
}

function parsePurpose(value: unknown): CredentialPurpose {
  const parsed = credentialPurposeSchema.safeParse(value);
  if (!parsed.success) {
    throw failure("CREDENTIAL_INVALID");
  }
  return parsed.data;
}

function authorizationForRecord(
  record: ProviderCredentialRecordV1,
): CredentialPurpose["authorization"] {
  return record.credential_kind === "volcengine-access-secret" ? "volcengine-access-secret" : record.credential_kind === "api-key" ? "api-key" : "bearer";
}

function parseCredentialRef(value: unknown): CredentialRef {
  const result = credentialRefSchema.safeParse(value);
  if (!result.success) {
    throw failure("CREDENTIAL_INVALID");
  }
  return result.data;
}

function parseProfileId(value: unknown): ProviderProfileId {
  const result = providerProfileIdSchema.safeParse(value);
  if (!result.success) {
    throw failure("CREDENTIAL_INVALID");
  }
  return result.data;
}

function parseProviderId(value: unknown): string {
  if (typeof value !== "string" || !PROVIDER_ID_PATTERN.test(value)) {
    throw failure("CREDENTIAL_INVALID");
  }
  return value;
}

function mapCredentialFailure(error: unknown): ProviderCredentialServiceError {
  if (
    isErrorWithCode(error) &&
    error.code === "CREDENTIAL_ENCRYPTION_UNAVAILABLE"
  ) {
    return failure("CREDENTIAL_ENCRYPTION_UNAVAILABLE");
  }
  return failure("CREDENTIAL_PERSISTENCE_FAILED");
}

function failure(code: string): ProviderCredentialServiceError {
  return new ProviderCredentialServiceError(code);
}

function isErrorWithCode(error: unknown): error is { readonly code: string } {
  return error !== null &&
    typeof error === "object" &&
    typeof Reflect.get(error, "code") === "string";
}

function hasExactKeys(
  value: unknown,
  expected: readonly string[],
): value is Record<string, unknown> {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value).sort();
  return keys.length === expected.length &&
    keys.every((key, index) => key === [...expected].sort()[index]);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
