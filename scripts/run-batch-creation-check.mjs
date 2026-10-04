import { fileURLToPath } from "node:url";

import { runBatchCreationCheck } from "./quality/batch-creation/check.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runBatchCreationCheck();
    if (result.local_status === "LOCAL_PASS" && result.phases.length === 7) {
      console.log("BATCH_CREATION_CHECK_LOCAL_PASS phases=7");
    } else {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
