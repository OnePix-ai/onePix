import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentCommandExecutionContext } from "@onepix/agent-execution";

type ExecutionPhase = "execute" | "lookup" | "reconcile";

/** Carries host-resolved data; the resolver is responsible for any authorization. */
export function createCreatorResourceExecutionScope<T>(
  resolve: (context: AgentCommandExecutionContext, phase: ExecutionPhase) => Promise<T>,
) {
  const storage = new AsyncLocalStorage<{ value: T; signal: AbortSignal; live: boolean }>();
  return Object.freeze({
    async withinExecution<R>(context: AgentCommandExecutionContext, phase: ExecutionPhase, invoke: () => Promise<R>): Promise<R> {
      const signal = context.signal;
      signal.throwIfAborted();
      const value = await resolve(context, phase);
      signal.throwIfAborted();
      const frame = { value, signal, live: true };
      try {
        return await storage.run(frame, async () => {
          const result = await invoke();
          signal.throwIfAborted();
          return result;
        });
      } finally {
        frame.live = false;
      }
    },
    current(): T {
      const frame = storage.getStore();
      if (!frame?.live) throw Error("creator_resource_execution_scope_inactive");
      frame.signal.throwIfAborted();
      return frame.value;
    },
  });
}
