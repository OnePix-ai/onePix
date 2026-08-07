import { fileURLToPath } from "node:url";

import { runM5APublicEntrypoint } from "./m5a/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runM5APublicEntrypoint({
    run: (runtime, context) => runtime.runM5ACoverage({
      context,
      env: context.environment,
    }),
    runtimeUrl: new URL("./run-m5a-coverage.runtime.mjs", import.meta.url),
  });
}
