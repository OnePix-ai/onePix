import { canonicalCreationValue } from "@onepix/application";
import type { TaskSessionId } from "@onepix/domain";
import { creationCompositionContextSchema } from "@onepix/pipelines/creation-composition";
import { isStoppedCompositionRun } from "../composition/pipeline.js";
import { hasStoppedCompositionOutput } from "../history/project-history.js";
import { assertCreationAdmissionNotCancelled } from "./creation-cancellation.js";
import type { DesktopCreationEntry } from "./creation-entry.js";

const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);

/** Settle only the current original export, under the same exclusive leases as its producer. */
export async function recoverFinalizedComposition(entry: DesktopCreationEntry, sessionId: TaskSessionId, taskId: string, signal: AbortSignal): Promise<boolean | "retry_later"> {
  const { finalizedComposition, checkpoints, tasks, events, artifacts, ownership, metadata } = entry.dependencies;
  if (!finalizedComposition || !checkpoints || !events || signal.aborted) return false;
  const recover = async (active: AbortSignal): Promise<boolean | "retry_later"> => {
    const run = await tasks.loadRun(taskId);
    if (!run || !isStoppedCompositionRun(run) || run.task_id !== taskId || run.origin?.kind !== "creation" || run.origin.task_session_id !== sessionId) return false;
    const original = await entry.admissions.get(run.origin.operation_id);
    if (!original || original.task_id !== taskId || original.task_session_id !== sessionId || original.operation_id !== run.origin.operation_id || "kind" in original.request) return false;
    const state = await entry.sessions.get(sessionId), task = await metadata.get(sessionId);
    const op = state?.operations.find(row => row.id === original.operation_id);
    if (!task || task.run_task_ids.at(-1) !== taskId || !state || state.session.phase !== "working" || state.session.pending_review ||
        !same(state.document, original.document) || !op?.dispatched_at || op.cancel_requested_at || op.provider_calls?.length ||
        op.capability !== "creation.compose" || op.provider_id !== "desktop_pipeline" || !["running", "unknown", "dispatched"].includes(op.status) ||
        op.provider_receipt !== undefined && op.provider_receipt !== taskId) return false;
    const checkpoint = await checkpoints.load(taskId);
    if (!checkpoint || checkpoint.task_id !== taskId || checkpoint.pipeline_id !== run.pipeline_id || checkpoint.pipeline_version !== run.pipeline_version ||
        checkpoint.completed_stage !== "finalize" || checkpoint.next_stage !== null || checkpoint.request_sha256 !== original.input_digest ||
        !same(checkpoint.original_request ?? null, original.request)) return false;
    const context = creationCompositionContextSchema.safeParse(checkpoint.context);
    if (!context.success || !context.data.admitted || context.data.task_id !== taskId || !same(context.data.input, original.request.input)) return false;
    const { output, receipt_ref } = context.data;
    if (!output || output.task_id !== taskId || output.variant.purpose !== "export" || !same(receipt_ref, output.receipt_ref)) return false;
    const [captured, journal, records] = await Promise.all([tasks.loadMetadata(taskId), events.read(taskId), artifacts.list(taskId)]);
    if (!captured || !same(captured.result, output) || !same(captured.input, original.request.input) ||
        !hasStoppedCompositionOutput({ run, metadata: captured, events: journal, artifacts: records })) return false;
    await assertCreationAdmissionNotCancelled(original, entry.journal);
    try { await finalizedComposition.verify(original, output, active); }
    catch { return "retry_later"; }
    // A cancellation control may join the live lease while the publication bytes are read.
    const [latest, current] = await Promise.all([metadata.get(sessionId), entry.sessions.get(sessionId)]);
    if (latest?.revision !== task.revision || current?.revision !== state.revision) return false;
    await assertCreationAdmissionNotCancelled(original, entry.journal);
    active.throwIfAborted();
    try { await finalizedComposition.replay(checkpoint); }
    catch { return "retry_later"; }
    if ((await tasks.loadRun(taskId))?.status !== "completed") return "retry_later";
    await entry.controller.recover(sessionId, original.operation_id, entry.recoveryAdmission());
    return true;
  };
  return ownership
    ? ownership.withSession(sessionId, signal, session => ownership.withTask(taskId, session, recover))
    : recover(signal);
}
