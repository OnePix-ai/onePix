import { afterEach, beforeEach, vi } from "vitest";
import type { StrictJsonValue } from "@onepix/model-ports";
import { OnePixTextGenerationModel } from "../src/model-bridge.js";

/** Intercept the bounded onePix call. The real port and streaming implementations have separate integration coverage. */
export function captureProposals() {
  const fixture = {
    calls: [] as Array<Record<string,unknown>>,
    finalOutput: undefined as unknown,
    finalOutputs: [] as unknown[],
    error: undefined as unknown,
    errors: [] as unknown[],
    onRun: undefined as (() => void) | undefined,
  };
  beforeEach(() => {
    fixture.calls.length = 0;
    fixture.error = fixture.onRun = fixture.finalOutput = undefined;
    fixture.errors.length = fixture.finalOutputs.length = 0;
    vi.spyOn(OnePixTextGenerationModel.prototype, "generateObject").mockImplementation(async function(this:OnePixTextGenerationModel, request) {
      fixture.calls.push({...request, model:this});
      fixture.onRun?.();
      const error = fixture.errors.length ? fixture.errors.shift() : fixture.error;
      if (error !== undefined) throw error;
      const proposal = fixture.finalOutputs.length ? fixture.finalOutputs.shift() : fixture.finalOutput;
      return {
        finalOutput: proposal as StrictJsonValue,
        usage: {inputTokens:21,outputTokens:9,requests:1,totalTokens:30},
      };
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });
  return fixture;
}
