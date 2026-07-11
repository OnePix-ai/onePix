import { describe, expect, it } from "vitest";

import { progressEventSchema } from "../src/index.js";

describe("progressEventSchema", () => {
  it.each([0, 1])("accepts the inclusive progress boundary %s", (progress) => {
    expect(
      progressEventSchema.parse({
        eventType: "frame_step",
        progress,
      }),
    ).toEqual({
      eventType: "frame_step",
      progress,
    });
  });

  it.each([-0.01, 1.01])("rejects out-of-range progress %s", (progress) => {
    expect(() =>
      progressEventSchema.parse({
        eventType: "frame_step",
        progress,
      }),
    ).toThrow();
  });

  it("preserves the optional Python progress fields", () => {
    expect(
      progressEventSchema.parse({
        action: "audio",
        eventType: "frame_step",
        extraInfo: "batch 1/2",
        frameCurrent: 1,
        frameTotal: 2,
        progress: 0.25,
        step: 1,
      }),
    ).toEqual({
      action: "audio",
      eventType: "frame_step",
      extraInfo: "batch 1/2",
      frameCurrent: 1,
      frameTotal: 2,
      progress: 0.25,
      step: 1,
    });
  });

  it("does not add validation that the Python model does not have", () => {
    expect(
      progressEventSchema.parse({
        action: "custom-action",
        eventType: "frame_step",
        progress: 0.5,
        step: 99,
      }),
    ).toMatchObject({
      action: "custom-action",
      step: 99,
    });
  });
});
