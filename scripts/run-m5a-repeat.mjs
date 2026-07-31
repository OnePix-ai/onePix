import { fileURLToPath } from "node:url";

import { runM5APublicEntrypoint } from "./m5a/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runM5APublicEntrypoint({
      run: (runtime, context) => runtime.runM5ARepeatCli({
        repeatDependencies: { executionContext: context },
      }),
      runtimeUrl: new URL("./run-m5a-repeat.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
