import { describe, expect, it } from "vitest";

import {
  progressEventSchema as domainProgressEventSchema,
  taskIdSchema as domainTaskIdSchema,
} from "@onepix/domain";

import { ipcChannels, ipcContract, progressEventSchema, taskIdSchema } from "../src/index.js";

describe("progressEventSchema", () => {
  it("re-exports the Domain-owned schema objects", () => {
    expect(progressEventSchema).toBe(domainProgressEventSchema);
    expect(taskIdSchema).toBe(domainTaskIdSchema);
    expect(ipcContract[ipcChannels.taskCancel].request.shape.task_id).toBe(
      domainTaskIdSchema,
    );
  });

  it("accepts the Python snake_case event shape and rejects camelCase aliases", () => {
    const pythonEvent = progressEventSchema.safeParse({
      action: "audio",
      event_type: "frame_step",
      extra_info: "batch 1/2",
      frame_current: 1,
      frame_total: 2,
      progress: 0.25,
      step: 1,
    });
    const camelCaseEvent = progressEventSchema.safeParse({
      action: "audio",
      eventType: "frame_step",
      extraInfo: "batch 1/2",
      frameCurrent: 1,
      frameTotal: 2,
      progress: 0.25,
      step: 1,
    });

    expect(pythonEvent.success).toBe(true);
    expect(camelCaseEvent.success).toBe(false);
  });

  it.each([0, 1])("accepts the inclusive progress boundary %s", (progress) => {
    expect(
      progressEventSchema.parse({
        event_type: "frame_step",
        progress,
      }),
    ).toEqual({
      event_type: "frame_step",
      progress,
    });
  });

  it.each([-0.01, 1.01])("rejects out-of-range progress %s", (progress) => {
    expect(() =>
      progressEventSchema.parse({
        event_type: "frame_step",
        progress,
      }),
    ).toThrow();
  });

  it("preserves the optional Python progress fields", () => {
    expect(
      progressEventSchema.parse({
        action: "audio",
        event_type: "frame_step",
        extra_info: "batch 1/2",
        frame_current: 1,
        frame_total: 2,
        progress: 0.25,
        step: 1,
      }),
    ).toEqual({
      action: "audio",
      event_type: "frame_step",
      extra_info: "batch 1/2",
      frame_current: 1,
      frame_total: 2,
      progress: 0.25,
      step: 1,
    });
  });

  it("preserves legacy null optional progress fields", () => {
    expect(
      progressEventSchema.parse({
        action: null,
        event_type: "frame_step",
        extra_info: null,
        frame_current: null,
        frame_total: null,
        progress: 0.25,
        step: null,
      }),
    ).toEqual({
      action: null,
      event_type: "frame_step",
      extra_info: null,
      frame_current: null,
      frame_total: null,
      progress: 0.25,
      step: null,
    });
  });

  it("does not add validation that the Python model does not have", () => {
    expect(
      progressEventSchema.parse({
        action: "custom-action",
        event_type: "frame_step",
        progress: 0.5,
        step: 99,
      }),
    ).toMatchObject({
      action: "custom-action",
      step: 99,
    });
  });
});
