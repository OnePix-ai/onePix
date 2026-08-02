import { fileURLToPath } from "node:url";

import { runM5CGate } from "./run-m5c-tests.runtime.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runM5CGate();
    process.exitCode = result.local_status === "LOCAL_PASS" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
