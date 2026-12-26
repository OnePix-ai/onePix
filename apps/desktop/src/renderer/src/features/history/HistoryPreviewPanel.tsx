import { VideoPlayer } from "../media/VideoPlayer.js";
import { PreviewImage } from "../media/PreviewImage.js";
import type {
  HistoryDetailV1,
  HistoryFrameSummaryV1,
} from "@onepix/contracts";
import { useEffect, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import { nextFrameLimit } from "./history-controller.js";
import type { HistoryDetailState } from "./HistoryWorkbench.js";

const INITIAL_FRAME_LIMIT = 24;

export interface HistoryPreviewPanelProps {
  readonly detail: HistoryDetailV1 | undefined;
  readonly onMediaFailure: () => void;
  readonly onSaveVideo?: (()=>void|Promise<void>) | undefined;
  readonly state?: HistoryDetailState;
}

export function HistoryPreviewPanel({
  detail,
  onMediaFailure,onSaveVideo,
  state = detail === undefined ? "empty" : "ready",
}: HistoryPreviewPanelProps): React.JSX.Element {
  const { t } = useI18n();
  const refreshedTask = useRef<string | undefined>(undefined);
  const [visibleFrames, setVisibleFrames] = useState(INITIAL_FRAME_LIMIT);
  const taskId = detail?.summary.task_id;
  useEffect(() => {
    setVisibleFrames(INITIAL_FRAME_LIMIT);
    refreshedTask.current = undefined;
  }, [taskId]);

  if (detail === undefined) {
    const failed = state === "error";
    return (
      <section aria-labelledby="history-preview-heading" className="history-preview-panel">
        <h2 id="history-preview-heading">{t("history.previewHeading")}</h2>
        <div
          className="history-media-unavailable"
          role={failed ? "alert" : "status"}
        >
          {t(failed
            ? "history.error.detail"
            : state === "loading"
            ? "history.loadingDetail"
            : "history.previewUnavailable")}
        </div>
      </section>
    );
  }

  const refreshMedia = (): void => {
    if (refreshedTask.current === detail.summary.task_id) return;
    refreshedTask.current = detail.summary.task_id;
    onMediaFailure();
  };

  return (
    <section aria-labelledby="history-preview-heading" className="history-preview-panel">
      <h2 id="history-preview-heading">{t("history.previewHeading")}</h2>
      {detail.final_media === undefined ? (
        <div className="history-media-unavailable">{t("history.finalVideoUnavailable")}</div>
      ) : (
        <VideoPlayer
          label={t(detail.summary.stage_preview ? "history.stagePreview" : "history.finalVideo")}

          onError={refreshMedia}
          onDownload={onSaveVideo}
          preload="metadata"
          src={detail.final_media.url}
        />
      )}
      {detail.last_frame && (
        <figure className="history-last-frame">
          <PreviewImage alt={t("tasks.happywan.last_frame")} thumbnail expiresAt={detail.last_frame.expires_at} onError={refreshMedia} src={detail.last_frame.url} />
          <figcaption>{t("tasks.happywan.last_frame")}</figcaption>
        </figure>
      )}
      <div className="history-preview-frames">
        {detail.frames.slice(0, visibleFrames).map((frame) => (
          <HistoryPreviewFrame
            frame={frame}
            key={frame.index}
            onMediaFailure={refreshMedia}
          />
        ))}
      </div>
      {visibleFrames >= detail.frames.length ? null : (
        <button
          className="secondary-button history-preview-more"
          onClick={() => setVisibleFrames((current) =>
            nextFrameLimit(current, detail.frames.length)
          )}
          type="button"
        >
          {t("history.showMoreFrames")}
        </button>
      )}
    </section>
  );
}

function HistoryPreviewFrame({
  frame,
  onMediaFailure,
}: {
  readonly frame: HistoryFrameSummaryV1;
  readonly onMediaFailure: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const number = frame.index + 1;
  if (frame.media === undefined || frame.media_kind === null) {
    return <span>{t("history.previewUnavailable")}</span>;
  }
  if (frame.media_kind === "video") {
    return (
      <VideoPlayer
        label={t("history.framePreview", { number })}

        onError={onMediaFailure}
        preload="metadata"
        src={frame.media.url}
      />
    );
  }
  return (
    <PreviewImage
      alt={t("history.framePreview", { number })}
      thumbnail expiresAt={frame.media.expires_at}
      onError={onMediaFailure}
      src={frame.media.url}
    />
  );
}
