import type { TaskSessionId } from "@onepix/domain";

export function newTaskSessionId(): TaskSessionId {
  return `task_session_${crypto.randomUUID().replaceAll("-", "").slice(0, 26)}`;
}

export function newTaskSessionOperationId(): `task_session_operation_${string}` {
  return `task_session_operation_${crypto.randomUUID().replaceAll("-", "").slice(0, 26)}`;
}
