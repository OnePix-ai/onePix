import { fileURLToPath } from "node:url";

import { runActionTransferPipelineGate } from "./quality/action-transfer-pipeline/gate.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runActionTransferPipelineGate();
    console.log(`ACTION_TRANSFER_PIPELINE_GATE_${result.local_status} phases=${String(result.phases.length)}`);
    process.exitCode = result.local_status === "LOCAL_PASS" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
