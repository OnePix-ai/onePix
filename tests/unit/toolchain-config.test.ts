import { existsSync, readFileSync } from "node:fs";
import { relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

import electronViteConfig from "../../apps/desktop/electron.vite.config.js";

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
      dev: "electron-vite dev",
      package: "electron-builder --config ../../electron-builder.yml --publish never",
      preview: "electron-vite preview",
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
    });
    for (const input of [mainInputs, preloadInputs, rendererInputs]) {
      for (const [, path] of inputEntries(input)) {
        expect(existsSync(path)).toBe(true);
      }
    }
  });

  it("bundles source-only workspace packages into Electron runtime entries", () => {
    expect(externalizeExcludes(electronViteConfig.main?.build?.externalizeDeps)).toEqual([
      "@onepix/application",
      "@onepix/contracts",
      "@onepix/domain",
      "@onepix/persistence",
      "@onepix/pipelines",
    ]);
    expect(externalizeExcludes(electronViteConfig.preload?.build?.externalizeDeps)).toEqual([
      "@onepix/contracts",
      "@onepix/domain",
    ]);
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
