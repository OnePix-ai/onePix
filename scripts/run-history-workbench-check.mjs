import { fileURLToPath } from "node:url";

import { runHistoryWorkbenchCheck } from "./quality/history-workbench/check.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runHistoryWorkbenchCheck();
    console.log(
      `HISTORY_WORKBENCH_CHECK_${result.local_status} phases=${String(result.phases.length)}`,
    );
    process.exitCode = result.local_status === "LOCAL_PASS" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
