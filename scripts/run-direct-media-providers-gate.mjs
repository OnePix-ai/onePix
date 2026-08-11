import { fileURLToPath } from "node:url";

import { runDirectMediaProvidersGate } from "./run-direct-media-providers-tests.runtime.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runDirectMediaProvidersGate();
    process.exitCode = result.local_status === "LOCAL_PASS" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
