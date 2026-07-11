import { describe, expect, it } from "vitest";

import { isTrustedSender } from "../src/main/sender-policy.js";

const appOrigin = "onepix://app";

function mainFrame(overrides: Partial<Record<string, unknown>> = {}) {
  const top = {
    processId: 42,
    routingId: 7,
    url: "onepix://app/index.html",
  };
  return {
    isMainFrame: true,
    processId: 42,
    routingId: 7,
    top,
    url: "onepix://app/index.html",
    ...overrides,
  };
}

describe("isTrustedSender", () => {
  it("accepts only the expected onePix top-level frame", () => {
    expect(isTrustedSender(mainFrame(), appOrigin)).toBe(true);
    expect(
      isTrustedSender(
        {
          parent: null,
          processId: 42,
          routingId: 7,
          top: { processId: 42, routingId: 7, url: "onepix://app/index.html" },
          url: "onepix://app/index.html",
        },
        appOrigin,
      ),
    ).toBe(true);
    expect(
      isTrustedSender(
        mainFrame({
          processId: 99,
          top: { processId: 42, routingId: 7, url: "onepix://app/index.html" },
        }),
        appOrigin,
      ),
    ).toBe(false);
    expect(
      isTrustedSender(
        mainFrame({
          isMainFrame: false,
          routingId: 8,
          top: { processId: 42, routingId: 7, url: "onepix://app/index.html" },
        }),
        appOrigin,
      ),
    ).toBe(false);
  });

  it("rejects devtools, opaque, file, and lookalike origins", () => {
    for (const url of [
      "devtools://devtools/bundled/inspector.html",
      "data:text/html,hello",
      "file:///tmp/index.html",
      "onepix://app.evil/index.html",
    ]) {
      expect(isTrustedSender(mainFrame({ url }), appOrigin)).toBe(false);
    }
    expect(isTrustedSender(mainFrame({ origin: "null" }), appOrigin)).toBe(false);
    expect(isTrustedSender(mainFrame({ origin: "onepix://app.evil" }), appOrigin)).toBe(false);
  });
});
