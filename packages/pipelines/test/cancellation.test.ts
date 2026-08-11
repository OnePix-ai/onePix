import { describe, expect, it } from "vitest";

import { isCancellation } from "../src/cancellation.js";

describe("Pipeline cancellation", () => {
  it("recognizes a DOM AbortError before the caller signal is aborted", () => {
    const signal = new AbortController().signal;

    expect(signal.aborted).toBe(false);
    expect(
      isCancellation(new DOMException("cancelled", "AbortError"), signal),
    ).toBe(true);
  });
});
