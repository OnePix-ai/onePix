import { existsSync, readFileSync } from "node:fs";
import { relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

import electronViteConfig from "../../apps/desktop/electron.vite.config.js";
import playwrightConfig from "../../playwright.config.js";
import vitestConfig, { vitestWorkerCount } from "../../vitest.config.js";

const desktopPackage = JSON.parse(
  readFileSync(new URL("../../apps/desktop/package.json", import.meta.url), "utf8"),
) as {
  dependencies: Record<string, string>;
  main: string;
  name: string;
  private: boolean;
  scripts: Record<string, string>;
};

describe("desktop toolchain", () => {
  it("serializes the Windows gate without slowing other platforms", () => {
    expect(vitestWorkerCount("win32")).toBe(1);
    expect(vitestWorkerCount("darwin")).toBe(2);
    expect(vitestWorkerCount("linux")).toBe(4);
    expect(vitestConfig.test?.testTimeout).toBe(30_000);
  });

  it("routes Electron and visual specs to Playwright only", () => {
    expect(vitestConfig.test?.exclude).toEqual([
      "tests/e2e/**",
      "tests/support/**",
      "tests/visual/**",
    ]);
    expect(playwrightConfig.testDir).toBe("./tests");
    expect(playwrightConfig.testMatch).toEqual([
      "e2e/**/*.electron.spec.ts",
      "visual/**/*.electron.spec.ts",
    ]);
  });

  it("pins the desktop runtime and exposes reproducible commands", () => {
    expect(desktopPackage).toMatchObject({
      main: "out/main/index.js",
      name: "@onepix/desktop",
      private: true,
    });
    expect(desktopPackage.dependencies).toMatchObject({
      "@onepix/application": "workspace:*",
      "@onepix/contracts": "workspace:*",
      "@onepix/domain": "workspace:*",
      "@onepix/persistence": "workspace:*",
      "@onepix/pipelines": "workspace:*",
      "lucide-react": "1.24.0",
      react: "19.2.7",
      "react-dom": "19.2.7",
    });
    expect(desktopPackage.scripts).toMatchObject({
      build: "electron-vite build",
      dev: "electron-vite dev -- --force-color-profile=srgb",
      package: "electron-builder --config ../../electron-builder.yml --publish never",
      preview: "electron-vite preview -- --force-color-profile=srgb",
    });
  });

  it("builds isolated main, utility, preload, and renderer entries", () => {
    const mainInputs = electronViteConfig.main?.build?.rollupOptions?.input;
    const preloadInputs = electronViteConfig.preload?.build?.rollupOptions?.input;
    const rendererInputs = electronViteConfig.renderer?.build?.rollupOptions?.input;
    expect(normalizeInputs(mainInputs)).toEqual({
      index: "apps/desktop/src/main/index.ts",
      utility: "apps/desktop/src/utility/index.ts",
    });
    expect(normalizeInputs(preloadInputs)).toEqual({
      index: "apps/desktop/src/preload/index.ts",
    });
    expect(normalizeInputs(rendererInputs)).toEqual({
      index: "apps/desktop/src/renderer/index.html",
      "render-window": "apps/desktop/src/render-window/index.html",
    });
    for (const input of [mainInputs, preloadInputs, rendererInputs]) {
      for (const [, path] of inputEntries(input)) {
        expect(existsSync(path)).toBe(true);
      }
    }
    expect(
      relative(process.cwd(), electronViteConfig.renderer?.root ?? "")
        .split(sep)
        .join("/"),
    ).toBe("apps/desktop/src");
    expect(pluginNames(electronViteConfig.renderer?.plugins)).toContain(
      "onepix-renderer-output-layout",
    );
  });

  it("bundles source-only and sealed runtime dependencies into Electron entries", () => {
    expect(externalizeExcludes(electronViteConfig.main?.build?.externalizeDeps)).toEqual([
      "@onepix/agent-contracts",
      "@onepix/agent-execution",
      "@onepix/agent-planning",
      "@onepix/agent-runtime",
      "@onepix/application",
      "@onepix/contracts",
      "@onepix/domain",
      "@onepix/library-management",
      "@onepix/media",
      "@onepix/memory",
      "@onepix/model-ports",
      "@onepix/provider-adapters",
      "@onepix/persistence",
      "@onepix/pipelines",
      "@onepix/resources",
      "@onepix/research",
      "@onepix/retrieval",
      "@onepix/skills",
      "@onepix/tools",
      "electron-updater",
      "json-dup-key-validator",
      "pngjs",
      "undici",
      "ws",
      "yazl",
      "zod",
    ]);
    expect(externalizeExcludes(electronViteConfig.preload?.build?.externalizeDeps)).toEqual([
      "@onepix/agent-contracts",
      "@onepix/application",
      "@onepix/contracts",
      "@onepix/domain",
      "@onepix/library-management",
      "@onepix/media",
      "@onepix/model-ports",
      "@onepix/skills",
      "@onepix/tools",
      "zod",
    ]);
  });

  it("emits exact allowlisted RenderWindow host asset paths", () => {
    const output = electronViteConfig.renderer?.build?.rollupOptions?.output;
    if (output === undefined || Array.isArray(output)) {
      throw new TypeError("Renderer output options are unavailable");
    }
    if (typeof output.assetFileNames !== "function") {
      throw new TypeError("Renderer asset naming callback is unavailable");
    }
    expect(
      output.assetFileNames({ names: ["render-window.css"] } as never),
    ).toBe("render-window/host.css");

    const plugin = collectPlugins(electronViteConfig.renderer?.plugins).find(
      (candidate) => candidate.name === "onepix-renderer-output-layout",
    );
    if (plugin === undefined || typeof plugin.generateBundle !== "function") {
      throw new TypeError("Renderer output layout hook is unavailable");
    }
    const bundle: Record<string, BundleAssetFixture> = {
      "renderer/index.html": {
        fileName: "renderer/index.html",
        source: '<script src="../assets/app.js"></script>',
        type: "asset",
      },
      "render-window/index.html": {
        fileName: "render-window/index.html",
        source:
          '<script src="../render-window/host.js"></script>' +
          '<link href="../render-window/host.css">',
        type: "asset",
      },
    };
    plugin.generateBundle.call(
      {
        error(message: unknown): never {
          throw message instanceof Error ? message : new Error(String(message));
        },
      },
      {},
      bundle,
      false,
    );

    expect(bundle["render-window/index.html"]?.source).toBe(
      '<script src="./host.js"></script><link href="./host.css">',
    );
    expect(bundle["index.html"]?.source).toBe(
      '<script src="./assets/app.js"></script>',
    );
  });
});

function externalizeExcludes(value: unknown): unknown {
  return typeof value === "object" && value !== null && "exclude" in value
    ? value.exclude
    : undefined;
}

function inputEntries(input: unknown): Array<[string, string]> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return [];
  }
  return Object.entries(input).filter((entry): entry is [string, string] => {
    return typeof entry[1] === "string";
  });
}

function normalizeInputs(input: unknown): Record<string, string> {
  return Object.fromEntries(
    inputEntries(input).map(([name, path]) => [
      name,
      relative(process.cwd(), path).split(sep).join("/"),
    ]),
  );
}

function pluginNames(value: unknown): string[] {
  return collectPlugins(value).map((plugin) => plugin.name);
}

interface BundleAssetFixture {
  fileName: string;
  source: string;
  type: "asset";
}

interface PluginFixture {
  generateBundle?: (
    this: { error(message: unknown): never },
    options: unknown,
    bundle: Record<string, BundleAssetFixture>,
    isWrite: boolean,
  ) => void;
  name: string;
}

function collectPlugins(value: unknown): PluginFixture[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectPlugins(item));
  }
  if (
    value !== null &&
    typeof value === "object" &&
    "name" in value &&
    typeof value.name === "string"
  ) {
    return [value as PluginFixture];
  }
  return [];
}
