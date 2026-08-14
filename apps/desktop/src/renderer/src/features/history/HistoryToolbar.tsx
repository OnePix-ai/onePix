import {
  FolderInput,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import type {
  HistoryListQueryV1,
  HistoryPageV1,
} from "@onepix/contracts";

import { useI18n } from "../../localization/LocaleProvider.js";
import {
  DEFAULT_HISTORY_QUERY,
  commitHistoryQuery,
} from "./history-controller.js";
import { historyPipelineLabel, historyStatusLabel } from "./history-format.js";

const PIPELINE_IDS = [
  "standard",
  "asset-based",
  "digital-human",
  "image-to-video",
  "action-transfer",
  "legacy-history",
] as const;

export interface HistoryToolbarProps {
  readonly allowImport?: boolean;
  readonly disabled: boolean;
  readonly onImport: () => void;
  readonly onQueryChange: (query: HistoryListQueryV1) => void;
  readonly onRefresh: () => void;
  readonly page: HistoryPageV1 | undefined;
  readonly query: HistoryListQueryV1;
  readonly searchDraft: string;
  readonly onSearchDraftChange: (value: string) => void;
}

export function HistoryToolbar({
  allowImport = true,
  disabled,
  onImport,
  onQueryChange,
  onRefresh,
  onSearchDraftChange,
  page,
  query,
  searchDraft,
}: HistoryToolbarProps): React.JSX.Element {
  const { t } = useI18n();
  const pipelineIds = availablePipelineIds(page, query.pipeline_id);
  const stats = page?.stats;

  const clearSearch = (): void => {
    onSearchDraftChange("");
    onQueryChange(commitHistoryQuery(query, { search: undefined }));
  };
  const reset = (): void => {
    onSearchDraftChange("");
    onQueryChange(DEFAULT_HISTORY_QUERY);
  };

  return (
    <div className="history-toolbar">
      <dl className="history-stats" aria-label={t("history.statistics")}>
        <Stat label={t("history.stat.tasks")} value={stats?.total ?? 0} />
        <Stat label={t("history.stat.completed")} value={stats?.completed ?? 0} />
        <Stat label={t("history.stat.failed")} value={stats?.failed ?? 0} />
        <Stat label={t("history.stat.running")} value={stats?.running ?? 0} />
      </dl>

      <div className="history-query-controls">
        <div className="history-search">
          <label className="visually-hidden" htmlFor="history-search-input">
            {t("history.search")}
          </label>
          <Search aria-hidden="true" size={17} />
          <input
            aria-label={t("history.search")}
            disabled={disabled}
            id="history-search-input"
            maxLength={256}
            onChange={(event) => onSearchDraftChange(event.currentTarget.value)}
            type="search"
            value={searchDraft}
          />
          <button
            aria-label={t("history.clearSearch")}
            className="icon-button"
            disabled={disabled || searchDraft.length === 0}
            onClick={clearSearch}
            title={t("history.clearSearch")}
            type="button"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>

        <label>
          <span className="visually-hidden">{t("history.filterStatus")}</span>
          <select
            aria-label={t("history.filterStatus")}
            disabled={disabled}
            onChange={(event) => onQueryChange(commitHistoryQuery(query, {
              status: event.currentTarget.value.length === 0
                ? undefined
                : event.currentTarget.value as HistoryListQueryV1["status"],
            }))}
            value={query.status ?? ""}
          >
            <option value="">{t("history.allStatuses")}</option>
            <option value="pending">{historyStatusLabel("pending", t)}</option>
            <option value="running">{historyStatusLabel("running", t)}</option>
            <option value="completed">{historyStatusLabel("completed", t)}</option>
            <option value="failed">{historyStatusLabel("failed", t)}</option>
            <option value="cancelled">{historyStatusLabel("cancelled", t)}</option>
            <option value="interrupted">{historyStatusLabel("interrupted", t)}</option>
          </select>
        </label>

        <label>
          <span className="visually-hidden">{t("history.filterPipeline")}</span>
          <select
            aria-label={t("history.filterPipeline")}
            disabled={disabled}
            onChange={(event) => onQueryChange(commitHistoryQuery(query, {
              pipeline_id: event.currentTarget.value || undefined,
            }))}
            value={query.pipeline_id ?? ""}
          >
            <option value="">{t("history.allPipelines")}</option>
            {pipelineIds.map((pipelineId) => (
              <option key={pipelineId} value={pipelineId}>
                {historyPipelineLabel(pipelineId, t)}
              </option>
            ))}
          </select>
        </label>

        <label>
          <span className="visually-hidden">{t("history.sort")}</span>
          <select
            aria-label={t("history.sort")}
            disabled={disabled}
            onChange={(event) => onQueryChange(commitHistoryQuery(query, {
              sort: event.currentTarget.value as HistoryListQueryV1["sort"],
            }))}
            value={query.sort}
          >
            <option value="created_desc">{t("history.sort.createdDesc")}</option>
            <option value="created_asc">{t("history.sort.createdAsc")}</option>
            <option value="updated_desc">{t("history.sort.updatedDesc")}</option>
            <option value="updated_asc">{t("history.sort.updatedAsc")}</option>
          </select>
        </label>

        <label>
          <span className="visually-hidden">{t("history.pageSize")}</span>
          <select
            aria-label={t("history.pageSize")}
            disabled={disabled}
            onChange={(event) => onQueryChange(commitHistoryQuery(query, {
              page_size: Number(event.currentTarget.value),
            }))}
            value={String(query.page_size)}
          >
            {[20, 50, 100].map((count) => (
              <option key={count} value={String(count)}>
                {t("history.perPage", { count })}
              </option>
            ))}
          </select>
        </label>

        <button
          aria-label={t("history.resetFilters")}
          className="icon-button"
          disabled={disabled}
          onClick={reset}
          title={t("history.resetFilters")}
          type="button"
        >
          <RotateCcw aria-hidden="true" size={17} />
        </button>
        <button
          aria-label={t("history.refresh")}
          className="icon-button"
          disabled={disabled}
          onClick={onRefresh}
          title={t("history.refresh")}
          type="button"
        >
          <RefreshCw aria-hidden="true" size={17} />
        </button>
        {allowImport ? (
          <button
            className="secondary-button"
            disabled={disabled}
            onClick={onImport}
            type="button"
          >
            <FolderInput aria-hidden="true" size={17} />
            {t("history.import")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function Stat({ label, value }: { readonly label: string; readonly value: number }): React.JSX.Element {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{`${String(value)} ${label}`}</dd>
    </div>
  );
}

function availablePipelineIds(
  page: HistoryPageV1 | undefined,
  selected: string | undefined,
): readonly string[] {
  const ids = new Set<string>(PIPELINE_IDS);
  for (const item of page?.items ?? []) ids.add(item.pipeline_id);
  if (selected !== undefined) ids.add(selected);
  const known = PIPELINE_IDS.filter((pipelineId) => ids.delete(pipelineId));
  return [...known, ...[...ids].sort()];
}
