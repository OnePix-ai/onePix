import {
  taskIdSchema,
  taskRunSchema,
  type TaskId,
} from "@onepix/domain";
import {
  credentialRefSchema,
  providerConfigSnapshotSchema,
  providerProfileIdSchema,
  type CredentialRef,
  type ProviderConfigSnapshot,
  type ProviderProfileId,
} from "@onepix/model-ports";
import { z } from "zod";

const removalReservationIdSchema = z.string()
  .regex(/^provider_removal_[a-z0-9]{26}$/u);
const MAX_ISSUED_REMOVAL_RESERVATIONS = 4_096;

interface ProviderSnapshotReferenceStore {
  loadForTask(taskId: TaskId): Promise<ProviderConfigSnapshot | undefined>;
}

export interface ProviderRetainedReferenceIndexDependencies {
  readonly snapshots: ProviderSnapshotReferenceStore;
  readonly taskRuns: ProviderRetainedTaskRunStore;
}

interface ProviderRetainedTaskRunStore {
  listTaskIds(): Promise<readonly TaskId[]>;
  loadRun(taskId: TaskId): Promise<unknown>;
}

export interface ProviderRetainedReferenceQueries {
  hasCredentialReferences(
    credentialRef: CredentialRef,
    activeTaskIds: readonly TaskId[],
  ): Promise<boolean>;
  hasProfileReferences(
    profileId: ProviderProfileId,
    activeTaskIds: readonly TaskId[],
  ): Promise<boolean>;
}

export interface ProviderRemovalReservationBarrierDependencies {
  readonly nextReservationId: () => string;
  readonly references: ProviderRetainedReferenceQueries;
  readonly reservationTimeoutMs: number;
  readonly timer: {
    clearTimeout(handle: unknown): void;
    setTimeout(callback: () => void, delayMs: number): unknown;
  };
}

export interface ProviderRemovalReservationResult {
  readonly referenced: boolean;
  readonly reservation_id?: string;
}

interface RemovalReservationState {
  expirationGeneration: number;
  expired: boolean;
  readonly marker: symbol;
  protected: boolean;
  reservationId?: string;
  timeout?: unknown;
}

export class ProviderRemovalReservationError extends Error {
  readonly code: string;

  constructor(code: string) {
    super("Provider removal reservation failed");
    this.code = code;
    this.name = "ProviderRemovalReservationError";
  }
}

export class ProviderRemovalReservationBarrier {
  readonly #activeCredentials = new Map<CredentialRef, number>();
  readonly #activeSnapshots = new Set<ProviderConfigSnapshot>();
  readonly #dependencies: ProviderRemovalReservationBarrierDependencies;
  readonly #issuedReservationIds = new Set<string>();
  #reservation: RemovalReservationState | undefined;

  constructor(dependencies: ProviderRemovalReservationBarrierDependencies) {
    if (
      !Number.isSafeInteger(dependencies.reservationTimeoutMs) ||
      dependencies.reservationTimeoutMs <= 0
    ) {
      throw new TypeError("Provider removal reservation timeout is invalid");
    }
    this.#dependencies = dependencies;
  }

  dispose(): void {
    const state = this.#reservation;
    if (state !== undefined) this.#clearReservation(state);
    this.#activeCredentials.clear();
    this.#activeSnapshots.clear();
  }

  reserveProfile(
    profileId: ProviderProfileId,
    activeTaskIds: readonly TaskId[],
  ): Promise<ProviderRemovalReservationResult> {
    const parsed = providerProfileIdSchema.parse(profileId);
    return this.#reserve(
      () => this.#activeSnapshotReferencesProfile(parsed),
      () => this.#dependencies.references.hasProfileReferences(
        parsed,
        activeTaskIds,
      ),
    );
  }

  reserveCredential(
    credentialRef: CredentialRef,
    activeTaskIds: readonly TaskId[],
  ): Promise<ProviderRemovalReservationResult> {
    const parsed = credentialRefSchema.parse(credentialRef);
    return this.#reserve(
      () =>
        (this.#activeCredentials.get(parsed) ?? 0) > 0 ||
        this.#activeSnapshotReferencesCredential(parsed),
      () => this.#dependencies.references.hasCredentialReferences(
        parsed,
        activeTaskIds,
      ),
    );
  }

  release(reservationIdValue: string): void {
    const reservationId = removalReservationIdSchema.parse(reservationIdValue);
    const state = this.#reservation;
    if (state?.reservationId !== reservationId) {
      throw new ProviderRemovalReservationError(
        "PROVIDER_REMOVAL_RESERVATION_INVALID",
      );
    }
    this.#clearReservation(state);
  }

  protect(reservationIdValue: string): void {
    const reservationId = removalReservationIdSchema.parse(reservationIdValue);
    const state = this.#reservation;
    if (
      state?.reservationId !== reservationId ||
      state.expired ||
      state.protected
    ) {
      throw new ProviderRemovalReservationError(
        "PROVIDER_REMOVAL_RESERVATION_INVALID",
      );
    }
    state.protected = true;
  }

  assertProtected(reservationIdValue: string): void {
    const reservationId = removalReservationIdSchema.parse(reservationIdValue);
    const state = this.#reservation;
    if (
      state?.reservationId !== reservationId ||
      state.expired ||
      !state.protected
    ) {
      throw new ProviderRemovalReservationError(
        "PROVIDER_REMOVAL_RESERVATION_INVALID",
      );
    }
  }

  renew(reservationIdValue: string): void {
    const reservationId = removalReservationIdSchema.parse(reservationIdValue);
    const state = this.#reservation;
    if (state?.reservationId !== reservationId || state.expired) {
      throw new ProviderRemovalReservationError(
        "PROVIDER_REMOVAL_RESERVATION_INVALID",
      );
    }
    this.#armExpiration(state);
  }

  trackSnapshot(snapshotValue: ProviderConfigSnapshot): () => void {
    this.#assertGateOpen();
    const snapshot = providerConfigSnapshotSchema.parse(snapshotValue);
    this.#activeSnapshots.add(snapshot);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#activeSnapshots.delete(snapshot);
    };
  }

  trackCredential(referenceValue: CredentialRef): () => void {
    this.#assertGateOpen();
    const reference = credentialRefSchema.parse(referenceValue);
    this.#activeCredentials.set(
      reference,
      (this.#activeCredentials.get(reference) ?? 0) + 1,
    );
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (this.#activeCredentials.get(reference) ?? 1) - 1;
      if (remaining === 0) {
        this.#activeCredentials.delete(reference);
      } else {
        this.#activeCredentials.set(reference, remaining);
      }
    };
  }

  async #reserve(
    activeReference: () => boolean,
    retainedReference: () => Promise<boolean>,
  ): Promise<ProviderRemovalReservationResult> {
    if (
      this.#reservation !== undefined ||
      this.#issuedReservationIds.size >= MAX_ISSUED_REMOVAL_RESERVATIONS
    ) {
      return Object.freeze({ referenced: true });
    }
    const state: RemovalReservationState = {
      expirationGeneration: 0,
      expired: false,
      marker: Symbol("removal"),
      protected: false,
    };
    this.#reservation = state;
    let referenced = true;
    try {
      referenced = activeReference() || await retainedReference();
    } catch {
      referenced = true;
    }
    if (this.#reservation !== state || referenced) {
      if (this.#reservation === state) this.#clearReservation(state);
      return Object.freeze({ referenced: true });
    }

    let reservationId: string;
    try {
      reservationId = removalReservationIdSchema.parse(
        this.#dependencies.nextReservationId(),
      );
      if (this.#issuedReservationIds.has(reservationId)) throw new TypeError();
      this.#issuedReservationIds.add(reservationId);
      state.reservationId = reservationId;
      this.#armExpiration(state);
    } catch {
      if (this.#reservation === state) this.#clearReservation(state);
      return Object.freeze({ referenced: true });
    }
    return Object.freeze({ referenced: false, reservation_id: reservationId });
  }

  #activeSnapshotReferencesProfile(profileId: ProviderProfileId): boolean {
    return [...this.#activeSnapshots].some((snapshot) =>
      snapshot.profiles.some(({ profile_id }) => profile_id === profileId)
    );
  }

  #activeSnapshotReferencesCredential(reference: CredentialRef): boolean {
    return [...this.#activeSnapshots].some((snapshot) =>
      snapshot.profiles.some(
        ({ credential_ref, model_catalog_credential_ref }) => credential_ref === reference || model_catalog_credential_ref === reference,
      )
    );
  }

  #assertGateOpen(): void {
    if (this.#reservation !== undefined) {
      throw new ProviderRemovalReservationError("PROVIDER_REMOVAL_RESERVED");
    }
  }

  #armExpiration(state: RemovalReservationState): void {
    const previousTimeout = state.timeout;
    const expirationGeneration = state.expirationGeneration + 1;
    const timeout = this.#dependencies.timer.setTimeout(() => {
      if (
        this.#reservation === state &&
        state.expirationGeneration === expirationGeneration
      ) {
        state.timeout = undefined;
        state.expired = true;
        if (!state.protected) this.#clearReservation(state);
      }
    }, this.#dependencies.reservationTimeoutMs);
    state.expirationGeneration = expirationGeneration;
    state.timeout = timeout;
    if (previousTimeout !== undefined) {
      try {
        this.#dependencies.timer.clearTimeout(previousTimeout);
      } catch {
        // The generation guard makes a queued stale expiry harmless.
      }
    }
  }

  #clearReservation(state: RemovalReservationState): void {
    if (state.timeout !== undefined) {
      try {
        this.#dependencies.timer.clearTimeout(state.timeout);
      } catch {
        // Reservation release remains authoritative after timer cleanup failure.
      }
    }
    if (this.#reservation === state) this.#reservation = undefined;
  }
}

export class ProviderRetainedReferenceIndex
implements ProviderRetainedReferenceQueries {
  readonly #snapshots: ProviderSnapshotReferenceStore;
  readonly #taskRuns: ProviderRetainedTaskRunStore;

  constructor(dependencies: ProviderRetainedReferenceIndexDependencies) {
    this.#snapshots = dependencies.snapshots;
    this.#taskRuns = dependencies.taskRuns;
  }

  async hasProfileReferences(
    profileIdValue: ProviderProfileId,
    activeTaskIds: readonly TaskId[],
  ): Promise<boolean> {
    const parsed = providerProfileIdSchema.safeParse(profileIdValue);
    if (!parsed.success) return true;
    return this.#hasReferences(activeTaskIds, (snapshot) =>
      snapshot.profiles.some(({ profile_id }) => profile_id === parsed.data)
    );
  }

  async hasCredentialReferences(
    credentialRefValue: CredentialRef,
    activeTaskIds: readonly TaskId[],
  ): Promise<boolean> {
    const parsed = credentialRefSchema.safeParse(credentialRefValue);
    if (!parsed.success) return true;
    return this.#hasReferences(activeTaskIds, (snapshot) =>
      snapshot.profiles.some(
        ({ credential_ref, model_catalog_credential_ref }) => credential_ref === parsed.data || model_catalog_credential_ref === parsed.data,
      )
    );
  }

  async #hasReferences(
    activeTaskIdValues: readonly TaskId[],
    matches: (snapshot: ProviderConfigSnapshot) => boolean,
  ): Promise<boolean> {
    try {
      if (!Array.isArray(activeTaskIdValues)) return true;
      const activeTaskIds = activeTaskIdValues.map((value) =>
        taskIdSchema.parse(value)
      );
      if (new Set(activeTaskIds).size !== activeTaskIds.length) return true;
      const discoveredTaskIds = (await this.#taskRuns.listTaskIds()).map(
        (value) => taskIdSchema.parse(value),
      );
      if (new Set(discoveredTaskIds).size !== discoveredTaskIds.length) {
        return true;
      }
      const retainedTaskIds = new Set<TaskId>(activeTaskIds);
      for (const taskId of discoveredTaskIds) {
        const runValue = await this.#taskRuns.loadRun(taskId);
        if (runValue === undefined) {
          if (await this.#snapshots.loadForTask(taskId) !== undefined) return true;
          continue;
        }
        const run = taskRunSchema.parse(runValue);
        if (run.task_id !== taskId) return true;
        if (
          run.status === "pending" ||
          run.status === "running" ||
          run.status === "awaiting_review" ||
          run.status === "failed" ||
          run.status === "interrupted"
        ) {
          retainedTaskIds.add(taskId);
        }
      }
      for (const taskId of [...retainedTaskIds].sort()) {
        const stored = await this.#snapshots.loadForTask(taskId);
        if (stored === undefined) return true;
        const snapshot = providerConfigSnapshotSchema.parse(stored);
        if (matches(snapshot)) return true;
      }
      return false;
    } catch {
      return true;
    }
  }
}
