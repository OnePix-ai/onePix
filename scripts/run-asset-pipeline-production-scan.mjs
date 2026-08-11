import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { scanProviderVerificationProductionSources } from "./run-provider-verification-tests.runtime.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const status = await scanProviderVerificationProductionSources(resolve(import.meta.dirname, ".."));
    if (status !== "pass") throw new Error("Asset pipeline production scan failed");
    console.log("ASSET_PIPELINE_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
