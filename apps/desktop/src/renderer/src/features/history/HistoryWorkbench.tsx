import { History as HistoryIcon } from "lucide-react";
import type {
  AgentActivitySnapshotViewV1,
  HistoryDetailV1,
  HistoryListQueryV1,
  HistoryPageV1,
  HistoryProjectGroupV1,
  TaskCreationPresetV1,
} from "@onepix/contracts";
import type { TaskId } from "@onepix/domain";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type {
  MessageKey,
  MessageValues,
} from "../../localization/core.js";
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
export type HistoryDetailState = "empty" | "error" | "loading" | "ready";

interface HistoryNotice {
  readonly key: MessageKey;
  readonly values?: MessageValues;
}

export interface HistoryWorkbenchProps {
  readonly agentApi?: Pick<OnePixApi["agent"], "activityForTask">;
  readonly api: OnePixApi["history"];
  readonly group: HistoryProjectGroupV1;
  readonly onDetailChange: (detail: HistoryDetailV1 | undefined) => void;
  readonly onCreateSimilar?: (preset: TaskCreationPresetV1) => boolean;
  readonly onDetailStateChange?: (
    taskId: TaskId | undefined,
    state: HistoryDetailState,
  ) => void;
  readonly onTaskSelected: (taskId: TaskId | undefined) => void;
  readonly refreshKey?: number | string;
  readonly selectedTaskId: TaskId | undefined;
  readonly utilityReady: boolean;
}

export function HistoryWorkbench({
  agentApi,
  api,
  group,
  onDetailChange,
  onCreateSimilar,
  onDetailStateChange,
  onTaskSelected,
  refreshKey = 0,
  selectedTaskId,
  utilityReady,
}: HistoryWorkbenchProps): React.JSX.Element {
  const { t } = useI18n();
  const compact = useCompactHistory();
  const [query, setQuery] = useState<HistoryListQueryV1>(() =>
    controlledQuery(DEFAULT_HISTORY_QUERY, group)
  );
  const [searchDraft, setSearchDraft] = useState("");
  const [page, setPage] = useState<HistoryPageV1 | undefined>(undefined);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<MessageKey | undefined>(undefined);
  const [detail, setDetail] = useState<HistoryDetailV1 | undefined>(undefined);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<MessageKey | undefined>(undefined);
  const [agentActivity, setAgentActivity] = useState<
    AgentActivitySnapshotViewV1 | null | undefined
  >(undefined);
  const [agentActivityTaskId, setAgentActivityTaskId] = useState<TaskId>();
  const [agentActivityUnavailable, setAgentActivityUnavailable] = useState(false);
  const [mutation, setMutation] = useState<HistoryMutation | undefined>(undefined);
  const [notice, setNotice] = useState<HistoryNotice | undefined>(undefined);
  const mounted = useRef(false);
  const listRequests = useRef(new RequestGeneration());
  const detailRequests = useRef(new RequestGeneration());
  const activityRequests = useRef(new RequestGeneration());
  const mutationRef = useRef<HistoryMutation | undefined>(undefined);
  const detailFocusTask = useRef<TaskId | undefined>(undefined);
  const rowFocusTask = useRef<TaskId | undefined>(undefined);
  const similarInFlight = useRef(false);
  const groupIdentity = group.kind === "other" ? "other" : `project:${group.project_id}`;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      listRequests.current.invalidate();
      detailRequests.current.invalidate();
      activityRequests.current.invalidate();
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
        setListError("history.error.list");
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
      onDetailStateChange?.(taskId, "loading");
    }
    try {
      const nextDetail = await api.get(taskId);
      if (mounted.current && detailRequests.current.isCurrent(generation)) {
        setDetail(nextDetail);
        onDetailChange(nextDetail);
        onDetailStateChange?.(taskId, "ready");
      }
    } catch {
      if (mounted.current && detailRequests.current.isCurrent(generation)) {
        setDetailError("history.error.detail");
        onDetailStateChange?.(taskId, "error");
      }
    } finally {
      if (mounted.current && detailRequests.current.isCurrent(generation)) {
        setDetailLoading(false);
      }
    }
  }, [api, onDetailChange, onDetailStateChange, utilityReady]);

  const loadAgentActivity = useCallback(async (taskId: TaskId) => {
    if (!utilityReady || agentApi === undefined) return;
    const generation = activityRequests.current.begin();
    if (mounted.current) {
      setAgentActivity(undefined);
      setAgentActivityTaskId(undefined);
      setAgentActivityUnavailable(false);
    }
    try {
      const nextActivity = await agentApi.activityForTask(taskId);
      if (mounted.current && activityRequests.current.isCurrent(generation)) {
        setAgentActivity(nextActivity);
        setAgentActivityTaskId(taskId);
      }
    } catch {
      if (mounted.current && activityRequests.current.isCurrent(generation)) {
        setAgentActivity(undefined);
        setAgentActivityTaskId(taskId);
        setAgentActivityUnavailable(true);
      }
    }
  }, [agentApi, utilityReady]);

  useEffect(() => {
    setQuery((current) => {
      const grouped = controlledQuery(current, group);
      return grouped === current && current.page === 1
        ? current
        : Object.freeze({ ...grouped, page: 1 });
    });
  }, [groupIdentity]);

  useEffect(() => {
    if (!utilityReady) {
      listRequests.current.invalidate();
      detailRequests.current.invalidate();
      activityRequests.current.invalidate();
      setListLoading(false);
      setDetailLoading(false);
      setAgentActivity(undefined);
      setAgentActivityTaskId(undefined);
      setAgentActivityUnavailable(false);
      return;
    }
    void loadList(query);
  }, [loadList, query, refreshKey, utilityReady]);

  useEffect(() => {
    if (selectedTaskId === undefined) {
      detailRequests.current.invalidate();
      activityRequests.current.invalidate();
      setDetail(undefined);
      setAgentActivity(undefined);
      setAgentActivityTaskId(undefined);
      setAgentActivityUnavailable(false);
      onDetailChange(undefined);
      onDetailStateChange?.(undefined, "empty");
      setDetailError(undefined);
      setDetailLoading(false);
      detailFocusTask.current = undefined;
      return;
    }
    if (utilityReady) {
      void loadDetail(selectedTaskId);
      if (agentApi === undefined) {
        setAgentActivity(null);
        setAgentActivityTaskId(selectedTaskId);
        setAgentActivityUnavailable(false);
      } else {
        void loadAgentActivity(selectedTaskId);
      }
    }
  }, [
    agentApi,
    loadAgentActivity,
    loadDetail,
    onDetailChange,
    onDetailStateChange,
    refreshKey,
    selectedTaskId,
    utilityReady,
  ]);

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
    onTaskSelected(taskId);
  };

  const backToList = (): void => {
    detailRequests.current.invalidate();
    activityRequests.current.invalidate();
    setAgentActivity(undefined);
    setAgentActivityTaskId(undefined);
    setAgentActivityUnavailable(false);
    onTaskSelected(undefined);
  };

  const createSimilar = useCallback((taskId: TaskId): void => {
    if (!utilityReady || similarInFlight.current || onCreateSimilar === undefined) {
      return;
    }
    similarInFlight.current = true;
    void api.get(taskId).then(
      (nextDetail) => {
        if (!mounted.current) return;
        if (nextDetail.creation_preset === undefined) {
          setNotice({ key: "history.operation.similarFailed" });
          return;
        }
        if (!onCreateSimilar(nextDetail.creation_preset)) {
          setNotice({ key: "history.operation.similarFailed" });
        }
      },
      () => {
        if (mounted.current) {
          setNotice({ key: "history.operation.similarFailed" });
        }
      },
    ).finally(() => {
      similarInFlight.current = false;
    });
  }, [api, onCreateSimilar, utilityReady]);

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
        if (mounted.current) setNotice({ key: mutationFailure(kind) });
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
      setNotice({
        key: "history.notice.imported",
        values: {
          already: counts.already_imported,
          conflicts: counts.conflict,
          imported: counts.imported,
          invalid: counts.invalid,
        },
      });
      void loadList(query);
    },
  );

  const saveVideo = (): void => {
    if (selectedTaskId === undefined) return;
    runMutation("save-video", () => api.saveVideo(selectedTaskId), (result) => {
      if (result.status === "saved") {
        setNotice({
          key: "history.notice.saved",
          values: { name: result.display_name },
        });
      }
    });
  };

  const exportTask = (): void => {
    if (selectedTaskId === undefined) return;
    runMutation("export", () => api.exportTask(selectedTaskId), (result) => {
      if (result.status === "exported") {
        setNotice({
          key: "history.notice.exported",
          values: { name: result.display_name },
        });
      }
    });
  };

  const deleteTask = (): void => {
    if (selectedTaskId === undefined || detail === undefined) return;
    const deletedTitle = detail.summary.title;
    runMutation("delete", () => api.deleteTask(selectedTaskId), (result) => {
      if (result.status !== "deleted") return;
      detailRequests.current.invalidate();
      activityRequests.current.invalidate();
      onTaskSelected(undefined);
      setDetail(undefined);
      onDetailChange(undefined);
      onDetailStateChange?.(undefined, "empty");
      setNotice({
        key: "history.notice.deleted",
        values: { title: deletedTitle },
      });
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
  const activityMatchesDetail =
    selectedTaskId !== undefined &&
    agentActivityTaskId === selectedTaskId &&
    detail?.summary.task_id === selectedTaskId;

  return (
    <section
      aria-labelledby="history-heading"
      className="workbench-band history-band"
      id="history"
    >
      <div className="band-content history-content">
        <header className="section-heading history-heading">
          <div>
            <p className="section-kicker">{t("history.kicker")}</p>
            <h2 id="history-heading">{t("history.heading")}</h2>
          </div>
          <HistoryIcon aria-hidden="true" className="section-icon" size={20} />
        </header>

        {showList ? (
          <HistoryToolbar
            allowImport={group.kind === "other"}
            disabled={controlsDisabled}
            onImport={importHistory}
            onQueryChange={(next) => setQuery(controlledQuery(next, group))}
            onRefresh={() => void loadList(query)}
            onSearchDraftChange={setSearchDraft}
            page={page}
            query={query}
            searchDraft={searchDraft}
          />
        ) : null}
        {notice === undefined ? null : (
          <div className="history-notice" role="status">
            {t(notice.key, notice.values)}
          </div>
        )}

        <div className="history-workbench" data-compact={compact ? "true" : "false"}>
          {showList ? (
            <div className="history-list-pane">
              <HistoryList
                allowImport={group.kind === "other"}
                error={listError === undefined ? undefined : t(listError)}
                loading={listLoading}
                {...(onCreateSimilar === undefined
                  ? {}
                  : { onCreateSimilar: createSimilar })}
                onImport={importHistory}
                onQueryChange={(next) => setQuery(controlledQuery(next, group))}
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
              {...(!activityMatchesDetail || agentActivity === undefined
                ? {}
                : { agentActivity })}
              agentActivityUnavailable={activityMatchesDetail && agentActivityUnavailable}
              detail={detail}
              error={detailError === undefined ? undefined : t(detailError)}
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
              showMedia={false}
            />
          ) : null}
        </div>
      </div>
    </section>
  );
}

function controlledQuery(
  query: HistoryListQueryV1,
  group: HistoryProjectGroupV1,
): HistoryListQueryV1 {
  if (
    query.group?.kind === group.kind &&
    (group.kind === "other" || (
      query.group.kind === "project" &&
      query.group.project_id === group.project_id
    ))
  ) return query;
  return Object.freeze({ ...query, group });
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

function mutationFailure(kind: HistoryMutation): MessageKey {
  switch (kind) {
    case "delete": return "history.operation.deleteFailed";
    case "export": return "history.operation.exportFailed";
    case "import": return "history.operation.importFailed";
    case "save-video": return "history.operation.saveFailed";
  }
}
