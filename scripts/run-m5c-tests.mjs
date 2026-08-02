import { fileURLToPath } from "node:url";

import { runM5APublicEntrypoint } from "./m5a/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runM5APublicEntrypoint({
      run: (runtime, context) => runtime.runM5CTests({ executionContext: context }),
      runtimeUrl: new URL("./run-m5c-tests.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
