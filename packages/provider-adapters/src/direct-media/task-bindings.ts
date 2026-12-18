import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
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

  safeProviderProfileV4Schema,
  type CredentialRef,
  type GenerationArtifactRef,
  type GenerationTaskId,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type ProviderProfileId,
  type ProviderSnapshotId,

  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import { z } from "zod";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { verifyProviderConfigSnapshot } from "../core/snapshot.js";
import {
  directMediaMaterializedResultSchema,
  type DirectMediaMaterializedResult,
} from "./materialization.js";
import {
  directMediaOperationSchema,
  directMediaProtocolBindingSchema,
  verifyDirectMediaProtocolBinding,
  type DirectMediaOperation,
  type DirectMediaProtocolBinding,
} from "./contracts.js";

const MAX_BINDINGS = 4_096;
// Matches the existing task JSON writer. Admission checks the same UTF8 pretty
// serialization, including its final newline, before any paid submission.
const MAX_DOCUMENT_BYTES = 1_048_576;
// One extra property in a binding inside the pretty-printed bindings array.
const DOWNLOAD_MARKER_BYTES = Buffer.byteLength('      "download_failed": true,\n', "utf8");
const MAX_SNAPSHOT_DEPTH = 64;
const MAX_SNAPSHOT_NODES = 100_000;
const MAX_ARRAY_ITEMS = 10_000;
const MAX_STRING_LENGTH = 1_048_576;

const SCHEMA_VERSION = 2 as const;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const trustedDocuments = new WeakSet<object>();
const trustedRecoveries = new WeakSet<object>();

export const directMediaTaskBindingStateSchema = z.enum([
  "submitted",
  "polling",
  "detached",
  "completed",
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
  /** Absent historical identity never authorizes a newly inferred request. */
  readonly request_digest?: string;
  /** A successful cloud poll was followed by a failed local transfer. */
  readonly download_failed?: true;
  /** Only completed records carry local, URL-free output facts. */
  readonly output?: DirectMediaMaterializedResult;
  readonly output_owner?: DirectMediaTaskOutputOwner;
  readonly reservation_token?: string;
  readonly profile: DirectMediaTaskProfileSnapshot;
  readonly protocol: DirectMediaProtocolBinding;
  readonly registry_snapshot: DirectMediaRegistrySnapshotIdentity;
  readonly schema_version: typeof SCHEMA_VERSION;
  readonly state: DirectMediaTaskBindingState;
}

export interface DirectMediaTaskOutputOwner {
  readonly task_id: GenerationTaskId;
  readonly call_id: string;
  readonly request_digest: string;
  readonly provider_snapshot_digest: string;
}

export interface DirectMediaTaskBindingDocument {
  readonly bindings: readonly DirectMediaTaskRecovery[];
  readonly reservations?: readonly DirectMediaTaskSubmissionReservation[];
  readonly schema_version: typeof SCHEMA_VERSION;
}

interface StoredDirectMediaTaskBindingDocument {
  readonly bindings: readonly (
    DirectMediaTaskRecovery
  )[];
  readonly reservations?: readonly DirectMediaTaskSubmissionReservation[];
  readonly schema_version: typeof SCHEMA_VERSION;
}

export type DirectMediaTaskSubmissionInput = Omit<DirectMediaTaskBindInput, "external_task_ref">;
export interface DirectMediaTaskSubmissionReservation {
  /** Local capacity only: never evidence of a provider job or non-submission. */
  readonly schema_version: 1;
  readonly token: string;
  readonly input_digest: string;
  readonly task_id: GenerationTaskId;
  readonly request_digest: string;
  readonly capacity_nodes: number;
  readonly completion_bytes: number;
  readonly padding: string;
}

export interface DirectMediaTaskBindInput {
  readonly credential_ref: CredentialRef;
  readonly external_task_ref: string;
  readonly model: ModelDescriptor;
  readonly operation?: DirectMediaOperation;
  /** Digest of the complete parsed original generation request, including correlation. */
  readonly request_digest?: string;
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
  readonly request_digest?: string;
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
  readonly output?: DirectMediaMaterializedResult;
}

export interface DirectMediaTaskAcknowledgement {
  readonly identity: DirectMediaTaskIdentity;
  readonly request_digest: string;
  readonly output: DirectMediaMaterializedResult;
}

export interface DirectMediaTaskBindingStore {
  reserveSubmission?(input: DirectMediaTaskSubmissionInput): Promise<DirectMediaTaskSubmissionReservation>;
  acceptSubmission?(reservation: DirectMediaTaskSubmissionReservation, input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery>;
  releaseSubmission?(reservation: DirectMediaTaskSubmissionReservation): Promise<void>;
  assertCanBind?(): Promise<void>;
  acknowledge?(input: DirectMediaTaskAcknowledgement): Promise<void>;
  bind(input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery>;
  findRecoverableByTaskSnapshot?(
    input: DirectMediaTaskRecoveryQuery,
  ): Promise<readonly DirectMediaTaskRecovery[]>;
  require(input: DirectMediaTaskIdentity): Promise<DirectMediaTaskRecovery>;
  markDownloadFailed?(expected: DirectMediaTaskRecovery): Promise<void>;
  transition(input: DirectMediaTaskTransition): Promise<DirectMediaTaskRecovery>;
  complete(input: DirectMediaTaskCompletion): Promise<DirectMediaTaskRecovery>;
}

export interface DirectMediaTaskBindingPersistence {
  load(): Promise<unknown | undefined>;
  update(transform: (current: unknown | undefined) => unknown): Promise<void>;
}

type CloudTaskStatus = "accepted" | "download_failed" | "downloaded" | "failed" | "detached";

export interface DirectMediaTaskTerminalObservationVerifier {
  isDurable(observation: DirectMediaTaskTerminalObservation): Promise<boolean>;
  recordCloudTask?(recovery: DirectMediaTaskRecovery, status: CloudTaskStatus): Promise<void>;
}

export class DefaultDirectMediaTaskBindingStore
implements DirectMediaTaskBindingStore {
  readonly #persistence: DirectMediaTaskBindingPersistence;
  readonly #terminalObservations: DirectMediaTaskTerminalObservationVerifier;
  readonly #outputOwner = new AsyncLocalStorage<DirectMediaTaskOutputOwner>();

  constructor(
    persistence: DirectMediaTaskBindingPersistence,
    terminalObservations: DirectMediaTaskTerminalObservationVerifier,
  ) {
    this.#persistence = persistence;
    this.#terminalObservations = terminalObservations;
  }

  async #recordCloudTask(recovery: DirectMediaTaskRecovery, status: CloudTaskStatus): Promise<void> {
    try {
      await this.#terminalObservations.recordCloudTask?.(recovery, status);
    } catch {
      // History is advisory. Never invalidate an accepted job or its durable result.
    }
  }

  withOutputHandoff<T>(owner: DirectMediaTaskOutputOwner, operation: () => Promise<T>): Promise<T> {
    return this.#outputOwner.run(outputOwnerObjectSchema.parse(snapshotData(owner)), operation);
  }

  #ownedRecovery(input: DirectMediaTaskBindInput): DirectMediaTaskRecovery {
    const recovery = createDirectMediaTaskRecovery(input);
    const owner = this.#outputOwner.getStore();
    if (!owner) return recovery;
    if (owner.task_id !== input.task_id || owner.request_digest !== input.request_digest ||
      owner.provider_snapshot_digest !== createHash("sha256").update(canonicalProviderJson(input.snapshot)).digest("hex")) throw invalidBinding();
    const body = { ...recoveryBody(recovery), output_owner: owner };
    return verifyRecoveryInternal({ ...body, binding_digest: digestRecoveryBody(body) });
  }

  async reserveSubmission(value: DirectMediaTaskSubmissionInput): Promise<DirectMediaTaskSubmissionReservation> {
    return storeOperation(async () => {
      const input = submissionInputObjectSchema.parse(snapshotData(value));
      const snapshot = verifyProviderConfigSnapshot(input.snapshot);
      const owner = this.#outputOwner.getStore();
      if (!input.request_digest || owner && (owner.task_id !== input.task_id || owner.request_digest !== input.request_digest || owner.provider_snapshot_digest !== createHash("sha256").update(canonicalProviderJson(snapshot)).digest("hex"))) throw invalidBinding();
      const profile = snapshot.profiles.find(candidate => canonicalProviderJson(candidate) === canonicalProviderJson(input.profile));
      if (!profile || !profile.enabled || profile.credential_ref !== input.credential_ref || !profile.models.some(candidate => canonicalProviderJson(candidate) === canonicalProviderJson(input.model)) || !input.model.verified) throw invalidBinding();
      // The external-ref contract is safe ASCII with a 256-character maximum.
      // Output MIME is ASCII <=128; artifact IDs are fixed length. Task IDs have
      // no length cap, so every output occurrence uses the exact original ID.
      // Extra byte/node headroom covers the local reservation linkage. The
      // capacity projection is never stored or used as a remote job identity.
      const projectedArtifact = {digest:"f".repeat(64), id:`art_${"x".repeat(26)}`, kind:"video", schema_version:1, task_id:input.task_id};
      const projection = {
        ...input, snapshot: undefined, schema_version: SCHEMA_VERSION,
        binding_digest: "f".repeat(64),
        identity: { external_task_ref_capacity: "x".repeat(256), task_id: input.task_id, snapshot_id: snapshot.snapshot_id, provider_id: profile.provider_id, profile_id: profile.profile_id, model_id: input.model.model_id, model_version: input.model.version, protocol_digest: input.protocol.digest },
        profile: { digest: digestProfile(profile), value: profile },
        model: { digest: digestModel(input.model), value: input.model },
        registry_snapshot: { snapshot_id: snapshot.snapshot_id, digest: snapshotDigest(snapshot.snapshot_id) },
        ...(owner ? { output_owner: owner } : {}), state: "completed",
        output: {
          reported_model_id: "x".repeat(128),
          artifact: projectedArtifact,
          ...(input.protocol.capability === "video" && { last_frame: { ...projectedArtifact, kind: "image" } }),
          task_id: input.task_id, width: 16384, height: 16384, kind: "video",
          mime_type: `video/${"x".repeat(122)}`, duration_seconds: Number.MAX_VALUE,
        },
      };
      const inputDigest = digestCanonical("onepix-direct-media-submission-input-v1", {input,owner:owner??null});
      const reservation = submissionReservationObjectSchema.parse({ schema_version: 1, token: inputDigest, input_digest: inputDigest, task_id: input.task_id, request_digest: input.request_digest,
        capacity_nodes: countJsonNodes(projection) + 128,
        completion_bytes:Buffer.byteLength(JSON.stringify({bindings:[{output:projection.output}],schema_version:SCHEMA_VERSION},undefined,2),"utf8")+1024,
        padding: "x".repeat(Buffer.byteLength(JSON.stringify({bindings:[projection],schema_version:SCHEMA_VERSION}, undefined, 2), "utf8") + 2048),
      });
      await this.#persistence.update(current => {
        const document = parseStoredDocument(current);
        if (document.bindings.some(candidate => candidate.identity.task_id === input.task_id && candidate.request_digest === input.request_digest) || document.reservations?.some(candidate => candidate.task_id === input.task_id && candidate.request_digest === input.request_digest)) throw invalidBinding();
        return createStoredDocument(document.bindings, [...document.reservations??[], reservation]);
      });
      return Object.freeze(reservation);
    });
  }

  async releaseSubmission(reservationValue: DirectMediaTaskSubmissionReservation): Promise<void> {
    return storeOperation(async () => {
      const reservation = submissionReservationObjectSchema.parse(snapshotData(reservationValue));
      await this.#persistence.update(current => {
        const document = parseStoredDocument(current);
        const matches = document.reservations?.filter(candidate => candidate.token === reservation.token) ?? [];
        if (matches.length !== 1 || canonicalProviderJson(matches[0]) !== canonicalProviderJson(reservation)) throw invalidBinding();
        return createStoredDocument(document.bindings, document.reservations!.filter(candidate => candidate.token !== reservation.token));
      });
    });
  }

  async acceptSubmission(reservation: DirectMediaTaskSubmissionReservation, input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery> {
    return this.#bind(input, reservation);
  }

  async bind(input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery> {
    return this.#bind(input);
  }

  async #bind(input: DirectMediaTaskBindInput, reserved?: DirectMediaTaskSubmissionReservation): Promise<DirectMediaTaskRecovery> {
    return storeOperation(async () => {
      let recovery = this.#ownedRecovery(input);
      if(reserved){const body={...recoveryBody(recovery),reservation_token:reserved.token};recovery=verifyRecoveryInternal({...body,binding_digest:digestRecoveryBody(body)});}
      const key = directMediaTaskIdentityKey(recovery);
      await this.#persistence.update((current) => {
        const document = parseStoredDocument(current);
        const {external_task_ref:_external,...submissionInput}=input;
        const reservations = document.reservations ?? [];
        if (reserved && (reservations.filter(candidate => canonicalProviderJson(candidate) === canonicalProviderJson(reserved)).length !== 1 || reserved.input_digest !== digestCanonical("onepix-direct-media-submission-input-v1", {input:submissionInput,owner:this.#outputOwner.getStore()??null}))) throw invalidBinding();
        if (document.bindings.length >= MAX_BINDINGS) throw invalidBinding();
        if (document.bindings.some(
          (candidate) => identityKey(candidate.identity) === key,
        )) {
          throw invalidBinding();
        }
        return createStoredDocument([
          ...document.bindings,
          recovery,
        // Keep terminal output capacity while polling; only the durable terminal
        // transaction consumes it. Other jobs cannot take this caller's space.
        ], reservations.map(candidate => candidate.token === reserved?.token ? {...candidate,padding:"x".repeat(candidate.completion_bytes),capacity_nodes:64} : candidate));
      });
      await this.#recordCloudTask(recovery, "accepted");
      return recovery;
    });
  }

  async listForTask(taskId: GenerationTaskId): Promise<readonly DirectMediaTaskRecovery[]> {
    return storeOperation(async () => {
      const id = generationTaskIdSchema.parse(taskId);
      const document = parseStoredDocument(await this.#persistence.load());
      return Object.freeze(document.bindings.filter(row => isCurrentStoredRecovery(row) && row.identity.task_id === id));
    });
  }

  /** Rebuild an old polling receipt entirely in memory. The caller commits only a unique match. */
  async prepareDownloadRestore(
    input: DirectMediaTaskBindInput,
    owner: DirectMediaTaskOutputOwner,
    expectedDigest: string,
  ): Promise<((signal: AbortSignal) => Promise<DirectMediaTaskRecovery>) | undefined> {
    let staged: unknown;
    const temporary = new DefaultDirectMediaTaskBindingStore({
      async load() { return staged; },
      async update(transform) { staged = transform(staged); },
    }, { isDurable: async () => false });
    const polling = await temporary.withOutputHandoff(owner, async () => {
      const {external_task_ref, ...submit} = snapshotData(input) as DirectMediaTaskBindInput;
      const reservation = await temporary.reserveSubmission(submit);
      const {identity} = await temporary.acceptSubmission(reservation, {...submit, external_task_ref});
      return temporary.transition({identity, expected_state: "submitted", next_state: "polling"});
    });
    if (polling.binding_digest !== expectedDigest) return;
    await temporary.markDownloadFailed(polling);
    const prepared = parseStoredDocument(staged);
    const row = prepared.bindings[0], reservation = prepared.reservations?.[0];
    if (!row?.download_failed || !reservation || reservation.token !== row.reservation_token) throw invalidBinding();
    return signal => storeOperation(async () => {
      signal.throwIfAborted();
      await this.#persistence.update(current => {
        signal.throwIfAborted();
        const document = parseStoredDocument(current);
        const reserved = document.reservations ?? [];
        if (document.bindings.some(item => item.identity.task_id === row.identity.task_id && item.request_digest === row.request_digest) ||
            reserved.some(item => item.task_id === row.identity.task_id && item.request_digest === row.request_digest)) throw invalidBinding();
        return createStoredDocument([...document.bindings, row], [...reserved, reservation]);
      });
      await this.#recordCloudTask(row, "download_failed");
      return row;
    });
  }

  async markDownloadFailed(expected: DirectMediaTaskRecovery): Promise<void> {
    return storeOperation(async () => {
      const target = verifyDirectMediaTaskRecovery(expected);
      let marked: DirectMediaTaskRecovery | undefined;
      await this.#persistence.update(current => {
        const document = parseStoredDocument(current);
        const recovery = requireDirectMediaTaskRecovery(currentDocument(document), target.identity);
        if (recovery.state !== "polling" || recovery.binding_digest !== target.binding_digest) throw invalidBinding();
        if (recovery.download_failed) {
          marked = recovery;
          return document;
        }
        const body: DirectMediaTaskRecoveryBody = {...recoveryBody(recovery), download_failed: true};
        marked = verifyRecoveryInternal({...body, binding_digest: digestRecoveryBody(body)});
        // Pay for the marker from this job's reserved completion space, including
        // when the document was already at its size limit before the transfer.
        const reservations = document.reservations?.map(reservation => {
          if (reservation.token !== recovery.reservation_token) return reservation;
          if (reservation.task_id !== recovery.identity.task_id || reservation.request_digest !== recovery.request_digest ||
              reservation.padding.length <= DOWNLOAD_MARKER_BYTES || reservation.capacity_nodes <= 1) {
            throw invalidBinding();
          }
          return {
            ...reservation,
            padding: reservation.padding.slice(DOWNLOAD_MARKER_BYTES),
            capacity_nodes: reservation.capacity_nodes - 1,
          };
        });
        return replaceRecovery({...document, reservations: reservations ?? []}, marked);
      });
      if (!marked) throw invalidBinding();
      await this.#recordCloudTask(marked, "download_failed");
    });
  }

  async findRecoverableByTaskSnapshot(
    input: DirectMediaTaskRecoveryQuery,
  ): Promise<readonly DirectMediaTaskRecovery[]> {
    return storeOperation(async () => {
      const query = verifyDirectMediaTaskRecoveryQuery(input);
      const document = parseStoredDocument(await this.#persistence.load());

      return Object.freeze(document.bindings.filter(isCurrentStoredRecovery).filter((candidate) =>
        candidate.schema_version === SCHEMA_VERSION &&
        candidate.identity.task_id === query.task_id &&
        candidate.identity.snapshot_id === query.snapshot.snapshot_id &&
        (query.request_digest === undefined || candidate.request_digest === query.request_digest) &&
        (candidate.state === "submitted" || candidate.state === "polling" ||
          candidate.state === "completed")
      ));
    });
  }

  async require(input: DirectMediaTaskIdentity): Promise<DirectMediaTaskRecovery> {
    return storeOperation(async () => {
      const recovery = requireDirectMediaTaskRecovery(
        currentDocument(parseStoredDocument(await this.#persistence.load())), input,
      );
      if (recovery.output && !await this.#isDurable({kind: "output", artifact: recovery.output.artifact}, recovery.output)) {
        throw invalidBinding();
      }
      return recovery;
    });
  }

  async #isDurable(observation: DirectMediaTaskTerminalObservation, output?: DirectMediaMaterializedResult): Promise<boolean> {
    if (!await this.#terminalObservations.isDurable(observation)) return false;
    const frame = output?.kind === "video" ? output.last_frame : undefined;
    return frame === undefined || this.#terminalObservations.isDurable({kind: "output", artifact: frame});
  }

  async assertCanBind(): Promise<void> {
    return storeOperation(async () => {
      const document = parseStoredDocument(await this.#persistence.load());
      if (document.bindings.length >= MAX_BINDINGS) throw invalidBinding();
    });
  }

  /** Only the original caller invokes this after its durable result and settlement. */
  async acknowledge(input: DirectMediaTaskAcknowledgement): Promise<void> {
    return storeOperation(async () => {
      const parsed = acknowledgementObjectSchema.parse(snapshotData(input));
      await this.#persistence.update((current) => {
        const document = parseStoredDocument(current);
        const recovery = requireDirectMediaTaskRecovery(
          currentDocument(document), parsed.identity,
        );
        if (
          recovery.state !== "completed" ||
          recovery.request_digest !== parsed.request_digest ||
          canonicalProviderJson(recovery.output) !== canonicalProviderJson(parsed.output)
        ) throw invalidBinding();
        const key = directMediaTaskIdentityKey(recovery);
        return createStoredDocument(document.bindings.filter(
          (candidate) => identityKey(candidate.identity) !== key,
        ), document.reservations);
      });
    });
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
      if (updated.state === "detached") await this.#recordCloudTask(updated, "detached");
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
        durable = await this.#isDurable(completion.observation, completion.output);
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
        if (completion.observation.kind === "output") {
          if (!completion.output || !recovery.request_digest) throw invalidBinding();
          if (!recovery.output_owner) {
            completed = recovery;
            return createStoredDocument(document.bindings.filter(candidate => identityKey(candidate.identity) !== identityKey(recovery.identity)), document.reservations?.filter(candidate=>candidate.token!==recovery.reservation_token));
          }
          const {reservation_token:_reservation, download_failed: _failure, ...originalBody}=recoveryBody(recovery);
          const body: DirectMediaTaskRecoveryBody = {
            ...originalBody, output: completion.output, state: "completed",
          };
          completed = verifyRecoveryInternal({
            ...body, binding_digest: digestRecoveryBody(body),
          });
          return replaceRecovery({...document,reservations:document.reservations?.filter(candidate=>candidate.token!==recovery.reservation_token)??[]}, completed);
        }
        completed = recovery;
        const key = directMediaTaskIdentityKey(recovery);
        return createStoredDocument(
          document.bindings.filter(
            (candidate) => identityKey(candidate.identity) !== key,
          ),
          document.reservations?.filter(candidate=>candidate.token!==recovery.reservation_token),
        );
      });
      if (completed === undefined) throw invalidBinding();
      await this.#recordCloudTask(completed, completion.observation.kind === "output" ? "downloaded" : "failed");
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
  request_digest: z.string().regex(SHA256_PATTERN).optional(),
  download_failed: z.literal(true).optional(),
  output: directMediaMaterializedResultSchema.optional(),
  output_owner: z.object({task_id:generationTaskIdSchema,call_id:z.string().regex(/^provider_[a-f0-9]{48}$/u),request_digest:z.string().regex(SHA256_PATTERN),provider_snapshot_digest:z.string().regex(SHA256_PATTERN)}).strict().optional(),
  reservation_token:z.string().regex(SHA256_PATTERN).optional(),
  profile: taskProfileSnapshotObjectSchema,
  protocol: directMediaProtocolBindingSchema,
  registry_snapshot: registrySnapshotIdentityObjectSchema,
  schema_version: z.literal(SCHEMA_VERSION),
  state: directMediaTaskBindingStateSchema,
}).strict();


const bindInputObjectSchema = z.object({
  credential_ref: credentialRefSchema,
  external_task_ref: opaqueExternalTaskRefSchema,
  model: modelDescriptorSchema,
  operation: directMediaOperationSchema.optional(),
  request_digest: z.string().regex(SHA256_PATTERN).optional(),
  profile: safeProviderProfileV4Schema,
  protocol: directMediaProtocolBindingSchema,
  snapshot: z.unknown(),
  task_id: generationTaskIdSchema,
}).strict();

const submissionInputObjectSchema = bindInputObjectSchema.omit({external_task_ref:true});
const submissionReservationObjectSchema = z.object({
  schema_version:z.literal(1),token:z.string().regex(SHA256_PATTERN),input_digest:z.string().regex(SHA256_PATTERN),task_id:generationTaskIdSchema,
  request_digest:z.string().regex(SHA256_PATTERN),capacity_nodes:z.number().int().positive().max(MAX_SNAPSHOT_NODES),completion_bytes:z.number().int().positive().max(MAX_DOCUMENT_BYTES),padding:z.string().regex(/^x+$/u).max(MAX_DOCUMENT_BYTES),
}).strict();

const documentObjectSchema = z.object({
  bindings: z.array(z.unknown()).max(MAX_BINDINGS),
  reservations: z.array(submissionReservationObjectSchema).max(MAX_BINDINGS).optional(),
  schema_version: z.literal(SCHEMA_VERSION),
}).strict();


const transitionObjectSchema = z.object({
  expected_state: directMediaTaskBindingStateSchema,
  identity: identityObjectSchema,
  next_state: directMediaTaskBindingStateSchema,
}).strict();

const recoveryQueryObjectSchema = z.object({
  snapshot: z.unknown(),
  task_id: generationTaskIdSchema,
  request_digest:z.string().regex(SHA256_PATTERN).optional(),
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
  output: directMediaMaterializedResultSchema.optional(),
}).strict();

const acknowledgementObjectSchema = z.object({
  identity: identityObjectSchema,
  request_digest: z.string().regex(SHA256_PATTERN),
  output: directMediaMaterializedResultSchema,
}).strict();

const outputOwnerObjectSchema = recoveryObjectSchema.shape.output_owner.unwrap();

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
      ...(input.request_digest === undefined ? {} : { request_digest: input.request_digest }),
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
    return createVerifiedDocument(records, document.reservations);
  });
}

function createVerifiedDocument(
  records: DirectMediaTaskRecovery[],
  reservations?: readonly DirectMediaTaskSubmissionReservation[],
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
      ...(reservations?.length ? {reservations:Object.freeze([...reservations])} : {}),
      schema_version: SCHEMA_VERSION,
    });
    trustedDocuments.add(verified);
    return verified;
}

function parseStoredDocument(
  value: unknown | undefined,
): StoredDirectMediaTaskBindingDocument {
  if (value === undefined) return createStoredDocument([]);
  return guardBinding(() => {
    const current = documentObjectSchema.parse(snapshotData(value));
    return createStoredDocument(current.bindings.map(verifyRecoveryInternal), current.reservations);
  });
}

function createStoredDocument(
  bindings: readonly (DirectMediaTaskRecovery)[],
  reservations: readonly DirectMediaTaskSubmissionReservation[] = [],
): StoredDirectMediaTaskBindingDocument {
  const keys = new Set<string>();
  const records = [...bindings];
  for (const binding of records) {
    const key = identityKey(binding.identity);
    if (keys.has(key)) throw invalidBinding();
    keys.add(key);
  }
  records.sort((left, right) => compareIdentityKeys(left.identity, right.identity));
  if(records.length + reservations.length > MAX_BINDINGS || new Set(reservations.map(value=>value.token)).size !== reservations.length) throw invalidBinding();
  const document = Object.freeze({
    bindings: Object.freeze(records),
    ...(reservations.length ? {reservations:Object.freeze([...reservations])} : {}),
    schema_version: SCHEMA_VERSION,
  });
  if (Buffer.byteLength(`${JSON.stringify(document, undefined, 2)}\n`, "utf8") > MAX_DOCUMENT_BYTES || countJsonNodes({bindings:records,schema_version:SCHEMA_VERSION}) + reservations.reduce((sum,reservation)=>sum+Math.max(countJsonNodes(reservation),reservation.capacity_nodes),0) + 16 > MAX_SNAPSHOT_NODES) throw invalidBinding();
  return document;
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
  return createStoredDocument(bindings, document.reservations);
}

function isCurrentStoredRecovery(
  value: DirectMediaTaskRecovery,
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
      ...(query.request_digest===undefined?{}:{request_digest:query.request_digest}),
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
    const {download_failed: _failure, ...originalBody} = recoveryBody(recovery);
    const body: DirectMediaTaskRecoveryBody = {
      ...originalBody,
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
    if (
      completion.expected_state === "completed" ||
      completion.expected_state === "detached" && completion.observation.kind === "output"
    ) throw invalidBinding();
    const observedTaskId = completion.observation.kind === "output"
      ? completion.observation.artifact.task_id
      : completion.observation.task_id;
    if (observedTaskId !== identity.task_id) throw invalidBinding();
    if (completion.output && (
      completion.observation.kind !== "output" ||
      canonicalProviderJson(completion.output.artifact) !== canonicalProviderJson(completion.observation.artifact)
    )) throw invalidBinding();
    return freezeValue({
      expected_state: completion.expected_state,
      identity,
      observation: completion.observation,
      ...(completion.output === undefined ? {} : { output: completion.output }),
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
    ...(recovery.download_failed ? {download_failed: true} : {}),
    ...(recovery.operation === undefined ? {} : { operation: recovery.operation }),
    ...(recovery.request_digest === undefined ? {} : { request_digest: recovery.request_digest }),
    ...(recovery.output === undefined ? {} : { output: recovery.output }),
    ...(recovery.output_owner === undefined ? {} : { output_owner: recovery.output_owner }),
    ...(recovery.reservation_token === undefined ? {} : { reservation_token: recovery.reservation_token }),
    profile: { digest: profileDigest, value: profile },
    protocol,
    registry_snapshot: {
      digest: registryDigest,
      snapshot_id: recovery.registry_snapshot.snapshot_id,
    },
    schema_version: SCHEMA_VERSION,
    state: recovery.state,
  };
  if (
    (recovery.download_failed && recovery.state !== "polling") ||
    (recovery.state === "completed") !== (recovery.output !== undefined) ||
    recovery.output && (!recovery.request_digest || !recovery.output_owner ||
      recovery.output.task_id !== identity.task_id ||
      recovery.output.kind !== protocol.capability)
  ) throw invalidBinding();
  if (recovery.output_owner && (recovery.output_owner.task_id !== identity.task_id || recovery.output_owner.request_digest !== recovery.request_digest)) throw invalidBinding();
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
    ...(recovery.download_failed ? {download_failed: true} : {}),
    ...(recovery.operation === undefined ? {} : { operation: recovery.operation }),
    ...(recovery.request_digest === undefined ? {} : { request_digest: recovery.request_digest }),
    ...(recovery.output === undefined ? {} : { output: recovery.output }),
    ...(recovery.output_owner === undefined ? {} : { output_owner: recovery.output_owner }),
    ...(recovery.reservation_token === undefined ? {} : { reservation_token: recovery.reservation_token }),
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

function countJsonNodes(value: unknown): number {
  if (value === undefined) return 0;
  if (value === null || typeof value !== "object") return 1;
  return 1 + Object.values(value).reduce<number>((sum, nested) => sum + countJsonNodes(nested), 0);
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
