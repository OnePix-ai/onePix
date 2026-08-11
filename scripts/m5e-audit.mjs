import { fileURLToPath } from "node:url";

import { runPROVIDER_COREPublicEntrypoint } from "./quality/provider-core/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runPROVIDER_COREPublicEntrypoint({
      requireGitHubCli: process.argv.slice(2).includes("--trusted"),
      run: (runtime, context, args) => runtime.runM5EAudit({
        ...runtime.parseM5EAuditArgs(args),
        executionContext: context,
      }),
      runtimeUrl: new URL("./m5e-audit.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
