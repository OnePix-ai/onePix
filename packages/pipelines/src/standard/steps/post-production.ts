import type { JsonObject, PipelineStepRuntime } from "@onepix/application";
import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import type { StandardServices } from "../services.js";
import { standardAuthoredWork } from "../authored-work.js";
import { cancellationError, isCancellation } from "../../cancellation.js";
import { parseStandardProducedContext, parseStandardPostProducedContext } from "./state.js";
const failure = Object.freeze({ code: "WORKFLOW_FAILED" as const, message: "Standard post-production failed", retryable: false });
export async function postProduction(value: StandardContextV1, services: StandardServices, signal: AbortSignal, runtime: PipelineStepRuntime): Promise<StandardContextV1> {
  try {
    const produced = parseStandardProducedContext(value, runtime, failure);
    if (!services.composition) throw Error("Standard requires original-owner common composition service");
    const timing = await services.composition.resolveFinalTiming?.({ task_id: produced.task_id, pipeline_id: "standard", context: produced as unknown as JsonObject }, signal);
    const context = standardContextSchema.parse({ ...produced, ...(timing ? { final_timing: timing } : {}) });
    const document = standardAuthoredWork(context);
    const final = await services.composition.compose({ task_id: context.task_id, pipeline_id: "standard", context, document }, signal);
    await runtime.emitProgress(1);
    return parseStandardPostProducedContext(standardContextSchema.parse({ ...context, final_probe: final.probe, final_video: final.artifact,
      composition: {...(final.thumbnail?{thumbnail:final.thumbnail}:{}),...(final.style_effects?{style_effects:final.style_effects}:{}), document, owner_id: final.owner_id, receipt_ref: final.receipt_ref, work_ref: final.work_ref },
      inventory: [...context.inventory, { artifact: final.artifact, frame_index: null, operation: "final", path: final.path, size_bytes: final.size }], progress: { completed_work: 1, total_work: 1 },
    }), runtime, failure);
  } catch (error) { if (isCancellation(error, signal)) throw cancellationError(); throw failure; }
}
