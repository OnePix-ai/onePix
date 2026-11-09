import { spawn } from "node:child_process";
import { once } from "node:events";

/** Test execution owns this assertion; neither deadlines nor native leases are extended. */
export async function acquireNativeTestPowerGuard(): Promise<{
  readonly childPid?: number;
  assertActive(): void;
  release(): Promise<void>;
}> {
  if (process.platform !== "darwin") return { assertActive() {}, async release() {} };

  // -w also releases the assertion if the original test worker dies unexpectedly.
  const child = spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], {
    shell: false, detached: false, stdio: "ignore",
  });
  let closed = false;
  let failure: unknown;
  let lostError: Error | undefined;
  const lost = () => lostError ??= Error("native_test_power_guard_lost", { cause: failure });
  child.on("error", error => { failure = error; });
  const completion = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once("close", (code, signal) => { closed = true; resolve({ code, signal }); }));
  try { await once(child, "spawn"); }
  catch (error) { await completion; throw error; }
  let release: Promise<void> | undefined;
  return {
    ...(child.pid === undefined ? {} : { childPid: child.pid }),
    assertActive() {
      if (failure !== undefined || closed) throw lost();
    },
    release() {
      release ??= (async () => {
        const requestedStop = !closed && child.kill("SIGTERM");
        const outcome = await completion;
        // A delayed close notification must not disguise an earlier SIGKILL/exit.
        if (failure !== undefined || !requestedStop || outcome.signal !== "SIGTERM") throw lost();
      })();
      return release;
    },
  };
}
