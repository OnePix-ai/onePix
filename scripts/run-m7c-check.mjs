import { fileURLToPath } from "node:url";

import { runM7CCheck } from "./m7c/check.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runM7CCheck();
    if (result.local_status === "LOCAL_PASS" && result.phases.length === 7) {
      console.log("M7C_CHECK_LOCAL_PASS phases=7");
    } else {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
