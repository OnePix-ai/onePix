import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  electronViteChildArguments,
  inspectElectronColorProfileEntrypoint,
  trackedElectronLaunchArgumentArrays,
  type TrackedElectronLauncher,
} from "../support/electron-color-profile-contract.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const colorProfileArgument = "--force-color-profile=srgb";

const desktopPackage = JSON.parse(
  await readFile(join(repositoryRoot, "apps/desktop/package.json"), "utf8"),
) as { scripts: Record<string, string> };

const entrypoints: readonly (Parameters<typeof inspectElectronColorProfileEntrypoint>[1] & {
  path: string;
})[] = [
  {
    importPath: "./electron-color-profile.js",
    path: join(repositoryRoot, "apps/desktop/src/main/index.ts"),
    profileInitializer: "startDesktop",
    startup: "bootstrap",
  },
  {
    importPath: "../../../apps/desktop/src/main/electron-color-profile.js",
    path: join(
      repositoryRoot,
      "tests/visual/fixtures/native-visual-fixture.ts",
    ),
    profileInitializer: "startVisualFixture",
    startup: "main",
  },
] as const;

const trackedElectronLaunchers = [
  {
    expectedLaunches: 2,
    kind: "playwright",
    path: join(repositoryRoot, "tests/e2e/app-launch.electron.spec.ts"),
  },
  {
    expectedLaunches: 3,
    kind: "playwright",
    path: join(repositoryRoot, "tests/e2e/quick-create.electron.spec.ts"),
  },
  {
    expectedLaunches: 1,
    kind: "exec-file",
    path: join(repositoryRoot, "tests/visual/templates.electron.spec.ts"),
  },
  {
    expectedLaunches: 1,
    kind: "package-smoke",
    path: join(repositoryRoot, "scripts/verify-package.runtime.mjs"),
  },
] as const satisfies readonly {
  expectedLaunches: number;
  kind: TrackedElectronLauncher;
  path: string;
}[];

describe("Electron color-profile startup integration", () => {
  it.each(entrypoints)(
    "applies sRGB before $startup starts in $path",
    async ({ path, ...entrypoint }) => {
      const source = await readFile(path, "utf8");

      expect(inspectElectronColorProfileEntrypoint(source, entrypoint)).toEqual({
        profileAppliedBeforeGuard: true,
        profileImport: true,
        readinessBeforeCreation: true,
        startupOnlyInReadyConsequent: true,
      });
    },
  );

  it.each([{ command: "dev" }, { command: "preview" }] as const)(
    "passes sRGB to electron-vite's first Electron child for $command",
    ({ command }) => {
      expect(
        electronViteChildArguments(desktopPackage.scripts[command], command),
      ).toEqual([colorProfileArgument]);
    },
  );

  it.each(trackedElectronLaunchers)(
    "puts sRGB in every tracked Electron argument array in $path",
    async ({ expectedLaunches, kind, path }) => {
      const source = await readFile(path, "utf8");
      const argumentArrays = trackedElectronLaunchArgumentArrays(source, kind);

      expect(argumentArrays).toHaveLength(expectedLaunches);
      for (const args of argumentArrays) {
        expect(args[0], "first tracked Electron argument").toBe(
          colorProfileArgument,
        );
      }
    },
  );
});

describe("Electron color-profile contract mutation sensitivity", () => {
  it.each([
    {
      guard: "if (ready) {} else { void bootstrap(); }",
      name: "alternate branch",
    },
    {
      guard:
        "if (ready) { void bootstrap(); } else { void bootstrap(); }",
      name: "both branches",
    },
  ])("rejects startup in $name", ({ guard }) => {
    const inspection = inspectElectronColorProfileEntrypoint(
      entrypointFixture({
        guard,
        startupBody: "await app.whenReady(); new BrowserWindow({});",
      }),
      { importPath: "./electron-color-profile.js", startup: "bootstrap" },
    );

    expect(inspection.startupOnlyInReadyConsequent).toBe(false);
  });

  it.each([
    { creation: "new BrowserWindow({});", name: "BrowserWindow" },
    {
      creation: 'session.fromPartition("persist:mutation");',
      name: "session",
    },
    { creation: "new StandaloneRenderHost({});", name: "native style host" },
  ])("rejects $name creation before awaited readiness", ({ creation }) => {
    const inspection = inspectElectronColorProfileEntrypoint(
      entrypointFixture({
        guard: "if (ready) { void bootstrap(); }",
        startupBody: `${creation} await app.whenReady();`,
      }),
      { importPath: "./electron-color-profile.js", startup: "bootstrap" },
    );

    expect(inspection.readinessBeforeCreation).toBe(false);
  });

  it("rejects a wrapped startup with an unguarded second call", () => {
    const inspection = inspectElectronColorProfileEntrypoint(`
      import { app, BrowserWindow } from "electron";
      import { applyDeterministicElectronColorProfile } from "./electron-color-profile.js";
      startDesktop();
      void bootstrap();
      function startDesktop() {
        const ready = applyDeterministicElectronColorProfile(app, process.argv);
        if (ready) { void bootstrap(); }
      }
      async function bootstrap() {
        await app.whenReady();
        new BrowserWindow({});
      }
    `, {
      importPath: "./electron-color-profile.js",
      profileInitializer: "startDesktop",
      startup: "bootstrap",
    });

    expect(inspection.profileAppliedBeforeGuard).toBe(true);
    expect(inspection.startupOnlyInReadyConsequent).toBe(false);
  });

  it("rejects an unawaited readiness call", () => {
    const inspection = inspectElectronColorProfileEntrypoint(
      entrypointFixture({
        guard: "if (ready) { void bootstrap(); }",
        startupBody: "app.whenReady(); new BrowserWindow({});",
      }),
      { importPath: "./electron-color-profile.js", startup: "bootstrap" },
    );

    expect(inspection.readinessBeforeCreation).toBe(false);
  });

  it("ignores a dead sRGB literal outside the tracked launch args", () => {
    const source = `
      const unused = "${colorProfileArgument}";
      electron.launch({ args: ["."] });
    `;

    expect(trackedElectronLaunchArgumentArrays(source, "playwright")).toEqual([
      ["."],
    ]);
  });

  it("accepts only a static argument array wrapped by onePixElectronArgs", () => {
    const source = `
      electron.launch({
        args: onePixElectronArgs(profilePath, [
          "${colorProfileArgument}",
          profilePath,
        ]),
      });
      electron.launch({ args: onePixElectronArgs(profilePath, dynamicArgs) });
    `;

    expect(trackedElectronLaunchArgumentArrays(source, "playwright")).toEqual([
      [colorProfileArgument, null],
    ]);
  });
});

function entrypointFixture(options: {
  guard: string;
  startupBody: string;
}): string {
  return `
    import { app, BrowserWindow } from "electron";
    import { applyDeterministicElectronColorProfile }
      from "./electron-color-profile.js";

    const ready = applyDeterministicElectronColorProfile(app, process.argv);
    ${options.guard}

    async function bootstrap(): Promise<void> {
      ${options.startupBody}
    }
  `;
}
