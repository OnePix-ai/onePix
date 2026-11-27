import { createHash } from "node:crypto";
import { creationAdmissionAuthorization, creationAdmissionIdentity, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { canonicalCreationValue, type CreationStateV2 } from "@onepix/application";
import type { TaskRunV1 } from "@onepix/domain";
import { seriesProductionContextSchema } from "@onepix/pipelines";
import type { DesktopCreationEntryDependencies } from "./creation-entry.js";

const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);
const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");

export function seriesScriptConfigurationFailure(run: TaskRunV1 | undefined) {
  const error = run?.error, provider = error?.diagnostic?.provider;
  if (run?.status === "failed" && run.pipeline_id === "series-production" && error?.code === "CONFIG_MISSING" &&
      !error.retryable && error.diagnostic?.stage === "prepare_scripts" && provider?.code === "CONFIG_INVALID" &&
      (provider.phase === "connect" || provider.phase === "configure")) return provider;
}

/** Proves the synchronous text call ended with a configuration error. It proves neither non-submission nor cost. */
export async function readTerminalSeriesScriptFailure(
  dependencies: Pick<DesktopCreationEntryDependencies, "events" | "checkpoints" | "savedSnapshots">,
  original: CreationAdmissionV2,
  state: CreationStateV2,
  run: TaskRunV1,
  signal: AbortSignal,
) {
  const provider = seriesScriptConfigurationFailure(run);
  const { events, checkpoints, savedSnapshots } = dependencies;
  const { task_id, origin } = run;
  const operation = state.operations.at(-1), reference = original.provider_snapshot, policy = state.session.execution_policy;
  const outcome = operation?.outcome;
  const settledFailure = operation?.status === "failed" && outcome?.status === "failed" &&
    outcome.error?.code === run.error?.code && outcome.error?.retryable === false;
  // The process may have stopped after the original recovery was reopened, before the kernel changed its run.
  const interruptedRecovery = operation?.status === "running" && outcome?.status === "running";
  if (!provider || !events || !checkpoints || !savedSnapshots || !reference || original.source.kind !== "approved_plan" ||
      origin?.kind !== "creation" || origin.operation_id !== original.operation_id || origin.task_session_id !== original.task_session_id ||
      original.task_id !== task_id || original.series_parent || original.batch_parent || original.batch_budget_owner ||
      "kind" in original.request || original.request.pipeline_id !== run.pipeline_id || original.request.pipeline_version !== run.pipeline_version ||
      original.identity_digest !== digest(creationAdmissionIdentity(original)) || original.input_digest !== digest(original.request) ||
      state.session.task_session_id !== original.task_session_id || state.session.scope !== original.scope || state.session.project_id !== original.project_id ||
      state.session.phase !== "working" || state.session.pending_review || !same(state.document, original.document) ||
      policy.mode !== "plan_review" || policy.approved_plan_revision !== original.source.plan_revision ||
      operation?.id !== original.operation_id || operation.capability !== "series-production" || operation.provider_id !== "desktop_pipeline" ||
      !operation.dispatched_at || operation.cancel_requested_at || operation.late_outcome || operation.provider_receipt !== task_id ||
      (!settledFailure && !interruptedRecovery) || outcome?.provider_receipt !== task_id || operation.input_digest !== original.input_digest ||
      !same(operation.authorization, creationAdmissionAuthorization(original))) return;
  const callId = `provider_${digest({ task_id, capability: "text", correlation_id: provider.correlation_id }).slice(0, 48)}`;
  const calls = operation.provider_calls ?? [], call = calls.find(row => row.id === callId);
  if (!call || (call.status !== "failed" && (!settledFailure || call.status !== "unknown")) || call.result_ref ||
      calls.some(row => row.capability !== "text" || row.provider_task_id !== task_id || row.provider_snapshot_digest !== reference.digest ||
        row.production_revision || row !== call && (row.status !== "succeeded" || row.result_ref?.task_id !== task_id))) return;

  signal.throwIfAborted();
  const [checkpoint, records, snapshot] = await Promise.all([checkpoints.load(task_id), events.read(task_id), savedSnapshots.loadForTask(task_id)]);
  signal.throwIfAborted();
  if (!checkpoint || checkpoint.task_id !== task_id || checkpoint.pipeline_id !== run.pipeline_id || checkpoint.pipeline_version !== run.pipeline_version ||
      checkpoint.completed_stage !== "resolve_series" || checkpoint.next_stage !== "prepare_scripts" || Object.keys(checkpoint.external_task_refs).length ||
      checkpoint.request_sha256 !== original.input_digest || !same(checkpoint.original_request, original.request) ||
      !snapshot || snapshot.snapshot_id !== reference.id || digest(snapshot) !== reference.digest) return;
  const parsed = seriesProductionContextSchema.safeParse(checkpoint.context);
  if (!parsed.success) return;
  const context = parsed.data, selection = context.input.script_model;
  if (context.task_id !== task_id || !context.resolved || context.scripts || context.shared_assets || context.episodes || context.sealed ||
      context.journal || context.assessment || context.output || context.verified || !same(context.input, original.request.input) ||
      context.provider_snapshot?.provider_snapshot_id !== reference.id ||
      context.provider_snapshot.provider_snapshot_sha256 !== reference.id.slice("provider_snapshot_".length) ||
      !selection || selection.provider_id !== provider.provider_id || !snapshot.profiles.some(profile =>
        profile.enabled && profile.profile_id === selection.profile_id && profile.provider_id === selection.provider_id &&
        profile.adapter.id === "llm-text" && profile.models.some(model => model.model_id === selection.model_id && model.capabilities.includes("text")))) return;
  const pipeline = records.filter(row => row.kind === "pipeline").filter(row => row.task_id === task_id);
  const first = pipeline[0], last = pipeline.at(-1);
  const stage = pipeline.findLast(row => row.event.type === "stage.started" || row.event.type === "stage.completed");
  if (first?.event.type !== "pipeline.started" || first.event.pipeline_id !== run.pipeline_id || first.event.pipeline_version !== run.pipeline_version ||
      last?.event.type !== "pipeline.failed" || !same(last.event.error, run.error) || stage?.event.type !== "stage.started" ||
      stage.event.stage !== "prepare_scripts" || stage.journal_sequence >= last.journal_sequence) return;
  return { operation, call, checkpoint };
}
