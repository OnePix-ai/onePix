import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  resolvePnpmInvocation,
  runWithM4NetworkAudit,
} from "./m4-process.mjs";

export const M4_COVERAGE_ARGS = Object.freeze([
  "exec",
  "vitest",
  "run",
  "--config",
  "vitest.m4-coverage.config.ts",
]);

function execute(executable, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, options);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null) {
        reject(new Error(`M4 coverage runner terminated by ${signal}`));
        return;
      }
      resolve(code ?? 1);
    });
  });
}

export async function runM4Coverage(dependencies = {}) {
  const invocation = dependencies.pnpmInvocation?.(M4_COVERAGE_ARGS) ??
    resolvePnpmInvocation(M4_COVERAGE_ARGS, dependencies);
  const { audit, value: exitCode } = await runWithM4NetworkAudit(
    (env) => dependencies.execute?.(
      invocation.executable,
      invocation.args,
      { env, shell: false, stdio: "inherit" },
    ) ?? execute(
      invocation.executable,
      invocation.args,
      { env, shell: false, stdio: "inherit" },
    ),
    dependencies,
  );
  console.log("M4 external I/O audit: 0");
  console.log(`M4 network denial ready processes: ${audit.readyProcesses}`);
  return exitCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runM4Coverage();
}
