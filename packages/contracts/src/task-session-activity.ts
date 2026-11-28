import type { TaskSessionActivityEventV1, TaskSessionDetailViewV1 } from "./task-session.js";

/** Project the task type and status shared by the task view and workspace sidebar. */
export function projectTaskSessionActivity(detail: TaskSessionDetailViewV1, timestamp: string): TaskSessionActivityEventV1 {
  const { task_session_id, project_id, kind, updated_at, revision, last_outcome } = detail;
  const latest = detail.runs.at(-1);
  const recoverable = detail.creation?.recoverable_status.code;
  const stoppedComposition = detail.creation_composition_resume_available === true && latest?.selected && latest.status === "failed";
  const phase = detail.phase !== "planning" && recoverable === "working" && !stoppedComposition ? "running" : detail.phase;
  const active = phase === "running" || phase === "planning";
  const finalMessage = detail.conversation_next_cursor === undefined ? detail.conversation.at(-1)?.payload : undefined;
  const currentTurn = detail.activity_turn?.superseded_by_run ? undefined : detail.activity_turn;
  const runFailed = detail.activity_turn?.superseded_by_run ? latest?.status === "failed" :
    currentTurn?.status !== "yielded" && (last_outcome === "failed" || latest?.status === "failed");
  const abnormal = detail.planning_status === "recovery_required" ||
    recoverable === "execution_result_unknown" ||
    recoverable === "model_result_unknown" && (!active || detail.creation_model_unknown_stopped === true) ||
    (!active && (
      runFailed || currentTurn?.status === "failed" || detail.planning_failure !== undefined ||
      (finalMessage?.type === "assistant.failure" && finalMessage.stage !== "cancellation")
    ));

  return {
    schema_version: 1, task_session_id, kind, timestamp, revision, updated_at, phase,
    ...(detail.activity_turn ? {activity_turn: detail.activity_turn} : {}),
    ...(project_id ? { project_id } : {}),
    ...(latest ? { latest_run: { task_id: latest.task_id, status: latest.status } } : {}),
    ...(last_outcome ? { last_outcome } : {}),
    ...(abnormal ? { abnormal: true } : {}),
  };
}
