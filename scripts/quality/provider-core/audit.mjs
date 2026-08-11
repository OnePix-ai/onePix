import { fileURLToPath } from "node:url";

import { runProviderCorePublicEntrypoint } from "./public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runProviderCorePublicEntrypoint({
      requireGitHubCli: process.argv.slice(2).includes("--trusted"),
      run: (runtime, context, args) => runtime.runProviderCoreAudit({
        ...runtime.parseProviderCoreAuditArgs(args),
        executionContext: context,
      }),
      runtimeUrl: new URL("./audit.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
