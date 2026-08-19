import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolveNodeCliInvocation,
  runWithProviderCoreNetworkAudit,
} from "./quality/provider-core/network-guard.mjs";
import {
  captureProviderCoreBootstrapSnapshot,
  createProviderCoreExecutionContext,
} from "./quality/provider-core/execution-context.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));

export const PROVIDER_CORE_TESTS = Object.freeze([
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
  "packages/provider-adapters/test/llm-binding-catalog.test.ts",
  "packages/provider-adapters/test/llm-fixed-bearer-providers.test.ts",
  "packages/provider-adapters/test/llm-special-policy-providers.test.ts",
  "packages/provider-adapters/test/llm-local-proxy-providers.test.ts",
  "packages/provider-adapters/test/tts-binding-catalog.test.ts",
  "packages/provider-adapters/test/tts-request-codecs.test.ts",
  "packages/provider-adapters/test/tts-response-codecs.test.ts",
  "packages/provider-adapters/test/speech-http-transport.test.ts",
  "packages/provider-adapters/test/direct-tts-adapter.test.ts",
  "packages/provider-adapters/test/direct-tts-provider-matrix.test.ts",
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
  "apps/desktop/test/utility-direct-speech-finalizer.test.ts",
  "apps/desktop/test/utility-provider-host.test.ts",
  "apps/desktop/test/provider-utility-client.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "apps/desktop/test/standard-services-adversarial.test.ts",
  "apps/desktop/test/provider-configuration-coordinator.test.ts",
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "tests/contract/provider-core-boundaries.contract.test.ts",
  "tests/contract/provider-http.contract.test.ts",
  "tests/contract/llm-provider-matrix.test.ts",
  "tests/contract/direct-tts-provider-matrix.test.ts",
  "tests/contract/ipc.contract.test.ts",
]);

export async function runProviderCoreTests(dependencies = {}) {
  const context = dependencies.context ??
    await (
      dependencies.createContext?.() ??
      createProviderCoreExecutionContext({
        repositoryRoot: resolve(
          dependencies.repositoryRoot ?? repositoryRootDefault,
        ),
        snapshot: captureProviderCoreBootstrapSnapshot(
          dependencies.runtime ?? process,
        ),
      })
    );
  const invocation = dependencies.nodeCliInvocation?.(
    "vitest",
    "vitest",
    ["run", ...PROVIDER_CORE_TESTS],
    context,
  ) ?? resolveNodeCliInvocation(
    "vitest",
    "vitest",
    ["run", ...PROVIDER_CORE_TESTS],
    {
      ...dependencies,
      execPath: context.nodeExecutable,
      repositoryRoot: context.repositoryRoot,
    },
  );
  const { audit, value: exitCode } = await runWithProviderCoreNetworkAudit(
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
  console.log(`PROVIDER_CORE loopback connections: ${audit.loopbackConnections}`);
  console.log("PROVIDER_CORE external connections: 0");
  console.log(`PROVIDER_CORE guard ready processes: ${audit.readyProcesses}`);
  return exitCode;
}
