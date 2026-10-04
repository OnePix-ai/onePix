import { fileURLToPath } from "node:url";

import { runProviderCorePublicEntrypoint } from "../provider-core/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runProviderCorePublicEntrypoint({
      requireGitHubCli: process.argv.slice(2).includes("--trusted"),
      run: (runtime, context, args) => runtime.runProviderVerificationAudit({
        ...runtime.parseProviderVerificationAuditArgs(args),
        executionContext: context,
      }),
      runtimeUrl: new URL("./audit.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
