import { fileURLToPath } from "node:url";

import { runM7AGate } from "./m7a/gate.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runM7AGate();
    console.log(`M7A_GATE_${result.local_status} phases=${String(result.phases.length)}`);
    process.exitCode = result.local_status === "LOCAL_PASS" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
