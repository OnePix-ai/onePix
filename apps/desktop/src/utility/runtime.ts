import {
  utilityCommandSchema,
  utilityEventSchema,
  type UtilityEvent,
} from "@onepix/contracts";

export interface UtilityClock {
  now(): Date;
}

export interface UtilityPort {
  postMessage(message: UtilityEvent): void;
  onMessage(listener: (value: unknown) => void): () => void;
}

export interface UtilityRuntime {
  dispose(): void;
}

export interface UtilityRuntimeOptions {
  onShutdown?(): void;
}

const INVALID_REQUEST_ID = "invalid_command";
const STARTUP_REQUEST_ID = "utility_startup";

export function createUtilityRuntime(
  port: UtilityPort,
  clock: UtilityClock,
  options: UtilityRuntimeOptions = {},
): UtilityRuntime {
  let disposed = false;
  let listenerRemoved = false;
  let removeMessageListener: (() => void) | undefined;

  const post = (event: unknown): void => {
    port.postMessage(utilityEventSchema.parse(event));
  };

  const dispose = (): void => {
    disposed = true;
    if (removeMessageListener !== undefined && !listenerRemoved) {
      listenerRemoved = true;
      removeMessageListener();
    }
  };

  const registeredDisposer = port.onMessage((value) => {
    if (disposed) {
      return;
    }

    const result = utilityCommandSchema.safeParse(value);
    if (!result.success) {
      post({
        error: {
          code: "INVALID_COMMAND",
          message: "Malformed utility command",
        },
        request_id: requestIdFrom(value),
        schema_version: 1,
        timestamp: clock.now().toISOString(),
        type: "utility.error",
      });
      return;
    }

    switch (result.data.type) {
      case "health.check":
        post({
          request_id: result.data.request_id,
          schema_version: 1,
          timestamp: clock.now().toISOString(),
          type: "health.pong",
        });
        return;
      case "utility.shutdown":
        dispose();
        options.onShutdown?.();
        return;
      case "task.cancel":
      case "task.resume":
      case "task.start":
        return;
    }
  });
  removeMessageListener = registeredDisposer;

  if (disposed) {
    dispose();
  } else {
    try {
      post({
        request_id: STARTUP_REQUEST_ID,
        schema_version: 1,
        timestamp: clock.now().toISOString(),
        type: "health.ready",
      });
    } catch (error) {
      try {
        dispose();
      } catch {
        // The readiness failure remains the primary setup error.
      }
      throw error;
    }
  }

  return { dispose };
}

function requestIdFrom(value: unknown): string {
  if (typeof value !== "object" || value === null || !("request_id" in value)) {
    return INVALID_REQUEST_ID;
  }
  const requestId = value.request_id;
  return typeof requestId === "string" && requestId.length > 0
    ? requestId
    : INVALID_REQUEST_ID;
}
