import { fileURLToPath } from "node:url";

import { runM5APublicEntrypoint } from "./m5a/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runM5APublicEntrypoint({
      run: (runtime, context, args) => runtime.runM5ACanonical(
        runtime.parseCanonicalArgs(args),
        { executionContext: context },
      ),
      runtimeUrl: new URL("./run-m5a-canonical.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
