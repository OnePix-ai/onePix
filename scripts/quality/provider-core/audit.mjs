import { fileURLToPath } from "node:url";

import { runPROVIDER_COREPublicEntrypoint } from "./public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runPROVIDER_COREPublicEntrypoint({
      requireGitHubCli: process.argv.slice(2).includes("--trusted"),
      run: (runtime, context, args) => runtime.runPROVIDER_COREAudit({
        ...runtime.parsePROVIDER_COREAuditArgs(args),
        executionContext: context,
      }),
      runtimeUrl: new URL("./audit.runtime.mjs", import.meta.url),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
