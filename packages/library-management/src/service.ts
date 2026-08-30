import {
  snapshotLibraryAuditEventInput,
  snapshotLibraryMutationCommandInput,
  snapshotLocalLibraryRecordInput,
  snapshotManagedLibraryRecordInput,
  snapshotPendingLibraryApprovalSummaryInput,
  type LibraryActor,
  type LibraryAuditResult,
  type LibraryMutationCommandV1,
  type LibraryMutationResultV1,
  type ManagedLibraryRecordV1,
  type ManagedSkillRecordV2,
} from "./records.js";
import type {
  LibraryApprovalStore,
  LibraryAuditStore,
  LibraryDigestPort,
  LibraryMaterializationPort,
  LibraryRecordRepository,
  LibrarySkillValidationPort,
  PackagedLibraryCatalog,
  PendingLibraryApprovalV1,
} from "./ports.js";

export interface LibraryClock {
  now(): string;
}

export interface LibraryIdSource {
  nextApprovalId(): string;
  nextAuditEventId(): string;
}

export interface LibraryManagementServiceDependencies {
  readonly approvalLifetimeMs: number;
  readonly approvals: LibraryApprovalStore;
  readonly audit: LibraryAuditStore;
  readonly clock: LibraryClock;
  readonly digest: LibraryDigestPort;
  readonly ids: LibraryIdSource;
  readonly materialization: LibraryMaterializationPort;
  readonly packaged: PackagedLibraryCatalog;
  readonly records: LibraryRecordRepository;
  readonly skills: LibrarySkillValidationPort;
}

interface LibraryState {
  readonly current: ManagedLibraryRecordV1 | undefined;
  readonly local: ManagedLibraryRecordV1 | undefined;
  readonly packaged: ManagedLibraryRecordV1 | undefined;
}

export type LibraryServiceErrorCode = "approval_error" | "storage_error";

export class LibraryServiceError extends Error {
  readonly code: LibraryServiceErrorCode;

  constructor(code: LibraryServiceErrorCode) {
    super("Library service operation failed");
    this.code = code;
    this.name = "LibraryServiceError";
  }
}

function requiresHumanApproval(
  command: LibraryMutationCommandV1,
  current: ManagedLibraryRecordV1 | undefined,
): boolean {
  if (command.actor !== "agent") return false;
  if (["activate", "delete", "disable", "restore"].includes(command.operation)) return true;
  return command.operation === "upsert" && current?.status === "active";
}

function currentRevision(record: ManagedLibraryRecordV1 | undefined): number | null {
  return record?.revision ?? null;
}

function isExpectedRevision(
  command: LibraryMutationCommandV1,
  current: ManagedLibraryRecordV1 | undefined,
): boolean {
  return command.expected_revision === currentRevision(current);
}

function localOrigin(actor: LibraryActor): "agent-created" | "human-created" {
  return actor === "agent" ? "agent-created" : "human-created";
}

function packagedVersion(record: ManagedLibraryRecordV1): string | undefined {
  if (record.kind === "knowledge-collection") return record.version;
  if (record.kind === "skill") {
    return record.definition.kind === "manifest-v1"
      ? record.definition.manifest.version
      : record.definition.bundle.manifest.version;
  }
  return undefined;
}

function withPackagedReference(
  record: ManagedLibraryRecordV1,
  packaged: ManagedLibraryRecordV1,
): ManagedLibraryRecordV1 {
  const version = packagedVersion(packaged);
  if (version === undefined || (record.kind !== "knowledge-collection" && record.kind !== "skill")) {
    return record;
  }
  return { ...record, packaged_ref: { id: packaged.id, version } };
}

function disabledRecord(record: ManagedLibraryRecordV1): ManagedLibraryRecordV1 {
  return { ...record, status: "disabled" } as ManagedLibraryRecordV1;
}

function sorted(records: Iterable<ManagedLibraryRecordV1>): readonly ManagedLibraryRecordV1[] {
  return Object.freeze([...records]
    .map((record) => snapshotManagedLibraryRecordInput(record))
    .sort((left, right) => left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id)));
}

export class LibraryManagementService {
  readonly #dependencies: LibraryManagementServiceDependencies;
  #queue: Promise<void> = Promise.resolve();

  constructor(dependencies: LibraryManagementServiceDependencies) {
    if (!Number.isSafeInteger(dependencies.approvalLifetimeMs) || dependencies.approvalLifetimeMs <= 0) {
      throw new LibraryServiceError("storage_error");
    }
    this.#dependencies = dependencies;
  }

  async list(): Promise<readonly ManagedLibraryRecordV1[]> {
    return this.#listMerged();
  }

  async get(recordId: string): Promise<ManagedLibraryRecordV1 | undefined> {
    return (await this.#state(recordId)).current;
  }

  async history(recordId: string, limit = 200) {
    const events = await this.#dependencies.audit.list(recordId, limit);
    return Object.freeze(events.map((event) => snapshotLibraryAuditEventInput(event)));
  }

  async pendingApprovals(limit = 100) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new LibraryServiceError("storage_error");
    }
    const approvals = await this.#dependencies.approvals.list(limit);
    return Object.freeze(approvals.slice(0, limit).map((approval) =>
      snapshotPendingLibraryApprovalSummaryInput(approval)
    ));
  }

  async mutate(rawCommand: LibraryMutationCommandV1): Promise<LibraryMutationResultV1> {
    const command = snapshotLibraryMutationCommandInput(rawCommand);
    if (command.approval_id !== undefined) throw new LibraryServiceError("approval_error");
    if (
      command.actor === "agent" &&
      command.operation === "upsert" &&
      command.record?.kind === "skill" &&
      command.record.status === "active"
    ) {
      throw new LibraryServiceError("approval_error");
    }
    return this.#serialize(() => this.#mutate(command, command.actor, false));
  }

  async approve(approvalId: string): Promise<LibraryMutationResultV1> {
    return this.#serialize(async () => {
      const pending = await this.#verifiedApproval(approvalId);
      const state = await this.#state(pending.command.record_id);
      if (!isExpectedRevision(pending.command, state.current)) {
        await this.#appendAudit(pending.command, state.current, state.current, "conflict", "human");
        return { current: state.current ?? null, schema_version: 1, status: "conflict" };
      }
      try {
        const result = await this.#apply(pending.command, state, "human");
        if (result.status !== "conflict") await this.#dependencies.approvals.delete(approvalId);
        return result;
      } catch (error) {
        await this.#dependencies.approvals.delete(approvalId).catch(() => false);
        throw error;
      }
    });
  }

  async deny(approvalId: string): Promise<{ readonly denied: true }> {
    return this.#serialize(async () => {
      const pending = await this.#verifiedApproval(approvalId);
      const current = (await this.#state(pending.command.record_id)).current;
      if (!await this.#dependencies.approvals.delete(approvalId)) {
        throw new LibraryServiceError("approval_error");
      }
      await this.#appendAudit(pending.command, current, current, "denied", "human");
      return Object.freeze({ denied: true as const });
    });
  }

  async #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(operation);
    this.#queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async #mutate(
    command: LibraryMutationCommandV1,
    auditActor: LibraryActor,
    approved: boolean,
  ): Promise<LibraryMutationResultV1> {
    const state = await this.#state(command.record_id);
    if (!isExpectedRevision(command, state.current)) {
      await this.#appendAudit(command, state.current, state.current, "conflict", auditActor);
      return { current: state.current ?? null, schema_version: 1, status: "conflict" };
    }
    if (!approved && requiresHumanApproval(command, state.current)) {
      return this.#requestApproval(command, state.current);
    }
    return this.#apply(command, state, auditActor);
  }

  async #requestApproval(
    command: LibraryMutationCommandV1,
    current: ManagedLibraryRecordV1 | undefined,
  ): Promise<LibraryMutationResultV1> {
    const approvalId = this.#dependencies.ids.nextApprovalId();
    const createdAt = this.#now();
    const expiresAt = new Date(Date.parse(createdAt) + this.#dependencies.approvalLifetimeMs).toISOString();
    const commandDigest = await this.#approvalDigest(approvalId, command, current);
    const pending: PendingLibraryApprovalV1 = Object.freeze({
      approval_id: approvalId,
      command,
      command_digest: commandDigest,
      created_at: createdAt,
      expires_at: expiresAt,
      schema_version: 1,
    });
    await this.#dependencies.approvals.create(pending);
    await this.#appendAudit(command, current, current, "approval-required", command.actor, createdAt);
    return Object.freeze({
      approval_id: approvalId,
      expires_at: expiresAt,
      schema_version: 1,
      status: "approval_required" as const,
    });
  }

  async #verifiedApproval(approvalId: string): Promise<PendingLibraryApprovalV1> {
    const pending = await this.#dependencies.approvals.get(approvalId);
    if (
      pending === undefined ||
      pending.approval_id !== approvalId ||
      pending.command.actor !== "agent" ||
      Date.parse(pending.expires_at) <= Date.parse(this.#now())
    ) {
      throw new LibraryServiceError("approval_error");
    }
    const current = (await this.#state(pending.command.record_id)).current;
    const digest = await this.#approvalDigest(approvalId, pending.command, current);
    if (digest !== pending.command_digest) throw new LibraryServiceError("approval_error");
    return pending;
  }

  async #approvalDigest(
    approvalId: string,
    command: LibraryMutationCommandV1,
    current: ManagedLibraryRecordV1 | undefined,
  ): Promise<string> {
    const currentBundle = current?.kind === "skill" && current.definition.kind === "bundle-v2"
      ? current.definition.bundle
      : null;
    return this.#dependencies.digest.digest(Object.freeze({
      approval_id: approvalId,
      command,
      current_bundle: currentBundle,
      current_revision: command.expected_revision,
    }));
  }

  async #apply(
    command: LibraryMutationCommandV1,
    state: LibraryState,
    auditActor: LibraryActor,
  ): Promise<LibraryMutationResultV1> {
    const { current, local, packaged } = state;
    const timestamp = this.#now();

    if (command.operation === "delete") {
      if (local === undefined || packaged !== undefined) {
        await this.#appendAudit(command, current, current, "conflict", auditActor, timestamp);
        return { current: current ?? null, schema_version: 1, status: "conflict" };
      }
      return this.#deleteLocal(command, local, auditActor, timestamp);
    }

    if (command.operation === "restore") {
      if (local === undefined || packaged === undefined) {
        await this.#appendAudit(command, current, current, "conflict", auditActor, timestamp);
        return { current: current ?? null, schema_version: 1, status: "conflict" };
      }
      return this.#restorePackaged(command, local, packaged, auditActor, timestamp);
    }

    const next = await this.#nextRecord(command, current, local, packaged, timestamp);
    if (next === undefined) {
      await this.#appendAudit(command, current, current, "conflict", auditActor, timestamp);
      return { current: current ?? null, schema_version: 1, status: "conflict" };
    }
    const committed = await this.#dependencies.records.commit(next, local?.revision ?? null);
    if (!committed) {
      const latest = await this.get(command.record_id);
      await this.#appendAudit(command, latest, latest, "conflict", auditActor, timestamp);
      return { current: latest ?? null, schema_version: 1, status: "conflict" };
    }

    const invalid = next.kind === "skill" && next.status === "invalid";
    try {
      await this.#dependencies.materialization.apply(current, next);
      if (this.#changesActiveSkills(command, current, next)) await this.#activateCurrentSkills();
    } catch {
      const compensation = await this.#compensate(next, timestamp);
      await this.#appendAudit(
        command,
        current,
        compensation,
        "materialization-failed",
        auditActor,
        timestamp,
      );
      throw new LibraryServiceError("storage_error");
    }

    await this.#appendAudit(command, current, next, invalid ? "invalid" : "applied", auditActor, timestamp);
    if (invalid) {
      return Object.freeze({
        issues: next.validation_issues,
        record: next,
        schema_version: 1,
        status: "invalid" as const,
      });
    }
    return Object.freeze({ record: next, schema_version: 1, status: "applied" as const });
  }

  async #nextRecord(
    command: LibraryMutationCommandV1,
    current: ManagedLibraryRecordV1 | undefined,
    local: ManagedLibraryRecordV1 | undefined,
    packaged: ManagedLibraryRecordV1 | undefined,
    timestamp: string,
  ): Promise<ManagedLibraryRecordV1 | undefined> {
    let candidate: ManagedLibraryRecordV1;
    if (command.operation === "upsert") {
      if (command.record === undefined) return undefined;
      candidate = command.record;
    } else {
      if (current === undefined) return undefined;
      candidate = {
        ...current,
        status: command.operation === "activate" ? "active" : "disabled",
      } as ManagedLibraryRecordV1;
    }

    candidate = {
      ...candidate,
      created_at: local?.created_at ?? timestamp,
      origin: candidate.origin === "packaged" ? localOrigin(command.actor) : candidate.origin,
      revision: local === undefined ? 0 : local.revision + 1,
      updated_at: timestamp,
    } as ManagedLibraryRecordV1;
    if (packaged !== undefined) candidate = withPackagedReference(candidate, packaged);

    if (candidate.kind === "skill") {
      const issues = await this.#dependencies.skills.validate(candidate);
      candidate = {
        ...candidate,
        status: issues.length > 0 ? "invalid" : candidate.status,
        validation_issues: [...issues],
      };
    }
    return snapshotLocalLibraryRecordInput(candidate);
  }

  async #deleteLocal(
    command: LibraryMutationCommandV1,
    previous: ManagedLibraryRecordV1,
    actor: LibraryActor,
    timestamp: string,
  ): Promise<LibraryMutationResultV1> {
    const staged = snapshotLocalLibraryRecordInput({
      ...disabledRecord(previous),
      revision: previous.revision + 1,
      updated_at: timestamp,
    });
    if (!await this.#dependencies.records.commit(staged, previous.revision)) {
      const latest = await this.get(previous.id);
      await this.#appendAudit(command, latest, latest, "conflict", actor, timestamp);
      return { current: latest ?? null, schema_version: 1, status: "conflict" };
    }
    try {
      await this.#dependencies.materialization.remove(previous);
      if (previous.kind === "skill" && previous.status === "active") await this.#activateCurrentSkills();
    } catch {
      await this.#appendAudit(
        command,
        previous,
        staged,
        "materialization-failed",
        actor,
        timestamp,
      );
      throw new LibraryServiceError("storage_error");
    }
    if (!await this.#dependencies.records.delete(staged.id, staged.revision)) {
      const latest = await this.get(staged.id);
      if (latest?.status === "active") {
        try {
          await this.#dependencies.materialization.apply(staged, latest);
        } catch {
          await this.#appendAudit(command, previous, latest, "materialization-failed", actor, timestamp);
          throw new LibraryServiceError("storage_error");
        }
      }
      await this.#appendAudit(command, latest, latest, "conflict", actor, timestamp);
      return { current: latest ?? null, schema_version: 1, status: "conflict" };
    }
    await this.#appendAudit(command, previous, undefined, "applied", actor, timestamp);
    return Object.freeze({ record: null, schema_version: 1, status: "applied" as const });
  }

  async #restorePackaged(
    command: LibraryMutationCommandV1,
    local: ManagedLibraryRecordV1,
    packaged: ManagedLibraryRecordV1,
    actor: LibraryActor,
    timestamp: string,
  ): Promise<LibraryMutationResultV1> {
    const staged = snapshotLocalLibraryRecordInput({
      ...disabledRecord(local),
      revision: local.revision + 1,
      updated_at: timestamp,
    });
    if (!await this.#dependencies.records.commit(staged, local.revision)) {
      const latest = await this.get(local.id);
      await this.#appendAudit(command, latest, latest, "conflict", actor, timestamp);
      return { current: latest ?? null, schema_version: 1, status: "conflict" };
    }
    try {
      await this.#dependencies.materialization.apply(local, packaged);
      if (local.kind === "skill" || packaged.kind === "skill") {
        await this.#activateSkillsReplacing(local.id, packaged);
      }
    } catch {
      await this.#appendAudit(
        command,
        local,
        staged,
        "materialization-failed",
        actor,
        timestamp,
      );
      throw new LibraryServiceError("storage_error");
    }
    if (!await this.#dependencies.records.delete(staged.id, staged.revision)) {
      const latest = await this.get(staged.id);
      if (latest?.status === "active") {
        try {
          await this.#dependencies.materialization.apply(staged, latest);
        } catch {
          await this.#appendAudit(command, local, latest, "materialization-failed", actor, timestamp);
          throw new LibraryServiceError("storage_error");
        }
      }
      if (local.kind === "skill" || packaged.kind === "skill") {
        try {
          await this.#activateCurrentSkills();
        } catch {
          await this.#appendAudit(command, local, latest, "materialization-failed", actor, timestamp);
          throw new LibraryServiceError("storage_error");
        }
      }
      await this.#appendAudit(command, latest, latest, "conflict", actor, timestamp);
      return { current: latest ?? null, schema_version: 1, status: "conflict" };
    }
    await this.#appendAudit(command, local, packaged, "applied", actor, timestamp);
    return Object.freeze({ record: packaged, schema_version: 1, status: "applied" as const });
  }

  async #compensate(record: ManagedLibraryRecordV1, timestamp: string): Promise<ManagedLibraryRecordV1> {
    let current = record;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const compensation = snapshotLocalLibraryRecordInput({
        ...disabledRecord(current),
        revision: current.revision + 1,
        updated_at: timestamp,
      });
      if (await this.#dependencies.records.commit(compensation, current.revision)) return compensation;
      const latest = await this.#dependencies.records.get(record.id);
      if (latest === undefined) return this.#compensateDeleted(record, timestamp);
      if (latest.status !== "active") return latest;
      current = latest;
    }
    throw new LibraryServiceError("storage_error");
  }

  async #compensateDeleted(
    previous: ManagedLibraryRecordV1,
    timestamp: string,
  ): Promise<ManagedLibraryRecordV1> {
    const compensation = snapshotLocalLibraryRecordInput({
      ...disabledRecord(previous),
      origin: previous.origin === "packaged" ? "human-created" : previous.origin,
      revision: 0,
      updated_at: timestamp,
    });
    if (!await this.#dependencies.records.commit(compensation, null)) {
      const current = await this.#dependencies.records.get(previous.id);
      if (current !== undefined && current.status !== "active") return current;
      throw new LibraryServiceError("storage_error");
    }
    return compensation;
  }

  #changesActiveSkills(
    command: LibraryMutationCommandV1,
    previous: ManagedLibraryRecordV1 | undefined,
    next: ManagedLibraryRecordV1,
  ): boolean {
    if (previous?.kind !== "skill" && next.kind !== "skill") return false;
    return command.operation === "activate" ||
      previous?.status === "active" ||
      next.status === "active";
  }

  async #activateCurrentSkills(): Promise<void> {
    const records = await this.#listMerged();
    const active = records.filter(
      (record): record is ManagedSkillRecordV2 => record.kind === "skill" && record.status === "active",
    );
    await this.#dependencies.skills.activate(active);
  }

  async #activateSkillsReplacing(
    recordId: string,
    replacement: ManagedLibraryRecordV1 | undefined,
  ): Promise<void> {
    const records = (await this.#listMerged()).filter((record) => record.id !== recordId);
    if (replacement !== undefined) records.push(snapshotManagedLibraryRecordInput(replacement));
    const active = sorted(records).filter(
      (record): record is ManagedSkillRecordV2 => record.kind === "skill" && record.status === "active",
    );
    await this.#dependencies.skills.activate(active);
  }

  async #appendAudit(
    command: LibraryMutationCommandV1,
    previous: ManagedLibraryRecordV1 | undefined,
    resulting: ManagedLibraryRecordV1 | undefined,
    result: LibraryAuditResult,
    actor: LibraryActor,
    timestamp = this.#now(),
  ): Promise<void> {
    const previousDigest = previous === undefined ? null : await this.#dependencies.digest.digest(previous);
    const resultingDigest = command.operation === "delete" && result !== "denied"
      ? null
      : resulting === undefined ? null : await this.#dependencies.digest.digest(resulting);
    await this.#dependencies.audit.append(snapshotLibraryAuditEventInput({
      action: command.operation,
      actor,
      event_id: this.#dependencies.ids.nextAuditEventId(),
      previous_digest: previousDigest,
      record_id: command.record_id,
      result,
      resulting_digest: resultingDigest,
      schema_version: 1,
      timestamp,
    }));
  }

  async #listMerged(): Promise<readonly ManagedLibraryRecordV1[]> {
    const merged = new Map<string, ManagedLibraryRecordV1>();
    for (const packaged of this.#dependencies.packaged.list()) {
      const record = this.#snapshotPackaged(packaged);
      if (record !== undefined) merged.set(record.id, record);
    }
    for (const local of await this.#dependencies.records.list()) {
      const record = snapshotLocalLibraryRecordInput(local);
      merged.set(record.id, record);
    }
    return sorted(merged.values());
  }

  async #state(recordId: string): Promise<LibraryState> {
    const localValue = await this.#dependencies.records.get(recordId);
    const local = localValue === undefined ? undefined : snapshotLocalLibraryRecordInput(localValue);
    const packaged = this.#snapshotPackaged(this.#dependencies.packaged.get(recordId));
    return Object.freeze({ current: local ?? packaged, local, packaged });
  }

  #snapshotPackaged(record: ManagedLibraryRecordV1 | undefined): ManagedLibraryRecordV1 | undefined {
    if (record === undefined) return undefined;
    const snapshot = snapshotManagedLibraryRecordInput(record);
    if (snapshot.origin !== "packaged") throw new LibraryServiceError("storage_error");
    return snapshot;
  }

  #now(): string {
    const value = this.#dependencies.clock.now();
    if (!Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
      throw new LibraryServiceError("storage_error");
    }
    return value;
  }
}
