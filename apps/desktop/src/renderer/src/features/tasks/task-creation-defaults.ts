import {
  taskCreationDefaultsSchema,
  type TaskCreationDefaultsV1,
} from "@onepix/contracts/task-creation";

export function safeTaskCreationDefaults(
  value: unknown,
): TaskCreationDefaultsV1 | undefined {
  const result = taskCreationDefaultsSchema.safeParse(value);
  return result.success ? result.data : undefined;
}
