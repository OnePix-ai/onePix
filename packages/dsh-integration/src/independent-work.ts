import { Context } from "@deepseek-ai/cordis";
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import { registerHostServices } from "./host-services.js";

/** Use the native DSH rolling pool outside a model turn. The caller owns
 * authorization, dependencies and durable receipts. DSH sees only slot IDs. */
export async function runIndependentWork(
  jobs: readonly ((signal: AbortSignal) => Promise<void>)[],
  concurrency: number,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  if (!jobs.length) return;
  const host = new Context();
  const stop = new AbortController();
  const active = AbortSignal.any([signal, stop.signal]);
  const name = "dispatch_admitted_operation";
  const slots = new Map(jobs.map((job, index) => [ToolCallId("slot_" + index), job]));
  try {
    await registerHostServices(host);
    host.tools.register({
      name, description: "Dispatch an independent host operation.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      output: { schema: { type: "boolean" }, render: () => [] },
      isConcurrencySafe: () => true,
      async execute(_, exec) {
        try {
          exec.signal.throwIfAborted();
          const job = slots.get(exec.callId);
          if (!job) throw Error("unknown_work_slot");
          slots.delete(exec.callId);
          await job(exec.signal);
          return true;
        } catch (error) {
          stop.abort(error);
          throw error;
        }
      },
    });
    const batch = await host.tools.execute({
      signal: active, maxParallelToolCalls: concurrency,
      calls: Array.from(slots.keys(), id => ({ type: "tool-call", name, id, arguments: "{}" })),
    });
    active.throwIfAborted();
    if (slots.size || batch.results.some(call => call.result.isError)) throw Error("incomplete_work_batch");
  } finally {
    await host.fiber.dispose();
  }
}
