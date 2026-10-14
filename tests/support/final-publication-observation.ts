import type { ArtifactRef } from "@onepix/domain";
import type { TaskSessionRunSummaryV1 } from "@onepix/contracts";

/** Bounded test observation, stripped of document bodies and conversation text. */
export interface FinalPublicationObservation {
  readonly task_session_id: string;
  readonly document_revision?: number;
  readonly runs: readonly Pick<TaskSessionRunSummaryV1, "task_id" | "status" | "selected" | "artifact_available">[];
  readonly artifacts: readonly ArtifactRef[];
}

export function matchesFinalPublication(observation: FinalPublicationObservation | undefined, sessionId: string, final: ArtifactRef): boolean {
  return observation?.task_session_id === sessionId &&
    observation.runs.some(run => run.selected && run.task_id === final.task_id && run.status === "completed" && run.artifact_available) &&
    observation.artifacts.some(ref => ref.schema_version === final.schema_version && ref.task_id === final.task_id && ref.id === final.id && ref.kind === final.kind && ref.digest === final.digest);
}
