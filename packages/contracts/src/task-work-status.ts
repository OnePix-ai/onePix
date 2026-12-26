import type { CloudTaskSummaryV1 } from "./cloud-tasks.js";
import type { TaskSessionDetailViewV1, TaskSessionRunSummaryV1 } from "./task-session.js";

/** Host-verified recovery flags are scoped to the current, stopped document.
 * The original continuation still verifies its checkpoint when invoked. */
export function projectOriginalResume(detail: TaskSessionDetailViewV1) {
  const work = detail.creation;
  if (!work || detail.creation_history || work.task_session_id !== detail.task_session_id ||
      work.phase !== "working" || work.pending_review || detail.creation_document?.revision !== work.document_revision ||
      detail.runs.some(run => run.status === "running" || run.status === "queued")) return;
  const run = detail.runs.find(item => item.selected);
  if (run?.status === "awaiting_review" && detail.creation_resume_available)
    return { task_id: run.task_id, state: "resume_confirmed" } as const;
  if (run?.status === "failed" && detail.creation_composition_resume_available)
    return { task_id: run.task_id, state: "resume_edit" } as const;
}

type ReceiptState = "verify" | "retrieved" | "failed" | "waiting_cloud" | "retrievable";
type RunState = NonNullable<ReturnType<typeof projectOriginalResume>>["state"] | "local_edit" | "delivered";

function receiptState(row: CloudTaskSummaryV1): ReceiptState {
  if (row.next_action === "reconcile" || row.issue === "reconciliation_pending") return "verify";
  if (row.artifact && row.status === "downloaded") return "retrieved";
  if (row.status === "failed" || row.remote_status === "failed" || row.remote_status === "cancelled") return "failed";
  if (row.issue === "execution_busy") return "waiting_cloud";
  if (row.issue && row.issue !== "download_unavailable") return "verify";
  if (row.remote_status === "queued" || row.remote_status === "running" || row.next_action === "wait") return "waiting_cloud";
  if (row.can_recover && (row.next_action === "recover-download" ||
      !row.next_action && row.status === "download_failed")) return "retrievable";
  return "verify";
}

function runState(run: TaskSessionRunSummaryV1, detail: TaskSessionDetailViewV1): RunState | undefined {
  if (detail.creation_history || !run.selected) return;
  const resume = projectOriginalResume(detail);
  if (resume?.task_id === run.task_id) return resume.state;
  if (run.status === "failed" && detail.creation_local_edit_available) return "local_edit";
  if (run.status !== "completed" || !run.artifact_available) return;
  const adoption = detail.series_episode_adoption;
  if (adoption?.kind === "episode" && adoption.candidate?.status === "adopted" &&
      adoption.candidate.task_id === run.task_id) return "delivered";
  const output = detail.creation_production?.final_video?.task_id ?? detail.output_owner_task_id;
  if (output === run.task_id && detail.creation?.phase === "completed") return "delivered";
}

/** Display-only snapshot. An accepted job, downloaded source and delivered
 * work are distinct. A missing receipt grants no permission to run anything. */
export function projectTaskWorkStatus(
  run: TaskSessionRunSummaryV1,
  detail: TaskSessionDetailViewV1 | undefined,
  rows: readonly CloudTaskSummaryV1[] | undefined,
) {
  const state = detail && runState(run, detail);
  const receipts = rows?.filter(row => !row.artifact || row.artifact.task_id === run.task_id)
    .map(row => ({ cloud_task_key: row.cloud_task_key, state: receiptState(row) })) ?? [];
  if (!state && !receipts.length) return;
  return { task_id: run.task_id, state, receipts };
}
