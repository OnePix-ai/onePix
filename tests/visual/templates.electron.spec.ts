import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  expect,
  test,
} from "@playwright/test";
import { PNG } from "pngjs";
import { build } from "vite";

import {
  compareReviewedTemplatePng,
  reviewedTemplateThresholds,
} from "../support/png-metrics.js";
import { awaitElectronFixture } from "../support/electron-fixture-launch.js";
import { visualFixtureTimeouts } from "../support/visual-fixture-timeouts.js";

const require = createRequire(import.meta.url);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixtureEntry = join(
  repositoryRoot,
  "tests/visual/fixtures/template-visual-electron-main.ts",
);
const renderHostRoot = join(
  repositoryRoot,
  "apps/desktop/src/render-window",
);
const resourcesRoot = join(repositoryRoot, "resources");
const electronExecutable = require("electron") as string;
const execFileAsync = promisify(execFile);

interface VisualFixtureResult {
  readonly electron: string;
  readonly fatal?: string;
  readonly platform: string;
  readonly runtimeArch: string;
  readonly templates: readonly VisualTemplateResult[];
}

interface VisualTemplateResult {
  readonly diagnostics: {
    readonly assets: readonly string[];
    readonly console: readonly string[];
    readonly fonts: readonly string[];
    readonly network: readonly string[];
    readonly protocol: readonly string[];
  };
  readonly expectedAssets: readonly string[];
  readonly expectedFonts: readonly string[];
  readonly file: string;
  readonly hasAlpha: boolean;
  readonly height: number;
  readonly id: string;
  readonly pngSha256: string;
  readonly width: number;
}

interface VisualManifest {
  readonly platform: "macos" | "windows";
  readonly schemaVersion: 1;
  readonly templates: readonly VisualTemplateResult[];
}

test("renders and compares all reviewed production templates in real Electron", async ({
}, testInfo) => {
  test.setTimeout(visualFixtureTimeouts.playwrightMs);
  test.skip(
    process.platform !== "darwin" && process.platform !== "win32",
    "visual baselines are reviewed on macOS and Windows",
  );
  const platform = currentPlatform();
  const buildRoot = testInfo.outputPath("build");
  const mainOutput = join(buildRoot, "main");
  const hostOutput = join(buildRoot, "host");
  const actualRoot = testInfo.outputPath("actual");
  const resultPath = testInfo.outputPath("result.json");
  await Promise.all([
    buildFixture(mainOutput),
    buildRenderHost(hostOutput),
    mkdir(actualRoot, { recursive: true }),
  ]);

  const launch = execFileAsync(
    electronExecutable,
    [
      "--force-color-profile=srgb",
      join(mainOutput, "main.cjs"),
      resultPath,
      hostOutput,
      resourcesRoot,
      actualRoot,
    ],
    {
      maxBuffer: 1024 * 1024,
      timeout: visualFixtureTimeouts.childProcessMs,
    },
  );
  const result = await awaitElectronFixture(
    waitForResult(resultPath),
    launch,
  );
  expect(result.fatal).toBeUndefined();
  expect(result.electron).toBe("43.1.0");
  expect(result.platform).toBe(process.platform);
  expect(result.runtimeArch).toBe(process.arch);
  expect(result.templates).toHaveLength(
    process.env.ONEPIX_VISUAL_TEMPLATE_ID === undefined ? 31 : 1,
  );
  assertVisualDiagnostics(result.templates);
  await assertReviewedLayout(result.templates, actualRoot);

  const updateRoot = checkedUpdateRoot(platform);
  if (updateRoot !== undefined) {
    expect(
      result.templates,
      "baseline updates require the complete production catalog",
    ).toHaveLength(31);
    await writeReviewedBaselines(updateRoot, platform, result.templates, actualRoot);
    return;
  }
  await compareReviewedBaselines(platform, result.templates, actualRoot);
});

async function buildFixture(output: string): Promise<void> {
  await build({
    build: {
      emptyOutDir: true,
      outDir: output,
      rollupOptions: {
        external: ["electron"],
        input: fixtureEntry,
        output: {
          entryFileNames: "main.cjs",
          format: "cjs",
        },
      },
      sourcemap: true,
      ssr: true,
      target: "node24",
    },
    configFile: false,
    logLevel: "silent",
  });
}

async function buildRenderHost(output: string): Promise<void> {
  await build({
    base: "./",
    build: {
      assetsDir: ".",
      cssCodeSplit: false,
      emptyOutDir: true,
      outDir: output,
      rollupOptions: {
        input: join(renderHostRoot, "index.html"),
        output: {
          assetFileNames: (asset) =>
            asset.names.some((name) => name.endsWith(".css"))
              ? "host.css"
              : "[name][extname]",
          chunkFileNames: "[name].js",
          entryFileNames: "host.js",
        },
      },
    },
    configFile: false,
    logLevel: "silent",
    root: renderHostRoot,
  });
}

async function waitForResult(path: string): Promise<VisualFixtureResult> {
  const deadline = Date.now() + visualFixtureTimeouts.resultWaitMs;
  while (Date.now() < deadline) {
    try {
      return JSON.parse(await readFile(path, "utf8")) as VisualFixtureResult;
    } catch {
      await delay(50);
    }
  }
  throw new Error("Timed out waiting for the visual Electron fixture");
}

function checkedUpdateRoot(
  platform: "macos" | "windows",
): string | undefined {
  const value = process.env.ONEPIX_VISUAL_UPDATE_DIR;
  if (value === undefined) {
    return undefined;
  }
  if (
    process.env.ONEPIX_ACCEPT_VISUALS !== "1" ||
    process.env.ONEPIX_VISUAL_UPDATE_PLATFORM !== platform ||
    !resolve(value).startsWith(
      `${resolve(resourcesRoot, "visual-baselines")}${process.platform === "win32" ? "\\" : "/"}`,
    )
  ) {
    throw new Error("Visual baseline update authorization is invalid");
  }
  return resolve(value);
}

async function writeReviewedBaselines(
  targetRoot: string,
  platform: "macos" | "windows",
  templates: readonly VisualTemplateResult[],
  actualRoot: string,
): Promise<void> {
  await mkdir(targetRoot, { recursive: true });
  for (const template of templates) {
    await copyFile(
      join(actualRoot, template.file),
      join(targetRoot, template.file),
    );
  }
  const manifest: VisualManifest = {
    platform,
    schemaVersion: 1,
    templates,
  };
  await writeFile(
    join(targetRoot, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
}

async function compareReviewedBaselines(
  platform: "macos" | "windows",
  templates: readonly VisualTemplateResult[],
  actualRoot: string,
): Promise<void> {
  const baselineRoot = join(resourcesRoot, "visual-baselines", platform);
  let manifest: VisualManifest;
  try {
    manifest = JSON.parse(
      await readFile(join(baselineRoot, "manifest.json"), "utf8"),
    ) as VisualManifest;
  } catch {
    throw new Error(
      `Missing reviewed ${platform} visual baselines; normal tests are read-only`,
    );
  }
  expect(manifest).toMatchObject({ platform, schemaVersion: 1 });
  expect(manifest.templates).toHaveLength(31);
  const manifestById = new Map(
    manifest.templates.map((template) => [template.id, template]),
  );
  const thresholds = reviewedTemplateThresholds(platform);
  for (const actual of templates) {
    const reviewed = manifestById.get(actual.id);
    expect(reviewed, `manifest entry for ${actual.id}`).toBeDefined();
    const [baselinePng, actualPng] = await Promise.all([
      readFile(join(baselineRoot, reviewed!.file)),
      readFile(join(actualRoot, actual.file)),
    ]);
    const comparison = compareReviewedTemplatePng(
      baselinePng,
      actualPng,
      actual.diagnostics,
    );
    expect(
      comparison.baselineSha256,
      `${actual.id} baseline digest`,
    ).toBe(reviewed!.pngSha256);
    expect(comparison.actualSha256, `${actual.id} actual digest`).toBe(
      actual.pngSha256,
    );
    if (comparison.metrics === null) {
      expect(actual).toMatchObject({
        hasAlpha: reviewed!.hasAlpha,
        height: reviewed!.height,
        width: reviewed!.width,
      });
      continue;
    }
    const metrics = comparison.metrics;
    expect(metrics.dimensionsMatch, `${actual.id} dimensions`).toBe(true);
    expect(metrics.alphaMatch, `${actual.id} alpha`).toBe(true);
    expect(metrics.actual).toMatchObject({
      hasAlpha: actual.hasAlpha,
      height: actual.height,
      width: actual.width,
    });
    expect(metrics.ssim, `${actual.id} SSIM`).not.toBeNull();
    expect(metrics.ssim!, `${actual.id} SSIM`).toBeGreaterThanOrEqual(
      thresholds.minimumSsim,
    );
    expect(metrics.phashDistance, `${actual.id} pHash`).toBeLessThanOrEqual(
      thresholds.maximumPhashDistance,
    );
  }
}

function assertVisualDiagnostics(
  templates: readonly VisualTemplateResult[],
): void {
  for (const template of templates) {
    expect(template.hasAlpha, `${template.id} opaque canvas`).toBe(false);
    expect(template.diagnostics.console, `${template.id} console`).toEqual([]);
    expect(template.diagnostics.network, `${template.id} network`).toEqual([]);
    expect(template.diagnostics.protocol, `${template.id} protocol`).toEqual([]);
    expect(template.diagnostics.fonts, `${template.id} fonts`).toEqual(
      template.expectedFonts,
    );
    expect(template.diagnostics.assets, `${template.id} assets`).toEqual(
      template.expectedAssets,
    );
  }
}

async function assertReviewedLayout(
  templates: readonly VisualTemplateResult[],
  actualRoot: string,
): Promise<void> {
  const lifeInsights = templates.find(
    ({ id }) => id === "onepix.1080x1920.image-life-insights",
  );
  if (lifeInsights !== undefined) {
    const image = PNG.sync.read(
      await readFile(join(actualRoot, lifeInsights.file)),
    );
    const referenceOffset = (900 * image.width + 500) * 4;
    const background = image.data.subarray(referenceOffset, referenceOffset + 4);
    expect(
      countPixelsDifferentFrom(image, background, 90, 790, 100, 760),
      `${lifeInsights.id} visual content pixels`,
    ).toBeGreaterThan(10_000);
  }

  const lineDrawing = templates.find(
    ({ id }) => id === "onepix.1080x1920.image-simple-line-drawing",
  );
  if (lineDrawing === undefined) {
    return;
  }
  const image = PNG.sync.read(
    await readFile(join(actualRoot, lineDrawing.file)),
  );
  expect(image).toMatchObject({ height: 1920, width: 1080 });
  const referenceOffset = (900 * image.width + 500) * 4;
  const background = image.data.subarray(referenceOffset, referenceOffset + 4);
  const unsafePixels = [
    countPixelsDifferentFrom(image, background, 0, 90, 900, 1850),
    countPixelsDifferentFrom(image, background, 990, 1080, 900, 1850),
  ];
  expect(
    unsafePixels,
    `${lineDrawing.id} horizontal safe-area pixels`,
  ).toEqual([0, 0]);
}

function countPixelsDifferentFrom(
  image: PNG,
  reference: Uint8Array,
  startX: number,
  endX: number,
  startY: number,
  endY: number,
): number {
  let count = 0;
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const offset = (y * image.width + x) * 4;
      if (
        image.data[offset] !== reference[0] ||
        image.data[offset + 1] !== reference[1] ||
        image.data[offset + 2] !== reference[2] ||
        image.data[offset + 3] !== reference[3]
      ) {
        count += 1;
      }
    }
  }
  return count;
}

function currentPlatform(): "macos" | "windows" {
  return process.platform === "win32" ? "windows" : "macos";
}
