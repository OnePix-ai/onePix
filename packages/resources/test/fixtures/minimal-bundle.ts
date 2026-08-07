export function minimalBundleManifest(overrides: Record<string, unknown> = {}) {
  return {
    agentMetadata: {
      compatibleInputs: ["image"],
      summary: "A compact portrait image template.",
      tags: ["portrait", "editorial"],
      visualTraits: ["clean", "high-contrast"],
    },
    assets: [{ path: "assets/cover.png", role: "decoration" }],
    capabilities: { inputs: ["image"], media: ["image"] },
    canvas: { dpr: 1, height: 1920, width: 1080 },
    category: "image",
    digest: "a".repeat(64),
    displayName: "Portrait image default",
    entry: "index.html",
    files: [
      {
        license: "Apache-2.0",
        mediaType: "image/png",
        path: "assets/cover.png",
        sha256: "b".repeat(64),
        size: 12,
      },
      {
        license: "OFL-1.1",
        mediaType: "font/woff2",
        path: "fonts/NotoSansSC.woff2",
        sha256: "c".repeat(64),
        size: 24,
      },
      {
        license: "Apache-2.0",
        mediaType: "text/html",
        path: "index.html",
        sha256: "d".repeat(64),
        size: 36,
      },
    ],
    fonts: [
      {
        family: "Noto Sans SC",
        path: "fonts/NotoSansSC.woff2",
        style: "normal",
        weight: 400,
      },
    ],
    hidden: false,
    id: "onepix.1080x1920.image-default",
    parameters: {
      alignment: { default: "center", enum: ["left", "center", "right"], type: "string" },
      enabled: { default: true, type: "boolean" },
      opacity: { default: 0.75, maximum: 1, minimum: 0, type: "number" },
      title: { default: "Hello", type: "string" },
      variant: { default: 1, enum: [1, 2], maximum: 2, minimum: 1, type: "integer" },
    },
    schemaVersion: 1,
    version: "1.0.0",
    ...overrides,
  };
}
