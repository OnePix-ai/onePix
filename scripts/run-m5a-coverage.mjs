import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolveNodeCliInvocation,
  runWithM5ANetworkAudit,
} from "./m5a-network-guard.mjs";
import {
  captureM5ABootstrapSnapshot,
  createM5AExecutionContext,
} from "./m5a/execution-context.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));

export const M5A_COVERAGE_ARGS = Object.freeze([
  "exec",
  "vitest",
  "run",
  "--config",
  "vitest.m5a-coverage.config.ts",
]);

export async function runM5ACoverage(dependencies = {}) {
  const context = dependencies.context ??
    await (
      dependencies.createContext?.() ??
      createM5AExecutionContext({
        repositoryRoot: resolve(
          dependencies.repositoryRoot ?? repositoryRootDefault,
        ),
        snapshot: captureM5ABootstrapSnapshot(
          dependencies.runtime ?? process,
        ),
      })
    );
  const args = ["run", "--config", "vitest.m5a-coverage.config.ts"];
  const invocation = dependencies.nodeCliInvocation?.(
    "vitest",
    "vitest",
    args,
    context,
  ) ?? resolveNodeCliInvocation("vitest", "vitest", args, {
    ...dependencies,
    execPath: context.nodeExecutable,
    repositoryRoot: context.repositoryRoot,
  });
  const { audit, value: exitCode } = await runWithM5ANetworkAudit(
    (env) =>
      dependencies.execute?.(
        invocation.executable,
        invocation.args,
        { env, shell: false, stdio: "inherit" },
      ) ?? new Promise((resolve, reject) => {
        const child = spawn(invocation.executable, invocation.args, {
          env,
          shell: false,
          stdio: "inherit",
        });
        child.once("error", reject);
        child.once("exit", (code, signal) => {
          if (signal !== null) {
            reject(new Error(`M5A guarded process terminated by ${signal}`));
            return;
          }
          resolve(code ?? 1);
        });
      }),
    dependencies,
  );
  console.log(`M5A coverage loopback connections: ${audit.loopbackConnections}`);
  console.log("M5A coverage external connections: 0");
  console.log(`M5A coverage guard ready processes: ${audit.readyProcesses}`);
  return exitCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runM5ACoverage();
}
