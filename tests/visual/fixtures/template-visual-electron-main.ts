import { runNativeVisualFixture } from "./native-visual-fixture.js";
import { runFullPipelineFixture } from "./full-pipeline-runtime.js";
import { fullPipelineVisualTimeouts } from "../../support/full-pipeline-visual-timeouts.js";

const fullRun = process.env.ONEPIX_FULL_PIPELINE_FIXTURE === "1"
  && process.env.ONEPIX_FULL_PIPELINE_FIX1 !== "1"
  && process.env.ONEPIX_PACKAGED_STYLE_PAIR !== "1";
runNativeVisualFixture(runFullPipelineFixture, fullRun ? fullPipelineVisualTimeouts.fixtureWatchdogMs : undefined);
