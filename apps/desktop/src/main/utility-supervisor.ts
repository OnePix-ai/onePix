import {
  utilityCommandSchema,
  utilityEventSchema,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";

export interface UtilityChild {
  postMessage(message: UtilityCommand): void;
  onExit(listener: (code: number | null) => void): () => void;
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
  timer: SupervisorTimer;
}

export type UtilityEventListener = (event: UtilityEvent) => void;

const CRASH_LIMIT = 5;
const CRASH_WINDOW_MS = 60_000;
const MAX_RESTART_DELAY_MS = 30_000;
const FIRST_DELAYED_RESTART_MS = 1_000;

export class UtilitySupervisor {
  readonly #activeRequests = new Map<string, string>();
  readonly #crashTimes: number[] = [];
  readonly #deferredExitDisposers = new Set<() => void>();
  readonly #dependencies: UtilitySupervisorDependencies;
  readonly #listeners = new Set<UtilityEventListener>();
  #child: UtilityChild | undefined;
  #currentExitDisposer: (() => void) | undefined;
  #lifecycleGeneration = 0;
  #restartAttempt = 0;
  #restartHandle: unknown;
  #restartToken: object | undefined;
  #state: UtilitySupervisorState = "stopped";

  constructor(dependencies: UtilitySupervisorDependencies) {
    this.#dependencies = dependencies;
  }

  get state(): UtilitySupervisorState {
    return this.#state;
  }

  start(): void {
    if (this.#state === "running") {
      return;
    }

    this.#lifecycleGeneration += 1;
    this.#cancelRestart();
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
    this.#state = "stopped";
    this.#activeRequests.clear();
    this.#cleanupResources();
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
    this.#state = "running";
    try {
      const disposer = child.onExit(() => this.#handleUnexpectedExit(child));
      if (this.#state === "running" && this.#child === child) {
        this.#currentExitDisposer = disposer;
        return;
      }
      if (!this.#disposeExitListener(disposer)) {
        this.#failRecovery();
      }
    } catch {
      this.#failInitialization();
    }
  }

  #handleUnexpectedExit(child: UtilityChild): void {
    if (this.#state !== "running" || child !== this.#child) {
      return;
    }

    const lifecycleGeneration = this.#lifecycleGeneration;
    this.#state = "crashed";
    this.#child = undefined;
    const listenerDetached = this.#detachCurrentExitListener();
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

    if (!listenerDetached) {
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
    this.#retryDeferredExitDisposers();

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
      this.#deferredExitDisposers.size === 0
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

  #failInitialization(): void {
    this.#failRecovery();
    this.#cleanupResources();
  }

  #failRecovery(): void {
    this.#cancelRestart();
    this.#state = "failed";
    this.#activeRequests.clear();
  }
}
