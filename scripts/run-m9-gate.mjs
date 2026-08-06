import { fileURLToPath } from "node:url";

import { runM9Gate } from "./m9/check.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runM9Gate();
    if (result.local_status === "LOCAL_PASS") {
      process.stdout.write(`M9_GATE_LOCAL_PASS phases=${result.phases.length}\n`);
    } else {
      const failed = result.phases.filter((p) => p.exitCode !== 0);
      process.stderr.write(`M9 gate failed: ${failed.map((p) => p.command).join(", ")}\n`);
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
