import { fileURLToPath } from "node:url";

import { runPROVIDER_COREPublicEntrypoint } from "./quality/provider-core/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runPROVIDER_COREPublicEntrypoint({
    run: (runtime, context) => runtime.runPROVIDER_CORECoverage({
      context,
      env: context.environment,
    }),
    runtimeUrl: new URL("./run-provider-core-coverage.runtime.mjs", import.meta.url),
  });
}
