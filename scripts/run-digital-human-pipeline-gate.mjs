import { fileURLToPath } from "node:url";

import { runDigitalHumanPipelineGate } from "./quality/digital-human-pipeline/gate.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runDigitalHumanPipelineGate();
    console.log(`DIGITAL_HUMAN_PIPELINE_GATE_${result.local_status} phases=${String(result.phases.length)}`);
    process.exitCode = result.local_status === "LOCAL_PASS" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
