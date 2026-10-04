import { expect, it } from "vitest";
import type { AgentCommandExecutionContext } from "@onepix/agent-execution";
import { createCreatorResourceExecutionScope } from "../../src/utility/resources/creator-execution-scope.js";

// Scope mechanics never inspect or authorize these host-owned fields.
function context(signal = new AbortController().signal): AgentCommandExecutionContext {
  return { signal,
    get request(): never { throw Error("Scope must not infer request ownership"); },
    get task(): never { throw Error("Scope must not infer task ownership"); },
    get approval(): never { throw Error("Scope must not authorize approval"); },
    get autonomy(): never { throw Error("Scope must not authorize autonomy"); },
  };
}
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

it("requires resolved data before invocation and preserves exact context, phase and result", async () => {
  const gate = deferred(), started = deferred(), original = context(), value = { original: "resolved data" };
  let invoked = false;
  const scope = createCreatorResourceExecutionScope(async (received, phase) => {
    expect(received).toBe(original); expect(phase).toBe("lookup"); expect(() => scope.current()).toThrow();
    started.resolve(); await gate.promise; return value;
  });
  expect(() => scope.current()).toThrow();
  const result = scope.withinExecution(original, "lookup", async () => { invoked = true; await Promise.resolve(); expect(scope.current()).toBe(value); return 42; });
  await started.promise; expect(invoked).toBe(false); expect(() => scope.current()).toThrow(); gate.resolve();
  expect(await result).toBe(42); expect(() => scope.current()).toThrow();
});

it("isolates concurrent invocations and restores the parent after nested completion", async () => {
  const first = context(), second = context(), nested = context(), gate = deferred(); let arrived = 0;
  const scope = createCreatorResourceExecutionScope(async (received, phase) => ({ received, phase }));
  await Promise.all([first, second].map(original => scope.withinExecution(original, "execute", async () => {
    const parent = scope.current(); expect(parent.received).toBe(original);
    if (++arrived === 2) gate.resolve(); await gate.promise; expect(scope.current()).toBe(parent);
    await scope.withinExecution(nested, "reconcile", async () => { await Promise.resolve(); expect(scope.current()).toEqual({ received: nested, phase: "reconcile" }); });
    expect(scope.current()).toBe(parent);
    await expect(scope.withinExecution(nested, "lookup", async () => { throw Error("nested failure"); })).rejects.toThrow("nested failure");
    expect(scope.current()).toBe(parent);
  })));
  expect(() => scope.current()).toThrow();
});

it.each([false, true])("revokes inherited child scopes after successful or failed completion: %s", async fail => {
  const gate = deferred(), childStarted = deferred(); let child!: Promise<void>;
  const scope = createCreatorResourceExecutionScope(async () => ({ value: 1 }));
  const result = scope.withinExecution(context(), "execute", async () => {
    child = (async () => { childStarted.resolve(); await gate.promise; expect(() => scope.current()).toThrow(/inactive/); })();
    await childStarted.promise;
    if (fail) throw Error("invoke failure");
    return "done";
  });
  if (fail) await expect(result).rejects.toThrow("invoke failure"); else expect(await result).toBe("done");
  gate.resolve(); await child; expect(() => scope.current()).toThrow();
});

it("does not invoke after a resolver failure and leaves scope absent", async () => {
  let invoked = false;
  const scope = createCreatorResourceExecutionScope(async () => { await Promise.resolve(); throw Error("resolve failure"); });
  await expect(scope.withinExecution(context(), "execute", async () => { invoked = true; })).rejects.toThrow("resolve failure");
  expect(invoked).toBe(false); expect(() => scope.current()).toThrow();
});

it.each(["before", "resolving", "invoking"])("checks the original signal when cancelled %s", async stage => {
  const controller = new AbortController(), original = context(controller.signal), failure = Error(`cancel-${stage}`);
  let resolutions = 0, invocations = 0;
  const scope = createCreatorResourceExecutionScope(async () => {
    resolutions++; await Promise.resolve();
    if (stage === "resolving") { controller.abort(failure); Object.defineProperty(original, "signal", { value: new AbortController().signal }); }
    return "original";
  });
  if (stage === "before") controller.abort(failure);
  await expect(scope.withinExecution(original, "execute", async () => {
    invocations++; expect(scope.current()).toBe("original"); await Promise.resolve();
    controller.abort(failure); Object.defineProperty(original, "signal", { value: new AbortController().signal });
    expect(() => scope.current()).toThrow(failure); return "must not return cancelled result";
  })).rejects.toBe(failure);
  expect(resolutions).toBe(stage === "before" ? 0 : 1); expect(invocations).toBe(stage === "invoking" ? 1 : 0);
  expect(() => scope.current()).toThrow();
});
