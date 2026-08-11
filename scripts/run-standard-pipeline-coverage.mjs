import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  resolvePnpmInvocation,
  runWithStandardPipelineNetworkAudit,
} from "./quality/standard-pipeline/process.mjs";

export const STANDARD_PIPELINE_COVERAGE_ARGS = Object.freeze([
  "exec",
  "vitest",
  "run",
  "--config",
  "vitest.standard-pipeline.coverage.config.ts",
]);

function execute(executable, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, options);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null) {
        reject(new Error(`Standard pipeline coverage runner terminated by ${signal}`));
        return;
      }
      resolve(code ?? 1);
    });
  });
}

export async function runStandardPipelineCoverage(dependencies = {}) {
  const invocation = dependencies.pnpmInvocation?.(STANDARD_PIPELINE_COVERAGE_ARGS) ??
    resolvePnpmInvocation(STANDARD_PIPELINE_COVERAGE_ARGS, dependencies);
  const { audit, value: exitCode } = await runWithStandardPipelineNetworkAudit(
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
  console.log("Standard pipeline external I/O audit: 0");
  console.log(`Standard pipeline network denial ready processes: ${audit.readyProcesses}`);
  return exitCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runStandardPipelineCoverage();
}
