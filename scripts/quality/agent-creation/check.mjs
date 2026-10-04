import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const AGENT_CREATION_GATE_COMMANDS = Object.freeze([
  "pnpm typecheck",
  "pnpm test:deterministic-core",
  "pnpm release-hardening:gate",
  "pnpm agent-skills:check",
  "pnpm agent-creation:evaluate",
  "pnpm agent-creation:scan",
  "pnpm exec playwright test tests/e2e/agent-planning.electron.spec.ts",
  "pnpm package:current && node scripts/quality/agent-creation/package-evidence.mjs",
  "pnpm supply-chain:check && node scripts/quality/agent-creation/supply-chain-evidence.mjs",
  "node scripts/quality/agent-creation/audit.mjs",
]);

export async function runAgentCreationGate(options = {}) {
  const run = options.run ?? (async (command) => {
    const { exec } = await import("node:child_process");
    return new Promise((resolveResult) => {
      const child = exec(command, { cwd: options.repositoryRoot ?? process.cwd() });
      child.on("exit", (code) => resolveResult(code ?? 1));
    });
  });
  const results = [];
  for (const command of AGENT_CREATION_GATE_COMMANDS) {
    const exitCode = await run(command);
    results.push({ command, exitCode });
    if (exitCode !== 0) {
      return Object.freeze({
        local_status: "LOCAL_FAIL",
        phases: results,
        schema_version: 1,
      });
    }
  }
  return Object.freeze({
    local_status: "LOCAL_PASS",
    phases: results,
    schema_version: 1,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runAgentCreationGate();
    if (result.local_status === "LOCAL_PASS" && result.phases.length === AGENT_CREATION_GATE_COMMANDS.length) {
      process.stdout.write(`AGENT_CREATION_GATE_LOCAL_PASS phases=${result.phases.length}\n`);
    } else {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
