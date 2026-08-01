import { join } from "node:path";

import {
  captureM5BRunnerSnapshot,
  createM5BRunnerContext,
  requireCleanM5BSnapshot,
  runM5BNodeCli,
} from "./m5b/runner.mjs";
import { runM5BAudit } from "./m5b-audit.runtime.mjs";
import { runM5BCoverage } from "./run-m5b-coverage.runtime.mjs";
import { runM5BRepeat } from "./run-m5b-repeat.runtime.mjs";

export const M5B_TESTS = Object.freeze([
  "packages/model-ports/test/provider-contracts.test.ts",
  "packages/provider-adapters/test/workflow-bundle.test.ts",
  "packages/provider-adapters/test/workflow-runtime.test.ts",
  "packages/provider-adapters/test/comfyui-workflow.test.ts",
  "packages/provider-adapters/test/runninghub-workflow.test.ts",
  "packages/provider-adapters/test/runninghub-policy.test.ts",
  "packages/provider-adapters/test/registry.test.ts",
  "packages/testing/test/provider-fixture.test.ts",
  "apps/desktop/test/workflow-catalog-filesystem.test.ts",
  "apps/desktop/test/provider-workflow-host.test.ts",
  "apps/desktop/test/provider-settings-service.test.ts",
  "apps/desktop/test/provider-configuration-coordinator.test.ts",
  "apps/desktop/test/utility-provider-host.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "apps/desktop/test/renderer-app.test.tsx",
  "tests/contract/m5b-boundaries.contract.test.ts",
  "tests/contract/m5b-package.contract.test.ts",
  "tests/contract/m5b-audit.test.ts",
  "tests/smoke/workflow-providers.smoke.spec.ts",
]);

export async function verifyM5BWorkflowArtifacts(repositoryRoot) {
  await import("./register-typescript-relative-loader.mjs");
  const [{ verifyCommittedImport }, { verifyCompiledWorkflows }] = await Promise.all([
    import("./import-workflows.mjs"),
    import("./compile-workflows.mjs"),
  ]);
  const workflowsRoot = join(repositoryRoot, "resources", "workflows");
  const sourceEntries = await verifyCommittedImport({
    inventoryPath: join(
      repositoryRoot,
      "reference",
      "python",
      "tests",
      "fixtures",
      "workflows",
      "expected-inventory.json",
    ),
    sourceRoot: join(workflowsRoot, "source"),
    workflowsRoot,
  });
  const catalogEntries = await verifyCompiledWorkflows({ repositoryRoot });
  return Object.freeze({
    catalogEntries: catalogEntries.length,
    sourceEntries: sourceEntries.length,
  });
}

export async function runM5BTests(dependencies = {}) {
  const context = await createM5BRunnerContext(dependencies);
  const initial = requireCleanM5BSnapshot(
    await captureM5BRunnerSnapshot(context, dependencies),
  );
  await (dependencies.verifyWorkflows ?? verifyM5BWorkflowArtifacts)(
    context.repositoryRoot,
  );
  await runM5BNodeCli(context, "vitest", "vitest", ["run", ...M5B_TESTS], {
    ...dependencies,
    phase: "test",
  });
  await (dependencies.runCoverage ?? runM5BCoverage)({
    ...dependencies,
    executionContext: context,
  });
  await (dependencies.runRepeat ?? runM5BRepeat)({
    ...dependencies,
    executionContext: context,
  });
  await runM5BNodeCli(
    context,
    "@playwright/test",
    "playwright",
    ["test", "tests/e2e/provider-settings.electron.spec.ts"],
    { ...dependencies, phase: "e2e" },
  );
  requireCleanM5BSnapshot(
    await captureM5BRunnerSnapshot(context, dependencies),
    initial,
  );
  const audit = await (dependencies.runAudit ?? runM5BAudit)({
    ...dependencies,
    executionContext: context,
  });
  return audit.local_status === "LOCAL_PASS" ? 0 : 1;
}
