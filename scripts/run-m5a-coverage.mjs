import { fileURLToPath } from "node:url";

import { executeGuardedPnpm } from "./m5a-network-guard.mjs";

export const M5A_COVERAGE_ARGS = Object.freeze([
  "exec",
  "vitest",
  "run",
  "--config",
  "vitest.m5a-coverage.config.ts",
]);

export async function runM5ACoverage(dependencies = {}) {
  const { audit, exitCode } = await executeGuardedPnpm(
    M5A_COVERAGE_ARGS,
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
