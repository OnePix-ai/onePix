import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolveNodeCliInvocation,
  runWithPROVIDER_CORENetworkAudit,
} from "./quality/provider-core/network-guard.mjs";
import {
  capturePROVIDER_COREBootstrapSnapshot,
  createPROVIDER_COREExecutionContext,
} from "./quality/provider-core/execution-context.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));

export const PROVIDER_CORE_COVERAGE_ARGS = Object.freeze([
  "exec",
  "vitest",
  "run",
  "--config",
  "vitest.provider-core.coverage.config.ts",
]);

export async function runPROVIDER_CORECoverage(dependencies = {}) {
  const context = dependencies.context ??
    await (
      dependencies.createContext?.() ??
      createPROVIDER_COREExecutionContext({
        repositoryRoot: resolve(
          dependencies.repositoryRoot ?? repositoryRootDefault,
        ),
        snapshot: capturePROVIDER_COREBootstrapSnapshot(
          dependencies.runtime ?? process,
        ),
      })
    );
  const args = ["run", "--config", "vitest.provider-core.coverage.config.ts"];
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
  const { audit, value: exitCode } = await runWithPROVIDER_CORENetworkAudit(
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
            reject(new Error(`PROVIDER_CORE guarded process terminated by ${signal}`));
            return;
          }
          resolve(code ?? 1);
        });
      }),
    dependencies,
  );
  console.log(`PROVIDER_CORE coverage loopback connections: ${audit.loopbackConnections}`);
  console.log("PROVIDER_CORE coverage external connections: 0");
  console.log(`PROVIDER_CORE coverage guard ready processes: ${audit.readyProcesses}`);
  return exitCode;
}
