import { dashScopeVideoTerminalFailureClassSchema, safeDashScopeVideoTerminalFailureClass } from "./dashscope-video-failure.js";
import { createHash } from "node:crypto";

import type { ArtifactStore, Clock, EventJournalPort } from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  taskEventRecordSchema,
  taskIdSchema,
  type ArtifactRecord,
  type TaskEventRecordV1,
  type TaskId,
} from "@onepix/domain";
import { providerFailureSchema, type ProviderFailure } from "@onepix/model-ports";
import type {
  AsyncDirectMediaFailureObservation,
  AsyncDirectMediaFailureObservationInput,
  DirectMediaTaskTerminalObservation,
  DirectMediaTaskTerminalObservationVerifier,
} from "@onepix/provider-adapters";
import {
  canonicalProviderJson,
  verifyDirectMediaTaskRecovery,
} from "@onepix/provider-adapters";
import { z } from "zod";

const SAFE_FAILURE_EVENT = "direct-media.safe-failure";
const SAFE_FAILURE_DIGEST_DOMAIN = "onepix-direct-media-safe-failure-v1\0";
const MAX_MANIFEST_RECORDS = 10_000;
const MAX_JOURNAL_RECORDS = 100_000;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

const safeFailureAttributesSchema = z.object({
  adapter_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  adapter_version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/u),
  binding_digest: z.string().regex(SHA256_PATTERN),
  code: providerFailureSchema.shape.code,
  event_type: z.literal(SAFE_FAILURE_EVENT),
  failure_class: dashScopeVideoTerminalFailureClassSchema.optional(),
  model_id: z.string().min(1).max(128).nullable(),
  observation_digest: z.string().regex(SHA256_PATTERN),
  phase: providerFailureSchema.shape.phase,
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  retryable: z.boolean(),
  schema_version: z.literal(1),
}).strict();

type SafeFailureAttributes = z.infer<typeof safeFailureAttributesSchema>;

interface Dependencies {
  readonly artifactGet: ArtifactStore["get"];
  readonly artifactList: ArtifactStore["list"];
  readonly artifactStore: Pick<ArtifactStore, "get" | "list">;
  readonly clock: Clock;
  readonly eventAppend: EventJournalPort["append"];
  readonly eventJournal: EventJournalPort;
  readonly eventRead: EventJournalPort["read"];
  readonly now: Clock["now"];
}

export interface UtilityDirectMediaTerminalObservationDependencies {
  readonly artifactStore: Pick<ArtifactStore, "get" | "list">;
  readonly clock: Clock;
  readonly eventJournal: EventJournalPort;
}

export class UtilityDirectMediaTerminalObservationService
implements DirectMediaTaskTerminalObservationVerifier {
  readonly #dependencies: Dependencies;

  constructor(dependencies: UtilityDirectMediaTerminalObservationDependencies) {
    this.#dependencies = snapshotDependencies(dependencies);
  }

  async observeFailure(
    input: AsyncDirectMediaFailureObservationInput,
  ): Promise<AsyncDirectMediaFailureObservation> {
    try {
      const recovery = verifyDirectMediaTaskRecovery(input.recovery);
      const failure = providerFailureSchema.parse(input.failure) as ProviderFailure;
      if (!failureMatchesRecovery(failure, recovery) || failure.retryable) {
        throw terminalObservationFailure();
      }
      const timestamp = Reflect.apply(
        this.#dependencies.now,
        this.#dependencies.clock,
        [],
      );
      if (!(timestamp instanceof Date) || !Number.isFinite(timestamp.getTime())) {
        throw terminalObservationFailure();
      }
      const terminalClass = safeDashScopeVideoTerminalFailureClass(failure);
      const body = Object.freeze({
        adapter_id: failure.adapter.id,
        adapter_version: failure.adapter.version,
        binding_digest: recovery.binding_digest,
        code: failure.code,
        event_type: SAFE_FAILURE_EVENT,
        ...(terminalClass === undefined ? {} : { failure_class: terminalClass }),
        model_id: failure.model_id ?? null,
        phase: failure.phase,
        provider_id: failure.provider_id,
        retryable: failure.retryable,
        schema_version: 1 as const,
      });
      const digest = safeFailureDigest(recovery.identity.task_id, body);
      const attributes = safeFailureAttributesSchema.parse({
        ...body,
        observation_digest: digest,
      });
      const payload = Object.freeze({
        event: Object.freeze({
          attributes: Object.freeze(attributes),
          name: SAFE_FAILURE_EVENT,
          schema_version: 1 as const,
          sequence: 0,
          timestamp: timestamp.toISOString(),
        }),
        kind: "trace" as const,
      });
      const appendedValue = await Reflect.apply(
        this.#dependencies.eventAppend,
        this.#dependencies.eventJournal,
        [recovery.identity.task_id, payload],
      );
      const appended = taskEventRecordSchema.safeParse(appendedValue);
      if (
        !appended.success ||
        !isMatchingSafeFailureRecord(
          appended.data,
          recovery.identity.task_id,
          digest,
        )
      ) {
        throw terminalObservationFailure();
      }
      const observation = Object.freeze({
        digest,
        kind: "safe-failure" as const,
        task_id: recovery.identity.task_id,
      });
      if (!(await this.isDurable(observation))) {
        throw terminalObservationFailure();
      }
      return observation;
    } catch {
      throw terminalObservationFailure();
    }
  }

  async isDurable(
    observation: DirectMediaTaskTerminalObservation,
  ): Promise<boolean> {
    try {
      if (observation.kind === "output") {
        return await this.#isOutputDurable(observation.artifact);
      }
      if (
        observation.kind !== "safe-failure" ||
        !SHA256_PATTERN.test(observation.digest)
      ) {
        return false;
      }
      const taskId = taskIdSchema.safeParse(observation.task_id);
      if (!taskId.success) return false;
      const recordsValue = await Reflect.apply(
        this.#dependencies.eventRead,
        this.#dependencies.eventJournal,
        [taskId.data],
      );
      if (
        !Array.isArray(recordsValue) ||
        recordsValue.length > MAX_JOURNAL_RECORDS
      ) {
        return false;
      }
      const records: TaskEventRecordV1[] = [];
      for (const value of recordsValue) {
        const record = taskEventRecordSchema.safeParse(value);
        if (!record.success) return false;
        records.push(record.data);
      }
      return records.some((record) =>
        isMatchingSafeFailureRecord(record, taskId.data, observation.digest)
      );
    } catch {
      return false;
    }
  }

  async #isOutputDurable(value: unknown): Promise<boolean> {
    const artifact = artifactRefSchema.safeParse(value);
    if (!artifact.success || artifact.data.kind === "audio") return false;
    const recordsValue = await Reflect.apply(
      this.#dependencies.artifactList,
      this.#dependencies.artifactStore,
      [artifact.data.task_id],
    );
    if (
      !Array.isArray(recordsValue) ||
      recordsValue.length > MAX_MANIFEST_RECORDS
    ) {
      return false;
    }
    const records: ArtifactRecord[] = [];
    for (const value of recordsValue) {
      const record = artifactRecordSchema.safeParse(value);
      if (!record.success) return false;
      records.push(record.data);
    }
    const paths = directMediaArtifactPaths(artifact.data.id, artifact.data.kind);
    const matches = records.filter((record) =>
      record.task_id === artifact.data.task_id &&
      record.kind === artifact.data.kind &&
      record.sha256 === artifact.data.digest &&
      record.size > 0 &&
      paths.has(record.path)
    );
    if (matches.length !== 1) return false;
    const record = matches[0]!;
    const bytes = await Reflect.apply(
      this.#dependencies.artifactGet,
      this.#dependencies.artifactStore,
      [artifact.data.task_id, record.path],
    );
    return bytes instanceof Uint8Array &&
      bytes.byteLength === record.size &&
      sha256(bytes) === artifact.data.digest;
  }
}

function snapshotDependencies(
  value: UtilityDirectMediaTerminalObservationDependencies,
): Dependencies {
  if (
    value === null ||
    typeof value !== "object" ||
    value.artifactStore === null ||
    typeof value.artifactStore !== "object" ||
    typeof value.artifactStore.get !== "function" ||
    typeof value.artifactStore.list !== "function" ||
    value.clock === null ||
    typeof value.clock !== "object" ||
    typeof value.clock.now !== "function" ||
    value.eventJournal === null ||
    typeof value.eventJournal !== "object" ||
    typeof value.eventJournal.append !== "function" ||
    typeof value.eventJournal.read !== "function"
  ) {
    throw terminalObservationFailure();
  }
  return Object.freeze({
    artifactGet: value.artifactStore.get,
    artifactList: value.artifactStore.list,
    artifactStore: value.artifactStore,
    clock: value.clock,
    eventAppend: value.eventJournal.append,
    eventJournal: value.eventJournal,
    eventRead: value.eventJournal.read,
    now: value.clock.now,
  });
}

function failureMatchesRecovery(
  failure: ProviderFailure,
  recovery: ReturnType<typeof verifyDirectMediaTaskRecovery>,
): boolean {
  return failure.provider_id === recovery.identity.provider_id &&
    (failure.model_id === undefined || failure.model_id === recovery.identity.model_id) &&
    failure.adapter.id === recovery.protocol.adapter.id &&
    failure.adapter.version === recovery.protocol.adapter.version;
}

function directMediaArtifactPaths(
  artifactId: string,
  kind: "image" | "video",
): ReadonlySet<string> {
  const extensions = kind === "image"
    ? ["gif", "jpg", "png", "webp"]
    : ["mp4", "mov", "webm"];
  return new Set(extensions.map((extension) => `media/${artifactId}.${extension}`));
}

function isMatchingSafeFailureRecord(
  record: TaskEventRecordV1,
  taskId: TaskId,
  digest: string,
): boolean {
  if (
    record.task_id !== taskId ||
    record.kind !== "trace" ||
    record.event.name !== SAFE_FAILURE_EVENT
  ) {
    return false;
  }
  const attributes = safeFailureAttributesSchema.safeParse(record.event.attributes);
  if (
    !attributes.success ||
    attributes.data.observation_digest !== digest
  ) {
    return false;
  }
  return safeFailureDigest(taskId, withoutObservationDigest(attributes.data)) === digest;
}

export function readDirectMediaSafeFailure(record: TaskEventRecordV1, taskId: TaskId): SafeFailureAttributes | undefined {
  if (record.kind !== "trace" || record.event.name !== SAFE_FAILURE_EVENT) return;
  const parsed = safeFailureAttributesSchema.safeParse(record.event.attributes);
  if (parsed.success && isMatchingSafeFailureRecord(record, taskId, parsed.data.observation_digest)) return parsed.data;
}

function withoutObservationDigest(
  attributes: SafeFailureAttributes,
): Omit<SafeFailureAttributes, "observation_digest"> {
  return {
    adapter_id: attributes.adapter_id,
    adapter_version: attributes.adapter_version,
    binding_digest: attributes.binding_digest,
    code: attributes.code,
    event_type: attributes.event_type,
    ...(attributes.failure_class === undefined ? {} : { failure_class: attributes.failure_class }),
    model_id: attributes.model_id,
    phase: attributes.phase,
    provider_id: attributes.provider_id,
    retryable: attributes.retryable,
    schema_version: attributes.schema_version,
  };
}

function safeFailureDigest(taskId: TaskId, body: object): string {
  return createHash("sha256")
    .update(SAFE_FAILURE_DIGEST_DOMAIN, "utf8")
    .update(canonicalProviderJson({ body, task_id: taskId }), "utf8")
    .digest("hex");
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function terminalObservationFailure(): TypeError {
  return new TypeError("Direct media terminal observation failed");
}
