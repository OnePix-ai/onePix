import { assetPreparationPipelineInputSchema, canonicalCreationValue, shortDramaPipelineInputSchema } from "@onepix/application";
import type { TaskEventRecordV1, TaskRunV1 } from "@onepix/domain";

const imageDecodeMessages = new Set([
  "Vision provider returned invalid output (phase: decode)",
  "Vision provider response did not contain a valid image payload",
  "Vision provider image could not be decoded or stored",
]);

/** A synchronous response that reached the decoder has no remote job left to poll. */
export function isTerminalArkImageFailure(run: TaskRunV1, records: readonly TaskEventRecordV1[]): boolean {
  if (run.status !== "failed" || run.error?.code !== "PROVIDER_REJECTED" || run.error.retryable ||
      !imageDecodeMessages.has(run.error.message)) return false;
  const events = records.flatMap(record => record.task_id === run.task_id && record.kind === "pipeline" ? [record.event] : []);
  const last = events.at(-1);
  const stage = events.findLast(event => event.type === "stage.started" || event.type === "stage.completed");
  return last?.type === "pipeline.failed" && canonicalCreationValue(last.error) === canonicalCreationValue(run.error) &&
    stage?.type === "stage.started" && (stage.stage === "prepare_assets" || (run.pipeline_id === "short-drama" && stage.stage === "plan_storyboards"));
}

export function terminalArkImageSelection(run: TaskRunV1, records: readonly TaskEventRecordV1[], originalInput: unknown) {
  if (!isTerminalArkImageFailure(run, records)) return undefined;
  if (run.pipeline_id === "asset-preparation") {
    const input = assetPreparationPipelineInputSchema.safeParse(originalInput);
    const selection = input.data?.image?.selection;
    return selection?.provider_id === "volcengine-agent-plan" ? selection : undefined;
  }
  if (run.pipeline_id === "short-drama") {
    const input = shortDramaPipelineInputSchema.safeParse(originalInput);
    const selection = input.data?.asset_preparation.image?.selection;
    return selection?.provider_id === "volcengine-agent-plan" && input.data?.storyboard.selection.provider_id === selection.provider_id
      ? selection : undefined;
  }
  return undefined;
}
