import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import electronViteConfig from "../../apps/desktop/electron.vite.config.js";
import playwrightConfig from "../../playwright.config.js";
import vitestConfig, { vitestWorkerCount } from "../../vitest.config.js";
import * as toolchainConfig from "../../vitest.config.js";
import type { TestModule } from "vitest/node";
import type { Reporter } from "vitest/reporters";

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
  it("preserves the original collection error and its unfiltered cause without warming imports", async () => {
    const factory = Reflect.get(toolchainConfig, "createModuleLoadFailureReporter");
    expect(typeof factory).toBe("function");
    const cause = new Error("original nested cause");
    const error = new SyntaxError("Unexpected token '...'", { cause });
    error.stack = "SyntaxError: Unexpected token '...'\n    at original_dependency (/private/source/api.js:84:3)";
    const originalStack = error.stack;
    const lines: string[] = [], reads: string[] = [];
    const bytes = Buffer.from("export const unchanged = true;\n");
    const reporter = factory({
      zodRoot: "/installed/zod",
      read: (path: string) => { reads.push(path); return bytes; },
      write: (line: string) => { lines.push(line); },
    }) as Reporter;
    const transformedCode = 'throw new SyntaxError("original transformed source");\n';
    const module = { moduleId: "/test/collection.test.ts", project: { name: "original" }, errors: () => [error], viteEnvironment: { moduleGraph: { getModuleById: (path: string) => path === "/test/collection.test.ts" ? { transformResult: { code: transformedCode } } : undefined } } } as unknown as TestModule;
    await reporter.onTestModuleCollected!({ ...module, errors: () => [] } as unknown as TestModule);
    expect(reads).toEqual([]);
    expect(lines).toEqual([]);
    await reporter.onTestModuleCollected!(module);
    await reporter.onTestRunEnd!([module], [], "passed");
    expect(lines).toHaveLength(1);
    const diagnostic = JSON.parse(lines[0]!.slice("ONEPIX_MODULE_LOAD_DIAGNOSTIC ".length));
    expect(diagnostic).toMatchObject({ schema_version: 1, module_id: module.moduleId, project: "original", errors: [{ name: "SyntaxError", message: error.message, stack: originalStack, cause: { message: cause.message, stack: cause.stack } }] });
    expect(diagnostic.dependencies).toHaveLength(3);
    expect(diagnostic.dependencies[0]).toMatchObject({ observation: "bytes_at_failure", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    expect(diagnostic.transforms[0]).toEqual({ path: module.moduleId, observation: "retained_transform", bytes: Buffer.byteLength(transformedCode), sha256: createHash("sha256").update(transformedCode).digest("hex"), code: transformedCode, truncated: false });
    expect(diagnostic.transforms[1]).toMatchObject({ observation: "not_retained_or_external" });
    expect(reads).toHaveLength(3);
    expect(module.errors()[0]).toBe(error);
    expect(error.stack).toBe(originalStack);
    expect(error.cause).toBe(cause);
  });

  it("does not replace collection failures when the diagnostic sink fails", async () => {
    const factory = Reflect.get(toolchainConfig, "createModuleLoadFailureReporter");
    expect(typeof factory).toBe("function");
    const error = new SyntaxError("original collection failure");
    const reporter = factory({ zodRoot: "/installed/zod", read: () => { throw Error("unavailable observation"); }, write: () => { throw Error("closed sink"); } }) as Reporter;
    const module = { moduleId: "/test/collection.test.ts", project: { name: "original" }, errors: () => [error] } as unknown as TestModule;
    await expect(Promise.resolve(reporter.onTestModuleCollected!(module))).resolves.toBeUndefined();
    expect(module.errors()).toEqual([error]);
  });

  it.each(["dependency resolution", "retained transform"])("keeps the original exception diagnostic when %s observation fails", async failure => {
    const factory = Reflect.get(toolchainConfig, "createModuleLoadFailureReporter");
    const error = new SyntaxError("original collection failure");
    const lines: string[] = [];
    const reporter = factory({
      get zodRoot() { if (failure === "dependency resolution") throw Error("dependency resolution unavailable"); return "/installed/zod"; },
      read: () => Buffer.from("original dependency bytes"),
      write: (line: string) => { lines.push(line); },
    }) as Reporter;
    const module = { moduleId: "/test/collection.test.ts", project: { name: "original" }, errors: () => [error], viteEnvironment: { moduleGraph: { getModuleById: () => { throw Error("transform unavailable"); } } } } as unknown as TestModule;
    await reporter.onTestModuleCollected!(module);
    expect(lines).toHaveLength(1);
    const diagnostic = JSON.parse(lines[0]!.slice("ONEPIX_MODULE_LOAD_DIAGNOSTIC ".length));
    expect(diagnostic.errors[0]).toMatchObject({ name: error.name, message: error.message, stack: error.stack });
    expect(module.errors()[0]).toBe(error);
    if (failure === "dependency resolution") expect(diagnostic.dependencies[0]).toMatchObject({ observation: "unavailable" });
    else expect(diagnostic.transforms[0]).toMatchObject({ observation: "unavailable" });
  });

  it("keeps a real module collection failure nonzero while reporting its original stack and cause", async () => {
    const directory = await mkdtemp(join(tmpdir(), "onepix-module-load-diagnostic-"));
    try {
      const source = join(directory, "original-collection.test.ts"), config = join(directory, "vitest.config.mjs");
      await writeFile(source, 'throw new SyntaxError("original collection failure", { cause: new Error("original collection cause") });\n');
      await writeFile(config, `import base from ${JSON.stringify(pathToFileURL(resolve("vitest.config.ts")).href)}; export default { ...base, test: { ...base.test, setupFiles: [], include: [${JSON.stringify(source)}] } };\n`);
      const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveChild, reject) => {
        const child = spawn(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), "run", "--config", config], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 });
        let stdout = "", stderr = "";
        child.stdout.on("data", chunk => { stdout += String(chunk); });
        child.stderr.on("data", chunk => { stderr += String(chunk); });
        child.once("error", reject);
        child.once("close", code => { resolveChild({ code, stdout, stderr }); });
      });
      expect(result.code).toBe(1);
      const line = result.stderr.split("\n").find(value => value.startsWith("ONEPIX_MODULE_LOAD_DIAGNOSTIC "));
      expect(line).toBeDefined();
      const diagnostic = JSON.parse(line!.slice("ONEPIX_MODULE_LOAD_DIAGNOSTIC ".length));
      expect(diagnostic.module_id).toBe(source);
      expect(diagnostic.errors[0]).toMatchObject({ name: "SyntaxError", message: "original collection failure", cause: { message: "original collection cause" } });
      expect(diagnostic.errors[0].stack).toContain(source);
      expect(diagnostic.dependencies.every((entry: { observation: string; bytes: number; sha256: string }) => entry.observation === "bytes_at_failure" && entry.bytes > 0 && /^[a-f0-9]{64}$/.test(entry.sha256))).toBe(true);
      expect(result.stdout).toContain("1 failed");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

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
      build: "electron-vite build && node ../../scripts/check-desktop-javascript.mjs",
      dev: "electron-vite dev -- --force-color-profile=srgb",
      package: "electron-builder --config ../../electron-builder.yml --publish never",
      preview: "electron-vite preview -- --force-color-profile=srgb",
    });
  });

  it("keeps harness attribution next to its metadata even when search shares the model adapter", () => {
    const output = electronViteConfig.main?.build?.rollupOptions?.output;
    // Keep shared CommonJS helpers with the production core to avoid a cycle
    // between the core and a second manually selected vendor bundle.
    const adapter = createRequire(resolve("packages/dsh-integration/package.json")).resolve("@deepseek-ai/dsh-llm").split(sep).join("/");
    expect(output).toHaveProperty("manualChunks", {
      "production-core": expect.arrayContaining(["@onepix/contracts", "@onepix/agent-execution", "@onepix/application"]),
      "model-adapter": [adapter],
    });
    const name = (output as { chunkFileNames: (chunk: { moduleIds: string[] }) => string }).chunkFileNames;
    const host = "/repo/packages/dsh-integration/src/index.ts";
    const shared = ["/repo/apps/desktop/src/shared/external-search-bridge.ts", adapter.split(sep).join("/")];
    expect(name({ moduleIds: shared })).toBe("chunks/harness/lib/host.js");
    expect(name({ moduleIds: [host, adapter] })).toBe("chunks/harness/lib/host.js");
    expect(name({ moduleIds: [host] })).toBe("chunks/[name]-[hash].js");
    expect(name({ moduleIds: ["/repo/packages/node-engine/src/runtime.ts"] })).toMatch(/^chunks\//u);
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
      "@onepix/dsh-integration",
      "@onepix/library-management",
      "@onepix/media",
      "@onepix/model-ports",
      "@onepix/node-engine",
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
      "parse5",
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

  it("separates the shared UI runtime from the ordered plugin registrations for bounded package scans", () => {
    expect(electronViteConfig.renderer?.build?.rollupOptions?.output).toHaveProperty("manualChunks", {
      "ui-runtime": ["react", "react/jsx-runtime", "react-dom", "react-dom/client", "zod"],
      "workspace-ui": ["@onepix/dsh-integration/client"],
    });
  });

  it("ships only the trusted renderer entry and fingerprinted assets", () => {
    const output = electronViteConfig.renderer?.build?.rollupOptions?.output;
    if (output === undefined || Array.isArray(output)) {
      throw new TypeError("Renderer output options are unavailable");
    }
    expect(output.assetFileNames).toBe("assets/[name]-[hash][extname]");
    expect(output.entryFileNames).toBe("assets/[name]-[hash].js");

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

    expect(Object.keys(bundle)).toEqual(["index.html"]);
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
