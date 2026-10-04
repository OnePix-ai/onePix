import { fileURLToPath } from "node:url";

import { runProviderCorePublicEntrypoint } from "./quality/provider-core/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runProviderCorePublicEntrypoint({
      run: (runtime, context, args) => runtime.runProviderCoreCanonical(
        runtime.parseCanonicalArgs(args),
        { executionContext: context },
      ),
      runtimeUrl: new URL("./run-provider-core-canonical.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
