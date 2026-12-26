import type {
  TaskSessionDetailViewV1,
  TaskSessionSubscriptionEventV1,
} from "@onepix/contracts";
import { artifactRefSchema, type TaskConversationEventV1, type TaskSessionId } from "@onepix/domain";
import { useCallback, useEffect, useRef, useState } from "react";

import type { TaskSessionApi } from "../../../preload/task-session-api.js";
import type { OnePixApi } from "../../../preload/api.js";

export type TaskSessionOperation =
  | "approving"
  | "cancelling"
  | "generating"
  | "loading"
  | "rejecting"
  | "sending"
  | "updating";

export interface TaskSessionState {
  readonly detail: TaskSessionDetailViewV1 | undefined;
  /** Display-only first page. Mutations and external authority consume detail. */
  readonly loadingDetail: TaskSessionDetailViewV1 | undefined;
  readonly error: { readonly code: string; readonly retryable: boolean; readonly operation?: Exclude<TaskSessionOperation,"loading">; readonly afterSequence?: number } | undefined;
  readonly operation: TaskSessionOperation | undefined;
  readonly refresh: () => Promise<void>;
  readonly run: (
    operation: Exclude<TaskSessionOperation, "loading">,
    invoke: (detail: TaskSessionDetailViewV1) => Promise<TaskSessionDetailViewV1>,
  ) => Promise<TaskSessionDetailViewV1 | undefined>;
  readonly streamingReply: TaskSessionStreamingReply | undefined;
  /** Display-only events since the last complete detail snapshot. */
  readonly progress: readonly TaskConversationEventV1[];
}

export interface TaskSessionStreamingReply {
  readonly operationId: string;
  readonly text: string;
  readonly turnSequence: number;
}

interface TaskSessionStreamingReplyState extends TaskSessionStreamingReply {
  readonly deltaSequence: number;
}

export function useTaskSession(
  api: TaskSessionApi,
  taskSessionId: TaskSessionId,
  utilityReady: boolean,
  tasks?: Pick<OnePixApi["task"], "subscribe">,
): TaskSessionState {
  const [detail, setDetail] = useState<TaskSessionDetailViewV1 | undefined>(undefined);
  const [loadingDetail, setLoadingDetail] = useState<TaskSessionDetailViewV1 | undefined>(undefined);
  const [error, setError] = useState<TaskSessionState["error"]>(undefined);
  const [operation, setOperation] = useState<TaskSessionOperation | undefined>(undefined);
  const [progress, setProgress] = useState<readonly TaskConversationEventV1[]>([]);
  const [streamingReply, setStreamingReply] = useState<
    TaskSessionStreamingReplyState | undefined
  >(
    undefined,
  );
  const [refreshRequired, setRefreshRequired] = useState(false);
  const refreshRequiredRef = useRef(false);
  const generation = useRef(0);
  const fullLoad = useRef<{ lifecycle: number; dirty: boolean; promise: Promise<void> } | undefined>(undefined);
  const operationGeneration = useRef(0);
  const detailRef = useRef<TaskSessionDetailViewV1 | undefined>(undefined);
  const streamingReplyRef = useRef<TaskSessionStreamingReplyState | undefined>(undefined);

  const updateStreamingReply = useCallback((
    next: TaskSessionStreamingReplyState | undefined,
  ): void => {
    streamingReplyRef.current = next;
    setStreamingReply(next);
  }, []);

  const accept = useCallback((next: TaskSessionDetailViewV1, previous?: { atStart: TaskSessionDetailViewV1 | undefined }): void => {
    if (next.task_session_id !== taskSessionId) return;
    const current = detailRef.current;
    // The send acknowledgement and the subsequent running publication can
    // share a revision and a last message. An older in-flight read or ACK
    // must not clear the live phase. A fresh terminal publication still wins.
    const lateIdle = previous && previous.atStart !== current &&
      (current?.phase === "running" || current?.phase === "planning") && next.phase === "conversing" &&
      current.revision === next.revision && current.creation?.aggregate_revision === next.creation?.aggregate_revision &&
      lastConversationSequence(current) === lastConversationSequence(next);
    if (current !== undefined && (
      lateIdle ||
      next.revision < current.revision ||
      current.creation && next.creation && next.creation.aggregate_revision < current.creation.aggregate_revision ||
      next.revision === current.revision && lastConversationSequence(next) < lastConversationSequence(current)
    )) {
      // The first detail read can arrive after a newer publication without version history.
      if (current.series_episode_versions === undefined && next.series_episode_versions !== undefined) {
        const enriched = { ...current, series_episode_versions: next.series_episode_versions };
        detailRef.current = enriched;
        setDetail(enriched);
      }
      return;
    }
    const accepted = next.series_episode_versions === undefined && current?.series_episode_versions !== undefined
      ? { ...next, series_episode_versions: current.series_episode_versions }
      : next;
    refreshRequiredRef.current = false;
    setRefreshRequired(false);
    detailRef.current = accepted;
    // The authoritative snapshot may already include some or all of a live
    // burst. A stale read cannot roll the live display back during a run.
    setProgress(rows => {
      if (!rows.length) return rows;
      if (accepted.phase !== "running" && accepted.phase !== "planning") return [];
      const last = lastConversationSequence(accepted);
      return rows.filter(row => row.sequence > last);
    });
    setLoadingDetail(undefined);
    setDetail(accepted);
    setError(undefined);
    const live = streamingReplyRef.current;
    if (live !== undefined) {
      const terminal = terminalAfterTurn(next, live.turnSequence);
      if (terminal === "reply" || terminal === "superseded") {
        updateStreamingReply(undefined);
      }
    }
  }, [taskSessionId, updateStreamingReply]);

  const refreshComplete = useCallback((): Promise<void> => {
    if (!utilityReady) return Promise.resolve();
    const lifecycle = generation.current;
    refreshRequiredRef.current = true;
    setRefreshRequired(true);
    const running = fullLoad.current;
    if (running?.lifecycle === lifecycle) {
      running.dirty = true;
      return running.promise;
    }
    const entry = { lifecycle, dirty: false, promise: Promise.resolve() };
    fullLoad.current = entry;
    entry.promise = (async () => {
      try {
        do {
          entry.dirty = false;
          const atStart = detailRef.current;
          const next = await loadCompleteTaskSession(
            api,
            taskSessionId,
            () => generation.current === lifecycle,
            first => {
              if (generation.current === lifecycle && detailRef.current === undefined) setLoadingDetail(first);
            },
          );
          if (generation.current !== lifecycle) return;
          if (!entry.dirty) accept(next, {atStart});
        } while (entry.dirty);
      } finally {
        if (fullLoad.current === entry) fullLoad.current = undefined;
      }
    })();
    return entry.promise;
  }, [accept, api, taskSessionId, utilityReady]);

  const acceptSubscription = useCallback((event: TaskSessionSubscriptionEventV1): void => {
    if (event.task_session_id !== taskSessionId) return;
    if ("progress" in event) {
      const row = event.progress, current = detailRef.current;
      if (row.task_session_id !== taskSessionId ||
          (row.payload.type !== "creation.stage" && row.payload.type !== "assistant.reply") ||
          (current && row.sequence <= lastConversationSequence(current))) return;
      setProgress(rows => {
        if (rows.some(prior => prior.event_id === row.event_id || prior.sequence === row.sequence)) return rows;
        return [...rows, row].sort((a,b) => a.sequence - b.sequence).slice(-500);
      });
      return;
    }
    if ("detail" in event) {
      if (hasTaskSessionPages(event.detail)) {
        const lifecycle = generation.current;
        void refreshComplete().catch(candidate => {
          if (generation.current === lifecycle) setError(refreshRequiredRef.current
            ? { code: "refresh_required", retryable: true }
            : publicError(candidate));
        });
      } else {
        // A series version or a queued message can change without a new task revision.
        if (fullLoad.current?.lifecycle === generation.current && (event.detail.series_iteration ||
            event.detail.creation_series_queue || detailRef.current?.creation_series_queue)) fullLoad.current.dirty = true;
        accept(event.detail);
      }
      return;
    }
    const currentDetail = detailRef.current;
    if (currentDetail === undefined || terminalAfterTurn(
      currentDetail,
      event.turn_sequence,
    ) !== undefined) return;
    const owner = currentDetail.conversation.find(({ sequence, payload }) =>
      sequence === event.turn_sequence && payload.type === "user.message"
    );
    if (owner === undefined) return;
    const current = streamingReplyRef.current;
    if (current === undefined || current.operationId !== event.operation_id) {
      if (event.delta_sequence !== 0) return;
      updateStreamingReply({
        deltaSequence: 0,
        operationId: event.operation_id,
        text: event.text,
        turnSequence: event.turn_sequence,
      });
      return;
    }
    if (
      current.turnSequence !== event.turn_sequence ||
      event.delta_sequence !== current.deltaSequence + 1
    ) return;
    updateStreamingReply({
      ...current,
      deltaSequence: event.delta_sequence,
      text: `${current.text}${event.text}`,
    });
  }, [accept, refreshComplete, taskSessionId, updateStreamingReply]);

  const refresh = useCallback(async (): Promise<void> => {
    if (!utilityReady) {
      setError({ code: "unavailable", retryable: true });
      return;
    }
    const lifecycle = generation.current;
    const action = operationGeneration.current;
    setOperation("loading");
    setError(undefined);
    try {
      await refreshComplete();
    } catch (candidate) {
      if (generation.current === lifecycle) setError(refreshRequiredRef.current
            ? { code: "refresh_required", retryable: true }
            : publicError(candidate));
    } finally {
      if (generation.current === lifecycle && operationGeneration.current === action) setOperation(undefined);
    }
  }, [refreshComplete, utilityReady]);

  useEffect(() => {
    refreshRequiredRef.current = false;
    setRefreshRequired(false);
    detailRef.current = undefined;
    streamingReplyRef.current = undefined;
    setDetail(undefined);
    setLoadingDetail(undefined);
    setStreamingReply(undefined);
    setProgress([]);
    const lifecycle = ++generation.current;
    let dispose = (): void => undefined;
    if (utilityReady) {
      try {
        dispose = api.subscribe(taskSessionId, (event) => {
          if (generation.current === lifecycle) acceptSubscription(event);
        });
      } catch (candidate) {
        setError(publicError(candidate));
      }
    }
    void refresh();
    return () => {
      generation.current += 1;
      if (fullLoad.current?.lifecycle === lifecycle) fullLoad.current = undefined;
      operationGeneration.current += 1;
      dispose();
    };
  }, [acceptSubscription, api, refresh, taskSessionId, utilityReady]);

  const terminalRunIdentity = detail?.runs.filter(run => run.selected).map(run => run.task_id).join("|") ?? "";
  useEffect(() => {
    if (!utilityReady || !tasks?.subscribe) return;
    let active = true;
    const lifecycle = generation.current;
    const timers = new Set<number>(), handled = new Set<string>();
    const disposers: (() => void)[] = [];
    for (const run of detailRef.current?.runs.filter(value => value.selected) ?? []) {
      try {
        disposers.push(tasks.subscribe(run.task_id, event => {
          if (!active || event.event_type !== "completed" || handled.has(run.task_id)) return;
          handled.add(run.task_id);
          const output = event.output;
          const parsed = artifactRefSchema.safeParse(output && typeof output === "object" && !Array.isArray(output) ? output.final_video : undefined);
          const expected = parsed.success && parsed.data.kind === "video" && parsed.data.task_id === run.task_id ? parsed.data : undefined;
          const deadline = Date.now() + 60_000;
          let attempts = 0;
          const current = () => active && generation.current === lifecycle && detailRef.current?.runs.some(value => value.selected && value.task_id === run.task_id);
          const read = async (): Promise<void> => {
            if (!current()) return;
            if (Date.now() >= deadline) { setError({ code: "refresh_required", retryable: true }); return; }
            attempts++;
            try { await refreshComplete(); } catch { /* Retry reads only; the original execution is already terminal. */ }
            if (!current()) return;
            const latest = detailRef.current;
            const completed = latest?.runs.some(value => value.selected && value.task_id === run.task_id && value.status === "completed");
            const adopted = !expected || latest?.creation_document?.artifacts.some(artifact => {
              const ref = artifactRefSchema.safeParse(artifact.content);
              return ref.success && ref.data.task_id === expected.task_id && ref.data.id === expected.id && ref.data.digest === expected.digest && ref.data.kind === expected.kind;
            });
            if (completed && adopted) return;
            refreshRequiredRef.current = true;
            setRefreshRequired(true);
            if (attempts >= 12 || Date.now() >= deadline) { setError({ code: "refresh_required", retryable: true }); return; }
            const timer = window.setTimeout(() => { timers.delete(timer); void read(); }, Math.min(2000, deadline - Date.now()));
            timers.add(timer);
          };
          void read();
        }));
      } catch { /* Existing session subscriptions still provide the primary view. */ }
    }
    return () => { active = false; for (const timer of timers) window.clearTimeout(timer); for (const dispose of disposers) dispose(); };
  }, [refreshComplete, tasks, taskSessionId, terminalRunIdentity, utilityReady]);

  const run = useCallback(async (
    nextOperation: Exclude<TaskSessionOperation, "loading">,
    invoke: (current: TaskSessionDetailViewV1) => Promise<TaskSessionDetailViewV1>,
  ): Promise<TaskSessionDetailViewV1 | undefined> => {
    const current = detailRef.current;
    if (
      current === undefined ||
      refreshRequiredRef.current ||
      (operation !== undefined && nextOperation !== "cancelling")
    ) return undefined;
    const lifecycle = generation.current;
    const request = ++operationGeneration.current;
    if (nextOperation === "sending" || nextOperation === "generating") {
      updateStreamingReply(undefined);
    }
    setOperation(nextOperation);
    setError(undefined);
    try {
      const next = await invoke(current);
      if (generation.current !== lifecycle || operationGeneration.current !== request) return undefined;
      if (next.task_session_id !== current.task_session_id) throw Error("task_session_refresh_identity_mismatch");
      if (hasTaskSessionPages(next)) {
        try {
          await refreshComplete();
        } catch {
          // The mutation is already committed. Recover by reading, never invoking it again.
          if (generation.current === lifecycle && operationGeneration.current === request) {
            setError({ code: "refresh_required", retryable: true });
            return next;
          }
          return undefined;
        }
      } else accept(next, {atStart:current});
      if (generation.current !== lifecycle || operationGeneration.current !== request) return undefined;
      return detailRef.current;
    } catch (candidate) {
      if (generation.current === lifecycle && operationGeneration.current === request) {
        if(publicError(candidate).code === "conflict") await refreshComplete().catch(() => undefined);
        setError({...publicError(candidate), operation:nextOperation, afterSequence:lastConversationSequence(current)});
      }
      return undefined;
    } finally {
      if (generation.current === lifecycle && operationGeneration.current === request) {
        setOperation(undefined);
      }
    }
  }, [accept, operation, refreshComplete, updateStreamingReply]);

  return { detail, loadingDetail, error, operation: operation ?? (refreshRequired ? "loading" : undefined), refresh, run, streamingReply, progress };
}

export function hasTaskSessionPages(detail: TaskSessionDetailViewV1): boolean {
  return detail.conversation_next_cursor !== undefined ||
    detail.creation?.artifact_previews.next_cursor !== undefined ||
    detail.creation?.confirmations.next_cursor !== undefined ||
    detail.creation?.pending_review?.artifacts.next_cursor !== undefined ||
    detail.creation?.confirmations.items.some(review => review.artifacts.next_cursor !== undefined) === true;
}

function lastConversationSequence(detail: TaskSessionDetailViewV1): number {
  return detail.conversation.reduce(
    (latest, event) => Math.max(latest, event.sequence),
    -1,
  );
}

function terminalAfterTurn(
  detail: TaskSessionDetailViewV1,
  turnSequence: number,
): "failure" | "reply" | "superseded" | undefined {
  for (const event of detail.conversation) {
    if (event.sequence <= turnSequence) continue;
    if (event.payload.type === "assistant.reply") return "reply";
    if (event.payload.type === "assistant.failure") return "failure";
    if (event.payload.type === "user.message") return "superseded";
  }
  return undefined;
}

export async function loadCompleteTaskSession(
  api: TaskSessionApi,
  taskSessionId: TaskSessionId,
  current: () => boolean,
  onFirstPage?: (page: TaskSessionDetailViewV1) => void,
): Promise<TaskSessionDetailViewV1> {
  let pagesRead = 0;
  const read = async (request: Parameters<TaskSessionApi["get"]>[0]) => {
    if (pagesRead++ >= 1000) throw Error("task_session_refresh_page_limit");
    if (!current()) throw Error("task_session_refresh_superseded");
    const page = await api.get(request);
    if (page.task_session_id !== taskSessionId) throw Error("task_session_refresh_identity_mismatch");
    if (!current()) throw Error("task_session_refresh_superseded");
    return page;
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const first = await read({
      conversation_latest: true,
      conversation_page_size: 100,
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    if (hasTaskSessionPages(first)) onFirstPage?.(first);
    // Only cursor collections are accumulated; the displayed page stays untouched.
    const creation = first.creation === undefined ? undefined : structuredClone(first.creation);
    const conversation = [...first.conversation];
    const cursors = new Set<number>();
    let cursor = first.conversation_next_cursor;
    let consistent = true;
    while (cursor !== undefined) {
      if (cursors.has(cursor)) throw new Error("task_session_conversation_cursor_cycle");
      cursors.add(cursor);
      const page = await read({
        conversation_after_sequence: cursor,
        conversation_page_size: 100,
        schema_version: 1,
        task_session_id: taskSessionId,
      });
      if (page.revision !== first.revision || page.creation?.aggregate_revision !== first.creation?.aggregate_revision) {
        consistent = false;
        break;
      }
      conversation.push(...page.conversation);
      cursor = page.conversation_next_cursor;
    }
    if (consistent && creation) {
      const view = creation;
      const readPage = async (extra: Partial<Parameters<TaskSessionApi["get"]>[0]>) => {
        const page = await read({schema_version:1,task_session_id:taskSessionId,...extra});
        if(page.revision!==first.revision || page.creation?.aggregate_revision!==view.aggregate_revision) {
          consistent=false; return undefined;
        }
        return page.creation;
      };
      const seen = new Set<string>();
      let previewCursor=view.artifact_previews.next_cursor;
      while(consistent && previewCursor){
        const key=`preview:${previewCursor.next_index}`;
        if(seen.has(key))throw Error("creation_page_cursor_cycle");seen.add(key);
        const page=await readPage({artifact_preview_cursor:previewCursor});if(!page)break;
        view.artifact_previews.items.push(...page.artifact_previews.items);
        previewCursor=page.artifact_previews.next_cursor;
      }
      let confirmationPage=view.confirmations;
      let confirmationLocation: typeof view.confirmations.next_cursor;
      let includePending=true;
      while(consistent){
        const targets=[...(includePending&&view.pending_review?[view.pending_review]:[]),...confirmationPage.items];
        let cursors=targets.flatMap(review=>review.artifacts.next_cursor?[review.artifacts.next_cursor]:[]);
        while(consistent&&cursors.length){
          const key=JSON.stringify(cursors);if(seen.has(key))throw Error("creation_page_cursor_cycle");seen.add(key);
          const page=await readPage({...(confirmationLocation?{confirmation_cursor:confirmationLocation}:{}),review_artifact_cursors:cursors});if(!page)break;
          const requested=new Set(cursors.map(cursor=>cursor.review_id));
          for(const target of targets){
            if(!requested.has(target.id))continue;
            const next=[page.pending_review,...page.confirmations.items].find(review=>review?.id===target.id);
            if(!next)throw Error("creation_review_page_missing");
            target.artifacts.items.push(...next.artifacts.items);
            target.artifacts.next_cursor=next.artifacts.next_cursor;
          }
          cursors=targets.flatMap(review=>review.artifacts.next_cursor?[review.artifacts.next_cursor]:[]);
        }
        if(!consistent||!confirmationPage.next_cursor)break;
        confirmationLocation=confirmationPage.next_cursor;
        const key=`confirmation:${confirmationLocation.next_index}`;
        if(seen.has(key))throw Error("creation_page_cursor_cycle");seen.add(key);
        const page=await readPage({confirmation_cursor:confirmationLocation});if(!page)break;
        confirmationPage=page.confirmations;
        view.confirmations.items.push(...confirmationPage.items);
        includePending=false;
      }
      delete view.artifact_previews.next_cursor;
      delete view.confirmations.next_cursor;
    }
    if (consistent) {
      const { conversation_next_cursor: _cursor, ...detail } = first;
      return { ...detail, ...(creation ? { creation } : {}), conversation };
    }
  }
  throw Object.assign(new Error("task_session_conversation_changed"), {
    code: "conflict",
    retryable: true,
  });
}

function publicError(candidate: unknown): { readonly code: string; readonly retryable: boolean } {
  if (typeof candidate === "object" && candidate !== null) {
    const code = "code" in candidate && typeof candidate.code === "string"
      ? candidate.code
      : "internal_error";
    const retryable = "retryable" in candidate && typeof candidate.retryable === "boolean"
      ? candidate.retryable
      : true;
    return { code, retryable };
  }
  return { code: "internal_error", retryable: true };
}
