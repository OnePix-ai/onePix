import {
  credentialRefSchema,
  providerProfileIdSchema,
  type CredentialPurpose,
  type CredentialRef,
  type ProviderProfileId,
} from "@onepix/model-ports";

const MAX_SECRET_LENGTH = 65_536;
const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9.-]{0,63}$/u;

interface CredentialStore {
  load(): Promise<string | undefined>;
  loadStrict?(): Promise<string | undefined>;
  save(plaintext: string): Promise<void>;
}

interface ProviderCredentialRecordV1 {
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
  readonly secret: string;
}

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
  readonly #knownRefs = new Set<CredentialRef>();
  #bundleExpected = false;
  #writes: Promise<void> = Promise.resolve();

  constructor(
    credentials: CredentialStore,
    nextCredentialRef: () => string,
  ) {
    this.#credentials = credentials;
    this.#nextCredentialRef = nextCredentialRef;
  }

  set(
    profileId: ProviderProfileId,
    providerId: string,
    secret: string,
  ): Promise<CredentialRef> {
    const operation = this.#writes.then(() =>
      this.#performSet(profileId, providerId, secret)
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
      record.provider_id !== parsedPurpose.provider_id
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
    secret: string,
  ): Promise<CredentialRef> {
    const parsedProfileId = parseProfileId(profileId);
    const parsedProviderId = parseProviderId(providerId);
    if (
      typeof secret !== "string" ||
      secret.length === 0 ||
      secret.length > MAX_SECRET_LENGTH
    ) {
      throw failure("CREDENTIAL_INVALID");
    }

    const bundle = await this.#loadBundle();
    const reference = parseCredentialRef(this.#nextCredentialRef());
    if (bundle.records[reference] !== undefined) {
      throw failure("CREDENTIAL_INVALID");
    }
    const updated: ProviderCredentialBundleV1 = {
      records: {
        ...bundle.records,
        [reference]: {
          profile_id: parsedProfileId,
          provider_id: parsedProviderId,
          secret,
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

  async #loadBundle(
    expectedReference?: CredentialRef,
  ): Promise<ProviderCredentialBundleV1> {
    let serialized: string | undefined;
    try {
      serialized = this.#credentials.loadStrict === undefined
        ? await this.#credentials.load()
        : await this.#credentials.loadStrict();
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
    if (!hasExactKeys(candidateRecord, ["profile_id", "provider_id", "secret"])) {
      throw new TypeError("Invalid bundle");
    }
    const secret = candidateRecord.secret;
    if (
      typeof secret !== "string" ||
      secret.length === 0 ||
      secret.length > MAX_SECRET_LENGTH
    ) {
      throw new TypeError("Invalid bundle");
    }
    records[reference] = {
      profile_id: parseProfileId(candidateRecord.profile_id),
      provider_id: parseProviderId(candidateRecord.provider_id),
      secret,
    };
  }
  return { records, schema_version: 1 };
}

function parsePurpose(value: unknown): CredentialPurpose {
  if (
    !hasExactKeys(value, [
      "authorization",
      "kind",
      "profile_id",
      "provider_id",
    ]) ||
    value.authorization !== "bearer" ||
    value.kind !== "provider-http"
  ) {
    throw failure("CREDENTIAL_INVALID");
  }
  return {
    authorization: "bearer",
    kind: "provider-http",
    profile_id: parseProfileId(value.profile_id),
    provider_id: parseProviderId(value.provider_id),
  };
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
