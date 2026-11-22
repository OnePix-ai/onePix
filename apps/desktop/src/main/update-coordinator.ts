import {
  updateErrorCodeSchema,
  updateStatusV1Schema,
  updateReleaseMetadataSchema,
  type UpdateReleaseMetadata,
  type UpdateErrorCode,
  type UpdateStatusV1,
} from "@onepix/contracts";

import type { ActivityGate } from "./workflow-activity-gate.js";

export type UpdateChannel = "rc" | "stable";

export type AdapterUpdateObservation =
  | {
      readonly generation: number;
      readonly state: "not_available";
    }
  | {
      readonly channel: UpdateChannel;
      readonly generation: number;
      readonly state: "available";
      readonly release?: UpdateReleaseMetadata;
      readonly version: string;
    };

export type AdapterUpdateEvent =
  | {
      readonly generation: number;
      readonly percent: number;
      readonly type: "download-progress";
      readonly version: string;
    }
  | {
      readonly channel: UpdateChannel;
      readonly generation: number;
      readonly integrity: "rejected" | "verified";
      readonly signature: "rejected" | "verified";
      readonly type: "downloaded";
      readonly version: string;
    }
  | {
      readonly channel: UpdateChannel;
      readonly generation: number;
      readonly integrity: "verified";
      readonly type: "installer-downloaded";
      readonly version: string;
    }
  | {
      readonly failure: unknown;
      readonly generation: number;
      readonly type: "error";
    };

export interface UpdateAdapter {
  check(): Promise<AdapterUpdateObservation>;
  download(version: string): Promise<void>;
  install(): Promise<never>;
  openInstaller?(version: string): Promise<void>;
  subscribe(listener: (event: AdapterUpdateEvent) => void): () => void;
  dispose(): Promise<void>;
}

export interface UpdateCoordinatorLogger {
  error(event: string, details: Readonly<Record<string, unknown>>): void;
}

export interface UpdateCoordinatorDependencies {
  readonly activity: ActivityGate;
  readonly adapter: UpdateAdapter;
  readonly automaticDownload?: boolean;
  readonly channel: UpdateChannel;
  readonly currentVersion: string;
  readonly logger: UpdateCoordinatorLogger;
}

interface ParsedVersion {
  readonly core: readonly [number, number, number];
  readonly rc: number | undefined;
}

interface ReadyObservation {
  readonly channel: UpdateChannel;
  readonly generation: number;
  readonly kind: "signed" | "installer";
  readonly version: string;
}

const versionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.([1-9]\d*))?$/u;

function parseVersion(value: string): ParsedVersion | undefined {
  const match = versionPattern.exec(value);
  if (match === null) return undefined;
  const core = [Number(match[1]), Number(match[2]), Number(match[3])] as const;
  if (core.some((part) => !Number.isSafeInteger(part))) return undefined;
  const rc = match[4] === undefined ? undefined : Number(match[4]);
  if (rc !== undefined && !Number.isSafeInteger(rc)) return undefined;
  return { core, rc };
}

function compareVersions(left: ParsedVersion, right: ParsedVersion): number {
  for (let index = 0; index < left.core.length; index += 1) {
    const difference = left.core[index]! - right.core[index]!;
    if (difference !== 0) return difference;
  }
  if (left.rc === undefined && right.rc === undefined) return 0;
  if (left.rc === undefined) return 1;
  if (right.rc === undefined) return -1;
  return left.rc - right.rc;
}

function belongsToChannel(version: ParsedVersion, channel: UpdateChannel): boolean {
  return channel === "stable" ? version.rc === undefined : version.rc !== undefined;
}

export function compareUpdateVersions(left: string, right: string, channel: UpdateChannel): number | undefined {
  const candidate = parseVersion(left);
  const installed = parseVersion(right);
  if (candidate === undefined || installed === undefined ||
    !belongsToChannel(candidate, channel) || !belongsToChannel(installed, channel)) return undefined;
  return compareVersions(candidate, installed);
}

function exactKeys(value: object, keys: readonly string[]): boolean {
  return Object.keys(value).sort().join("\n") === [...keys].sort().join("\n");
}

function validGeneration(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function privateFailureDetail(error: unknown): unknown {
  const detail = error instanceof UpdateAdapterFailure ? error.detail : error;
  if (detail instanceof Error) {
    return { message: detail.message, name: detail.name };
  }
  return detail;
}

export class UpdateAdapterFailure extends Error {
  readonly detail: unknown;
  readonly retryable: boolean;
  readonly updateCode: UpdateErrorCode;

  constructor(
    updateCode: UpdateErrorCode,
    retryable: boolean,
    detail?: unknown,
  ) {
    super("Update adapter operation failed");
    this.name = "UpdateAdapterFailure";
    this.updateCode = updateErrorCodeSchema.parse(updateCode);
    this.retryable = retryable;
    this.detail = detail;
  }
}

function mappedFailure(error: unknown): {
  readonly code: UpdateErrorCode;
  readonly retryable: boolean;
} {
  return error instanceof UpdateAdapterFailure
    ? { code: error.updateCode, retryable: error.retryable }
    : { code: "UNAVAILABLE", retryable: false };
}

export class UpdateCoordinator {
  readonly #dependencies: UpdateCoordinatorDependencies;
  readonly #listeners = new Set<(status: UpdateStatusV1) => void>();
  readonly #currentVersion: ParsedVersion;
  #activeGeneration = 0;
  #adapterUnsubscribe: (() => void) | undefined;
  #candidateVersion: string | undefined;
  #release: UpdateReleaseMetadata | undefined;
  #checkOperation: Promise<UpdateStatusV1> | undefined;
  #disposed = false;
  #disposeOperation: Promise<void> | undefined;
  #downloadOperation: Promise<UpdateStatusV1> | undefined;
  #installStarted = false;
  #readyObservation: ReadyObservation | undefined;
  #status: UpdateStatusV1;

  constructor(dependencies: UpdateCoordinatorDependencies) {
    this.#dependencies = dependencies;
    const initial = updateStatusV1Schema.parse({
      current_version: dependencies.currentVersion,
      schema_version: 1,
      state: "idle",
    });
    const currentVersion = parseVersion(initial.current_version);
    if (currentVersion === undefined || !belongsToChannel(currentVersion, dependencies.channel)) {
      throw new TypeError("Current update version does not belong to its channel");
    }
    this.#currentVersion = currentVersion;
    this.#status = initial;
    const unsubscribe = dependencies.adapter.subscribe((event) => {
      this.#onAdapterEvent(event);
    });
    if (typeof unsubscribe !== "function") {
      throw new TypeError("Update adapter subscription is unavailable");
    }
    this.#adapterUnsubscribe = unsubscribe;
  }

  isInstalling(): boolean {
    return !this.#disposed && this.#installStarted;
  }

  get(): UpdateStatusV1 {
    return this.#status;
  }

  subscribe(listener: (status: UpdateStatusV1) => void): () => void {
    if (typeof listener !== "function" || this.#disposed) return () => undefined;
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  check(): Promise<UpdateStatusV1> {
    if (this.#disposed) return Promise.resolve(this.#unavailableAfterDispose());
    if (this.#checkOperation !== undefined) return this.#checkOperation;
    if (["available", "downloading", "ready", "deferred"].includes(this.#status.state)) {
      return Promise.resolve(this.#status);
    }
    const operation = this.#runCheck().then(status => {
      if (this.#dependencies.automaticDownload === true && status.state === "available" &&
        this.#status === status && !this.#disposed) {
        void this.download();
        return this.#status;
      }
      return status;
    });
    this.#checkOperation = operation;
    void operation.then(() => {
      if (this.#checkOperation === operation) this.#checkOperation = undefined;
    });
    return operation;
  }

  download(): Promise<UpdateStatusV1> {
    if (this.#disposed) return Promise.resolve(this.#unavailableAfterDispose());
    if (this.#downloadOperation !== undefined) return this.#downloadOperation;
    if (this.#status.state === "downloading") return Promise.resolve(this.#status);
    if (this.#status.state === "ready" || this.#status.state === "deferred") {
      return Promise.resolve(this.#status);
    }
    if (this.#status.state !== "available") {
      return Promise.resolve(this.#fail("STATE", false, "download", undefined));
    }
    const version = this.#status.version;
    this.#setStatus({
      current_version: this.#dependencies.currentVersion,
      percent: 0,
      schema_version: 1,
      state: "downloading",
      version,
    });
    const operation = this.#runDownload(version);
    this.#downloadOperation = operation;
    void operation.then(() => {
      if (this.#downloadOperation === operation) this.#downloadOperation = undefined;
    });
    return operation;
  }

  async restartAndInstall(): Promise<UpdateStatusV1> {
    if (this.#disposed) return this.#unavailableAfterDispose();
    if (this.#status.state === "deferred") {
      const active = this.#readActivity();
      if (active === undefined || active) return this.#status;
      this.#setStatus({
        current_version: this.#dependencies.currentVersion,
        schema_version: 1,
        state: "ready",
        version: this.#status.version,
      });
    }
    if (this.#status.state !== "ready" || this.#readyObservation === undefined) {
      return this.#fail("STATE", false, "install", undefined);
    }
    const active = this.#readActivity();
    if (active === undefined) return this.#status;
    if (active) {
      return this.#setStatus({
        current_version: this.#dependencies.currentVersion,
        reason: "active_tasks",
        schema_version: 1,
        state: "deferred",
        version: this.#status.version,
      });
    }
    if (
      this.#readyObservation.generation !== this.#activeGeneration ||
      this.#readyObservation.channel !== this.#dependencies.channel ||
      this.#readyObservation.version !== this.#status.version
    ) {
      return this.#fail("STATE", false, "install", undefined);
    }
    if (this.#installStarted) return this.#status;
    this.#installStarted = true;
    if (this.#readyObservation.kind === "installer") {
      try {
        const adapter = this.#dependencies.adapter;
        if (adapter.openInstaller === undefined) return this.#fail("STATE", false, "open-installer", undefined);
        await adapter.openInstaller(this.#status.version);
        return this.#disposed ? this.#unavailableAfterDispose() : this.#status;
      } catch (error) {
        return this.#disposed ? this.#unavailableAfterDispose() : this.#failMapped(error, "open-installer");
      } finally {
        this.#installStarted = false;
      }
    }
    let operation: Promise<never>;
    try {
      operation = this.#dependencies.adapter.install();
    } catch (error) {
      this.#installStarted = false;
      return this.#failMapped(error, "install");
    }
    void Promise.resolve(operation).then(
      () => {
        this.#installStarted = false;
        if (!this.#disposed) this.#fail("STATE", false, "install-returned", undefined);
      },
      (error) => {
        this.#installStarted = false;
        if (!this.#disposed) this.#failMapped(error, "install");
      },
    );
    return this.#status;
  }

  dispose(): Promise<void> {
    if (this.#disposeOperation !== undefined) return this.#disposeOperation;
    this.#disposed = true;
    this.#listeners.clear();
    const unsubscribe = this.#adapterUnsubscribe;
    this.#adapterUnsubscribe = undefined;
    try {
      unsubscribe?.();
    } catch (error) {
      this.#log("updates.unsubscribe_failed", { error: privateFailureDetail(error) });
    }
    let operation: Promise<void>;
    try {
      operation = this.#dependencies.adapter.dispose().catch((error) => {
        this.#log("updates.dispose_failed", { error: privateFailureDetail(error) });
      });
    } catch (error) {
      this.#log("updates.dispose_failed", { error: privateFailureDetail(error) });
      operation = Promise.resolve();
    }
    this.#disposeOperation = operation;
    return operation;
  }

  async #runCheck(): Promise<UpdateStatusV1> {
    this.#candidateVersion = undefined;
    this.#release = undefined;
    this.#readyObservation = undefined;
    this.#installStarted = false;
    this.#setStatus({
      current_version: this.#dependencies.currentVersion,
      schema_version: 1,
      state: "checking",
    });
    let observation: AdapterUpdateObservation;
    try {
      observation = await this.#dependencies.adapter.check();
    } catch (error) {
      return this.#failMapped(error, "check");
    }
    if (this.#disposed) return this.#unavailableAfterDispose();
    if (!this.#validObservation(observation)) {
      return this.#fail("STATE", false, "check-observation", observation);
    }
    if (observation.generation <= this.#activeGeneration) {
      return this.#fail("STATE", false, "check-generation", observation);
    }
    this.#activeGeneration = observation.generation;
    if (observation.state === "not_available") {
      return this.#setStatus({
        current_version: this.#dependencies.currentVersion,
        schema_version: 1,
        state: "not_available",
      });
    }
    const candidate = parseVersion(observation.version);
    if (
      observation.channel !== this.#dependencies.channel ||
      candidate === undefined ||
      !belongsToChannel(candidate, this.#dependencies.channel) ||
      compareVersions(candidate, this.#currentVersion) <= 0
    ) {
      return this.#fail("CHANNEL", false, "check-identity", observation);
    }
    this.#candidateVersion = observation.version;
    this.#release = this.#dependencies.automaticDownload === true
      ? updateReleaseMetadataSchema.parse({ ...observation.release, automatic_download: true })
      : observation.release;
    return this.#setStatus({
      current_version: this.#dependencies.currentVersion,
      schema_version: 1,
      state: "available",
      version: observation.version,
    });
  }

  async #runDownload(version: string): Promise<UpdateStatusV1> {
    try {
      await this.#dependencies.adapter.download(version);
    } catch (error) {
      return this.#failMapped(error, "download");
    }
    return this.#disposed ? this.#unavailableAfterDispose() : this.#status;
  }

  #validObservation(value: unknown): value is AdapterUpdateObservation {
    if (value === null || typeof value !== "object") return false;
    const candidate = value as Record<string, unknown>;
    if (!validGeneration(candidate.generation)) return false;
    if (candidate.state === "not_available") {
      return exactKeys(candidate, ["generation", "state"]);
    }
    return candidate.state === "available" &&
      exactKeys(candidate, ["channel", "generation", "state", "version",
        ...("release" in candidate ? ["release"] : [])]) &&
      (!("release" in candidate) || updateReleaseMetadataSchema.safeParse(candidate.release).success) &&
      (candidate.channel === "rc" || candidate.channel === "stable") &&
      typeof candidate.version === "string";
  }

  #onAdapterEvent(value: AdapterUpdateEvent): void {
    if (this.#disposed || value === null || typeof value !== "object") return;
    const candidate = value as unknown as Record<string, unknown>;
    if (!validGeneration(candidate.generation)) {
      this.#fail("STATE", false, "adapter-event", value);
      return;
    }
    if (candidate.generation < this.#activeGeneration) return;
    if (candidate.generation !== this.#activeGeneration) {
      this.#fail("STATE", false, "adapter-generation", value);
      return;
    }
    if (candidate.type === "download-progress") {
      this.#onDownloadProgress(candidate, value);
      return;
    }
    if (candidate.type === "downloaded" || candidate.type === "installer-downloaded") {
      this.#onDownloaded(candidate, value);
      return;
    }
    if (
      candidate.type === "error" &&
      exactKeys(candidate, ["failure", "generation", "type"])
    ) {
      this.#failMapped(candidate.failure, "adapter-event");
      return;
    }
    this.#fail("STATE", false, "adapter-event", value);
  }

  #onDownloadProgress(
    candidate: Record<string, unknown>,
    raw: AdapterUpdateEvent,
  ): void {
    if (
      !exactKeys(candidate, ["generation", "percent", "type", "version"]) ||
      this.#status.state !== "downloading" ||
      candidate.version !== this.#candidateVersion ||
      typeof candidate.percent !== "number" ||
      !Number.isFinite(candidate.percent) ||
      candidate.percent < 0 ||
      candidate.percent > 100
    ) {
      this.#fail("STATE", false, "download-progress", raw);
      return;
    }
    this.#setStatus({
      current_version: this.#dependencies.currentVersion,
      percent: candidate.percent,
      schema_version: 1,
      state: "downloading",
      version: candidate.version,
    });
  }

  #onDownloaded(
    candidate: Record<string, unknown>,
    raw: AdapterUpdateEvent,
  ): void {
    const kind = candidate.type === "installer-downloaded" ? "installer" : "signed";
    const installer = kind === "installer";
    if (installer !== (this.#release?.manual_install === true) ||
      (installer && this.#dependencies.adapter.openInstaller === undefined) ||
      !exactKeys(candidate, ["channel", "generation", "integrity", "type", "version",
        ...(installer ? [] : ["signature"])])) {
      this.#fail("STATE", false, "downloaded", raw);
      return;
    }
    const readyObservation = this.#readyObservation;
    if (
      this.#status.state === "ready" &&
      readyObservation !== undefined
    ) {
      if (
        candidate.channel !== readyObservation.channel ||
        candidate.version !== readyObservation.version ||
        candidate.generation !== readyObservation.generation || kind !== readyObservation.kind
      ) {
        this.#fail("CHANNEL", false, "downloaded-identity", raw);
      } else if (candidate.integrity !== "verified") {
        this.#fail("INTEGRITY", false, "downloaded-integrity", raw);
      } else if (!installer && candidate.signature !== "verified") {
        this.#fail("SIGNATURE", false, "downloaded-signature", raw);
      }
      return;
    }
    if (
      this.#status.state !== "downloading"
    ) {
      this.#fail("STATE", false, "downloaded", raw);
      return;
    }
    const version = this.#candidateVersion;
    if (
      candidate.channel !== this.#dependencies.channel ||
      typeof candidate.version !== "string" ||
      version === undefined ||
      candidate.version !== version
    ) {
      this.#fail("CHANNEL", false, "downloaded-identity", raw);
      return;
    }
    if (candidate.integrity !== "verified") {
      this.#fail("INTEGRITY", false, "downloaded-integrity", raw);
      return;
    }
    if (!installer && candidate.signature !== "verified") {
      this.#fail("SIGNATURE", false, "downloaded-signature", raw);
      return;
    }
    this.#readyObservation = {
      channel: this.#dependencies.channel,
      generation: this.#activeGeneration,
      kind,
      version,
    };
    this.#setStatus({
      current_version: this.#dependencies.currentVersion,
      schema_version: 1,
      state: "ready",
      version,
    });
  }

  #setStatus(value: unknown): UpdateStatusV1 {
    const status = updateStatusV1Schema.parse(
      value !== null && typeof value === "object" && "version" in value && this.#release !== undefined
        ? { ...value, release: this.#release } : value,
    );
    this.#status = status;
    for (const listener of [...this.#listeners]) {
      try {
        listener(status);
      } catch {
        // Renderer delivery is owned by IPC; local listener failures are isolated.
      }
    }
    return status;
  }

  #failMapped(error: unknown, operation: string): UpdateStatusV1 {
    const failure = mappedFailure(error);
    return this.#fail(failure.code, failure.retryable, operation, error);
  }

  #readActivity(): boolean | undefined {
    try {
      return this.#dependencies.activity.isActive();
    } catch (error) {
      this.#failMapped(error, "activity");
      return undefined;
    }
  }

  #fail(
    code: UpdateErrorCode,
    retryable: boolean,
    operation: string,
    detail: unknown,
  ): UpdateStatusV1 {
    this.#candidateVersion = undefined;
    this.#release = undefined;
    this.#readyObservation = undefined;
    this.#installStarted = false;
    this.#log("updates.operation_failed", {
      code,
      generation: this.#activeGeneration,
      operation,
      raw_detail: privateFailureDetail(detail),
    });
    return this.#setStatus({
      code,
      current_version: this.#dependencies.currentVersion,
      retryable,
      schema_version: 1,
      state: "error",
    });
  }

  #log(event: string, details: Readonly<Record<string, unknown>>): void {
    try {
      this.#dependencies.logger.error(event, details);
    } catch {
      // Private logging failures cannot change the closed Renderer state.
    }
  }

  #unavailableAfterDispose(): UpdateStatusV1 {
    return updateStatusV1Schema.parse({
      code: "UNAVAILABLE",
      current_version: this.#dependencies.currentVersion,
      retryable: false,
      schema_version: 1,
      state: "error",
    });
  }
}
