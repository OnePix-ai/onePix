import { createHash } from "node:crypto";
import { isProxy } from "node:util/types";

import {
  credentialRefSchema,
  generationArtifactRefSchema,
  generationTaskIdSchema,
  modelDescriptorSchema,
  opaqueExternalTaskRefSchema,
  providerProfileIdSchema,
  providerSnapshotIdSchema,
  ProviderOperationError,
  safeProviderProfileSchema,
  safeProviderProfileV4Schema,
  type CredentialRef,
  type GenerationArtifactRef,
  type GenerationTaskId,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type ProviderProfileId,
  type ProviderSnapshotId,
  type SafeProviderProfile,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import { z } from "zod";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { verifyProviderConfigSnapshot } from "../core/snapshot.js";
import {
  directMediaOperationSchema,
  directMediaProtocolBindingSchema,
  verifyDirectMediaProtocolBinding,
  type DirectMediaOperation,
  type DirectMediaProtocolBinding,
} from "./contracts.js";

const MAX_BINDINGS = 4_096;
const MAX_SNAPSHOT_DEPTH = 64;
const MAX_SNAPSHOT_NODES = 100_000;
const MAX_ARRAY_ITEMS = 10_000;
const MAX_STRING_LENGTH = 1_048_576;
const LEGACY_SCHEMA_VERSION = 1 as const;
const SCHEMA_VERSION = 2 as const;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const trustedDocuments = new WeakSet<object>();
const trustedRecoveries = new WeakSet<object>();

export const directMediaTaskBindingStateSchema = z.enum([
  "submitted",
  "polling",
  "detached",
]);
export type DirectMediaTaskBindingState = z.infer<
  typeof directMediaTaskBindingStateSchema
>;

export interface DirectMediaTaskIdentity {
  readonly external_task_ref: string;
  readonly model_id: string;
  readonly model_version: string;
  readonly profile_id: ProviderProfileId;
  readonly protocol_digest: string;
  readonly provider_id: string;
  readonly snapshot_id: ProviderSnapshotId;
  readonly task_id: GenerationTaskId;
}

export interface DirectMediaTaskProfileSnapshot {
  readonly digest: string;
  readonly value: SafeProviderProfileV4;
}

export interface DirectMediaTaskModelSnapshot {
  readonly digest: string;
  readonly value: ModelDescriptor;
}

export interface DirectMediaRegistrySnapshotIdentity {
  readonly digest: string;
  readonly snapshot_id: ProviderSnapshotId;
}

export interface DirectMediaTaskRecovery {
  readonly binding_digest: string;
  readonly credential_ref: CredentialRef;
  readonly identity: DirectMediaTaskIdentity;
  readonly model: DirectMediaTaskModelSnapshot;
  readonly operation?: DirectMediaOperation;
  readonly profile: DirectMediaTaskProfileSnapshot;
  readonly protocol: DirectMediaProtocolBinding;
  readonly registry_snapshot: DirectMediaRegistrySnapshotIdentity;
  readonly schema_version: typeof SCHEMA_VERSION;
  readonly state: DirectMediaTaskBindingState;
}

export interface DirectMediaTaskBindingDocument {
  readonly bindings: readonly DirectMediaTaskRecovery[];
  readonly schema_version: typeof SCHEMA_VERSION;
}

interface StoredDirectMediaTaskBindingDocument {
  readonly bindings: readonly (
    DirectMediaTaskRecovery | LegacyDirectMediaTaskRecovery
  )[];
  readonly schema_version: typeof SCHEMA_VERSION;
}

export interface DirectMediaTaskBindInput {
  readonly credential_ref: CredentialRef;
  readonly external_task_ref: string;
  readonly model: ModelDescriptor;
  readonly operation?: DirectMediaOperation;
  readonly profile: SafeProviderProfileV4;
  readonly protocol: DirectMediaProtocolBinding;
  readonly snapshot: ProviderConfigSnapshot;
  readonly task_id: GenerationTaskId;
}

export interface DirectMediaTaskTransition {
  readonly expected_state: DirectMediaTaskBindingState;
  readonly identity: DirectMediaTaskIdentity;
  readonly next_state: DirectMediaTaskBindingState;
}

export interface DirectMediaTaskRecoveryQuery {
  readonly snapshot: ProviderConfigSnapshot;
  readonly task_id: GenerationTaskId;
}

export type DirectMediaTaskTerminalObservation =
  | {
      readonly artifact: GenerationArtifactRef;
      readonly kind: "output";
    }
  | {
      readonly digest: string;
      readonly kind: "safe-failure";
      readonly task_id: GenerationTaskId;
    };

export interface DirectMediaTaskCompletion {
  readonly expected_state: DirectMediaTaskBindingState;
  readonly identity: DirectMediaTaskIdentity;
  /** A persistence implementation must validate this only after the terminal fact is durable. */
  readonly observation: DirectMediaTaskTerminalObservation;
}

export interface DirectMediaTaskBindingStore {
  bind(input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery>;
  findRecoverableByTaskSnapshot?(
    input: DirectMediaTaskRecoveryQuery,
  ): Promise<readonly DirectMediaTaskRecovery[]>;
  require(input: DirectMediaTaskIdentity): Promise<DirectMediaTaskRecovery>;
  transition(input: DirectMediaTaskTransition): Promise<DirectMediaTaskRecovery>;
  complete(input: DirectMediaTaskCompletion): Promise<DirectMediaTaskRecovery>;
}

export interface DirectMediaTaskBindingPersistence {
  load(): Promise<unknown | undefined>;
  update(transform: (current: unknown | undefined) => unknown): Promise<void>;
}

export interface DirectMediaTaskTerminalObservationVerifier {
  isDurable(observation: DirectMediaTaskTerminalObservation): Promise<boolean>;
}

export class DefaultDirectMediaTaskBindingStore
implements DirectMediaTaskBindingStore {
  readonly #persistence: DirectMediaTaskBindingPersistence;
  readonly #terminalObservations: DirectMediaTaskTerminalObservationVerifier;

  constructor(
    persistence: DirectMediaTaskBindingPersistence,
    terminalObservations: DirectMediaTaskTerminalObservationVerifier,
  ) {
    this.#persistence = persistence;
    this.#terminalObservations = terminalObservations;
  }

  async bind(input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery> {
    return storeOperation(async () => {
      const recovery = createDirectMediaTaskRecovery(input);
      const key = directMediaTaskIdentityKey(recovery);
      await this.#persistence.update((current) => {
        const document = parseStoredDocument(current);
        if (document.bindings.some(
          (candidate) => identityKey(candidate.identity) === key,
        )) {
          throw invalidBinding();
        }
        return createStoredDocument([
          ...document.bindings,
          recovery,
        ]);
      });
      return recovery;
    });
  }

  async findRecoverableByTaskSnapshot(
    input: DirectMediaTaskRecoveryQuery,
  ): Promise<readonly DirectMediaTaskRecovery[]> {
    return storeOperation(async () => {
      const query = verifyDirectMediaTaskRecoveryQuery(input);
      let document: StoredDirectMediaTaskBindingDocument | undefined;
      await this.#persistence.update((current) => {
        const stored = parseStoredDocument(current);
        const legacySnapshotId = projectedLegacySnapshotId(query.snapshot);
        document = createStoredDocument(stored.bindings.map((binding) => {
          if (
            binding.schema_version !== LEGACY_SCHEMA_VERSION ||
            binding.identity.task_id !== query.task_id
          ) return binding;
          if (binding.identity.snapshot_id !== legacySnapshotId) {
            throw invalidBinding();
          }
          return migrateLegacyRecovery(binding, query.snapshot);
        }));
        return document;
      });
      if (document === undefined) throw invalidBinding();
      return Object.freeze(document.bindings.filter(isCurrentStoredRecovery).filter((candidate) =>
        candidate.schema_version === SCHEMA_VERSION &&
        candidate.identity.task_id === query.task_id &&
        candidate.identity.snapshot_id === query.snapshot.snapshot_id &&
        (candidate.state === "submitted" || candidate.state === "polling")
      ));
    });
  }

  async require(input: DirectMediaTaskIdentity): Promise<DirectMediaTaskRecovery> {
    return storeOperation(async () => requireDirectMediaTaskRecovery(
      currentDocument(parseStoredDocument(await this.#persistence.load())),
      input,
    ));
  }

  async transition(
    input: DirectMediaTaskTransition,
  ): Promise<DirectMediaTaskRecovery> {
    return storeOperation(async () => {
      const transition = verifyDirectMediaTaskTransition(input);
      let updated: DirectMediaTaskRecovery | undefined;
      await this.#persistence.update((current) => {
        const document = parseStoredDocument(current);
        const recovery = requireDirectMediaTaskRecovery(
          currentDocument(document),
          transition.identity,
        );
        updated = transitionDirectMediaTaskRecovery(recovery, transition);
        return replaceRecovery(document, updated);
      });
      if (updated === undefined) throw invalidBinding();
      return updated;
    });
  }

  async complete(
    input: DirectMediaTaskCompletion,
  ): Promise<DirectMediaTaskRecovery> {
    return storeOperation(async () => {
      const completion = verifyDirectMediaTaskCompletion(input);
      let durable = false;
      try {
        durable = await this.#terminalObservations.isDurable(
          completion.observation,
        );
      } catch {
        throw invalidBinding();
      }
      if (!durable) throw invalidBinding();
      let completed: DirectMediaTaskRecovery | undefined;
      await this.#persistence.update((current) => {
        const document = parseStoredDocument(current);
        const recovery = requireDirectMediaTaskRecovery(
          currentDocument(document),
          completion.identity,
        );
        if (recovery.state !== completion.expected_state) throw invalidBinding();
        completed = recovery;
        const key = directMediaTaskIdentityKey(recovery);
        return createStoredDocument(
          document.bindings.filter(
            (candidate) => identityKey(candidate.identity) !== key,
          ),
        );
      });
      if (completed === undefined) throw invalidBinding();
      return completed;
    });
  }
}

const identityObjectSchema = z.object({
  external_task_ref: opaqueExternalTaskRefSchema,
  model_id: z.string().min(1).max(128),
  model_version: z.string().min(1).max(128),
  profile_id: providerProfileIdSchema,
  protocol_digest: z.string().regex(SHA256_PATTERN),
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  snapshot_id: providerSnapshotIdSchema,
  task_id: generationTaskIdSchema,
}).strict();

const taskProfileSnapshotObjectSchema = z.object({
  digest: z.string().regex(SHA256_PATTERN),
  value: safeProviderProfileV4Schema,
}).strict();

const legacyTaskProfileSnapshotObjectSchema = z.object({
  digest: z.string().regex(SHA256_PATTERN),
  value: safeProviderProfileSchema,
}).strict();

const taskModelSnapshotObjectSchema = z.object({
  digest: z.string().regex(SHA256_PATTERN),
  value: modelDescriptorSchema,
}).strict();

const registrySnapshotIdentityObjectSchema = z.object({
  digest: z.string().regex(SHA256_PATTERN),
  snapshot_id: providerSnapshotIdSchema,
}).strict();

const recoveryObjectSchema = z.object({
  binding_digest: z.string().regex(SHA256_PATTERN),
  credential_ref: credentialRefSchema,
  identity: identityObjectSchema,
  model: taskModelSnapshotObjectSchema,
  operation: directMediaOperationSchema.optional(),
  profile: taskProfileSnapshotObjectSchema,
  protocol: directMediaProtocolBindingSchema,
  registry_snapshot: registrySnapshotIdentityObjectSchema,
  schema_version: z.literal(SCHEMA_VERSION),
  state: directMediaTaskBindingStateSchema,
}).strict();

const legacyRecoveryObjectSchema = recoveryObjectSchema.extend({
  profile: legacyTaskProfileSnapshotObjectSchema,
  schema_version: z.literal(LEGACY_SCHEMA_VERSION),
}).strict();

const bindInputObjectSchema = z.object({
  credential_ref: credentialRefSchema,
  external_task_ref: opaqueExternalTaskRefSchema,
  model: modelDescriptorSchema,
  operation: directMediaOperationSchema.optional(),
  profile: safeProviderProfileV4Schema,
  protocol: directMediaProtocolBindingSchema,
  snapshot: z.unknown(),
  task_id: generationTaskIdSchema,
}).strict();

const documentObjectSchema = z.object({
  bindings: z.array(z.unknown()).max(MAX_BINDINGS),
  schema_version: z.literal(SCHEMA_VERSION),
}).strict();

const legacyDocumentObjectSchema = z.object({
  bindings: z.array(z.unknown()).max(MAX_BINDINGS),
  schema_version: z.literal(LEGACY_SCHEMA_VERSION),
}).strict();

const transitionObjectSchema = z.object({
  expected_state: directMediaTaskBindingStateSchema,
  identity: identityObjectSchema,
  next_state: directMediaTaskBindingStateSchema,
}).strict();

const recoveryQueryObjectSchema = z.object({
  snapshot: z.unknown(),
  task_id: generationTaskIdSchema,
}).strict();

const terminalObservationObjectSchema = z.discriminatedUnion("kind", [
  z.object({
    artifact: generationArtifactRefSchema,
    kind: z.literal("output"),
  }).strict(),
  z.object({
    digest: z.string().regex(SHA256_PATTERN),
    kind: z.literal("safe-failure"),
    task_id: generationTaskIdSchema,
  }).strict(),
]);

const completionObjectSchema = z.object({
  expected_state: directMediaTaskBindingStateSchema,
  identity: identityObjectSchema,
  observation: terminalObservationObjectSchema,
}).strict();

export function createDirectMediaTaskRecovery(
  inputValue: DirectMediaTaskBindInput,
): DirectMediaTaskRecovery {
  return guardBinding(() => {
    const input = bindInputObjectSchema.parse(snapshotData(inputValue));
    const registrySnapshot = verifyProviderConfigSnapshot(input.snapshot);
    const profile = freezeValue(input.profile) as SafeProviderProfileV4;
    const model = freezeValue(input.model) as ModelDescriptor;
    const protocol = verifyDirectMediaProtocolBinding(input.protocol);
    const profileDigest = digestProfile(profile);
    const modelDigest = digestModel(model);

    const registryProfiles = registrySnapshot.profiles.filter(
      (candidate) => digestProfile(candidate) === profileDigest,
    );
    const profileModels = profile.models.filter(
      (candidate) => digestModel(candidate) === modelDigest,
    );
    if (
      registryProfiles.length !== 1 ||
      canonicalProviderJson(registryProfiles[0]) !== canonicalProviderJson(profile) ||
      profileModels.length !== 1 ||
      canonicalProviderJson(profileModels[0]) !== canonicalProviderJson(model)
    ) {
      throw invalidBinding();
    }

    const registryDigest = snapshotDigest(registrySnapshot.snapshot_id);
    const body: DirectMediaTaskRecoveryBody = {
      credential_ref: input.credential_ref,
      identity: {
        external_task_ref: input.external_task_ref,
        model_id: model.model_id,
        model_version: model.version,
        profile_id: profile.profile_id,
        protocol_digest: protocol.digest,
        provider_id: profile.provider_id,
        snapshot_id: registrySnapshot.snapshot_id,
        task_id: input.task_id,
      },
      model: { digest: modelDigest, value: model },
      ...(input.operation === undefined ? {} : { operation: input.operation }),
      profile: { digest: profileDigest, value: profile },
      protocol,
      registry_snapshot: {
        digest: registryDigest,
        snapshot_id: registrySnapshot.snapshot_id,
      },
      schema_version: SCHEMA_VERSION,
      state: "submitted",
    };
    return verifyRecoveryInternal({
      ...body,
      binding_digest: digestRecoveryBody(body),
    });
  });
}

export function verifyDirectMediaTaskRecovery(value: unknown): DirectMediaTaskRecovery {
  return guardBinding(() => verifyRecoveryInternal(value));
}

export function directMediaTaskProfileDigest(value: SafeProviderProfileV4): string {
  return guardBinding(() => {
    const profile = safeProviderProfileV4Schema.parse(
      snapshotData(value),
    ) as SafeProviderProfileV4;
    return digestProfile(profile);
  });
}

export function directMediaTaskModelDigest(value: ModelDescriptor): string {
  return guardBinding(() => {
    const model = modelDescriptorSchema.parse(snapshotData(value)) as ModelDescriptor;
    return digestModel(model);
  });
}

export function directMediaTaskBindingDigest(value: DirectMediaTaskRecovery): string {
  return guardBinding(() => {
    const recovery = recoveryObjectSchema.parse(snapshotData(value));
    return digestRecoveryBody(recoveryBody(recovery));
  });
}

export function createDirectMediaTaskBindingDocument(
  bindings: readonly DirectMediaTaskRecovery[],
): DirectMediaTaskBindingDocument {
  return guardBinding(() => createVerifiedDocument(
    ownArrayValues(bindings).map(verifyRecoveryInternal),
  ));
}

export function verifyDirectMediaTaskBindingDocument(
  value: unknown,
): DirectMediaTaskBindingDocument {
  return guardBinding(() => {
    if (isTrustedObject(value, trustedDocuments)) {
      return value as DirectMediaTaskBindingDocument;
    }
    const document = documentObjectSchema.parse(snapshotData(value));
    const records = document.bindings.map(verifyRecoveryInternal);
    return createVerifiedDocument(records);
  });
}

function createVerifiedDocument(
  records: DirectMediaTaskRecovery[],
): DirectMediaTaskBindingDocument {
    const keys = new Set<string>();
    for (const record of records) {
      const key = identityKey(record.identity);
      if (keys.has(key)) throw invalidBinding();
      keys.add(key);
    }
    records.sort((left, right) => compareIdentityKeys(left.identity, right.identity));
    const verified = Object.freeze({
      bindings: Object.freeze(records),
      schema_version: SCHEMA_VERSION,
    });
    trustedDocuments.add(verified);
    return verified;
}

function parseStoredDocument(
  value: unknown | undefined,
): StoredDirectMediaTaskBindingDocument {
  if (value === undefined) return createStoredDocument([]);
  const fresh = snapshotData(value);
  const current = documentObjectSchema.safeParse(fresh);
  if (current.success) {
    return createStoredDocument(current.data.bindings.map((binding) => {
      const version = isPlainSnapshotRecord(binding)
        ? binding.schema_version
        : undefined;
      if (version === SCHEMA_VERSION) return verifyRecoveryInternal(binding);
      if (version === LEGACY_SCHEMA_VERSION) return verifyLegacyRecoveryInternal(binding);
      throw invalidBinding();
    }));
  }
  const legacy = legacyDocumentObjectSchema.parse(fresh);
  return createStoredDocument(legacy.bindings.map(verifyLegacyRecoveryInternal));
}

function createStoredDocument(
  bindings: readonly (DirectMediaTaskRecovery | LegacyDirectMediaTaskRecovery)[],
): StoredDirectMediaTaskBindingDocument {
  const keys = new Set<string>();
  const records = [...bindings];
  for (const binding of records) {
    const key = identityKey(binding.identity);
    if (keys.has(key)) throw invalidBinding();
    keys.add(key);
  }
  records.sort((left, right) => compareIdentityKeys(left.identity, right.identity));
  return Object.freeze({
    bindings: Object.freeze(records),
    schema_version: SCHEMA_VERSION,
  });
}

function currentDocument(
  stored: StoredDirectMediaTaskBindingDocument,
): DirectMediaTaskBindingDocument {
  return createDirectMediaTaskBindingDocument(stored.bindings.flatMap((binding) =>
    binding.schema_version === SCHEMA_VERSION ? [binding] : []
  ));
}

function replaceRecovery(
  document: StoredDirectMediaTaskBindingDocument,
  replacement: DirectMediaTaskRecovery,
): StoredDirectMediaTaskBindingDocument {
  const key = directMediaTaskIdentityKey(replacement);
  let replaced = false;
  const bindings = document.bindings.map((candidate) => {
    if (identityKey(candidate.identity) !== key) return candidate;
    if (replaced) throw invalidBinding();
    replaced = true;
    return replacement;
  });
  if (!replaced) throw invalidBinding();
  return createStoredDocument(bindings);
}

function isCurrentStoredRecovery(
  value: DirectMediaTaskRecovery | LegacyDirectMediaTaskRecovery,
): value is DirectMediaTaskRecovery {
  return value.schema_version === SCHEMA_VERSION;
}

export function directMediaTaskIdentityKey(
  input: DirectMediaTaskIdentity | DirectMediaTaskRecovery,
): string {
  return guardBinding(() => {
    if (isTrustedObject(input, trustedRecoveries)) {
      return identityKey((input as DirectMediaTaskRecovery).identity);
    }
    const snapshot = snapshotData(input);
    const candidate = isPlainSnapshotRecord(snapshot) && "identity" in snapshot
      ? snapshot.identity
      : snapshot;
    return identityKey(verifyIdentityInternal(candidate));
  });
}

export function requireDirectMediaTaskRecovery(
  documentValue: DirectMediaTaskBindingDocument,
  identityValue: DirectMediaTaskIdentity,
): DirectMediaTaskRecovery {
  return guardBinding(() => {
    const document = verifyDirectMediaTaskBindingDocument(documentValue);
    const identity = verifyIdentityInternal(identityValue);
    const key = identityKey(identity);
    const matches = document.bindings.filter(
      (binding) => identityKey(binding.identity) === key,
    );
    if (matches.length !== 1) throw invalidBinding();
    return matches[0]!;
  });
}

export function verifyDirectMediaTaskTransition(
  value: unknown,
): DirectMediaTaskTransition {
  return guardBinding(() => verifyTransitionInternal(value));
}

export function verifyDirectMediaTaskRecoveryQuery(
  value: unknown,
): DirectMediaTaskRecoveryQuery {
  return guardBinding(() => {
    const query = recoveryQueryObjectSchema.parse(snapshotData(value));
    return Object.freeze({
      snapshot: verifyProviderConfigSnapshot(query.snapshot),
      task_id: query.task_id,
    });
  });
}

export function transitionDirectMediaTaskRecovery(
  recoveryValue: DirectMediaTaskRecovery,
  transitionValue: DirectMediaTaskTransition,
): DirectMediaTaskRecovery {
  return guardBinding(() => {
    const recovery = verifyRecoveryInternal(recoveryValue);
    const transition = verifyTransitionInternal(transitionValue);
    if (
      identityKey(recovery.identity) !== identityKey(transition.identity) ||
      recovery.state !== transition.expected_state
    ) {
      throw invalidBinding();
    }
    const body: DirectMediaTaskRecoveryBody = {
      ...recoveryBody(recovery),
      state: transition.next_state,
    };
    return verifyRecoveryInternal({
      ...body,
      binding_digest: digestRecoveryBody(body),
    });
  });
}

export function verifyDirectMediaTaskCompletion(
  value: unknown,
): DirectMediaTaskCompletion {
  return guardBinding(() => {
    const completion = completionObjectSchema.parse(snapshotData(value));
    const identity = verifyIdentityInternal(completion.identity);
    const observedTaskId = completion.observation.kind === "output"
      ? completion.observation.artifact.task_id
      : completion.observation.task_id;
    if (observedTaskId !== identity.task_id) throw invalidBinding();
    return freezeValue({
      expected_state: completion.expected_state,
      identity,
      observation: completion.observation,
    }) as DirectMediaTaskCompletion;
  });
}

export const directMediaTaskIdentitySchema = verifierSchema(
  verifyIdentityInternal,
  "Direct media task identity is invalid",
);

export const directMediaTaskRecoverySchema = verifierSchema(
  verifyDirectMediaTaskRecovery,
  "Direct media task recovery is invalid",
);

export const directMediaTaskBindingDocumentSchema = verifierSchema(
  verifyDirectMediaTaskBindingDocument,
  "Direct media task binding document is invalid",
);

export const directMediaTaskTransitionSchema = verifierSchema(
  verifyDirectMediaTaskTransition,
  "Direct media task transition is invalid",
);

export const directMediaTaskRecoveryQuerySchema = verifierSchema(
  verifyDirectMediaTaskRecoveryQuery,
  "Direct media task recovery query is invalid",
);

export const directMediaTaskCompletionSchema = verifierSchema(
  verifyDirectMediaTaskCompletion,
  "Direct media task completion is invalid",
);

type DirectMediaTaskRecoveryBody = Omit<DirectMediaTaskRecovery, "binding_digest">;
type LegacyDirectMediaTaskRecovery = z.infer<typeof legacyRecoveryObjectSchema>;
type LegacyDirectMediaTaskRecoveryBody = Omit<
  LegacyDirectMediaTaskRecovery,
  "binding_digest"
>;

function migrateLegacyRecovery(
  value: unknown,
  snapshotValue: ProviderConfigSnapshot,
): DirectMediaTaskRecovery {
  const legacy = verifyLegacyRecoveryInternal(value);
  const snapshot = verifyProviderConfigSnapshot(snapshotValue);
  if (legacy.identity.snapshot_id !== projectedLegacySnapshotId(snapshot)) {
    throw invalidBinding();
  }
  const profiles = snapshot.profiles.filter((profile) =>
    profile.profile_id === legacy.identity.profile_id &&
    canonicalProviderJson(projectLegacyProfile(profile)) ===
      canonicalProviderJson(legacy.profile.value)
  );
  if (profiles.length !== 1) throw invalidBinding();
  const profile = profiles[0]!;
  const models = profile.models.filter((model) =>
    canonicalProviderJson(model) === canonicalProviderJson(legacy.model.value)
  );
  if (models.length !== 1) throw invalidBinding();
  const current = createDirectMediaTaskRecovery({
    credential_ref: legacy.credential_ref,
    external_task_ref: legacy.identity.external_task_ref,
    model: models[0]!,
    ...(legacy.operation === undefined ? {} : { operation: legacy.operation }),
    profile,
    protocol: legacy.protocol,
    snapshot,
    task_id: legacy.identity.task_id,
  });
  if (legacy.state === "submitted") return current;
  return transitionDirectMediaTaskRecovery(current, {
    expected_state: "submitted",
    identity: current.identity,
    next_state: legacy.state,
  });
}

function verifyLegacyRecoveryInternal(value: unknown): LegacyDirectMediaTaskRecovery {
  const recovery = legacyRecoveryObjectSchema.parse(snapshotData(value));
  const profile = freezeValue(recovery.profile.value) as SafeProviderProfile;
  const model = freezeValue(recovery.model.value) as ModelDescriptor;
  const protocol = verifyDirectMediaProtocolBinding(recovery.protocol);
  const identity = verifyIdentityInternal(recovery.identity);
  const profileDigest = digestLegacyProfile(profile);
  const modelDigest = digestModel(model);
  const registryDigest = snapshotDigest(recovery.registry_snapshot.snapshot_id);
  if (
    recovery.profile.digest !== profileDigest ||
    recovery.model.digest !== modelDigest ||
    recovery.registry_snapshot.digest !== registryDigest ||
    identity.snapshot_id !== recovery.registry_snapshot.snapshot_id ||
    identity.protocol_digest !== protocol.digest ||
    identity.provider_id !== profile.provider_id ||
    identity.profile_id !== profile.profile_id ||
    identity.model_id !== model.model_id ||
    identity.model_version !== model.version ||
    profile.provider_id !== model.provider_id ||
    profile.adapter.id !== model.adapter.id ||
    profile.adapter.version !== model.adapter.version ||
    protocol.provider_id !== model.provider_id ||
    protocol.model_id !== model.model_id ||
    protocol.model_version !== model.version ||
    protocol.adapter.id !== model.adapter.id ||
    protocol.adapter.version !== model.adapter.version ||
    !model.capabilities.includes(protocol.capability) ||
    !profile.enabled ||
    !model.verified ||
    profile.credential_ref !== recovery.credential_ref ||
    profile.credential_kind === "none" ||
    protocol.submission === "synchronous"
  ) throw invalidBinding();
  const matchingModels = profile.models.filter(
    (candidate) => digestModel(candidate) === modelDigest,
  );
  if (
    matchingModels.length !== 1 ||
    canonicalProviderJson(matchingModels[0]) !== canonicalProviderJson(model)
  ) throw invalidBinding();
  const body: LegacyDirectMediaTaskRecoveryBody = {
    credential_ref: recovery.credential_ref,
    identity,
    model: recovery.model,
    ...(recovery.operation === undefined ? {} : { operation: recovery.operation }),
    profile: recovery.profile,
    protocol,
    registry_snapshot: {
      digest: registryDigest,
      snapshot_id: recovery.registry_snapshot.snapshot_id,
    },
    schema_version: LEGACY_SCHEMA_VERSION,
    state: recovery.state,
  };
  if (
    recovery.binding_digest !==
      digestCanonical("onepix-direct-media-task-binding-v1", body)
  ) throw invalidBinding();
  return freezeValue({
    ...body,
    binding_digest: recovery.binding_digest,
  }) as LegacyDirectMediaTaskRecovery;
}

function projectedLegacySnapshotId(snapshot: ProviderConfigSnapshot): ProviderSnapshotId {
  const defaults = Object.fromEntries(Object.entries(snapshot.defaults).map(
    ([capability, selection]) => {
      if (selection === undefined) return [capability, selection];
      const { profile_id: _profileId, ...legacy } = selection;
      return [capability, legacy];
    },
  ));
  const digest = createHash("sha256").update(canonicalProviderJson({
    defaults,
    profiles: snapshot.profiles.map(projectLegacyProfile),
    revision: snapshot.revision,
    schema_version: 3,
  }), "utf8").digest("hex");
  return providerSnapshotIdSchema.parse(`provider_snapshot_${digest}`);
}

function projectLegacyProfile(profile: SafeProviderProfileV4): SafeProviderProfile {
  const {
    alias: _alias,
    config: _config,
    template_id: _templateId,
    template_version: _templateVersion,
    ...legacy
  } = profile;
  return safeProviderProfileSchema.parse(legacy) as SafeProviderProfile;
}

function verifyRecoveryInternal(value: unknown): DirectMediaTaskRecovery {
  if (isTrustedObject(value, trustedRecoveries)) {
    return value as DirectMediaTaskRecovery;
  }
  const recovery = recoveryObjectSchema.parse(snapshotData(value));
  const profile = freezeValue(recovery.profile.value) as SafeProviderProfileV4;
  const model = freezeValue(recovery.model.value) as ModelDescriptor;
  const protocol = verifyDirectMediaProtocolBinding(recovery.protocol);
  const identity = verifyIdentityInternal(recovery.identity);
  const profileDigest = digestProfile(profile);
  const modelDigest = digestModel(model);
  const registryDigest = snapshotDigest(recovery.registry_snapshot.snapshot_id);

  if (
    recovery.profile.digest !== profileDigest ||
    recovery.model.digest !== modelDigest ||
    recovery.registry_snapshot.digest !== registryDigest ||
    identity.snapshot_id !== recovery.registry_snapshot.snapshot_id ||
    identity.protocol_digest !== protocol.digest ||
    identity.provider_id !== profile.provider_id ||
    identity.profile_id !== profile.profile_id ||
    identity.model_id !== model.model_id ||
    identity.model_version !== model.version ||
    profile.provider_id !== model.provider_id ||
    profile.adapter.id !== model.adapter.id ||
    profile.adapter.version !== model.adapter.version ||
    protocol.provider_id !== model.provider_id ||
    protocol.model_id !== model.model_id ||
    protocol.model_version !== model.version ||
    protocol.adapter.id !== model.adapter.id ||
    protocol.adapter.version !== model.adapter.version ||
    !model.capabilities.includes(protocol.capability) ||
    !profile.enabled ||
    !model.verified ||
    profile.credential_ref !== recovery.credential_ref ||
    profile.credential_kind === "none" ||
    protocol.submission === "synchronous"
  ) {
    throw invalidBinding();
  }

  const matchingModels = profile.models.filter(
    (candidate) => digestModel(candidate) === modelDigest,
  );
  if (
    matchingModels.length !== 1 ||
    canonicalProviderJson(matchingModels[0]) !== canonicalProviderJson(model)
  ) {
    throw invalidBinding();
  }

  const body: DirectMediaTaskRecoveryBody = {
    credential_ref: recovery.credential_ref,
    identity,
    model: { digest: modelDigest, value: model },
    ...(recovery.operation === undefined ? {} : { operation: recovery.operation }),
    profile: { digest: profileDigest, value: profile },
    protocol,
    registry_snapshot: {
      digest: registryDigest,
      snapshot_id: recovery.registry_snapshot.snapshot_id,
    },
    schema_version: SCHEMA_VERSION,
    state: recovery.state,
  };
  if (recovery.binding_digest !== digestRecoveryBody(body)) throw invalidBinding();
  const verified = freezeValue({
    ...body,
    binding_digest: recovery.binding_digest,
  }) as DirectMediaTaskRecovery;
  trustedRecoveries.add(verified);
  return verified;
}

function verifyIdentityInternal(value: unknown): DirectMediaTaskIdentity {
  const identity = identityObjectSchema.parse(snapshotData(value));
  return freezeValue(identity) as DirectMediaTaskIdentity;
}

function verifyTransitionInternal(value: unknown): DirectMediaTaskTransition {
  const transition = transitionObjectSchema.parse(snapshotData(value));
  const allowed =
    transition.expected_state === "submitted" &&
      (transition.next_state === "polling" || transition.next_state === "detached") ||
    transition.expected_state === "polling" && transition.next_state === "detached";
  if (!allowed) throw invalidBinding();
  return freezeValue({
    expected_state: transition.expected_state,
    identity: verifyIdentityInternal(transition.identity),
    next_state: transition.next_state,
  }) as DirectMediaTaskTransition;
}

function recoveryBody(
  recovery: z.infer<typeof recoveryObjectSchema> | DirectMediaTaskRecovery,
): DirectMediaTaskRecoveryBody {
  return {
    credential_ref: recovery.credential_ref,
    identity: recovery.identity,
    model: recovery.model as DirectMediaTaskModelSnapshot,
    ...(recovery.operation === undefined ? {} : { operation: recovery.operation }),
    profile: recovery.profile as DirectMediaTaskProfileSnapshot,
    protocol: recovery.protocol,
    registry_snapshot: recovery.registry_snapshot,
    schema_version: recovery.schema_version,
    state: recovery.state,
  };
}

function digestProfile(value: SafeProviderProfileV4): string {
  return digestCanonical("onepix-direct-media-task-profile-v2", value);
}

function digestLegacyProfile(value: SafeProviderProfile): string {
  return digestCanonical("onepix-direct-media-task-profile-v1", value);
}

function digestModel(value: ModelDescriptor): string {
  return digestCanonical("onepix-direct-media-task-model-v1", value);
}

function digestRecoveryBody(value: DirectMediaTaskRecoveryBody): string {
  return digestCanonical("onepix-direct-media-task-binding-v2", value);
}

function digestCanonical(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(domain, "utf8")
    .update("\0", "utf8")
    .update(canonicalProviderJson(value), "utf8")
    .digest("hex");
}

function snapshotDigest(snapshotId: string): string {
  const prefix = "provider_snapshot_";
  if (!snapshotId.startsWith(prefix)) throw invalidBinding();
  const digest = snapshotId.slice(prefix.length);
  if (!SHA256_PATTERN.test(digest)) throw invalidBinding();
  return digest;
}

function identityKey(identity: DirectMediaTaskIdentity): string {
  return canonicalProviderJson(identity);
}

function compareIdentityKeys(
  left: DirectMediaTaskIdentity,
  right: DirectMediaTaskIdentity,
): number {
  const leftKey = identityKey(left);
  const rightKey = identityKey(right);
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

function verifierSchema<T>(
  verifier: (value: unknown) => T,
  message: string,
): z.ZodType<T> {
  return z.unknown().transform((value, context) => {
    try {
      return verifier(value);
    } catch {
      context.addIssue({ code: "custom", message });
      return z.NEVER;
    }
  });
}

interface SnapshotBudget {
  remaining: number;
}

function snapshotData(value: unknown): unknown {
  return snapshotDataAt(value, 0, { remaining: MAX_SNAPSHOT_NODES });
}

function ownArrayValues(value: unknown): unknown[] {
  if (
    !Array.isArray(value) ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    Object.getOwnPropertySymbols(value).length !== 0
  ) {
    throw invalidBinding();
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > MAX_BINDINGS ||
    Object.getOwnPropertyNames(value).length !== lengthDescriptor.value + 1
  ) {
    throw invalidBinding();
  }
  const items: unknown[] = [];
  for (let index = 0; index < lengthDescriptor.value; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !("value" in descriptor)
    ) {
      throw invalidBinding();
    }
    items.push(descriptor.value);
  }
  return items;
}

function snapshotDataAt(value: unknown, depth: number, budget: SnapshotBudget): unknown {
  if (depth > MAX_SNAPSHOT_DEPTH || budget.remaining <= 0) throw invalidBinding();
  budget.remaining -= 1;
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    if (typeof value === "number" && !Number.isFinite(value)) throw invalidBinding();
    return value;
  }
  if (typeof value === "string") {
    if (value.length > MAX_STRING_LENGTH) throw invalidBinding();
    return value;
  }
  if (typeof value !== "object" || isProxy(value)) throw invalidBinding();

  if (Array.isArray(value)) {
    if (
      Object.getPrototypeOf(value) !== Array.prototype ||
      Object.getOwnPropertySymbols(value).length !== 0
    ) {
      throw invalidBinding();
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    if (
      lengthDescriptor === undefined ||
      !("value" in lengthDescriptor) ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0 ||
      lengthDescriptor.value > MAX_ARRAY_ITEMS
    ) {
      throw invalidBinding();
    }
    const length = lengthDescriptor.value as number;
    if (Object.getOwnPropertyNames(value).length !== length + 1) throw invalidBinding();
    const items: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (
        descriptor === undefined ||
        !descriptor.enumerable ||
        !("value" in descriptor)
      ) {
        throw invalidBinding();
      }
      items.push(snapshotDataAt(descriptor.value, depth + 1, budget));
    }
    return items;
  }

  const prototype = Object.getPrototypeOf(value);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Object.getOwnPropertySymbols(value).length !== 0
  ) {
    throw invalidBinding();
  }
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !("value" in descriptor)
    ) {
      throw invalidBinding();
    }
    result[key] = snapshotDataAt(descriptor.value, depth + 1, budget);
  }
  return result;
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]),
    ));
  }
  return value;
}

function isPlainSnapshotRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTrustedObject(value: unknown, trusted: WeakSet<object>): value is object {
  return value !== null && typeof value === "object" && trusted.has(value);
}

function guardBinding<T>(work: () => T): T {
  try {
    return work();
  } catch {
    throw invalidBinding();
  }
}

function invalidBinding(): TypeError {
  return new TypeError("Direct media task binding is invalid");
}

async function storeOperation<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ProviderOperationError) throw error;
    if (!(error instanceof TypeError)) throw error;
    throw new ProviderOperationError(createProviderFailure({
      adapter: { id: "provider-core", version: "1.0.0" },
      code: "CONFIG_INVALID",
      correlation_id: "correlation_01j00000000000000000000000",
      detail: "Direct media task binding is invalid",
      phase: "configure",
      provider_id: "provider-core",
      retryable: false,
    }));
  }
}
