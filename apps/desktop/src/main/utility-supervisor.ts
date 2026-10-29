import { workspaceBridgeCommandSchema, type WorkspaceBridgeCommand } from "../shared/workspace-bridge.js";
import {
  providerRemovalReservationIdSchema,
  utilityCommandSchema,
  utilityEventSchema,
  utilityStartupRequestId,
  type UtilityCommand,
  type UtilityEvent,
  type ProviderRemovalReservationId,
} from "@onepix/contracts";

import { credentialBridgeCommandSchema } from "../shared/provider-credential-bridge.js";
import { browserResearchBridgeCommandSchema } from "../shared/browser-research-bridge.js";
import { externalSearchBridgeCommandSchema } from "../shared/external-search-bridge.js";

export interface UtilityChild {
  postMessage(message: UtilityCommand): void;
  transferWorkspacePort?(command: WorkspaceBridgeCommand, port: UtilityTransferPort): void;
  transferBrowserResearchPort(
    command: BrowserResearchBridgeCommand,
    port: UtilityTransferPort,
  ): void;
  transferCredentialPort(
    command: CredentialBridgeCommand,
    port: UtilityTransferPort,
  ): void;
  transferExternalSearchPort(
    command: ExternalSearchBridgeCommand,
    port: UtilityTransferPort,
  ): void;
  transferRenderPort(
    command: RenderBridgeCommand,
    port: UtilityTransferPort,
  ): void;
  onExit(listener: (code: number | null) => void): () => void;
  onMessage(listener: (value: unknown) => void): () => void;
  kill(): boolean;
}

export interface UtilityTransferPort {}

export type CredentialBridgeCommand = Extract<
  UtilityCommand,
  { type: "credential.bridge" }
>;

export type BrowserResearchBridgeCommand = Extract<
  UtilityCommand,
  { type: "browser.research.bridge" }
>;
export type ExternalSearchBridgeCommand = Extract<
  UtilityCommand,
  { type: "external.search.bridge" }
>;

export type RenderBridgeCommand = Extract<
  UtilityCommand,
  { type: "render.bridge" }
>;

export interface SupervisorClock {
  now(): Date;
}

export interface SupervisorTimer {
  clearTimeout(handle: unknown): void;
  setTimeout(callback: () => void, delayMs: number): unknown;
}

export type UtilitySupervisorState = "crashed" | "draining" | "failed" | "running" | "stopped";

export interface UtilitySupervisorDependencies {
  clock: SupervisorClock;
  createChild(): UtilityChild;
  onInvalidMessage?(): void;
  isWorkAdmissionBlocked?(): boolean;
  timer: SupervisorTimer;
}

export type UtilityEventListener = (event: UtilityEvent) => void;

const CRASH_LIMIT = 5;
const CRASH_WINDOW_MS = 60_000;
const MAX_RESTART_DELAY_MS = 30_000;
const FIRST_DELAYED_RESTART_MS = 1_000;

interface ShutdownWaiter {
  readonly child: UtilityChild;
  readonly promise: Promise<number | null>;
  resolve(code: number | null): void;
  settled: boolean;
}

export class UtilitySupervisor {
  readonly #activeRequests = new Map<string, string>();
  readonly #pendingBatches = new Set<string>();
  readonly #crashTimes: number[] = [];
  readonly #deferredExitDisposers = new Set<() => void>();
  readonly #deferredMessageDisposers = new Set<() => void>();
  readonly #dependencies: UtilitySupervisorDependencies;
  readonly #generationDisposedListeners = new Set<() => void>();
  readonly #generationReadyListeners = new Set<() => void>();
  readonly #listeners = new Set<UtilityEventListener>();
  #deferredCredentialTransfer:
    | { readonly command: CredentialBridgeCommand; readonly port: UtilityTransferPort }
    | undefined;
  #providerRemovalFence: ProviderRemovalReservationId | undefined;
  #child: UtilityChild | undefined;
  #currentExitDisposer: (() => void) | undefined;
  #currentMessageDisposer: (() => void) | undefined;
  #gracefulShutdown: Promise<void> | undefined;
  #generationDisposalNotified = true;
  #generationReadyNotified = false;
  #healthProbeId: string | undefined;
  #lifecycleGeneration = 0;
  #ready = false;
  #restartAttempt = 0;
  #restartHandle: unknown;
  #restartToken: object | undefined;
  #shutdownWaiter: ShutdownWaiter | undefined;
  #state: UtilitySupervisorState = "stopped";

  constructor(dependencies: UtilitySupervisorDependencies) {
    this.#dependencies = dependencies;
  }

  get state(): UtilitySupervisorState {
    return this.#state;
  }

  isReady(): boolean {
    return this.#state === "running" && this.#ready;
  }

  crashCurrentChild(): boolean {
    const child = this.#child;
    if (this.#state !== "running" || child === undefined) {
      return false;
    }
    try {
      return child.kill();
    } catch {
      return false;
    }
  }

  start(): void {
    if (this.#state === "running" || this.#state === "draining" || this.#gracefulShutdown !== undefined) {
      return;
    }

    this.#lifecycleGeneration += 1;
    this.#cancelRestart();
    this.#ready = false;
    this.#healthProbeId = undefined;
    this.#activeRequests.clear();
    this.#pendingBatches.clear();
    this.#crashTimes.length = 0;
    this.#restartAttempt = 0;
    if (!this.#cleanupResources()) {
      this.#state = "failed";
      return;
    }
    this.#spawnChild();
  }

  hasPendingWork(): boolean {
    return this.#activeRequests.size > 0 || this.#pendingBatches.size > 0;
  }

  request(command: UtilityCommand): void {
    const parsed = utilityCommandSchema.parse(command);
    if (this.#dependencies.isWorkAdmissionBlocked?.() &&
        parsed.type !== "health.check" && parsed.type !== "utility.shutdown") {
      throw new Error("Update installation is in progress");
    }
    if (
      this.#providerRemovalFence !== undefined &&
      isProviderReferenceAdmission(parsed)
    ) {
      throw new Error("Provider removal is protected");
    }
    if (
      parsed.type === "render.bridge" ||
      parsed.type === "credential.bridge" ||
      parsed.type === "browser.research.bridge" ||
      parsed.type === "workspace.bridge" ||
      parsed.type === "external.search.bridge"
    ) {
      throw new Error(`Use a transfer method for ${parsed.type}`);
    }
    const child = this.#child;
    if (this.#state !== "running" || child === undefined) {
      throw new Error("Utility process is not running");
    }

    const tracksActiveRequest =
      parsed.type === "task.start" ||
      parsed.type === "task.resume" ||
      parsed.type === "preview.create";
    const previousTaskId = this.#activeRequests.get(parsed.request_id);
    if (tracksActiveRequest) {
      this.#activeRequests.set(parsed.request_id, parsed.task_id);
    }

    const batchWasPending = parsed.type === "batch.start" && this.#pendingBatches.has(parsed.batch_id);
    if (parsed.type === "batch.start") this.#pendingBatches.add(parsed.batch_id);
    try {
      child.postMessage(parsed);
    } catch (error) {
      if (parsed.type === "batch.start" && !batchWasPending) this.#pendingBatches.delete(parsed.batch_id);
      if (
        tracksActiveRequest &&
        this.#state === "running" &&
        this.#child === child
      ) {
        if (previousTaskId === undefined) {
          this.#activeRequests.delete(parsed.request_id);
        } else {
          this.#activeRequests.set(parsed.request_id, previousTaskId);
        }
      }
      throw error;
    }

    switch (parsed.type) {
      case "task.start":
      case "task.resume":
      case "preview.create":
        return;
      case "task.cancel":
        for (const [requestId, taskId] of this.#activeRequests) {
          if (taskId === parsed.task_id) {
            this.#activeRequests.delete(requestId);
          }
        }
        return;
      case "health.check":
      case "utility.shutdown":
        return;
    }
  }

  transferRenderPort(
    command: UtilityCommand,
    port: UtilityTransferPort,
  ): void {
    const parsed = utilityCommandSchema.parse(command);
    if (parsed.type !== "render.bridge") {
      throw new Error("Expected render.bridge command");
    }
    const child = this.#child;
    if ((this.#state !== "running" && this.#state !== "draining") || child === undefined) {
      throw new Error("Utility process is not running");
    }
    child.transferRenderPort(parsed, port);
  }

  transferWorkspacePort(command: UtilityCommand, port: UtilityTransferPort): void {
    const parsed = workspaceBridgeCommandSchema.parse(command), child = this.#child;
    if (this.#state !== "running" || !this.#ready || !child?.transferWorkspacePort) throw new Error("Utility process is not ready");
    child.transferWorkspacePort(parsed, port);
    if (this.#state !== "running" || !this.#ready || this.#child !== child) throw new Error("Utility generation changed during workspace transfer");
  }

  transferBrowserResearchPort(
    command: UtilityCommand,
    port: UtilityTransferPort,
  ): void {
    const parsed = browserResearchBridgeCommandSchema.parse(command);
    const child = this.#child;
    if (
      this.#state !== "running" ||
      !this.#ready ||
      child === undefined
    ) {
      throw new Error("Utility process is not ready");
    }
    child.transferBrowserResearchPort(parsed, port);
    if (
      this.#state !== "running" ||
      !this.#ready ||
      this.#child !== child
    ) {
      throw new Error("Utility generation changed during browser research transfer");
    }
  }

  transferCredentialPort(
    command: UtilityCommand,
    port: UtilityTransferPort,
  ): void {
    const parsed = credentialBridgeCommandSchema.parse(command);
    const child = this.#child;
    if (
      this.#state !== "running" ||
      !this.#ready ||
      child === undefined
    ) {
      throw new Error("Utility process is not ready");
    }
    if (this.#providerRemovalFence !== undefined) {
      if (this.#deferredCredentialTransfer !== undefined) {
        throw new Error("Credential bridge registration is already pending");
      }
      this.#deferredCredentialTransfer = { command: parsed, port };
      return;
    }
    child.transferCredentialPort(parsed, port);
    if (
      this.#state !== "running" ||
      !this.#ready ||
      this.#child !== child
    ) {
      throw new Error("Utility generation changed during credential transfer");
    }
  }

  transferExternalSearchPort(
    command: UtilityCommand,
    port: UtilityTransferPort,
  ): void {
    const parsed = externalSearchBridgeCommandSchema.parse(command);
    const child = this.#child;
    if (this.#state !== "running" || !this.#ready || child === undefined) {
      throw new Error("Utility process is not ready");
    }
    child.transferExternalSearchPort(parsed, port);
    if (this.#state !== "running" || !this.#ready || this.#child !== child) {
      throw new Error("Utility generation changed during external search transfer");
    }
  }

  onGenerationReady(listener: () => void): () => void {
    this.#generationReadyListeners.add(listener);
    return () => this.#generationReadyListeners.delete(listener);
  }

  onGenerationDisposed(listener: () => void): () => void {
    this.#generationDisposedListeners.add(listener);
    return () => this.#generationDisposedListeners.delete(listener);
  }

  protectProviderRemoval(reservationIdValue: ProviderRemovalReservationId): void {
    const reservationId = providerRemovalReservationIdSchema.parse(
      reservationIdValue,
    );
    if (this.#providerRemovalFence !== undefined) {
      throw new Error("Provider removal fence is invalid");
    }
    this.#providerRemovalFence = reservationId;
  }

  releaseProviderRemoval(reservationIdValue: ProviderRemovalReservationId): void {
    const reservationId = providerRemovalReservationIdSchema.parse(
      reservationIdValue,
    );
    if (this.#providerRemovalFence !== reservationId) {
      throw new Error("Provider removal fence is invalid");
    }
    const deferred = this.#deferredCredentialTransfer;
    if (deferred !== undefined) {
      const child = this.#child;
      if (
        this.#state !== "running" ||
        !this.#ready ||
        child === undefined
      ) {
        throw new Error("Utility process is not ready");
      }
      child.transferCredentialPort(deferred.command, deferred.port);
      if (
        this.#state !== "running" ||
        !this.#ready ||
        this.#child !== child
      ) {
        throw new Error("Utility generation changed during credential transfer");
      }
      this.#deferredCredentialTransfer = undefined;
    }
    this.#providerRemovalFence = undefined;
  }

  shutdown(): void {
    this.#lifecycleGeneration += 1;
    this.#cancelRestart();
    this.#ready = false;
    this.#healthProbeId = undefined;
    this.#state = "stopped";
    this.#activeRequests.clear();
    this.#pendingBatches.clear();
    this.#deferredCredentialTransfer = undefined;
    this.#providerRemovalFence = undefined;
    this.#notifyGenerationDisposed();
    this.#abandonResourcesForProcessExit();
    this.#settleShutdownWaiter();
  }

  shutdownGracefully(command: UtilityCommand): Promise<void> {
    const parsed = utilityCommandSchema.parse(command);
    if (parsed.type !== "utility.shutdown") {
      throw new Error("Expected utility.shutdown command");
    }
    if (this.#gracefulShutdown !== undefined) {
      return this.#gracefulShutdown;
    }

    const operation = this.#runGracefulShutdown(parsed);
    this.#gracefulShutdown = operation;
    const finished = () => {
      if (this.#gracefulShutdown === operation) this.#gracefulShutdown = undefined;
    };
    void operation.then(finished, finished);
    return operation;
  }

  subscribe(listener: UtilityEventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #spawnChild(): void {
    let child: UtilityChild;
    try {
      child = this.#dependencies.createChild();
    } catch {
      this.#failRecovery();
      return;
    }

    this.#child = child;
    this.#generationDisposalNotified = false;
    this.#generationReadyNotified = false;
    this.#ready = false;
    this.#state = "running";
    try {
      const disposer = child.onExit(code => this.#handleChildExit(child, code));
      if (this.#state === "running" && this.#child === child) {
        this.#currentExitDisposer = disposer;
      } else {
        if (!this.#disposeExitListener(disposer)) {
          this.#failRecovery();
        }
        return;
      }

      const messageDisposer = child.onMessage((value) => {
        this.#handleChildMessage(child, value);
      });
      if (this.#state === "running" && this.#child === child) {
        this.#currentMessageDisposer = messageDisposer;
      } else {
        if (!this.#disposeMessageListener(messageDisposer)) {
          this.#failRecovery();
        }
        return;
      }
      this.#sendHealthProbe(child);
    } catch {
      this.#failInitialization();
    }
  }

  #sendHealthProbe(child: UtilityChild): void {
    const command = utilityCommandSchema.parse({
      request_id: `utility_health_${this.#lifecycleGeneration}_${this.#restartAttempt}`,
      schema_version: 1,
      timestamp: this.#dependencies.clock.now().toISOString(),
      type: "health.check",
    });
    this.#healthProbeId = command.request_id;
    child.postMessage(command);
  }

  #handleChildExit(child: UtilityChild, code: number | null): void {
    if (this.#shutdownWaiter?.child === child) {
      this.#state = code === 0 ? "stopped" : "failed";
      if (code !== 0) this.#interruptActiveRequests();
      this.#finalizeStoppedChild(child, code);
      return;
    }
    if (this.#state !== "running" || child !== this.#child) {
      if (child === this.#child) {
        this.#finalizeStoppedChild(child);
      }
      return;
    }

    const lifecycleGeneration = this.#lifecycleGeneration;
    this.#state = "crashed";
    this.#ready = false;
    this.#healthProbeId = undefined;
    this.#notifyGenerationDisposed();
    this.#child = undefined;
    const exitListenerDetached = this.#detachCurrentExitListener();
    const messageListenerDetached = this.#detachCurrentMessageListener();
    this.#interruptActiveRequests();
    if (this.#lifecycleGeneration !== lifecycleGeneration) {
      return;
    }

    const now = this.#dependencies.clock.now().getTime();
    const windowStart = now - CRASH_WINDOW_MS;
    while ((this.#crashTimes[0] ?? Number.POSITIVE_INFINITY) < windowStart) {
      this.#crashTimes.shift();
    }
    this.#crashTimes.push(now);

    if (this.#crashTimes.length >= CRASH_LIMIT) {
      this.#failRecovery();
      return;
    }

    if (!exitListenerDetached || !messageListenerDetached) {
      this.#failRecovery();
      return;
    }

    this.#scheduleRestart();
  }

  #interruptActiveRequests(): void {
    const timestamp = this.#dependencies.clock.now().toISOString();
    const activeRequests = [...this.#activeRequests];
    this.#activeRequests.clear();
    this.#pendingBatches.clear();

    for (const [requestId, taskId] of activeRequests) {
      this.#publish({
        request_id: requestId,
        schema_version: 1,
        task_id: taskId,
        timestamp,
        type: "task.interrupted",
      });
    }
  }

  #publish(value: unknown): void {
    const event = utilityEventSchema.parse(value);
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // Subscriber failures must not block crash accounting or other listeners.
      }
    }
  }

  #handleChildMessage(child: UtilityChild, value: unknown): void {
    if ((this.#state !== "running" && this.#state !== "draining") || child !== this.#child) {
      return;
    }

    let parsed: ReturnType<typeof utilityEventSchema.safeParse>;
    try {
      parsed = utilityEventSchema.safeParse(value);
    } catch {
      this.#reportInvalidMessage();
      return;
    }
    if (!parsed.success) {
      this.#reportInvalidMessage();
      return;
    }

    if (parsed.data.type === "batch.event" || parsed.data.type === "batch.failed") {
      this.#pendingBatches.delete(parsed.data.batch_id);
    }
    if (isPreviewTerminalEvent(parsed.data)) {
      if (
        this.#activeRequests.get(parsed.data.request_id) ===
        parsed.data.task_id
      ) {
        this.#activeRequests.delete(parsed.data.request_id);
      }
    } else if (isTerminalTaskEvent(parsed.data)) {
      for (const [requestId, taskId] of this.#activeRequests) {
        if (taskId === parsed.data.task_id) {
          this.#activeRequests.delete(requestId);
        }
      }
    }

    if (parsed.data.type === "health.ready") {
      if (parsed.data.request_id !== utilityStartupRequestId) {
        this.#reportInvalidMessage();
        return;
      }
      if (this.#state === "running") this.#ready = true;
    } else if (parsed.data.type === "health.pong") {
      if (parsed.data.request_id !== this.#healthProbeId) {
        this.#reportInvalidMessage();
        return;
      }
      if (this.#state === "running") this.#ready = true;
    }
    if (this.#state === "running" && this.#ready && !this.#notifyGenerationReady()) {
      return;
    }
    this.#publish(parsed.data);
  }

  #notifyGenerationReady(): boolean {
    if (this.#generationReadyNotified) return true;
    this.#generationReadyNotified = true;
    for (const listener of [...this.#generationReadyListeners]) {
      try {
        listener();
      } catch {
        this.#reportInvalidMessage();
        this.#failInitialization();
        return false;
      }
    }
    return true;
  }

  #notifyGenerationDisposed(): void {
    if (this.#generationDisposalNotified) return;
    this.#generationDisposalNotified = true;
    this.#generationReadyNotified = false;
    this.#deferredCredentialTransfer = undefined;
    for (const listener of [...this.#generationDisposedListeners]) {
      try {
        listener();
      } catch {
        // Generation cleanup continues across independent owners.
      }
    }
  }

  #reportInvalidMessage(): void {
    try {
      this.#dependencies.onInvalidMessage?.();
    } catch {
      // Logging failures never make untrusted child data observable or disrupt recovery.
    }
  }

  #scheduleRestart(): void {
    const delayMs =
      this.#restartAttempt === 0
        ? 0
        : Math.min(
            FIRST_DELAYED_RESTART_MS * 2 ** (this.#restartAttempt - 1),
            MAX_RESTART_DELAY_MS,
          );
    this.#restartAttempt += 1;

    const token = {};
    this.#restartToken = token;
    try {
      const handle = this.#dependencies.timer.setTimeout(() => {
        if (this.#restartToken !== token || this.#state !== "crashed") {
          return;
        }
        this.#restartToken = undefined;
        this.#restartHandle = undefined;
        this.#spawnChild();
      }, delayMs);

      if (this.#restartToken === token) {
        this.#restartHandle = handle;
      }
    } catch {
      if (this.#restartToken === token) {
        this.#failRecovery();
      }
    }
  }

  #cancelRestart(): void {
    const handle = this.#restartHandle;
    this.#restartToken = undefined;
    this.#restartHandle = undefined;
    if (handle !== undefined) {
      try {
        this.#dependencies.timer.clearTimeout(handle);
      } catch {
        // A stale callback is rejected by its invalidated restart token.
      }
    }
  }

  #cleanupResources(): boolean {
    this.#retryDeferredExitDisposers();
    this.#retryDeferredMessageDisposers();

    const child = this.#child;
    if (child !== undefined) {
      if (!this.#ensureRetainedExitListener(child)) {
        try {
          child.kill();
        } catch {
          // Ownership is retained until a later retry can attach an exit listener.
        }
        return false;
      }
      try {
        child.kill();
        if (this.#child === child) {
          return false;
        }
      } catch {
        // Keep the child reference so shutdown or an explicit start can retry cleanup.
        return false;
      }
    }

    this.#detachCurrentExitListener();
    this.#detachCurrentMessageListener();

    return (
      this.#child === undefined &&
      this.#currentExitDisposer === undefined &&
      this.#currentMessageDisposer === undefined &&
      this.#deferredExitDisposers.size === 0 &&
      this.#deferredMessageDisposers.size === 0
    );
  }

  #ensureRetainedExitListener(child: UtilityChild): boolean {
    if (this.#currentExitDisposer !== undefined) {
      return true;
    }
    try {
      const disposer = child.onExit(code => this.#handleChildExit(child, code));
      if (this.#child === child) {
        this.#currentExitDisposer = disposer;
        return true;
      }
      return this.#disposeExitListener(disposer);
    } catch {
      return false;
    }
  }

  #abandonResourcesForProcessExit(): void {
    this.#detachCurrentMessageListener();
    this.#detachCurrentExitListener();
    this.#retryDeferredMessageDisposers();
    this.#retryDeferredExitDisposers();

    const child = this.#child;
    if (child === undefined) {
      return;
    }
    try {
      if (child.kill()) {
        this.#child = undefined;
      }
    } catch {
      // A repeated final shutdown call can retry a failed process-exit kill.
    }
  }

  #detachCurrentExitListener(): boolean {
    const disposer = this.#currentExitDisposer;
    if (disposer === undefined) {
      return true;
    }
    this.#currentExitDisposer = undefined;
    return this.#disposeExitListener(disposer);
  }

  #disposeExitListener(disposer: () => void): boolean {
    try {
      disposer();
      return true;
    } catch {
      this.#deferredExitDisposers.add(disposer);
      return false;
    }
  }

  #detachCurrentMessageListener(): boolean {
    const disposer = this.#currentMessageDisposer;
    if (disposer === undefined) {
      return true;
    }
    this.#currentMessageDisposer = undefined;
    return this.#disposeMessageListener(disposer);
  }

  #disposeMessageListener(disposer: () => void): boolean {
    try {
      disposer();
      return true;
    } catch {
      this.#deferredMessageDisposers.add(disposer);
      return false;
    }
  }

  #retryDeferredExitDisposers(): void {
    for (const disposer of [...this.#deferredExitDisposers]) {
      try {
        disposer();
        this.#deferredExitDisposers.delete(disposer);
      } catch {
        // Keep failed disposers for a later explicit cleanup retry.
      }
    }
  }

  #retryDeferredMessageDisposers(): void {
    for (const disposer of [...this.#deferredMessageDisposers]) {
      try {
        disposer();
        this.#deferredMessageDisposers.delete(disposer);
      } catch {
        // Keep failed disposers for a later explicit cleanup retry.
      }
    }
  }

  async #runGracefulShutdown(command: UtilityCommand): Promise<void> {
    this.#lifecycleGeneration += 1;
    this.#cancelRestart();
    this.#ready = false;
    this.#healthProbeId = undefined;
    // New commands stop here; accepted generation events and service ports remain live.
    this.#state = "draining";
    const child = this.#child;
    if (child === undefined) {
      this.#state = "stopped";
      this.#cleanupResources();
      return;
    }
    const waiter = this.#createShutdownWaiter(child);
    let requested = true;
    try { child.postMessage(command); }
    catch { requested = false; }
    const code = await waiter.promise;
    if (!requested || code !== 0) throw new Error("Utility original drain was not confirmed");
  }

  #createShutdownWaiter(child: UtilityChild): ShutdownWaiter {
    let resolvePromise!: (code: number | null) => void;
    const promise = new Promise<number | null>(resolve => { resolvePromise = resolve; });
    const waiter: ShutdownWaiter = { child, promise, resolve: resolvePromise, settled: false };
    this.#shutdownWaiter = waiter;
    return waiter;
  }

  #finalizeStoppedChild(child: UtilityChild, code: number | null = null): void {
    this.#ready = false;
    this.#healthProbeId = undefined;
    this.#notifyGenerationDisposed();
    if (this.#child === child) {
      this.#child = undefined;
    }
    this.#detachCurrentMessageListener();
    this.#detachCurrentExitListener();
    this.#retryDeferredMessageDisposers();
    this.#retryDeferredExitDisposers();
    this.#activeRequests.clear();
    this.#pendingBatches.clear();
    this.#settleShutdownWaiter(child, code);
  }

  #settleShutdownWaiter(child?: UtilityChild, code: number | null = null): void {
    const waiter = this.#shutdownWaiter;
    if (waiter === undefined || (child !== undefined && waiter.child !== child)) {
      return;
    }
    this.#shutdownWaiter = undefined;
    if (!waiter.settled) {
      waiter.settled = true;
      waiter.resolve(code);
    }
  }

  #failInitialization(): void {
    this.#failRecovery();
    this.#cleanupResources();
  }

  #failRecovery(): void {
    this.#cancelRestart();
    this.#ready = false;
    this.#notifyGenerationDisposed();
    this.#state = "failed";
    this.#activeRequests.clear();
    this.#pendingBatches.clear();
  }
}

function isProviderReferenceAdmission(command: UtilityCommand): boolean {
  return command.type === "task.start" ||
    command.type === "task.resume" ||
    command.type === "batch.start" ||
    command.type === "agent.plan" ||
    command.type === "agent.approve-and-start" ||
    command.type === "provider.test" ||
    command.type === "provider.model-capability-probe" ||
    command.type === "provider.model-refresh" ||
    command.type === "provider.workflow-refresh";
}

function isPreviewTerminalEvent(event: UtilityEvent): event is Extract<
  UtilityEvent,
  { type: "preview.completed" | "preview.failed" }
> {
  return event.type === "preview.completed" || event.type === "preview.failed";
}

function isTerminalTaskEvent(event: UtilityEvent): event is Extract<
  UtilityEvent,
  {
    type:
      | "task.event"
      | "task.failed";
  }
> {
  if (event.type === "task.failed") {
    return true;
  }
  return event.type === "task.event" &&
    event.event.kind === "pipeline" &&
    ["pipeline.cancelled", "pipeline.completed", "pipeline.failed"].includes(
      event.event.event.type,
    );
}
