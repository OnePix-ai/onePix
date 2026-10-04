import { fileURLToPath } from "node:url";

import { runProviderCorePublicEntrypoint } from "./quality/provider-core/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const runtimeUrl = new URL("./run-provider-verification-tests.runtime.mjs", import.meta.url);
    const checkRuntime = await import(
      new URL("./run-provider-verification-check.runtime.mjs", import.meta.url)
    );
    const checkPreflight = await checkRuntime.runProviderVerificationCheckPreflight();
    const result = await runProviderCorePublicEntrypoint({
      run: (runtime, context) => runtime.runProviderVerificationGate({
        checkPreflight,
        executionContext: context,
      }),
      runtimeUrl,
    });
    process.exitCode = result.local_status === "LOCAL_PASS" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
