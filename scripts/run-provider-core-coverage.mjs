import { fileURLToPath } from "node:url";

import { runProviderCorePublicEntrypoint } from "./quality/provider-core/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runProviderCorePublicEntrypoint({
    run: (runtime, context) => runtime.runProviderCoreCoverage({
      context,
      env: context.environment,
    }),
    runtimeUrl: new URL("./run-provider-core-coverage.runtime.mjs", import.meta.url),
  });
}
