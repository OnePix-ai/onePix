import { fileURLToPath } from "node:url";

import { runPROVIDER_COREPublicEntrypoint } from "./quality/provider-core/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runPROVIDER_COREPublicEntrypoint({
      run: (runtime, context) => runtime.runPROVIDER_CORERepeatCli({
        repeatDependencies: { executionContext: context },
      }),
      runtimeUrl: new URL("./run-provider-core-repeat.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
