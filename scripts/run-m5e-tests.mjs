import { fileURLToPath } from "node:url";

import { runPROVIDER_COREPublicEntrypoint } from "./quality/provider-core/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const runtimeUrl = new URL("./run-m5e-tests.runtime.mjs", import.meta.url);
    const checkRuntime = await import(
      new URL("./run-m5e-check.runtime.mjs", import.meta.url)
    );
    const checkPreflight = await checkRuntime.runM5ECheckPreflight();
    process.exitCode = await runPROVIDER_COREPublicEntrypoint({
      run: (runtime, context) => runtime.runM5ETests({
        checkPreflight,
        executionContext: context,
      }),
      runtimeUrl,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
