import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveRendererRoot } from "../src/main/renderer-root.js";

describe("resolveRendererRoot", () => {
  it("uses build output beside source files during development", () => {
    const appRoot = resolve("workspace", "apps", "desktop");
    expect(resolveRendererRoot(appRoot, false)).toBe(join(appRoot, "out", "renderer"));
  });

  it("uses the real unpacked Renderer directory in packaged apps", () => {
    const appRoot = join(
      resolve("Applications", "onePix.app", "Contents", "Resources"),
      "app.asar",
    );
    expect(resolveRendererRoot(appRoot, true)).toBe(
      join(`${appRoot}.unpacked`, "out", "renderer"),
    );
  });
});
