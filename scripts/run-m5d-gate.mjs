import { fileURLToPath } from "node:url";

import { runPROVIDER_COREPublicEntrypoint } from "./quality/provider-core/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const runtimeUrl = new URL("./run-m5d-tests.runtime.mjs", import.meta.url);
    const checkRuntime = await import(
      new URL("./run-m5d-check.runtime.mjs", import.meta.url)
    );
    const checkPreflight = await checkRuntime.runM5DCheckPreflight();
    const result = await runPROVIDER_COREPublicEntrypoint({
      run: (runtime, context) => runtime.runM5DGate({
        checkPreflight,
        executionContext: context,
      }),
      runtimeUrl,
    });
    process.exitCode = result.local_status === "LOCAL_PASS" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
