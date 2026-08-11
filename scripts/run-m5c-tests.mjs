import { fileURLToPath } from "node:url";

import { runPROVIDER_COREPublicEntrypoint } from "./quality/provider-core/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runPROVIDER_COREPublicEntrypoint({
      run: (runtime, context) => runtime.runM5CTests({ executionContext: context }),
      runtimeUrl: new URL("./run-m5c-tests.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
