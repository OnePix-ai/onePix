import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  resolvePnpmInvocation,
  runWithStandardPipelineNetworkAudit,
} from "./quality/standard-pipeline/process.mjs";

export const STANDARD_PIPELINE_TESTS = Object.freeze([
  "packages/application/test/capability.test.ts",
  "packages/application/test/standard-contracts.test.ts",
  "packages/application/test/batch-create.test.ts",
  "packages/model-ports/test/generation.test.ts",
  "packages/pipelines/test/pipeline-recovery.test.ts",
  "packages/pipelines/test/standard-context.test.ts",
  "packages/pipelines/test/standard-planning-stages.test.ts",
  "packages/pipelines/test/standard-scheduler.test.ts",
  "packages/pipelines/test/standard-produce-assets.test.ts",
  "packages/pipelines/test/standard-post-production.test.ts",
  "packages/pipelines/test/standard-definition.test.ts",
  "packages/media/test/planning.test.ts",
  "packages/media/test/media-executor.test.ts",
  "packages/persistence/test/task-resource-store.test.ts",
  "packages/contracts/test/ipc.test.ts",
  "apps/desktop/test/template-render-service.test.ts",
  "apps/desktop/test/frame-render-service.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "apps/desktop/test/playback-protocol.test.ts",
  "apps/desktop/test/resource-import-service.test.ts",
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "apps/desktop/test/renderer-app.test.tsx",
  "tests/contract/standard-pipeline-golden.contract.test.ts",
  "tests/contract/standard-pipeline-boundaries.contract.test.ts",
  "tests/contract/standard-pipeline-network-denial.contract.test.ts",
  "tests/integration/standard-media.test.ts",
]);

function execute(executable, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, options);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null) {
        reject(new Error(`Standard pipeline test runner terminated by ${signal}`));
        return;
      }
      resolve(code ?? 1);
    });
  });
}

export async function runStandardPipelineTests(dependencies = {}) {
  const commandArgs = ["exec", "vitest", "run", ...STANDARD_PIPELINE_TESTS];
  const invocation = dependencies.pnpmInvocation?.(commandArgs) ??
    resolvePnpmInvocation(commandArgs, dependencies);
  const { audit, value: exitCode } = await runWithStandardPipelineNetworkAudit(
    (env) =>
      dependencies.execute?.(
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
  process.exitCode = await runStandardPipelineTests();
}
