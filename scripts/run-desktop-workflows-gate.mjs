import { fileURLToPath } from "node:url";

import { runDesktopWorkflowsGate } from "./quality/desktop-workflows/check.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runDesktopWorkflowsGate();
    if (result.local_status === "LOCAL_PASS" && result.phases.length === 10) {
      console.log("DESKTOP_WORKFLOWS_GATE_LOCAL_PASS phases=10");
    } else {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
