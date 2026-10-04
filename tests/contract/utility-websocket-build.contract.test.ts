import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build, type Alias, type AliasOptions, type UserConfig } from "vite";
import { afterEach, describe, expect, it } from "vitest";

interface DesktopMainConfig {
  readonly define?: Readonly<Record<string, string>>;
  readonly resolve?: UserConfig["resolve"];
}

interface DesktopConfig {
  readonly main: DesktopMainConfig;
}

const repositoryRoot = new URL("../../", import.meta.url);
const desktopRoot = new URL("apps/desktop/", repositoryRoot);
const electronViteConfigPath = new URL("electron.vite.config.ts", desktopRoot);
const fixtureEntryPath = fileURLToPath(
  new URL(
    "apps/desktop/test/fixtures/utility-websocket-entry.ts",
    repositoryRoot,
  ),
);
const desktopRootPath = fileURLToPath(desktopRoot);
const electronViteConfigPathname = fileURLToPath(electronViteConfigPath);
const temporaryRoots: string[] = [];
const optionalPeerModuleIds = ["bufferutil", "utf-8-validate"] as const;

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("Utility WebSocket build boundary", () => {
  it("pins exactly the reviewed optional native peers to the inert build shim", async () => {
    const main = await loadMainConfig();
    const aliases = aliasEntries(main.resolve?.alias);
    const shimPath = join(
      desktopRootPath,
      "src",
      "build",
      "ws-optional-peer-shim.ts",
    );

    expect(aliases
      .filter(({ find, replacement }) =>
        replacement === shimPath || optionalPeerModuleIds.some(
          (moduleId) => aliasMatchesModuleId(find, moduleId),
        )
      )
      .map((alias) => ({
        find: alias.find instanceof RegExp ? alias.find.source : alias.find,
        replacement: alias.replacement,
      }))).toEqual([
      {
        find: "^bufferutil$",
        replacement: shimPath,
      },
      {
        find: "^utf-8-validate$",
        replacement: shimPath,
      },
    ]);
    expect(main.define).toMatchObject({
      "process.env.WS_NO_BUFFER_UTIL": JSON.stringify("1"),
      "process.env.WS_NO_UTF_8_VALIDATE": JSON.stringify("1"),
    });
  });

  it("loads a real bundled ws entry without optional native peers", async () => {
    const main = await loadMainConfig();
    const root = await mkdtemp(join(tmpdir(), "onepix-utility-ws-build-"));
    temporaryRoots.push(root);
    const outputRoot = join(root, "out");
    const bundlePath = join(outputRoot, "utility-websocket.mjs");

    await build({
      build: {
        emptyOutDir: true,
        outDir: outputRoot,
        rollupOptions: {
          output: {
            entryFileNames: "utility-websocket.mjs",
            format: "es",
          },
        },
        ssr: fixtureEntryPath,
      },
      configFile: false,
      ...(main.define === undefined ? {} : { define: main.define }),
      logLevel: "silent",
      ...(main.resolve === undefined ? {} : { resolve: main.resolve }),
      root: desktopRootPath,
      ssr: { noExternal: ["ws"] },
    });

    await expect(import(
      `${pathToFileURL(bundlePath).href}?utility-ws=${Date.now()}`
    )).resolves.toMatchObject({ default: "function" });
  }, 60_000);
});

async function loadMainConfig(): Promise<DesktopMainConfig> {
  const imported = await import(
    `${pathToFileURL(electronViteConfigPathname).href}?utility-ws=${Date.now()}`
  ) as { readonly default: DesktopConfig };
  return imported.default.main;
}

function aliasEntries(alias: AliasOptions | undefined): readonly Alias[] {
  if (alias === undefined) return [];
  if (Array.isArray(alias)) return alias;
  return Object.entries(alias).map(([find, replacement]) => ({
    find,
    replacement,
  }));
}

function aliasMatchesModuleId(
  find: string | RegExp,
  moduleId: string,
): boolean {
  if (typeof find === "string") {
    return moduleId === find || moduleId.startsWith(`${find}/`);
  }
  const stableFlags = find.flags.replace(/[gy]/gu, "");
  return new RegExp(find.source, stableFlags).test(moduleId);
}
