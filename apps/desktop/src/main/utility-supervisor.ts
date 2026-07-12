import {
  utilityCommandSchema,
  utilityEventSchema,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";

export interface UtilityChild {
  postMessage(message: UtilityCommand): void;
  onExit(listener: (code: number | null) => void): () => void;
  onMessage(listener: (value: unknown) => void): () => void;
  kill(): void;
}

export interface SupervisorClock {
  now(): Date;
}

export interface SupervisorTimer {
  clearTimeout(handle: unknown): void;
  setTimeout(callback: () => void, delayMs: number): unknown;
}

export type UtilitySupervisorState = "crashed" | "failed" | "running" | "stopped";

export interface UtilitySupervisorDependencies {
  clock: SupervisorClock;
  createChild(): UtilityChild;
  onInvalidMessage?(): void;
  timer: SupervisorTimer;
}

export type UtilityEventListener = (event: UtilityEvent) => void;

const CRASH_LIMIT = 5;
const CRASH_WINDOW_MS = 60_000;
const MAX_RESTART_DELAY_MS = 30_000;
const FIRST_DELAYED_RESTART_MS = 1_000;
const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 1_500;
const KILL_EXIT_TIMEOUT_MS = 500;

interface ShutdownWaiter {
  readonly child: UtilityChild;
  readonly promise: Promise<void>;
  resolve(): void;
  settled: boolean;
}

export class UtilitySupervisor {
  readonly #activeRequests = new Map<string, string>();
  readonly #crashTimes: number[] = [];
  readonly #deferredExitDisposers = new Set<() => void>();
  readonly #deferredMessageDisposers = new Set<() => void>();
  readonly #dependencies: UtilitySupervisorDependencies;
  readonly #listeners = new Set<UtilityEventListener>();
  #child: UtilityChild | undefined;
  #currentExitDisposer: (() => void) | undefined;
  #currentMessageDisposer: (() => void) | undefined;
  #gracefulShutdown: Promise<void> | undefined;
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
      child.kill();
      return true;
    } catch {
      return false;
    }
  }

  start(): void {
    if (this.#state === "running" || this.#gracefulShutdown !== undefined) {
      return;
    }

    this.#lifecycleGeneration += 1;
    this.#cancelRestart();
    this.#ready = false;
    this.#activeRequests.clear();
    this.#crashTimes.length = 0;
    this.#restartAttempt = 0;
    if (!this.#cleanupResources()) {
      this.#state = "failed";
      return;
    }
    this.#spawnChild();
  }

  request(command: UtilityCommand): void {
    const parsed = utilityCommandSchema.parse(command);
    const child = this.#child;
    if (this.#state !== "running" || child === undefined) {
      throw new Error("Utility process is not running");
    }

    const tracksActiveRequest =
      parsed.type === "task.start" || parsed.type === "task.resume";
    const previousTaskId = this.#activeRequests.get(parsed.request_id);
    if (tracksActiveRequest) {
      this.#activeRequests.set(parsed.request_id, parsed.task_id);
    }

    try {
      child.postMessage(parsed);
    } catch (error) {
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

  shutdown(): void {
    this.#lifecycleGeneration += 1;
    this.#cancelRestart();
    this.#ready = false;
    this.#state = "stopped";
    this.#activeRequests.clear();
    this.#cleanupResources();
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
    void operation.finally(() => {
      if (this.#gracefulShutdown === operation) {
        this.#gracefulShutdown = undefined;
      }
    });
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
    this.#ready = false;
    this.#state = "running";
    try {
      const disposer = child.onExit(() => this.#handleChildExit(child));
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
    child.postMessage(command);
  }

  #handleChildExit(child: UtilityChild): void {
    if (this.#shutdownWaiter?.child === child) {
      this.#finalizeStoppedChild(child);
      return;
    }
    if (this.#state !== "running" || child !== this.#child) {
      return;
    }

    const lifecycleGeneration = this.#lifecycleGeneration;
    this.#state = "crashed";
    this.#ready = false;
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
    if (this.#state !== "running" || child !== this.#child) {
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

    if (parsed.data.type === "health.ready" || parsed.data.type === "health.pong") {
      this.#ready = true;
    }
    this.#publish(parsed.data);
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
    this.#detachCurrentExitListener();
    this.#detachCurrentMessageListener();
    this.#retryDeferredExitDisposers();
    this.#retryDeferredMessageDisposers();

    const child = this.#child;
    if (child !== undefined) {
      try {
        child.kill();
        this.#child = undefined;
      } catch {
        // Keep the child reference so shutdown or an explicit start can retry cleanup.
      }
    }

    return (
      this.#child === undefined &&
      this.#currentExitDisposer === undefined &&
      this.#currentMessageDisposer === undefined &&
      this.#deferredExitDisposers.size === 0 &&
      this.#deferredMessageDisposers.size === 0
    );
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
    this.#state = "stopped";
    this.#activeRequests.clear();

    const child = this.#child;
    if (child === undefined) {
      this.#cleanupResources();
      return;
    }

    const waiter = this.#createShutdownWaiter(child);
    try {
      child.postMessage(command);
    } catch {
      // A failed graceful request falls through to the bounded kill path.
    }

    if (await this.#waitForExit(waiter, GRACEFUL_SHUTDOWN_TIMEOUT_MS)) {
      return;
    }

    if (this.#child === child) {
      try {
        child.kill();
      } catch {
        // The bounded exit wait still releases local listener ownership.
      }
    }
    if (await this.#waitForExit(waiter, KILL_EXIT_TIMEOUT_MS)) {
      return;
    }
    this.#finalizeStoppedChild(child);
  }

  #createShutdownWaiter(child: UtilityChild): ShutdownWaiter {
    let resolvePromise = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      resolvePromise = resolve;
    });
    const waiter: ShutdownWaiter = {
      child,
      promise,
      resolve: resolvePromise,
      settled: false,
    };
    this.#shutdownWaiter = waiter;
    return waiter;
  }

  async #waitForExit(waiter: ShutdownWaiter, timeoutMs: number): Promise<boolean> {
    if (waiter.settled) {
      return true;
    }

    let timeoutHandle: unknown;
    let timeoutScheduled = false;
    try {
      const timeout = new Promise<false>((resolve) => {
        timeoutHandle = this.#dependencies.timer.setTimeout(() => resolve(false), timeoutMs);
        timeoutScheduled = true;
      });
      return await Promise.race([waiter.promise.then(() => true), timeout]);
    } catch {
      return false;
    } finally {
      if (timeoutScheduled) {
        try {
          this.#dependencies.timer.clearTimeout(timeoutHandle);
        } catch {
          // A settled timeout cannot regain shutdown ownership.
        }
      }
    }
  }

  #finalizeStoppedChild(child: UtilityChild): void {
    this.#ready = false;
    if (this.#child === child) {
      this.#child = undefined;
    }
    this.#detachCurrentMessageListener();
    this.#detachCurrentExitListener();
    this.#retryDeferredMessageDisposers();
    this.#retryDeferredExitDisposers();
    this.#settleShutdownWaiter(child);
  }

  #settleShutdownWaiter(child?: UtilityChild): void {
    const waiter = this.#shutdownWaiter;
    if (waiter === undefined || (child !== undefined && waiter.child !== child)) {
      return;
    }
    this.#shutdownWaiter = undefined;
    if (!waiter.settled) {
      waiter.settled = true;
      waiter.resolve();
    }
  }

  #failInitialization(): void {
    this.#failRecovery();
    this.#cleanupResources();
  }

  #failRecovery(): void {
    this.#cancelRestart();
    this.#ready = false;
    this.#state = "failed";
    this.#activeRequests.clear();
  }
}
