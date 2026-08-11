import { fileURLToPath } from "node:url";

import { runImageToVideoPipelineGate } from "./quality/image-to-video-pipeline/gate.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runImageToVideoPipelineGate();
    console.log(`IMAGE_TO_VIDEO_PIPELINE_GATE_${result.local_status} phases=${String(result.phases.length)}`);
    process.exitCode = result.local_status === "LOCAL_PASS" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
