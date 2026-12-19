import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-ignore Executable package policy intentionally has no declaration file.
import { assertNoDirectMediaProvidersProductionMaterial, assertNoDirectMediaProvidersSourceMaterial } from "../../scripts/quality/direct-media-providers/package-policy.mjs";
// @ts-ignore Executable audit runtime intentionally has no declaration file.
import { scanDirectMediaProvidersProductionSources } from "../../scripts/quality/direct-media-providers/audit.runtime.mjs";
// @ts-ignore Executable source inventory intentionally has no declaration file.
import { DIRECT_MEDIA_PROVIDERS_PROVIDER_SOURCE_PATHS } from "../../scripts/quality/direct-media-providers/provider-source-paths.mjs";
// @ts-ignore Executable source inventory intentionally has no declaration file.
import { PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST } from "../../scripts/quality/provider-core/sensitive-source-policy.mjs";
// @ts-ignore Executable source inventory intentionally has no declaration file.
import { WORKFLOW_PROVIDERS_PROVIDER_SOURCE_PATHS } from "../../scripts/quality/workflow-providers/provider-source-paths.mjs";
// @ts-ignore Executable source inventory intentionally has no declaration file.
import { SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS } from "../../scripts/quality/speech-providers/provider-source-paths.mjs";

const legacyProjectName = ["Pixelle", "Video"].join("-");
const directPython3 = ["py", "thon3"].join("");

describe("Direct media providers production boundaries", () => {
  it.each([
    ["bridge.py", "print('production')", /Python/iu],
    ["runtime.js", `spawn('${directPython3}', ['worker.py'])`, /Python/iu],
    ["runtime.js", "import OpenAI from 'openai'", /vendor SDK/iu],
    [
      "out/main/runtime.js",
      `import { readFile } from 'node:fs/promises'; readFile('../${legacyProjectName}/reference')`,
      /parent-directory/iu,
    ],
    [
      "out/main/runtime.js",
      "import { readFile } from 'node:fs/promises'; readFile('../any-parent-runtime/reference')",
      /parent-directory/iu,
    ],
    ["runtime.js", "createTestOnlyProviderHttpGrant()", /test material/iu],
    ["runtime.js", "const key = 'sk-proj-123456789012345678901234'", /key|secret/iu],
    [
      "runtime.js",
      "const url = 'https://media.example/x?X-Amz-Signature=0123456789abcdef'",
      /signed URL/iu,
    ],
  ])("rejects forbidden production material in %s", (path, source, message) => {
    expect(() => assertNoDirectMediaProvidersProductionMaterial(path, Buffer.from(source)))
      .toThrow(message);
  });

  it("allows protocol-level HTTP source without vendor SDK or credential literals", () => {
    expect(() => assertNoDirectMediaProvidersSourceMaterial(
      "packages/provider-adapters/src/dashscope/image-adapter.ts",
      Buffer.from("export const endpoint = new URL('/api/v1/images', baseUrl);"),
    )).not.toThrow();
  });

  it("allows parent-directory module imports inside repository source", () => {
    expect(() => assertNoDirectMediaProvidersSourceMaterial(
      "apps/desktop/src/utility/standard/services.ts",
      Buffer.from("import { FrameRenderService } from '../media/frame-render-service.js';"),
    )).not.toThrow();
  });

  it("governs every direct-media provider source included in the desktop build", () => {
    expect(DIRECT_MEDIA_PROVIDERS_PROVIDER_SOURCE_PATHS).toEqual(expect.arrayContaining([
      "packages/provider-adapters/src/direct-media/async-runtime.ts",
      "packages/provider-adapters/src/dashscope/asr-adapter.ts",
      "packages/provider-adapters/src/dashscope/asr-codec.ts",
      "packages/provider-adapters/src/dashscope/catalog.ts",
      "packages/provider-adapters/src/dashscope/speech.ts",
      "packages/provider-adapters/src/dashscope/image-adapter.ts",
      "packages/provider-adapters/src/dashscope/video-adapter.ts",
      "packages/provider-adapters/src/dashscope/video-terminal-failure.ts",
      "packages/provider-adapters/src/dashscope/vision-adapter.ts",
      "packages/provider-adapters/src/openai-image/adapter.ts",
      "packages/provider-adapters/src/openai-image/model-catalog.ts",
      "packages/provider-adapters/src/openai-image/request.ts",
      "packages/provider-adapters/src/volcengine-ark/image-adapter.ts",
      "packages/provider-adapters/src/volcengine-ark/video-adapter.ts",
      "packages/provider-adapters/src/kling/adapter.ts",
      "packages/provider-adapters/src/kling/catalog.ts",
      "packages/provider-adapters/src/node/kling-jwt.ts",
      "packages/provider-adapters/src/node/media-http-transport.ts",
    ]));
  });

  it("covers every executable provider-adapter source with one governed milestone", async () => {
    const sourceRoot = join(process.cwd(), "packages", "provider-adapters", "src");
    const files = (await readdir(sourceRoot, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.(?:mjs|ts)$/u.test(entry.name) && !/\.d\.(?:mts|ts)$/u.test(entry.name))
      .map((entry) => {
        const parent = entry.parentPath.slice(sourceRoot.length + 1).replaceAll("\\", "/");
        return `packages/provider-adapters/src/${parent === "" ? "" : `${parent}/`}${entry.name}`;
      })
      .sort();
    const governed = new Set([
      ...PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST,
      ...WORKFLOW_PROVIDERS_PROVIDER_SOURCE_PATHS,
      ...DIRECT_MEDIA_PROVIDERS_PROVIDER_SOURCE_PATHS,
      ...SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS,
    ]);
    expect(files.filter((path) => !governed.has(path))).toEqual([]);
  });

  it("bounded-scans the current production trees", async () => {
    await expect(scanDirectMediaProvidersProductionSources(process.cwd())).resolves.toBe("pass");
  });
});
