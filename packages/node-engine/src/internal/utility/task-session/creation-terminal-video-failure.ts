import { createHash } from "node:crypto";
import type { CreationAdmissionV2 } from "@onepix/agent-contracts";
import { observeCreationVideoRateLimit } from "./creation-provider-local-unsent.js";
import { observeCreationMediaResult } from "./creation-provider-accounting.js";
import type {DesktopCreationEntryDependencies} from "./creation-entry.js";
import { canonicalCreationValue, type CapabilitySelection, type CreationStateV2 } from "@onepix/application";
import type { PipelineCheckpointV1, TaskEventRecordV1, TaskRunV1 } from "@onepix/domain";
import { safeVideoProviderRejection } from "../provider/dashscope-video-failure.js";
import { readDirectMediaSafeFailure } from "../provider/direct-media-observations.js";

/** Join the verified poll failure to its terminal Standard production stage. */
export function isTerminalDashScopeVideoFailure(
  run: TaskRunV1,
  records: readonly TaskEventRecordV1[],
  selection: Pick<CapabilitySelection, "provider_id" | "model_id">,
): boolean {
  if (run.status !== "failed" || run.error?.code !== "PROVIDER_REJECTED" || run.error.retryable) return false;
  const adapter = selection.provider_id === "dashscope" ? "dashscope-media" :
    selection.provider_id === "aliyun-token-plan" ? "aliyun-token-plan" : undefined;
  if (!adapter) return false;
  const rejection = safeVideoProviderRejection(run.error);
  if (!rejection || rejection.http_status !== undefined) return false;
  const owned = records.filter(record => record.task_id === run.task_id);
  const terminal = owned.findLast(record => record.kind === "pipeline");
  const stage = owned.findLast(record => record.kind === "pipeline" &&
    (record.event.type === "stage.started" || record.event.type === "stage.completed"));
  if (terminal?.kind !== "pipeline" || terminal.event.type !== "pipeline.failed" ||
      canonicalCreationValue(terminal.event.error) !== canonicalCreationValue(run.error) ||
      stage?.kind !== "pipeline" || stage.event.type !== "stage.started" || stage.event.stage !== "produce_assets") return false;
  const receipts = owned.filter(record => record.journal_sequence > stage.journal_sequence &&
    record.journal_sequence < terminal.journal_sequence &&
    record.kind === "trace" && record.event.name === "direct-media.safe-failure");
  const receipt = receipts.length === 1 ? readDirectMediaSafeFailure(receipts[0]!, run.task_id) : undefined;
  return receipt?.code === "UPSTREAM_REJECTED" && receipt.phase === "poll" && !receipt.retryable &&
    receipt.failure_class === rejection.category && receipt.provider_id === selection.provider_id &&
    receipt.adapter_id === adapter && receipt.model_id === selection.model_id;
}


export type StandardRateLimitEvidence = Pick<DesktopCreationEntryDependencies, "events" | "savedSnapshots" | "checkpoints"> & {
  inputs?: { resolve?: import("./creation-provider-local-unsent.js").CreationLocalUnsentResolver | undefined } | undefined;
};

/** Authenticate immutable kernel and provider evidence, without authorizing further execution. */
export async function observeStandardRateLimitEvidence(
  dependencies: StandardRateLimitEvidence, admission: CreationAdmissionV2, state: CreationStateV2,
  run: TaskRunV1, sealed: PipelineCheckpointV1, signal: AbortSignal,
): Promise<boolean> {
  const {events, inputs, checkpoints, savedSnapshots} = dependencies;
  const operation=state.operations.find(item=>item.id===admission.operation_id), reference=admission.provider_snapshot;
  if (run.status!=="failed" || run.error?.code!=="PROVIDER_RATE_LIMITED" || !run.error.retryable ||
      admission.source.kind!=="approved_plan" || admission.batch_parent || admission.series_parent || !reference ||
      "kind" in admission.request || admission.request.pipeline_id!=="standard" || run.pipeline_id!=="standard" ||
      admission.request.pipeline_version!==run.pipeline_version || admission.task_id!==run.task_id ||
      state.session.scope!==admission.scope || state.session.project_id!==admission.project_id ||
      !operation?.dispatched_at || operation.id!==admission.operation_id || operation.cancel_requested_at ||
      operation.provider_receipt!==run.task_id ||
      operation.outcome?.provider_receipt && operation.outcome.provider_receipt!==run.task_id ||
      state.operations.some(other=>other.id!==operation.id && (other.provider_receipt===run.task_id || other.outcome?.provider_receipt===run.task_id ||
        other.provider_calls?.some(call=>call.provider_task_id===run.task_id))) ||
      !checkpoints || !events || !savedSnapshots ||
      !inputs?.resolve) return false;
  const calls=operation.provider_calls;
  if (!calls?.some(call=>call.status==="failed") || calls.some(call=>call.provider_task_id!==run.task_id ||
      call.provider_snapshot_digest!==reference.digest || call.result_ref?.task_id!==run.task_id ||
      call.status!=="succeeded" && (call.status!=="failed" || call.capability!=="video"))) return false;
  try {
    const checkpoint=await checkpoints.load(run.task_id);
    if (!checkpoint || checkpoint.task_id!==run.task_id || checkpoint.pipeline_id!==run.pipeline_id ||
        checkpoint.pipeline_version!==run.pipeline_version || checkpoint.completed_stage!=="prepare_production" ||
        checkpoint.next_stage!=="produce_assets" || Object.keys(checkpoint.external_task_refs).length ||
        checkpoint.request_sha256!==admission.input_digest || !checkpoint.original_request ||
        canonicalCreationValue(checkpoint.original_request)!==canonicalCreationValue(admission.request) ||
        canonicalCreationValue(checkpoint)!==canonicalCreationValue(sealed)) return false;
    const records=(await events.read(run.task_id)).filter(row=>row.task_id===run.task_id && row.kind==="pipeline");
    const end=records.at(-1), stage=records.findLast(row=>row.kind==="pipeline" && (row.event.type==="stage.started" || row.event.type==="stage.completed"));
    if(end?.kind!=="pipeline" || end.event.type!=="pipeline.failed" || canonicalCreationValue(end.event.error)!==canonicalCreationValue(run.error) ||
       stage?.kind!=="pipeline" || stage.event.type!=="stage.started" || stage.event.stage!==checkpoint.next_stage)return false;
    const snapshot=await savedSnapshots.loadForTask(run.task_id);
    if (!snapshot || snapshot.snapshot_id!==reference.id ||
        createHash("sha256").update(canonicalCreationValue(snapshot)).digest("hex")!==reference.digest) return false;
    for(const call of calls){
      if(call.status==="failed")await observeCreationVideoRateLimit({call,snapshot,resolve:inputs.resolve},signal);
      else if(!await observeCreationMediaResult(call,inputs.resolve,signal))return false;
    }
    signal.throwIfAborted();
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

/** Reconciliation of an unsettled execution still needs its original approval and phase authority. */
export async function isProvenStandardRateLimit(
  dependencies: DesktopCreationEntryDependencies, admission: CreationAdmissionV2, state: CreationStateV2,
  run: TaskRunV1, signal: AbortSignal,
): Promise<boolean> {
  const operation=state.operations.at(-1), {approved,productionPhase}=dependencies;
  const sealed=state.production_phase?.checkpoint;
  if(operation?.id!==admission.operation_id||!["dispatched","running","unknown"].includes(operation.status)||
     state.operations.some(other=>other.id!==operation.id&&["dispatched","running","unknown"].includes(other.status))||
     !state.production_phase?.production||!sealed||!approved?.verifyResume||!productionPhase||
     !await observeStandardRateLimitEvidence(dependencies,admission,state,run,sealed,signal))return false;
  try {
    await approved.verifyResume(admission);
    await productionPhase.verify(admission,state,"recovery",signal);
    signal.throwIfAborted();
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}
