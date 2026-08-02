import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

// @ts-expect-error Executable source inventories intentionally have no declarations.
import { M5A_PROVIDER_SOURCE_ALLOWLIST } from "../../scripts/m5a/sensitive-source-policy.mjs";
// @ts-expect-error Executable source inventories intentionally have no declarations.
import { M5B_PROVIDER_SOURCE_PATHS } from "../../scripts/m5b/provider-source-paths.mjs";
// @ts-expect-error Executable source inventories intentionally have no declarations.
import { M5C_PROVIDER_SOURCE_PATHS } from "../../scripts/m5c/provider-source-paths.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const packagePolicyPath = join(repositoryRoot, "scripts", "m5d", "package-policy.mjs");
const sourcePathsModule = join(repositoryRoot, "scripts", "m5d", "provider-source-paths.mjs");

interface M5DPackagePolicy {
  readonly assertNoM5DProductionMaterial: (path: string, bytes: Uint8Array) => void;
}

async function loadPackagePolicy(): Promise<M5DPackagePolicy | undefined> {
  expect(existsSync(packagePolicyPath)).toBe(true);
  if (!existsSync(packagePolicyPath)) return undefined;
  return import(pathToFileURL(packagePolicyPath).href) as Promise<M5DPackagePolicy>;
}

async function loadM5DSourcePaths(): Promise<readonly string[]> {
  expect(existsSync(sourcePathsModule)).toBe(true);
  if (!existsSync(sourcePathsModule)) return [];
  const module = await import(pathToFileURL(sourcePathsModule).href) as {
    readonly M5D_PROVIDER_SOURCE_PATHS: readonly string[];
  };
  return module.M5D_PROVIDER_SOURCE_PATHS;
}

describe("M5D production boundaries", () => {
  it.each([
    ["apps/desktop/src/utility/index.ts", "const selected = process.env.ONEPIX_SPEECH_ADAPTER", /selector/iu],
    ["apps/desktop/src/utility/index.ts", "createUtilityDeterministicSpeechAdapter()", /deterministic/iu],
    ["apps/desktop/src/utility/speech/comfyui-adapter.ts", "fetch('/api/prompt')", /ComfyUI|bypass/iu],
    ["apps/desktop/src/utility/speech/edge-runtime.ts", "const EDGE_ORIGIN = 'https://speech.invalid'", /Edge Speech origin/iu],
    ["apps/desktop/src/utility/speech/edge-runtime.ts", "const credential = 'sk-proj-123456789012345678901234'", /key|secret/iu],
    ["apps/desktop/src/utility/speech/bridge.py", "print('production')", /Python/iu],
    ["apps/desktop/src/utility/speech/runtime.ts", "const root = '../Pixelle-Video/reference'", /sibling/iu],
    ["apps/desktop/src/utility/speech/runtime.ts", "createTestOnlyProviderHttpGrant()", /test material/iu],
  ])("rejects forbidden Speech production material in %s", async (path, source, message) => {
    const policy = await loadPackagePolicy();
    if (policy === undefined) return;
    expect(() => policy.assertNoM5DProductionMaterial(path, Buffer.from(source)))
      .toThrow(message);
  });

  it("allows the explicit fixture-only deterministic composition seam", async () => {
    const policy = await loadPackagePolicy();
    if (policy === undefined) return;
    expect(() => policy.assertNoM5DProductionMaterial(
      "apps/desktop/src/utility/standard/services.ts",
      Buffer.from("if (fixtureCapabilities?.speech) createUtilityDeterministicSpeechAdapter();"),
    )).not.toThrow();
  });

  it("covers every executable provider-adapter source with one governed milestone", async () => {
    const sourceRoot = join(repositoryRoot, "packages", "provider-adapters", "src");
    const files = (await readdir(sourceRoot, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.(?:mjs|ts)$/u.test(entry.name) && !/\.d\.(?:mts|ts)$/u.test(entry.name))
      .map((entry) => {
        const parent = entry.parentPath.slice(sourceRoot.length + 1).replaceAll("\\", "/");
        return `packages/provider-adapters/src/${parent === "" ? "" : `${parent}/`}${entry.name}`;
      })
      .sort();
    const governed = new Set([
      ...M5A_PROVIDER_SOURCE_ALLOWLIST,
      ...M5B_PROVIDER_SOURCE_PATHS,
      ...M5C_PROVIDER_SOURCE_PATHS,
      ...await loadM5DSourcePaths(),
    ]);

    expect(files.filter((path) => !governed.has(path))).toEqual([]);
  });
});
