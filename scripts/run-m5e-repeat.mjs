import { fileURLToPath } from "node:url";

import { runM5APublicEntrypoint } from "./m5a/public-entrypoint.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const attempts = await runM5APublicEntrypoint({
      run: (runtime, context) => runtime.runM5ERepeat({
        executionContext: context,
      }),
      runtimeUrl: new URL("./run-m5e-tests.runtime.mjs", import.meta.url),
    });
    const assertions = attempts.reduce(
      (total, attempt) => total + attempt.tests.length,
      0,
    );
    const externalConnections = attempts.reduce(
      (total, attempt) => total + attempt.externalConnections,
      0,
    );
    const paidOperations = attempts.reduce(
      (total, attempt) => total + attempt.paidOperations,
      0,
    );
    if (
      attempts.length !== 20 ||
      assertions !== 220 ||
      externalConnections !== 0 ||
      paidOperations !== 0
    ) throw new Error("M5E repeat aggregate is invalid");
    console.log(JSON.stringify({
      assertions,
      attempts: attempts.length,
      external_connections: externalConnections,
      paid_operations: paidOperations,
      status: "PASS",
    }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
