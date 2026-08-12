import { fileURLToPath } from "node:url";

import { runAgentCreationGate } from "./quality/agent-creation/check.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runAgentCreationGate();
    if (result.local_status === "LOCAL_PASS") {
      process.stdout.write(`AGENT_CREATION_GATE_LOCAL_PASS phases=${result.phases.length}\n`);
    } else {
      const failed = result.phases.filter((p) => p.exitCode !== 0);
      process.stderr.write(`Agent-creation gate failed: ${failed.map((p) => p.command).join(", ")}\n`);
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
