import {
  Archive,
  ArrowLeft,
  Download,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type {
  HistoryDetailV1,
  HistoryFrameSummaryV1,
  HistoryMediaRefV1,
} from "@onepix/contracts";
import { useEffect, useRef, useState } from "react";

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
}

export function HistoryDetail({
  compact,
  detail,
  error,
  loading,
  mutation,
  onBack,
  onDelete,
  onExport,
  onMediaFailure,
  onRetry,
  onSaveVideo,
}: HistoryDetailProps): React.JSX.Element {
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
      <section className="history-detail" aria-label="History detail">
        {compact ? <BackButton onBack={onBack} /> : null}
        {error !== undefined ? (
          <div className="history-detail-state" role="alert">
            <span>{error}</span>
            <button className="secondary-button" onClick={onRetry} type="button">
              <RefreshCw aria-hidden="true" size={17} />
              Retry detail
            </button>
          </div>
        ) : (
          <div className="history-detail-state" role="status">
            {loading ? "Loading history detail" : "Select a history task"}
          </div>
        )}
      </section>
    );
  }

  const busy = loading || error !== undefined || mutation !== undefined;
  const frames = detail.frames.slice(0, visibleFrames);
  const hasMedia = detail.final_media !== undefined ||
    detail.frames.some(({ media }) => media !== undefined);

  return (
    <section
      aria-labelledby="history-detail-heading"
      className="history-detail"
      data-task-id={detail.summary.task_id}
    >
      {compact ? <BackButton onBack={onBack} /> : null}
      {loading ? <div className="history-detail-refreshing" role="status">Refreshing detail</div> : null}
      {error === undefined ? null : (
        <div className="history-detail-inline-error" role="alert">
          <span>{error}</span>
          <button className="secondary-button" onClick={onRetry} type="button">
            <RefreshCw aria-hidden="true" size={17} />
            Retry detail
          </button>
        </div>
      )}

      <header className="history-detail-header">
        <div>
          <span className={`history-status history-status--${detail.summary.status}`}>
            {historyStatusLabel(detail.summary.status)}
          </span>
          <h3 id="history-detail-heading" tabIndex={-1}>{detail.summary.title}</h3>
          <p>{historyPipelineLabel(detail.summary.pipeline_id)}</p>
          <code>{detail.summary.task_id}</code>
        </div>
        <div className="history-detail-actions">
          <button
            aria-label="Refresh media"
            className="icon-button"
            disabled={busy || !hasMedia}
            onClick={onMediaFailure}
            title="Refresh media"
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
            Save final video
          </button>
          <button
            className="secondary-button"
            disabled={busy || !detail.export_eligible}
            onClick={onExport}
            type="button"
          >
            <Archive aria-hidden="true" size={17} />
            Export archive
          </button>
          <button
            className="danger-button"
            disabled={busy || !detail.delete_eligible}
            onClick={onDelete}
            type="button"
          >
            <Trash2 aria-hidden="true" size={17} />
            Delete task
          </button>
        </div>
        <dl className="history-detail-timestamps">
          <div>
            <dt>Created</dt>
            <dd>{formatHistoryTimestamp(detail.summary.created_at)}</dd>
          </div>
          <div>
            <dt>Updated</dt>
            <dd>{formatHistoryTimestamp(detail.summary.updated_at)}</dd>
          </div>
          <div>
            <dt>Duration</dt>
            <dd>{formatHistoryDuration(detail.summary.duration_seconds)}</dd>
          </div>
        </dl>
      </header>

      {detail.warnings.length === 0 ? null : (
        <section className="history-detail-section history-warnings" aria-labelledby="history-warnings-heading">
          <h4 id="history-warnings-heading">Warnings</h4>
          <ul>{detail.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
        </section>
      )}

      {detail.terminal_diagnostic === null ? null : (
        <section className="history-detail-section history-diagnostic" aria-labelledby="history-diagnostic-heading">
          <h4 id="history-diagnostic-heading">Task diagnostic</h4>
          <code>{detail.terminal_diagnostic.code}</code>
          <p>{detail.terminal_diagnostic.message}</p>
        </section>
      )}

      <section className="history-detail-section" aria-labelledby="history-final-video-heading">
        <h4 id="history-final-video-heading">Final video</h4>
        {detail.final_media === undefined ? (
          <div className="history-media-unavailable">Final video unavailable</div>
        ) : (
          <div className="history-final-media">
            <video
              aria-label="Final video"
              controls
              onError={handleMediaFailure}
              preload="metadata"
              src={detail.final_media.url}
            />
          </div>
        )}
      </section>

      <section className="history-detail-section" aria-labelledby="history-facts-heading">
        <h4 id="history-facts-heading">Task facts</h4>
        <dl className="history-facts">
          {detail.facts.map((fact) => (
            <div key={fact.key}>
              <dt>{fact.label}</dt>
              <dd>{formatHistoryValue(fact.value)}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="history-detail-section" aria-labelledby="history-frames-heading">
        <div className="history-section-heading">
          <h4 id="history-frames-heading">Frames</h4>
          <span>{String(detail.frames.length)}</span>
        </div>
        {detail.frames.length === 0 ? (
          <div className="history-media-unavailable">No frames recorded</div>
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
            Show more frames
          </button>
        )}
      </section>
    </section>
  );
}

function BackButton({ onBack }: { readonly onBack: () => void }): React.JSX.Element {
  return (
    <button className="history-back-button" onClick={onBack} type="button">
      <ArrowLeft aria-hidden="true" size={18} />
      Back to history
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
  const number = frame.index + 1;
  return (
    <article aria-label={`Frame ${String(number)}`} className="history-frame">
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
          <strong>{`Frame ${String(number)}`}</strong>
          <span>{formatHistoryDuration(frame.duration_seconds)}</span>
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
  if (media === undefined || mediaKind === null) {
    return <span>Preview unavailable</span>;
  }
  if (mediaKind === "video") {
    return (
      <video
        aria-label={`Frame ${String(number)} preview`}
        controls
        onError={onMediaFailure}
        preload="metadata"
        src={media.url}
      />
    );
  }
  return (
    <img
      alt={`Frame ${String(number)} preview`}
      loading="lazy"
      onError={onMediaFailure}
      src={media.url}
    />
  );
}
