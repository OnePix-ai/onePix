import { describe, expect, it } from "vitest";

import { ipcChannels, ipcContract } from "../src/index.js";

const TASK_ID = "task_resource_usage";
const USAGE = {
  active_execution_ms: 125,
  cache_eligible_lookups: 4,
  cache_hits: 3,
  first_response_ms: 42,
  generation_requests: 2,
  input_tokens: 120,
  output_tokens: 48,
  schema_version: 1 as const,
  token_reporting: "complete" as const,
};

describe("task resource usage IPC contract", () => {
  it("exposes one fixed closed channel with an opaque task request", () => {
    expect(ipcChannels.taskResourceUsage).toBe("task:resource-usage");
    const contract = ipcContract[ipcChannels.taskResourceUsage];

    expect(contract.request.safeParse({ task_id: TASK_ID }).success).toBe(true);
    expect(contract.request.safeParse({
      root_path: "/Users/example/private-task",
      task_id: TASK_ID,
    }).success).toBe(false);
    expect(contract.request.safeParse({ task_id: "/private/task" }).success).toBe(false);
  });

  it("accepts only the strict aggregate and rejects provider or path provenance", () => {
    const contract = ipcContract[ipcChannels.taskResourceUsage];

    expect(contract.response.safeParse({ ok: true, value: USAGE }).success).toBe(true);
    for (const unsafe of [
      { ...USAGE, provider_request: { id: "provider-request-1" } },
      { ...USAGE, raw_response: { usage: { prompt_tokens: 120 } } },
      { ...USAGE, task_path: "/Users/example/private-task" },
    ]) {
      expect(contract.response.safeParse({ ok: true, value: unsafe }).success).toBe(false);
    }
  });
});
