import { describe, expect, it } from "vitest";

// @ts-expect-error Fixture generation scripts are intentionally untyped MJS modules.
import { normalizeManifestOutputPath } from "../../scripts/generate-media-fixtures.mjs";

describe("normalizeManifestOutputPath", () => {
  it("normalizes Windows output paths without matching similar prefixes", () => {
    const outputRoot = "C:\\work\\generated";

    expect(
      normalizeManifestOutputPath("C:\\work\\generated\\input.mp4", outputRoot),
    ).toBe("$OUTPUT/input.mp4");
    expect(
      normalizeManifestOutputPath("C:\\work\\generated-copy\\input.mp4", outputRoot),
    ).toBe("C:\\work\\generated-copy\\input.mp4");
    expect(
      normalizeManifestOutputPath(
        "C:\\work\\generated\\..\\generated-copy\\input.mp4",
        outputRoot,
      ),
    ).toBe("C:\\work\\generated\\..\\generated-copy\\input.mp4");
  });
});
