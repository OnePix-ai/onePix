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

import {
  DEFAULT_HISTORY_QUERY,
  commitHistoryQuery,
} from "./history-controller.js";
import { historyPipelineLabel } from "./history-format.js";

const PIPELINE_IDS = [
  "standard",
  "asset-based",
  "digital-human",
  "image-to-video",
  "action-transfer",
  "legacy-history",
] as const;

export interface HistoryToolbarProps {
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
  disabled,
  onImport,
  onQueryChange,
  onRefresh,
  onSearchDraftChange,
  page,
  query,
  searchDraft,
}: HistoryToolbarProps): React.JSX.Element {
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
      <dl className="history-stats" aria-label="History statistics">
        <Stat label="tasks" value={stats?.total ?? 0} />
        <Stat label="completed" value={stats?.completed ?? 0} />
        <Stat label="failed" value={stats?.failed ?? 0} />
        <Stat label="running" value={stats?.running ?? 0} />
      </dl>

      <div className="history-query-controls">
        <div className="history-search">
          <label className="visually-hidden" htmlFor="history-search-input">
            Search history
          </label>
          <Search aria-hidden="true" size={17} />
          <input
            aria-label="Search history"
            disabled={disabled}
            id="history-search-input"
            maxLength={256}
            onChange={(event) => onSearchDraftChange(event.currentTarget.value)}
            type="search"
            value={searchDraft}
          />
          <button
            aria-label="Clear history search"
            className="icon-button"
            disabled={disabled || searchDraft.length === 0}
            onClick={clearSearch}
            title="Clear history search"
            type="button"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>

        <label>
          <span className="visually-hidden">Filter by status</span>
          <select
            aria-label="Filter by status"
            disabled={disabled}
            onChange={(event) => onQueryChange(commitHistoryQuery(query, {
              status: event.currentTarget.value.length === 0
                ? undefined
                : event.currentTarget.value as HistoryListQueryV1["status"],
            }))}
            value={query.status ?? ""}
          >
            <option value="">All statuses</option>
            <option value="pending">Pending</option>
            <option value="running">Running</option>
            <option value="completed">Completed</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
            <option value="interrupted">Interrupted</option>
          </select>
        </label>

        <label>
          <span className="visually-hidden">Filter by pipeline</span>
          <select
            aria-label="Filter by pipeline"
            disabled={disabled}
            onChange={(event) => onQueryChange(commitHistoryQuery(query, {
              pipeline_id: event.currentTarget.value || undefined,
            }))}
            value={query.pipeline_id ?? ""}
          >
            <option value="">All pipelines</option>
            {pipelineIds.map((pipelineId) => (
              <option key={pipelineId} value={pipelineId}>
                {historyPipelineLabel(pipelineId)}
              </option>
            ))}
          </select>
        </label>

        <label>
          <span className="visually-hidden">Sort history</span>
          <select
            aria-label="Sort history"
            disabled={disabled}
            onChange={(event) => onQueryChange(commitHistoryQuery(query, {
              sort: event.currentTarget.value as HistoryListQueryV1["sort"],
            }))}
            value={query.sort}
          >
            <option value="created_desc">Newest created</option>
            <option value="created_asc">Oldest created</option>
            <option value="updated_desc">Recently updated</option>
            <option value="updated_asc">Least recently updated</option>
          </select>
        </label>

        <label>
          <span className="visually-hidden">History page size</span>
          <select
            aria-label="History page size"
            disabled={disabled}
            onChange={(event) => onQueryChange(commitHistoryQuery(query, {
              page_size: Number(event.currentTarget.value),
            }))}
            value={String(query.page_size)}
          >
            <option value="20">20 per page</option>
            <option value="50">50 per page</option>
            <option value="100">100 per page</option>
          </select>
        </label>

        <button
          aria-label="Reset history filters"
          className="icon-button"
          disabled={disabled}
          onClick={reset}
          title="Reset history filters"
          type="button"
        >
          <RotateCcw aria-hidden="true" size={17} />
        </button>
        <button
          aria-label="Refresh history"
          className="icon-button"
          disabled={disabled}
          onClick={onRefresh}
          title="Refresh history"
          type="button"
        >
          <RefreshCw aria-hidden="true" size={17} />
        </button>
        <button
          className="secondary-button"
          disabled={disabled}
          onClick={onImport}
          type="button"
        >
          <FolderInput aria-hidden="true" size={17} />
          Import legacy history
        </button>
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
