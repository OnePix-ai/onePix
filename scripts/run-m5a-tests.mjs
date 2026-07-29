import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  resolveNodeCliInvocation,
  runWithM5ANetworkAudit,
} from "./m5a-network-guard.mjs";

export const M5A_TESTS = Object.freeze([
  "packages/model-ports/test/provider-contracts.test.ts",
  "packages/model-ports/test/generation.test.ts",
  "packages/model-ports/test/index.test.ts",
  "packages/provider-adapters/test/snapshot.test.ts",
  "packages/provider-adapters/test/failure.test.ts",
  "packages/provider-adapters/test/operation.test.ts",
  "packages/provider-adapters/test/semaphore.test.ts",
  "packages/provider-adapters/test/endpoint-policy.test.ts",
  "packages/provider-adapters/test/http-transport.test.ts",
  "packages/provider-adapters/test/registry.test.ts",
  "packages/provider-adapters/test/openai-compatible-text.test.ts",
  "packages/persistence/test/provider-snapshot-store.test.ts",
  "packages/testing/test/provider-fixture.test.ts",
  "packages/contracts/test/utility.test.ts",
  "packages/contracts/test/ipc.test.ts",
  "packages/pipelines/test/standard-definition.test.ts",
  "packages/pipelines/test/standard-post-production.test.ts",
  "apps/desktop/test/provider-credential-service.test.ts",
  "apps/desktop/test/provider-settings-service.test.ts",
  "apps/desktop/test/provider-settings-migration.test.ts",
  "apps/desktop/test/settings-service.test.ts",
  "apps/desktop/test/provider-credential-bridge.test.ts",
  "apps/desktop/test/electron-utility-child.test.ts",
  "apps/desktop/test/utility-supervisor.test.ts",
  "apps/desktop/test/utility-runtime.test.ts",
  "apps/desktop/test/utility-provider-host.test.ts",
  "apps/desktop/test/provider-utility-client.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "apps/desktop/test/standard-services-adversarial.test.ts",
  "apps/desktop/test/provider-configuration-coordinator.test.ts",
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "tests/contract/m5a-boundaries.contract.test.ts",
  "tests/contract/provider-http.contract.test.ts",
  "tests/contract/ipc.contract.test.ts",
]);

export async function runM5ATests(dependencies = {}) {
  const invocation = dependencies.nodeCliInvocation?.(
    "vitest",
    "vitest",
    ["run", ...M5A_TESTS],
  ) ?? resolveNodeCliInvocation(
    "vitest",
    "vitest",
    ["run", ...M5A_TESTS],
    dependencies,
  );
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
  console.log(`M5A loopback connections: ${audit.loopbackConnections}`);
  console.log("M5A external connections: 0");
  console.log(`M5A guard ready processes: ${audit.readyProcesses}`);
  return exitCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runM5ATests();
}
