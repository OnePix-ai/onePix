import { formatHistoryDownloadFailure, formatTaskErrorMessage, formatTaskRunProviderFailure } from "../tasks/task-failure-format.js";
import { VideoPlayer } from "../media/VideoPlayer.js";
import { PreviewImage } from "../media/PreviewImage.js";
import {
  Archive,
  ArrowLeft,
  Download,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type {
  AgentActivitySnapshotViewV1,
  HistoryDetailV1,
  HistoryFrameSummaryV1,
  HistoryMediaRefV1,
} from "@onepix/contracts";
import { useEffect, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import { AgentProcessDisclosure } from "../tasks/AgentProcessDisclosure.js";
import { CloudTaskList } from "../tasks/CloudTaskList.js";
import { CopyableTaskId } from "../tasks/CopyableTaskId.js";
import { nextFrameLimit } from "./history-controller.js";
import {
  formatHistoryDuration,
  formatHistoryTimestamp,
  formatHistoryValue,
  historyPipelineLabel,
  historyStatusLabel,
} from "./history-format.js";

const INITIAL_FRAME_LIMIT = 24;

export interface HistoryDetailProps {
  readonly downloads?: React.ComponentProps<typeof CloudTaskList>["downloads"];
  readonly agentActivity?: Extract<AgentActivitySnapshotViewV1, { record_status: "available" }>;
  readonly compact: boolean;
  readonly detail: HistoryDetailV1 | undefined;
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly mutation: "delete" | "export" | "import" | "save-video" | undefined;
  readonly onBack: () => void;
  readonly onDelete: () => void;
  readonly onExport: () => void;
  readonly onMediaFailure: () => void;
  readonly onRetry: () => void;
  readonly onSaveVideo: () => void;
  readonly showMedia?: boolean;
}

export function HistoryDetail({
  agentActivity,
  compact,
  detail,
  downloads,
  error,
  loading,
  mutation,
  onBack,
  onDelete,
  onExport,
  onMediaFailure,
  onRetry,
  onSaveVideo,
  showMedia = true,
}: HistoryDetailProps): React.JSX.Element {
  const { t } = useI18n();
  const [visibleFrames, setVisibleFrames] = useState(INITIAL_FRAME_LIMIT);
  const refreshedTask = useRef<string | undefined>(undefined);
  const taskId = detail?.summary.task_id;

  useEffect(() => {
    setVisibleFrames(INITIAL_FRAME_LIMIT);
    refreshedTask.current = undefined;
  }, [taskId]);

  const handleMediaFailure = (): void => {
    if (taskId === undefined || refreshedTask.current === taskId) return;
    refreshedTask.current = taskId;
    onMediaFailure();
  };

  if (detail === undefined) {
    return (
      <section className="history-detail" aria-label={t("history.detail")}>
        {compact ? <BackButton onBack={onBack} /> : null}
        {error !== undefined ? (
          <div className="history-detail-state" role="alert">
            <span>{error}</span>
            <button className="secondary-button" onClick={onRetry} type="button">
              <RefreshCw aria-hidden="true" size={17} />
              {t("history.retryDetail")}
            </button>
          </div>
        ) : (
          <div className="history-detail-state" role="status">
            {t(loading ? "history.loadingDetail" : "history.selectTask")}
          </div>
        )}
      </section>
    );
  }

  const providerFailure = formatHistoryDownloadFailure(detail, t) ??
    (detail.terminal_diagnostic && formatTaskRunProviderFailure(detail.terminal_diagnostic, t));
  const busy = loading || error !== undefined || mutation !== undefined || !!downloads?.busy;
  const frames = detail.frames.slice(0, visibleFrames);
  const hasMedia = detail.final_media !== undefined || detail.cloud_tasks?.some(row => row.media) ||
    detail.frames.some(({ media }) => media !== undefined);

  return (
    <section
      aria-labelledby="history-detail-heading"
      className="history-detail"
      data-task-id={detail.summary.task_id}
    >
      {compact ? <BackButton onBack={onBack} /> : null}
      {loading ? <div className="history-detail-refreshing" role="status">{t("history.refreshingDetail")}</div> : null}
      {error === undefined ? null : (
        <div className="history-detail-inline-error" role="alert">
          <span>{error}</span>
          <button className="secondary-button" onClick={onRetry} type="button">
            <RefreshCw aria-hidden="true" size={17} />
            {t("history.retryDetail")}
          </button>
        </div>
      )}

      <header className="history-detail-header">
        <div>
          <span className={`history-status history-status--${detail.summary.status}`}>
            {historyStatusLabel(detail.summary.status, t)}
          </span>
          <h3 id="history-detail-heading" tabIndex={-1}>{detail.summary.title}</h3>
          <CopyableTaskId key={detail.summary.task_id} taskId={detail.summary.task_id} />
          <p>{historyPipelineLabel(detail.summary.pipeline_id, t)}</p>
        </div>
        <div className="history-detail-actions">
          <button
            aria-label={t("history.refreshMedia")}
            className="icon-button"
            disabled={busy || !hasMedia}
            onClick={onMediaFailure}
            title={t("history.refreshMedia")}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={17} />
          </button>
          <button
            className="secondary-button"
            disabled={busy || detail.final_media === undefined}
            onClick={onSaveVideo}
            type="button"
          >
            <Download aria-hidden="true" size={17} />
            {t(detail.summary.stage_preview ? "history.saveStagePreview" : "history.saveFinalVideo")}
          </button>
          <button
            className="secondary-button"
            disabled={busy || !detail.export_eligible}
            onClick={onExport}
            type="button"
          >
            <Archive aria-hidden="true" size={17} />
            {t("history.exportArchive")}
          </button>
          <button
            className="danger-button"
            disabled={busy || !detail.delete_eligible}
            onClick={onDelete}
            type="button"
          >
            <Trash2 aria-hidden="true" size={17} />
            {t("history.delete")}
          </button>
        </div>
        <dl className="history-detail-timestamps">
          <div>
            <dt>{t("history.created")}</dt>
            <dd>{formatHistoryTimestamp(detail.summary.created_at, t("common.unavailable"))}</dd>
          </div>
          <div>
            <dt>{t("history.updated")}</dt>
            <dd>{formatHistoryTimestamp(detail.summary.updated_at, t("common.unavailable"))}</dd>
          </div>
          <div>
            <dt>{t("history.duration")}</dt>
            <dd>{formatHistoryDuration(detail.summary.duration_seconds, t("common.unavailable"))}</dd>
          </div>
        </dl>
      </header>

      {agentActivity?.record_status === "available" && (
        <section
          aria-labelledby="history-agent-process-heading"
          className="history-detail-section history-agent-process"
        >
          <h4 id="history-agent-process-heading">{t("history.agentProcess")}</h4>
          <AgentProcessDisclosure
            autoExpandFailure={false}
            key={detail.summary.task_id}
            snapshot={agentActivity}
          />
        </section>
      )}

      {detail.warnings.length === 0 ? null : (
        <section className="history-detail-section history-warnings" aria-labelledby="history-warnings-heading">
          <h4 id="history-warnings-heading">{t("history.warnings")}</h4>
          <ul>{detail.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
        </section>
      )}

      {detail.terminal_diagnostic === null ? null : (
        <section className="history-detail-section history-diagnostic" aria-labelledby="history-diagnostic-heading">
          <h4 id="history-diagnostic-heading">{t("history.diagnostic")}</h4>
          <code>{providerFailure?.code ?? detail.terminal_diagnostic.code}</code>
          <p>{providerFailure?.reason ?? formatTaskErrorMessage(detail.terminal_diagnostic.message, t)}</p>
          {providerFailure?.action && <p>{providerFailure.action}</p>}
        </section>
      )}

      <CloudTaskList detail={detail} downloads={downloads} disabled={busy} />

      {showMedia ? <section className="history-detail-section" aria-labelledby="history-final-video-heading">
        <h4 id="history-final-video-heading">{t(detail.summary.stage_preview ? "history.stagePreview" : "history.finalVideo")}</h4>
        {detail.final_media === undefined ? (
          <div className="history-media-unavailable">{t("history.finalVideoUnavailable")}</div>
        ) : (
          <div className="history-final-media">
            <VideoPlayer
              label={t(detail.summary.stage_preview ? "history.stagePreview" : "history.finalVideo")}

              onError={handleMediaFailure}
              onDownload={onSaveVideo}
              preload="metadata"
              src={detail.final_media.url}
            />
          </div>
        )}
      </section> : null}

      <section className="history-detail-section" aria-labelledby="history-facts-heading">
        <h4 id="history-facts-heading">{t("history.facts")}</h4>
        <dl className="history-facts">
          {detail.facts.map((fact) => (
            <div key={fact.key}>
              <dt>{fact.label}</dt>
              <dd>{formatHistoryValue(fact.value, t("common.unavailable"))}</dd>
            </div>
          ))}
        </dl>
      </section>

      {showMedia ? <section className="history-detail-section" aria-labelledby="history-frames-heading">
        <div className="history-section-heading">
          <h4 id="history-frames-heading">{t("history.frames")}</h4>
          <span>{String(detail.frames.length)}</span>
        </div>
        {detail.frames.length === 0 ? (
          <div className="history-media-unavailable">{t("history.noFrames")}</div>
        ) : (
          <div className="history-frames">
            {frames.map((frame) => (
              <HistoryFrame
                frame={frame}
                key={frame.index}
                onMediaFailure={handleMediaFailure}
              />
            ))}
          </div>
        )}
        {visibleFrames >= detail.frames.length ? null : (
          <button
            className="secondary-button history-show-more"
            onClick={() => setVisibleFrames((current) =>
              nextFrameLimit(current, detail.frames.length)
            )}
            type="button"
          >
            {t("history.showMoreFrames")}
          </button>
        )}
      </section> : null}
    </section>
  );
}

function BackButton({ onBack }: { readonly onBack: () => void }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <button className="history-back-button" onClick={onBack} type="button">
      <ArrowLeft aria-hidden="true" size={18} />
      {t("history.back")}
    </button>
  );
}

function HistoryFrame({
  frame,
  onMediaFailure,
}: {
  readonly frame: HistoryFrameSummaryV1;
  readonly onMediaFailure: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const number = frame.index + 1;
  return (
    <article aria-label={t("history.frame", { number })} className="history-frame">
      <div className="history-frame-media">
        <FrameMedia
          media={frame.media}
          mediaKind={frame.media_kind}
          number={number}
          onMediaFailure={onMediaFailure}
        />
      </div>
      <div className="history-frame-copy">
        <div>
          <strong>{t("history.frame", { number })}</strong>
          <span>{formatHistoryDuration(frame.duration_seconds, t("common.unavailable"))}</span>
        </div>
        <p>{frame.narration}</p>
      </div>
    </article>
  );
}

function FrameMedia({
  media,
  mediaKind,
  number,
  onMediaFailure,
}: {
  readonly media: HistoryMediaRefV1 | undefined;
  readonly mediaKind: "image" | "video" | null;
  readonly number: number;
  readonly onMediaFailure: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  if (media === undefined || mediaKind === null) {
    return <span>{t("history.previewUnavailable")}</span>;
  }
  if (mediaKind === "video") {
    return (
      <VideoPlayer
        label={t("history.framePreview", { number })}

        onError={onMediaFailure}
        preload="metadata"
        src={media.url}
      />
    );
  }
  return (
    <PreviewImage
      alt={t("history.framePreview", { number })}
      thumbnail expiresAt={media.expires_at}
      onError={onMediaFailure}
      src={media.url}
    />
  );
}
