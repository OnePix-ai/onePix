import { describe, expect, it } from "vitest";

import { resolveRendererRoot } from "../src/main/renderer-root.js";

describe("resolveRendererRoot", () => {
  it("uses build output beside source files during development", () => {
    expect(resolveRendererRoot("/workspace/apps/desktop", false)).toBe(
      "/workspace/apps/desktop/out/renderer",
    );
  });

  it("uses the real unpacked Renderer directory in packaged apps", () => {
    expect(
      resolveRendererRoot(
        "/Applications/onePix.app/Contents/Resources/app.asar",
        true,
      ),
    ).toBe(
      "/Applications/onePix.app/Contents/Resources/app.asar.unpacked/out/renderer",
    );
  });
});
