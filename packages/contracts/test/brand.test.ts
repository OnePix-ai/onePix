import { describe, expect, it } from "vitest";

import { productIdentity } from "../src/index.js";

describe("productIdentity", () => {
  it("keeps the approved onePix identity stable", () => {
    expect(productIdentity).toEqual({
      appId: "ai.onepix.desktop",
      chineseName: "一素",
      id: "onepix",
      name: "onePix",
      npmScope: "@onepix",
      protocol: "onepix",
    });
  });
});
