import { fileURLToPath } from "node:url";

import { runM5APublicEntrypoint } from "./m5a/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runM5APublicEntrypoint({
      run: async (runtime, context) => {
        const result = await runtime.runM5BGate({ executionContext: context });
        return result.local_status === "LOCAL_PASS" ? 0 : 1;
      },
      runtimeUrl: new URL("./run-m5b-tests.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
