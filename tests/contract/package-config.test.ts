import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  appendFile,
  cp,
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
import { basename, dirname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createPackage } from "@electron/asar";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

import { productionTemplateCatalog } from "../../resources/template-sources/catalog.js";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import { M5B_PROVIDER_SOURCE_PATHS } from "../../scripts/m5b/provider-source-paths.mjs";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import { M5C_PROVIDER_SOURCE_PATHS } from "../../scripts/m5c/provider-source-paths.mjs";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import { M5D_PROVIDER_SOURCE_PATHS } from "../../scripts/m5d/provider-source-paths.mjs";
// @ts-expect-error Executable package verifier intentionally has no declaration file.
import { runtimeImportsFromSource } from "../../scripts/verify-package.runtime.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const builderConfigPath = join(repositoryRoot, "electron-builder.yml");
const electronViteConfigPath = join(
  repositoryRoot,
  "apps",
  "desktop",
  "electron.vite.config.ts",
);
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
const verifierRuntimePath = join(
  repositoryRoot,
  "scripts",
  "verify-package.runtime.mjs",
);
const actionReferences = Object.freeze({
  "actions/attest": "36051bcae73b7c2a8a6945a48cbf80953c6baa35",
  "actions/checkout": "11d5960a326750d5838078e36cf38b85af677262",
  "actions/download-artifact": "d3f86a106a0bac45b974a628896c90dbdf5c8093",
  "actions/setup-node": "49933ea5288caeca8642d1e84afbd3f7d6820020",
  "actions/upload-artifact": "ea165f8d65b6e75b540449e92b4886f43607fa02",
  "astral-sh/setup-uv": "c771a70e6277c0a99b617c7a806ffedaca235ff9",
  "pnpm/action-setup": "f40ffcd9367d9f12939873eb1018b921a783ffaa",
});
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
const governedProviderSourcePaths = Object.freeze([
  "packages/provider-adapters/src/core/canonical-json.ts",
  "packages/provider-adapters/src/core/failure.ts",
  "packages/provider-adapters/src/core/index.ts",
  "packages/provider-adapters/src/core/operation.ts",
  "packages/provider-adapters/src/core/registry.ts",
  "packages/provider-adapters/src/core/semaphore.ts",
  "packages/provider-adapters/src/core/snapshot.ts",
  "packages/provider-adapters/src/http/contracts.ts",
  "packages/provider-adapters/src/http/endpoint-policy.ts",
  "packages/provider-adapters/src/http/index.ts",
  "packages/provider-adapters/src/index.ts",
  "packages/provider-adapters/src/internal/provider-http-redirect.ts",
  "packages/provider-adapters/src/internal/provider-http-transport-test-seam.ts",
  "packages/provider-adapters/src/internal/test-only-provider-http-grant.ts",
  "packages/provider-adapters/src/node/http-transport.ts",
  "packages/provider-adapters/src/node/index.ts",
  "packages/provider-adapters/src/openai-compatible/index.ts",
  "packages/provider-adapters/src/openai-compatible/registration.ts",
  "packages/provider-adapters/src/openai-compatible/schemas.ts",
  "packages/provider-adapters/src/openai-compatible/text-adapter.ts",
  ...M5B_PROVIDER_SOURCE_PATHS,
  ...M5C_PROVIDER_SOURCE_PATHS,
  ...M5D_PROVIDER_SOURCE_PATHS,
]);

interface BuilderConfig {
  appId: string;
  asar: boolean;
  asarUnpack: string[];
  electronDist: string;
  extraResources: Array<{
    filter?: string[];
    from: string;
    to: string;
  }>;
  files: string[];
  mac: {
    extraResources: Array<{ from: string; to: string }>;
    identity: null;
    target: Array<{ target: string }>;
  };
  productName: string;
  publish?: unknown;
  win: {
    extraResources: Array<{ from: string; to: string }>;
    target: Array<{ target: string }>;
  };
}

interface RootPackage {
  devDependencies: Record<string, string>;
  scripts: Record<string, string>;
}

interface ElectronViteConfig {
  main: {
    build: {
      externalizeDeps: { exclude: string[] };
      rollupOptions: { plugins?: unknown[] };
    };
  };
  preload: {
    build: { externalizeDeps: { exclude: string[] } };
  };
}

interface WorkflowStep {
  "continue-on-error"?: boolean;
  env?: Record<string, string>;
  id?: string;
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

interface WorkflowTriggers {
  pull_request: null | {
    types?: string[];
  };
  push: {
    branches: string[];
  };
}

interface AttestationPermissions {
  attestations: "write";
  contents: "read";
  "id-token": "write";
}

interface M5AAuditPermissions {
  actions: "read";
  attestations: "read";
  contents: "read";
}

interface WindowsVisualWorkflowConfig {
  env: CheckoutEnvironment;
  on: WorkflowTriggers;
  jobs: {
    "reviewed-baseline-commit": {
      if: string;
      needs: string;
      "runs-on": string;
      steps: WorkflowStep[];
    };
    visual: {
      if: string;
      outputs: Record<string, string>;
      permissions: AttestationPermissions;
      "runs-on": string;
      steps: WorkflowStep[];
    };
  };
  permissions: { contents: "read" };
}

interface WorkflowConfig {
  env: CheckoutEnvironment & { PIXELLE_REFERENCE_ROOT: string };
  on: WorkflowTriggers & {
    workflow_dispatch: {
      inputs: Record<string, Record<string, unknown>>;
    };
  };
  jobs: {
    "m5a-audit": {
      if: string;
      needs: string[];
      permissions: M5AAuditPermissions;
      steps: WorkflowStep[];
    };
    "m5a-contract": {
      permissions: AttestationPermissions;
      "runs-on": string;
      steps: WorkflowStep[];
    };
    "m5e-audit": {
      if: string;
      needs: string[];
      permissions: M5AAuditPermissions;
      "runs-on": string;
      steps: WorkflowStep[];
    };
    "m5e-local": {
      if: string;
      permissions: AttestationPermissions;
      "runs-on": string;
      steps: WorkflowStep[];
      "timeout-minutes": number;
    };
    "m5e-media-rc": {
      if: string;
      needs: string[];
      permissions: AttestationPermissions;
      "runs-on": string;
      steps: WorkflowStep[];
      "timeout-minutes": number;
    };
    package: {
      permissions: AttestationPermissions;
      "runs-on": string;
      steps: WorkflowStep[];
      "timeout-minutes": number;
      strategy: {
        matrix: {
          include: Array<Record<string, string>>;
        };
      };
    };
    publish: {
      environment: string;
      if: string;
      "runs-on": string;
      steps: WorkflowStep[];
      "timeout-minutes": number;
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

interface RendererTarget {
  id: string;
  url: string;
  webSocketDebuggerUrl: string;
}

interface ArchiveFixture {
  archivePath: string;
  archiveSource: string;
  fixtureRoot: string;
}

function packagedResourcesRoot(packageRoot: string): string {
  return process.platform === "win32"
    ? join(packageRoot, "resources")
    : join(packageRoot, "onePix.app", "Contents", "Resources");
}

async function buildInputManifest(
  omittedPaths: readonly string[] = [],
  additionalPaths: readonly string[] = [],
): Promise<string> {
  const omitted = new Set(omittedPaths);
  const inputs = await Promise.all([...governedProviderSourcePaths, ...additionalPaths]
    .filter((path) => !omitted.has(path))
    .map(async (path) => ({
      path,
      sha256: createHash("sha256").update(await readFile(join(repositoryRoot, path))).digest("hex"),
    })));
  inputs.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  return JSON.stringify({ inputs, schemaVersion: 1 });
}

async function createArchiveFixture(
  packageJson = validAppPackageJson,
): Promise<ArchiveFixture> {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-package-contract-"));
  const archiveSource = await mkdtemp(join(tmpdir(), "onepix-asar-contract-"));
  const archivePath = join(packagedResourcesRoot(fixtureRoot), "app.asar");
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
    writeFile(join(archiveSource, "out", "main", "m5a-build-inputs.json"), await buildInputManifest(), "utf8"),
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

async function installPackagedResources(packageRoot: string): Promise<void> {
  const target = `${process.platform}-${process.arch}`;
  if (!["darwin-arm64", "darwin-x64", "win32-x64"].includes(target)) {
    throw new Error(`Unsupported package fixture target: ${target}`);
  }
  const packagedRoot = packagedResourcesRoot(packageRoot);
  await cp(join(repositoryRoot, ".cache", "ffmpeg", target), join(packagedRoot, "ffmpeg"), {
    recursive: true,
  });
  await cp(join(repositoryRoot, "resources", "templates"), join(packagedRoot, "templates"), {
    recursive: true,
  });
  await mkdir(join(packagedRoot, "workflows"), { recursive: true });
  await Promise.all([
    cp(
      join(repositoryRoot, "resources", "workflows", "manifest.json"),
      join(packagedRoot, "workflows", "manifest.json"),
    ),
    cp(
      join(repositoryRoot, "resources", "workflows", "compiled"),
      join(packagedRoot, "workflows", "compiled"),
      { recursive: true },
    ),
  ]);
  await cp(
    join(repositoryRoot, "resources", "third-party", "ffmpeg"),
    join(packagedRoot, "third-party", "ffmpeg"),
    { recursive: true },
  );
  await cp(
    join(repositoryRoot, "resources", "third-party", "ws"),
    join(packagedRoot, "third-party", "ws"),
    { recursive: true },
  );
  await cp(
    join(repositoryRoot, "resources", "third-party", "release"),
    join(packagedRoot, "licenses"),
    {
      filter: (source) => [
        "release",
        "THIRD_PARTY_NOTICES.md",
        "third-party.cdx.json",
      ].includes(basename(source)),
      recursive: true,
    },
  );
  await cp(
    join(repositoryRoot, "resources", "fonts"),
    join(packagedRoot, "licenses", "fonts"),
    {
      filter: (source) => ["fonts", "LICENSE.json", "OFL.txt"].includes(basename(source)),
      recursive: true,
    },
  );
}

describe("desktop package configuration", () => {
  it("requires every governed provider source in the sealed Main build-input manifest", async () => {
    const fixture = await createArchiveFixture();
    const omitted = governedProviderSourcePaths.at(-1)!;
    try {
      await writeFile(
        join(fixture.archiveSource, "out", "main", "m5a-build-inputs.json"),
        await buildInputManifest([omitted]),
        "utf8",
      );
      await createPackage(fixture.archiveSource, fixture.archivePath);
      await installPackagedResources(fixture.fixtureRoot);

      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
        cwd: repositoryRoot,
      })).rejects.toMatchObject({
        stderr: expect.stringContaining(`missing governed provider source ${omitted}`),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it("rejects a provider build input outside the exact governed source allowlist", async () => {
    const fixture = await createArchiveFixture();
    const ungoverned = "packages/provider-adapters/src/json-dup-key-validator.d.ts";
    try {
      await writeFile(
        join(fixture.archiveSource, "out", "main", "m5a-build-inputs.json"),
        await buildInputManifest([], [ungoverned]),
        "utf8",
      );
      await createPackage(fixture.archiveSource, fixture.archivePath);
      await installPackagedResources(fixture.fixtureRoot);

      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
        cwd: repositoryRoot,
      })).rejects.toMatchObject({
        stderr: expect.stringContaining(`ungoverned provider source ${ungoverned}`),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it("emits one sorted candidate-owned Main build-input manifest", async () => {
    const imported = await import(`${pathToFileURL(electronViteConfigPath).href}?m5a-manifest=${Date.now()}`) as {
      default: ElectronViteConfig;
    };
    const plugin = imported.default.main.build.rollupOptions.plugins?.find((candidate) => {
      return typeof candidate === "object" && candidate !== null && "name" in candidate &&
        candidate.name === "onepix-m5a-build-inputs";
    }) as {
      generateBundle?: (this: {
        error(message: string): never;
        emitFile(file: { fileName: string; source: string; type: "asset" }): void;
        getModuleIds(): Iterable<string>;
      }) => void;
    } | undefined;
    if (plugin?.generateBundle === undefined) {
      throw new TypeError("M5A Main build-input manifest plugin is unavailable");
    }
    const emitted: Array<{ fileName: string; source: string; type: "asset" }> = [];
    const first = join(repositoryRoot, "apps", "desktop", "src", "main", "index.ts");
    const second = join(repositoryRoot, "apps", "desktop", "src", "utility", "index.ts");
    const inputs = await Promise.all([first, second].map(async (path) => ({
      path: path.slice(repositoryRoot.length + 1).split("\\").join("/"),
      sha256: createHash("sha256").update(await readFile(path)).digest("hex"),
    })));

    plugin.generateBundle.call({
      error(message: string): never { throw new Error(message); },
      emitFile(file) { emitted.push(file); },
      getModuleIds() {
        return ["node:crypto", "\0virtual:onepix", "vite:virtual", `${second}?commonjs-proxy`, first];
      },
    });

    expect(emitted).toEqual([{
      fileName: "m5a-build-inputs.json",
      source: JSON.stringify({
        inputs: inputs.sort((left, right) => Buffer.compare(
          Buffer.from(left.path),
          Buffer.from(right.path),
        )),
        schemaVersion: 1,
      }),
      type: "asset",
    }]);
    expect(() => plugin.generateBundle!.call({
      emitFile() {},
      error(message: string): never { throw new Error(message); },
      getModuleIds() { return ["/outside/candidate.ts"]; },
    })).toThrow(/outside.*repository|candidate.*root/iu);
  });

  it("pins every trusted workflow Action to its reviewed immutable commit", async () => {
    const uses: string[] = [];
    const collectUses = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(collectUses);
        return;
      }
      if (value === null || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        if (key === "uses" && typeof child === "string") uses.push(child);
        collectUses(child);
      }
    };
    for (const path of [workflowPath, windowsVisualWorkflowPath]) {
      collectUses(parse(await readFile(path, "utf8")));
    }

    expect(uses.length).toBeGreaterThan(0);
    for (const reference of uses) {
      expect(reference).toMatch(/^[^/]+\/[^@/]+@[a-f0-9]{40}$/u);
      const [action, revision] = reference.split("@");
      expect(revision).toBe(actionReferences[action as keyof typeof actionReferences]);
    }
  });

  it("binds every M5A trusted artifact to the exact current run attempt", async () => {
    const workflow = parse(await readFile(workflowPath, "utf8")) as WorkflowConfig;
    const contract = workflow.jobs["m5a-contract"];
    expect(contract["runs-on"]).toBe("macos-15-intel");
    expect(contract.permissions).toEqual({
      attestations: "write",
      contents: "read",
      "id-token": "write",
    });
    expect(contract.steps.find((step) => step.name === "M5A canonical")?.run)
      .toBe("pnpm test:m5a:canonical");
    expect(contract.steps.find((step) => step.name === "M5A repeat")?.run)
      .toBe("pnpm test:m5a:repeat");
    expect(
      contract.steps.find((step) => step.name === "Provision target FFmpeg"),
    ).toMatchObject({
      run: "pnpm ffmpeg:provision -- --target darwin-x64",
    });
    expect(
      contract.steps.find((step) => step.name === "Verify target media runtime"),
    ).toMatchObject({
      run: "pnpm ffmpeg:verify -- --target darwin-x64",
    });
    expect(
      contract.steps
        .filter((step) => step.name?.startsWith("Attest M5A"))
        .map((step) => step.with?.["subject-path"]),
    ).toEqual([
      "test-results/m5a/trusted/contract.json",
      "test-results/m5a/${{ github.sha }}/local/repeat-summary.json",
    ]);
    expect(
      contract.steps.find((step) => step.name === "Write M5A contract record"),
    ).toMatchObject({
      env: {
        ONEPIX_EVIDENCE_CANDIDATE: "${{ github.sha }}",
      },
      run:
        "node scripts/write-m5a-trusted-record.mjs " +
        "--lane contract " +
        "--output test-results/m5a/trusted/contract.json " +
        "--subject test-results/m5a/${{ github.sha }}/local/repeat-summary.json",
    });
    expect(
      contract.steps.find((step) => step.name === "Upload M5A contract evidence"),
    ).toMatchObject({
      uses:
        "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      with: {
        "if-no-files-found": "error",
        name:
          "onepix-m5a-contract-${{ github.run_id }}-${{ github.run_attempt }}",
        path:
          "apps/desktop/out/**\n" +
          "test-results/m5a/${{ github.sha }}/local/**\n" +
          "test-results/m5a/trusted/contract.json\n",
      },
    });

    expect(
      workflow.jobs.package.strategy.matrix.include.map((lane) => [
        lane["runtime-target"],
        lane["package-subject"],
      ]),
    ).toEqual([
      ["darwin-x64", "release/mac/onePix.app/Contents/Resources/app.asar"],
      ["darwin-arm64", "release/mac-arm64/onePix.app/Contents/Resources/app.asar"],
      ["win32-x64", "release/win-unpacked/resources/app.asar"],
    ]);
    const packageSteps = workflow.jobs.package.steps;
    expect(
      packageSteps.find((step) => step.name === "Verify M5A package"),
    ).toMatchObject({
      env: {
        ONEPIX_EVIDENCE_CANDIDATE: "${{ github.sha }}",
      },
      run:
        "node scripts/verify-package.mjs release " +
        "--evidence \"test-results/m5a/package-${{ matrix.runtime-target }}-scan.json\"",
    });
    expect(
      packageSteps.find((step) => step.name === "Write M5A package record"),
    ).toMatchObject({
      env: {
        ONEPIX_EVIDENCE_CANDIDATE: "${{ github.sha }}",
      },
      run:
        "node scripts/write-m5a-trusted-record.mjs " +
        "--lane package " +
        "--runtime-target \"${{ matrix.runtime-target }}\" " +
        "--output \"test-results/m5a/trusted/package-${{ matrix.runtime-target }}.json\" " +
        "--subject \"test-results/m5a/package-${{ matrix.runtime-target }}-scan.json\"",
    });
    expect(
      packageSteps
        .filter((step) => step.name?.startsWith("Attest M5A"))
        .map((step) => step.with?.["subject-path"]),
    ).toEqual([
      "test-results/m5a/trusted/package-${{ matrix.runtime-target }}.json",
      "test-results/m5a/package-${{ matrix.runtime-target }}-scan.json",
      "${{ matrix.package-subject }}",
    ]);
    expect(
      packageSteps.find((step) => step.name === "Upload M5A package evidence"),
    ).toMatchObject({
      uses:
        "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      with: {
        "if-no-files-found": "error",
        name:
          "onepix-m5a-package-${{ matrix.runtime-target }}-${{ github.run_id }}-${{ github.run_attempt }}",
        path:
          "test-results/m5a/trusted/package-${{ matrix.runtime-target }}.json\n" +
          "test-results/m5a/package-${{ matrix.runtime-target }}-scan.json\n" +
          "${{ matrix.package-subject }}\n",
      },
    });

    const audit = workflow.jobs["m5a-audit"];
    expect(audit.if).toBe("always()");
    expect(audit.needs).toEqual(["m5a-contract", "package"]);
    expect(audit.permissions).toEqual({
      actions: "read",
      attestations: "read",
      contents: "read",
    });
    const downloads = audit.steps.filter((step) =>
      step.uses?.startsWith("actions/download-artifact@")
    );
    expect(downloads.map((step) => step.with?.name)).toEqual([
      "onepix-m5a-contract-${{ github.run_id }}-${{ github.run_attempt }}",
      "onepix-m5a-package-darwin-x64-${{ github.run_id }}-${{ github.run_attempt }}",
      "onepix-m5a-package-darwin-arm64-${{ github.run_id }}-${{ github.run_attempt }}",
      "onepix-m5a-package-win32-x64-${{ github.run_id }}-${{ github.run_attempt }}",
    ]);
    expect(downloads.every((step) => step.with?.pattern === undefined)).toBe(true);
    expect(downloads.every((step) =>
      String(step.with?.name).includes("${{ github.run_attempt }}"))).toBe(true);
    expect(downloads.map((step) => step.with?.path)).toEqual([
      "trusted-evidence",
      "trusted-evidence",
      "trusted-evidence",
      "trusted-evidence",
    ]);
    const auditStep = audit.steps.find((step) => step.name === "Audit M5A evidence");
    expect(auditStep).toEqual({
      env: {
        GH_TOKEN: "${{ github.token }}",
        ONEPIX_M5A_CONTRACT_RESULT: "${{ needs.m5a-contract.result }}",
        ONEPIX_M5A_PACKAGE_RESULT: "${{ needs.package.result }}",
      },
      name: "Audit M5A evidence",
      run: "pnpm m5a:audit -- --trusted trusted-evidence --require-trusted",
    });
    expect(audit.steps.filter((step) => step.env?.GH_TOKEN !== undefined))
      .toEqual([auditStep]);
  });

  it("runs M5E only for one exact manually dispatched candidate", async () => {
    const workflow = parse(await readFile(workflowPath, "utf8")) as WorkflowConfig;
    const local = workflow.jobs["m5e-local"];
    const media = workflow.jobs["m5e-media-rc"];
    const audit = workflow.jobs["m5e-audit"];
    const dispatchCondition =
      "github.event_name == 'workflow_dispatch' && inputs.candidate_sha == github.sha";

    expect(workflow.on.workflow_dispatch.inputs.approve_paid_media_smoke).toEqual({
      default: false,
      description: "Approve one paid DashScope video release-candidate smoke",
      required: true,
      type: "boolean",
    });
    expect(local.if).toBe(dispatchCondition);
    expect(media.if).toBe(dispatchCondition);
    expect(audit.if).toBe(`always() && ${dispatchCondition}`);
    expect(local).toMatchObject({
      permissions: { attestations: "write", contents: "read", "id-token": "write" },
      "runs-on": "macos-15-intel",
      "timeout-minutes": 360,
    });
    expect(media).toMatchObject({
      needs: ["package", "m5a-contract", "m5e-local"],
      permissions: { attestations: "write", contents: "read", "id-token": "write" },
      "runs-on": "macos-15-intel",
      "timeout-minutes": 30,
    });
    expect(audit).toMatchObject({
      needs: ["package", "m5a-contract", "m5e-local", "m5e-media-rc"],
      permissions: { actions: "read", attestations: "read", contents: "read" },
      "runs-on": "ubuntu-24.04",
    });

    const localCheckout = local.steps.find((step) =>
      step.uses?.startsWith("actions/checkout@") && step.name === undefined
    );
    expect(localCheckout?.with).toEqual({
      "persist-credentials": false,
      ref: "${{ github.sha }}",
    });
    expect(local.steps.find((step) => step.name === "Checkout Python reference"))
      .toMatchObject({
        with: {
          path: "reference/Pixelle-Video",
          ref: "848b054e4fae40dabc62ec58e960b573e83793ac",
          repository: "ATH-MaaS/Pixelle-Video",
        },
      });
    expect(local.steps.find((step) => step.name === "Install dependencies")?.run)
      .toBe("pnpm install --frozen-lockfile");
    expect(local.steps.find((step) => step.name === "Provision target FFmpeg")?.run)
      .toBe("pnpm ffmpeg:provision -- --target darwin-x64");
    expect(local.steps.find((step) => step.name === "Verify target media runtime")?.run)
      .toBe("pnpm ffmpeg:verify -- --target darwin-x64");
    expect(local.steps.find((step) => step.name === "M5E local gate")?.run)
      .toBe("pnpm m5e:gate");
    expect(local.steps.find((step) => step.name === "Write M5E local gate record"))
      .toMatchObject({
        env: {
          ONEPIX_M5E_CANDIDATE: "${{ github.sha }}",
          ONEPIX_M5E_PRODUCER_RESULT: "${{ job.status }}",
        },
        run:
          "node scripts/write-m5e-trusted-record.mjs " +
          "--lane local-gate " +
          "--subject test-results/m5e/${{ github.sha }}/local/audit.json " +
          "--output test-results/m5e/trusted/local-gate.json",
      });
    expect(local.steps
      .filter((step) => step.name?.startsWith("Attest M5E local"))
      .map((step) => step.with?.["subject-path"])).toEqual([
        "test-results/m5e/trusted/local-gate.json",
        "test-results/m5e/${{ github.sha }}/local/audit.json",
      ]);
    expect(local.steps.find((step) => step.name === "Upload M5E local evidence"))
      .toMatchObject({
        with: {
          "if-no-files-found": "error",
          name: "onepix-m5e-local-${{ github.run_id }}-${{ github.run_attempt }}",
          path:
            "test-results/m5e/${{ github.sha }}/local/**\n" +
            "test-results/m5e/trusted/local-gate.json\n" +
            "test-results/m5e/trusted/m5e-local-gate.json\n",
          "retention-days": 1,
        },
      });

    const smoke = media.steps.find((step) => step.name === "M5E media release-candidate smoke");
    expect(smoke).toEqual({
      env: {
        ONEPIX_M5E_BUDGET_APPROVED:
          "${{ inputs.approve_paid_media_smoke && '1' || '0' }}",
        ONEPIX_M5E_CANDIDATE: "${{ github.sha }}",
        ONEPIX_M5E_MEDIA_RC: "1",
        ONEPIX_M5E_MEDIA_SUBJECT: "test-results/m5e/trusted/media-subject.json",
        ONEPIX_RC_DASHSCOPE_API_KEY: "${{ secrets.DASHSCOPE_API_KEY }}",
      },
      name: "M5E media release-candidate smoke",
      run: "pnpm vitest run tests/smoke/m5e-media-rc.smoke.spec.ts",
    });
    expect(media.steps.find((step) => step.name === "Write M5E media record"))
      .toMatchObject({
        env: {
          ONEPIX_M5E_CANDIDATE: "${{ github.sha }}",
          ONEPIX_M5E_PRODUCER_RESULT: "${{ job.status }}",
          ONEPIX_RC_DASHSCOPE_API_KEY: "${{ secrets.DASHSCOPE_API_KEY }}",
        },
        run:
          "node scripts/write-m5e-trusted-record.mjs " +
          "--lane media-rc " +
          "--subject test-results/m5e/trusted/media-subject.json " +
          "--output test-results/m5e/trusted/media-rc.json",
      });
    expect(media.steps
      .filter((step) => step.name?.startsWith("Attest M5E media"))
      .map((step) => step.with?.["subject-path"])).toEqual([
        "test-results/m5e/trusted/media-rc.json",
        "test-results/m5e/trusted/media-subject.json",
      ]);
    expect(media.steps.find((step) => step.name === "Upload M5E media evidence"))
      .toMatchObject({
        with: {
          "if-no-files-found": "error",
          name: "onepix-m5e-media-rc-${{ github.run_id }}-${{ github.run_attempt }}",
          path:
            "test-results/m5e/trusted/media-rc.json\n" +
            "test-results/m5e/trusted/m5e-media-subject.json\n",
          "retention-days": 1,
        },
      });
    expect(JSON.stringify(local)).not.toContain("secrets.");
    expect(JSON.stringify(audit)).not.toContain("secrets.");
    expect(JSON.stringify(media).match(/secrets\.DASHSCOPE_API_KEY/gu)).toHaveLength(2);

    const downloads = audit.steps.filter((step) =>
      step.uses?.startsWith("actions/download-artifact@")
    );
    expect(downloads.map((step) => step.with?.name)).toEqual([
      "onepix-m5a-contract-${{ github.run_id }}-${{ github.run_attempt }}",
      "onepix-m5a-package-darwin-x64-${{ github.run_id }}-${{ github.run_attempt }}",
      "onepix-m5a-package-darwin-arm64-${{ github.run_id }}-${{ github.run_attempt }}",
      "onepix-m5a-package-win32-x64-${{ github.run_id }}-${{ github.run_attempt }}",
      "onepix-m5e-local-${{ github.run_id }}-${{ github.run_attempt }}",
      "onepix-m5e-media-rc-${{ github.run_id }}-${{ github.run_attempt }}",
    ]);
    expect(downloads.map((step) => step.with?.path)).toEqual([
      "trusted-evidence",
      "trusted-evidence",
      "trusted-evidence",
      "trusted-evidence",
      "trusted-evidence/test-results/m5e",
      "trusted-evidence/test-results/m5e/trusted",
    ]);
    const auditStep = audit.steps.find((step) => step.name === "Audit M5E evidence");
    expect(auditStep).toEqual({
      env: {
        GH_TOKEN: "${{ github.token }}",
        ONEPIX_M5A_CONTRACT_RESULT: "${{ needs.m5a-contract.result }}",
        ONEPIX_M5A_PACKAGE_RESULT: "${{ needs.package.result }}",
        ONEPIX_M5E_LOCAL_GATE_RESULT: "${{ needs.m5e-local.result }}",
        ONEPIX_M5E_MEDIA_RC_RESULT: "${{ needs.m5e-media-rc.result }}",
      },
      name: "Audit M5E evidence",
      run:
        "pnpm m5e:audit -- --evidence trusted-evidence " +
        "--trusted trusted-evidence --require-trusted",
    });
    expect(audit.steps.filter((step) => step.env?.GH_TOKEN !== undefined))
      .toEqual([auditStep]);
  });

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
        filter: ["THIRD_PARTY_NOTICES.md", "third-party.cdx.json"],
        from: "../../resources/third-party/release",
        to: "licenses",
      },
      {
        filter: ["LICENSE.json", "OFL.txt"],
        from: "../../resources/fonts",
        to: "licenses/fonts",
      },
      {
        filter: [
          "manifest.json",
          "compiled/catalog.json",
          "compiled/comfyui/*.json",
          "compiled/runninghub/*.json",
        ],
        from: "../../resources/workflows",
        to: "workflows",
      },
      {
        from: "../../resources/third-party/ws",
        to: "third-party/ws",
      },
    ]);
    expect(config.mac.extraResources).toEqual([
      { from: "../../.cache/ffmpeg/darwin-${arch}", to: "ffmpeg" },
      { from: "../../resources/templates", to: "templates" },
      { from: "../../resources/third-party/ffmpeg", to: "third-party/ffmpeg" },
    ]);
    expect(config.win.extraResources).toEqual([
      { from: "../../.cache/ffmpeg/win32-${arch}", to: "ffmpeg" },
      { from: "../../resources/templates", to: "templates" },
      { from: "../../resources/third-party/ffmpeg", to: "third-party/ffmpeg" },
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
      "m3:gate": "node scripts/run-m3-gate.mjs",
      "package:current": "pnpm --filter @onepix/desktop package --dir && node scripts/verify-package.mjs release && node scripts/verify-package.mjs --smoke release",
      "package:mac:arm64": "pnpm --filter @onepix/desktop package --mac --arm64",
      "package:mac:x64": "pnpm --filter @onepix/desktop package --mac --x64",
      "package:win:x64": "pnpm --filter @onepix/desktop package --win --x64",
      "m3:audit": "node scripts/m3-audit.mjs",
      "m5a:audit": "node scripts/m5a-audit.mjs",
      "m5d:audit": "node scripts/m5d-audit.mjs",
      "m5d:gate": "node scripts/run-m5d-gate.mjs",
      "test:m3":
        "pnpm test:m3:unit && pnpm test:m3:coverage && pnpm media:fixtures:check && pnpm templates:check",
      "test:m3:coverage": "vitest run --config vitest.m3-coverage.config.ts",
      "test:m3:unit":
        "vitest run packages/resources/test packages/media/test packages/model-ports/test packages/tools/test tests/contract/m3-legacy-template.contract.test.ts tests/contract/m3-media-golden.contract.test.ts tests/contract/production-templates.test.ts tests/contract/ffmpeg-supply-chain.test.ts",
      "test:m5a": "node scripts/run-m5a-tests.mjs",
      "test:m5a:canonical": "node scripts/run-m5a-canonical.mjs",
      "test:m5a:coverage": "node scripts/run-m5a-coverage.mjs",
      "test:m5a:repeat": "node scripts/run-m5a-repeat.mjs",
      "test:m5d": "node scripts/run-m5d-tests.mjs",
      "test:m5d:coverage": "node scripts/run-m5d-coverage.mjs",
      "test:m5d:repeat": "node scripts/run-m5d-repeat.mjs",
      "test:e2e": "playwright test tests/e2e",
      "test:m3:visual":
        "playwright test tests/visual/templates.electron.spec.ts",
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

  it("bundles non-runtime dependencies into every sealed process entry", async () => {
    const imported = (await import(
      `${pathToFileURL(electronViteConfigPath).href}?contract=${Date.now()}`
    )) as { default: ElectronViteConfig };

    expect(imported.default.main.build.externalizeDeps.exclude).toContain("zod");
    expect(imported.default.main.build.externalizeDeps.exclude).toContain(
      "@onepix/provider-adapters",
    );
    expect(imported.default.main.build.externalizeDeps.exclude).toContain("undici");
    expect(imported.default.main.build.externalizeDeps.exclude).toContain("yazl");
    expect(imported.default.main.build.externalizeDeps.exclude).not.toContain(
      "@onepix/testing",
    );
    expect(imported.default.preload.build.externalizeDeps.exclude).toContain("zod");
    expect(imported.default.preload.build.externalizeDeps.exclude).toContain(
      "@onepix/model-ports",
    );
    expect(imported.default.preload.build.externalizeDeps.exclude).toContain(
      "@onepix/application",
    );
  });

  it("loads resource validators without Node native TypeScript stripping", async () => {
    const [source, rootPackageSource] = await Promise.all([
      readFile(verifierRuntimePath, "utf8"),
      readFile(rootPackagePath, "utf8"),
    ]);
    const rootPackage = JSON.parse(rootPackageSource) as RootPackage;

    expect(source).toContain('from "esbuild"');
    expect(source).not.toContain("registerHooks");
    expect(rootPackage.devDependencies.esbuild).toBe("0.28.1");
  });

  it("extracts canonical entries from archives with Windows lookup separators", async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-package-contract-"));
    const archiveSource = await mkdtemp(join(tmpdir(), "onepix-asar-contract-"));
    const archivePath = join(packagedResourcesRoot(fixtureRoot), "app.asar");
    const entries = [
      ["out", "main", "index.js", "export {};"],
      ["out", "main", "utility.js", "export {};"],
      ["out", "main", "m5a-build-inputs.json", await buildInputManifest()],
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
      await installPackagedResources(fixtureRoot);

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
  }, 60_000);

  it("runs every package target on its matching native GitHub runner", async () => {
    const workflow = parse(await readFile(workflowPath, "utf8")) as WorkflowConfig;
    expect(workflow.on.push.branches).toEqual(["main"]);
    expect(workflow.on.pull_request).toBeNull();
    expect(workflow.on.workflow_dispatch.inputs).toBeDefined();
    expect(JSON.stringify(workflow.on.push)).not.toContain("codex/**");
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.jobs.package.permissions).toEqual({
      attestations: "write",
      contents: "read",
      "id-token": "write",
    });
    expect(workflow.env).toEqual({
      PIXELLE_REFERENCE_ROOT:
        "${{ github.workspace }}/reference/Pixelle-Video",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.autocrlf",
      GIT_CONFIG_VALUE_0: "false",
    });
    expect(workflow.jobs.package["runs-on"]).toBe("${{ matrix.runner }}");
    expect(workflow.jobs.package["timeout-minutes"]).toBe(60);
    expect(workflow.jobs.package.strategy.matrix.include).toEqual([
      {
        name: "macOS x64",
        "package-subject":
          "release/mac/onePix.app/Contents/Resources/app.asar",
        "package-script": "package:mac:x64",
        "runtime-target": "darwin-x64",
        runner: "macos-15-intel",
      },
      {
        name: "macOS arm64",
        "package-subject":
          "release/mac-arm64/onePix.app/Contents/Resources/app.asar",
        "package-script": "package:mac:arm64",
        "runtime-target": "darwin-arm64",
        runner: "macos-15",
      },
      {
        name: "Windows x64",
        "package-subject": "release/win-unpacked/resources/app.asar",
        "package-script": "package:win:x64",
        "runtime-target": "win32-x64",
        runner: "windows-2025",
      },
    ]);
    expect(JSON.stringify(workflow)).not.toMatch(/(?:macos|windows)-latest/iu);

    const steps = workflow.jobs.package.steps;
    expect(steps.find((step) => step.uses === "actions/checkout@11d5960a326750d5838078e36cf38b85af677262")?.with).toEqual({
      "persist-credentials": false,
      ref: "${{ github.sha }}",
    });
    expect(
      steps.find((step) => step.name === "Checkout Python reference"),
    ).toMatchObject({
      uses: "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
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
    const provisionIndex = steps.findIndex(
      (step) => step.name === "Provision target FFmpeg",
    );
    const runtimeVerifyIndex = steps.findIndex(
      (step) => step.name === "Verify target media runtime",
    );
    const templatesIndex = steps.findIndex(
      (step) => step.name === "Check production templates",
    );
    const windowsFramingIndex = steps.findIndex(
      (step) => step.name === "Verify Windows launcher framing",
    );
    const checkIndex = steps.findIndex((step) => step.name === "Check");
    expect(provisionIndex).toBe(electronInstallIndex + 1);
    expect(steps[provisionIndex]?.run).toBe(
      "pnpm ffmpeg:provision -- --target ${{ matrix.runtime-target }}",
    );
    expect(runtimeVerifyIndex).toBe(provisionIndex + 1);
    expect(steps[runtimeVerifyIndex]?.run).toBe(
      "pnpm ffmpeg:verify -- --target ${{ matrix.runtime-target }}",
    );
    expect(templatesIndex).toBe(runtimeVerifyIndex + 1);
    expect(steps[templatesIndex]?.run).toBe("pnpm templates:check");
    expect(windowsFramingIndex).toBe(templatesIndex + 1);
    expect(steps[windowsFramingIndex]).toEqual({
      if: "matrix.runtime-target == 'win32-x64'",
      name: "Verify Windows launcher framing",
      run: "pnpm vitest run packages/media/test/process-supervisor.test.ts -t \"emits bounded Windows launcher stages when tracing is enabled|consumes a chunked Windows launcher frame without waiting for stdin EOF|rejects a Windows launcher frame that ends before its declared length\"",
    });
    expect(checkIndex).toBe(windowsFramingIndex + 1);
    expect(steps.find((step) => step.name === "Check")?.run).toBe("pnpm check");
    expect(steps.find((step) => step.name === "Build")?.run).toBe("pnpm build");
    expect(steps.find((step) => step.name === "Package")?.run).toBe(
      "pnpm run ${{ matrix.package-script }}",
    );
    const packageGate = steps.find(
      (step) => step.name === "M3 gate: package-${{ matrix.runtime-target }}",
    );
    expect(packageGate).toMatchObject({
      env: {
        ONEPIX_EVIDENCE_CANDIDATE: "${{ github.sha }}",
        ONEPIX_EVIDENCE_JOB_NAME: "${{ matrix.name }}",
      },
      run: "pnpm m3:gate -- package-${{ matrix.runtime-target }}",
    });
    expect(steps.some((step) => step.name === "Verify package")).toBe(false);
    expect(steps.some((step) => step.name === "Smoke unpacked package")).toBe(false);
    const packageIndex = steps.findIndex((step) => step.name === "Package");
    const packageGateIndex = steps.indexOf(packageGate!);
    const mediaSmokeIndex = steps.findIndex(
      (step) => step.name === "Smoke target media runtime",
    );
    expect(mediaSmokeIndex).toBe(packageIndex + 1);
    expect(packageGateIndex).toBe(mediaSmokeIndex + 1);
    const setupUv = steps.find((step) => step.name === "Install uv for referee gates");
    expect(setupUv).toMatchObject({
      if: "matrix.runtime-target == 'darwin-x64'",
      uses: "astral-sh/setup-uv@c771a70e6277c0a99b617c7a806ffedaca235ff9",
    });
    const linkReference = steps.find(
      (step) => step.name === "Link sibling Python reference",
    );
    expect(linkReference).toMatchObject({
      if: "matrix.runtime-target == 'darwin-x64'",
    });
    expect(linkReference?.run).toContain("../Pixelle-Video");
    for (const id of [
      "check",
      "build",
      "test-m2",
      "test-m2-coverage",
      "test-m3",
      "renderer-layout",
      "electron-e2e",
      "visual-macos",
      "python-characterization",
      "python-ruff",
    ]) {
      expect(steps.find((step) => step.name === `M3 gate: ${id}`)).toMatchObject({
        env: {
          ONEPIX_EVIDENCE_CANDIDATE:
            "${{ github.sha }}",
          ONEPIX_EVIDENCE_JOB_NAME: "macOS x64",
        },
        if: "matrix.runtime-target == 'darwin-x64'",
        run: `pnpm m3:gate -- ${id}`,
      });
    }
    expect(steps.find((step) => step.name === "Attest M3 evidence")).toEqual({
      if: "always() && hashFiles('test-results/m3/*.json') != ''",
      name: "Attest M3 evidence",
      uses: "actions/attest@36051bcae73b7c2a8a6945a48cbf80953c6baa35",
      with: {
        "subject-path": "test-results/m3/*.json",
      },
    });
    const initializeEvidence = steps.find(
      (step) => step.name === "Initialize text evidence",
    );
    expect(initializeEvidence?.run).toContain("test-results/package-context.txt");
    expect(initializeEvidence?.run).toContain(
      "commit=${{ github.sha }}",
    );
    const uploads = steps.filter((step) =>
      step.uses?.startsWith("actions/upload-artifact@")
    );
    expect(uploads).toHaveLength(3);
    const upload = uploads.find((step) => step.name === "Upload text evidence");
    const visualFailureUpload = uploads.find(
      (step) => step.name === "Upload macOS visual failure evidence",
    );
    expect(upload?.if).toBe("always()");
    expect(upload?.name).toBe("Upload text evidence");
    expect(upload?.with).toEqual({
      "if-no-files-found": "error",
      name:
        "onepix-evidence-${{ matrix.runner }}-${{ github.run_id }}-${{ github.run_attempt }}",
      path: "test-results/**/*.json\ntest-results/**/*.txt\n",
      "retention-days": 1,
    });
    expect(visualFailureUpload).toMatchObject({
      if: "failure() && matrix.runtime-target == 'darwin-x64'",
      name: "Upload macOS visual failure evidence",
      with: {
        "if-no-files-found": "ignore",
        name:
          "onepix-macos-visual-failure-${{ github.run_id }}-${{ github.run_attempt }}",
        path:
          "test-results/playwright/**/actual/*.png\n" +
          "test-results/playwright/**/result.json\n" +
          "test-results/playwright/**/error-context.md\n" +
          "test-results/playwright/**/trace.zip\n",
        "retention-days": 1,
      },
    });

    expect(workflow.on.workflow_dispatch.inputs).toEqual({
      approve_paid_media_smoke: {
        default: false,
        description: "Approve one paid DashScope video release-candidate smoke",
        required: true,
        type: "boolean",
      },
      approve_public_distribution: {
        default: false,
        description: "Confirm this exact candidate is legally approved for public distribution",
        required: true,
        type: "boolean",
      },
      candidate_sha: {
        description: "Exact main-branch commit SHA approved for public distribution",
        required: true,
        type: "string",
      },
    });
    expect(workflow.jobs.publish.if).toBe(
      "github.event_name == 'workflow_dispatch' && " +
        "github.ref == 'refs/heads/main' && " +
        "inputs.approve_public_distribution == true && " +
        "inputs.candidate_sha == github.sha",
    );
    expect(JSON.stringify(workflow.jobs.publish)).not.toContain(
      "M3_PUBLIC_DISTRIBUTION_APPROVED",
    );
    expect(workflow.jobs.publish.environment).toBe("m3-public-distribution");
    expect(workflow.jobs.publish["runs-on"]).toBe("${{ matrix.runner }}");
    expect(workflow.jobs.publish["timeout-minutes"]).toBe(60);
    expect(workflow.jobs.publish.strategy.matrix.include).toEqual(
      workflow.jobs.package.strategy.matrix.include,
    );
    const publishCheckout = workflow.jobs.publish.steps.find(
      (step) => step.uses === "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
    );
    expect(publishCheckout?.with).toEqual({
      "persist-credentials": false,
      ref: "${{ github.sha }}",
    });
    const publishPackageIndex = workflow.jobs.publish.steps.findIndex(
      (step) => step.name === "Package",
    );
    const publishMediaIndex = workflow.jobs.publish.steps.findIndex(
      (step) => step.name === "Smoke target media runtime",
    );
    const publishGateIndex = workflow.jobs.publish.steps.findIndex(
      (step) => step.name === "M3 gate: package-${{ matrix.runtime-target }}",
    );
    expect(publishMediaIndex).toBe(publishPackageIndex + 1);
    expect(publishGateIndex).toBe(publishMediaIndex + 1);
    expect(workflow.jobs.publish.steps[publishGateIndex]).toMatchObject({
      env: {
        ONEPIX_EVIDENCE_CANDIDATE: "${{ github.sha }}",
        ONEPIX_EVIDENCE_JOB_NAME:
          "Approved package upload (${{ matrix.name }})",
      },
      run: "pnpm m3:gate -- package-${{ matrix.runtime-target }}",
    });
    expect(
      workflow.jobs.publish.steps.some(
        (step) => step.uses?.startsWith("actions/attest@"),
      ),
    ).toBe(false);
    const publishUpload = workflow.jobs.publish.steps.find(
      (step) => step.name === "Upload legally approved package",
    );
    expect(publishUpload).toMatchObject({
      uses: "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      with: {
        "if-no-files-found": "error",
        name:
          "onepix-package-${{ matrix.runner }}-${{ github.run_id }}-${{ github.run_attempt }}",
        path: "release/**",
      },
    });
    expect(await readFile(join(repositoryRoot, ".gitignore"), "utf8")).toContain(
      "reference/Pixelle-Video/",
    );
  });

  it("collects and accepts Windows visual baselines without repository write authority", async () => {
    expect(existsSync(windowsVisualWorkflowPath)).toBe(true);

    const workflow = parse(
      await readFile(windowsVisualWorkflowPath, "utf8"),
    ) as WindowsVisualWorkflowConfig;
    expect(workflow.on.push.branches).toEqual(["main"]);
    expect(workflow.on.pull_request).toEqual({
      types: ["opened", "synchronize", "reopened", "labeled"],
    });
    expect(JSON.stringify(workflow.on.push)).not.toContain("codex/**");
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
    expect(visual.permissions).toEqual({
      attestations: "write",
      contents: "read",
      "id-token": "write",
    });
    expect(visual["runs-on"]).toBe("windows-2025");
    expect(visual.outputs).toEqual({
      "evidence-collected": "${{ steps.windows_evidence.outputs.collected }}",
      "review-candidate": "${{ steps.review_candidate.outputs.sha }}",
    });
    expect(visual.if).toBeUndefined();
    expectWorkflowBootstrap(visual.steps);
    const evidenceCheckout = visual.steps.find(
      (step) => step.uses === "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
    );
    expect(evidenceCheckout?.with).toEqual({
      "fetch-depth": 0,
      "persist-credentials": false,
      ref: "${{ github.sha }}",
    });
    const detect = visual.steps.find(
      (step) => step.name === "Detect reviewed Windows baselines",
    );
    expect(detect).toMatchObject({ id: "reviewed_baseline", shell: "pwsh" });
    expect(detect?.run).toContain("resources/visual-baselines/windows/manifest.json");
    const selectCandidate = visual.steps.find(
      (step) => step.name === "Select Windows review candidate",
    );
    expect(selectCandidate).toMatchObject({
      env: {
        ONEPIX_MERGE_CANDIDATE: "${{ github.sha }}",
        ONEPIX_PR_HEAD_CANDIDATE:
          "${{ github.event.pull_request.head.sha }}",
      },
      id: "review_candidate",
      shell: "pwsh",
    });
    expect(selectCandidate?.run).toContain("git checkout --detach");
    expect(selectCandidate?.run).toContain('"sha=$candidate"');
    expect(selectCandidate?.run).toContain("git rev-parse HEAD");
    const gate = visual.steps.find(
      (step) => step.name === "M3 gate: visual-windows",
    );
    expect(gate).toMatchObject({
      env: {
        ONEPIX_EVIDENCE_CANDIDATE: "${{ github.sha }}",
        ONEPIX_EVIDENCE_JOB_NAME: "Windows visual comparison",
      },
      if: "steps.reviewed_baseline.outputs.present == 'true'",
      run: "pnpm m3:gate -- visual-windows",
    });
    const collect = visual.steps.find(
      (step) => step.name === "Collect Windows visual evidence",
    );
    expect(collect).toMatchObject({
      id: "windows_evidence",
      if: "steps.reviewed_baseline.outputs.present != 'true'",
      shell: "pwsh",
    });
    expect(collect?.env).toBeUndefined();
    expect(collect?.run).toContain("pnpm test:visual");
    expect(collect?.run).toContain("Missing reviewed windows visual baselines");
    expect(collect?.run).toContain("-ne 31");
    expect(collect?.run).toContain('"collected=true"');
    expect(collect?.run?.trimEnd()).toMatch(/exit 0$/u);
    expect(
      visual.steps.find((step) => step.name === "Attest M3 evidence"),
    ).toEqual({
      if: "always() && hashFiles('test-results/m3/*.json') != ''",
      name: "Attest M3 evidence",
      uses: "actions/attest@36051bcae73b7c2a8a6945a48cbf80953c6baa35",
      with: {
        "subject-path": "test-results/m3/*.json",
      },
    });
    const evidenceUpload = visual.steps.find(
      (step) => step.name === "Upload Windows visual evidence",
    );
    expect(evidenceUpload).toMatchObject({
      if: "always()",
      uses: "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      with: {
        name:
          "onepix-windows-visual-evidence-${{ github.run_id }}-${{ github.run_attempt }}",
        "retention-days": 1,
      },
    });
    expect(String(evidenceUpload?.with?.path)).toContain(
      "test-results/playwright",
    );
    expect(String(evidenceUpload?.with?.path)).toContain("test-results/m3/*.json");
    expect(String(evidenceUpload?.with?.path)).not.toContain(
      "resources/visual-baselines/windows",
    );
    const failClosed = visual.steps.find(
      (step) => step.name === "Fail until Windows baselines are reviewed",
    );
    expect(failClosed).toMatchObject({
      if: "steps.reviewed_baseline.outputs.present != 'true'",
      run: "exit 1",
    });
    expect(visual.steps.indexOf(failClosed!)).toBe(
      visual.steps.indexOf(evidenceUpload!) + 1,
    );

    const accept = workflow.jobs["reviewed-baseline-commit"];
    expect(accept["runs-on"]).toBe("windows-2025");
    expect(accept.needs).toBe("visual");
    expect(accept.if).toBe(
      "always() && " +
        "needs.visual.result == 'failure' && " +
        "needs.visual.outputs.evidence-collected == 'true' && " +
        "needs.visual.outputs.review-candidate == " +
        "github.event.pull_request.head.sha && " +
        "github.event.action == 'labeled' && " +
        "github.event.label.name == 'accept-windows-visuals' && " +
        "github.event.pull_request.head.repo.full_name == github.repository",
    );
    expectWorkflowBootstrap(accept.steps);
    const acceptedCheckout = accept.steps.find(
      (step) => step.uses === "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
    );
    expect(acceptedCheckout?.with).toEqual({
      "fetch-depth": 0,
      "persist-credentials": false,
      ref: "${{ needs.visual.outputs.review-candidate }}",
    });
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
    expect(bundle?.run).toContain(
      '$baseSha = "${{ needs.visual.outputs.review-candidate }}"',
    );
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

  it("uses a language-independent workbench marker for packaged smoke", async () => {
    const [appSource, verifierSource] = await Promise.all([
      readFile(join(
        repositoryRoot,
        "apps",
        "desktop",
        "src",
        "renderer",
        "src",
        "App.tsx",
      ), "utf8"),
      readFile(verifierRuntimePath, "utf8"),
    ]);

    expect(appSource).toContain('data-onepix-workbench="ready"');
    expect(verifierSource).toContain(
      `querySelector('main[data-onepix-workbench="ready"]')`,
    );
    expect(verifierSource).not.toContain(
      `querySelector('main[aria-label="onePix workbench"]')`,
    );
  });

  it("accepts smoke only after the closed Preload API reports healthy isolation", async () => {
    const verifier = (await import(
      `${pathToFileURL(verifierRuntimePath).href}?contract=${Date.now()}`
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
      apiKeys: [
        "batch",
        "health",
        "history",
        "providers",
        "resource",
        "settings",
        "task",
        "templates",
        "updates",
      ],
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

  it("waits 250ms before evaluating a first-seen trusted renderer target", async () => {
    const verifier = (await import(
      `${pathToFileURL(verifierRuntimePath).href}?renderer-settle=${Date.now()}`
    )) as {
      settleRendererTarget(
        observation: unknown,
        target: RendererTarget | undefined,
        now: number,
      ): { observation: unknown; target: RendererTarget | undefined };
    };
    const target: RendererTarget = {
      id: "trusted-renderer-1",
      url: "onepix://app/index.html",
      webSocketDebuggerUrl: "ws://127.0.0.1:45123/devtools/page/trusted-renderer-1",
    };

    const firstSeen = verifier.settleRendererTarget(undefined, target, 1_000);
    expect(firstSeen.target).toBeUndefined();

    const beforeDeadline = verifier.settleRendererTarget(
      firstSeen.observation,
      target,
      1_249,
    );
    expect(beforeDeadline.target).toBeUndefined();

    expect(
      verifier.settleRendererTarget(beforeDeadline.observation, target, 1_250).target,
    ).toEqual(target);
  });

  it("runs the smoke loop only after one trusted page remains stable", async () => {
    const verifier = (await import(
      `${pathToFileURL(verifierRuntimePath).href}?renderer-loop=${Date.now()}`
    )) as {
      waitForRendererHealth(
        child: { exitCode: number | null; signalCode: string | null },
        output: string[],
        expectedTemplates: unknown[],
        dependencies: Readonly<Record<string, unknown>>,
      ): Promise<void>;
    };
    const trustedTarget = {
      id: "trusted-renderer-1",
      type: "page",
      url: "onepix://app/index.html",
      webSocketDebuggerUrl:
        "ws://127.0.0.1:45123/devtools/page/trusted-renderer-1",
    };
    const extraPage = {
      id: "hidden-page",
      type: "page",
      url: "about:blank",
      webSocketDebuggerUrl: "ws://127.0.0.1:45123/devtools/page/hidden-page",
    };
    const replacementTarget = {
      ...trustedTarget,
      id: "trusted-renderer-2",
      webSocketDebuggerUrl:
        "ws://127.0.0.1:45123/devtools/page/trusted-renderer-2",
    };
    const invalidIdentity = { ...trustedTarget, id: "" };
    const invalidDebuggerUrl = {
      ...trustedTarget,
      webSocketDebuggerUrl: "https://127.0.0.1/not-a-websocket",
    };
    const targetLists = [
      [invalidIdentity],
      [invalidDebuggerUrl],
      [trustedTarget, extraPage],
      [trustedTarget],
      [],
      [trustedTarget],
      [replacementTarget],
      [replacementTarget],
    ];
    let clock = 0;
    let listCalls = 0;
    const evaluated: string[] = [];
    await verifier.waitForRendererHealth(
      { exitCode: null, signalCode: null },
      ["DevTools listening on ws://127.0.0.1:45123/devtools/browser/id"],
      [],
      {
        delay: async (milliseconds: number) => {
          clock += milliseconds;
        },
        evaluateRendererProbe: async (url: string) => {
          evaluated.push(url);
          return {};
        },
        fetch: async () => ({
          json: async () => targetLists[listCalls++] ?? [replacementTarget],
          ok: true,
        }),
        now: () => clock,
        validateRendererProbe: () => undefined,
      },
    );

    expect(evaluated).toEqual([replacementTarget.webSocketDebuggerUrl]);
    expect(clock).toBeGreaterThanOrEqual(1_750);

    clock = 0;
    await expect(verifier.waitForRendererHealth(
      { exitCode: null, signalCode: null },
      ["DevTools listening on ws://127.0.0.1:45123/devtools/browser/id"],
      [],
      {
        delay: async (milliseconds: number) => {
          clock += milliseconds;
        },
        evaluateRendererProbe: async () => {
          throw new Error("extra page must prevent evaluation");
        },
        fetch: async () => ({ json: async () => [trustedTarget, extraPage], ok: true }),
        now: () => clock,
        validateRendererProbe: () => undefined,
      },
    )).rejects.toThrow(/Timed out.*exactly one page/iu);
  });

  it("restarts renderer settling when the trusted target disappears or changes", async () => {
    const verifier = (await import(
      `${pathToFileURL(verifierRuntimePath).href}?renderer-settle-reset=${Date.now()}`
    )) as {
      settleRendererTarget(
        observation: unknown,
        target: RendererTarget | undefined,
        now: number,
      ): { observation: unknown; target: RendererTarget | undefined };
    };
    const firstTarget: RendererTarget = {
      id: "trusted-renderer-1",
      url: "onepix://app/index.html",
      webSocketDebuggerUrl: "ws://127.0.0.1:45123/devtools/page/trusted-renderer-1",
    };
    const replacementTarget: RendererTarget = {
      id: "trusted-renderer-2",
      url: "onepix://app/index.html",
      webSocketDebuggerUrl: "ws://127.0.0.1:45123/devtools/page/trusted-renderer-2",
    };

    const firstSeen = verifier.settleRendererTarget(undefined, firstTarget, 1_000);
    const disappeared = verifier.settleRendererTarget(
      firstSeen.observation,
      undefined,
      1_100,
    );
    const reappeared = verifier.settleRendererTarget(
      disappeared.observation,
      firstTarget,
      1_200,
    );
    expect(
      verifier.settleRendererTarget(
        reappeared.observation,
        firstTarget,
        1_449,
      ).target,
    ).toBeUndefined();

    const changedTarget = verifier.settleRendererTarget(
      firstSeen.observation,
      replacementTarget,
      1_100,
    );
    expect(
      verifier.settleRendererTarget(
        changedTarget.observation,
        replacementTarget,
        1_349,
      ).target,
    ).toBeUndefined();
  });

  it("fails Windows cleanup when the final snapshot discovers a late descendant", async () => {
    const verifier = (await import(
      `${pathToFileURL(verifierRuntimePath).href}?windows-cleanup=${Date.now()}`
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
        `${pathToFileURL(verifierRuntimePath).href}?windows-runtime=${Date.now()}`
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
  }, 30_000);

  it("rejects Python invocation inside an allowed Main entry", async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-package-contract-"));
    const archiveSource = await mkdtemp(join(tmpdir(), "onepix-asar-contract-"));
    const archivePath = join(packagedResourcesRoot(fixtureRoot), "app.asar");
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
      writeFile(join(archiveSource, "out", "main", "m5a-build-inputs.json"), await buildInputManifest(), "utf8"),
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

  it("rejects third-party runtime imports omitted from the sealed archive", async () => {
    const fixture = await createArchiveFixture();

    try {
      await writeFile(
        join(fixture.archiveSource, "out", "main", "index.js"),
        'import "zod";\n',
        "utf8",
      );
      await createPackage(fixture.archiveSource, fixture.archivePath);
      await installPackagedResources(fixture.fixtureRoot);

      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(
          /unbundled third-party runtime import zod.*out\/main\/index\.js/iu,
        ),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it("resolves aliases of the global process loader root", () => {
    expect(runtimeImportsFromSource([
      "const processAlias = process;",
      "const processAlias2 = processAlias;",
      'processAlias2.mainModule.require("left-pad");',
      'processAlias2.getBuiltinModule("node:module").createRequire(__filename)("zod");',
    ].join("\n"))).toEqual([
      "left-pad",
      "node:module",
      "zod",
    ]);
  });

  it("keeps method-local loader shadows out of the program scope", () => {
    expect(runtimeImportsFromSource([
      "const object = { method() { var process; } };",
      "class Example { method() { var require; var module; } }",
      'process.mainModule.require("left-pad");',
      'require("electron");',
      'module.require("zod");',
    ].join("\n"))).toEqual([
      "electron",
      "left-pad",
      "zod",
    ]);
  });

  it("fails closed for destructured aliases of global process loaders", () => {
    expect(() => runtimeImportsFromSource([
      "const processAlias = process;",
      "const { mainModule: loader } = processAlias;",
      'loader.require("zod");',
    ].join("\n"))).toThrow(/process.*destructur/iu);
    expect(() => runtimeImportsFromSource([
      "const { getBuiltinModule } = process;",
      'getBuiltinModule("node:fs");',
    ].join("\n"))).toThrow(/process.*destructur/iu);
  });

  it("fails closed for ambiguous process-loader destructuring forms", () => {
    expect(() => runtimeImportsFromSource([
      "function load({ mainModule } = process) {",
      '  return mainModule.require("zod");',
      "}",
    ].join("\n"))).toThrow(/process.*destructur/iu);
    expect(() => runtimeImportsFromSource([
      "const { ...loader } = process;",
      'loader.mainModule.require("zod");',
    ].join("\n"))).toThrow(/process.*destructur/iu);
    expect(() => runtimeImportsFromSource([
      'const key = "mainModule";',
      "const { [key]: loader } = process;",
      'loader.require("zod");',
    ].join("\n"))).toThrow(/process.*destructur/iu);
  });

  it("resolves computed method keys outside method parameter scope", () => {
    expect(runtimeImportsFromSource(
      'const object = { [require("zod")](require) {} };',
    )).toEqual(["zod"]);
    expect(runtimeImportsFromSource(
      'class Example { [module.require("electron")](module) {} }',
    )).toEqual(["electron"]);
  });

  it("ignores specifier-level type-only imports without hiding runtime imports", () => {
    expect(runtimeImportsFromSource(
      'import { type Stats } from "node:fs";',
      { parserPlugins: ["typescript"] },
    )).toEqual([]);
    expect(runtimeImportsFromSource(
      'import { type Stats, readFile } from "node:fs";',
      { parserPlugins: ["typescript"] },
    )).toEqual(["node:fs"]);
  });

  it("rejects relative runtime imports whose sealed target is absent", async () => {
    const fixture = await createArchiveFixture();

    try {
      await writeFile(
        join(fixture.archiveSource, "out", "main", "index.js"),
        'import "./missing.js";\n',
        "utf8",
      );
      await createPackage(fixture.archiveSource, fixture.archivePath);
      await installPackagedResources(fixture.fixtureRoot);

      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(
          /relative runtime import .*missing\.js.*out\/main\/index\.js/iu,
        ),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it.each([
    ['module.require("zod");\n', "module.require"],
    [
      'const processAlias = process;\n' +
        'processAlias.mainModule.require("zod");\n',
      "aliased process.mainModule.require",
    ],
    [
      'const processAlias = process;\n' +
        'const processAlias2 = processAlias;\n' +
        'processAlias2.getBuiltinModule("node:module").createRequire(__filename)("zod");\n',
      "aliased process.getBuiltinModule",
    ],
    [
      'import { createRequire } from "node:module";\n' +
        'const load = createRequire(import.meta.url);\n' +
        'load("zod");\n',
      "createRequire alias",
    ],
    [
      'import { createRequire } from "module";\n' +
        'const load = createRequire(import.meta.url);\n' +
        'load("zod");\n',
      "createRequire legacy builtin alias",
    ],
    [
      'const load = require("node:module").createRequire(__filename);\n' +
        'load("zod");\n',
      "chained createRequire",
    ],
    [
      'const cr = require("module").createRequire;\n' +
        'const load = cr(__filename);\n' +
        'load("zod");\n',
      "extracted createRequire property",
    ],
    [
      'import mod from "node:module";\n' +
        'const cr = mod.createRequire;\n' +
        'const load = cr(import.meta.url);\n' +
        'load("zod");\n',
      "imported namespace createRequire property",
    ],
    [
      'import * as mod from "node:module";\n' +
        'const { createRequire: cr } = mod;\n' +
        'const load = cr(import.meta.url);\n' +
        'load("zod");\n',
      "destructured namespace createRequire property",
    ],
    [
      'import * as mod from "node:module";\n' +
        'const mod2 = mod;\n' +
        'const cr = mod2.createRequire;\n' +
        'const load = cr(import.meta.url);\n' +
        'load("zod");\n',
      "aliased module namespace createRequire property",
    ],
    [
      'const mod = require("node:module");\n' +
        'const load = (0, mod.createRequire)(__filename);\n' +
        'load("zod");\n',
      "sequence-wrapped createRequire factory",
    ],
    [
      'import { createRequire } from "node:module";\n' +
        'const load = createRequire(import.meta.url);\n' +
        '(0, load)("zod");\n',
      "sequence-wrapped runtime loader",
    ],
    [
      'import { createRequire } from "node:module";\n' +
        'createRequire(import.meta.url)("zod");\n',
      "immediately invoked createRequire loader",
    ],
    [
      'const mod = __toESM(require("node:module"));\n' +
        'const load = mod.createRequire(__filename);\n' +
        'load("zod");\n',
      "esbuild namespace interop",
    ],
    [
      'const mod = __toESM(require("node:module"));\n' +
        'const load = mod.default.createRequire(__filename);\n' +
        'load("zod");\n',
      "esbuild default interop",
    ],
    [
      'import { createRequire } from "node:module";\n' +
        'let load;\n' +
        'load = createRequire(import.meta.url);\n' +
        'load("zod");\n',
      "assigned runtime loader",
    ],
    [
      'const { createRequire } = await import("node:module");\n' +
        'const load = createRequire(import.meta.url);\n' +
        'load("zod");\n',
      "dynamic module namespace destructuring",
    ],
    [
      'const load = process.getBuiltinModule("node:module").createRequire(__filename);\n' +
        'load("zod");\n',
      "process builtin module namespace",
    ],
    ['module["re" + "quire"]("zod");\n', "computed module.require"],
    [
      'const mod = require("node:module");\n' +
        'mod[`createRequire`](__filename)("zod");\n',
      "computed createRequire property",
    ],
  ])("rejects unbundled dependencies loaded through %s", async (source) => {
    const fixture = await createArchiveFixture();

    try {
      await writeFile(
        join(fixture.archiveSource, "out", "main", "index.js"),
        source,
        "utf8",
      );
      await createPackage(fixture.archiveSource, fixture.archivePath);
      await installPackagedResources(fixture.fixtureRoot);

      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(
          /unbundled third-party runtime import zod.*out\/main\/index\.js/iu,
        ),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it("fails closed for createRequire on an unresolved namespace", async () => {
    const fixture = await createArchiveFixture();

    try {
      await writeFile(
        join(fixture.archiveSource, "out", "main", "index.js"),
        'const load = unknownNamespace.createRequire(__filename);\nload("zod");\n',
        "utf8",
      );
      await createPackage(fixture.archiveSource, fixture.archivePath);
      await installPackagedResources(fixture.fixtureRoot);

      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/unresolved createRequire namespace/iu),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it.each([
    [
      'const { createRequire: cr } = unknownNamespace;\n' +
        'const load = cr(__filename);\nload("zod");\n',
      "unknown namespace destructuring",
    ],
    [
      'const { createRequire: cr = fallback } = require("node:module");\n' +
        'const load = cr(__filename);\nload("zod");\n',
      "destructuring default",
    ],
    [
      'const mod = __importDefault(require("node:module"));\n' +
        'const { createRequire: cr } = mod.default;\n' +
        'const load = cr(__filename);\nload("zod");\n',
      "default interop destructuring",
    ],
    [
      'const mod = require("node:module");\n' +
        'const load = mod?.createRequire(__filename);\nload("zod");\n',
      "optional factory member",
    ],
    [
      'const mod = require("node:module");\n' +
        'const load = mod.createRequire.call(null, __filename);\nload("zod");\n',
      "factory call adapter",
    ],
    [
      'const mod = require("node:module");\n' +
        'const cr = mod.createRequire.bind(mod);\n' +
        'const load = cr(__filename);\nload("zod");\n',
      "factory bind adapter",
    ],
    [
      'const { default: { createRequire: cr } } =\n' +
        '  __importDefault(require("node:module"));\n' +
        'cr(__filename)("zod");\n',
      "nested default interop destructuring",
    ],
  ])("fails closed for unsupported createRequire flow: %s", async (source) => {
    const fixture = await createArchiveFixture();

    try {
      await writeFile(
        join(fixture.archiveSource, "out", "main", "index.js"),
        source,
        "utf8",
      );
      await createPackage(fixture.archiveSource, fixture.archivePath);
      await installPackagedResources(fixture.fixtureRoot);

      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(
          /createRequire|unbundled third-party runtime import zod/iu,
        ),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it.each([
    ['require.call(null, "zod");\n', "require.call"],
    ['require.apply(null, ["zod"]);\n', "require.apply"],
    ['require.bind(null)("zod");\n', "require.bind"],
    ['require?.("zod");\n', "optional require"],
    ['module?.require("zod");\n', "optional module.require"],
    ['Reflect.apply(require, null, ["zod"]);\n', "Reflect.apply require"],
    ['box.load = require;\nbox.load("zod");\n', "member require alias"],
    ['module.exports = require;\nmodule.exports("zod");\n', "module exports require alias"],
    [
      'import { createRequire } from "node:module";\n' +
        'box.load = createRequire(import.meta.url);\nbox.load("zod");\n',
      "member createRequire loader alias",
    ],
    [
      'import { createRequire } from "node:module";\n' +
        'createRequire(import.meta.url).call(null, "zod");\n',
      "created loader call adapter",
    ],
    [
      'import { createRequire } from "node:module";\n' +
        'createRequire(import.meta.url).bind(null)("zod");\n',
      "created loader bind adapter",
    ],
    [
      'import { createRequire } from "node:module";\n' +
        'Reflect.apply(createRequire(import.meta.url), null, ["zod"]);\n',
      "Reflect.apply created loader",
    ],
    [
      'const { require: load } = module;\nload("zod");\n',
      "module require destructuring",
    ],
  ])("fails closed for unsupported runtime loader flow: %s", async (source) => {
    const fixture = await createArchiveFixture();

    try {
      await writeFile(
        join(fixture.archiveSource, "out", "main", "index.js"),
        source,
        "utf8",
      );
      await createPackage(fixture.archiveSource, fixture.archivePath);
      await installPackagedResources(fixture.fixtureRoot);

      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/runtime loader/iu),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it("does not treat third-party license prose as a Python invocation", async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-package-contract-"));
    const archiveSource = await mkdtemp(join(tmpdir(), "onepix-asar-contract-"));
    const archivePath = join(packagedResourcesRoot(fixtureRoot), "app.asar");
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
      writeFile(join(archiveSource, "out", "main", "m5a-build-inputs.json"), await buildInputManifest(), "utf8"),
      writeFile(join(archiveSource, "out", "preload", "index.mjs"), "export {};", "utf8"),
      writeRendererEntries(archiveSource),
      writeFile(
        join(fixtureRoot, "LICENSES.chromium.html"),
        "Includes software maintained by the Python Software Foundation.",
        "utf8",
      ),
    ]);
    await createPackage(archiveSource, archivePath);
    await installPackagedResources(fixtureRoot);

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
  }, 60_000);

  it("requires the packaged FFmpeg pair even when PATH contains a valid runtime", async () => {
    const fixture = await createArchiveFixture();
    const target = `${process.platform}-${process.arch}`;
    try {
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
          env: {
            ...process.env,
            PATH: join(repositoryRoot, ".cache", "ffmpeg", target),
          },
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/packaged.*FFmpeg|FFmpeg.*missing|ffmpeg.*directory/iu),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  });

  it("rejects extra FFmpeg files and tampered third-party evidence", async () => {
    const fixture = await createArchiveFixture();
    const packagedResources = packagedResourcesRoot(fixture.fixtureRoot);
    await installPackagedResources(fixture.fixtureRoot);
    const extraExecutable = join(
      packagedResources,
      "ffmpeg",
      process.platform === "win32" ? "ffplay.exe" : "ffplay",
    );
    try {
      await writeFile(extraExecutable, "unexpected executable", "utf8");
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/FFmpeg.*(?:file set|inventory|unexpected)/iu),
      });

      await rm(extraExecutable);
      await writeFile(
        join(packagedResources, "third-party", "ffmpeg", "NOTICE.md"),
        "tampered notice\n",
        "utf8",
      );
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/third-party FFmpeg|NOTICE|evidence/iu),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it("requires the exact packaged ws license evidence", async () => {
    const fixture = await createArchiveFixture();
    const packagedEvidence = join(
      packagedResourcesRoot(fixture.fixtureRoot),
      "third-party",
      "ws",
    );
    await installPackagedResources(fixture.fixtureRoot);
    try {
      await writeFile(join(packagedEvidence, "NOTICE.md"), "tampered notice\n", "utf8");
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/third-party ws|NOTICE|evidence/iu),
      });

      await cp(
        join(repositoryRoot, "resources", "third-party", "ws", "NOTICE.md"),
        join(packagedEvidence, "NOTICE.md"),
      );
      await writeFile(join(packagedEvidence, "unexpected.txt"), "extra\n", "utf8");
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/third-party ws|file set|unexpected/iu),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it("rejects a tampered packaged production template manifest", async () => {
    const fixture = await createArchiveFixture();
    await installPackagedResources(fixture.fixtureRoot);
    const manifest = join(
      packagedResourcesRoot(fixture.fixtureRoot),
      "templates",
      "builtin",
      "onepix.1080x1080.image-minimal-framed",
      "1.0.0",
      "5f04473cd94b98d5c91e00b7332704b01cbb47d6f63d1342ac1423afcc47df2e",
      "manifest.json",
    );
    try {
      await writeFile(manifest, "{}\n", "utf8");
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/production templates|template manifest|template.*source/iu),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  });

  it("rejects application files outside the sealed ASAR allowlist", async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-package-contract-"));
    const archiveSource = await mkdtemp(join(tmpdir(), "onepix-asar-contract-"));
    const archivePath = join(packagedResourcesRoot(fixtureRoot), "app.asar");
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
      writeFile(join(archiveSource, "out", "main", "m5a-build-inputs.json"), await buildInputManifest(), "utf8"),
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

  it.each([
    "python311.dll",
    "python311.zip",
    "libpython3.11.so",
    "pythonw.exe",
    "tool.pyw",
    "module.pyd",
  ])("rejects standard Python runtime filenames from the package tree: %s",
    async (runtimeName) => {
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
  );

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

  it("rejects bytes appended after the sealed ASAR payload", async () => {
    const fixture = await createArchiveFixture();
    await appendFile(fixture.archivePath, "hidden payload", "utf8");
    try {
      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(/archive.*(?:size|trailing|sealed)/iu),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  });
});

function expectWorkflowBootstrap(steps: readonly WorkflowStep[]): void {
  expect(
    steps.find((step) => step.uses === "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020")?.with,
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
