import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  appendFile,
  cp,
  lstat,
  link,
  mkdtemp,
  mkdir,
  open,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { runInNewContext } from "node:vm";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createPackage } from "@electron/asar";
import { build as buildBundle } from "esbuild";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const TITLE_FONT_FILES = ["lxgw-marker-gothic", "ma-shan-zheng", "smiley-sans", "zcool-kuaile", "zhuque-fangsong"];
const FONT_FILES = ["noto-sans-variable.woff2", "noto-sans-sc-variable.woff2", ...TITLE_FONT_FILES.map(id => `${id}.woff2`)];
const FONT_LICENSE_FILES = ["LICENSE.json", "OFL.txt", ...TITLE_FONT_FILES.map(id => `${id}-OFL.txt`)];

import { productionTemplateCatalog } from "../../resources/template-sources/catalog.js";
import { createOnePixApi } from "../../apps/desktop/src/preload/api.js";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import { PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST } from "../../scripts/quality/provider-core/sensitive-source-policy.mjs";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import { WORKFLOW_PROVIDERS_PROVIDER_SOURCE_PATHS } from "../../scripts/quality/workflow-providers/provider-source-paths.mjs";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import { DIRECT_MEDIA_PROVIDERS_PROVIDER_SOURCE_PATHS } from "../../scripts/quality/direct-media-providers/provider-source-paths.mjs";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import { SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS } from "../../scripts/quality/speech-providers/provider-source-paths.mjs";
// @ts-expect-error Executable package verifier intentionally has no declaration file.
import { assertNoProviderTestMaterial, compareAgentSkillResourceTrees, runtimeImportsFromSource, validateProviderCoreBuildInputManifest } from "../../scripts/verify-package.runtime.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const legacyProjectName = ["Pixelle", "Video"].join("-");
const legacyEnvironmentName = ["PIXELLE", "REFERENCE", "ROOT"].join("_");
const directLauncher = ["p", "y"].join("");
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
  "media-resources-visual-windows.yml",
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
  version: (JSON.parse(await readFile(rootPackagePath, "utf8")) as { version: string }).version,
});
const reviewedFsPathArgumentIndexes = new Map<string, readonly number[]>([
  ["access", [0]],
  ["accessSync", [0]],
  ["appendFile", [0]],
  ["appendFileSync", [0]],
  ["chmod", [0]],
  ["chmodSync", [0]],
  ["chown", [0]],
  ["chownSync", [0]],
  ["copyFile", [0, 1]],
  ["copyFileSync", [0, 1]],
  ["cp", [0, 1]],
  ["cpSync", [0, 1]],
  ["createReadStream", [0]],
  ["createWriteStream", [0]],
  ["exists", [0]],
  ["existsSync", [0]],
  ["glob", [0]],
  ["globSync", [0]],
  ["lchmod", [0]],
  ["lchmodSync", [0]],
  ["lchown", [0]],
  ["lchownSync", [0]],
  ["link", [0, 1]],
  ["linkSync", [0, 1]],
  ["lstat", [0]],
  ["lstatSync", [0]],
  ["lutimes", [0]],
  ["lutimesSync", [0]],
  ["mkdir", [0]],
  ["mkdirSync", [0]],
  ["mkdtemp", [0]],
  ["mkdtempDisposable", [0]],
  ["mkdtempDisposableSync", [0]],
  ["mkdtempSync", [0]],
  ["open", [0]],
  ["openAsBlob", [0]],
  ["openSync", [0]],
  ["opendir", [0]],
  ["opendirSync", [0]],
  ["readFile", [0]],
  ["readFileSync", [0]],
  ["readdir", [0]],
  ["readdirSync", [0]],
  ["readlink", [0]],
  ["readlinkSync", [0]],
  ["realpath", [0]],
  ["realpathSync", [0]],
  ["rename", [0, 1]],
  ["renameSync", [0, 1]],
  ["rm", [0]],
  ["rmSync", [0]],
  ["rmdir", [0]],
  ["rmdirSync", [0]],
  ["stat", [0]],
  ["statSync", [0]],
  ["statfs", [0]],
  ["statfsSync", [0]],
  ["symlink", [0, 1]],
  ["symlinkSync", [0, 1]],
  ["truncate", [0]],
  ["truncateSync", [0]],
  ["unlink", [0]],
  ["unlinkSync", [0]],
  ["unwatchFile", [0]],
  ["utimes", [0]],
  ["utimesSync", [0]],
  ["watch", [0]],
  ["watchFile", [0]],
  ["writeFile", [0]],
  ["writeFileSync", [0]],
]);
const reviewedTwoPathFsApis = new Set([
  "copyFile",
  "copyFileSync",
  "cp",
  "cpSync",
  "link",
  "linkSync",
  "rename",
  "renameSync",
  "symlink",
  "symlinkSync",
]);
const reviewedNodeFsRuntimePathExports = [
  "access", "accessSync", "appendFile", "appendFileSync", "chmod", "chmodSync",
  "chown", "chownSync", "copyFile", "copyFileSync", "cp", "cpSync",
  "createReadStream", "createWriteStream", "exists", "existsSync", "glob",
  "globSync", "lchmod", "lchmodSync", "lchown", "lchownSync", "link",
  "linkSync", "lstat", "lstatSync", "lutimes", "lutimesSync", "mkdir",
  "mkdirSync", "mkdtemp", "mkdtempDisposableSync", "mkdtempSync", "open",
  "openAsBlob", "openSync", "opendir", "opendirSync", "readFile", "readFileSync",
  "readdir", "readdirSync", "readlink", "readlinkSync", "realpath", "realpathSync",
  "rename", "renameSync", "rm", "rmSync", "rmdir", "rmdirSync", "stat",
  "statSync", "statfs", "statfsSync", "symlink", "symlinkSync", "truncate",
  "truncateSync", "unlink", "unlinkSync", "unwatchFile", "utimes", "utimesSync",
  "watch", "watchFile", "writeFile", "writeFileSync",
] as const;
const reviewedNodeFsPromisesRuntimePathExports = [
  "access", "appendFile", "chmod", "chown", "copyFile", "cp", "glob", "lchmod",
  "lchown", "link", "lstat", "lutimes", "mkdir", "mkdtemp", "mkdtempDisposable",
  "open", "opendir", "readFile", "readdir", "readlink", "realpath", "rename", "rm",
  "rmdir", "stat", "statfs", "symlink", "truncate", "unlink", "utimes", "watch",
  "writeFile",
] as const;
const reviewedFsPathCallForms = [
  ["direct ESM", (name: string) => [
    `import { ${name} as operation } from "${name === "mkdtempDisposable" ? "node:fs/promises" : "node:fs"}";`,
    "operation",
  ]],
  ["ESM namespace", (name: string) => [
    `import * as fs from "${name === "mkdtempDisposable" ? "node:fs/promises" : "node:fs"}";`,
    `fs.${name}`,
  ]],
  ["CommonJS namespace", (name: string) => [
    `const fs = require("${name === "mkdtempDisposable" ? "node:fs/promises" : "node:fs"}");`,
    `fs.${name}`,
  ]],
] as const;
const reviewedFsPathCases = [...reviewedFsPathArgumentIndexes].flatMap(
  ([name, pathIndexes]) => reviewedFsPathCallForms.flatMap(([form, render]) => {
    const [preamble, callee] = render(name);
    return pathIndexes.map((pathIndex) => {
      const argumentsSource = Array.from(
        { length: Math.max(...pathIndexes) + 1 },
        (_value, index) => index === pathIndex ? '"../outside"' : '"owned"',
      ).join(", ");
      return [name, form, pathIndex, `${preamble}\n${callee}(${argumentsSource});`] as const;
    });
  }),
);
const governedProviderSourcePaths = Object.freeze([...new Set([
  ...PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST,
  ...WORKFLOW_PROVIDERS_PROVIDER_SOURCE_PATHS,
  ...DIRECT_MEDIA_PROVIDERS_PROVIDER_SOURCE_PATHS,
  ...SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS,
])]);

interface BuilderConfig {
  appId: string;
  asar: boolean;
  asarUnpack: string[];
  electronDist: string;
  electronVersion: string;
  extraResources: Array<{
    filter?: string[];
    from: string;
    to: string;
  }>;
  files: string[];
  linux: {
    extraResources: Array<{ filter?: string[]; from: string; to: string }>;
  };
  mac: {
    extraResources: Array<{ from: string; to: string }>;
    identity: null;
    target: Array<{ target: string }>;
  };
  nsis: {
    allowToChangeInstallationDirectory: false;
    deleteAppDataOnUninstall: false;
    oneClick: false;
    perMachine: false;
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
  env: CheckoutEnvironment;
  on: {
    workflow_dispatch: {
      inputs: Record<string, Record<string, unknown>>;
    };
  };
  jobs: {
    "aggregate-audit": Record<string, any>;
    "local-audit": Record<string, any>;
    "package-target": Record<string, any>;
    publish: Record<string, any>;
    "real-media": Record<string, any>;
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

interface AgentSkillTreeFixture {
  packagedResourcesRoot: string;
  packagedSkillPath: string;
  roots: readonly string[];
  sourceRepositoryRoot: string;
  sourceSkillPath: string;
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
  const fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-package-contract-")));
  const archiveSource = await realpath(await mkdtemp(join(tmpdir(), "onepix-asar-contract-")));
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
    writeFile(join(archiveSource, "out", "main", "agent-cli-chromium.js"), "export {};", "utf8"),
    writeFile(join(archiveSource, "out", "main", "provider-core-build-inputs.json"), await buildInputManifest(), "utf8"),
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

async function documentRuntimeDigestDiagnostic(sourceRoot: string, packagedRoot: string) {
  type FileDiagnostic = {
    path: string;
    bytes?: number;
    sha256?: string;
    stat?: { size: number; mtimeMs: number; ctimeMs: number; ino: number; dev: number; mode: number; nlink: number };
    error?: string;
  };
  const inspectFile = async (path: string, maxBytes: number): Promise<{ report: FileDiagnostic; content?: Buffer }> => {
    const report: FileDiagnostic = { path };
    try {
      const metadata = await lstat(path);
      report.stat = {
        size: metadata.size, mtimeMs: metadata.mtimeMs, ctimeMs: metadata.ctimeMs,
        ino: metadata.ino, dev: metadata.dev, mode: metadata.mode, nlink: metadata.nlink,
      };
      if (!metadata.isFile() || await realpath(path) !== resolve(path) || metadata.size > maxBytes) {
        report.error = "not_regular_physical_file_or_exceeds_bound";
        return { report };
      }
      const content = await readFile(path);
      report.bytes = content.length;
      report.sha256 = createHash("sha256").update(content).digest("hex");
      return { report, content };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      report.error = typeof code === "string" && /^[A-Z0-9_]+$/u.test(code) ? code : "unreadable";
      return { report };
    }
  };
  const inspect = async (root: string) => {
    const manifest = await inspectFile(join(root, "manifest.json"), 1024 * 1024);
    const files: { path: string; expected: { bytes: number; sha256: string }; actual: FileDiagnostic; matches: boolean }[] = [];
    let error: string | undefined;
    try {
      const parsed = JSON.parse(manifest.content?.toString("utf8") ?? "") as { files?: unknown };
      if (!Array.isArray(parsed.files) || parsed.files.length > 1024) throw new Error();
      let remainingBytes = 256 * 1024 * 1024;
      for (const value of parsed.files) {
        const file = value as { path?: unknown; bytes?: unknown; sha256?: unknown } | null;
        if (!file || typeof file.path !== "string" ||
          !/^[A-Za-z0-9_.@+-]+(?:\/[A-Za-z0-9_.@+-]+)*$/u.test(file.path) ||
          file.path.split("/").some((part) => part === "." || part === "..") ||
          typeof file.bytes !== "number" || !Number.isSafeInteger(file.bytes) || file.bytes <= 0 ||
          typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(file.sha256)) throw new Error();
        const actual = (await inspectFile(join(root, file.path), Math.min(100 * 1024 * 1024, remainingBytes))).report;
        remainingBytes -= actual.stat?.size ?? 0;
        files.push({
          path: file.path, expected: { bytes: file.bytes, sha256: file.sha256 }, actual,
          matches: actual.bytes === file.bytes && actual.sha256 === file.sha256,
        });
        if (remainingBytes < 0) throw new Error();
      }
    } catch {
      error = "manifest_unreadable_invalid_or_exceeds_bound";
    }
    return { root, manifest: manifest.report, files, ...(error ? { error } : {}) };
  };
  const source = await inspect(sourceRoot);
  const packaged = await inspect(packagedRoot);
  return {
    source, packaged,
    manifestsMatch: source.manifest.sha256 !== undefined &&
      source.manifest.bytes === packaged.manifest.bytes && source.manifest.sha256 === packaged.manifest.sha256,
  };
}

async function createAgentSkillTreeFixture(): Promise<AgentSkillTreeFixture> {
  const sourceRepositoryRoot = await realpath(
    await mkdtemp(join(tmpdir(), "onepix-source-skills-contract-")),
  );
  const packagedResourcesRoot = await realpath(
    await mkdtemp(join(tmpdir(), "onepix-packaged-skills-contract-")),
  );
  const sourceSkillsRoot = join(sourceRepositoryRoot, "resources", "skills");
  const packagedSkillsRoot = join(packagedResourcesRoot, "skills");
  const sourceSkillPath = join(sourceSkillsRoot, "reviewed.v1.json");
  const packagedSkillPath = join(packagedSkillsRoot, "reviewed.v1.json");
  await Promise.all([
    mkdir(sourceSkillsRoot, { recursive: true }),
    mkdir(packagedSkillsRoot, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(sourceSkillPath, "{}\n", "utf8"),
    writeFile(packagedSkillPath, "{}\n", "utf8"),
  ]);
  return {
    packagedResourcesRoot,
    packagedSkillPath,
    roots: [sourceRepositoryRoot, packagedResourcesRoot],
    sourceRepositoryRoot,
    sourceSkillPath,
  };
}

async function removeAgentSkillTreeFixture(
  fixture: AgentSkillTreeFixture,
): Promise<void> {
  await Promise.all(fixture.roots.map((root) => rm(root, {
    force: true,
    recursive: true,
  })));
}

async function installPackagedResources(packageRoot: string): Promise<void> {
  const target = `${process.platform}-${process.arch}`;
  if (!["darwin-arm64", "darwin-x64", "win32-x64"].includes(target)) {
    throw new Error(`Unsupported package fixture target: ${target}`);
  }
  const packagedRoot = packagedResourcesRoot(packageRoot);
  await cp(join(repositoryRoot, "resources", "knowledge"), join(packagedRoot, "knowledge"), { recursive: true });
  await cp(join(repositoryRoot, "resources", "agent-resource-examples.v1.json"), join(packagedRoot, "agent-resource-examples.v1.json"));
  await cp(join(repositoryRoot, "apps", "desktop", "out", "document-runtime"), join(packagedRoot, "document-runtime"), { recursive: true });
  await cp(join(repositoryRoot, "apps", "desktop", "out", "agent-cli-runtime"), join(packagedRoot, "agent-cli-runtime"), { recursive: true });
  await cp(join(repositoryRoot, "skills", "onepix-cli-dev"), join(packagedRoot, "cli-skill"), { recursive: true });
  await cp(
    join(repositoryRoot, "resources", "compiled-skills"),
    join(packagedRoot, "compiled-skills"),
    { recursive: true },
  );
  await cp(join(repositoryRoot, ".cache", "ffmpeg", target), join(packagedRoot, "ffmpeg"), {
    recursive: true,
  });
  // Fresh fixture uses the reviewed package subset; installed binaries and source cache stay unchanged.
  // The unchanged verifier hashes and probes these actual binaries against every declared capability.
  const reviewedFfmpeg = JSON.parse(await readFile(join(repositoryRoot, "resources/runtime/ffmpeg/manifest.json"), "utf8"));
  await writeFile(join(packagedRoot, "ffmpeg/manifest.json"), JSON.stringify({
    ffmpegVersion: reviewedFfmpeg.ffmpegVersion,
    record: reviewedFfmpeg.targets[target],
    schemaVersion: reviewedFfmpeg.schemaVersion,
    target,
  }));
  await cp(
    join(repositoryRoot, ".cache", "native-fs-guard", target),
    join(packagedRoot, "native", "onepix-fs-guard"),
    { recursive: true },
  );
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
      filter: (source) => ["fonts", ...FONT_LICENSE_FILES].includes(basename(source)),
      recursive: true,
    },
  );
  await cp(
    join(repositoryRoot, "resources", "fonts"),
    join(packagedRoot, "fonts"),
    {
      filter: source => ["fonts", ...FONT_FILES].includes(basename(source)),
      recursive: true,
    },
  );
  if (process.platform === "darwin") {
    await cp(
      join(repositoryRoot, "resources", "brand", "onepix-icon.icns"),
      join(packagedRoot, "icon.icns"),
    );
  }
}

async function installArchiveMainChunk(
  fixture: ArchiveFixture,
  source: string,
): Promise<void> {
  const chunksRoot = join(fixture.archiveSource, "out", "main", "chunks");
  await mkdir(chunksRoot, { recursive: true });
  await writeFile(join(chunksRoot, "parent-path-fixture.js"), source, "utf8");
  await createPackage(fixture.archiveSource, fixture.archivePath);
  await installPackagedResources(fixture.fixtureRoot);
}

describe("desktop package configuration", () => {
  describe("packaged application icon", () => {
    it.runIf(process.platform === "darwin")(
      "requires the exact repository-owned macOS brand icon",
      async () => {
        const fixture = await createArchiveFixture();
        try {
          await installPackagedResources(fixture.fixtureRoot);

          await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
            cwd: repositoryRoot,
          })).resolves.toMatchObject({
            stdout: expect.stringContaining("Verified 1 app.asar archive"),
          });
        } finally {
          await removeArchiveFixture(fixture);
        }
      },
      60_000,
    );

    it.runIf(process.platform === "darwin")(
      "rejects a missing packaged macOS brand icon",
      async () => {
        const fixture = await createArchiveFixture();
        try {
          await installPackagedResources(fixture.fixtureRoot);
          await rm(join(packagedResourcesRoot(fixture.fixtureRoot), "icon.icns"));

          await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
            cwd: repositoryRoot,
          })).rejects.toMatchObject({
            stderr: expect.stringContaining("icon.icns: missing package resource root"),
          });
        } finally {
          await removeArchiveFixture(fixture);
        }
      },
      60_000,
    );

    it.runIf(process.platform === "darwin")(
      "rejects packaged macOS brand icon byte drift",
      async () => {
        const fixture = await createArchiveFixture();
        try {
          await installPackagedResources(fixture.fixtureRoot);
          await writeFile(
            join(packagedResourcesRoot(fixture.fixtureRoot), "icon.icns"),
            "drift",
            "utf8",
          );

          await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
            cwd: repositoryRoot,
          })).rejects.toMatchObject({
            stderr: expect.stringContaining("Packaged macOS brand icon differs from source"),
          });
        } finally {
          await removeArchiveFixture(fixture);
        }
      },
      60_000,
    );
  });

  describe("packaged agent skills", () => {
    it("requires the exact repository-owned skill tree", async () => {
      const fixture = await createArchiveFixture();
      try {
        await installPackagedResources(fixture.fixtureRoot);

        await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        })).resolves.toMatchObject({
          stdout: expect.stringContaining("Verified 1 app.asar archive"),
        });
      } finally {
        await removeArchiveFixture(fixture);
      }
    }, 60_000);

    it("rejects a missing compiled-Skill resource root", async () => {
      const fixture = await createArchiveFixture();
      try {
        await installPackagedResources(fixture.fixtureRoot);
        await rm(join(packagedResourcesRoot(fixture.fixtureRoot), "compiled-skills"), {
          force: true,
          recursive: true,
        });

        await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        })).rejects.toMatchObject({
          stderr: expect.stringContaining("compiled-skills: missing package resource root"),
        });
      } finally {
        await removeArchiveFixture(fixture);
      }
    }, 60_000);

    it("rejects an extra packaged compiled Skill", async () => {
      const fixture = await createArchiveFixture();
      try {
        await installPackagedResources(fixture.fixtureRoot);
        await writeFile(
          join(
            packagedResourcesRoot(fixture.fixtureRoot),
            "compiled-skills",
            "unreviewed.v2.json",
          ),
          "{}\n",
          "utf8",
        );

        await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        })).rejects.toMatchObject({
          stderr: expect.stringContaining(
            "packaged compiled Skill inventory has an unexpected file set",
          ),
        });
      } finally {
        await removeArchiveFixture(fixture);
      }
    }, 60_000);

    it("rejects a missing packaged compiled Skill", async () => {
      const fixture = await createArchiveFixture();
      try {
        await installPackagedResources(fixture.fixtureRoot);
        const index = JSON.parse(await readFile(join(
          repositoryRoot,
          "resources",
          "compiled-skills",
          "index.v2.json",
        ), "utf8")) as { entries: Array<{ path: string }> };
        await rm(join(packagedResourcesRoot(fixture.fixtureRoot), "compiled-skills", index.entries[0]!.path));

        await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        })).rejects.toMatchObject({
          stderr: expect.stringContaining(
            "packaged compiled Skill inventory has an unexpected file set",
          ),
        });
      } finally {
        await removeArchiveFixture(fixture);
      }
    }, 60_000);

    it("rejects packaged compiled Skill byte drift", async () => {
      const fixture = await createArchiveFixture();
      try {
        await installPackagedResources(fixture.fixtureRoot);
        const index = JSON.parse(await readFile(join(
          repositoryRoot,
          "resources",
          "compiled-skills",
          "index.v2.json",
        ), "utf8")) as { entries: Array<{ path: string }> };
        await appendFile(join(
          packagedResourcesRoot(fixture.fixtureRoot),
          "compiled-skills",
          index.entries[0]!.path,
        ), "\n", "utf8");

        await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        })).rejects.toMatchObject({
          stderr: expect.stringContaining(
            "Packaged compiled Skill bundle differs from reviewed inventory",
          ),
        });
      } finally {
        await removeArchiveFixture(fixture);
      }
    }, 60_000);

    it.each([
      ["skills root", "skills"],
      ["resources ancestor", "resources"],
    ] as const)("rejects a repository source %s symlink substitution", async (
      _label,
      substitution,
    ) => {
      const fixture = await createAgentSkillTreeFixture();
      const externalRoot = await realpath(
        await mkdtemp(join(tmpdir(), "onepix-external-skills-contract-")),
      );
      try {
        const externalSkillsRoot = join(externalRoot, "resources", "skills");
        await mkdir(externalSkillsRoot, { recursive: true });
        await writeFile(
          join(externalSkillsRoot, "reviewed.v1.json"),
          "{}\n",
          "utf8",
        );
        await rm(join(fixture.sourceRepositoryRoot, "resources"), {
          force: true,
          recursive: true,
        });
        if (substitution === "skills") {
          await mkdir(join(fixture.sourceRepositoryRoot, "resources"));
          await symlink(
            externalSkillsRoot,
            join(fixture.sourceRepositoryRoot, "resources", "skills"),
            process.platform === "win32" ? "junction" : "dir",
          );
        } else {
          await symlink(
            join(externalRoot, "resources"),
            join(fixture.sourceRepositoryRoot, "resources"),
            process.platform === "win32" ? "junction" : "dir",
          );
        }

        await expect(compareAgentSkillResourceTrees(
          fixture.sourceRepositoryRoot,
          fixture.packagedResourcesRoot,
        )).rejects.toThrow(/source agent skills path must contain only physical directories/iu);
      } finally {
        await Promise.all([
          removeAgentSkillTreeFixture(fixture),
          rm(externalRoot, { force: true, recursive: true }),
        ]);
      }
    });

    it("rejects an extra empty directory in packaged skills", async () => {
      const fixture = await createAgentSkillTreeFixture();
      try {
        await mkdir(join(fixture.packagedResourcesRoot, "skills", "empty"));

        await expect(compareAgentSkillResourceTrees(
          fixture.sourceRepositoryRoot,
          fixture.packagedResourcesRoot,
        )).rejects.toThrow(/Packaged agent skills file set differs from source/u);
      } finally {
        await removeAgentSkillTreeFixture(fixture);
      }
    });

    it.each(["source", "package"] as const)(
      "rejects an oversized %s skill before opening the file",
      async (side) => {
        const fixture = await createAgentSkillTreeFixture();
        const oversizedPath = side === "source"
          ? fixture.sourceSkillPath
          : fixture.packagedSkillPath;
        const openCalls = new Map<string, number>();
        const readCalls = new Map<string, number>();
        try {
          await truncate(oversizedPath, 262_145);

          await expect(compareAgentSkillResourceTrees(
            fixture.sourceRepositoryRoot,
            fixture.packagedResourcesRoot,
            {
              openFile: async (path: string, flags: number) => {
                openCalls.set(path, (openCalls.get(path) ?? 0) + 1);
                const handle = await open(path, flags);
                return new Proxy(handle, {
                  get(target, property, receiver) {
                    if (property === "read") {
                      readCalls.set(path, (readCalls.get(path) ?? 0) + 1);
                    }
                    const value = Reflect.get(target, property, receiver);
                    return typeof value === "function" ? value.bind(target) : value;
                  },
                });
              },
            },
          )).rejects.toThrow(/agent skill file exceeds byte limit/iu);
          expect(openCalls.get(oversizedPath) ?? 0).toBe(0);
          expect(readCalls.get(oversizedPath) ?? 0).toBe(0);
        } finally {
          await removeAgentSkillTreeFixture(fixture);
        }
      },
    );

    it.each(["source", "package"] as const)(
      "rejects an oversized %s skill after the file is opened without reading it",
      async (side) => {
        const fixture = await createAgentSkillTreeFixture();
        const growingPath = side === "source"
          ? fixture.sourceSkillPath
          : fixture.packagedSkillPath;
        const openCalls = new Map<string, number>();
        const readCalls = new Map<string, number>();
        try {
          await expect(compareAgentSkillResourceTrees(
            fixture.sourceRepositoryRoot,
            fixture.packagedResourcesRoot,
            {
              openFile: async (path: string, flags: number) => {
                if (path === growingPath) await truncate(path, 262_145);
                openCalls.set(path, (openCalls.get(path) ?? 0) + 1);
                const handle = await open(path, flags);
                return new Proxy(handle, {
                  get(target, property, receiver) {
                    if (property === "read") {
                      readCalls.set(path, (readCalls.get(path) ?? 0) + 1);
                    }
                    const value = Reflect.get(target, property, receiver);
                    return typeof value === "function" ? value.bind(target) : value;
                  },
                });
              },
            },
          )).rejects.toThrow(/agent skill file exceeds byte limit/iu);
          expect(openCalls.get(growingPath) ?? 0).toBe(1);
          expect(readCalls.get(growingPath) ?? 0).toBe(0);
        } finally {
          await removeAgentSkillTreeFixture(fixture);
        }
      },
    );

    it("rejects a packaged skill added when the first file is opened", async () => {
      const fixture = await createAgentSkillTreeFixture();
      const latePath = join(
        fixture.packagedResourcesRoot,
        "skills",
        "late.v1.json",
      );
      let firstOpen = true;
      try {
        await expect(compareAgentSkillResourceTrees(
          fixture.sourceRepositoryRoot,
          fixture.packagedResourcesRoot,
          {
            openFile: async (path: string, flags: number) => {
              if (firstOpen) {
                firstOpen = false;
                await writeFile(latePath, "{}\n", "utf8");
              }
              return open(path, flags);
            },
          },
        )).rejects.toThrow(/agent skill resource snapshot changed/iu);
      } finally {
        await removeAgentSkillTreeFixture(fixture);
      }
    });

    it("rejects an already-hashed packaged skill changed while a later source opens", async () => {
      const fixture = await createAgentSkillTreeFixture();
      const sourceSkillsRoot = join(
        fixture.sourceRepositoryRoot,
        "resources",
        "skills",
      );
      const packagedSkillsRoot = join(fixture.packagedResourcesRoot, "skills");
      const sourceA = join(sourceSkillsRoot, "a.v1.json");
      const sourceB = join(sourceSkillsRoot, "b.v1.json");
      const packagedA = join(packagedSkillsRoot, "a.v1.json");
      const packagedB = join(packagedSkillsRoot, "b.v1.json");
      let changed = false;
      try {
        await Promise.all([
          writeFile(sourceA, "{}\n", "utf8"),
          writeFile(sourceB, "{}\n", "utf8"),
          writeFile(packagedA, "{}\n", "utf8"),
          writeFile(packagedB, "{}\n", "utf8"),
        ]);

        await expect(compareAgentSkillResourceTrees(
          fixture.sourceRepositoryRoot,
          fixture.packagedResourcesRoot,
          {
            openFile: async (path: string, flags: number) => {
              if (!changed && path === sourceB) {
                changed = true;
                await writeFile(packagedA, "[]\n", "utf8");
              }
              return open(path, flags);
            },
          },
        )).rejects.toThrow(/agent skill resource snapshot changed/iu);
      } finally {
        await removeAgentSkillTreeFixture(fixture);
      }
    });

    it.each([".", "..", "nested\\escape.v1.json", "nested/escape.v1.json"])(
      "rejects a non-canonical skill directory entry %s",
      async (alias) => {
        const fixture = await createAgentSkillTreeFixture();
        const visited = new Set<string>();
        try {
          await expect(compareAgentSkillResourceTrees(
            fixture.sourceRepositoryRoot,
            fixture.packagedResourcesRoot,
            {
              openDirectory: async (root: string) => ({
                async *[Symbol.asyncIterator]() {
                  if (visited.has(root)) return;
                  visited.add(root);
                  yield { name: alias };
                },
              }),
            },
          )).rejects.toThrow(/agent skill path segment is not canonical POSIX/iu);
        } finally {
          await removeAgentSkillTreeFixture(fixture);
        }
      },
    );
  });

  it.each([
    "packages/provider-adapters/src/ark-agent-plan/asr-adapter.ts",
    "packages/provider-adapters/src/ark-agent-plan/asr-codec.ts",
    "packages/provider-adapters/src/ark-agent-plan/asr-contracts.ts",
    "packages/provider-adapters/src/ark-agent-plan/catalog.ts",
    "packages/provider-adapters/src/ark-agent-plan/image-contracts.ts",
    "packages/provider-adapters/src/ark-agent-plan/index.ts",
    "packages/provider-adapters/src/ark-agent-plan/model-catalog.ts",
    "packages/provider-adapters/src/ark-agent-plan/production-capability.ts",
    "packages/provider-adapters/src/ark-agent-plan/registration.ts",
    "packages/provider-adapters/src/ark-agent-plan/speech-adapter.ts",
    "packages/provider-adapters/src/ark-agent-plan/speech-contracts.ts",
    "packages/provider-adapters/src/ark-agent-plan/video-contracts.ts",
    "packages/provider-adapters/src/capabilities/evidence.ts",
    "packages/provider-adapters/src/capabilities/index.ts",
    "packages/provider-adapters/src/capabilities/probe.ts",
    "packages/provider-adapters/src/capabilities/probe-contract.ts",
    "packages/provider-adapters/src/catalog/unsupported-models.ts",
    "packages/provider-adapters/src/core/base64.ts",
    "packages/provider-adapters/src/core/reported-model.ts",
    "packages/provider-adapters/src/core/text-output-diagnostic.ts",
    "packages/provider-adapters/src/core/token-usage.ts",
    "packages/provider-adapters/src/http/text-request-body.ts",
    "packages/provider-adapters/src/node/ark-agent-plan-asr-codec.ts",
    "packages/provider-adapters/src/node/volcengine-signature.ts",
    "packages/provider-adapters/src/token-plan/text-settings.ts",
  ])("seals the reviewed provider source %s in the Main build-input manifest", async (path) => {
    const sourcePaths = governedProviderSourcePaths.includes(path) ? [] : [path];
    const manifest = await buildInputManifest([], sourcePaths);
    expect(() => validateProviderCoreBuildInputManifest(Buffer.from(manifest), "fixture"))
      .not.toThrow();
    const parsed = JSON.parse(manifest) as {
      inputs: Array<{ path: string; sha256: string }>;
      schemaVersion: number;
    };
    expect(() => validateProviderCoreBuildInputManifest(Buffer.from(JSON.stringify({
      ...parsed,
      inputs: parsed.inputs.filter((input) => input.path !== path),
    })), "fixture")).toThrow(`missing governed provider source ${path}`);
    expect(() => validateProviderCoreBuildInputManifest(Buffer.from(JSON.stringify({
      ...parsed,
      inputs: parsed.inputs.map((input) => input.path === path
        ? { ...input, sha256: "0".repeat(64) }
        : input),
    })), "fixture")).toThrow(`build-input manifest digest is invalid: ${path}`);
  });

  it("rejects an unreviewed model capability source beside governed files", async () => {
    const path = "packages/provider-adapters/src/capabilities/unreviewed.ts";
    const manifest = JSON.parse(await buildInputManifest()) as {
      inputs: Array<{ path: string; sha256: string }>;
      schemaVersion: number;
    };
    manifest.inputs.push({ path, sha256: "0".repeat(64) });
    manifest.inputs.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
    expect(() => validateProviderCoreBuildInputManifest(Buffer.from(JSON.stringify(manifest)), "fixture"))
      .toThrow(`ungoverned provider source ${path}`);
  });

  it("requires every governed provider source in the sealed Main build-input manifest", async () => {
    const fixture = await createArchiveFixture();
    const omitted = governedProviderSourcePaths.at(-1)!;
    try {
      await writeFile(
        join(fixture.archiveSource, "out", "main", "provider-core-build-inputs.json"),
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
        join(fixture.archiveSource, "out", "main", "provider-core-build-inputs.json"),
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

  it("accepts only reviewed repository-owned resources as Main build inputs", async () => {
    const fixture = await createArchiveFixture();
    const knowledgeInputs = [
      "resources/knowledge/creative-briefing.v1.json",
      "resources/knowledge/video-storytelling.v1.json",
    ] as const;
    try {
      await writeFile(
        join(fixture.archiveSource, "out", "main", "provider-core-build-inputs.json"),
        await buildInputManifest([], knowledgeInputs),
        "utf8",
      );
      await createPackage(fixture.archiveSource, fixture.archivePath);
      await installPackagedResources(fixture.fixtureRoot);

      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
        cwd: repositoryRoot,
      })).resolves.toMatchObject({
        stdout: expect.stringContaining("Verified 1 app.asar archive"),
      });

      const unknown = JSON.parse(await buildInputManifest([], ["resources/template-sources/catalog.ts"])) as {
        inputs: Array<{ path: string; sha256: string }>; schemaVersion: number;
      };
      unknown.inputs.find(input => input.path === "resources/template-sources/catalog.ts")!.path = "resources/template-sources/unreviewed.ts";
      await writeFile(
        join(fixture.archiveSource, "out", "main", "provider-core-build-inputs.json"),
        JSON.stringify(unknown),
        "utf8",
      );
      await createPackage(fixture.archiveSource, fixture.archivePath);
      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
        cwd: repositoryRoot,
      })).rejects.toMatchObject({
        stderr: expect.stringContaining("build-input manifest is invalid"),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it("emits one sorted candidate-owned Main build-input manifest", async () => {
    const imported = await import(`${pathToFileURL(electronViteConfigPath).href}?provider-core-manifest=${Date.now()}`) as {
      default: ElectronViteConfig;
    };
    const plugin = imported.default.main.build.rollupOptions.plugins?.find((candidate) => {
      return typeof candidate === "object" && candidate !== null && "name" in candidate &&
        candidate.name === "onepix-provider-core-build-inputs";
    }) as {
      generateBundle?: (this: {
        error(message: string): never;
        emitFile(file: { fileName: string; source: string; type: "asset" }): void;
        getModuleIds(): Iterable<string>;
      }) => void;
    } | undefined;
    if (plugin?.generateBundle === undefined) {
      throw new TypeError("PROVIDER_CORE Main build-input manifest plugin is unavailable");
    }
    const emitted: Array<{ fileName: string; source: string; type: "asset" }> = [];
    const first = join(repositoryRoot, "apps", "desktop", "src", "main", "index.ts");
    const second = join(repositoryRoot, "apps", "desktop", "src", "utility", "index.ts");
    const typeOnlyProviderInput = join(
      repositoryRoot,
      "packages",
      "provider-adapters",
      "src",
      "tts",
      "http.ts",
    );
    const inputs = await Promise.all([first, second, typeOnlyProviderInput].map(async (path) => ({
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
      fileName: "provider-core-build-inputs.json",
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

  it("binds every protected ReleaseHardening artifact to the exact current run attempt", async () => {
    const workflow = parse(
      await readFile(workflowPath, "utf8"),
      { uniqueKeys: true },
    ) as WorkflowConfig;
    expect(Object.keys(workflow.jobs)).toEqual([
      "local-audit",
      "package-target",
      "real-media",
      "aggregate-audit",
      "publish",
    ]);

    const local = workflow.jobs["local-audit"];
    const localCheckout = local.steps.filter((step: WorkflowStep) =>
      step.uses?.startsWith("actions/checkout@")
    );
    expect(localCheckout).toHaveLength(1);
    expect(localCheckout[0]?.with).toEqual({
      "fetch-depth": 0,
      "persist-credentials": false,
      ref: "${{ github.sha }}",
    });
    expect(local.steps.find((step: WorkflowStep) =>
      step.name === "Upload local audit evidence"
    )).toMatchObject({
      uses: "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      with: {
        "if-no-files-found": "error",
        name: "onepix-local-audit-${{ github.run_id }}-${{ github.run_attempt }}",
        "retention-days": 1,
      },
    });

    const target = workflow.jobs["package-target"];
    expect(target.permissions).toEqual({
      attestations: "write",
      contents: "read",
      "id-token": "write",
    });
    expect(target.steps.filter((step: WorkflowStep) =>
      step.uses?.startsWith("actions/attest@")
    ).map((step: WorkflowStep) => step.with)).toEqual([
      { "subject-checksums": "trusted/${{ matrix.runtime_target }}/subjects.sha256" },
      { "subject-path": "trusted/${{ matrix.runtime_target }}/target.json" },
    ]);

    const aggregate = workflow.jobs["aggregate-audit"];
    expect(aggregate.needs).toEqual(["local-audit", "package-target", "real-media"]);
    expect(aggregate.steps.find((step: WorkflowStep) =>
      step.name === "Download all target evidence"
    )?.with).toMatchObject({
      "merge-multiple": true,
      pattern: "onepix-target-*-${{ github.run_id }}-${{ github.run_attempt }}",
    });
    expect(aggregate.steps.filter((step: WorkflowStep) =>
      step.uses?.startsWith("actions/attest@")
    ).map((step: WorkflowStep) => step.with)).toEqual([
      { "subject-checksums": "trusted/aggregate-subjects.sha256" },
      { "subject-path": "trusted/aggregate.json" },
    ]);
  });
  it("runs paid media only after the exact protected dispatch approval", async () => {
    const workflow = parse(
      await readFile(workflowPath, "utf8"),
      { uniqueKeys: true },
    ) as WorkflowConfig;
    expect(workflow.on.workflow_dispatch.inputs.approve_paid_media_smoke).toEqual({
      default: false,
      description: "Approve one paid DashScope video release-candidate smoke",
      required: true,
      type: "boolean",
    });
    expect(workflow.on.workflow_dispatch.inputs.approve_signing_distribution)
      .toMatchObject({ default: false, required: true, type: "boolean" });

    const media = workflow.jobs["real-media"];
    expect(media).toMatchObject({
      environment: "onepix-release-approval",
      if: "${{ inputs.approve_paid_media_smoke }}",
      needs: "local-audit",
      permissions: { contents: "read" },
      "runs-on": "macos-15-intel",
      "timeout-minutes": 30,
    });
    const smoke = media.steps.find((step: WorkflowStep) =>
      step.name === "Paid DashScope media smoke"
    );
    expect(smoke).toEqual({
      env: {
        ONEPIX_RC_DASHSCOPE_API_KEY: "${{ secrets.DASHSCOPE_API_KEY }}",
      },
      name: "Paid DashScope media smoke",
      run: "pnpm vitest run tests/smoke/provider-verification-media-rc.smoke.spec.ts",
    });
    expect(JSON.stringify(workflow.jobs["local-audit"])).not.toContain("secrets.");
    expect(JSON.stringify(workflow.jobs["aggregate-audit"])).not.toContain("secrets.");
    expect(JSON.stringify(media).match(/secrets\.DASHSCOPE_API_KEY/gu)).toHaveLength(1);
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
    const installedElectronVersion = (
      await readFile(installedElectronVersionPath, "utf8")
    ).trim();
    expect(installedElectronVersion).toBe("43.1.0");
    expect(config.mac.target).toEqual([{ target: "dmg" }]);
    expect(config.win.target).toEqual([{ target: "nsis" }]);
    expect(config.nsis).toEqual({
      allowToChangeInstallationDirectory: false,
      deleteAppDataOnUninstall: false,
      oneClick: false,
      perMachine: false,
    });
    expect(config.extraResources).toEqual([
      {from: "out/document-runtime", to: "document-runtime"},
      {from: "out/agent-cli-runtime", to: "agent-cli-runtime"},
      {
        from: "../../skills/onepix-cli-dev",
        to: "cli-skill",
        filter: ["SKILL.md", "scripts/onepix.mjs", "references/requests.md"],
      },
      {
        from: "../../resources/compiled-skills",
        to: "compiled-skills",
      },
      {
        from: "../../resources/knowledge",
        to: "knowledge",
      },
      {
        from: "../../resources/agent-resource-examples.v1.json",
        to: "agent-resource-examples.v1.json",
      },
      {
        filter: ["THIRD_PARTY_NOTICES.md", "third-party.cdx.json"],
        from: "../../resources/third-party/release",
        to: "licenses",
      },
      {
        filter: FONT_LICENSE_FILES,
        from: "../../resources/fonts",
        to: "licenses/fonts",
      },
      {
        filter: FONT_FILES,
        from: "../../resources/fonts",
        to: "fonts",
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
      {
        filter: ["onepix-fs-guard", "manifest.json"],
        from: "../../.cache/native-fs-guard/darwin-${arch}",
        to: "native/onepix-fs-guard",
      },
      { from: "../../.cache/ffmpeg/darwin-${arch}", to: "ffmpeg" },
      { from: "../../resources/templates", to: "templates" },
      { from: "../../resources/third-party/ffmpeg", to: "third-party/ffmpeg" },
    ]);
    expect(config.win.extraResources).toEqual([
      {
        filter: ["onepix-fs-guard.exe", "manifest.json"],
        from: "../../.cache/native-fs-guard/win32-${arch}",
        to: "native/onepix-fs-guard",
      },
      { from: "../../.cache/ffmpeg/win32-${arch}", to: "ffmpeg" },
      { from: "../../resources/templates", to: "templates" },
      { from: "../../resources/third-party/ffmpeg", to: "third-party/ffmpeg" },
    ]);
    expect(config.linux.extraResources).toEqual([
      {
        filter: ["onepix-fs-guard", "manifest.json"],
        from: "../../.cache/native-fs-guard/linux-${arch}",
        to: "native/onepix-fs-guard",
      },
      { from: "../../resources/templates", to: "templates" },
    ]);
    expect(config.files).toEqual([
      "out/**", "!out/document-runtime/**", "!out/agent-cli-runtime/**", "package.json", "!node_modules/**",
    ]);
    expect(config.files.join("\n")).not.toMatch(/python|\.py/i);

    const rootPackage = JSON.parse(await readFile(rootPackagePath, "utf8")) as RootPackage;
    const desktopPackage = JSON.parse(
      await readFile(desktopPackagePath, "utf8"),
    ) as RootPackage;
    expect(config.electronVersion).toMatch(
      /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u,
    );
    expect(config.electronVersion).toBe(rootPackage.devDependencies.electron);
    expect(config.electronVersion).toBe(installedElectronVersion);
    expect(rootPackage.devDependencies["@electron/asar"]).toBe("3.4.1");
    expect(desktopPackage.scripts.package).toBe(
      "electron-builder --config ../../electron-builder.yml --publish never",
    );
    expect(rootPackage.scripts).toMatchObject({
      "electron:install": "install-electron --no",
      "verify:changed": "node scripts/run-development-verification.mjs changed",
      "verify:task": "node scripts/run-development-verification.mjs task",
      "verify:full": "node scripts/run-development-verification.mjs full",
      "media-resources:gate": "node scripts/run-media-resources-gate.mjs",
      "package:current": "pnpm --filter @onepix/desktop package --dir && node scripts/verify-package.mjs release && node scripts/verify-package.mjs --smoke release",
      "package:mac:arm64": "pnpm --filter @onepix/desktop package --mac --arm64",
      "package:mac:x64": "pnpm --filter @onepix/desktop package --mac --x64",
      "package:win:x64": "pnpm --filter @onepix/desktop package --win --x64",
      "media-resources:audit": "node scripts/quality/media-resources/audit.mjs",
      "provider-core:audit": "node scripts/quality/provider-core/audit.mjs",
      "direct-media-providers:audit": "node scripts/quality/direct-media-providers/audit.mjs",
      "direct-media-providers:gate": "node scripts/run-direct-media-providers-gate.mjs",
      "desktop-workflows:gate": "node scripts/run-desktop-workflows-gate.mjs",
      "desktop-workflows:scan": "node scripts/run-desktop-workflows-production-scan.mjs",
      "history-storage:gate": "node scripts/run-history-storage-gate.mjs",
      "history-storage:scan": "node scripts/run-history-storage-production-scan.mjs",
      "history-workbench:check": "node scripts/run-history-workbench-check.mjs",
      "history-workbench:scan": "node scripts/run-history-workbench-production-scan.mjs",
      "batch-creation:check": "node scripts/run-batch-creation-check.mjs",
      "batch-creation:scan": "node scripts/run-batch-creation-production-scan.mjs",
      "speech-providers:audit": "node scripts/quality/speech-providers/audit.mjs",
      "speech-providers:gate": "node scripts/run-speech-providers-gate.mjs",
      "quality:inventory": "node scripts/quality/repository/capability-inventory.mjs docs/quality/capability-inventory.json",
      "quality:self-contained": "node scripts/quality/repository/self-contained-policy.mjs",
      "standard-pipeline:audit": "node scripts/quality/standard-pipeline/audit.mjs",
      "test:deterministic-core": expect.any(String),
      "test:deterministic-core:coverage":
        "vitest run --config vitest.deterministic-core.coverage.config.ts",
      "test:media-resources":
        "pnpm test:media-resources:unit && pnpm test:media-resources:coverage && pnpm media:fixtures:check && pnpm templates:check",
      "test:media-resources:coverage":
        "vitest run --config vitest.media-resources.coverage.config.ts",
      "test:media-resources:unit":
        "vitest run packages/resources/test packages/media/test packages/model-ports/test packages/tools/test tests/contract/media-resources-golden.contract.test.ts tests/contract/production-templates.test.ts tests/contract/ffmpeg-supply-chain.test.ts",
      "test:standard-pipeline": "node scripts/run-standard-pipeline-tests.mjs",
      "test:standard-pipeline:canonical":
        "node scripts/run-standard-pipeline-canonical.mjs",
      "test:standard-pipeline:coverage":
        "node scripts/run-standard-pipeline-coverage.mjs",
      "test:standard-pipeline:repeat":
        "node scripts/run-standard-pipeline-repeat.mjs",
      "test:provider-core": "node scripts/run-provider-core-tests.mjs",
      "test:provider-core:canonical": "node scripts/run-provider-core-canonical.mjs",
      "test:provider-core:coverage": "node scripts/run-provider-core-coverage.mjs",
      "test:provider-core:repeat": "node scripts/run-provider-core-repeat.mjs",
      "test:direct-media-providers": "node scripts/run-direct-media-providers-tests.mjs",
      "test:direct-media-providers:coverage": "node scripts/run-direct-media-providers-coverage.mjs",
      "test:direct-media-providers:repeat": "node scripts/run-direct-media-providers-repeat.mjs",
      "test:desktop-workflows:coverage":
        "vitest run --config vitest.desktop-workflows.coverage.config.ts",
      "test:speech-providers": "node scripts/run-speech-providers-tests.mjs",
      "test:speech-providers:coverage": "node scripts/run-speech-providers-coverage.mjs",
      "test:speech-providers:repeat": "node scripts/run-speech-providers-repeat.mjs",
      "test:e2e": "playwright test tests/e2e",
      "test:media-resources:visual":
        "playwright test tests/visual/templates.electron.spec.ts",
      "test:visual":
        "playwright test tests/visual/templates.electron.spec.ts",
      "templates:write":
        "node scripts/compile-templates.mjs --write --accept-reviewed-output",
      "visual:update": "node scripts/update-visual-baselines.mjs",
    });
    const oldCommands = Object.keys(rootPackage.scripts).filter(
      (name) => /^test:m\d|^m\d|^migration:/u.test(name),
    );
    expect(oldCommands).toEqual([]);
    expect(rootPackage.scripts["templates:write"]).not.toMatch(
      /^[A-Za-z_][A-Za-z0-9_]*=/u,
    );
  });

  it("bundles non-runtime dependencies into every sealed process entry", async () => {
    const imported = (await import(
      `${pathToFileURL(electronViteConfigPath).href}?contract=${Date.now()}`
    )) as { default: ElectronViteConfig };

    expect(imported.default.main.build.externalizeDeps.exclude).toContain("parse5");
    expect(imported.default.main.build.externalizeDeps.exclude).toContain("zod");
    expect(imported.default.main.build.externalizeDeps.exclude).toContain(
      "@onepix/provider-adapters",
    );
    expect(imported.default.main.build.externalizeDeps.exclude).toContain(
      "@onepix/research",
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
    const fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-package-contract-")));
    const archiveSource = await realpath(await mkdtemp(join(tmpdir(), "onepix-asar-contract-")));
    const archivePath = join(packagedResourcesRoot(fixtureRoot), "app.asar");
    const entries = [
      ["out", "main", "index.js", "export {};"],
      ["out", "main", "utility.js", "export {};"],
      ["out", "main", "agent-cli-chromium.js", "export {};"],
      ["out", "main", "provider-core-build-inputs.json", await buildInputManifest()],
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

  it("runs every protected package target on its matching native runner", async () => {
    const source = await readFile(workflowPath, "utf8");
    const workflow = parse(source, { uniqueKeys: true }) as WorkflowConfig;
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.env).toEqual({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.autocrlf",
      GIT_CONFIG_VALUE_0: "false",
    });

    const target = workflow.jobs["package-target"];
    expect(target).toMatchObject({
      environment: "onepix-release-approval",
      needs: "local-audit",
      "runs-on": "${{ matrix.runner }}",
      "timeout-minutes": 90,
    });
    expect(target.strategy.matrix.include).toEqual([
      {
        package_script: "mac:x64",
        runner: "macos-15-intel",
        runtime_target: "darwin-x64",
        rust_target: "x86_64-apple-darwin",
      },
      {
        package_script: "mac:arm64",
        runner: "macos-15",
        runtime_target: "darwin-arm64",
        rust_target: "aarch64-apple-darwin",
      },
      {
        package_script: "win:x64",
        runner: "windows-2025",
        runtime_target: "win32-x64",
        rust_target: "x86_64-pc-windows-msvc",
      },
      {
        package_script: "linux:x64",
        runner: "ubuntu-24.04",
        runtime_target: "linux-x64",
        rust_target: "x86_64-unknown-linux-gnu",
      },
    ]);
    const checkout = target.steps.filter((step: WorkflowStep) =>
      step.uses?.startsWith("actions/checkout@")
    );
    expect(checkout).toHaveLength(1);
    expect(checkout[0]?.with).toEqual({
      "persist-credentials": false,
      ref: "${{ github.sha }}",
    });
    expect(target.steps.find((step: WorkflowStep) =>
      step.name === "Provision target FFmpeg"
    )?.run).toBe("pnpm ffmpeg:provision -- --target ${{ matrix.runtime_target }}");
    expect(target.steps.find((step: WorkflowStep) =>
      step.name === "Verify target media runtime"
    )?.run).toBe("pnpm ffmpeg:verify -- --target ${{ matrix.runtime_target }}");
    expect(target.steps.find((step: WorkflowStep) =>
      step.name === "Build desktop application"
    )?.run).toBe("pnpm --filter @onepix/desktop build");
    expect(target.steps.find((step: WorkflowStep) =>
      step.name === "Package release candidate"
    )?.run).toBe("pnpm package:release:${{ matrix.package_script }}");
    expect(target.steps.find((step: WorkflowStep) =>
      step.name === "Verify target and collect lifecycle evidence"
    )?.run).toContain("scripts/quality/release-hardening/paired-performance.mjs");

    const publish = workflow.jobs.publish;
    expect(publish).toMatchObject({
      environment: "onepix-release-approval",
      if: "${{ needs.aggregate-audit.result == 'success' }}",
      needs: ["package-target", "aggregate-audit"],
      "runs-on": "ubuntu-24.04",
      "timeout-minutes": 30,
    });
    expect(publish.steps.find((step: WorkflowStep) =>
      step.name === "Verify and publish"
    )?.run).toContain("verify-publication");
    expect(source).not.toMatch(new RegExp(`${legacyEnvironmentName}|${legacyProjectName}|ln\\s+-s`, "iu"));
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
      (step) => step.name === "Media resources gate: visual-windows",
    );
    expect(gate).toMatchObject({
      env: {
        ONEPIX_EVIDENCE_CANDIDATE: "${{ github.sha }}",
        ONEPIX_EVIDENCE_JOB_NAME: "Windows visual comparison",
      },
      if: "steps.reviewed_baseline.outputs.present == 'true'",
      run: "pnpm media-resources:gate -- visual-windows",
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
      visual.steps.find((step) => step.name === "Attest Media resources evidence"),
    ).toEqual({
      if: "always() && hashFiles('test-results/media-resources/*.json') != ''",
      name: "Attest Media resources evidence",
      uses: "actions/attest@36051bcae73b7c2a8a6945a48cbf80953c6baa35",
      with: {
        "subject-path": "test-results/media-resources/*.json",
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
    expect(String(evidenceUpload?.with?.path)).toContain(
      "test-results/media-resources/*.json",
    );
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
    const [workspaceShellSource, verifierSource] = await Promise.all([
      readFile(join(
        repositoryRoot,
        "apps",
        "desktop",
        "src",
        "renderer",
        "src",
        "features",
        "workspace",
        "WorkspaceShell.tsx",
      ), "utf8"),
      readFile(verifierRuntimePath, "utf8"),
    ]);

    expect(workspaceShellSource).toContain('data-onepix-workbench="ready"');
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
      apiKeys: Object.keys(createOnePixApi({
        invoke: async () => { throw Error("Smoke surface construction must not invoke IPC"); },
        subscribe: () => () => undefined,
      })).sort(),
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
      {
        ...healthyProbe,
        apiKeys: [...healthyProbe.apiKeys, "unexpected"].sort(),
      },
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

  it("isolates packaged smoke from the user's real onePix home", async () => {
    const verifier = (await import(
      `${pathToFileURL(verifierRuntimePath).href}?smoke-home=${Date.now()}`
    )) as {
      isolatedSmokeEnvironment(
        platform: string,
        profilePath: string,
        environment: Record<string, string>,
      ): Readonly<Record<string, string>>;
    };
    const source = { HOME: "/Users/real", USERPROFILE: "C:\\Users\\real", SAFE: "kept" };
    const profile = join(tmpdir(), "onepix-isolated-home");

    expect(verifier.isolatedSmokeEnvironment("darwin", profile, source)).toMatchObject({
      CFFIXED_USER_HOME: profile,
      ELECTRON_ENABLE_LOGGING: "1",
      HOME: profile,
      SAFE: "kept",
      USERPROFILE: profile,
    });
    expect(verifier.isolatedSmokeEnvironment("win32", profile, source)).toMatchObject({
      HOME: profile,
      USERPROFILE: profile,
    });
    expect(source).toEqual({
      HOME: "/Users/real",
      SAFE: "kept",
      USERPROFILE: "C:\\Users\\real",
    });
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

  it("waits for a healthy cold-start renderer within the bounded RC readiness budget", async () => {
    const verifier = await import(pathToFileURL(verifierRuntimePath).href);
    let clock = 0;
    const target = {
      id: "cold-start", type: "page", url: "onepix://app/index.html",
      webSocketDebuggerUrl: "ws://127.0.0.1:45123/devtools/page/cold-start",
    };
    await expect(verifier.waitForRendererHealth(
      { exitCode: null, signalCode: null },
      ["DevTools listening on ws://127.0.0.1:45123/devtools/browser/id"], [],
      {
        now: () => clock,
        delay: async (milliseconds: number) => { clock += milliseconds; },
        fetch: async () => ({ ok: true, json: async () => clock < 45_000 ? [] : [target] }),
        evaluateRendererProbe: async () => ({}),
        validateRendererProbe: () => undefined,
      },
    )).resolves.toBeUndefined();
    expect(clock).toBeGreaterThanOrEqual(45_000);
    expect(clock).toBeLessThan(75_000);
  });

  it("sets runtime budgets for the unpacked smoke on each platform", async () => {
    const verifier = await import(pathToFileURL(verifierRuntimePath).href);
    expect(verifier.unpackedSmokeBudgets("win32")).toEqual({
      startupMs: 120_000, exitMs: 30_000,
    });
    for (const platform of ["darwin", "linux"]) {
      expect(verifier.unpackedSmokeBudgets(platform)).toEqual({
        startupMs: 75_000, exitMs: 5_000,
      });
    }
  });

  it("allows a cold Windows unpacked app to become ready after 75 seconds", async () => {
    const verifier = await import(pathToFileURL(verifierRuntimePath).href);
    const target = {
      id: "cold-start", type: "page", url: "onepix://app/index.html",
      webSocketDebuggerUrl: "ws://127.0.0.1:45123/devtools/page/cold-start",
    };
    let clock = 0;
    await expect(verifier.waitForRendererHealth(
      { exitCode: null, signalCode: null },
      ["DevTools listening on ws://127.0.0.1:45123/devtools/browser/id"], [],
      {
        unpackedPlatform: "win32",
        now: () => clock,
        delay: async (milliseconds: number) => { clock += milliseconds; },
        fetch: async () => ({ ok: true, json: async () => clock < 80_000 ? [] : [target] }),
        evaluateRendererProbe: async () => ({}),
        validateRendererProbe: () => undefined,
      },
    )).resolves.toBeUndefined();
    expect(clock).toBeGreaterThanOrEqual(80_000);
    expect(clock).toBeLessThan(120_000);
  });

  it("retains the explicit 20-second protected startup deadline", async () => {
    const verifier = await import(pathToFileURL(verifierRuntimePath).href);
    let clock = 0;
    await expect(verifier.waitForRendererHealth(
      { exitCode: null, signalCode: null },
      ["DevTools listening on ws://127.0.0.1:45123/devtools/browser/id"], [],
      {
        startupTimeoutMs: 20_000,
        now: () => clock,
        delay: async (milliseconds: number) => { clock += milliseconds; },
        fetch: async () => ({ ok: true, json: async () => [] }),
      },
    )).rejects.toThrow(/Timed out/iu);
    expect(clock).toBe(20_000);
  });

  it.each([0, -1, 75_001, Number.NaN, Number.POSITIVE_INFINITY, null, "75000"])(
    "rejects an invalid packaged readiness budget %s",
    async (startupTimeoutMs) => {
      const verifier = await import(pathToFileURL(verifierRuntimePath).href);
      await expect(verifier.waitForRendererHealth(
        { exitCode: null, signalCode: null }, [], [], { startupTimeoutMs },
      )).rejects.toThrow("Packaged startup readiness timeout is invalid");
    },
  );

  it("reports a bounded classification of the final smoke target list without page contents", async () => {
    const verifier = (await import(
      `${pathToFileURL(verifierRuntimePath).href}?renderer-target-diagnostic=${Date.now()}`
    )) as {
      waitForRendererHealth(
        child: { exitCode: number | null; signalCode: string | null },
        output: string[],
        expectedTemplates: unknown[],
        dependencies: Readonly<Record<string, unknown>>,
      ): Promise<void>;
    };
    const target = {
      id: "must-not-leak-target-id", type: "page", url: "onepix://app/index.html",
      webSocketDebuggerUrl: "ws://127.0.0.1:45123/devtools/page/must-not-leak-target-id",
    };
    const targets = [
      target,
      { ...target, url: "onepix://app/index.html#tasks?secret=must-not-leak" },
      { ...target, url: "about:blank" },
      { ...target, url: "file:///private/must-not-leak/index.html?secret=must-not-leak" },
      { ...target, url: "https://must-not-leak.invalid/?secret=must-not-leak" },
      { ...target, url: "custom:must-not-leak", id: "", webSocketDebuggerUrl: "invalid" },
      ...Array.from({ length: 6 }, () => target),
    ];
    let clock = 0;
    let listCalls = 0;
    let failure: Error | undefined;
    try {
      await verifier.waitForRendererHealth(
        { exitCode: null, signalCode: null },
        ["DevTools listening on ws://127.0.0.1:45123/devtools/browser/id"],
        [],
        {
          delay: async (milliseconds: number) => { clock += milliseconds; },
          evaluateRendererProbe: async () => { throw Error("multiple pages must prevent evaluation"); },
          fetch: async () => ({ json: async () => listCalls++ === 0 ? [] : targets, ok: true }),
          now: () => clock,
          validateRendererProbe: () => undefined,
        },
      );
    } catch (error) {
      failure = error as Error;
    }
    expect(failure?.message).toContain("selection_reason=page_count");
    expect(failure?.message).toContain('"pageCount":12');
    expect(failure?.message).toContain('"truncated":true');
    for (const classification of ["trustedRenderer", "onepixAppHash", "aboutBlank", "otherFile", "network", "unknown"]) {
      expect(failure?.message).toContain(`"classification":"${classification}"`);
    }
    expect(failure?.message).toContain('"hasID":false,"validDebuggerUrl":false');
    expect(failure?.message?.match(/"classification":/gu)).toHaveLength(8);
    expect(failure?.message).not.toContain("must-not-leak");
    expect(failure?.message?.length).toBeLessThan(1_500);
    expect(clock).toBe(75_000);
  });

  it.each([
    ["not_array", null],
    ["page_count", []],
    ["untrusted_url", [{ type: "page", url: "about:blank" }]],
    ["missing_id", [{ type: "page", url: "onepix://app/index.html", id: "" }]],
    ["invalid_debugger_url", [{ type: "page", url: "onepix://app/index.html", id: "renderer", webSocketDebuggerUrl: "https://invalid.invalid/" }]],
  ])("reports the last smoke target selection reason %s", async (reason, finalTargets) => {
    const verifier = (await import(
      `${pathToFileURL(verifierRuntimePath).href}?renderer-selection-reason=${Date.now()}`
    )) as {
      waitForRendererHealth(
        child: { exitCode: number | null; signalCode: string | null },
        output: string[],
        expectedTemplates: unknown[],
        dependencies: Readonly<Record<string, unknown>>,
      ): Promise<void>;
    };
    let clock = 0;
    await expect(verifier.waitForRendererHealth(
      { exitCode: null, signalCode: null },
      ["DevTools listening on ws://127.0.0.1:45123/devtools/browser/id"],
      [],
      {
        delay: async (milliseconds: number) => { clock += milliseconds; },
        evaluateRendererProbe: async () => { throw Error("invalid target must prevent evaluation"); },
        fetch: async () => ({ json: async () => finalTargets, ok: true }),
        now: () => clock,
        validateRendererProbe: () => undefined,
      },
    )).rejects.toThrow(`selection_reason=${reason}`);
  });

  it.each([
    ["connecting", "unavailable", false],
    ["evaluation", "unavailable", true],
    ["health", "health_pending", true],
    ["templates", "templates_pending", true],
  ])("identifies a packaged CDP probe stalled at %s", async (blockedAt, expectedStage, opened) => {
    const verifier = (await import(
      `${pathToFileURL(verifierRuntimePath).href}?renderer-cdp-stage=${Date.now()}`
    )) as {
      evaluateRendererProbe(url: string, dependencies: Readonly<Record<string, unknown>>): Promise<RendererProbe>;
    };
    expect(typeof verifier.evaluateRendererProbe).toBe("function");
    let expire: () => void = () => { throw Error("probe timer was not installed"); };
    let timeoutMs = 0;
    const context: Record<string, unknown> = {
      document: { readyState: "complete", title: "onePix / 一素", querySelector: () => ({ textContent: "workbench" }) },
      location: { href: "onepix://app/index.html" },
      onePix: {
        health: { get: () => blockedAt === "health" ? new Promise(() => {}) : Promise.resolve({}) },
        templates: { list: () => new Promise(() => {}) },
      },
    };
    class ProbeSocket {
      readonly listeners = new Map<string, Array<(event: { data?: string }) => void>>();
      constructor() {
        queueMicrotask(() => blockedAt === "connecting" ? expire() : this.emit("open", {}));
      }
      addEventListener(type: string, callback: (event: { data?: string }) => void): void {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), callback]);
      }
      emit(type: string, event: { data?: string }): void {
        for (const callback of this.listeners.get(type) ?? []) callback(event);
      }
      send(source: string): void {
        const command = JSON.parse(source) as { id: number; method: string; params: { name?: string; expression?: string } };
        if (command.method === "Runtime.addBinding") {
          context[command.params.name!] = (payload: string) => {
            this.emit("message", { data: JSON.stringify({
              method: "Runtime.bindingCalled", params: { name: command.params.name, payload },
            }) });
            const progress = JSON.parse(payload) as { stage: string };
            if (progress.stage === expectedStage) queueMicrotask(() => expire());
          };
          this.emit("message", { data: JSON.stringify({ id: command.id, result: {} }) });
        } else if (command.method === "Runtime.evaluate") {
          if (blockedAt === "evaluation") queueMicrotask(() => expire());
          else void runInNewContext(command.params.expression!, context);
        }
      }
      close(): void { this.emit("close", {}); }
    }
    const operation = verifier.evaluateRendererProbe("ws://127.0.0.1:45123/devtools/page/trusted", {
      WebSocket: ProbeSocket,
      setTimeout: (callback: () => void, milliseconds: number) => { expire = callback; timeoutMs = milliseconds; return 1; },
      clearTimeout: () => undefined,
    });
    await expect(operation).rejects.toThrow(new RegExp(`socketOpened=${opened}.*renderer_stage=${expectedStage}`, "u"));
    if (blockedAt === "health") {
      await expect(operation).rejects.toThrow('"healthState":"pending","templatesState":"not_started"');
    } else if (blockedAt === "templates") {
      await expect(operation).rejects.toThrow('"healthState":"ready","templatesState":"pending"');
    }
    expect(timeoutMs).toBe(3_000);
  });

  it.each(["success", "cdp_error", "invalid_progress"])("keeps packaged CDP diagnostics safe for %s", async (outcome) => {
    const verifier = (await import(
      `${pathToFileURL(verifierRuntimePath).href}?renderer-cdp-safety=${Date.now()}`
    )) as {
      evaluateRendererProbe(url: string, dependencies: Readonly<Record<string, unknown>>): Promise<RendererProbe>;
    };
    let expire: () => void = () => { throw Error("probe timer was not installed"); };
    let bindingName = "";
    const context = {
      document: { readyState: "complete", title: "onePix / 一素", querySelector: () => ({ textContent: "workbench" }) },
      location: { href: "onepix://app/index.html" },
      onePix: { health: { get: async () => ({}) }, templates: { list: async () => [] } },
    };
    class ProbeSocket {
      readonly listeners = new Map<string, Array<(event: { data?: string }) => void>>();
      constructor() { queueMicrotask(() => this.emit("open", {})); }
      addEventListener(type: string, callback: (event: { data?: string }) => void): void {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), callback]);
      }
      emit(type: string, event: { data?: string }): void {
        for (const callback of this.listeners.get(type) ?? []) callback(event);
      }
      send(source: string): void {
        const command = JSON.parse(source) as { id: number; method: string; params: { name?: string; expression?: string } };
        if (command.method === "Runtime.addBinding") {
          bindingName = command.params.name!;
          this.emit("message", { data: JSON.stringify({ id: command.id, error: { code: -32601, message: "must-not-leak" } }) });
        } else if (command.method === "Runtime.evaluate") {
          if (outcome === "cdp_error") {
            this.emit("message", { data: JSON.stringify({ id: command.id, error: { code: -32000, message: "must-not-leak", data: "must-not-leak" } }) });
          } else if (outcome === "invalid_progress") {
            this.emit("message", { data: JSON.stringify({ method: "Runtime.bindingCalled", params: {
              name: bindingName, payload: JSON.stringify({ schema_version: 1, stage: "must-not-leak", detail: "must-not-leak" }),
            } }) });
            queueMicrotask(() => expire());
          } else {
            void Promise.resolve(runInNewContext(command.params.expression!, context)).then(value => {
              this.emit("message", { data: JSON.stringify({ id: command.id, result: { result: { value } } }) });
            });
          }
        }
      }
      close(): void { this.emit("close", {}); }
    }
    const operation = verifier.evaluateRendererProbe("ws://127.0.0.1:45123/devtools/page/trusted", {
      WebSocket: ProbeSocket,
      setTimeout: (callback: () => void) => { expire = callback; return 1; },
      clearTimeout: () => undefined,
    });
    if (outcome === "success") {
      await expect(operation).resolves.toMatchObject({ health: { ok: true }, templates: [], workbenchReady: true, url: "onepix://app/index.html" });
    } else {
      const error = await operation.catch((value: Error) => value) as Error;
      expect(error.message).not.toContain("must-not-leak");
      expect(error.message.length).toBeLessThan(800);
      expect(error.message).toContain(outcome === "cdp_error" ? "code=-32000" : "renderer_stage=unavailable");
    }
  });

  it("keeps probing a stable renderer after a validation failure", async () => {
    const verifier = (await import(
      `${pathToFileURL(verifierRuntimePath).href}?renderer-validation-retry=${Date.now()}`
    )) as {
      waitForRendererHealth(
        child: { exitCode: number | null; signalCode: string | null },
        output: string[],
        expectedTemplates: unknown[],
        dependencies: Readonly<Record<string, unknown>>,
      ): Promise<void>;
    };
    const target = {
      id: "trusted-renderer-1",
      type: "page",
      url: "onepix://app/index.html",
      webSocketDebuggerUrl:
        "ws://127.0.0.1:45123/devtools/page/trusted-renderer-1",
    };
    let clock = 0;
    let evaluations = 0;

    await expect(verifier.waitForRendererHealth(
      { exitCode: null, signalCode: null },
      ["DevTools listening on ws://127.0.0.1:45123/devtools/browser/id"],
      [],
      {
        delay: async (milliseconds: number) => { clock += milliseconds; },
        evaluateRendererProbe: async () => {
          evaluations += 1;
          return {};
        },
        fetch: async () => ({ json: async () => [target], ok: true }),
        now: () => clock,
        validateRendererProbe: () => { throw new Error("probe invalid"); },
      },
    )).rejects.toThrow(/probe invalid/iu);
    expect(evaluations).toBeGreaterThan(70);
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
    const fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-package-contract-")));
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
    const fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-package-contract-")));
    const archiveSource = await realpath(await mkdtemp(join(tmpdir(), "onepix-asar-contract-")));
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
        [
          'import { exec } from "node:child_process";',
          `exec('${directLauncher} -3 worker.py');`,
        ].join("\n"),
        "utf8",
      ),
      writeFile(join(archiveSource, "out", "main", "utility.js"), "export {};", "utf8"),
      writeFile(join(archiveSource, "out", "main", "provider-core-build-inputs.json"), await buildInputManifest(), "utf8"),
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
  }, 30_000);

  it.each([
    [
      "an ESM named spawn",
      [
        'import { spawn } from "node:child_process";',
        'spawn("python3", ["worker.py"]);',
      ].join("\n"),
    ],
    [
      "an ESM namespace execFile",
      [
        'import * as childProcess from "child_process";',
        'childProcess.execFile("/usr/bin/python3.12", ["worker.py"]);',
      ].join("\n"),
    ],
    [
      "an ESM default spawnSync",
      [
        'import childProcess from "node:child_process";',
        'childProcess.spawnSync("python.exe", ["worker.py"]);',
      ].join("\n"),
    ],
    [
      "a CommonJS destructured exec",
      [
        'const { exec: run } = require("child_process");',
        'run("/usr/bin/env python worker.py");',
      ].join("\n"),
    ],
    [
      "a statically aliased py launcher",
      [
        'const childProcess = require("node:child_process");',
        "const launch = childProcess.execFile;",
        'launch("py", ["-3", "worker.py"]);',
      ].join("\n"),
    ],
    [
      "a spawn call adapter",
      [
        'import { spawn } from "node:child_process";',
        'spawn.call(null, "python3", ["worker.py"]);',
      ].join("\n"),
    ],
    [
      "an execFile apply adapter through env",
      [
        'import { execFile } from "node:child_process";',
        'execFile.apply(null, ["/usr/bin/env", ["python3", "worker.py"]]);',
      ].join("\n"),
    ],
    [
      "a command wrapper",
      [
        'import { execSync } from "node:child_process";',
        'execSync("command python3 worker.py");',
      ].join("\n"),
    ],
    [
      "a dynamic Python candidate",
      [
        'import { execFileSync } from "node:child_process";',
        'execFileSync(`python${majorVersion}`, ["worker.py"]);',
      ].join("\n"),
    ],
    [
      "a dynamically assigned Python candidate",
      [
        'import { spawn } from "node:child_process";',
        'let executable = "node";',
        'executable = `python${majorVersion}`;',
        'spawn(executable, ["worker.py"]);',
      ].join("\n"),
    ],
    [
      "a dynamically assigned Python argument array",
      [
        'import { spawn } from "node:child_process";',
        'let commandArguments = ["node", "worker.js"];',
        'commandArguments = [`python${majorVersion}`, "worker.py"];',
        'spawn("/usr/bin/env", commandArguments);',
      ].join("\n"),
    ],
    [
      "an assigned child-process alias",
      [
        'import { spawn } from "node:child_process";',
        "const local = (executable) => executable;",
        "let run = local;",
        "run = spawn;",
        'run("python3", ["worker.py"]);',
      ].join("\n"),
    ],
    [
      "an assigned destructured child-process alias",
      [
        'import { spawn } from "node:child_process";',
        "const local = { run: (executable) => executable };",
        "let { run } = local;",
        "run = spawn;",
        'run("python3", ["worker.py"]);',
      ].join("\n"),
    ],
    ...[
      ["sh", 'sh -c "python3 worker.py"'],
      ["absolute sh", '/bin/sh -c "python3 worker.py"'],
      ["bash", 'bash -lc "python3 worker.py"'],
      ["cmd", 'cmd /c "python3 worker.py"'],
      ["PowerShell", 'powershell -Command "python3 worker.py"'],
    ].map(([label, command]) => [
      `a ${label} shell command`,
      [
        'import { exec } from "node:child_process";',
        `exec(${JSON.stringify(command)});`,
      ].join("\n"),
    ]),
    ...[
      ["absolute sh argv", "execFile", "/bin/sh", "-c"],
      ["bash argv", "spawn", "bash", "-lc"],
      ["cmd argv", "execFile", "cmd.exe", "/c"],
      ["PowerShell argv", "spawn", "powershell.exe", "-Command"],
    ].map(([label, method, executable, option]) => [
      `a ${label} shell command`,
      [
        `import { ${method} } from "node:child_process";`,
        `${method}(${JSON.stringify(executable)}, [` +
          `${JSON.stringify(option)}, "python3 worker.py"]);`,
      ].join("\n"),
    ]),
    [
      "a budgeted process namespace",
      [
        'import * as childProcess from "node:child_process";',
        "let namespace = localNamespace;",
        ...Array.from(
          { length: 33 },
          () => "namespace = namespace.ownerDocument || namespace;",
        ),
        "namespace = childProcess;",
        'namespace.spawn("python3", ["worker.py"]);',
      ].join("\n"),
    ],
    ...["call", "apply"].map((adapter) => [
      `a budgeted spawn ${adapter} adapter`,
      [
        'import { spawn } from "node:child_process";',
        "let run = local;",
        ...Array.from({ length: 33 }, () => "run = local;"),
        "run = spawn;",
        adapter === "call"
          ? 'run.call(null, "python3", ["worker.py"]);'
          : 'run.apply(null, ["python3", ["worker.py"]]);',
      ].join("\n"),
    ]),
  ])("rejects Python invocation through %s", (_label, source) => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/runtime.js",
      Buffer.from(source),
    )).toThrow(/forbidden Python invocation|Python process alias scan exceeds/iu);
  });

  it.each([
    [
      "inert prompt and comment prose",
      [
        "// Prefer Python for exploratory scripts.",
        'const prompt = "Avoid using Python scripts to print large chunks.";',
      ].join("\n"),
    ],
    [
      "a Node executable",
      [
        'import { spawn } from "node:child_process";',
        'spawn("node", ["worker.js"]);',
      ].join("\n"),
    ],
    [
      "an FFmpeg executable",
      [
        'const { execFile } = require("child_process");',
        'execFile("ffmpeg", ["-version"]);',
      ].join("\n"),
    ],
    [
      "ordinary echo arguments",
      [
        'import { spawn } from "node:child_process";',
        'spawn("echo", ["python3 is a language"]);',
      ].join("\n"),
    ],
    [
      "ordinary Node arguments",
      [
        'import { execFile } from "node:child_process";',
        'execFile("node", ["worker.js", "python3"]);',
      ].join("\n"),
    ],
    [
      "safe shell prose",
      [
        'import { exec, execFile } from "node:child_process";',
        'exec(\'sh -c "echo python3 is a language"\');',
        'execFile("/bin/sh", ["-c", "echo python3 is a language"]);',
      ].join("\n"),
    ],
    [
      "a locally shadowed spawn",
      [
        'function spawn(executable) { return executable; }',
        'spawn("python3");',
      ].join("\n"),
    ],
    [
      "a locally assigned process alias",
      [
        "const local = (executable) => executable;",
        "let run = local;",
        "run = local;",
        'run("python3");',
      ].join("\n"),
    ],
    [
      "a budgeted local DOM alias",
      [
        "var hoistableRoot = currentHoistableRoot;",
        ...Array.from(
          { length: 33 },
          () =>
            "hoistableRoot = hoistableRoot.ownerDocument || hoistableRoot;",
        ),
        "hoistableRoot.head.appendChild(currentResource);",
      ].join("\n"),
    ],
  ])("allows Python prose and safe process use through %s", (_label, source) => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/runtime.js",
      Buffer.from(source),
    )).not.toThrow();
  });

  it("accepts inert Python prose in the real Agent runtime bundle surface", async () => {
    const fixture = await createArchiveFixture();
    try {
      const [planningBundle, modelBundle] = await Promise.all([
        buildBundle({
          absWorkingDir: repositoryRoot,
          bundle: true,
          entryPoints: ["packages/agent-runtime/src/openai-agents-planning-adapter.ts"],
          external: ["node:*"],
          format: "esm",
          logLevel: "silent",
          platform: "browser",
          treeShaking: true,
          write: false,
        }),
        buildBundle({
          absWorkingDir: repositoryRoot,
          bundle: true,
          entryPoints: ["packages/agent-runtime/src/model-bridge.ts"],
          external: ["node:*"],
          format: "esm",
          logLevel: "silent",
          platform: "browser",
          treeShaking: true,
          write: false,
        }),
      ]);
      expect(planningBundle.outputFiles).toHaveLength(1);
      expect(modelBundle.outputFiles).toHaveLength(1);
      expect(planningBundle.outputFiles[0]!.text).toContain(
        "Avoid using Python scripts",
      );
      expect(planningBundle.outputFiles[0]!.text).toContain(
        "Prefer Python (stdlib only)",
      );
      expect(modelBundle.outputFiles[0]!.text).toContain("the Python SDK");
      const chunksRoot = join(fixture.archiveSource, "out", "main", "chunks");
      await mkdir(chunksRoot, { recursive: true });
      await Promise.all([
        writeFile(
          join(chunksRoot, "agent-runtime.js"),
          planningBundle.outputFiles[0]!.contents,
        ),
        writeFile(
          join(fixture.archiveSource, "out", "main", "utility.js"),
          modelBundle.outputFiles[0]!.contents,
        ),
      ]);
      await createPackage(fixture.archiveSource, fixture.archivePath);
      await installPackagedResources(fixture.fixtureRoot);

      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
        cwd: repositoryRoot,
      })).resolves.toMatchObject({
        stdout: expect.stringContaining("Verified 1 app.asar archive"),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 90_000);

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

  it("accepts a sealed parent-directory static import with an existing ASAR target", async () => {
    const fixture = await createArchiveFixture();
    try {
      await installArchiveMainChunk(fixture, 'import "../utility.js";\n');

      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
        cwd: repositoryRoot,
      })).resolves.toMatchObject({
        stdout: expect.stringContaining("Verified 1 app.asar archive"),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it("reports document runtime digest mismatches without printing file contents", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-runtime-digest-diagnostic-")));
    const sourceRoot = join(root, "source");
    const packagedRoot = join(root, "packaged");
    try {
      await mkdir(sourceRoot);
      await writeFile(join(sourceRoot, "worker.js"), "abc");
      await writeFile(join(sourceRoot, "manifest.json"), JSON.stringify({
        files: [{
          path: "worker.js",
          bytes: 3,
          sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        }],
      }));
      await cp(sourceRoot, packagedRoot, { recursive: true });
      await writeFile(join(packagedRoot, "worker.js"), "abd");

      const diagnostic = await documentRuntimeDigestDiagnostic(sourceRoot, packagedRoot);
      expect(diagnostic).toMatchObject({
        manifestsMatch: true,
        source: { files: [{ path: "worker.js", matches: true, actual: { bytes: 3 } }] },
        packaged: { files: [{ path: "worker.js", matches: false, actual: { bytes: 3 } }] },
      });
      expect(JSON.stringify(diagnostic)).not.toContain('"abc"');
      expect(JSON.stringify(diagnostic)).not.toContain('"abd"');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("ignores parent-directory text inside JavaScript comments", async () => {
    const fixture = await createArchiveFixture();
    let retainFixture = false;
    try {
      await installArchiveMainChunk(fixture, [
        "/**",
        " * import('../comment-only.js')",
        " * @link ../dispatcher/client",
        " */",
        "export {};",
      ].join("\n"));

      try {
        await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        })).resolves.toMatchObject({
          stdout: expect.stringContaining("Verified 1 app.asar archive"),
        });
      } catch (error) {
        retainFixture = true;
        console.error("Retained package comment fixture:", fixture);
        try {
          console.error(JSON.stringify(await documentRuntimeDigestDiagnostic(
            join(repositoryRoot, "apps", "desktop", "out", "document-runtime"),
            join(packagedResourcesRoot(fixture.fixtureRoot), "document-runtime"),
          ), null, 2));
        } catch {
          console.error("Document runtime digest diagnostic unavailable; fixture retained.");
        }
        throw error;
      }
    } finally {
      if (!retainFixture) await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it.each([
    ["missing target", 'import "../missing.js";', "../missing.js"],
    ["ASAR-root escape", 'import "../../../../outside.js";', "../../../../outside.js"],
  ])("rejects a parent-directory static import with %s", async (
    _label,
    source,
    specifier,
  ) => {
    const fixture = await createArchiveFixture();
    try {
      await installArchiveMainChunk(fixture, source);

      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
        cwd: repositoryRoot,
      })).rejects.toMatchObject({
        stderr: expect.stringContaining(
          `relative runtime import ${specifier} from out/main/chunks/parent-path-fixture.js does not resolve to a sealed file`,
        ),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it.each([
    ["require", 'require("../../../../outside.js");'],
    ["dynamic import", 'import("../../../../outside.js");'],
    ["dynamic require", 'require(`../${name}.js`);'],
    ["dynamic import template", 'import(`../${name}.js`);'],
  ])("rejects a parent-directory runtime escape through %s", async (
    _label,
    source,
  ) => {
    const fixture = await createArchiveFixture();
    try {
      await installArchiveMainChunk(fixture, source);

      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
        cwd: repositoryRoot,
      })).rejects.toMatchObject({
        stderr: expect.stringContaining(
          "forbidden parent-directory runtime reference",
        ),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it("allows non-executed parent-path strings and third-party separators", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/runtime.js",
      Buffer.from([
        'const p = "../not-consumed.json";',
        'const separator = Array(level + 1).join("../");',
        'const prose = "Documentation may mention ../relative paths";',
      ].join("\n")),
    )).not.toThrow();
  });

  it("accepts a sealed parent-directory new URL target", async () => {
    const fixture = await createArchiveFixture();
    try {
      await installArchiveMainChunk(
        fixture,
        'const target = new URL("../utility.js", import.meta.url);\n',
      );

      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
        cwd: repositoryRoot,
      })).resolves.toMatchObject({
        stdout: expect.stringContaining("Verified 1 app.asar archive"),
      });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it("rejects an escaping parent-directory new URL target", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/chunks/runtime.js",
      Buffer.from('const target = new URL("../../../../outside.js", import.meta.url);'),
    )).toThrow(/does not resolve to a sealed file/iu);
  });

  it("rejects a dynamic parent-directory new URL target", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/chunks/runtime.js",
      Buffer.from('const target = new URL(`../${name}.js`, import.meta.url);'),
    )).toThrow(/parent-directory runtime reference/iu);
  });

  it("rejects a percent-encoded parent-directory new URL target", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/chunks/runtime.js",
      Buffer.from('const target = new URL("%2e%2e/outside.js", import.meta.url);'),
    )).toThrow(/does not resolve to a sealed file/iu);
  });

  it("rejects a parent-directory globalThis.URL target", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/chunks/runtime.js",
      Buffer.from('const target = new globalThis.URL("../../../../outside.js", import.meta.url);'),
    )).toThrow(/does not resolve to a sealed file/iu);
  });

  it("covers every reviewed runtime Node 25 fs path export", async () => {
    expect(process.versions.node).toMatch(/^25[.]/u);
    const modules = [
      [await import("node:fs"), reviewedNodeFsRuntimePathExports],
      [await import("node:fs/promises"), reviewedNodeFsPromisesRuntimePathExports],
    ] as const;
    for (const [runtimeModule, names] of modules) {
      const runtimeExports = runtimeModule as unknown as Record<string, unknown>;
      for (const name of names) {
        expect(typeof runtimeExports[name]).toBe("function");
        expect(reviewedFsPathArgumentIndexes.get(name)).toEqual(
          reviewedTwoPathFsApis.has(name) ? [0, 1] : [0],
        );
      }
    }
    expect([...reviewedFsPathArgumentIndexes.keys()].sort()).toEqual(
      [...new Set([
        ...reviewedNodeFsRuntimePathExports,
        ...reviewedNodeFsPromisesRuntimePathExports,
      ])].sort(),
    );
  });

  it.each(reviewedFsPathCases)(
    "rejects %s %s path argument %i when it escapes the package",
    (_name, _form, _pathIndex, source) => {
      expect(() => assertNoProviderTestMaterial(
        "out/main/runtime.js",
        Buffer.from(source),
      )).toThrow(/parent-directory runtime reference/iu);
    },
  );

  it("allows parent text passed only to descriptor-based fs APIs", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/runtime.js",
      Buffer.from([
        "import { closeSync, fstatSync, readSync, writeSync } from \"node:fs\";",
        "closeSync(3);",
        "fstatSync(3);",
        "readSync(3, Buffer.from('../not-a-path'), 0, 1, 0);",
        "writeSync(3, '../not-a-path');",
      ].join("\n")),
    )).not.toThrow();
  });

  it.each([
    ["js", "dynamic parent template", "readFile(`../${name}.json`);"],
    ["ts", "dynamic parent template", "readFile(`../${name}.json`);"],
    ["js", "static parent concatenation", "readFile('..' + '/outside.json');"],
    ["ts", "static parent concatenation", "readFile('..' + '/outside.json');"],
    ["js", "normalized parent escape", "readFile('nested/../../outside');"],
    ["ts", "normalized parent escape", "readFile('nested/../../outside');"],
    ["ts", "as-wrapped parent path", 'readFile("../outside" as string);'],
    ["ts", "non-null-wrapped parent path", 'readFile("../outside"!);'],
    ["ts", "parenthesized parent path", 'readFile((("../outside")));'],
    [
      "js",
      "node:path join consumed by open",
      [
        'import { open } from "node:fs/promises";',
        'import { join } from "node:path";',
        'open(join("..", "outside.json"));',
      ].join("\n"),
    ],
    [
      "ts",
      "node:path resolve consumed by stat",
      [
        'import * as fs from "node:fs";',
        'import path from "node:path";',
        'fs.statSync(path.resolve("nested", "..", "..", "outside.json"));',
      ].join("\n"),
    ],
  ])("rejects a %s package asset with %s", (extension, _label, source) => {
    expect(() => assertNoProviderTestMaterial(
      `out/main/runtime.${extension}`,
      Buffer.from([
        'import { readFile } from "node:fs/promises";',
        source,
      ].join("\n")),
    )).toThrow(/parent-directory runtime reference/iu);
  });

  it.each([
    [
      "an immutable ESM path binding",
      [
        'import { readFile } from "node:fs/promises";',
        'const path = "../outside.json";',
        "readFile(path);",
      ].join("\n"),
    ],
    [
      "a CommonJS fs namespace",
      [
        'const fs = require("node:fs");',
        'fs.readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "a one-level fs namespace destructure",
      [
        'import * as fs from "node:fs/promises";',
        "const { readFile: readOwnedFile } = fs;",
        'readOwnedFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a CommonJS fs promises namespace",
      [
        'const fsp = require("node:fs").promises;',
        'fsp.readFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a conditional path union",
      [
        'import { readFile } from "node:fs/promises";',
        'readFile(useOwned ? "owned.json" : "../outside.json");',
      ].join("\n"),
    ],
    [
      "a logical path union",
      [
        'import { readFile } from "node:fs/promises";',
        'readFile(candidate || "../outside.json");',
      ].join("\n"),
    ],
    [
      "an ESM promises namespace binding",
      [
        'import { promises as fsp } from "node:fs";',
        'fsp.readFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a CommonJS promises destructure",
      [
        'const { readFile } = require("node:fs").promises;',
        'readFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a one-hop const function alias",
      [
        'import { readFile } from "node:fs/promises";',
        "const readOwnedFile = readFile;",
        'readOwnedFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "an inline CommonJS fs namespace",
      'require("node:fs").readFileSync("../outside.json");',
    ],
    [
      "an inline CommonJS fs promises namespace",
      'require("node:fs").promises.readFile("../outside.json");',
    ],
    [
      "an aliased fs namespace",
      [
        'import * as fs from "node:fs";',
        "const fs2 = fs;",
        'fs2.readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "an aliased fs member",
      [
        'import * as fs from "node:fs";',
        "const readOwnedFile = fs.readFileSync;",
        'readOwnedFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "an aliased fs promises namespace",
      [
        'import * as fs from "node:fs";',
        "const fsp = fs.promises;",
        'fsp.readFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a destructure from an aliased fs namespace",
      [
        'import * as fs from "node:fs";',
        "const fs2 = fs;",
        "const { readFileSync: readOwnedFile } = fs2;",
        'readOwnedFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a destructured CommonJS promises namespace",
      [
        'const { promises } = require("node:fs");',
        'promises.readFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a destructured ESM promises namespace",
      [
        'import * as fs from "node:fs";',
        "const { promises: fsp } = fs;",
        'fsp.readFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a nested CommonJS promises destructure",
      [
        'const { promises: { readFile } } = require("node:fs");',
        'readFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a one-hop destructured promises alias",
      [
        'const { promises } = require("node:fs");',
        "const fsp = promises;",
        'fsp.readFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a dynamic import namespace",
      [
        'const fs = await import("node:fs/promises");',
        'fs.readFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a dynamic import destructure",
      [
        'const { readFile } = await import("node:fs/promises");',
        'readFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "an inline createRequire loader",
      [
        'import { createRequire } from "node:module";',
        "const req = createRequire(import.meta.url);",
        'req("node:fs").readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "a createRequire namespace",
      [
        'import { createRequire } from "node:module";',
        "const req = createRequire(import.meta.url);",
        'const fs = req("node:fs");',
        'fs.readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "a createRequire destructure",
      [
        'import { createRequire } from "node:module";',
        "const req = createRequire(import.meta.url);",
        'const { readFileSync } = req("node:fs");',
        'readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "an inline module.require loader",
      'module.require("node:fs").readFileSync("../outside.json");',
    ],
    [
      "an inline process.mainModule.require loader",
      'process.mainModule.require("node:fs").readFileSync("../outside.json");',
    ],
    [
      "an inline createRequire invocation",
      [
        'import { createRequire } from "node:module";',
        'createRequire(import.meta.url)("node:fs").readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "a module.require namespace",
      [
        'const fs = module.require("node:fs");',
        'fs.readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "a process.mainModule.require destructure",
      [
        'const { readFileSync } = process.mainModule.require("node:fs");',
        'readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "a global require alias namespace",
      [
        "const runtimeRequire = require;",
        'const fs = runtimeRequire("node:fs");',
        'fs.readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "a one-hop global require alias namespace",
      [
        "const runtimeRequire = require;",
        "const runtimeRequire2 = runtimeRequire;",
        'const fs = runtimeRequire2("node:fs");',
        'fs.readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "a process.getBuiltinModule fs namespace",
      'process.getBuiltinModule("node:fs").readFileSync("../outside.json");',
    ],
    [
      "an aliased process.getBuiltinModule promises namespace",
      [
        "const processAlias = process;",
        "const processAlias2 = processAlias;",
        'const fsp = processAlias2.getBuiltinModule("node:fs/promises");',
        'fsp.readFile("../outside.json");',
      ].join("\n"),
    ],
    [
      "a CommonJS node:module createRequire loader",
      'require("node:module").createRequire(__filename)("node:fs").readFileSync("../outside.json");',
    ],
    [
      "an ESM createRequire loader using __filename",
      [
        'import { createRequire } from "node:module";',
        "const runtimeRequire = createRequire(__filename);",
        'runtimeRequire("node:fs").readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "a one-hop ESM createRequire factory alias",
      [
        'import { createRequire } from "node:module";',
        "const factory = createRequire;",
        "const factory2 = factory;",
        'factory2(__filename)("node:fs").readFileSync("../outside.json");',
      ].join("\n"),
    ],
    [
      "an ESM default realpath.native member",
      [
        'import fs from "node:fs";',
        'fs.realpath.native("../outside.json");',
      ].join("\n"),
    ],
    [
      "an ESM namespace realpathSync.native member",
      [
        'import * as fs from "node:fs";',
        'fs.realpathSync.native("../outside.json");',
      ].join("\n"),
    ],
    [
      "an aliased CommonJS realpath.native member",
      [
        'const fs = require("node:fs");',
        "const resolveNative = fs.realpath.native;",
        'resolveNative("../outside.json");',
      ].join("\n"),
    ],
  ])("rejects a parent-directory fs consumer through %s", (_label, source) => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/runtime.js",
      Buffer.from(source),
    )).toThrow(/parent-directory runtime reference/iu);
  });

  it.each([
    [
      "a local readFile function",
      'function readFile(path) { return path; } readFile("../not-a-filesystem-call");',
    ],
    [
      "a local fs-shaped object",
      'const fs = { readFileSync(path) { return path; } }; fs.readFileSync("../not-a-filesystem-call");',
    ],
    [
      "a shadowed globalThis URL constructor",
      'function inspect(globalThis) { return new globalThis.URL("../not-a-runtime-url", import.meta.url); }',
    ],
    [
      "a shadowed CommonJS require",
      'function inspect(require) { return require("node:fs").readFileSync("../not-a-filesystem-call"); }',
    ],
    [
      "a local promises-shaped object",
      [
        "const local = { promises: { readFile(path) { return path; } } };",
        "const { promises } = local;",
        'promises.readFile("../not-a-filesystem-call");',
      ].join("\n"),
    ],
    [
      "a local createRequire-shaped loader",
      [
        "const createRequire = () => () => ({ readFileSync(path) { return path; } });",
        "const req = createRequire(import.meta.url);",
        'req("node:fs").readFileSync("../not-a-filesystem-call");',
      ].join("\n"),
    ],
    [
      "a local module-shaped loader",
      [
        "const module = { require: () => ({ readFileSync(path) { return path; } }) };",
        'module.require("node:fs").readFileSync("../not-a-filesystem-call");',
      ].join("\n"),
    ],
    [
      "a local process-shaped loader",
      [
        "const process = { mainModule: { require: () => ({ readFileSync(path) { return path; } }) } };",
        'process.mainModule.require("node:fs").readFileSync("../not-a-filesystem-call");',
      ].join("\n"),
    ],
    [
      "a local inline createRequire function",
      [
        "const createRequire = () => () => ({ readFileSync(path) { return path; } });",
        'createRequire(import.meta.url)("node:fs").readFileSync("../not-a-filesystem-call");',
      ].join("\n"),
    ],
    [
      "a shadowed require alias",
      [
        "function inspect(require) {",
        "  const runtimeRequire = require;",
        '  const fs = runtimeRequire("node:fs");',
        '  return fs.readFileSync("../not-a-filesystem-call");',
        "}",
      ].join("\n"),
    ],
    [
      "a local process.getBuiltinModule-shaped loader",
      [
        "const process = { getBuiltinModule: () => ({ readFileSync(path) { return path; } }) };",
        'process.getBuiltinModule("node:fs").readFileSync("../not-a-filesystem-call");',
      ].join("\n"),
    ],
    [
      "a local CommonJS node:module-shaped createRequire loader",
      [
        "function inspect(require) {",
        '  return require("node:module").createRequire(__filename)("node:fs")',
        '    .readFileSync("../not-a-filesystem-call");',
        "}",
      ].join("\n"),
    ],
    [
      "a createRequire loader with shadowed __filename",
      [
        'import { createRequire } from "node:module";',
        "function inspect(__filename) {",
        "  const runtimeRequire = createRequire(__filename);",
        '  return runtimeRequire("node:fs").readFileSync("../not-a-filesystem-call");',
        "}",
      ].join("\n"),
    ],
    [
      "a dynamic process.getBuiltinModule result",
      'process.getBuiltinModule(runtimeModule).readFileSync("../not-a-filesystem-call");',
    ],
    [
      "a non-builtin process.getBuiltinModule result",
      'process.getBuiltinModule("left-pad").readFileSync("../not-a-filesystem-call");',
    ],
    [
      "a local realpath.native-shaped member",
      [
        "const fs = { realpath: { native(path) { return path; } } };",
        'fs.realpath.native("../not-a-filesystem-call");',
      ].join("\n"),
    ],
    [
      "an aliased local realpath.native-shaped member",
      [
        "const local = { realpath: { native(path) { return path; } } };",
        "const resolveNative = local.realpath.native;",
        'resolveNative("../not-a-filesystem-call");',
      ].join("\n"),
    ],
    [
      "an unrelated native member on a trusted fs namespace",
      [
        'import * as fs from "node:fs";',
        'fs.stat.native("../not-a-filesystem-call");',
      ].join("\n"),
    ],
  ])("allows parent text consumed by %s", (_label, source) => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/runtime.js",
      Buffer.from(source),
    )).not.toThrow();
  });

  it("allows an unknown segment spread beneath an owned runtime root", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/runtime.js",
      Buffer.from([
        'import { lstat, open } from "node:fs/promises";',
        'import { join } from "node:path";',
        "async function inspect(root, segments) {",
        "  const target = join(root, ...segments);",
        "  await lstat(target);",
        '  await open(target, "r");',
        "}",
      ].join("\n")),
    )).not.toThrow();
  });

  it.each([
    [
      "an explicit parent before an unknown spread",
      [
        'import { lstat } from "node:fs/promises";',
        'import { join } from "node:path";',
        'lstat(join(root, "..", ...segments));',
      ].join("\n"),
    ],
    [
      "a parent escape inside a static spread",
      [
        'import { open } from "node:fs/promises";',
        'import { join } from "node:path";',
        'open(join(root, ...["owned", "..", "..", "outside.json"]));',
      ].join("\n"),
    ],
    [
      "a recursive static path binding",
      [
        'import { readFile } from "node:fs/promises";',
        "const recursivePath = recursivePath;",
        "readFile(recursivePath);",
      ].join("\n"),
    ],
  ])("rejects filesystem consumption through %s", (_label, source) => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/runtime.js",
      Buffer.from(source),
    )).toThrow(/parent-directory|runtime path/iu);
  });

  it("allows an ordinary unknown value at a guarded filesystem consumer", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/runtime.js",
      Buffer.from([
        'import { readFile } from "node:fs/promises";',
        "readFile(runtimeValidatedPath);",
      ].join("\n")),
    )).not.toThrow();
  });

  it.each([
    [
      "HTML script source",
      "out/renderer/index.html",
      "<script src='../outside.js'></script>",
    ],
    [
      "HTML stylesheet link",
      "out/renderer/index.html",
      "<link rel='stylesheet' href='../outside.css'>",
    ],
    [
      "HTML image source",
      "out/renderer/index.html",
      "<img src='../outside.png'>",
    ],
    [
      "HTML numeric entity script source",
      "out/renderer/index.html",
      "<script src='&#46;&#46;/outside.js'></script>",
    ],
    [
      "HTML named entity script source",
      "out/renderer/index.html",
      "<script src='&period;&period;&sol;outside.js'></script>",
    ],
    [
      "HTML numeric tab canonicalization",
      "out/renderer/index.html",
      "<script src='.&#9;./outside.js'></script>",
    ],
    [
      "HTML numeric newline canonicalization",
      "out/renderer/index.html",
      "<script src='.&#10;./outside.js'></script>",
    ],
    [
      "HTML named tab canonicalization",
      "out/renderer/index.html",
      "<script src='.&Tab;./outside.js'></script>",
    ],
    [
      "HTML named newline canonicalization",
      "out/renderer/index.html",
      "<script src='.&NewLine;./outside.js'></script>",
    ],
    [
      "HTML raw tab canonicalization",
      "out/renderer/index.html",
      "<script src='.\t./outside.js'></script>",
    ],
    [
      "HTML raw newline canonicalization",
      "out/renderer/index.html",
      "<script src='.\n./outside.js'></script>",
    ],
    [
      "HTML percent-encoded script source",
      "out/renderer/index.html",
      "<script src='%2e%2e/outside.js'></script>",
    ],
    [
      "HTML named percent entity script source",
      "out/renderer/index.html",
      '<script src="&percnt;2e&percnt;2e/outside.js"></script>',
    ],
    [
      "HTML double-encoded named percent entity script source",
      "out/renderer/index.html",
      "<script src='&percnt;252e&percnt;252e/outside.js'></script>",
    ],
    [
      "HTML second srcset candidate",
      "out/renderer/index.html",
      "<source srcset='owned.png 1x, ../outside.png 2x'>",
    ],
    [
      "HTML named percent entity second srcset candidate",
      "out/renderer/index.html",
      "<source srcset='owned.png 1x, &percnt;2e&percnt;2e/outside.png 2x'>",
    ],
    [
      "HTML base-resolved script source",
      "out/renderer/index.html",
      "<base href='../'><script src='main.js'></script>",
    ],
    [
      "HTML style element URL",
      "out/renderer/index.html",
      "<style>.preview { background:url('../outside.png') }</style>",
    ],
    [
      "HTML style attribute URL",
      "out/renderer/index.html",
      "<div style=\"background:url('../outside.png')\"></div>",
    ],
    [
      "HTML named percent entity style attribute URL",
      "out/renderer/index.html",
      `<div style="background:url('&percnt;2e&percnt;2e/outside.png')"></div>`,
    ],
    [
      "SVG image resource",
      "out/renderer/index.html",
      "<svg><image href='../outside.png'></image></svg>",
    ],
    [
      "SVG named percent entity image resource",
      "out/renderer/index.html",
      "<svg><image href='&percnt;2e&percnt;2e/outside.png'></image></svg>",
    ],
    [
      "HTML named percent entity base-resolved script source",
      "out/renderer/index.html",
      "<base href='&percnt;2e&percnt;2e/'><script src='main.js'></script>",
    ],
    [
      "CSS URL",
      "out/renderer/render-window/host.css",
      ".preview { background: url('../outside.png'); }",
    ],
    [
      "CSS import",
      "out/renderer/render-window/host.css",
      "@import '../outside.css';",
    ],
    [
      "CSS percent-encoded URL",
      "out/renderer/render-window/host.css",
      ".preview { background: url('%2e%2e/outside.png'); }",
    ],
    [
      "CSS escaped URL",
      "out/renderer/render-window/host.css",
      '.preview { background: url("\\2e \\2e /outside.png"); }',
    ],
    [
      "CSS import separated by a comment",
      "out/renderer/render-window/host.css",
      "@import/**/'../outside.css';",
    ],
    [
      "CSS URL separated by a comment",
      "out/renderer/render-window/host.css",
      ".preview { background: url/**/('../outside.png'); }",
    ],
    [
      "CSS escaped import identifier",
      "out/renderer/render-window/host.css",
      "@\\69mport '../outside.css';",
    ],
    [
      "CSS escaped URL identifier",
      "out/renderer/render-window/host.css",
      ".preview { background: u\\72l('../outside.png'); }",
    ],
    [
      "CSS newline string continuation",
      "out/renderer/render-window/host.css",
      [
        '.preview { background: url(".',
        "\\",
        "\n",
        './outside.png"); }',
      ].join(""),
    ],
    [
      "CSS CRLF string continuation",
      "out/renderer/render-window/host.css",
      [
        '.preview { background: url(".',
        "\\",
        "\r\n",
        './outside.png"); }',
      ].join(""),
    ],
  ])("rejects a parent-directory runtime URL in %s", (_label, path, source) => {
    expect(() => assertNoProviderTestMaterial(path, Buffer.from(source)))
      .toThrow(/parent-directory runtime reference/iu);
  });

  it("allows clean HTML and CSS data URLs", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/renderer/index.html",
      Buffer.from("<script src='data:text/javascript,export%20{}'></script>"),
    )).not.toThrow();
    expect(() => assertNoProviderTestMaterial(
      "out/renderer/render-window/host.css",
      Buffer.from(".preview { background: url('data:image/png;base64,AA=='); }"),
    )).not.toThrow();
  });

  it("does not mistake a semantic sk-prefixed CSS class for a provider key", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/renderer/assets/index.css",
      Buffer.from(".sk-resource-metric-label { display: block; }"),
    )).not.toThrow();
  });

  it("still rejects actual provider key shapes in packaged CSS", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/renderer/assets/index.css",
      Buffer.from(".value::after { content: 'sk-abcdefghijklmnopqrstuvwx'; }"),
    )).toThrow(/provider key/iu);
    expect(() => assertNoProviderTestMaterial(
      "out/renderer/assets/index.css",
      Buffer.from(".value::after { content: 'sk-proj-abcdefghijklmnopqrstuvwx'; }"),
    )).toThrow(/provider key/iu);
  });

  it("uses only the first HTML base element for runtime URL resolution", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/renderer/index.html",
      Buffer.from(
        "<base href='owned/'><base href='../'><script src='main.js'></script>",
      ),
    )).not.toThrow();
  });

  it("does not treat script text or ordinary HTML prose as runtime URLs", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/renderer/index.html",
      Buffer.from([
        "<script>const prose = '../not-an-html-resource';</script>",
        "<p title='../not-an-html-resource'>../ordinary prose</p>",
      ].join("")),
    )).not.toThrow();
  });

  it("allows URL controls that do not canonicalize into a parent segment", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/renderer/index.html",
      Buffer.from([
        "<img src='owned&#9;/asset.png'>",
        "<img src='owned&Tab;/asset.png'>",
        "<img src='owned&tab;/asset.png'>",
        "<script src='owned&percnt;2fasset.js'></script>",
        "<script src='owned&percnt;252fasset.js'></script>",
      ].join("")),
    )).not.toThrow();
    expect(() => assertNoProviderTestMaterial(
      "out/renderer/render-window/host.css",
      Buffer.from([
        '.preview { background: url("owned',
        "\\",
        "\n",
        '/asset.png"); }',
      ].join("")),
    )).not.toThrow();
  });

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

  it("does not treat inert text or third-party license prose as a Python invocation", async () => {
    const fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-package-contract-")));
    const archiveSource = await realpath(await mkdtemp(join(tmpdir(), "onepix-asar-contract-")));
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
      writeFile(join(archiveSource, "out", "main", "agent-cli-chromium.js"), "export {};", "utf8"),
      writeFile(join(archiveSource, "out", "main", "provider-core-build-inputs.json"), await buildInputManifest(), "utf8"),
      writeFile(join(archiveSource, "out", "preload", "index.mjs"), "export {};", "utf8"),
      writeRendererEntries(archiveSource),
      writeFile(
        join(fixtureRoot, "LICENSES.chromium.html"),
        "Includes software maintained by the Python Software Foundation.",
        "utf8",
      ),
      writeFile(
        join(fixtureRoot, "README.txt"),
        "Python may be mentioned in ordinary packaged documentation.",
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

  it("requires the runtime fonts directory even when font licenses are present", async () => {
    const fixture = await createArchiveFixture();
    try {
      await installPackagedResources(fixture.fixtureRoot);
      await rm(join(packagedResourcesRoot(fixture.fixtureRoot), "fonts"), { recursive: true });
      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], { cwd: repositoryRoot }))
        .rejects.toMatchObject({ stderr: expect.stringMatching(/fonts.*missing package resource root/iu) });
    } finally {
      await removeArchiveFixture(fixture);
    }
  }, 60_000);

  it.each(["noto-sans-variable.woff2", "noto-sans-sc-variable.woff2", "smiley-sans.woff2", "ma-shan-zheng.woff2"])(
    "rejects a missing or changed runtime font %s",
    async name => {
      const fixture = await createArchiveFixture();
      try {
        await installPackagedResources(fixture.fixtureRoot);
        const font = join(packagedResourcesRoot(fixture.fixtureRoot), "fonts", name);
        await rm(font);
        await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], { cwd: repositoryRoot }))
          .rejects.toMatchObject({ stderr: expect.stringMatching(/runtime fonts.*file set/iu) });
        await cp(join(repositoryRoot, "resources", "fonts", name), font);
        const handle = await open(font, "r+");
        try { await handle.write(Buffer.from("changed"), 0, 7, 100); }
        finally { await handle.close(); }
        await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], { cwd: repositoryRoot }))
          .rejects.toMatchObject({ stderr: expect.stringMatching(/runtime font.*(?:bytes|digest|source)/iu) });
      } finally {
        await removeArchiveFixture(fixture);
      }
    },
    60_000,
  );

  it.each(["extra", "symlink", "hardlink", "directory-symlink"] as const)(
    "rejects a runtime fonts %s substitution",
    async substitution => {
      const fixture = await createArchiveFixture();
      const externalRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-linked-font-")));
      try {
        await installPackagedResources(fixture.fixtureRoot);
        const fonts = join(packagedResourcesRoot(fixture.fixtureRoot), "fonts");
        const font = join(fonts, "noto-sans-variable.woff2");
        if (substitution === "extra") {
          await writeFile(join(fonts, "unexpected.woff2"), "extra");
        } else if (substitution === "directory-symlink") {
          const target = join(externalRoot, "fonts");
          await cp(fonts, target, { recursive: true });
          await rm(fonts, { recursive: true });
          await symlink(target, fonts, process.platform === "win32" ? "junction" : "dir");
        } else {
          const target = join(externalRoot, "font.woff2");
          await cp(font, target);
          await rm(font);
          if (substitution === "hardlink") await link(target, font);
          else await symlink(target, font);
        }
        await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], { cwd: repositoryRoot }))
          .rejects.toMatchObject({ stderr: expect.stringMatching(/runtime fonts.*(?:file set|physical|single-link)/iu) });
      } finally {
        await removeArchiveFixture(fixture);
        await rm(externalRoot, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it.each(["LICENSE.json", "OFL.txt", "smiley-sans-OFL.txt", "ma-shan-zheng-OFL.txt"])("requires exact font license bytes for %s", async name => {
    const fixture = await createArchiveFixture();
    try {
      await installPackagedResources(fixture.fixtureRoot);
      const license = join(packagedResourcesRoot(fixture.fixtureRoot), "licenses", "fonts", name);
      await rm(license);
      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], { cwd: repositoryRoot }))
        .rejects.toMatchObject({ stderr: expect.stringMatching(/font licenses.*sealed file set/iu) });
      await cp(join(repositoryRoot, "resources", "fonts", name), license);
      await appendFile(license, " ");
      await expect(execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], { cwd: repositoryRoot }))
        .rejects.toMatchObject({ stderr: expect.stringMatching(/font license differs from source/iu) });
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
      "df020acba7b4b7283dac5adc652d7bc0d9e6ff400c63f09e85ed5835d0975e1a",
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
  }, 60_000);

  it("rejects application files outside the sealed ASAR allowlist", async () => {
    const fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-package-contract-")));
    const archiveSource = await realpath(await mkdtemp(join(tmpdir(), "onepix-asar-contract-")));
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
      writeFile(join(archiveSource, "out", "main", "provider-core-build-inputs.json"), await buildInputManifest(), "utf8"),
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

  it("applies the provider expansion boundary to the sealed ASAR inventory", async () => {
    const fixture = await createArchiveFixture();
    try {
      await writeFile(
        join(fixture.archiveSource, "out", "main", "index.js"),
        'import { spawn } from "node:child_process"; spawn("node", ["provider-sidecar.js"]);',
        "utf8",
      );
      await rm(fixture.archivePath);
      await createPackage(fixture.archiveSource, fixture.archivePath);

      await expect(
        execFileAsync(process.execPath, [verifierPath, fixture.fixtureRoot], {
          cwd: repositoryRoot,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringMatching(
          /provider expansion boundary sidecar-command.*archive\/app\.asar\/out\/main\/index\.js/iu,
        ),
      });
    } finally {
      await removeArchiveFixture(fixture);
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
    },
    60_000,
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


describe("local production package integration", () => {
  it("seals reviewed template and built-in knowledge build inputs",async()=>{
    const manifest=JSON.parse(await buildInputManifest([], [
      "resources/template-sources/catalog.ts",
      "resources/knowledge/production-common-sense.v1.json",
      "resources/knowledge/production-repair.v1.json",
      "resources/knowledge/source-material-editing.v1.json",
      "resources/knowledge/production-templates.v1.json",
    ]));
    expect(()=>validateProviderCoreBuildInputManifest(Buffer.from(JSON.stringify(manifest)),"fixture")).not.toThrow();
    const unknown={...manifest,inputs:manifest.inputs.map((input:{path:string;sha256:string})=>input.path==="resources/template-sources/catalog.ts"?{...input,path:"resources/template-sources/unreviewed.ts"}:input)};
    expect(()=>validateProviderCoreBuildInputManifest(Buffer.from(JSON.stringify(unknown)),"fixture")).toThrow(/build-input manifest is invalid/iu);
  });

  it("governs the exact production capability mappings and builtin creator resources", async () => {
    const fixture = await createArchiveFixture();
    try {
      const inputs = JSON.parse(await buildInputManifest()).inputs as Array<{path:string;sha256:string}>;
      for (const path of ["packages/provider-adapters/src/dashscope/production-capability.ts", "packages/provider-adapters/src/openai-image/production-capability.ts"]) {
        if (!inputs.some(input => input.path === path)) inputs.push({path,sha256:createHash("sha256").update(await readFile(join(repositoryRoot,path))).digest("hex")});
      }
      inputs.sort((a,b)=>Buffer.compare(Buffer.from(a.path),Buffer.from(b.path)));
      await writeFile(join(fixture.archiveSource,"out/main/provider-core-build-inputs.json"),JSON.stringify({schemaVersion:1,inputs}));
      await createPackage(fixture.archiveSource,fixture.archivePath);
      await installPackagedResources(fixture.fixtureRoot);
      await expect(execFileAsync(process.execPath,[verifierPath,fixture.fixtureRoot],{cwd:repositoryRoot})).resolves.toMatchObject({stdout:expect.stringContaining("Verified 1 app.asar archive")});
    } finally {await removeArchiveFixture(fixture);}
  },60_000);

  it.each(["knowledge/creative-briefing.v1.json","agent-resource-examples.v1.json"])("rejects changed builtin creator bytes in %s",async path=>{
    const fixture=await createArchiveFixture();
    try{
      await installPackagedResources(fixture.fixtureRoot);
      await appendFile(join(packagedResourcesRoot(fixture.fixtureRoot),path)," ");
      await expect(execFileAsync(process.execPath,[verifierPath,fixture.fixtureRoot],{cwd:repositoryRoot})).rejects.toMatchObject({stderr:expect.stringMatching(/builtin creator (?:knowledge|examples)/iu)});
    }finally{await removeArchiveFixture(fixture);}
  },60_000);

  it("scans legitimate production chunks beyond 4 MiB and still rejects Python at their end",()=>{
    const prefix="/*"+"x".repeat(4*1024*1024)+"*/\n";
    expect(()=>assertNoProviderTestMaterial("out/main/utility.js",Buffer.from(prefix+"export const value=1;"))).not.toThrow();
    expect(()=>assertNoProviderTestMaterial("out/main/utility.js",Buffer.from(prefix+'import {spawn} from "node:child_process";spawn("python3",["evil.py"]);'))).toThrow(/forbidden Python invocation/iu);
  });

  it("keeps the production runtime source scan bounded at 8 MiB",()=>{
    expect(()=>assertNoProviderTestMaterial("out/main/utility.js",Buffer.from("/*"+"x".repeat(8*1024*1024)+"*/"))).toThrow(/scan exceeds byte limit/iu);
  });

  it("bundles the actual creation UI without private server work authority schemas",async()=>{
    const result=await buildBundle({absWorkingDir:repositoryRoot,entryPoints:["apps/desktop/src/renderer/src/App.tsx"],bundle:true,platform:"browser",format:"esm",write:false,logLevel:"silent",external:["react","react/*","react-dom","react-dom/*","lucide-react"],loader:{".css":"empty",".svg":"dataurl"},define:{"process.env.NODE_ENV":'"production"'}});
    expect(result.outputFiles).toHaveLength(1);
    expect(()=>assertNoProviderTestMaterial("out/renderer/assets/app.js",result.outputFiles[0]!.contents)).not.toThrow();
  },60_000);
});
