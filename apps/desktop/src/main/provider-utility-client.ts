import type { TextExecutionConfigV1 } from "@onepix/model-ports";
import {
  utilityCommandSchema,
  utilityEventSchema,
  providerVoiceCatalogResultSchema,
  providerModelCapabilityProbeResultV1Schema,
  type ProviderModelCapabilityProbeResultV1,
  type ActionTransferCapabilityEntry,
  type ImageToVideoCapabilityEntry,
  type ProviderActivationResult,
  type ProviderConnectionCapabilitySummary,
  type ProviderConnectionTestResult,
  type ProviderModelCatalogRefresh,
  type ProviderVoiceCatalogResult,
  type ProviderRemovalReservationId,
  type PreparedProviderRegistry,
  type PreparedProviderWorkflowRefresh,
  type ProviderUtilityClient as ProviderUtilityClientContract,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import type {
  CredentialRef,
  ProviderConfigSnapshot,
  ProviderProfileId,
  ProviderSnapshotId,
  WorkflowCatalogEntry,
} from "@onepix/model-ports";

import { cloneAndFreezeProviderModelCatalogRefresh } from "../shared/provider-model-refresh.js";

const MAX_ISSUED_REQUEST_IDS = 4_096;
const PROVIDER_REQUEST_TRANSPORT_GRACE_MS = 30_000;

export interface ProviderUtilityClientTimer {
  clearTimeout(handle: unknown): void;
  setTimeout(callback: () => void, delayMs: number): unknown;
}

export interface ProviderUtilityClientSupervisor {
  onGenerationDisposed(listener: () => void): () => void;
  onGenerationReady(listener: () => void): () => void;
  protectProviderRemoval?(reservationId: ProviderRemovalReservationId): void;
  releaseProviderRemoval?(reservationId: ProviderRemovalReservationId): void;
  request(command: UtilityCommand): void;
  restart(): void;
  subscribe(listener: (event: UtilityEvent) => void): () => void;
}

export interface ProviderUtilityClientDependencies {
  readonly clock: { now(): Date };
  readonly currentSnapshot: () => ProviderConfigSnapshot;
  readonly nextRequestId: () => string;
  readonly requestTimeoutMs: number;
  readonly supervisor: ProviderUtilityClientSupervisor;
  readonly timer: ProviderUtilityClientTimer;
}

interface PendingRequest {
  readonly abortListener: (() => void) | undefined;
  readonly expectedType: UtilityEvent["type"];
  readonly reject: (error: ProviderUtilityClientError) => void;
  readonly resolve: (event: UtilityEvent) => void;
  readonly signal: AbortSignal | undefined;
  timeout: unknown;
  readonly workflowRefresh: {
    readonly profileId: ProviderProfileId;
    readonly snapshotId: ProviderSnapshotId;
    readonly startedAtMs: number;
    readonly minimumTimeoutMs: number;
    readonly providerTimeoutMs: number;
    readonly concurrency: number;
    observed: boolean;
  } | undefined;
}

interface ReadinessWaiter {
  readonly reject: (error: ProviderUtilityClientError) => void;
  readonly resolve: (result: ProviderActivationResult) => void;
  readonly snapshotId: ProviderSnapshotId;
  timeout: unknown;
}

export class ProviderUtilityClientError extends Error {
  readonly code: string;

  constructor(code: string) {
    super("Provider Utility request failed");
    this.code = code;
    this.name = "ProviderUtilityClientError";
  }
}

export class ProviderUtilityClient implements ProviderUtilityClientContract {
  readonly #dependencies: ProviderUtilityClientDependencies;
  readonly #issuedRequestIds = new Set<string>();
  readonly #pending = new Map<string, PendingRequest>();
  readonly #readinessWaiters = new Set<ReadinessWaiter>();
  readonly #removeDisposedListener: () => void;
  readonly #removeEventListener: () => void;
  readonly #removeReadyListener: () => void;
  #activeSnapshotId: ProviderSnapshotId | null = null;
  #disposed = false;
  #generationApply: Promise<ProviderActivationResult> | undefined;
  #protectedRemoval: ProviderRemovalReservationId | undefined;
  #readinessError: ProviderUtilityClientError | undefined;
  #readySnapshotId: ProviderSnapshotId | null = null;
  #restartSnapshot: ProviderConfigSnapshot | undefined;

  constructor(dependencies: ProviderUtilityClientDependencies) {
    if (
      !Number.isSafeInteger(dependencies.requestTimeoutMs) ||
      dependencies.requestTimeoutMs <= 0
    ) {
      throw new TypeError("Invalid Provider Utility timeout");
    }
    this.#dependencies = dependencies;
    this.#removeEventListener = dependencies.supervisor.subscribe(
      (event) => this.#handleEvent(event),
    );
    this.#removeDisposedListener = dependencies.supervisor.onGenerationDisposed(
      () => this.#handleGenerationDisposed(),
    );
    this.#removeReadyListener = dependencies.supervisor.onGenerationReady(
      () => this.#handleGenerationReady(),
    );
  }

  activeSnapshotId(): ProviderSnapshotId | null {
    return this.#activeSnapshotId;
  }

  isReady(snapshotId: ProviderSnapshotId): boolean {
    return !this.#disposed && this.#readySnapshotId === snapshotId;
  }

  waitUntilReady(snapshotId: ProviderSnapshotId): Promise<ProviderActivationResult> {
    if (this.isReady(snapshotId)) {
      return Promise.resolve(Object.freeze({ snapshot_id: snapshotId }));
    }
    if (this.#disposed) return Promise.reject(clientError("PROVIDER_UTILITY_DISPOSED"));
    if (this.#readinessError !== undefined) {
      return Promise.reject(this.#readinessError);
    }
    return new Promise((resolve, reject) => {
      const waiter: ReadinessWaiter = {
        reject,
        resolve,
        snapshotId,
        timeout: undefined,
      };
      try {
        waiter.timeout = this.#dependencies.timer.setTimeout(
          () => this.#timeoutReadiness(waiter),
          Math.min(this.#dependencies.requestTimeoutMs * 12, 60_000),
        );
      } catch {
        reject(clientError("PROVIDER_UTILITY_TIMEOUT"));
        return;
      }
      this.#readinessWaiters.add(waiter);
    });
  }

  async prepareSnapshot(
    snapshot: ProviderConfigSnapshot,
  ): Promise<PreparedProviderRegistry> {
    const event = await this.#request(
      "provider.prepared",
      (metadata) => ({ ...metadata, snapshot, type: "provider.prepare" }),
    );
    if (event.type !== "provider.prepared") throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    return Object.freeze({
      prepared_id: event.prepared_id,
      snapshot_id: event.snapshot_id,
    });
  }

  async activatePrepared(preparedId: string): Promise<ProviderActivationResult> {
    const event = await this.#request(
      "provider.activated",
      (metadata) => ({ ...metadata, prepared_id: preparedId, type: "provider.activate" }),
    );
    if (event.type !== "provider.activated") throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    return Object.freeze({ snapshot_id: event.snapshot_id });
  }

  async activateRemovalPrepared(
    preparedId: string,
    reservationId: ProviderRemovalReservationId,
  ): Promise<ProviderActivationResult> {
    const event = await this.#request(
      "provider.activated",
      (metadata) => ({
        ...metadata,
        prepared_id: preparedId,
        reservation_id: reservationId,
        type: "provider.removal-activate",
      }),
    );
    if (event.type !== "provider.activated") {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    return Object.freeze({ snapshot_id: event.snapshot_id });
  }

  async discardPrepared(preparedId: string): Promise<void> {
    const event = await this.#request(
      "provider.discarded",
      (metadata) => ({ ...metadata, prepared_id: preparedId, type: "provider.discard" }),
    );
    if (event.type !== "provider.discarded") throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
  }

  async hasProfileReferences(profileId: ProviderProfileId): Promise<boolean> {
    const event = await this.#request(
      "provider.profile-referenced",
      (metadata) => ({
        ...metadata,
        profile_id: profileId,
        type: "provider.profile-references",
      }),
    );
    if (event.type !== "provider.profile-referenced") {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    return event.referenced;
  }

  async hasCredentialReferences(reference: CredentialRef): Promise<boolean> {
    const event = await this.#request(
      "provider.credential-referenced",
      (metadata) => ({
        ...metadata,
        credential_ref: reference,
        type: "provider.credential-references",
      }),
    );
    if (event.type !== "provider.credential-referenced") {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    return event.referenced;
  }

  async reserveProfileRemoval(
    profileId: ProviderProfileId,
  ): Promise<ProviderRemovalReservationId> {
    const event = await this.#request(
      "provider.removal-reserved",
      (metadata) => ({
        ...metadata,
        profile_id: profileId,
        type: "provider.profile-removal-reserve",
      }),
    );
    if (event.type !== "provider.removal-reserved") {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    return event.reservation_id;
  }

  async reserveCredentialRemoval(
    reference: CredentialRef,
  ): Promise<ProviderRemovalReservationId> {
    const event = await this.#request(
      "provider.removal-reserved",
      (metadata) => ({
        ...metadata,
        credential_ref: reference,
        type: "provider.credential-removal-reserve",
      }),
    );
    if (event.type !== "provider.removal-reserved") {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    return event.reservation_id;
  }

  async releaseRemovalReservation(
    reservationId: ProviderRemovalReservationId,
  ): Promise<void> {
    try {
      const event = await this.#request(
        "provider.removal-released",
        (metadata) => ({
          ...metadata,
          reservation_id: reservationId,
          type: "provider.removal-release",
        }),
      );
      if (event.type !== "provider.removal-released") {
        throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
      }
    } finally {
      let localReleased = false;
      try {
        this.#dependencies.supervisor.releaseProviderRemoval?.(reservationId);
        localReleased = true;
      } catch {
        // A failed local release remains fail-closed until owner disposal.
      }
      if (localReleased && this.#protectedRemoval === reservationId) {
        this.#protectedRemoval = undefined;
      }
    }
  }

  async protectRemovalReservation(
    reservationId: ProviderRemovalReservationId,
  ): Promise<void> {
    this.#dependencies.supervisor.protectProviderRemoval?.(reservationId);
    this.#protectedRemoval = reservationId;
    const event = await this.#request(
      "provider.removal-protected",
      (metadata) => ({
        ...metadata,
        reservation_id: reservationId,
        type: "provider.removal-protect",
      }),
    );
    if (event.type !== "provider.removal-protected") {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
  }

  async renewRemovalReservation(
    reservationId: ProviderRemovalReservationId,
  ): Promise<void> {
    const event = await this.#request(
      "provider.removal-renewed",
      (metadata) => ({
        ...metadata,
        reservation_id: reservationId,
        type: "provider.removal-renew",
      }),
    );
    if (event.type !== "provider.removal-renewed") {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
  }

  async applyStartupSnapshot(
    snapshot: ProviderConfigSnapshot,
  ): Promise<ProviderActivationResult> {
    const prepared = await this.prepareSnapshot(snapshot);
    return this.activatePrepared(prepared.prepared_id);
  }

  async testConnection(
    profileId: ProviderProfileId,
    signal: AbortSignal,
  ): Promise<ProviderConnectionTestResult> {
    if (signal.aborted) throw clientError("CANCELLED");
    let persistedSnapshotId: ProviderSnapshotId;
    try {
      persistedSnapshotId = this.#dependencies.currentSnapshot().snapshot_id;
    } catch {
      throw clientError("CONFIG_INVALID");
    }
    if (!this.isReady(persistedSnapshotId)) {
      throw clientError("PROVIDER_UTILITY_NOT_READY");
    }
    const event = await this.#request(
      "provider.tested",
      (metadata) => ({ ...metadata, profile_id: profileId, type: "provider.test" }),
      signal,
      this.#profileRequestTimeout(profileId, this.#dependencies.requestTimeoutMs),
    );
    if (event.type !== "provider.tested") throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    return Object.freeze({
      mode: event.mode,
      model_id: event.model_id,
      provider_id: event.provider_id,
    });
  }

  async listConnectionCapabilities(): Promise<
    readonly ProviderConnectionCapabilitySummary[]
  > {
    const event = await this.#request(
      "provider.connection-capabilities-listed",
      (metadata) => ({
        ...metadata,
        type: "provider.connection-capabilities",
      }),
    );
    if (event.type !== "provider.connection-capabilities-listed") {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    return Object.freeze(event.capabilities.map((capability) =>
      Object.freeze({ ...capability })
    ));
  }

  async listActionTransferCapabilities(): Promise<
    readonly ActionTransferCapabilityEntry[]
  > {
    const event = await this.#request(
      "provider.action-transfer-cataloged",
      (metadata) => ({ ...metadata, type: "provider.action-transfer-catalog" }),
    );
    if (event.type !== "provider.action-transfer-cataloged") {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    return Object.freeze(event.capabilities.map((entry) => Object.freeze({
      ...entry,
      selection: Object.freeze({ ...entry.selection }),
    })));
  }

  async listImageToVideoCapabilities(): Promise<
    readonly ImageToVideoCapabilityEntry[]
  > {
    const event = await this.#request(
      "provider.i2v-cataloged",
      (metadata) => ({ ...metadata, type: "provider.i2v-catalog" }),
    );
    if (event.type !== "provider.i2v-cataloged") {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    return Object.freeze(event.capabilities.map((entry) => Object.freeze({
      ...entry,
      selection: Object.freeze({ ...entry.selection }),
    })));
  }

  async listWorkflowCatalog(): Promise<readonly WorkflowCatalogEntry[]> {
    const event = await this.#request(
      "provider.workflow-cataloged",
      (metadata) => ({ ...metadata, type: "provider.workflow-catalog" }),
    );
    if (event.type !== "provider.workflow-cataloged") {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    return Object.freeze(event.workflows);
  }

  async probeModelCapabilities(
    profileId: ProviderProfileId,
    modelId: string,
    signal: AbortSignal,
    executionConfig?: TextExecutionConfigV1,
    verifyVision?: boolean,
    reuseVerified?: boolean,
  ): Promise<ProviderModelCapabilityProbeResultV1> {
    if (signal.aborted) throw clientError("CANCELLED");
    let snapshotId: ProviderSnapshotId;
    try {
      snapshotId = this.#dependencies.currentSnapshot().snapshot_id;
    } catch {
      throw clientError("CONFIG_INVALID");
    }
    if (!this.isReady(snapshotId)) throw clientError("PROVIDER_UTILITY_NOT_READY");
    const event = await this.#request(
      "provider.model-capabilities-probed",
      (metadata) => ({
        ...metadata,
        ...(executionConfig === undefined ? {} : { execution_config: executionConfig }),
        ...(verifyVision && reuseVerified ? { reuse_verified: true as const } : {}),
        probe_authorization: { allow_unknown_cost: true, max_calls: verifyVision ? 2 : 1 },
        model_id: modelId,
        profile_id: profileId,
        type: "provider.model-capability-probe",
      }),
      signal,
      verifyVision ? 65_000 : Math.min(Math.max(this.#dependencies.requestTimeoutMs, 35_000), 60_000),
    );
    if (
      event.type !== "provider.model-capabilities-probed" ||
      event.profile_id !== profileId || event.model_id !== modelId ||
      event.snapshot_id !== snapshotId || (!verifyVision && event.vision_observation !== undefined)
    ) throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    try {
      if (this.#dependencies.currentSnapshot().snapshot_id !== snapshotId) {
        throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
      }
      const result = providerModelCapabilityProbeResultV1Schema.parse({
        model_id: event.model_id,
        observation: event.observation,
        ...(event.vision_observation === undefined ? {} : { vision_observation: event.vision_observation }),
        profile_id: event.profile_id,
        schema_version: event.schema_version,
        snapshot_id: event.snapshot_id,
      });
      if (result.vision_observation) Object.freeze(result.vision_observation);
      return Object.freeze({ ...result, observation: Object.freeze(result.observation) });
    } catch {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
  }

  async refreshModels(
    profileId: ProviderProfileId,
  ): Promise<ProviderModelCatalogRefresh> {
    const event = await this.#request(
      "provider.models-refreshed",
      (metadata) => ({
        ...metadata,
        profile_id: profileId,
        type: "provider.model-refresh",
      }),
      undefined,
      this.#profileRequestTimeout(profileId, Math.max(this.#dependencies.requestTimeoutMs * 12, 60_000)),
    );
    if (
      event.type !== "provider.models-refreshed" ||
      event.profile_id !== profileId ||
      event.stale !== false
    ) {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    try {
      return cloneAndFreezeProviderModelCatalogRefresh({
        models: event.models,
        profile_id: event.profile_id,
        stale: false,
      });
    } catch {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
  }

  async listVoices(
    profileId: ProviderProfileId,
    modelId: string,
  ): Promise<ProviderVoiceCatalogResult> {
    const event = await this.#request(
      "provider.voices-listed",
      (metadata) => ({
        ...metadata,
        model_id: modelId,
        profile_id: profileId,
        type: "provider.voice-list",
      }),
    );
    if (
      event.type !== "provider.voices-listed" ||
      event.profile_id !== profileId ||
      event.model_id !== modelId
    ) {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    try {
      return providerVoiceCatalogResultSchema.parse({
        catalog: event.catalog,
        custom_voice_id_allowed: event.custom_voice_id_allowed,
      });
    } catch {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
  }

  async refreshVoices(
    profileId: ProviderProfileId,
    modelId: string,
  ): Promise<ProviderVoiceCatalogResult> {
    const event = await this.#request(
      "provider.voices-refreshed",
      (metadata) => ({
        ...metadata,
        model_id: modelId,
        profile_id: profileId,
        type: "provider.voice-refresh",
      }),
      undefined,
      this.#profileRequestTimeout(profileId, Math.max(this.#dependencies.requestTimeoutMs * 12, 60_000)),
    );
    if (
      event.type !== "provider.voices-refreshed" ||
      event.profile_id !== profileId ||
      event.model_id !== modelId
    ) {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    try {
      return providerVoiceCatalogResultSchema.parse({
        catalog: event.catalog,
        custom_voice_id_allowed: event.custom_voice_id_allowed,
      });
    } catch {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
  }

  async prepareWorkflowRefresh(
    profileId: ProviderProfileId,
    snapshot: ProviderConfigSnapshot,
    signal?: AbortSignal,
  ): Promise<PreparedProviderWorkflowRefresh> {
    const event = await this.#request(
      "provider.workflow-refreshed",
      (metadata) => ({
        ...metadata,
        profile_id: profileId,
        snapshot,
        type: "provider.workflow-refresh",
      }),
      signal,
      Math.max(this.#dependencies.requestTimeoutMs * 12, 60_000),
    );
    if (
      event.type !== "provider.workflow-refreshed" ||
      event.profile_id !== profileId ||
      event.snapshot_id !== snapshot.snapshot_id
    ) {
      throw clientError("PROVIDER_UTILITY_INVALID_RESPONSE");
    }
    return Object.freeze({
      prepared_id: event.prepared_id,
      profile_id: event.profile_id,
      snapshot_id: event.snapshot_id,
      workflow_availability: event.workflow_availability,
    });
  }

  restartAndApply(
    snapshot: ProviderConfigSnapshot,
  ): Promise<ProviderActivationResult> {
    this.#assertAvailable();
    this.#restartSnapshot = snapshot;
    this.#readinessError = undefined;
    this.#markUnready();
    const waiting = this.waitUntilReady(snapshot.snapshot_id);
    try {
      this.#dependencies.supervisor.restart();
    } catch {
      this.#failReadiness(clientError("PROVIDER_UTILITY_RESTART_FAILED"));
    }
    return waiting;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#protectedRemoval = undefined;
    this.#removeReadyListener();
    this.#removeDisposedListener();
    this.#removeEventListener();
    this.#rejectPending(clientError("PROVIDER_UTILITY_DISPOSED"));
    this.#failReadiness(clientError("PROVIDER_UTILITY_DISPOSED"));
    this.#markUnready();
  }

  #profileRequestTimeout(profileId: ProviderProfileId, minimumMs: number): number {
    try {
      const profile = this.#dependencies.currentSnapshot().profiles.find(value => value.profile_id === profileId);
      return profile === undefined ? minimumMs : Math.max(minimumMs, profile.limits.total_timeout_ms + PROVIDER_REQUEST_TRANSPORT_GRACE_MS);
    } catch {
      return minimumMs;
    }
  }

  #request(
    expectedType: UtilityEvent["type"],
    createCommand: (
      metadata: Pick<UtilityCommand, "request_id" | "schema_version" | "timestamp">,
    ) => unknown,
    signal?: AbortSignal,
    timeoutMs = this.#dependencies.requestTimeoutMs,
  ): Promise<UtilityEvent> {
    try {
      this.#assertAvailable();
    } catch (error) {
      return Promise.reject(error);
    }
    if (signal?.aborted === true) return Promise.reject(clientError("CANCELLED"));
    if (this.#issuedRequestIds.size >= MAX_ISSUED_REQUEST_IDS) {
      return Promise.reject(clientError("PROVIDER_REQUEST_LIMIT"));
    }
    const requestId = this.#dependencies.nextRequestId();
    if (this.#issuedRequestIds.has(requestId)) {
      return Promise.reject(clientError("PROVIDER_REQUEST_ID_REUSED"));
    }

    let command: UtilityCommand;
    try {
      command = utilityCommandSchema.parse(createCommand({
        request_id: requestId,
        schema_version: 1,
        timestamp: this.#dependencies.clock.now().toISOString(),
      }));
    } catch {
      return Promise.reject(clientError("PROVIDER_UTILITY_INVALID_REQUEST"));
    }
    this.#issuedRequestIds.add(requestId);

    return new Promise<UtilityEvent>((resolve, reject) => {
      const cancelProbe = (): void => {
        if (command.type !== "provider.model-capability-probe") return;
        try {
          this.#dependencies.supervisor.request(utilityCommandSchema.parse({
            request_id: requestId,
            schema_version: 1,
            timestamp: this.#dependencies.clock.now().toISOString(),
            type: "provider.model-capability-probe-cancel",
          }));
        } catch {
          // Cancellation remains locally terminal if the Utility generation is gone.
        }
      };
      const abortListener = signal === undefined
        ? undefined
        : () => this.#finishRequest(requestId, () => {
            reject(clientError("CANCELLED"));
            cancelProbe();
          });
      const timeout = this.#dependencies.timer.setTimeout(
        () => this.#finishRequest(
          requestId,
          () => {
            reject(clientError("PROVIDER_UTILITY_TIMEOUT"));
            cancelProbe();
          },
        ),
        timeoutMs,
      );
      const profile = command.type === "provider.workflow-refresh"
        ? command.snapshot.profiles.find(value => value.profile_id === command.profile_id)
        : undefined;
      this.#pending.set(requestId, {
        abortListener,
        expectedType,
        reject,
        resolve,
        signal,
        timeout,
        workflowRefresh: command.type === "provider.workflow-refresh" && profile !== undefined ? {
          profileId: command.profile_id, snapshotId: command.snapshot.snapshot_id,
          startedAtMs: this.#dependencies.clock.now().getTime(), minimumTimeoutMs: timeoutMs,
          providerTimeoutMs: profile.limits.total_timeout_ms, concurrency: Math.min(profile.limits.concurrency, 4), observed: false,
        } : undefined,
      });
      signal?.addEventListener("abort", abortListener!, { once: true });
      try {
        this.#dependencies.supervisor.request(command);
      } catch {
        this.#finishRequest(
          requestId,
          () => reject(clientError("PROVIDER_UTILITY_UNAVAILABLE")),
        );
      }
      if (signal?.aborted === true) abortListener?.();
    });
  }

  #handleEvent(event: UtilityEvent): void {
    if (this.#disposed) return;
    if (!event.type.startsWith("provider.")) return;
    const pending = this.#pending.get(event.request_id);
    if (pending === undefined) return;
    if (event.type === "provider.workflow-refresh-started") {
      const original = pending.workflowRefresh;
      const parsed = utilityEventSchema.safeParse(event);
      if (!original || original.observed || !parsed.success || parsed.data.type !== "provider.workflow-refresh-started" ||
          event.profile_id !== original.profileId || event.snapshot_id !== original.snapshotId || event.workload.concurrency !== original.concurrency) return;
      const batchMs = Math.ceil(event.workload.source_count / original.concurrency) * original.providerTimeoutMs + PROVIDER_REQUEST_TRANSPORT_GRACE_MS;
      const deadline = original.startedAtMs + Math.max(original.minimumTimeoutMs, batchMs);
      original.observed = true;
      this.#dependencies.timer.clearTimeout(pending.timeout);
      pending.timeout = this.#dependencies.timer.setTimeout(() => this.#finishRequest(event.request_id,
        () => pending.reject(clientError("PROVIDER_UTILITY_TIMEOUT"))), Math.max(0, deadline - this.#dependencies.clock.now().getTime()));
      return;
    }
    if (event.type === "provider.failed") {
      this.#finishRequest(
        event.request_id,
        () => pending.reject(clientError(safeErrorCode(event.error.code))),
      );
      return;
    }
    if (event.type !== pending.expectedType) {
      this.#finishRequest(
        event.request_id,
        () => pending.reject(clientError("PROVIDER_UTILITY_INVALID_RESPONSE")),
      );
      return;
    }
    if (event.type === "provider.activated") {
      this.#activeSnapshotId = event.snapshot_id;
      let persistedId: ProviderSnapshotId | undefined;
      try {
        persistedId = this.#dependencies.currentSnapshot().snapshot_id;
      } catch {
        persistedId = undefined;
      }
      this.#readySnapshotId = persistedId === event.snapshot_id
        ? event.snapshot_id
        : null;
      if (this.#readySnapshotId !== null) this.#readinessError = undefined;
    }
    this.#finishRequest(event.request_id, () => pending.resolve(event));
  }

  #handleGenerationDisposed(): void {
    if (this.#disposed) return;
    this.#generationApply = undefined;
    this.#readinessError = undefined;
    this.#rejectPending(clientError("PROVIDER_UTILITY_RESTARTED"));
    this.#markUnready();
  }

  #handleGenerationReady(): void {
    if (this.#disposed) return;
    let snapshot: ProviderConfigSnapshot;
    try {
      snapshot = this.#restartSnapshot ?? this.#dependencies.currentSnapshot();
    } catch {
      this.#failReadiness(clientError("CONFIG_INVALID"));
      return;
    }
    this.#readinessError = undefined;
    this.#markUnready();
    const operation = this.applyStartupSnapshot(snapshot);
    this.#generationApply = operation;
    void operation.then(
      (result) => {
        if (this.#disposed || this.#generationApply !== operation) return;
        if (result.snapshot_id !== snapshot.snapshot_id) {
          this.#failReadiness(clientError("PROVIDER_SNAPSHOT_MISMATCH"));
          return;
        }
        this.#restartSnapshot = undefined;
        this.#activeSnapshotId = result.snapshot_id;
        this.#readinessError = undefined;
        this.#readySnapshotId = result.snapshot_id;
        this.#resolveReadiness(result);
      },
      (error: unknown) => {
        if (this.#disposed || this.#generationApply !== operation) return;
        this.#failReadiness(normalizeClientError(error));
      },
    );
  }

  #finishRequest(requestId: string, finish: () => void): void {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) return;
    this.#pending.delete(requestId);
    this.#dependencies.timer.clearTimeout(pending.timeout);
    if (pending.abortListener !== undefined) {
      pending.signal?.removeEventListener("abort", pending.abortListener);
    }
    finish();
  }

  #rejectPending(error: ProviderUtilityClientError): void {
    for (const [requestId, pending] of [...this.#pending]) {
      this.#finishRequest(requestId, () => pending.reject(error));
    }
  }

  #resolveReadiness(result: ProviderActivationResult): void {
    for (const waiter of [...this.#readinessWaiters]) {
      if (waiter.snapshotId !== result.snapshot_id) continue;
      this.#readinessWaiters.delete(waiter);
      this.#dependencies.timer.clearTimeout(waiter.timeout);
      waiter.resolve(result);
    }
  }

  #timeoutReadiness(waiter: ReadinessWaiter): void {
    if (!this.#readinessWaiters.delete(waiter)) return;
    waiter.reject(clientError("PROVIDER_UTILITY_TIMEOUT"));
  }

  #failReadiness(error: ProviderUtilityClientError): void {
    this.#markUnready();
    this.#readinessError = error;
    for (const waiter of [...this.#readinessWaiters]) {
      this.#readinessWaiters.delete(waiter);
      this.#dependencies.timer.clearTimeout(waiter.timeout);
      waiter.reject(error);
    }
  }

  #markUnready(): void {
    this.#activeSnapshotId = null;
    this.#readySnapshotId = null;
  }

  #assertAvailable(): void {
    if (this.#disposed) throw clientError("PROVIDER_UTILITY_DISPOSED");
  }
}

function safeErrorCode(value: string): string {
  return /^[A-Z][A-Z0-9_]{0,63}$/u.test(value)
    ? value
    : "PROVIDER_UTILITY_FAILED";
}

function clientError(code: string): ProviderUtilityClientError {
  return new ProviderUtilityClientError(code);
}

function normalizeClientError(error: unknown): ProviderUtilityClientError {
  return error instanceof ProviderUtilityClientError
    ? error
    : clientError("PROVIDER_UTILITY_FAILED");
}
