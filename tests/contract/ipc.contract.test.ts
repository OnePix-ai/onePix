import { describe, expect, it } from "vitest";

import {
  ipcChannels,
  ipcContract,
  utilityCommandSchema,
  utilityEventSchema,
} from "../../packages/contracts/src/index.js";

describe("desktop IPC contract exports", () => {
  it("exports descriptors for every fixed IPC channel", () => {
    expect(Object.keys(ipcContract)).toEqual(Object.values(ipcChannels));

    for (const descriptor of Object.values(ipcContract)) {
      expect(descriptor.request).toBeDefined();
      expect(descriptor.response).toBeDefined();
    }
  });

  it("keeps the task subscription event schema alongside its descriptor", () => {
    expect(ipcContract[ipcChannels.taskSubscribe].event?.safeParse({
      event: { event_type: "frame_step", progress: 0.5 },
      task_id: "task_7f3e",
    }).success).toBe(true);
  });

  it("exports utility schemas through the package boundary", () => {
    expect(
      utilityCommandSchema.safeParse({
        request_id: "request_7f3e",
        schema_version: 1,
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "health.check",
      }).success,
    ).toBe(true);
    expect(
      utilityEventSchema.safeParse({
        request_id: "request_7f3e",
        schema_version: 1,
        timestamp: "2026-07-11T12:34:56.000Z",
        type: "health.pong",
      }).success,
    ).toBe(true);
  });
});
