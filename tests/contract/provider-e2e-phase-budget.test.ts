import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error Executable gate runtime intentionally has no declaration file.
import { runProviderVerificationPhase } from "../../scripts/run-provider-verification-tests.runtime.mjs";
// @ts-expect-error Executable gate runtime intentionally has no declaration file.
import { runSpeechProvidersPhase } from "../../scripts/run-speech-providers-tests.runtime.mjs";
// @ts-expect-error Executable process runner intentionally has no declaration file.
import { runProviderCoreBoundedProcess } from "../../scripts/quality/provider-core/bounded-process.mjs";

afterEach(() => vi.useRealTimers());

class ControlledPlaywrightChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  complete(): void {
    this.exitCode = 0;
    this.stdout.end("selected-e2e:PASS\n");
    this.stderr.end();
    this.emit("close", 0, null);
  }

  kill(signal: NodeJS.Signals): boolean {
    this.signalCode = signal;
    this.emit("close", null, signal);
    return true;
  }
}

const gates = [
  { name: "Speech providers", run: runSpeechProvidersPhase },
  { name: "ProviderVerification", run: runProviderVerificationPhase },
];

describe.each(gates)("$name selected E2E phase", ({ run }) => {
  function execute(child: ControlledPlaywrightChild) {
    return run("e2e", {
      context: { environment: Object.freeze({}), repositoryRoot: process.cwd() },
    }, {
      phaseClock: Date.now,
      nodeCliInvocation: (packageName: string, binName: string, args: readonly string[]) => {
        expect({ packageName, binName, args }).toEqual({
          packageName: "@playwright/test",
          binName: "playwright",
          args: ["test", "tests/e2e/provider-settings.electron.spec.ts", "tests/e2e/quick-create.electron.spec.ts", "--workers=1"],
        });
        return { executable: process.execPath, args };
      },
      runWithNetworkAudit: async (executeProcess: (environment: Readonly<Record<string, string>>) => Promise<unknown>) => ({
        audit: { externalConnections: 0 },
        value: await executeProcess(Object.freeze({})),
      }),
      runBoundedProcess: (executable: string, args: readonly string[], options: Record<string, unknown>) =>
        runProviderCoreBoundedProcess(executable, args, { ...options, spawnProcess: () => child }),
    });
  }

  it("contains the six serial test allowances and process startup", async () => {
    vi.useFakeTimers();
    const child = new ControlledPlaywrightChild();
    // Quick Create: 360 + 240 + 360 + 120s; settings: 2 * 45s; startup: 30s.
    setTimeout(() => child.complete(), 1_200_000);
    const completed = execute(child).then(
      (result: unknown) => ({ result }),
      (error: unknown) => ({ error }),
    );
    await vi.advanceTimersByTimeAsync(1_200_000);
    expect(await completed).toMatchObject({ result: {
      externalConnections: 0,
      output: Buffer.from("selected-e2e:PASS\n"),
    } });
    expect(child.signalCode).toBeNull();
  });

  it("still terminates a selected process that exceeds the complete phase allowance", async () => {
    vi.useFakeTimers();
    const child = new ControlledPlaywrightChild();
    const rejected = expect(execute(child)).rejects.toThrow("child phase deadline exceeded");
    await vi.advanceTimersByTimeAsync(1_800_000);
    await rejected;
    expect(child.signalCode).toBe("SIGTERM");
  });
});
