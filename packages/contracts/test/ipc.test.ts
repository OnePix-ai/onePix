import { describe, expect, expectTypeOf, it } from "vitest";

import {
  ipcChannels,
  ipcContract,
  type IpcRequest,
  type IpcResponse,
  utilityCommandSchema,
  utilityEventSchema,
} from "../src/index.js";

describe("ipcContract", () => {
  it("keeps the approved channel list closed", () => {
    expect(ipcChannels).toEqual({
      dialogSelectFiles: "dialog:select-files",
      healthGet: "health:get",
      settingsGet: "settings:get",
      settingsUpdate: "settings:update",
      taskCancel: "task:cancel",
      taskResume: "task:resume",
      taskStart: "task:start",
      taskSubscribe: "task:subscribe",
    });
    expect(Object.keys(ipcContract)).toEqual(Object.values(ipcChannels));
  });

  it("rejects unknown task-start request keys while keeping its input opaque", () => {
    expect(
      ipcContract[ipcChannels.taskStart].request.safeParse({
        input: { source: "clip.mov", steps: ["trim", "export"] },
        schema_version: 1,
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.taskStart].request.safeParse({
        input: {},
        schema_version: 1,
        unexpected: true,
      }).success,
    ).toBe(false);
  });

  it("accepts only lower-case onePix task IDs", () => {
    expect(
      ipcContract[ipcChannels.taskCancel].request.safeParse({
        task_id: "task_7f3e",
      }).success,
    ).toBe(true);
    expect(
      ipcContract[ipcChannels.taskCancel].request.safeParse({
        task_id: "Task_7F3E",
      }).success,
    ).toBe(false);
  });

  it("uses strict discriminated success and error responses", () => {
    const response = ipcContract[ipcChannels.taskStart].response;

    expect(
      response.safeParse({ ok: true, value: { task_id: "task_7f3e" } }).success,
    ).toBe(true);
    expect(
      response.safeParse({
        error: { code: "TASK_REJECTED", message: "Task cannot start" },
        ok: false,
      }).success,
    ).toBe(true);
    expect(
      response.safeParse({ ok: true, value: { task_id: "task_7f3e" }, extra: true })
        .success,
    ).toBe(false);
    expect(
      response.safeParse({ error: { code: "TASK_REJECTED" }, ok: false }).success,
    ).toBe(false);
  });

  it("keeps request and response types tied to known channel literals", () => {
    expectTypeOf<keyof typeof ipcContract>().toEqualTypeOf<
      (typeof ipcChannels)[keyof typeof ipcChannels]
    >();
    expectTypeOf<string>().not.toMatchTypeOf<keyof typeof ipcContract>();

    type StartRequest = IpcRequest<typeof ipcChannels.taskStart>;
    type StartResponse = IpcResponse<typeof ipcChannels.taskStart>;

    expectTypeOf<StartRequest>().toMatchTypeOf<{
      input: Record<string, unknown>;
      schema_version: 1;
    }>();
    expectTypeOf<Extract<StartResponse, { ok: true }>>().toMatchTypeOf<{
      ok: true;
    }>();
    expectTypeOf<Extract<StartResponse, { ok: false }>>().toMatchTypeOf<{
      ok: false;
    }>();

  });
});

describe("utility schemas", () => {
  const envelope = {
    request_id: "request_7f3e",
    schema_version: 1,
    timestamp: "2026-07-11T12:34:56.000Z",
  };

  it.each([
    { ...envelope, type: "health.check" },
    { ...envelope, task_id: "task_7f3e", type: "task.cancel" },
    { ...envelope, task_id: "task_7f3e", type: "task.resume" },
    {
      ...envelope,
      input: { source: "clip.mov" },
      task_id: "task_7f3e",
      type: "task.start",
    },
    { ...envelope, type: "utility.shutdown" },
  ])("accepts the utility command %s", (command) => {
    expect(utilityCommandSchema.safeParse(command).success).toBe(true);
  });

  it.each([
    { ...envelope, type: "health.ready" },
    { ...envelope, type: "health.pong" },
    {
      ...envelope,
      event: { event_type: "frame_step", progress: 0.25 },
      task_id: "task_7f3e",
      type: "task.event",
    },
    { ...envelope, task_id: "task_7f3e", type: "task.interrupted" },
    {
      ...envelope,
      error: { code: "INVALID_COMMAND", message: "Unsupported command" },
      type: "utility.error",
    },
  ])("accepts the utility event %s", (event) => {
    expect(utilityEventSchema.safeParse(event).success).toBe(true);
  });

  it("rejects malformed, unversioned, and extended utility messages", () => {
    expect(
      utilityCommandSchema.safeParse({
        ...envelope,
        extra: true,
        type: "health.check",
      }).success,
    ).toBe(false);
    expect(
      utilityEventSchema.safeParse({
        ...envelope,
        timestamp: "not-a-timestamp",
        type: "health.ready",
      }).success,
    ).toBe(false);
    expect(
      utilityEventSchema.safeParse({
        ...envelope,
        schema_version: 2,
        type: "health.ready",
      }).success,
    ).toBe(false);
  });
});
