import { describe, expect, it } from "vitest";
import { readReportedModelId } from "../src/core/reported-model.js";

describe("provider-reported model metadata", () => {
  it("retains a bounded model identifier, including a namespace or version", () => {
    expect(readReportedModelId("studio/model:2026-11")).toBe("studio/model:2026-11");
  });

  it.each([undefined, null, {}, "", "a".repeat(129), "model\nforged", "https://provider.example/?token=secret"])(
    "omits unusable metadata without rejecting a successful response",
    value => expect(readReportedModelId(value)).toBeUndefined(),
  );
});
