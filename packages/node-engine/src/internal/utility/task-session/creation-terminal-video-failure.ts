import { canonicalCreationValue, type CapabilitySelection } from "@onepix/application";
import type { TaskEventRecordV1, TaskRunV1 } from "@onepix/domain";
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
