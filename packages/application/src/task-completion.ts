import type { TaskId } from "@onepix/domain";

export interface TaskCompletionPort {
  complete(taskId: TaskId, revalidate: () => Promise<void>): Promise<void>;
}
