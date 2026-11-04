import {
  generationTaskIdSchema,
  type GenerationTaskId,
  type ProviderConfigSnapshot,
} from "@onepix/model-ports";
import {
  canonicalProviderJson,
  directMediaTaskModelDigest,
  directMediaTaskProfileDigest,
  directMediaTaskIdentityKey,
  directMediaTaskIdentitySchema,
  verifyProviderConfigSnapshot,
  verifyDirectMediaTaskRecovery,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskIdentity,
  type DirectMediaTaskRecovery,
} from "@onepix/provider-adapters";

export interface UtilityDirectMediaRecoveryDependencies {
  readonly bindings: Pick<DirectMediaTaskBindingStore, "require"> &
    Partial<Pick<DirectMediaTaskBindingStore, "findRecoverableByTaskSnapshot">>;
}

export interface UtilityDirectMediaRecoveryDiscovery {
  readonly snapshot: ProviderConfigSnapshot;
  readonly task_id: GenerationTaskId;
  readonly request_digest?: string;
}

/** The snapshot cleanup predicate wired by native assembly. Existence grants no lease. */
export function createUtilityDirectMediaSnapshotRetention(bindings:UtilityDirectMediaRecoveryDependencies["bindings"]){
  return async(taskId:GenerationTaskId,snapshot:ProviderConfigSnapshot):Promise<boolean>=>{
    if(!bindings.findRecoverableByTaskSnapshot)throw new UtilityDirectMediaRecoveryError();
    // Retention asks whether evidence exists, including accounting-owned or
    // ambiguous jobs. It cannot elect a lease or grant an execution authority.
    return (await bindings.findRecoverableByTaskSnapshot({task_id:taskId,snapshot})).length>0;
  };
}

export class UtilityDirectMediaRecoveryError extends Error {
  readonly code = "CONFIG_INVALID" as const;

  constructor() {
    super("Direct media recovery failed");
    this.name = "UtilityDirectMediaRecoveryError";
  }
}

export class UtilityDirectMediaRecoveryService {
  readonly #bindings: UtilityDirectMediaRecoveryDependencies["bindings"];

  constructor(dependencies: UtilityDirectMediaRecoveryDependencies) {
    if (typeof dependencies.bindings.require !== "function") {
      throw new TypeError("Invalid direct media recovery dependencies");
    }
    this.#bindings = dependencies.bindings;
  }

  async discoverForTaskSnapshot(
    input: UtilityDirectMediaRecoveryDiscovery,
  ): Promise<DirectMediaTaskRecovery | undefined> {
    try {
      const taskId = generationTaskIdSchema.parse(input.task_id);
      const snapshot = verifyProviderConfigSnapshot(input.snapshot);
      const discover = this.#bindings.findRecoverableByTaskSnapshot;
      if (typeof discover !== "function") {
        throw new TypeError("Direct media recovery discovery is unavailable");
      }
      const candidates = ownRecoveryValues(await discover.call(this.#bindings, {
        snapshot,
        task_id: taskId,
        ...(input.request_digest===undefined?{}:{request_digest:input.request_digest}),
      })).map(verifyDirectMediaTaskRecovery).filter(candidate=>input.request_digest===undefined?candidate.output_owner===undefined&&candidate.state!=="completed":candidate.request_digest===input.request_digest);
      if (candidates.length === 0) return undefined;
      if (candidates.length !== 1) {
        throw new TypeError("Direct media recovery is ambiguous");
      }
      const recovery = verifyDirectMediaTaskRecovery(candidates[0]);
      verifyRecoveryAgainstSnapshot(recovery, taskId, snapshot);
      return recovery;
    } catch {
      throw new UtilityDirectMediaRecoveryError();
    }
  }

  async recover(identityValue: DirectMediaTaskIdentity): Promise<DirectMediaTaskRecovery> {
    try {
      const identity = directMediaTaskIdentitySchema.parse(identityValue);
      const recovery = verifyDirectMediaTaskRecovery(
        await this.#bindings.require(identity),
      );
      if (
        directMediaTaskIdentityKey(recovery) !==
          directMediaTaskIdentityKey(identity) ||
        recovery.profile.value.credential_ref === undefined ||
        recovery.profile.value.credential_ref !== recovery.credential_ref ||
        recovery.profile.value.credential_kind === "none"
      ) {
        throw new TypeError("Direct media recovery is invalid");
      }
      return recovery;
    } catch {
      throw new UtilityDirectMediaRecoveryError();
    }
  }
}

function verifyRecoveryAgainstSnapshot(
  recovery: DirectMediaTaskRecovery,
  taskId: GenerationTaskId,
  snapshot: ProviderConfigSnapshot,
): void {
  if (
    recovery.state === "detached" ||
    recovery.identity.task_id !== taskId ||
    recovery.identity.snapshot_id !== snapshot.snapshot_id ||
    recovery.registry_snapshot.snapshot_id !== snapshot.snapshot_id
  ) {
    throw new TypeError("Direct media recovery snapshot is invalid");
  }

  const profiles = snapshot.profiles.filter(
    (candidate) => candidate.profile_id === recovery.identity.profile_id,
  );
  if (profiles.length !== 1) {
    throw new TypeError("Direct media recovery profile is invalid");
  }
  const profile = profiles[0]!;
  if (
    directMediaTaskProfileDigest(profile) !== recovery.profile.digest ||
    canonicalProviderJson(profile) !== canonicalProviderJson(recovery.profile.value) ||
    profile.provider_id !== recovery.identity.provider_id ||
    profile.adapter.id !== recovery.profile.value.adapter.id ||
    profile.adapter.version !== recovery.profile.value.adapter.version ||
    profile.credential_ref === undefined ||
    profile.credential_ref !== recovery.credential_ref ||
    profile.credential_kind === "none"
  ) {
    throw new TypeError("Direct media recovery profile drifted");
  }

  const models = profile.models.filter(
    (candidate) =>
      candidate.model_id === recovery.identity.model_id &&
      candidate.version === recovery.identity.model_version,
  );
  if (models.length !== 1) {
    throw new TypeError("Direct media recovery model is invalid");
  }
  const model = models[0]!;
  if (
    directMediaTaskModelDigest(model) !== recovery.model.digest ||
    canonicalProviderJson(model) !== canonicalProviderJson(recovery.model.value) ||
    model.provider_id !== recovery.identity.provider_id ||
    model.adapter.id !== profile.adapter.id ||
    model.adapter.version !== profile.adapter.version ||
    recovery.protocol.digest !== recovery.identity.protocol_digest ||
    recovery.protocol.provider_id !== model.provider_id ||
    recovery.protocol.model_id !== model.model_id ||
    recovery.protocol.model_version !== model.version ||
    recovery.protocol.adapter.id !== model.adapter.id ||
    recovery.protocol.adapter.version !== model.adapter.version
  ) {
    throw new TypeError("Direct media recovery model or protocol drifted");
  }

  const operationMustBeExact = recovery.protocol.provider_id === "kling";
  if (
    recovery.operation !== undefined &&
      recovery.operation !== recovery.protocol.operation ||
    operationMustBeExact && recovery.operation !== recovery.protocol.operation
  ) {
    throw new TypeError("Direct media recovery operation drifted");
  }
}

function ownRecoveryValues(value: unknown): unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    Object.getOwnPropertySymbols(value).length !== 0
  ) {
    throw new TypeError("Direct media recovery candidates are invalid");
  }
  const length = Object.getOwnPropertyDescriptor(value, "length");
  if (
    length === undefined ||
    !("value" in length) ||
    !Number.isSafeInteger(length.value) ||
    length.value < 0 ||
    Object.getOwnPropertyNames(value).length !== length.value + 1
  ) {
    throw new TypeError("Direct media recovery candidates are invalid");
  }
  const candidates: unknown[] = [];
  for (let index = 0; index < length.value; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !("value" in descriptor)
    ) {
      throw new TypeError("Direct media recovery candidates are invalid");
    }
    candidates.push(descriptor.value);
  }
  return candidates;
}
