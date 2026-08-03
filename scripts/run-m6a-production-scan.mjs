import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { scanM5EProductionSources } from "./run-m5e-tests.runtime.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const status = await scanM5EProductionSources(resolve(import.meta.dirname, ".."));
    if (status !== "pass") throw new Error("M6A production scan failed");
    console.log("M6A_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
