import { fileURLToPath } from "node:url";

import { runM8Gate } from "./m8/check.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runM8Gate();
    if (result.local_status === "LOCAL_PASS" && result.phases.length === 12) {
      process.stdout.write("M8_GATE_LOCAL_PASS phases=12\n");
    } else {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
