import { describe, expect, it } from "vitest";

// @ts-expect-error Fixture generation scripts are intentionally untyped MJS modules.
import * as fixtureGenerator from "../../scripts/generate-media-fixtures.mjs";

const { normalizeManifestOutputPath } = fixtureGenerator;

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

describe("semanticManifest", () => {
  it("ignores target-specific fixture bytes while preserving media semantics", () => {
    const semanticManifest = (
      fixtureGenerator as unknown as {
        semanticManifest?: (manifest: unknown) => unknown;
      }
    ).semanticManifest;
    const manifest = {
      commands: [["$FFMPEG", "-i", "$OUTPUT/input.mp4"]],
      ffmpeg_version: "8.0.1",
      ffprobe_version: "8.0.1",
      files: [
        {
          path: "input.mp4",
          probe: { format: { duration: 1 } },
          sha256: "a".repeat(64),
          size: 100,
        },
      ],
      runtime_target: "darwin-x64",
      schema_version: 1,
    };

    expect(semanticManifest).toBeTypeOf("function");
    expect(semanticManifest?.(manifest)).toEqual({
      commands: manifest.commands,
      ffmpeg_version: "8.0.1",
      ffprobe_version: "8.0.1",
      files: [
        {
          path: "input.mp4",
          probe: { format: { duration: 1 } },
        },
      ],
      schema_version: 1,
    });
  });
});
