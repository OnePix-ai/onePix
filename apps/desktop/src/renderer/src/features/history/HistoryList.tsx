import {
  ChevronRight,
  FolderInput,
  Plus,
  RotateCcw,
} from "lucide-react";
import type {
  HistoryListQueryV1,
  HistoryPageV1,
  HistoryTaskSummaryV1,
} from "@onepix/contracts";
import type { TaskId } from "@onepix/domain";

import { useI18n } from "../../localization/LocaleProvider.js";
import {
  DEFAULT_HISTORY_QUERY,
  commitHistoryQuery,
} from "./history-controller.js";
import {
  formatHistoryDuration,
  formatHistoryTimestamp,
  historyPipelineLabel,
  historyStatusLabel,
} from "./history-format.js";

export interface HistoryListProps {
  readonly allowImport?: boolean;
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly onImport: () => void;
  readonly onCreateSimilar?: (taskId: TaskId) => void;
  readonly onQueryChange: (query: HistoryListQueryV1) => void;
  readonly onRetry: () => void;
  readonly onSelect: (taskId: TaskId) => void;
  readonly page: HistoryPageV1 | undefined;
  readonly query: HistoryListQueryV1;
  readonly selectedTaskId: TaskId | undefined;
}

export function HistoryList({
  allowImport = true,
  error,
  loading,
  onImport,
  onCreateSimilar,
  onQueryChange,
  onRetry,
  onSelect,
  page,
  query,
  selectedTaskId,
}: HistoryListProps): React.JSX.Element {
  const { t } = useI18n();
  if (page === undefined) {
    if (error !== undefined) {
      return <HistoryError error={error} onRetry={onRetry} />;
    }
    return <div className="history-list-state" role="status">{t("history.loading")}</div>;
  }

  const empty = page.items.length === 0;
  const firstUse = empty && page.stats.total === 0 &&
    query.page === 1 &&
    query.pipeline_id === undefined &&
    query.search === undefined &&
    query.status === undefined;
  const previousDisabled = loading || query.page <= 1;
  const nextDisabled = loading || page.total_pages === 0 ||
    query.page >= page.total_pages;

  return (
    <div className="history-list-region" aria-busy={loading}>
      {error === undefined ? null : <HistoryError error={error} onRetry={onRetry} />}
      {loading ? <div className="history-refreshing" role="status">{t("history.refreshing")}</div> : null}

      {firstUse ? (
        <div className="history-list-state">
          <h3>{t("history.empty")}</h3>
          {allowImport ? (
            <button className="secondary-button" onClick={onImport} type="button">
              <FolderInput aria-hidden="true" size={17} />
              {t("history.import")}
            </button>
          ) : null}
        </div>
      ) : empty ? (
        <div className="history-list-state">
          <h3>{t("history.noMatches")}</h3>
          <button
            className="secondary-button"
            onClick={() => onQueryChange(DEFAULT_HISTORY_QUERY)}
            type="button"
          >
            <RotateCcw aria-hidden="true" size={17} />
            {t("history.resetFilters")}
          </button>
        </div>
      ) : (
        <ol className="history-list">
          {page.items.map((item) => (
            <li key={item.task_id}>
              <HistoryRow
                item={item}
                {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
                onSelect={onSelect}
                selected={item.task_id === selectedTaskId}
              />
            </li>
          ))}
        </ol>
      )}

      <nav className="history-pagination" aria-label={t("history.pages")}>
        <button
          aria-label={t("history.previousPage")}
          className="icon-button history-page-previous"
          disabled={previousDisabled}
          onClick={() => onQueryChange(commitHistoryQuery(query, {
            page: Math.max(1, query.page - 1),
          }))}
          title={t("history.previousPage")}
          type="button"
        >
          <ChevronRight aria-hidden="true" size={18} />
        </button>
        <span>{t("history.page", {
          page: query.page,
          pages: Math.max(1, page.total_pages),
        })}</span>
        <button
          aria-label={t("history.nextPage")}
          className="icon-button"
          disabled={nextDisabled}
          onClick={() => onQueryChange(commitHistoryQuery(query, {
            page: query.page + 1,
          }))}
          title={t("history.nextPage")}
          type="button"
        >
          <ChevronRight aria-hidden="true" size={18} />
        </button>
      </nav>
    </div>
  );
}

function HistoryRow({
  item,
  onCreateSimilar,
  onSelect,
  selected,
}: {
  readonly item: HistoryTaskSummaryV1;
  readonly onCreateSimilar?: (taskId: TaskId) => void;
  readonly onSelect: (taskId: TaskId) => void;
  readonly selected: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const timestamp = item.completed_at ?? item.updated_at;
  return (
    <div className="history-row-shell">
      <button
        aria-current={selected ? "true" : undefined}
        aria-label={t("history.open", { title: item.title })}
        className="history-row"
        data-history-task-id={item.task_id}
        onClick={() => onSelect(item.task_id)}
        type="button"
      >
        <span className={`history-status history-status--${item.status}`}>
          {historyStatusLabel(item.status, t)}
        </span>
        <span className="history-row-main">
          <strong>{item.title}</strong>
          <span className="history-row-meta">
            <span>{historyPipelineLabel(item.pipeline_id, t)}</span>
            <time dateTime={timestamp}>{formatHistoryTimestamp(timestamp, t("common.unavailable"))}</time>
            {item.duration_seconds === null
              ? null
              : <span>{formatHistoryDuration(item.duration_seconds, t("common.unavailable"))}</span>}
            <span>{t("history.frameCount", { count: item.frame_count })}</span>
          </span>
          <span className="history-row-flags">
            {item.persistence_warning ? <span>{t("history.storageWarning")}</span> : null}
            {item.resumable ? <span>{t("history.resumable")}</span> : null}
            {item.has_final_video ? <span>{t("history.finalVideo")}</span> : null}
          </span>
        </span>
        <ChevronRight aria-hidden="true" size={18} />
      </button>
      {item.similar_task_available === true && onCreateSimilar !== undefined ? (
        <button
          aria-label={t("history.createSimilar", { title: item.title })}
          className="icon-button history-create-similar"
          onClick={() => onCreateSimilar(item.task_id)}
          title={t("history.createSimilar", { title: item.title })}
          type="button"
        >
          <Plus aria-hidden="true" size={17} />
        </button>
      ) : null}
    </div>
  );
}

function HistoryError({
  error,
  onRetry,
}: {
  readonly error: string;
  readonly onRetry: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="history-list-error" role="alert">
      <span>{error}</span>
      <button className="secondary-button" onClick={onRetry} type="button">
        <RotateCcw aria-hidden="true" size={17} />
        {t("history.retryList")}
      </button>
    </div>
  );
}
