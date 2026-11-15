import {
  taskSessionDesktopErrorSchema,
  type TaskSessionCreationSeriesAdoptionRequestV1,
  type TaskSessionDetailViewV1,
} from "@onepix/contracts";
import type { ProjectId, TaskId, TaskSessionId } from "@onepix/domain";
import { useRef, useState } from "react";

import type { TaskSessionApi } from "../../../../preload/task-session-api.js";
import type { TaskSessionState } from "../../hooks/useTaskSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { newTaskSessionOperationId } from "./task-session-identities.js";

type AdoptionIntent =
  | { action: "request"; candidate_task_id: TaskId; subject_digest: string }
  | { action: "confirm"; proposal_id: string };

export function SeriesEpisodeAdoption({
  api, detail, disabled, onOpenEpisodeOutput, onOpenTaskSession, run,
}: {
  readonly api: Pick<TaskSessionApi, "creationSeriesAdoption">;
  readonly detail: TaskSessionDetailViewV1;
  readonly disabled: boolean;
  readonly onOpenEpisodeOutput: ((taskId: TaskId, projectId: ProjectId) => void) | undefined;
  readonly onOpenTaskSession: ((taskSessionId: TaskSessionId) => void) | undefined;
  readonly run: TaskSessionState["run"];
}): React.JSX.Element | null {
  const { locale, t } = useI18n();
  const [retryKey, setRetryKey] = useState<string>();
  const [confirmedTitle, setConfirmedTitle] = useState<string>();
  const submission = useRef<{ key: string; request: TaskSessionCreationSeriesAdoptionRequestV1 } | undefined>(undefined);
  const inFlight = useRef(false);
  const view = detail.series_episode_adoption;
  const work = detail.creation;
  const document = detail.creation_document;
  if (!view || !work || !document || detail.creation_history) return null;

  const submit = async (key: string, intent: AdoptionIntent, title?: string): Promise<void> => {
    if (disabled || inFlight.current) return;
    const request = submission.current?.key === key ? submission.current.request : {
      schema_version: 1 as const,
      task_session_id: detail.task_session_id,
      operation_id: newTaskSessionOperationId(),
      expected_revision: work.aggregate_revision,
      document_revision: document.revision,
      ...intent,
    };
    submission.current = { key, request };
    inFlight.current = true;
    setRetryKey(undefined);
    setConfirmedTitle(undefined);
    try {
      const updated = await run("updating", async () => {
        try {
          return await api.creationSeriesAdoption(request);
        } catch (error) {
          const parsed = taskSessionDesktopErrorSchema.safeParse(error);
          if (parsed.success && parsed.data.code === "conflict") submission.current = undefined;
          throw error;
        }
      });
      if (updated === undefined) {
        setRetryKey(key);
      } else {
        submission.current = undefined;
        if (intent.action === "confirm") setConfirmedTitle(title);
      }
    } finally {
      inFlight.current = false;
    }
  };

  if (view.kind === "episode") {
    const { candidate } = view;
    if (!candidate) return null;
    const key = `request:${candidate.task_id}:${candidate.subject_digest}`;
    const output = detail.runs.find(item => item.task_id === candidate.task_id);
    return <section className="series-episode-adoption" aria-label={t("creation.series.adoption.title")}>
      <div className="series-episode-adoption__row">
        {output ? <span className="quiet-text">{t("creation.series.adoption.generation", { ordinal: output.ordinal })}</span> : null}
        {candidate.status === "available" ? (
          <button className="secondary-button" type="button" disabled={disabled} onClick={() => void submit(key, {
            action: "request", candidate_task_id: candidate.task_id, subject_digest: candidate.subject_digest,
          })}>{t(retryKey === key ? "creation.series.adoption.retry" : "creation.series.adoption.request")}</button>
        ) : <>
          <span role="status">{t(candidate.status === "pending" ? "creation.series.adoption.pending" : "creation.series.adoption.adopted")}</span>
          {onOpenTaskSession ? <button className="secondary-button" type="button" onClick={() => onOpenTaskSession(candidate.parent_task_session_id)}>
            {t("creation.series.adoption.openParent")}
          </button> : null}
        </>}
      </div>
    </section>;
  }

  if (view.pending.length === 0 && confirmedTitle === undefined) return null;
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const projectId = detail.project_id;
  return <section className="series-episode-adoption series-episode-adoption--parent" aria-label={t("creation.series.adoption.title")}>
    {confirmedTitle ? <p role="status">{t("creation.series.adoption.confirmed", { title: confirmedTitle })}</p> : null}
    {view.pending.length > 0 ? <>
      <h3>{t("creation.series.adoption.queue")}</h3>
      <ul>
        {view.pending.map(proposal => {
          const key = `confirm:${proposal.proposal_id}`;
          return <li key={proposal.proposal_id}>
            <div className="series-episode-adoption__row" role="group" aria-label={proposal.episode_title}>
              <strong>{proposal.episode_title}</strong>
              <span className="quiet-text">{proposal.output_ordinal === undefined
                ? t("creation.series.adoption.candidate") : t("creation.series.adoption.generation", { ordinal: proposal.output_ordinal })}</span>
              <time className="quiet-text" dateTime={proposal.submitted_at}>{dateTime.format(new Date(proposal.submitted_at))}</time>
              {onOpenEpisodeOutput && projectId ? <button className="secondary-button" type="button"
                onClick={() => onOpenEpisodeOutput(proposal.task_id, projectId)}>{t("creation.series.adoption.openOutput")}</button>
                : onOpenTaskSession ? <button className="secondary-button" type="button"
                  onClick={() => onOpenTaskSession(proposal.child_task_session_id)}>{t("creation.series.openEpisode")}</button> : null}
              <button className="secondary-button" type="button" disabled={disabled}
                onClick={() => void submit(key, { action: "confirm", proposal_id: proposal.proposal_id }, proposal.episode_title)}>
                {t(retryKey === key ? "creation.series.adoption.retry" : "creation.series.adoption.confirm")}
              </button>
            </div>
          </li>;
        })}
      </ul>
    </> : null}
  </section>;
}
