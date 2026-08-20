import type { TaskTemplateRecordV1 } from "@onepix/domain";

export interface TaskTemplateEntryRequest {
  readonly requestId: number;
  readonly template: TaskTemplateRecordV1;
}

export function taskTemplateEntryRequest(
  template: TaskTemplateRecordV1,
  requestId: number,
): TaskTemplateEntryRequest {
  if (!Number.isSafeInteger(requestId) || requestId < 1) {
    throw new TypeError("Invalid task template request ID");
  }
  return Object.freeze({ requestId, template });
}
