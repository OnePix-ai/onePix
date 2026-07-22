import { existsSync } from "node:fs";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createPackage } from "@electron/asar";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

import { productionTemplateCatalog } from "../../resources/template-sources/catalog.js";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const builderConfigPath = join(repositoryRoot, "electron-builder.yml");
const desktopPackagePath = join(repositoryRoot, "apps", "desktop", "package.json");
const workflowPath = join(repositoryRoot, ".github", "workflows", "desktop-build.yml");
const windowsVisualWorkflowPath = join(
  repositoryRoot,
  ".github",
  "workflows",
  "m3-visual-windows.yml",
);
const rootPackagePath = join(repositoryRoot, "package.json");
const gitAttributesPath = join(repositoryRoot, ".gitattributes");
const verifierPath = join(repositoryRoot, "scripts", "verify-package.mjs");
const installedElectronVersionPath = join(
  repositoryRoot,
  "node_modules",
  "electron",
  "dist",
  "version",
);
const validAppPackageJson = JSON.stringify({
  main: "out/main/index.js",
  name: "@onepix/desktop",
  version: "0.1.0",
});

interface BuilderConfig {
  appId: string;
  asar: boolean;
  asarUnpack: string[];
  electronDist: string;
  extraResources: Array<{
    filter: string[];
    from: string;
    to: string;
  }>;
  files: string[];
  mac: { identity: null; target: Array<{ target: string }> };
  productName: string;
  publish?: unknown;
  win: { target: Array<{ target: string }> };
}

interface RootPackage {
  devDependencies: Record<string, string>;
  scripts: Record<string, string>;
}

interface WorkflowStep {
  env?: Record<string, string>;
  if?: string;
  name?: string;
  run?: string;
  shell?: string;
  uses?: string;
  with?: Record<string, unknown>;
}

interface CheckoutEnvironment {
  GIT_CONFIG_COUNT: string;
  GIT_CONFIG_KEY_0: string;
  GIT_CONFIG_VALUE_0: string;
}

interface WindowsVisualWorkflowConfig {
  env: CheckoutEnvironment;
  jobs: {
    "reviewed-baseline-commit": {
      if: string;
      needs: string;
      "runs-on": string;
      steps: WorkflowStep[];
    };
    visual: {
      if: string;
      "runs-on": string;
      steps: WorkflowStep[];
    };
  };
  permissions: { contents: "read" };
}

interface WorkflowConfig {
  env: CheckoutEnvironment & { PIXELLE_REFERENCE_ROOT: string };
  jobs: {
    package: {
      "runs-on": string;
      steps: WorkflowStep[];
      strategy: {
        matrix: {
          include: Array<Record<string, string>>;
        };
      };
    };
  };
  permissions: { contents: "read" };
}

interface RendererProbe {
  apiKeys: string[];
  electron: string;
  health: { ok: boolean };
  ipcRenderer: string;
  process: string;
  require: string;
  templates: Array<{
    digest: string;
    id: string;
    version: string;
  }>;
  title: string;
  url: string;
  workbenchReady: boolean;
}

interface ArchiveFixture {
  archivePath: string;
  archiveSource: string;
  fixtureRoot: string;
}

async function createArchiveFixture(
  packageJson = validAppPackageJson,
): Promise<ArchiveFixture> {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-package-contract-"));
  const archiveSource = await mkdtemp(join(tmpdir(), "onepix-asar-contract-"));
  const archivePath = join(fixtureRoot, "resources", "app.asar");
  await Promise.all([
    mkdir(join(archiveSource, "out", "main"), { recursive: true }),
    mkdir(join(archiveSource, "out", "preload"), { recursive: true }),
    mkdir(join(archiveSource, "out", "renderer"), { recursive: true }),
    mkdir(dirname(archivePath), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(archiveSource, "package.json"), packageJson, "utf8"),
    writeFile(join(archiveSource, "out", "main", "index.js"), "export {};", "utf8"),
    writeFile(join(archiveSource, "out", "main", "utility.js"), "export {};", "utf8"),
    writeFile(join(archiveSource, "out", "preload", "index.mjs"), "export {};", "utf8"),
    writeRendererEntries(archiveSource),
  ]);
  await createPackage(archiveSource, archivePath);
  return { archivePath, archiveSource, fixtureRoot };
}

async function writeRendererEntries(root: string): Promise<void> {
  const renderWindow = join(
    root,
    "out",
    "renderer",
    "render-window",
  );
  await mkdir(renderWindow, { recursive: true });
  await Promise.all([
    writeFile(join(root, "out", "renderer", "index.html"), "<main />", "utf8"),
    writeFile(join(renderWindow, "index.html"), "<main />", "utf8"),
    writeFile(join(renderWindow, "host.js"), "export {};", "utf8"),
    writeFile(join(renderWindow, "host.css"), "body{}", "utf8"),
  ]);
}

async function removeArchiveFixture(fixture: ArchiveFixture): Promise<void> {
  await Promise.all([
    rm(fixture.fixtureRoot, { force: true, recursive: true }),
    rm(fixture.archiveSource, { force: true, recursive: true }),
  ]);
}

describe("desktop package configuration", () => {
  it("keeps reviewed text bytes LF-stable on every checkout platform", async () => {
    expect(await readFile(gitAttributesPath, "utf8")).toBe(
      "* text=auto eol=lf\n",
    );
  });

  it("declares the sealed onePix package identity and native targets", async () => {
    expect(existsSync(builderConfigPath)).toBe(true);

    const config = parse(await readFile(builderConfigPath, "utf8")) as BuilderConfig;
    expect(config).toMatchObject({
      appId: "ai.onepix.desktop",
      asar: true,
      asarUnpack: ["out/renderer/**"],
      productName: "onePix",
    });
    expect(config.publish).toBeUndefined();
    expect(config.mac.identity).toBeNull();
    expect(config.electronDist).toBe("../../node_modules/electron/dist");
    expect(
      existsSync(resolve(repositoryRoot, "apps", "desktop", config.electronDist)),
    ).toBe(true);
    expect((await readFile(installedElectronVersionPath, "utf8")).trim()).toBe(
      "43.1.0",
    );
    expect(config.mac.target).toEqual([{ target: "dmg" }]);
    expect(config.win.target).toEqual([{ target: "nsis" }]);
    expect(config.extraResources).toEqual([
      {
        filter: ["**/*"],
        from: "../../resources/templates",
        to: "templates",
      },
      {
        filter: ["LICENSE.json", "OFL.txt"],
        from: "../../resources/fonts",
        to: "licenses/fonts",
      },
    ]);
    expect(config.files).toEqual(["out/**", "package.json", "!node_modules/**"]);
    expect(config.files.join("\n")).not.toMatch(/python|\.py/i);

    const rootPackage = JSON.parse(await readFile(rootPackagePath, "utf8")) as RootPackage;
    const desktopPackage = JSON.parse(
      await readFile(desktopPackagePath, "utf8"),
    ) as RootPackage;
    expect(rootPackage.devDependencies["@electron/asar"]).toBe("3.4.1");
    expect(desktopPackage.scripts.package).toBe(
      "electron-builder --config ../../electron-builder.yml --publish never",
    );
    expect(rootPackage.scripts).toMatchObject({
      "electron:install": "install-electron --no",
      "package:current": "pnpm --filter @onepix/desktop package --dir",
      "package:mac:arm64": "pnpm --filter @onepix/desktop package --mac --arm64",
      "package:mac:x64": "pnpm --filter @onepix/desktop package --mac --x64",
      "package:win:x64": "pnpm --filter @onepix/desktop package --win --x64",
      "test:m3:coverage": "vitest run --config vitest.m3-coverage.config.ts",
      "test:visual":
        "playwright test tests/visual/templates.electron.spec.ts",
      "templates:write":
        "node scripts/compile-templates.mjs --write --accept-reviewed-output",
      "visual:update": "node scripts/update-visual-baselines.mjs",
    });
    expect(rootPackage.scripts["templates:write"]).not.toMatch(
      /^[A-Za-z_][A-Za-z0-9_]*=/u,
    );
  });

  it("extracts canonical entries from archives with Windows lookup separators", async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-package-contract-"));
    const archiveSource = await mkdtemp(join(tmpdir(), "onepix-asar-contract-"));
    const archivePath = join(fixtureRoot, "resources", "app.asar");
    const entries = [
      ["out", "main", "index.js", "export {};"],
      ["out", "main", "utility.js", "export {};"],
      ["out", "preload", "index.mjs", "export {};"],
      ["out", "renderer", "index.html", "<main />"],
      ["out", "renderer", join("render-window", "index.html"), "<main />"],
      ["out", "renderer", join("render-window", "host.js"), "export {};"],
      ["out", "renderer", join("render-window", "host.css"), "body{}"],
    ] as const;

    try {
      await mkdir(dirname(archivePath), { recursive: true });
      await writeFile(join(archiveSource, "package.json"), validAppPackageJson, "utf8");
      for (const [first, second, name, contents] of entries) {
        const entryPath = process.platform === "win32"
          ? join(archiveSource, first, second, name)
          : join(archiveSource, `${first}\\${second}\\${name}`);
        await mkdir(dirname(entryPath), { recursive: true });
        await writeFile(entryPath, contents, "utf8");
      }
      await createPackage(archiveSource, archivePath);

      await expect(
        execFileAsync(process.execPath, [verifierPath, fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).resolves.toMatchObject({
        stdout: expect.stringContaining("Verified 1 app.asar archive"),
      });
    } finally {
      await Promise.all([
        rm(fixtureRoot, { force: true, recursive: true }),
        rm(archiveSource, { force: true, recursive: true }),
      ]);
    }
  });

  it("runs every package target on its matching native GitHub runner", async () => {
    const workflow = parse(await readFile(workflowPath, "utf8")) as WorkflowConfig;
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.env).toEqual({
      PIXELLE_REFERENCE_ROOT:
        "${{ github.workspace }}/reference/Pixelle-Video",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.autocrlf",
      GIT_CONFIG_VALUE_0: "false",
    });
    expect(workflow.jobs.package["runs-on"]).toBe("${{ matrix.runner }}");
    expect(workflow.jobs.package.strategy.matrix.include).toEqual([
      {
        name: "macOS x64",
        "package-script": "package:mac:x64",
        runner: "macos-15-intel",
      },
      {
        name: "macOS arm64",
        "package-script": "package:mac:arm64",
        runner: "macos-15",
      },
      {
        name: "Windows x64",
        "package-script": "package:win:x64",
        runner: "windows-2025",
      },
    ]);
    expect(JSON.stringify(workflow)).not.toMatch(/(?:macos|windows)-latest/iu);

    const steps = workflow.jobs.package.steps;
    expect(
      steps.find((step) => step.name === "Checkout Python reference"),
    ).toMatchObject({
      uses: "actions/checkout@v4",
      with: {
        path: "reference/Pixelle-Video",
        ref: "848b054e4fae40dabc62ec58e960b573e83793ac",
        repository: "ATH-MaaS/Pixelle-Video",
      },
    });
    expect(steps.find((step) => step.uses?.startsWith("actions/setup-node@"))?.with).toEqual({
      "node-version": "24",
    });
    expect(steps.find((step) => step.name === "Enable pnpm")?.run).toContain(
      "corepack enable",
    );
    expect(steps.find((step) => step.name === "Install dependencies")?.run).toBe(
      "pnpm install --frozen-lockfile",
    );
    const installIndex = steps.findIndex(
      (step) => step.name === "Install dependencies",
    );
    const electronInstallIndex = steps.findIndex(
      (step) => step.name === "Install Electron binary",
    );
    expect(electronInstallIndex).toBe(installIndex + 1);
    expect(steps[electronInstallIndex]?.run).toBe("pnpm electron:install");
    expect(steps.find((step) => step.name === "Check")?.run).toBe("pnpm check");
    expect(steps.find((step) => step.name === "Build")?.run).toBe("pnpm build");
    expect(steps.find((step) => step.name === "Package")?.run).toBe(
      "pnpm run ${{ matrix.package-script }}",
    );
    expect(steps.some((step) => step.run?.includes("verify-package.mjs release"))).toBe(
      true,
    );
    expect(steps.some((step) => step.run?.includes("verify-package.mjs --smoke release"))).toBe(
      true,
    );
    for (const stepName of ["Verify package", "Smoke unpacked package"]) {
      const step = steps.find((candidate) => candidate.name === stepName);
      expect(step?.if).toBe("runner.os != 'Windows'");
      expect(step?.run).toContain("set -o pipefail");
    }
    const windowsEvidence = steps.find(
      (step) => step.name === "Verify package and smoke unpacked app",
    );
    expect(windowsEvidence).toMatchObject({
      if: "runner.os == 'Windows'",
      shell: "pwsh",
    });
    const windowsRun = windowsEvidence?.run ?? "";
    expect(windowsRun.indexOf("verify-package.mjs release")).toBeLessThan(
      windowsRun.indexOf("verify-package.mjs --smoke release"),
    );
    expect(windowsRun.match(/\$LASTEXITCODE -ne 0/gu)).toHaveLength(2);
    const initializeEvidence = steps.find(
      (step) => step.name === "Initialize text evidence",
    );
    expect(initializeEvidence?.run).toContain("test-results/package-context.txt");
    const uploads = steps.filter((step) =>
      step.uses?.startsWith("actions/upload-artifact@")
    );
    expect(uploads).toHaveLength(1);
    const [upload] = uploads;
    expect(upload?.if).toBe("always()");
    expect(upload?.name).toBe("Upload text evidence");
    expect(upload?.with).toEqual({
      "if-no-files-found": "error",
      name: "onepix-evidence-${{ matrix.runner }}",
      path: "release/*.log\ntest-results/**/*.txt\n",
    });
  });

  it("collects and accepts Windows visual baselines without repository write authority", async () => {
    expect(existsSync(windowsVisualWorkflowPath)).toBe(true);

    const workflow = parse(
      await readFile(windowsVisualWorkflowPath, "utf8"),
    ) as WindowsVisualWorkflowConfig;
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.env).toEqual({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.autocrlf",
      GIT_CONFIG_VALUE_0: "false",
    });
    expect(JSON.stringify(workflow)).not.toMatch(
      /contents["']?\s*:\s*["']?write|git\s+push/iu,
    );

    const visual = workflow.jobs.visual;
    expect(visual["runs-on"]).toBe("windows-2025");
    expect(visual.if).toBe(
      "github.event.action != 'labeled' || " +
        "github.event.label.name == 'accept-windows-visuals'",
    );
    expectWorkflowBootstrap(visual.steps);
    const evidenceCheckout = visual.steps.find(
      (step) => step.uses === "actions/checkout@v4",
    );
    expect(evidenceCheckout?.with).toMatchObject({
      ref: "${{ github.event.pull_request.head.sha }}",
    });
    const compare = visual.steps.find(
      (step) => step.name === "Compare reviewed baselines or collect evidence",
    );
    expect(compare).toMatchObject({ shell: "pwsh" });
    expect(compare?.env).toBeUndefined();
    expect(compare?.run).toContain("pnpm test:visual");
    expect(compare?.run).toContain("Missing reviewed windows visual baselines");
    expect(compare?.run).toContain("-ne 31");
    const evidenceUpload = visual.steps.find(
      (step) => step.name === "Upload Windows visual evidence",
    );
    expect(evidenceUpload).toMatchObject({
      if: "always()",
      uses: "actions/upload-artifact@v4",
    });
    expect(String(evidenceUpload?.with?.path)).toContain(
      "test-results/playwright",
    );
    expect(String(evidenceUpload?.with?.path)).not.toContain(
      "resources/visual-baselines/windows",
    );

    const accept = workflow.jobs["reviewed-baseline-commit"];
    expect(accept["runs-on"]).toBe("windows-2025");
    expect(accept.needs).toBe("visual");
    expect(accept.if).toBe(
      "needs.visual.result == 'success' && " +
        "github.event.action == 'labeled' && " +
        "github.event.label.name == 'accept-windows-visuals' && " +
        "github.event.pull_request.head.repo.full_name == github.repository",
    );
    expectWorkflowBootstrap(accept.steps);
    const acceptedCheckout = accept.steps.find(
      (step) => step.uses === "actions/checkout@v4",
    );
    expect(acceptedCheckout?.with).toEqual({
      "fetch-depth": 0,
      ref: "${{ github.event.pull_request.head.sha }}",
    });
    expect(acceptedCheckout?.with?.ref).toBe(evidenceCheckout?.with?.ref);
    const update = accept.steps.find(
      (step) => step.name === "Generate reviewed Windows baselines",
    );
    expect(update).toMatchObject({
      env: { ONEPIX_ACCEPT_VISUALS: "1" },
      run: "pnpm visual:update -- --platform windows",
    });
    expect(
      accept.steps.find(
        (step) => step.name === "Compare reviewed Windows baselines",
      )?.run,
    ).toBe("pnpm test:visual");
    const bundle = accept.steps.find(
      (step) => step.name === "Create Windows baseline commit bundle",
    );
    expect(bundle?.run).toContain(
      'git commit -m "test: add reviewed Windows visual baselines"',
    );
    expect(bundle?.run).toContain("git bundle create");
    expect(bundle?.run).not.toContain("git push");
    const reviewedUpload = accept.steps.find(
      (step) => step.name === "Upload reviewed Windows baseline commit",
    );
    expect(String(reviewedUpload?.with?.path)).toContain(
      "windows-visual-baselines.bundle",
    );
    expect(String(reviewedUpload?.with?.path)).toContain(
      "resources/visual-baselines/windows",
    );
  });

  it("accepts smoke only after the closed Preload API reports healthy isolation", async () => {
    const verifier = (await import(
      `${pathToFileURL(verifierPath).href}?contract=${Date.now()}`
    )) as {
      parseDevToolsPort(output: string): number | undefined;
      validateRendererProbe(
        probe: RendererProbe,
        expectedTemplates: RendererProbe["templates"],
      ): void;
    };
    const expectedTemplates = productionTemplateCatalog.map(([id]) => ({
      digest: "a".repeat(64),
      id,
      version: "1.0.0",
    }));
    const healthyProbe: RendererProbe = {
      apiKeys: ["dialog", "health", "settings", "task", "templates"],
      electron: "undefined",
      health: { ok: true },
      ipcRenderer: "undefined",
      process: "undefined",
      require: "undefined",
      templates: expectedTemplates,
      title: "onePix / 一素",
      url: "onepix://app/index.html",
      workbenchReady: true,
    };

    expect(
      verifier.parseDevToolsPort(
        "DevTools listening on ws://127.0.0.1:45123/devtools/browser/id",
      ),
    ).toBe(45_123);
    expect(verifier.parseDevToolsPort("not ready")).toBeUndefined();

    expect(() =>
      verifier.validateRendererProbe(healthyProbe, expectedTemplates)
    ).not.toThrow();
    for (const invalidProbe of [
      { ...healthyProbe, health: { ok: false } },
      { ...healthyProbe, process: "object" },
      { ...healthyProbe, require: "function" },
      { ...healthyProbe, electron: "object" },
      { ...healthyProbe, ipcRenderer: "object" },
      { ...healthyProbe, apiKeys: ["health"] },
      { ...healthyProbe, templates: [] },
      {
        ...healthyProbe,
        templates: healthyProbe.templates.map((template, index) =>
          index === 0 ? { ...template, digest: "b".repeat(64) } : template
        ),
      },
      { ...healthyProbe, title: "Electron" },
      { ...healthyProbe, url: "https://fixture.invalid/" },
      { ...healthyProbe, workbenchReady: false },
    ]) {
      expect(() =>
        verifier.validateRendererProbe(invalidProbe, expectedTemplates)
      ).toThrow();
    }
  });

  it("fails Windows cleanup when the final snapshot discovers a late descendant", async () => {
    const verifier = (await import(
      `${pathToFileURL(verifierPath).href}?windows-cleanup=${Date.now()}`
    )) as {
      createWindowsCleanupScript(rootPid: number): string;
    };
    const script = verifier.createWindowsCleanupScript(42_424);
    const finalSnapshotIndex = script.indexOf(
      "$finalProcesses = @(Get-CimInstance Win32_Process)",
    );
    const finalExpansionIndex = script.indexOf(
      "Expand-OwnedProcesses $finalProcesses $owned",
    );
    const lateDescendantFailureIndex = script.indexOf(
      "$owned.Count -ne $ownedCountBeforeFinal",
    );

    expect(script).toContain("42424");
    expect(script).toContain("function Expand-OwnedProcesses");
    expect(script).toContain("ParentProcessId");
    expect(script).toContain("Stop-Process");
    expect(finalSnapshotIndex).toBeGreaterThan(-1);
    expect(finalExpansionIndex).toBeGreaterThan(finalSnapshotIndex);
    expect(lateDescendantFailureIndex).toBeGreaterThan(finalExpansionIndex);
    expect(script.slice(lateDescendantFailureIndex)).toMatch(/exit 1/iu);
  });

  it.runIf(process.platform === "win32")(
    "executes Windows cleanup fail-closed when a descendant appears in the final snapshot",
    async () => {
      const verifier = (await import(
        `${pathToFileURL(verifierPath).href}?windows-runtime=${Date.now()}`
      )) as {
        createWindowsCleanupScript(rootPid: number): string;
      };
      const cleanupScript = verifier.createWindowsCleanupScript(42_424);
      const harness = `
$global:snapshotCount = 0
function Get-CimInstance($className) {
  $global:snapshotCount++
  if ($global:snapshotCount -eq 9) {
    [pscustomobject]@{ ProcessId = 52525; ParentProcessId = 42424 }
  }
}
function Stop-Process($Id, [switch]$Force, $ErrorAction) {}
function Start-Sleep($Milliseconds) {}
${cleanupScript}
`.trim();

      await expect(
        execFileAsync(
          "pwsh",
          ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", harness],
          { cwd: repositoryRoot },
        ),
      ).rejects.toMatchObject({ code: 1 });
    },
  );

  it("rejects Python from a package fixture", async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-package-contract-"));
    const forbiddenFile = join(fixtureRoot, "resources", "app", "forbidden.py");
    await mkdir(dirname(forbiddenFile), { recursive: true });
    await writeFile(forbiddenFile, "print('not allowed')\n", "utf8");

    try {
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/forbidden\.py|Python/i),
      });
    } finally {
      await rm(fixtureRoot, { force: true, recursive: true });
    }
  });

  it("rejects Python invocation inside an allowed Main entry", async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-package-contract-"));
    const archiveSource = await mkdtemp(join(tmpdir(), "onepix-asar-contract-"));
    const archivePath = join(fixtureRoot, "resources", "app.asar");
    await Promise.all([
      mkdir(join(archiveSource, "out", "main"), { recursive: true }),
      mkdir(join(archiveSource, "out", "preload"), { recursive: true }),
      mkdir(join(archiveSource, "out", "renderer"), { recursive: true }),
      mkdir(dirname(archivePath), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(archiveSource, "package.json"), validAppPackageJson, "utf8"),
      writeFile(
        join(archiveSource, "out", "main", "index.js"),
        "exec('py -3 worker.py');",
        "utf8",
      ),
      writeFile(join(archiveSource, "out", "main", "utility.js"), "export {};", "utf8"),
      writeFile(join(archiveSource, "out", "preload", "index.mjs"), "export {};", "utf8"),
      writeRendererEntries(archiveSource),
    ]);
    await createPackage(archiveSource, archivePath);

    try {
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining(
          "forbidden Python invocation out/main/index.js",
        ),
      });
    } finally {
      await Promise.all([
        rm(fixtureRoot, { force: true, recursive: true }),
        rm(archiveSource, { force: true, recursive: true }),
      ]);
    }
  });

  it("does not treat third-party license prose as a Python invocation", async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-package-contract-"));
    const archiveSource = await mkdtemp(join(tmpdir(), "onepix-asar-contract-"));
    const archivePath = join(fixtureRoot, "resources", "app.asar");
    await Promise.all([
      mkdir(join(archiveSource, "out", "main"), { recursive: true }),
      mkdir(join(archiveSource, "out", "preload"), { recursive: true }),
      mkdir(join(archiveSource, "out", "renderer"), { recursive: true }),
      mkdir(dirname(archivePath), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(archiveSource, "package.json"), validAppPackageJson, "utf8"),
      writeFile(join(archiveSource, "out", "main", "index.js"), "export {};", "utf8"),
      writeFile(join(archiveSource, "out", "main", "utility.js"), "export {};", "utf8"),
      writeFile(join(archiveSource, "out", "preload", "index.mjs"), "export {};", "utf8"),
      writeRendererEntries(archiveSource),
      writeFile(
        join(fixtureRoot, "LICENSES.chromium.html"),
        "Includes software maintained by the Python Software Foundation.",
        "utf8",
      ),
    ]);
    await createPackage(archiveSource, archivePath);

    try {
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).resolves.toMatchObject({
        stdout: expect.stringContaining("Verified 1 app.asar archive"),
      });
    } finally {
      await Promise.all([
        rm(fixtureRoot, { force: true, recursive: true }),
        rm(archiveSource, { force: true, recursive: true }),
      ]);
    }
  });

  it("rejects application files outside the sealed ASAR allowlist", async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-package-contract-"));
    const archiveSource = await mkdtemp(join(tmpdir(), "onepix-asar-contract-"));
    const archivePath = join(fixtureRoot, "resources", "app.asar");
    await Promise.all([
      mkdir(join(archiveSource, "out", "main"), { recursive: true }),
      mkdir(join(archiveSource, "out", "preload"), { recursive: true }),
      mkdir(join(archiveSource, "out", "renderer"), { recursive: true }),
      mkdir(join(archiveSource, "node_modules", "unused"), { recursive: true }),
      mkdir(dirname(archivePath), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(archiveSource, "package.json"), validAppPackageJson, "utf8"),
      writeFile(join(archiveSource, "out", "main", "index.js"), "export {};", "utf8"),
      writeFile(join(archiveSource, "out", "main", "utility.js"), "export {};", "utf8"),
      writeFile(join(archiveSource, "out", "preload", "index.mjs"), "export {};", "utf8"),
      writeRendererEntries(archiveSource),
      writeFile(
        join(archiveSource, "node_modules", "unused", "index.js"),
        "export const unused = true;",
        "utf8",
      ),
    ]);
    await createPackage(archiveSource, archivePath);

    try {
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/unexpected app\.asar entry.*node_modules/iu),
      });
    } finally {
      await Promise.all([
        rm(fixtureRoot, { force: true, recursive: true }),
        rm(archiveSource, { force: true, recursive: true }),
      ]);
    }
  });

  it("requires bootable onePix metadata inside app.asar", async () => {
    const fixture = await createArchiveFixture("{}");
    try {
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/package\.json.*(?:metadata|main|name|version)/iu),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  });

  it("rejects standard Python runtime filenames from the package tree", async () => {
    for (const runtimeName of [
      "python311.dll",
      "python311.zip",
      "libpython3.11.so",
      "pythonw.exe",
      "tool.pyw",
      "module.pyd",
    ]) {
      const fixture = await createArchiveFixture();
      const runtimePath = join(fixture.fixtureRoot, "runtime", runtimeName);
      await mkdir(dirname(runtimePath), { recursive: true });
      await writeFile(runtimePath, "runtime", "utf8");
      try {
        await expect(
          execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
            cwd: repositoryRoot,
          }),
        ).rejects.toMatchObject({
          stderr: expect.stringContaining(runtimeName),
        });
      } finally {
        await removeArchiveFixture(fixture);
      }
    }
  });

  it("rejects sidecar files not declared unpacked in the ASAR header", async () => {
    const fixture = await createArchiveFixture();
    const unexpectedPath = join(
      `${fixture.archivePath}.unpacked`,
      "runtime",
      "helper.bin",
    );
    await mkdir(dirname(unexpectedPath), { recursive: true });
    await writeFile(unexpectedPath, "not declared by ASAR", "utf8");
    try {
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/runtime\/helper\.bin.*unexpected unpacked/iu),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  });

  it.skipIf(process.platform === "win32")(
    "rejects symbolic links from app.asar.unpacked",
    async () => {
      const fixture = await createArchiveFixture();
      const targetPath = join(fixture.fixtureRoot, "target.bin");
      const linkPath = join(`${fixture.archivePath}.unpacked`, "runtime-link");
      await mkdir(dirname(linkPath), { recursive: true });
      await writeFile(targetPath, "external runtime", "utf8");
      await symlink(targetPath, linkPath);
      try {
        await expect(
          execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
            cwd: repositoryRoot,
          }),
        ).rejects.toMatchObject({
          stderr: expect.stringMatching(/runtime-link.*symbolic link/iu),
        });
      } finally {
        await removeArchiveFixture(fixture);
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "rejects symbolic links stored inside app.asar",
    async () => {
      const fixture = await createArchiveFixture();
      const mainEntry = join(fixture.archiveSource, "out", "main", "index.js");
      await rm(mainEntry);
      await symlink("utility.js", mainEntry);
      await rm(fixture.archivePath);
      await createPackage(fixture.archiveSource, fixture.archivePath);
      try {
        await expect(
          execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
            cwd: repositoryRoot,
          }),
        ).rejects.toMatchObject({
          stderr: expect.stringMatching(/out\/main\/index\.js.*symbolic link/iu),
        });
      } finally {
        await removeArchiveFixture(fixture);
      }
    },
  );

  it("fails closed when an ASAR entry cannot be read completely", async () => {
    const fixture = await createArchiveFixture();
    const archiveSize = (await stat(fixture.archivePath)).size;
    await truncate(fixture.archivePath, archiveSize - 8);
    try {
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/(?:unable|failed|missing|read|extract|archive)/iu),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  });
});

function expectWorkflowBootstrap(steps: readonly WorkflowStep[]): void {
  expect(
    steps.find((step) => step.uses === "actions/setup-node@v4")?.with,
  ).toEqual({ "node-version": "24" });
  expect(steps.find((step) => step.name === "Enable pnpm")?.run).toBe(
    "corepack enable",
  );
  expect(steps.find((step) => step.name === "Install dependencies")?.run).toBe(
    "pnpm install --frozen-lockfile",
  );
  expect(
    steps.find((step) => step.name === "Install Electron binary")?.run,
  ).toBe("pnpm electron:install");
}
