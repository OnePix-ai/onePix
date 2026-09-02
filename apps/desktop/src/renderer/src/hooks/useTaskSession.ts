import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { TaskSessionId } from "@onepix/domain";
import { useCallback, useEffect, useRef, useState } from "react";

import type { TaskSessionApi } from "../../../preload/task-session-api.js";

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
  readonly error: { readonly code: string; readonly retryable: boolean } | undefined;
  readonly operation: TaskSessionOperation | undefined;
  readonly refresh: () => Promise<void>;
  readonly run: (
    operation: Exclude<TaskSessionOperation, "loading">,
    invoke: (detail: TaskSessionDetailViewV1) => Promise<TaskSessionDetailViewV1>,
  ) => Promise<TaskSessionDetailViewV1 | undefined>;
}

export function useTaskSession(
  api: TaskSessionApi,
  taskSessionId: TaskSessionId,
  utilityReady: boolean,
): TaskSessionState {
  const [detail, setDetail] = useState<TaskSessionDetailViewV1 | undefined>(undefined);
  const [error, setError] = useState<TaskSessionState["error"]>(undefined);
  const [operation, setOperation] = useState<TaskSessionOperation | undefined>(undefined);
  const generation = useRef(0);
  const loadGeneration = useRef(0);
  const operationGeneration = useRef(0);
  const detailRef = useRef<TaskSessionDetailViewV1 | undefined>(undefined);

  const accept = useCallback((next: TaskSessionDetailViewV1): void => {
    const current = detailRef.current;
    if (current !== undefined && next.revision < current.revision) return;
    detailRef.current = next;
    setDetail(next);
    setError(undefined);
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    if (!utilityReady) {
      setError({ code: "unavailable", retryable: true });
      return;
    }
    const lifecycle = generation.current;
    const request = ++loadGeneration.current;
    setOperation("loading");
    setError(undefined);
    try {
      const next = await loadCompleteTaskSession(api, taskSessionId);
      if (generation.current === lifecycle && loadGeneration.current === request) accept(next);
    } catch (candidate) {
      if (generation.current === lifecycle && loadGeneration.current === request) {
        setError(publicError(candidate));
      }
    } finally {
      if (generation.current === lifecycle && loadGeneration.current === request) {
        setOperation(undefined);
      }
    }
  }, [accept, api, taskSessionId, utilityReady]);

  useEffect(() => {
    detailRef.current = undefined;
    setDetail(undefined);
    const lifecycle = ++generation.current;
    let dispose = (): void => undefined;
    if (utilityReady) {
      try {
        dispose = api.subscribe(taskSessionId, () => {
          if (generation.current === lifecycle) void refresh();
        });
      } catch (candidate) {
        setError(publicError(candidate));
      }
    }
    void refresh();
    return () => {
      generation.current += 1;
      loadGeneration.current += 1;
      operationGeneration.current += 1;
      dispose();
    };
  }, [accept, api, refresh, taskSessionId, utilityReady]);

  const run = useCallback(async (
    nextOperation: Exclude<TaskSessionOperation, "loading">,
    invoke: (current: TaskSessionDetailViewV1) => Promise<TaskSessionDetailViewV1>,
  ): Promise<TaskSessionDetailViewV1 | undefined> => {
    const current = detailRef.current;
    if (
      current === undefined ||
      (operation !== undefined && nextOperation !== "cancelling")
    ) return undefined;
    const lifecycle = generation.current;
    const request = ++operationGeneration.current;
    setOperation(nextOperation);
    setError(undefined);
    try {
      const next = await invoke(current);
      if (generation.current === lifecycle && operationGeneration.current === request) {
        accept(next);
        if (next.conversation_next_cursor !== undefined) void refresh();
      }
      return next;
    } catch (candidate) {
      if (generation.current === lifecycle && operationGeneration.current === request) {
        setError(publicError(candidate));
      }
      return undefined;
    } finally {
      if (generation.current === lifecycle && operationGeneration.current === request) {
        setOperation(undefined);
      }
    }
  }, [accept, operation, refresh]);

  return { detail, error, operation, refresh, run };
}

async function loadCompleteTaskSession(
  api: TaskSessionApi,
  taskSessionId: TaskSessionId,
): Promise<TaskSessionDetailViewV1> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const first = await api.get({
      conversation_page_size: 100,
      schema_version: 1,
      task_session_id: taskSessionId,
    });
    const conversation = [...first.conversation];
    const cursors = new Set<number>();
    let cursor = first.conversation_next_cursor;
    let consistent = true;
    while (cursor !== undefined) {
      if (cursors.has(cursor)) throw new Error("task_session_conversation_cursor_cycle");
      cursors.add(cursor);
      const page = await api.get({
        conversation_after_sequence: cursor,
        conversation_page_size: 100,
        schema_version: 1,
        task_session_id: taskSessionId,
      });
      if (page.revision !== first.revision) {
        consistent = false;
        break;
      }
      conversation.push(...page.conversation);
      cursor = page.conversation_next_cursor;
    }
    if (consistent) {
      const { conversation_next_cursor: _cursor, ...detail } = first;
      return { ...detail, conversation };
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
