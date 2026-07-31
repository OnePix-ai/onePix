import { fileURLToPath } from "node:url";

import { runM5APublicEntrypoint } from "./m5a/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runM5APublicEntrypoint({
      requireGitHubCli: process.argv.slice(2).includes("--trusted"),
      run: (runtime, context, args) => runtime.runM5AAudit({
        ...runtime.parseM5AAuditArgs(args),
        executionContext: context,
      }),
      runtimeUrl: new URL("./m5a-audit.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
