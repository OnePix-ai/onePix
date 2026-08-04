import { History as HistoryIcon } from "lucide-react";
import type {
  HistoryDetailV1,
  HistoryListQueryV1,
  HistoryPageV1,
} from "@onepix/contracts";
import type { TaskId } from "@onepix/domain";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { HistoryDetail } from "./HistoryDetail.js";
import { HistoryList } from "./HistoryList.js";
import { HistoryToolbar } from "./HistoryToolbar.js";
import {
  DEFAULT_HISTORY_QUERY,
  RequestGeneration,
  commitHistoryQuery,
} from "./history-controller.js";

const COMPACT_HISTORY_QUERY = "(max-width: 859px)";
const SEARCH_DEBOUNCE_MS = 250;

type HistoryMutation = "delete" | "export" | "import" | "save-video";

export interface HistoryWorkbenchProps {
  readonly api: OnePixApi["history"];
  readonly utilityReady: boolean;
}

export function HistoryWorkbench({
  api,
  utilityReady,
}: HistoryWorkbenchProps): React.JSX.Element {
  const compact = useCompactHistory();
  const [query, setQuery] = useState(DEFAULT_HISTORY_QUERY);
  const [searchDraft, setSearchDraft] = useState("");
  const [page, setPage] = useState<HistoryPageV1 | undefined>(undefined);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | undefined>(undefined);
  const [selectedTaskId, setSelectedTaskId] = useState<TaskId | undefined>(undefined);
  const [detail, setDetail] = useState<HistoryDetailV1 | undefined>(undefined);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | undefined>(undefined);
  const [mutation, setMutation] = useState<HistoryMutation | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const mounted = useRef(false);
  const listRequests = useRef(new RequestGeneration());
  const detailRequests = useRef(new RequestGeneration());
  const mutationRef = useRef<HistoryMutation | undefined>(undefined);
  const detailFocusTask = useRef<TaskId | undefined>(undefined);
  const rowFocusTask = useRef<TaskId | undefined>(undefined);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      listRequests.current.invalidate();
      detailRequests.current.invalidate();
    };
  }, []);

  const loadList = useCallback(async (requestedQuery: HistoryListQueryV1) => {
    if (!utilityReady) return;
    const generation = listRequests.current.begin();
    if (mounted.current) {
      setListLoading(true);
      setListError(undefined);
    }
    try {
      const nextPage = await api.list(requestedQuery);
      if (mounted.current && listRequests.current.isCurrent(generation)) {
        setPage(nextPage);
      }
    } catch {
      if (mounted.current && listRequests.current.isCurrent(generation)) {
        setListError("History is temporarily unavailable.");
      }
    } finally {
      if (mounted.current && listRequests.current.isCurrent(generation)) {
        setListLoading(false);
      }
    }
  }, [api, utilityReady]);

  const loadDetail = useCallback(async (taskId: TaskId) => {
    if (!utilityReady) return;
    const generation = detailRequests.current.begin();
    if (mounted.current) {
      setDetailLoading(true);
      setDetailError(undefined);
    }
    try {
      const nextDetail = await api.get(taskId);
      if (mounted.current && detailRequests.current.isCurrent(generation)) {
        setDetail(nextDetail);
      }
    } catch {
      if (mounted.current && detailRequests.current.isCurrent(generation)) {
        setDetailError("History detail is temporarily unavailable.");
      }
    } finally {
      if (mounted.current && detailRequests.current.isCurrent(generation)) {
        setDetailLoading(false);
      }
    }
  }, [api, utilityReady]);

  useEffect(() => {
    if (!utilityReady) {
      listRequests.current.invalidate();
      detailRequests.current.invalidate();
      setListLoading(false);
      setDetailLoading(false);
      return;
    }
    void loadList(query);
  }, [loadList, query, utilityReady]);

  useEffect(() => {
    if (selectedTaskId === undefined) {
      detailRequests.current.invalidate();
      setDetail(undefined);
      setDetailError(undefined);
      setDetailLoading(false);
      detailFocusTask.current = undefined;
      return;
    }
    if (utilityReady) void loadDetail(selectedTaskId);
  }, [loadDetail, selectedTaskId, utilityReady]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery((current) => {
        const next = commitHistoryQuery(current, { search: searchDraft });
        return next.search === current.search ? current : next;
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchDraft]);

  useEffect(() => {
    if (
      !compact ||
      detail === undefined ||
      detail.summary.task_id !== selectedTaskId ||
      detailFocusTask.current === selectedTaskId
    ) return;
    const heading = document.getElementById("history-detail-heading");
    if (heading instanceof HTMLElement) {
      heading.focus();
      detailFocusTask.current = selectedTaskId;
    }
  }, [compact, detail, selectedTaskId]);

  useEffect(() => {
    if (!compact || selectedTaskId !== undefined) return;
    const taskId = rowFocusTask.current;
    if (taskId === undefined) return;
    const row = document.querySelector(
      `[data-history-task-id="${taskId}"]`,
    );
    if (row instanceof HTMLElement) {
      row.focus();
      rowFocusTask.current = undefined;
    }
  }, [compact, page, selectedTaskId]);

  const selectTask = (taskId: TaskId): void => {
    rowFocusTask.current = taskId;
    setSelectedTaskId(taskId);
  };

  const backToList = (): void => {
    detailRequests.current.invalidate();
    setSelectedTaskId(undefined);
  };

  const runMutation = useCallback(<Result,>(
    kind: HistoryMutation,
    operation: () => Promise<Result>,
    complete: (result: Result) => void,
  ): void => {
    if (!utilityReady || mutationRef.current !== undefined) return;
    mutationRef.current = kind;
    if (mounted.current) setMutation(kind);
    void (async () => {
      try {
        const result = await operation();
        if (mounted.current) complete(result);
      } catch {
        if (mounted.current) setNotice(mutationFailure(kind));
      } finally {
        mutationRef.current = undefined;
        if (mounted.current) setMutation(undefined);
      }
    })();
  }, [utilityReady]);

  const importHistory = (): void => runMutation(
    "import",
    () => api.importLegacy(),
    (result) => {
      if (result.status === "cancelled") return;
      const { counts } = result;
      setNotice(
        `${String(counts.imported)} imported, ` +
        `${String(counts.already_imported)} already present, ` +
        `${String(counts.conflict)} conflicts, ${String(counts.invalid)} invalid.`,
      );
      void loadList(query);
    },
  );

  const saveVideo = (): void => {
    if (selectedTaskId === undefined) return;
    runMutation("save-video", () => api.saveVideo(selectedTaskId), (result) => {
      if (result.status === "saved") setNotice(`Saved ${result.display_name}`);
    });
  };

  const exportTask = (): void => {
    if (selectedTaskId === undefined) return;
    runMutation("export", () => api.exportTask(selectedTaskId), (result) => {
      if (result.status === "exported") setNotice(`Exported ${result.display_name}`);
    });
  };

  const deleteTask = (): void => {
    if (selectedTaskId === undefined || detail === undefined) return;
    const deletedTitle = detail.summary.title;
    runMutation("delete", () => api.deleteTask(selectedTaskId), (result) => {
      if (result.status !== "deleted") return;
      detailRequests.current.invalidate();
      setSelectedTaskId(undefined);
      setDetail(undefined);
      setNotice(`Deleted ${deletedTitle}`);
      if (query.page > 1 && page?.items.length === 1) {
        setQuery(commitHistoryQuery(query, { page: query.page - 1 }));
      } else {
        void loadList(query);
      }
    });
  };

  const showList = !compact || selectedTaskId === undefined;
  const showDetail = !compact || selectedTaskId !== undefined;
  const controlsDisabled = !utilityReady || mutation !== undefined;

  return (
    <section
      aria-labelledby="history-heading"
      className="workbench-band history-band"
      id="history"
    >
      <div className="band-content history-content">
        <header className="section-heading history-heading">
          <div>
            <p className="section-kicker">Library</p>
            <h2 id="history-heading">History</h2>
          </div>
          <HistoryIcon aria-hidden="true" className="section-icon" size={20} />
        </header>

        {showList ? (
          <HistoryToolbar
            disabled={controlsDisabled}
            onImport={importHistory}
            onQueryChange={setQuery}
            onRefresh={() => void loadList(query)}
            onSearchDraftChange={setSearchDraft}
            page={page}
            query={query}
            searchDraft={searchDraft}
          />
        ) : null}
        {notice === undefined ? null : (
          <div className="history-notice" role="status">{notice}</div>
        )}

        <div className="history-workbench" data-compact={compact ? "true" : "false"}>
          {showList ? (
            <div className="history-list-pane">
              <HistoryList
                error={listError}
                loading={listLoading}
                onImport={importHistory}
                onQueryChange={setQuery}
                onRetry={() => void loadList(query)}
                onSelect={selectTask}
                page={page}
                query={query}
                selectedTaskId={selectedTaskId}
              />
            </div>
          ) : null}
          {showDetail ? (
            <HistoryDetail
              compact={compact}
              detail={detail}
              error={detailError}
              loading={detailLoading}
              mutation={mutation}
              onBack={backToList}
              onDelete={deleteTask}
              onExport={exportTask}
              onMediaFailure={() => {
                if (selectedTaskId !== undefined) void loadDetail(selectedTaskId);
              }}
              onRetry={() => {
                if (selectedTaskId !== undefined) void loadDetail(selectedTaskId);
              }}
              onSaveVideo={saveVideo}
            />
          ) : null}
        </div>
      </div>
    </section>
  );
}

function useCompactHistory(): boolean {
  const [compact, setCompact] = useState(() => {
    if (typeof window.matchMedia === "function") {
      return window.matchMedia(COMPACT_HISTORY_QUERY).matches;
    }
    return window.innerWidth <= 859;
  });

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(COMPACT_HISTORY_QUERY);
    const update = (event: MediaQueryListEvent): void => setCompact(event.matches);
    setCompact(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  return compact;
}

function mutationFailure(kind: HistoryMutation): string {
  switch (kind) {
    case "delete": return "History task could not be deleted.";
    case "export": return "History archive could not be exported.";
    case "import": return "History import could not be completed.";
    case "save-video": return "History video could not be saved.";
  }
}
