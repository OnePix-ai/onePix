import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { constants, createReadStream, readFileSync, statSync } from "node:fs";
import {
  lstat,
  mkdtemp,
  open,
  opendir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { extractFile, getRawHeader, listPackage } from "@electron/asar";
import { parse as parseJavaScript } from "@babel/parser";
import { build as buildWithEsbuild } from "esbuild";
import { parse as parseYaml } from "yaml";

import {
  assertNoSensitiveProviderSource,
  PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST,
} from "./quality/provider-core/sensitive-source-policy.mjs";
import {
  PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  PROVIDER_CORE_RUNTIME_TARGETS,
  isProviderCoreCandidate,
  isProviderCoreRelativePath,
  isProviderCoreSha256,
  isProviderCoreTimestamp,
} from "./quality/provider-core/evidence-schema.mjs";
import {
  createProviderCoreEvidenceStore,
  writeProviderCoreEvidenceAtomic,
} from "./quality/provider-core/evidence-store.mjs";
import {
  createProviderCoreWindowsCleanupScript,
  terminateProviderCoreProcessTree,
} from "./quality/provider-core/process-tree.mjs";
import { assertNoWorkflowProviderPackageMaterial } from "./quality/workflow-providers/package-material.mjs";
import { WORKFLOW_PROVIDERS_PROVIDER_SOURCE_PATHS } from "./quality/workflow-providers/provider-source-paths.mjs";
import { assertNoDirectMediaProvidersPackageMaterial } from "./quality/direct-media-providers/package-material.mjs";
import { DIRECT_MEDIA_PROVIDERS_PROVIDER_SOURCE_PATHS } from "./quality/direct-media-providers/provider-source-paths.mjs";
import { assertNoSpeechProvidersPackageMaterial } from "./quality/speech-providers/package-material.mjs";
import { SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS } from "./quality/speech-providers/provider-source-paths.mjs";
import { scanProviderExpansionBoundary } from "./quality/repository/provider-expansion-boundary.mjs";
import { readExpectedDesktopPackageMetadata } from "./release/package-policy.mjs";

const REQUIRED_ASAR_ENTRIES = [
  "package.json",
  "out/main/index.js",
  "out/main/utility.js",
  "out/main/agent-cli-chromium.js",
  "out/main/provider-core-build-inputs.json",
  "out/preload/index.mjs",
  "out/renderer/index.html",
  "out/renderer/render-window/host.css",
  "out/renderer/render-window/host.js",
  "out/renderer/render-window/index.html",
];
const ALLOWED_ASAR_DIRECTORIES = new Set([
  "out",
  "out/main",
  "out/main/chunks",
  "out/preload",
  "out/renderer",
  "out/renderer/assets",
  "out/renderer/render-window",
]);
const ALLOWED_ASAR_FILE = /^(?:package\.json|out\/main\/(?:index|utility|agent-cli-chromium)\.js|out\/main\/provider-core-build-inputs\.json|out\/main\/chunks\/[A-Za-z0-9_-]+\.js|out\/preload\/index\.mjs|out\/renderer\/index\.html|out\/renderer\/assets\/[A-Za-z0-9_.-]+\.(?:css|js)|out\/renderer\/render-window\/(?:host\.(?:css|js)|index\.html))$/u;
const ALLOWED_UNPACKED_FILE = /^out\/renderer\/(?:index\.html|assets\/[A-Za-z0-9_.-]+\.(?:css|js)|render-window\/(?:host\.(?:css|js)|index\.html))$/u;
const PYTHON_SOURCE_NAME = /\.(?:py|pyc|pyd|pyo|pyw)$/iu;
const PYTHON_RUNTIME_NAME = /^(?:(?:lib)?python(?:w)?(?:\d+(?:[._]?\d+)*)?(?:\.exe|\.dll|\.dylib|\.so(?:\.\d+)*|\.zip)?|py(?:\.exe)?|pyvenv\.cfg)$/iu;
const PYTHON_RUNTIME_DIRECTORY = /^(?:__pycache__|dist-packages|site-packages)$/iu;
const PYTHON_PROCESS_MODULES = new Set(["child_process", "node:child_process"]);
const PYTHON_PROCESS_METHODS = new Set([
  "exec",
  "execFile",
  "execFileSync",
  "execSync",
  "spawn",
  "spawnSync",
]);
const PYTHON_PROCESS_COMMAND_METHODS = new Set(["exec", "execSync"]);
const MAXIMUM_PYTHON_PROCESS_AST_NODES = 1_048_576;
const MAXIMUM_PYTHON_PROCESS_ALIAS_DEPTH = 16;
const MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS = 32;
const MAXIMUM_PYTHON_PROCESS_STATIC_LENGTH = 8_192;
const PROVIDER_TEST_CAPABILITY =
  /(?:@onepix\/testing|provider[-_]fixture|ONEPIX_PROVIDER_CORE_FIXTURE|fixture-secret|tests?\/fixtures?\/providers?\/|test-only-provider-http-grant|createTestOnlyProviderHttpGrant|provider-http-transport-test-seam|setProviderHttpRequestExecutorForTests|observeProviderHttpAgentSelectionForTests)/u;
const RAW_PROVIDER_MATERIAL =
  /\b(?:raw_provider_response|rawProviderResponse|raw_body|rawBody)\b\s*=/u;
const AUTHORIZATION_VALUE =
  /(?:["'`]authorization\s*:\s*(?:basic|bearer)\s+[A-Za-z0-9._~+/=-]{4,}|authorization\s*=\s*["'`]\s*(?:basic|bearer)\s+[A-Za-z0-9._~+/=-]{4,})/iu;
const KNOWN_PROVIDER_KEY =
  /(?:sk-proj-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{20,}|AIzaSy[A-Za-z0-9_-]{24,}|(?:AKIA|ASIA)[A-Z0-9]{16})/u;
const GOVERNED_PROVIDER_SOURCE_PATHS = new Set([
  ...PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST,
  ...WORKFLOW_PROVIDERS_PROVIDER_SOURCE_PATHS,
  ...DIRECT_MEDIA_PROVIDERS_PROVIDER_SOURCE_PATHS,
  ...SPEECH_PROVIDERS_PROVIDER_SOURCE_PATHS,
]);
const ALLOWED_MAIN_BUILD_RESOURCE_PATHS = new Set([
  "resources/template-sources/catalog.ts",
  "resources/knowledge/creative-briefing.v1.json",
  "resources/knowledge/video-storytelling.v1.json",
  "resources/knowledge/production-common-sense.v1.json",
  "resources/knowledge/production-repair.v1.json",
  "resources/knowledge/source-material-editing.v1.json",
  "resources/knowledge/production-templates.v1.json",
]);
const SENSITIVE_RAW_PROPERTY = new Set([
  "rawbody",
  "rawproviderresponse",
]);
const EXPECTED_APP_METADATA = await readExpectedDesktopPackageMetadata(
  resolve(dirname(fileURLToPath(import.meta.url)), ".."),
);
const TEXT_EXTENSIONS = new Set([
  ".cjs",
  ".css",
  ".html",
  ".js",
  ".json",
  ".md",
  ".mjs",
  ".plist",
  ".txt",
  ".xml",
  ".yaml",
  ".yml",
]);
// RC readiness observation includes cold Utility/resource initialization.
// Protected startup performance supplies its own stricter deadline and budgets.
const SMOKE_TIMEOUT_MS = 75_000;
const PRIVATE_WINDOWS_PREVIEW_SMOKE_TIMEOUT_MS = 120_000;
const CDP_TIMEOUT_MS = 3_000;
let rendererProbeSequence = 0;
const RENDERER_SETTLE_MS = 250;
const PROCESS_EXIT_TIMEOUT_MS = 5_000;
const PRIVATE_WINDOWS_PREVIEW_EXIT_TIMEOUT_MS = 30_000;
const TRUSTED_APP_URL = "onepix://app/index.html";
const MAXIMUM_EXTERNAL_TEXT_BYTES = 4 * 1024 * 1024;
// Electron's root Chromium license inventory exceeds 16 MiB. Read and audit it
// completely under its own bound without expanding other external text limits.
const MAXIMUM_CHROMIUM_LICENSE_BYTES = 32 * 1024 * 1024;
// The production Main/Utility bundles exceed 4 MiB; scan them completely within
// a separate bound without expanding external resource or process-output limits.
const MAXIMUM_PACKAGE_JS_BYTES = 8 * 1024 * 1024;
const MAXIMUM_PACKAGE_ENTRIES = 32_768;
const MAXIMUM_PACKAGE_BYTES = 8 * 1_024 * 1_024 * 1_024;
const MAXIMUM_PACKAGE_DEPTH = 64;
const MAXIMUM_AGENT_SKILL_BYTES = 262_144;
const MAXIMUM_BRAND_ICON_BYTES = 1_048_576;
// The style loader and font license inventory pin these exact source bytes.
const REQUIRED_RUNTIME_FONTS = Object.freeze([
  {
    file: "noto-sans-variable.woff2",
    bytes: 35_840,
    sha256: "086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add",
  },
  {
    file: "noto-sans-sc-variable.woff2",
    bytes: 7_779_480,
    sha256: "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547",
  },
  {
    file: "lxgw-marker-gothic.woff2",
    bytes: 1_514_620,
    sha256: "47869970f544116d958e5676b3c57eddbff1b00e96c08094485865006c5bbc54",
  },
  {
    file: "ma-shan-zheng.woff2",
    bytes: 3_382_196,
    sha256: "98567ac9b8e28dd941e6fdd3a3115888fa7b6e4c718b3fb4e485d54a472e84cf",
  },
  {
    file: "smiley-sans.woff2",
    bytes: 1_150_924,
    sha256: "731f22973349404b15a88a99ef3b5dd4104c0965c23b7e485c1f11e84fea99e2",
  },
  {
    file: "zcool-kuaile.woff2",
    bytes: 1_008_956,
    sha256: "6ab9163b6c004a636f56502a4916e5eab8941a6bb2e0036f03a34ff3c01383ae",
  },
  {
    file: "zhuque-fangsong.woff2",
    bytes: 5_285_564,
    sha256: "523214d6c0617313d100b47548c471674dd4ebd42a5e5ca47f7442bcd146f101",
  },
]);
const MAC_FRAMEWORK_LINKS = new Map([
  ["Electron Framework.framework/Electron Framework",
    "Versions/Current/Electron Framework"],
  ["Electron Framework.framework/Helpers", "Versions/Current/Helpers"],
  ["Electron Framework.framework/Libraries", "Versions/Current/Libraries"],
  ["Electron Framework.framework/Resources", "Versions/Current/Resources"],
  ["Electron Framework.framework/Versions/Current", "A"],
  ["Mantle.framework/Mantle", "Versions/Current/Mantle"],
  ["Mantle.framework/Resources", "Versions/Current/Resources"],
  ["Mantle.framework/Versions/Current", "A"],
  ["ReactiveObjC.framework/ReactiveObjC", "Versions/Current/ReactiveObjC"],
  ["ReactiveObjC.framework/Resources", "Versions/Current/Resources"],
  ["ReactiveObjC.framework/Versions/Current", "A"],
  ["Squirrel.framework/Resources", "Versions/Current/Resources"],
  ["Squirrel.framework/Squirrel", "Versions/Current/Squirrel"],
  ["Squirrel.framework/Versions/Current", "A"],
]);
const EXPECTED_API_KEYS = [
  "agent", "app", "batch", "cliSkill", "health", "history", "project", "providers",
  "resource", "searchConnectors", "settings", "storage", "task",
  "taskResources", "taskSession", "templates", "updates",
];
const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");
const sourceResourcesRoot = join(repositoryRoot, "resources");
const {
  computeTemplateBundleDigest,
  parseTemplateManifest,
  verifyCompiledSkillBundleV2,
} = await loadResourceValidators();
const REQUIRED_FFMPEG_EVIDENCE_FILES = Object.freeze([
  "GPL-3.0.txt",
  "NOTICE.md",
  "SOURCE.md",
  "build/macos-405af6c.json",
  "build/windows-gyan-8.0.1.json",
  "source-manifest.json",
]);
const REQUIRED_WS_EVIDENCE_FILES = Object.freeze([
  "LICENSE",
  "NOTICE.md",
  "SOURCE.json",
]);

async function loadResourceValidators() {
  const result = await buildWithEsbuild({
    bundle: true,
    format: "esm",
    logLevel: "silent",
    platform: "node",
    stdin: {
      contents: [
        'export { computeTemplateBundleDigest } from "./packages/resources/src/template-bundle/digest.ts";',
        'export { parseTemplateManifest } from "./packages/resources/src/template-bundle/schema.ts";',
        'export { verifyCompiledSkillBundleV2 } from "./packages/skills/src/compiler.ts";',
      ].join("\n"),
      loader: "ts",
      resolveDir: repositoryRoot,
      sourcefile: "onepix-package-resource-validators.ts",
    },
    banner: {
      js: `import { createRequire } from "node:module"; const require = createRequire(${JSON.stringify(pathToFileURL(join(repositoryRoot, "package.json")).href)});`,
    },
    target: "node24",
    write: false,
  });
  const output = result.outputFiles?.[0]?.contents;
  if (output === undefined || result.outputFiles.length !== 1) {
    throw new Error("Unable to bundle package resource validators");
  }
  const module = await import(
    `data:text/javascript;base64,${Buffer.from(output).toString("base64")}`
  );
  if (
    typeof module.computeTemplateBundleDigest !== "function" ||
    typeof module.parseTemplateManifest !== "function" ||
    typeof module.verifyCompiledSkillBundleV2 !== "function"
  ) {
    throw new Error("Bundled package resource validators have invalid exports");
  }
  return module;
}

function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

export async function runVerifyPackageCli(context = process) {
  const args = context.argv.slice(2);
  const runtimeTarget = runtimeTargetForContext({
    architecture: context.architecture ?? context.arch,
    platform: context.platform,
  });
  if (args[0] === "--smoke") {
    const privateWindowsPreview = args.length === 3 && args[2] === "--private-windows-preview" && runtimeTarget === "win32-x64";
    if (args.length !== 2 && !privateWindowsPreview) {
      throw new Error("Usage: node scripts/verify-package.mjs --smoke <package-root> [--private-windows-preview]");
    }
    await smokeUnpackedApplication(resolve(args[1]), context, runtimeTarget, privateWindowsPreview);
    return;
  }
  if (
    args.length !== 1 &&
    !(
      args.length === 3 &&
      args[1] === "--evidence" &&
      typeof args[2] === "string"
    )
  ) {
    throw new Error(
      "Usage: node scripts/verify-package.mjs <package-root> [--evidence <path>]",
    );
  }
  const evidencePath = args[2];
  await verifyPackage(resolve(args[0]), undefined, evidencePath === undefined
    ? { runtimeTarget }
    : {
      candidate: context.environment?.ONEPIX_EVIDENCE_CANDIDATE ??
        context.env?.ONEPIX_EVIDENCE_CANDIDATE,
      evidencePath,
      runtimeTarget,
    });
}

export async function verifyPackage(packageRoot, expectedArchive, options = {}) {
  const failures = [];
  const archives = await findFiles(packageRoot, (path) => basename(path) === "app.asar");

  await verifyCandidateSensitiveSources(failures);
  await inspectFilesystem(packageRoot, packageRoot, failures, true);
  if (archives.length !== 1) {
    failures.push(`expected exactly one app.asar, found ${archives.length}`);
  }
  if (
    expectedArchive !== undefined &&
    !archives.some((archivePath) => resolve(archivePath) === resolve(expectedArchive))
  ) {
    failures.push(`smoked executable is not associated with ${expectedArchive}`);
  }
  for (const archivePath of archives) {
    const unpackedFiles = inspectAsar(archivePath, packageRoot, failures);
    await inspectAsarUnpacked(archivePath, packageRoot, failures, unpackedFiles);
  }
  if (archives.length === 1) {
    await validatePackageResourceRoot(
      dirname(archives[0]),
      failures,
      options.runtimeTarget,
    );
    try {
      await verifyPackagedMediaResources(
        dirname(archives[0]),
        options.runtimeTarget,
      );
    } catch (error) {
      failures.push(errorMessage(error));
    }
  }

  if (failures.length > 0) {
    throw new Error(`Package verification failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
  }
  if (options.evidencePath !== undefined) {
    const record = await createProviderCorePackageEvidenceRecord({
      candidate: options.candidate,
      completedAt: options.completedAt ?? new Date(),
      packageRoot,
      repositoryRoot: options.repositoryRoot ?? repositoryRoot,
      runtimeTarget: options.runtimeTarget,
    });
    const output = resolve(options.repositoryRoot ?? repositoryRoot, options.evidencePath);
    const child = relative(options.repositoryRoot ?? repositoryRoot, output);
    if (
      child === "" ||
      child === ".." ||
      child.startsWith(`..${sep}`) ||
      isAbsolute(child)
    ) {
      throw new TypeError("PROVIDER_CORE package evidence path is invalid");
    }
    const store = await createProviderCoreEvidenceStore(
      await realpath(options.repositoryRoot ?? repositoryRoot),
    );
    await writeProviderCoreEvidenceAtomic(
      store,
      child.split(sep).join("/"),
      record,
    );
  }
  console.log(`Verified ${archives.length} app.asar archive(s) under ${packageRoot}.`);
}

async function validatePackageResourceRoot(resourcesRoot, failures, runtimeTarget) {
  const isMacPackage = runtimeTarget === "darwin-arm64" || runtimeTarget === "darwin-x64";
  const allowed = new Set([
    "app.asar",
    "app.asar.unpacked",
    "agent-cli-runtime",
    "cli-skill",
    "default_app.asar",
    "electron.icns",
    "elevate.exe",
    "ffmpeg",
    "fonts",
    "licenses",
    "native",
    "compiled-skills",
    "knowledge",
    "agent-resource-examples.v1.json",
    "document-runtime",
    "templates",
    "third-party",
    "workflows",
  ]);
  const required = [
    "app.asar",
    "agent-cli-runtime",
    "cli-skill",
    "ffmpeg",
    "fonts",
    "licenses",
    "native",
    "compiled-skills",
    "knowledge",
    "agent-resource-examples.v1.json",
    "document-runtime",
    "templates",
    "third-party",
    "workflows",
  ];
  if (isMacPackage) {
    allowed.add("icon.icns");
    required.push("icon.icns");
  }
  const entries = await readProviderCoreBoundedPackageDirectory(resourcesRoot);
  const names = new Set(entries.map(({ name }) => name));
  for (const entry of entries) {
    if (!allowed.has(entry.name)) {
      failures.push(`${relative(resourcesRoot, join(resourcesRoot, entry.name))}: unexpected package resource root`);
    }
  }
  for (const name of required) {
    if (!names.has(name)) {
      failures.push(`${name}: missing package resource root`);
    }
  }
  if (isMacPackage && names.has("icon.icns")) {
    try {
      const [source, packaged] = await Promise.all([
        readRegularFileBounded(
          join(sourceResourcesRoot, "brand", "onepix-icon.icns"),
          MAXIMUM_BRAND_ICON_BYTES,
        ),
        readRegularFileBounded(
          join(resourcesRoot, "icon.icns"),
          MAXIMUM_BRAND_ICON_BYTES,
        ),
      ]);
      if (!source.equals(packaged)) {
        failures.push("Packaged macOS brand icon differs from source");
      }
    } catch (error) {
      failures.push(`icon.icns: ${errorMessage(error)}`);
    }
  }
}

function exactKeys(value, keys) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));
}

export function parseProviderCorePackageEvidenceRecord(value) {
  if (
    !exactKeys(value, [
      "candidate",
      "completed_at",
      "inventory_sha256",
      "package_path",
      "package_sha256",
      "runtime_target",
      "schema_version",
      "status",
      "trust_scope",
    ]) ||
    !isProviderCoreCandidate(value.candidate) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    !isProviderCoreSha256(value.inventory_sha256) ||
    !isProviderCoreRelativePath(value.package_path) ||
    !isProviderCoreSha256(value.package_sha256) ||
    !PROVIDER_CORE_RUNTIME_TARGETS.includes(value.runtime_target) ||
    value.schema_version !== 2 ||
    value.status !== "PASS" ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) {
    throw new TypeError("PROVIDER_CORE package evidence record is invalid");
  }
  return Object.freeze({ ...value });
}

async function hashRegularFile(path, expectedSize) {
  const hash = createHash("sha256");
  let observedSize = 0;
  for await (const chunk of createReadStream(path)) {
    observedSize += chunk.length;
    if (observedSize > expectedSize) {
      throw new TypeError("PROVIDER_CORE package evidence inventory is invalid");
    }
    hash.update(chunk);
  }
  if (observedSize !== expectedSize) {
    throw new TypeError("PROVIDER_CORE package evidence inventory is invalid");
  }
  return hash.digest("hex");
}

function relativePackagePath(packageRoot, path) {
  return relative(packageRoot, path).split(sep).join("/");
}

function macFrameworkLink(relativePath, packageRootName) {
  const marker = "Contents/Frameworks/";
  const markerIndex = relativePath.indexOf(marker);
  if (markerIndex === -1) return undefined;
  const bundlePrefix = relativePath.slice(0, markerIndex).replace(/\/$/u, "");
  if (
    !(bundlePrefix === "" && packageRootName === "onePix.app") &&
    bundlePrefix !== "onePix.app" &&
    !/(?:^|\/)(?:mac|mac-arm64)\/onePix\.app$/u.test(bundlePrefix)
  ) {
    return undefined;
  }
  const suffix = relativePath.slice(markerIndex + marker.length);
  const target = MAC_FRAMEWORK_LINKS.get(suffix);
  return target === undefined ? undefined : {
    bundlePrefix,
    framework: suffix.slice(0, suffix.indexOf("/")),
    target,
  };
}

async function validateMacFrameworkLink(packageRoot, path) {
  const relativePath = relativePackagePath(packageRoot, path);
  const physicalPackageRoot = await realpath(packageRoot);
  const expected = macFrameworkLink(relativePath, basename(physicalPackageRoot));
  if (expected === undefined) {
    throw new TypeError("PROVIDER_CORE package evidence inventory is invalid");
  }
  const target = await readlink(path);
  const destination = resolve(dirname(path), target);
  const child = relative(packageRoot, destination);
  if (
    target !== expected.target ||
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new TypeError("PROVIDER_CORE package evidence inventory is invalid");
  }
  const resolvedDestination = await realpath(destination);
  const resolvedChild = relative(physicalPackageRoot, resolvedDestination);
  const physicalDestination = resolve(
    physicalPackageRoot,
    expected.bundlePrefix,
    "Contents/Frameworks",
    expected.framework,
    "Versions/A",
    expected.target === "A" ? "" : basename(path),
  );
  if (
    resolvedDestination !== physicalDestination ||
    resolvedChild === "" ||
    resolvedChild === ".." ||
    resolvedChild.startsWith(`..${sep}`) ||
    isAbsolute(resolvedChild)
  ) {
    throw new TypeError("PROVIDER_CORE package evidence inventory is invalid");
  }
  return { relativePath, target };
}

async function collectProviderCorePackageInventory(packageRoot, runtimeTarget) {
  const entries = [];
  const symlinks = new Set();
  let totalBytes = 0;
  for await (const entry of walkFilesystemEntries(packageRoot)) {
    const path = entry.path;
    if (entry.type === "symlink") {
      if (!runtimeTarget.startsWith("darwin-")) {
        throw new TypeError("PROVIDER_CORE package evidence inventory is invalid");
      }
      const link = await validateMacFrameworkLink(packageRoot, path);
      const linkBytes = Buffer.from(`symlink\0${link.target}`, "utf8");
      if (
        entries.length + 1 > MAXIMUM_PACKAGE_ENTRIES ||
        totalBytes + linkBytes.length > MAXIMUM_PACKAGE_BYTES
      ) {
        throw new TypeError("PROVIDER_CORE package evidence inventory is invalid");
      }
      totalBytes += linkBytes.length;
      symlinks.add(link.relativePath);
      entries.push({
        path: link.relativePath,
        sha256: createHash("sha256").update(linkBytes).digest("hex"),
        size: Buffer.byteLength(link.target),
        target: link.target,
        type: "symlink",
      });
      continue;
    }
    if (entry.type !== "file") {
      throw new TypeError("PROVIDER_CORE package evidence inventory is invalid");
    }
    const metadata = await lstat(path);
    if (
      !metadata.isFile() ||
      metadata.isSymbolicLink() ||
      !Number.isSafeInteger(metadata.size) ||
      metadata.size < 0 ||
      totalBytes + metadata.size > MAXIMUM_PACKAGE_BYTES ||
      entries.length + 1 > MAXIMUM_PACKAGE_ENTRIES
    ) {
      throw new TypeError("PROVIDER_CORE package evidence inventory is invalid");
    }
    totalBytes += metadata.size;
    entries.push({
      path: relativePackagePath(packageRoot, path),
      sha256: await hashRegularFile(path, metadata.size),
      size: metadata.size,
    });
  }
  const macArchives = entries
    .filter(({ path }) =>
      /(?:^|\/)(?:mac|mac-arm64)\/onePix\.app\/Contents\/Resources\/app\.asar$/u
        .test(path))
    .map(({ path }) => path.slice(
      0,
      path.indexOf("/Contents/Resources/app.asar"),
    ));
  for (const bundlePrefix of macArchives) {
    const expectedLinks = [...MAC_FRAMEWORK_LINKS.keys()].map((suffix) =>
      `${bundlePrefix}/Contents/Frameworks/${suffix}`);
    if (expectedLinks.some((path) => !symlinks.has(path))) {
      throw new TypeError("PROVIDER_CORE package evidence inventory is invalid");
    }
  }
  return entries;
}

export async function createProviderCorePackageEvidenceRecord(options) {
  const packageRoot = await realpath(resolve(options.packageRoot));
  const repository = await realpath(resolve(options.repositoryRoot));
  const child = relative(repository, packageRoot);
  if (
    !isProviderCoreCandidate(options.candidate) ||
    !PROVIDER_CORE_RUNTIME_TARGETS.includes(options.runtimeTarget) ||
    (
      child !== "" &&
      (
        child === ".." ||
        child.startsWith(`..${sep}`) ||
        isAbsolute(child)
      )
    )
  ) {
    throw new TypeError("PROVIDER_CORE package evidence record is invalid");
  }
  const completedAt = options.completedAt instanceof Date
    ? options.completedAt.toISOString()
    : undefined;
  if (!isProviderCoreTimestamp(completedAt)) {
    throw new TypeError("PROVIDER_CORE package evidence record is invalid");
  }
  const inventory = await collectProviderCorePackageInventory(
    packageRoot,
    options.runtimeTarget,
  );
  const archives = inventory.filter(({ path }) => basename(path) === "app.asar");
  if (archives.length !== 1) {
    throw new TypeError("PROVIDER_CORE package evidence record is invalid");
  }
  const archive = archives[0];
  const packagePath = relative(
    repository,
    join(packageRoot, ...archive.path.split("/")),
  ).split(sep).join("/");
  return parseProviderCorePackageEvidenceRecord({
    candidate: options.candidate,
    completed_at: completedAt,
    inventory_sha256: createHash("sha256")
      .update(JSON.stringify(inventory))
      .digest("hex"),
    package_path: packagePath,
    package_sha256: archive.sha256,
    runtime_target: options.runtimeTarget,
    schema_version: 2,
    status: "PASS",
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  });
}

async function verifyCandidateSensitiveSources(failures) {
  for (const candidatePath of PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST) {
    const path = resolve(repositoryRoot, candidatePath);
    try {
      assertNoSensitiveProviderSource(
        candidatePath,
        await readFile(path, "utf8"),
      );
    } catch (error) {
      failures.push(`candidate provider source ${relative(repositoryRoot, path)}: ${errorMessage(error)}`);
    }
  }
}

function inspectAsar(archivePath, packageRoot, failures) {
  const archiveLabel = relative(packageRoot, archivePath) || basename(archivePath);
  const rawHeader = getRawHeader(archivePath);
  const expectedArchiveSize = 8 + rawHeader.headerSize + packedExtent(rawHeader.header);
  const actualArchiveSize = statSync(archivePath).size;
  if (actualArchiveSize !== expectedArchiveSize) {
    failures.push(
      `${archiveLabel}: archive size is not sealed (${actualArchiveSize} != ${expectedArchiveSize})`,
    );
  }
  for (const linkPath of asarLinkPaths(rawHeader.header)) {
    failures.push(`${archiveLabel}: ${linkPath}: forbidden symbolic link`);
  }
  const unpackedFiles = new Set(asarUnpackedFilePaths(rawHeader.header));
  for (const unpackedFile of unpackedFiles) {
    if (!ALLOWED_UNPACKED_FILE.test(unpackedFile)) {
      failures.push(`${archiveLabel}: unexpected unpacked header entry ${unpackedFile}`);
    }
  }
  const entries = listPackage(archivePath, { isPack: false }).map((lookupPath) => ({
    canonicalPath: normalizeArchiveEntry(lookupPath),
    lookupPath: archiveLookupPath(lookupPath),
  }));
  const providerExpansionText = new Map(
    entries.map(({ canonicalPath }) => [canonicalPath, ""]),
  );
  const lookupPaths = new Map();
  for (const entry of entries) {
    if (lookupPaths.has(entry.canonicalPath)) {
      failures.push(
        `${archiveLabel}: duplicate canonical app.asar entry ${entry.canonicalPath}`,
      );
      continue;
    }
    lookupPaths.set(entry.canonicalPath, entry.lookupPath);
  }
  for (const requiredEntry of REQUIRED_ASAR_ENTRIES) {
    const lookupPath = lookupPaths.get(requiredEntry);
    if (lookupPath === undefined) {
      failures.push(`${archiveLabel}: missing required entry ${requiredEntry}`);
      continue;
    }
    try {
      const contents = extractFile(archivePath, lookupPath);
      if (contents.length === 0) {
        failures.push(`${archiveLabel}: required entry is empty ${requiredEntry}`);
      }
      if (requiredEntry === "package.json") {
        validatePackagedMetadata(contents, archiveLabel);
      }
      if (requiredEntry === "out/main/provider-core-build-inputs.json") {
        validateProviderCoreBuildInputManifest(contents, archiveLabel);
      }
    } catch (error) {
      failures.push(
        `${archiveLabel}: unable to extract required entry ${requiredEntry}: ${errorMessage(error)}`,
      );
    }
  }
  for (const { canonicalPath: entry, lookupPath } of entries) {
    if (!isAllowedAsarEntry(entry)) {
      failures.push(`${archiveLabel}: unexpected app.asar entry ${entry}`);
      continue;
    }
    if (isForbiddenPythonPath(entry)) {
      failures.push(`${archiveLabel}: forbidden Python artifact ${entry}`);
      continue;
    }
    if (isTextPath(entry)) {
      try {
        const entryBytes = extractFile(archivePath, lookupPath);
        const contents = entryBytes.toString("utf8");
        providerExpansionText.set(entry, contents);
        if (entry !== "out/main/provider-core-build-inputs.json") {
          assertNoProviderTestMaterialWithSealedAsar(
            entry,
            entryBytes,
            lookupPaths,
          );
        }
        if (/\.(?:c|m)?js$/u.test(entry)) {
          for (const specifier of runtimeImportsFromSource(contents)) {
            // The driver needs its original package-relative layout. Only
            // this loader can reach the separately verified resources tree.
            if (entry === "out/main/agent-cli-chromium.js" && specifier === "./playwright-core/index.js") continue;
            if (specifier.startsWith("./") || specifier.startsWith("../")) {
              const target = posix.normalize(posix.join(posix.dirname(entry), specifier));
              if (
                target.startsWith("../") ||
                !lookupPaths.has(target) ||
                !ALLOWED_ASAR_FILE.test(target)
              ) {
                failures.push(
                  `${archiveLabel}: relative runtime import ${specifier} from ${entry} does not resolve to a sealed file`,
                );
              }
            } else if (!isExternalPackagedRuntimeImport(specifier)) {
              failures.push(
                `${archiveLabel}: unbundled third-party runtime import ${specifier} in ${entry}`,
              );
            }
          }
        }
      } catch (error) {
        failures.push(
          `${archiveLabel}: unable to inspect app.asar entry ${entry}: ${errorMessage(error)}`,
        );
      }
    }
  }
  try {
    for (const finding of scanProviderExpansionBoundary(
      [...providerExpansionText].map(([path, text]) => ({
        path: `archive/app.asar/${path}`,
        text,
      })),
    )) {
      failures.push(
        `${archiveLabel}: provider expansion boundary ${finding.code} at ${finding.path}`,
      );
    }
  } catch (error) {
    failures.push(
      `${archiveLabel}: provider expansion archive inventory is invalid: ${errorMessage(error)}`,
    );
  }
  return unpackedFiles;
}

export function validateProviderCoreBuildInputManifest(
  contents,
  archiveLabel,
  options = {},
) {
  const candidateRoot = resolve(options.repositoryRoot ?? repositoryRoot);
  let manifest;
  try {
    manifest = JSON.parse(contents.toString("utf8"));
  } catch {
    throw new Error(`${archiveLabel}: PROVIDER_CORE build-input manifest is invalid`);
  }
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    JSON.stringify(Object.keys(manifest).sort()) !== JSON.stringify(["inputs", "schemaVersion"]) ||
    manifest.schemaVersion !== 1 ||
    !Array.isArray(manifest.inputs)
  ) {
    throw new Error(`${archiveLabel}: PROVIDER_CORE build-input manifest is invalid`);
  }
  let previous = "";
  const paths = new Set();
  for (const input of manifest.inputs) {
    if (
      input === null ||
      typeof input !== "object" ||
      JSON.stringify(Object.keys(input).sort()) !== JSON.stringify(["path", "sha256"]) ||
      typeof input.path !== "string" ||
      (!/^(?:apps|packages|scripts)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|mjs|cjs)$/u.test(input.path) &&
        !ALLOWED_MAIN_BUILD_RESOURCE_PATHS.has(input.path)) ||
      input.path.includes("..") ||
      input.path <= previous ||
      typeof input.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(input.sha256)
    ) {
      throw new Error(`${archiveLabel}: PROVIDER_CORE build-input manifest is invalid`);
    }
    if (
      input.path.startsWith("packages/provider-adapters/src/") &&
      !GOVERNED_PROVIDER_SOURCE_PATHS.has(input.path)
    ) {
      throw new Error(`${archiveLabel}: ungoverned provider source ${input.path}`);
    }
    previous = input.path;
    paths.add(input.path);
    const candidatePath = resolve(candidateRoot, input.path);
    if (!candidatePath.startsWith(`${candidateRoot}${sep}`)) {
      throw new Error(`${archiveLabel}: PROVIDER_CORE build-input manifest path escapes candidate root`);
    }
    const bytes = readFileSync(candidatePath);
    if (createHash("sha256").update(bytes).digest("hex") !== input.sha256) {
      throw new Error(`${archiveLabel}: PROVIDER_CORE build-input manifest digest is invalid: ${input.path}`);
    }
  }
  for (const expectedPath of GOVERNED_PROVIDER_SOURCE_PATHS) {
    if (!paths.has(expectedPath)) {
      throw new Error(`${archiveLabel}: missing governed provider source ${expectedPath}`);
    }
  }
}

const PARENT_RUNTIME_REFERENCE = /(?:^|\s)[.][.][\\/][^\\/"'\x60\s]+/u;
const PACKAGED_RUNTIME_PATH = /^(?:out|release)\//u;
const NODE_FS_SPECIFIERS = new Set([
  "fs",
  "fs/promises",
  "node:fs",
  "node:fs/promises",
]);
const NODE_PATH_SPECIFIERS = new Set(["node:path", "path"]);
const FS_PATH_ARGUMENT_INDEXES = new Map([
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
const PATH_BUILD_FUNCTIONS = new Set(["join", "resolve"]);

function parentPathEscapes(value) {
  if (typeof value !== "string") return false;
  if (value.length > 4_096) return true;
  let depth = 0;
  for (const segment of value.trim().replaceAll("\\", "/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      depth -= 1;
      if (depth < 0) return true;
    } else {
      depth += 1;
    }
  }
  return false;
}

function hasParentPathSegment(value) {
  return typeof value === "string" &&
    value.trim().replaceAll("\\", "/").split("/").includes("..");
}

function skipHtmlWhitespace(source, start) {
  let index = start;
  while (index < source.length && /[\t\n\f\r ]/u.test(source[index])) index += 1;
  return index;
}

const HTML_RUNTIME_URL_ATTRIBUTES = new Map([
  ["audio", new Set(["src"])],
  ["embed", new Set(["src"])],
  ["iframe", new Set(["src"])],
  ["feimage", new Set(["href", "xlink:href"])],
  ["image", new Set(["href", "xlink:href"])],
  ["img", new Set(["src", "srcset"])],
  ["input", new Set(["src"])],
  ["link", new Set(["href"])],
  ["object", new Set(["data"])],
  ["script", new Set(["href", "src", "xlink:href"])],
  ["source", new Set(["src", "srcset"])],
  ["track", new Set(["src"])],
  ["use", new Set(["href", "xlink:href"])],
  ["video", new Set(["poster", "src"])],
]);

const HTML_RUNTIME_URL_NAMED_ENTITIES = new Map([
  ["&period;", "."],
  ["&sol;", "/"],
  ["&bsol;", "\\"],
  ["&percnt;", "%"],
  ["&Tab;", "\t"],
  ["&NewLine;", "\n"],
]);

function decodeHtmlRuntimeUrl(value) {
  return value.replaceAll(
    /&(?:#([0-9]+);?|#[xX]([0-9a-fA-F]+);?|period;|sol;|bsol;|percnt;|Tab;|NewLine;)/gu,
    (entity, decimal, hexadecimal) => {
      const named = HTML_RUNTIME_URL_NAMED_ENTITIES.get(entity);
      if (named !== undefined) return named;
      const codePoint = Number.parseInt(decimal ?? hexadecimal, hexadecimal === undefined ? 10 : 16);
      return Number.isSafeInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10_FFFF
        ? String.fromCodePoint(codePoint)
        : "\uFFFD";
    },
  );
}

function srcsetRuntimeUrls(value) {
  const urls = [];
  let index = 0;
  while (index < value.length) {
    while (index < value.length && /[\t\n\f\r ,]/u.test(value[index])) index += 1;
    if (index >= value.length) break;
    const start = index;
    const dataUrl = value.slice(index, index + 5).toLowerCase() === "data:";
    while (
      index < value.length &&
      !/[\t\n\f\r ]/u.test(value[index]) &&
      (dataUrl || value[index] !== ",")
    ) index += 1;
    urls.push(value.slice(start, index));
    if (urls.length > MAXIMUM_PACKAGE_ENTRIES) {
      throw new Error("package HTML srcset scan exceeds candidate limit");
    }
    while (index < value.length && value[index] !== ",") index += 1;
    if (index < value.length) index += 1;
  }
  return urls;
}

function resolveHtmlRuntimeUrl(base, value) {
  if (
    base === undefined ||
    /^(?:[A-Za-z][A-Za-z0-9+.-]*:|[/#?])/u.test(value)
  ) return value;
  const baseDirectory = base.endsWith("/") ? base : `${posix.dirname(base)}/`;
  return posix.join(baseDirectory, value);
}

function htmlRuntimeUrls(source) {
  const urls = [];
  const lowerSource = source.toLowerCase();
  let documentBase;
  let hasDocumentBase = false;
  let index = 0;
  let tokens = 0;
  while (index < source.length) {
    const opening = source.indexOf("<", index);
    if (opening === -1) break;
    if (source.startsWith("<!--", opening)) {
      const closing = source.indexOf("-->", opening + 4);
      index = closing === -1 ? source.length : closing + 3;
      continue;
    }
    index = opening + 1;
    if (source[index] === "/" || source[index] === "!" || source[index] === "?") {
      const closing = source.indexOf(">", index + 1);
      index = closing === -1 ? source.length : closing + 1;
      continue;
    }
    const tagStart = index;
    while (index < source.length && /[A-Za-z0-9:-]/u.test(source[index])) index += 1;
    const tagName = source.slice(tagStart, index).toLowerCase();
    while (index < source.length && source[index] !== ">") {
      index = skipHtmlWhitespace(source, index);
      if (source[index] === "/") {
        index += 1;
        continue;
      }
      if (source[index] === ">" || index >= source.length) break;
      const nameStart = index;
      while (
        index < source.length &&
        !/[\t\n\f\r =>/]/u.test(source[index])
      ) index += 1;
      if (index === nameStart) {
        index += 1;
        continue;
      }
      const name = source.slice(nameStart, index).toLowerCase();
      tokens += 1;
      if (tokens > MAXIMUM_PACKAGE_ENTRIES) {
        throw new Error("package HTML URL scan exceeds token limit");
      }
      index = skipHtmlWhitespace(source, index);
      if (source[index] !== "=") continue;
      index = skipHtmlWhitespace(source, index + 1);
      let value;
      if (source[index] === '"' || source[index] === "'") {
        const quote = source[index];
        const valueStart = index + 1;
        const closing = source.indexOf(quote, valueStart);
        if (closing === -1) {
          value = source.slice(valueStart);
          index = source.length;
        } else {
          value = source.slice(valueStart, closing);
          index = closing + 1;
        }
      } else {
        const valueStart = index;
        while (
          index < source.length &&
          !/[\t\n\f\r >]/u.test(source[index])
        ) index += 1;
        value = source.slice(valueStart, index);
      }
      const decoded = decodeHtmlRuntimeUrl(value);
      if (tagName === "base" && name === "href") {
        if (!hasDocumentBase) {
          hasDocumentBase = true;
          documentBase = decoded;
          urls.push(decoded);
        }
      } else if (name === "style") {
        for (const cssUrl of cssRuntimeUrls(decoded)) {
          urls.push(decodeCssRuntimeUrl(cssUrl));
        }
      } else if (HTML_RUNTIME_URL_ATTRIBUTES.get(tagName)?.has(name)) {
        const candidates = name === "srcset"
          ? srcsetRuntimeUrls(decoded)
          : [decoded];
        for (const candidate of candidates) {
          urls.push(resolveHtmlRuntimeUrl(documentBase, candidate));
        }
      }
    }
    if (source[index] === ">") index += 1;
    if (tagName === "style") {
      const closing = lowerSource.indexOf("</style", index);
      const contentEnd = closing === -1 ? source.length : closing;
      for (const cssUrl of cssRuntimeUrls(source.slice(index, contentEnd))) {
        urls.push(decodeCssRuntimeUrl(cssUrl));
      }
      if (closing === -1) {
        index = source.length;
      } else {
        const closingEnd = source.indexOf(">", closing + 7);
        index = closingEnd === -1 ? source.length : closingEnd + 1;
      }
    }
  }
  return urls;
}

function cssRuntimeUrls(source) {
  source = decodeCssSyntaxIdentifiers(cssWithoutComments(source));
  const urls = [];
  let index = 0;
  let tokens = 0;
  const skipString = (quote) => {
    index += 1;
    while (index < source.length) {
      if (source[index] === "\\") {
        index += 2;
      } else if (source[index] === quote) {
        index += 1;
        return;
      } else {
        index += 1;
      }
    }
  };
  while (index < source.length) {
    if (source.startsWith("/*", index)) {
      const closing = source.indexOf("*/", index + 2);
      index = closing === -1 ? source.length : closing + 2;
      continue;
    }
    if (
      source.slice(index, index + 7).toLowerCase() === "@import" &&
      !/[A-Za-z0-9_-]/u.test(source[index + 7] ?? "")
    ) {
      let cursor = skipHtmlWhitespace(source, index + 7);
      if (source[cursor] === '"' || source[cursor] === "'") {
        const quote = source[cursor];
        const valueStart = cursor + 1;
        cursor = valueStart;
        while (cursor < source.length && source[cursor] !== quote) {
          cursor += source[cursor] === "\\" ? 2 : 1;
        }
        urls.push(source.slice(valueStart, cursor));
        tokens += 1;
        if (tokens > MAXIMUM_PACKAGE_ENTRIES) {
          throw new Error("package CSS URL scan exceeds token limit");
        }
        index = cursor < source.length ? cursor + 1 : source.length;
        continue;
      }
    }
    if (source[index] === '"' || source[index] === "'") {
      skipString(source[index]);
      continue;
    }
    if (
      source.slice(index, index + 3).toLowerCase() !== "url" ||
      /[A-Za-z0-9_-]/u.test(source[index - 1] ?? "")
    ) {
      index += 1;
      continue;
    }
    let cursor = skipHtmlWhitespace(source, index + 3);
    if (source[cursor] !== "(") {
      index += 3;
      continue;
    }
    cursor = skipHtmlWhitespace(source, cursor + 1);
    const quote = source[cursor] === '"' || source[cursor] === "'"
      ? source[cursor]
      : undefined;
    const valueStart = quote === undefined ? cursor : cursor + 1;
    cursor = valueStart;
    while (cursor < source.length) {
      if (source[cursor] === "\\") {
        cursor += 2;
        continue;
      }
      if (
        (quote !== undefined && source[cursor] === quote) ||
        (quote === undefined && source[cursor] === ")")
      ) break;
      cursor += 1;
    }
    urls.push(source.slice(valueStart, cursor).trim());
    tokens += 1;
    if (tokens > MAXIMUM_PACKAGE_ENTRIES) {
      throw new Error("package CSS URL scan exceeds token limit");
    }
    const closing = source.indexOf(")", cursor);
    index = closing === -1 ? source.length : closing + 1;
  }
  return urls;
}

function decodeCssSyntaxIdentifiers(source) {
  const output = [];
  let index = 0;
  let plainStart = 0;
  while (index < source.length) {
    if (source[index] !== '"' && source[index] !== "'") {
      index += 1;
      continue;
    }
    output.push(decodeCssRuntimeUrl(source.slice(plainStart, index)));
    const quote = source[index];
    const stringStart = index;
    index += 1;
    while (index < source.length) {
      if (source[index] === "\\") {
        index += 2;
      } else if (source[index] === quote) {
        index += 1;
        break;
      } else {
        index += 1;
      }
    }
    output.push(source.slice(stringStart, index));
    plainStart = index;
  }
  output.push(decodeCssRuntimeUrl(source.slice(plainStart)));
  return output.join("");
}

function cssWithoutComments(source) {
  const output = [];
  let index = 0;
  let comments = 0;
  while (index < source.length) {
    if (source[index] === '"' || source[index] === "'") {
      const quote = source[index];
      output.push(quote);
      index += 1;
      while (index < source.length) {
        output.push(source[index]);
        if (source[index] === "\\" && index + 1 < source.length) {
          index += 1;
          output.push(source[index]);
        } else if (source[index] === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    if (!source.startsWith("/*", index)) {
      output.push(source[index]);
      index += 1;
      continue;
    }
    comments += 1;
    if (comments > MAXIMUM_PACKAGE_ENTRIES) {
      throw new Error("package CSS comment scan exceeds token limit");
    }
    const closing = source.indexOf("*/", index + 2);
    const end = closing === -1 ? source.length : closing + 2;
    for (; index < end; index += 1) {
      output.push(/[\n\r]/u.test(source[index]) ? source[index] : " ");
    }
  }
  return output.join("");
}

function decodeCssRuntimeUrl(value) {
  const withoutContinuations = value.replaceAll(
    /\\(?:\r\n|[\n\r\f])/gu,
    "",
  );
  return withoutContinuations.replaceAll(
    /\\(?:([0-9a-f]{1,6})(?:\r\n|[\t\n\f\r ])?|([^\n\r\f0-9a-f]))/giu,
    (_escape, hexadecimal, escaped) => {
      if (hexadecimal === undefined) return escaped ?? "";
      const codePoint = Number.parseInt(hexadecimal, 16);
      return codePoint >= 0 && codePoint <= 0x10_FFFF
        ? String.fromCodePoint(codePoint)
        : "\uFFFD";
    },
  );
}

function staticModuleSource(node) {
  if (
    node.type === "ImportDeclaration" ||
    node.type === "ExportAllDeclaration" ||
    node.type === "ExportNamedDeclaration"
  ) {
    return node.source;
  }
  return undefined;
}

function assertSealedParentRuntimeImport(path, specifier, sealedAsarPaths) {
  const target = posix.normalize(posix.join(posix.dirname(path), specifier));
  if (
    sealedAsarPaths === undefined ||
    target.startsWith("../") ||
    !sealedAsarPaths.has(target) ||
    !ALLOWED_ASAR_FILE.test(target)
  ) {
    throw new Error(
      `relative runtime import ${specifier} from ${path} does not resolve to a sealed file`,
    );
  }
}

function isImportMetaUrl(node) {
  return isMemberLike(node) &&
    memberPropertyName(node) === "url" &&
    node.object?.type === "MetaProperty" &&
    node.object.meta?.name === "import" &&
    node.object.property?.name === "meta";
}

function collectRuntimePathBindings(nodes, scopeBindings, parents) {
  const createRequireFactories = new Set();
  const fsFunctions = new Map();
  const fsNamespaces = new Set();
  const pathFunctions = new Map();
  const pathNamespaces = new Set();
  const constantValues = new Map();
  const runtimeLoaders = new Set();
  for (const node of nodes) {
    if (node.type !== "ImportDeclaration") continue;
    const source = node.source.value;
    const isFs = NODE_FS_SPECIFIERS.has(source);
    const isNodeModule = source === "module" || source === "node:module";
    const isPath = NODE_PATH_SPECIFIERS.has(source);
    if (!isFs && !isNodeModule && !isPath) continue;
    for (const specifier of node.specifiers) {
      if (specifier.importKind === "type" || specifier.importKind === "typeof") {
        continue;
      }
      const binding = resolveBinding(specifier.local, scopeBindings, parents);
      if (
        isNodeModule &&
        specifier.type === "ImportSpecifier" &&
        importedName(specifier.imported) === "createRequire"
      ) {
        createRequireFactories.add(binding);
        continue;
      }
      if (
        specifier.type === "ImportNamespaceSpecifier" ||
        specifier.type === "ImportDefaultSpecifier"
      ) {
        (isFs ? fsNamespaces : pathNamespaces).add(binding);
        continue;
      }
      if (specifier.type !== "ImportSpecifier") continue;
      const name = importedName(specifier.imported);
      if (isFs && name === "promises") fsNamespaces.add(binding);
      if (isFs && FS_PATH_ARGUMENT_INDEXES.has(name)) fsFunctions.set(binding, name);
      if (isPath && PATH_BUILD_FUNCTIONS.has(name)) pathFunctions.set(binding, name);
    }
  }
  for (const node of nodes) {
    if (node.type !== "VariableDeclarator") continue;
    const declaration = parents.get(node);
    if (
      declaration?.type === "VariableDeclaration" &&
      declaration.kind === "const" &&
      node.id.type === "Identifier" &&
      node.init !== null
    ) {
      constantValues.set(
        resolveBinding(node.id, scopeBindings, parents),
        node.init,
      );
    }
  }
  const moduleLoaders = {
    createRequireFactories,
    runtimeLoaders,
  };
  for (const node of nodes) {
    if (
      node.type !== "VariableDeclarator" ||
      node.id.type !== "Identifier" ||
      !isCreateRequireInvocation(
        node.init,
        moduleLoaders,
        constantValues,
        scopeBindings,
        parents,
      )
    ) continue;
    runtimeLoaders.add(resolveBinding(node.id, scopeBindings, parents));
  }
  for (const node of nodes) {
    if (node.type !== "VariableDeclarator" || node.id.type !== "Identifier") {
      continue;
    }
    const fsNamespace = runtimeNamespaceReference(
      node.init,
      fsNamespaces,
      NODE_FS_SPECIFIERS,
      constantValues,
      moduleLoaders,
      scopeBindings,
      parents,
    );
    const pathNamespace = runtimeNamespaceReference(
      node.init,
      pathNamespaces,
      NODE_PATH_SPECIFIERS,
      constantValues,
      moduleLoaders,
      scopeBindings,
      parents,
    );
    const binding = resolveBinding(node.id, scopeBindings, parents);
    if (fsNamespace === true) fsNamespaces.add(binding);
    if (pathNamespace === true) pathNamespaces.add(binding);
  }
  for (const node of nodes) {
    if (node.type !== "VariableDeclarator" || node.id.type !== "ObjectPattern") {
      continue;
    }
    const fsNamespace = runtimeNamespaceReference(
      node.init,
      fsNamespaces,
      NODE_FS_SPECIFIERS,
      constantValues,
      moduleLoaders,
      scopeBindings,
      parents,
    );
    const pathNamespace = runtimeNamespaceReference(
      node.init,
      pathNamespaces,
      NODE_PATH_SPECIFIERS,
      constantValues,
      moduleLoaders,
      scopeBindings,
      parents,
    );
    if (!fsNamespace && !pathNamespace) continue;
    let properties = 0;
    for (const property of node.id.properties) {
      properties += 1;
      if (properties > 64) {
        throw new Error("runtime path destructure exceeds property limit");
      }
      if (
        property.type !== "ObjectProperty"
      ) continue;
      const name = importedName(property.key);
      if (
        fsNamespace &&
        name === "promises" &&
        property.value.type === "Identifier"
      ) {
        fsNamespaces.add(
          resolveBinding(property.value, scopeBindings, parents),
        );
        continue;
      }
      if (
        fsNamespace &&
        name === "promises" &&
        property.value.type === "ObjectPattern"
      ) {
        for (const nested of property.value.properties) {
          properties += 1;
          if (properties > 64) {
            throw new Error("runtime path destructure exceeds property limit");
          }
          if (
            nested.type !== "ObjectProperty" ||
            nested.value.type !== "Identifier"
          ) continue;
          const nestedName = importedName(nested.key);
          if (FS_PATH_ARGUMENT_INDEXES.has(nestedName)) {
            fsFunctions.set(
              resolveBinding(nested.value, scopeBindings, parents),
              nestedName,
            );
          }
        }
        continue;
      }
      if (property.value.type !== "Identifier") continue;
      const binding = resolveBinding(property.value, scopeBindings, parents);
      if (fsNamespace && FS_PATH_ARGUMENT_INDEXES.has(name)) {
        fsFunctions.set(
          binding,
          fsNamespace === RUNTIME_PATH_ALIAS_BUDGET
            ? RUNTIME_PATH_ALIAS_BUDGET
            : name,
        );
      }
      if (pathNamespace && PATH_BUILD_FUNCTIONS.has(name)) {
        pathFunctions.set(
          binding,
          pathNamespace === RUNTIME_PATH_ALIAS_BUDGET
            ? RUNTIME_PATH_ALIAS_BUDGET
            : name,
        );
      }
    }
  }
  return {
    constantValues,
    fsFunctions,
    fsNamespaces,
    pathFunctions,
    pathNamespaces,
    moduleLoaders,
  };
}

const RUNTIME_PATH_ALIAS_BUDGET = Symbol("runtime-path-alias-budget");

function aliasedBindingInSet(
  identifier,
  targets,
  constantValues,
  scopeBindings,
  parents,
) {
  let current = identifier;
  const visited = new Set();
  for (let depth = 0; depth < 64; depth += 1) {
    const binding = resolveBinding(current, scopeBindings, parents);
    if (targets.has(binding)) return true;
    if (visited.has(binding)) return RUNTIME_PATH_ALIAS_BUDGET;
    visited.add(binding);
    const initializer = constantValues.get(binding);
    if (initializer?.type !== "Identifier") return false;
    current = initializer;
  }
  return RUNTIME_PATH_ALIAS_BUDGET;
}

function isCreateRequireInvocation(
  node,
  moduleLoaders,
  constantValues,
  scopeBindings,
  parents,
) {
  if (node?.type !== "CallExpression" || node.arguments.length !== 1) {
    return false;
  }
  const callee = unwrapSequenceTail(node.callee);
  const context = unwrapSequenceTail(node.arguments[0]);
  if (
    !isImportMetaUrl(context) &&
    !aliasedGlobalIdentifier(
      context,
      "__filename",
      constantValues,
      scopeBindings,
      parents,
    )
  ) {
    return false;
  }
  if (callee?.type === "Identifier") {
    return aliasedBindingInSet(
      callee,
      moduleLoaders.createRequireFactories,
      constantValues,
      scopeBindings,
      parents,
    ) === true;
  }
  return isMemberLike(callee) &&
    memberPropertyName(callee) === "createRequire" &&
    ["module", "node:module"].includes(runtimeLoadedModuleSpecifier(
      callee.object,
      moduleLoaders,
      constantValues,
      scopeBindings,
      parents,
    ));
}

function aliasedGlobalIdentifier(
  node,
  globalName,
  constantValues,
  scopeBindings,
  parents,
  state = { bindings: new Set(), remaining: 64 },
) {
  state.remaining -= 1;
  if (state.remaining < 0 || node?.type !== "Identifier") return false;
  const binding = resolveBinding(node, scopeBindings, parents);
  if (binding === `global:${globalName}`) return true;
  if (state.bindings.has(binding)) return false;
  const initializer = constantValues.get(binding);
  if (initializer === undefined) return false;
  state.bindings.add(binding);
  const result = aliasedGlobalIdentifier(
    initializer,
    globalName,
    constantValues,
    scopeBindings,
    parents,
    state,
  );
  state.bindings.delete(binding);
  return result;
}

function nodeLoaderObjectReference(
  node,
  constantValues,
  scopeBindings,
  parents,
  state = { bindings: new Set(), remaining: 64 },
) {
  state.remaining -= 1;
  if (state.remaining < 0) return false;
  const reference = unwrapSequenceTail(node);
  if (reference?.type === "Identifier") {
    if (aliasedGlobalIdentifier(
      reference,
      "module",
      constantValues,
      scopeBindings,
      parents,
    )) return true;
    const binding = resolveBinding(reference, scopeBindings, parents);
    if (state.bindings.has(binding)) return false;
    const initializer = constantValues.get(binding);
    if (initializer === undefined) return false;
    state.bindings.add(binding);
    const result = nodeLoaderObjectReference(
      initializer,
      constantValues,
      scopeBindings,
      parents,
      state,
    );
    state.bindings.delete(binding);
    return result;
  }
  return isMemberLike(reference) &&
    memberPropertyName(reference) === "mainModule" &&
    aliasedGlobalIdentifier(
      reference.object,
      "process",
      constantValues,
      scopeBindings,
      parents,
    );
}

function isTrustedNodeRequireCallee(
  callee,
  constantValues,
  scopeBindings,
  parents,
) {
  return isMemberLike(callee) &&
    memberPropertyName(callee) === "require" &&
    nodeLoaderObjectReference(
      callee.object,
      constantValues,
      scopeBindings,
      parents,
    );
}

function runtimeLoadedModuleSpecifier(
  node,
  moduleLoaders,
  constantValues,
  scopeBindings,
  parents,
  state = { bindings: new Set(), remaining: 64 },
) {
  state.remaining -= 1;
  if (state.remaining < 0) return undefined;
  let reference = unwrapSequenceTail(node);
  while (
    reference?.type === "AwaitExpression" ||
    reference?.type === "ParenthesizedExpression" ||
    reference?.type === "TSAsExpression" ||
    reference?.type === "TSNonNullExpression" ||
    reference?.type === "TSSatisfiesExpression"
  ) reference = reference.expression ?? reference.argument;
  if (reference?.type === "Identifier") {
    const binding = resolveBinding(reference, scopeBindings, parents);
    if (state.bindings.has(binding)) return undefined;
    const initializer = constantValues.get(binding);
    if (initializer === undefined) return undefined;
    state.bindings.add(binding);
    const result = runtimeLoadedModuleSpecifier(
      initializer,
      moduleLoaders,
      constantValues,
      scopeBindings,
      parents,
      state,
    );
    state.bindings.delete(binding);
    return result;
  }
  if (
    reference?.type === "ImportExpression" &&
    reference.source.type === "StringLiteral"
  ) return reference.source.value;
  if (reference?.type !== "CallExpression" || reference.arguments.length !== 1) {
    return undefined;
  }
  const callee = unwrapSequenceTail(reference.callee);
  const argument = reference.arguments[0];
  if (argument?.type !== "StringLiteral") return undefined;
  if (callee?.type === "Import") return argument.value;
  if (
    isMemberLike(callee) &&
    memberPropertyName(callee) === "getBuiltinModule" &&
    aliasedGlobalIdentifier(
      callee.object,
      "process",
      constantValues,
      scopeBindings,
      parents,
    )
  ) return argument.value;
  if (isTrustedNodeRequireCallee(
    callee,
    constantValues,
    scopeBindings,
    parents,
  )) return argument.value;
  if (isCreateRequireInvocation(
    callee,
    moduleLoaders,
    constantValues,
    scopeBindings,
    parents,
  )) return argument.value;
  if (callee?.type === "Identifier") {
    const globalRequire = aliasedGlobalIdentifier(
      callee,
      "require",
      constantValues,
      scopeBindings,
      parents,
    );
    const trustedLoader = aliasedBindingInSet(
      callee,
      moduleLoaders.runtimeLoaders,
      constantValues,
      scopeBindings,
      parents,
    );
    if (globalRequire || trustedLoader === true) return argument.value;
  }
  return undefined;
}

function runtimeNamespaceReference(
  node,
  namespaces,
  specifiers,
  constantValues,
  moduleLoaders,
  scopeBindings,
  parents,
  state = { bindings: new Set(), remaining: 64 },
) {
  state.remaining -= 1;
  if (state.remaining < 0) return RUNTIME_PATH_ALIAS_BUDGET;
  const reference = unwrapSequenceTail(node);
  const required = runtimeLoadedModuleSpecifier(
    reference,
    moduleLoaders,
    constantValues,
    scopeBindings,
    parents,
  );
  if (specifiers.has(required)) return true;
  if (reference?.type === "Identifier") {
    const binding = resolveBinding(reference, scopeBindings, parents);
    if (namespaces.has(binding)) return true;
    if (state.bindings.has(binding)) return RUNTIME_PATH_ALIAS_BUDGET;
    const initializer = constantValues.get(binding);
    if (initializer === undefined) return false;
    state.bindings.add(binding);
    const result = runtimeNamespaceReference(
      initializer,
      namespaces,
      specifiers,
      constantValues,
      moduleLoaders,
      scopeBindings,
      parents,
      state,
    );
    state.bindings.delete(binding);
    return result;
  }
  if (
    specifiers === NODE_FS_SPECIFIERS &&
    isMemberLike(reference) &&
    memberPropertyName(reference) === "promises"
  ) {
    return runtimeNamespaceReference(
      reference.object,
      namespaces,
      specifiers,
      constantValues,
      moduleLoaders,
      scopeBindings,
      parents,
      state,
    );
  }
  return false;
}

function namespaceMethodName(
  callee,
  namespaces,
  specifiers,
  constantValues,
  moduleLoaders,
  scopeBindings,
  parents,
) {
  if (!isMemberLike(callee)) return undefined;
  const name = memberPropertyName(callee);
  if (name === undefined) return undefined;
  const namespace = runtimeNamespaceReference(
    callee.object,
    namespaces,
    specifiers,
    constantValues,
    moduleLoaders,
    scopeBindings,
    parents,
  );
  return namespace === RUNTIME_PATH_ALIAS_BUDGET
    ? RUNTIME_PATH_ALIAS_BUDGET
    : namespace
      ? name
      : undefined;
}

function aliasedRuntimeFunctionName(
  identifier,
  functions,
  namespaces,
  specifiers,
  allowedFunctions,
  constantValues,
  moduleLoaders,
  scopeBindings,
  parents,
) {
  let current = identifier;
  const visited = new Set();
  for (let depth = 0; depth < 64; depth += 1) {
    const binding = resolveBinding(current, scopeBindings, parents);
    if (functions.has(binding)) return functions.get(binding);
    if (visited.has(binding)) return RUNTIME_PATH_ALIAS_BUDGET;
    visited.add(binding);
    const initializer = constantValues.get(binding);
    if (initializer?.type === "Identifier") {
      current = initializer;
      continue;
    }
    const member = namespaceMethodName(
      initializer,
      namespaces,
      specifiers,
      constantValues,
      moduleLoaders,
      scopeBindings,
      parents,
    );
    if (member === RUNTIME_PATH_ALIAS_BUDGET) return member;
    return allowedFunctions.has(member) ? member : undefined;
  }
  return RUNTIME_PATH_ALIAS_BUDGET;
}

function pathBuilderName(node, bindings, scopeBindings, parents) {
  if (node?.type !== "CallExpression") return undefined;
  const callee = unwrapSequenceTail(node.callee);
  if (callee?.type === "Identifier") {
    return aliasedRuntimeFunctionName(
      callee,
      bindings.pathFunctions,
      bindings.pathNamespaces,
      NODE_PATH_SPECIFIERS,
      PATH_BUILD_FUNCTIONS,
      bindings.constantValues,
      bindings.moduleLoaders,
      scopeBindings,
      parents,
    );
  }
  const name = namespaceMethodName(
    callee,
    bindings.pathNamespaces,
    NODE_PATH_SPECIFIERS,
    bindings.constantValues,
    bindings.moduleLoaders,
    scopeBindings,
    parents,
  );
  return name === RUNTIME_PATH_ALIAS_BUDGET
    ? name
    : PATH_BUILD_FUNCTIONS.has(name)
      ? name
      : undefined;
}

function runtimePathExpressionEscapes(
  node,
  bindings,
  scopeBindings,
  parents,
  state = { bindings: new Set(), remaining: 512 },
) {
  const value = staticRuntimePathValue(
    node,
    bindings,
    scopeBindings,
    parents,
    state,
  );
  return value.kind === "budget" ||
    value.kind === "explicit-parent" ||
    (value.kind === "value" && parentPathEscapes(value.value)) ||
    (value.kind === "alternatives" && value.values.some(parentPathEscapes));
}

function runtimeStringOptions(result) {
  if (result.kind === "value") return [result.value];
  if (result.kind === "alternatives") return result.values;
  return undefined;
}

function combineRuntimeStringResults(results, separator) {
  if (results.some((result) => result.kind === "budget")) return { kind: "budget" };
  if (results.some((result) => result.kind === "explicit-parent")) {
    return { kind: "explicit-parent" };
  }
  const options = results.map(runtimeStringOptions);
  if (options.some((value) => value === undefined)) return { kind: "unknown" };
  let combinations = [""];
  for (const choices of options) {
    const next = new Set();
    for (const prefix of combinations) {
      for (const choice of choices) {
        const value = prefix === "" ? choice : `${prefix}${separator}${choice}`;
        if (value.length > 4_096 || next.size >= 64) return { kind: "budget" };
        next.add(value);
      }
    }
    combinations = [...next];
  }
  return combinations.length === 1
    ? { kind: "value", value: combinations[0] }
    : { kind: "alternatives", values: combinations };
}

function staticRuntimePathValue(
  node,
  bindings,
  scopeBindings,
  parents,
  state,
) {
  state.remaining -= 1;
  if (state.remaining < 0) return { kind: "budget" };
  if (node === null || typeof node !== "object") return { kind: "unknown" };
  if (node.type === "StringLiteral") {
    return node.value.length > 4_096
      ? { kind: "budget" }
      : { kind: "value", value: node.value };
  }
  if (node.type === "TemplateLiteral") {
    const parts = [];
    for (let index = 0; index < node.quasis.length; index += 1) {
      const quasi = node.quasis[index]?.value?.cooked ?? node.quasis[index]?.value?.raw;
      if (typeof quasi !== "string") return { kind: "budget" };
      if (parentPathEscapes(quasi)) return { kind: "explicit-parent" };
      parts.push({ kind: "value", value: quasi });
      if (index < node.expressions.length) {
        parts.push(staticRuntimePathValue(
          node.expressions[index],
          bindings,
          scopeBindings,
          parents,
          state,
        ));
      }
    }
    return combineRuntimeStringResults(parts, "");
  }
  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TypeCastExpression" ||
    node.type === "ParenthesizedExpression"
  ) {
    return staticRuntimePathValue(
      node.expression,
      bindings,
      scopeBindings,
      parents,
      state,
    );
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const parts = [node.left, node.right].map((part) =>
      staticRuntimePathValue(
        part,
        bindings,
        scopeBindings,
        parents,
        state,
      ));
    return combineRuntimeStringResults(parts, "");
  }
  if (
    node.type === "ConditionalExpression" ||
    node.type === "LogicalExpression"
  ) {
    const alternatives = node.type === "ConditionalExpression"
      ? [node.consequent, node.alternate]
      : [node.left, node.right];
    const results = alternatives.map((alternative) =>
      staticRuntimePathValue(
        alternative,
        bindings,
        scopeBindings,
        parents,
        state,
      ));
    if (results.some((result) => result.kind === "budget")) return { kind: "budget" };
    if (results.some((result) => result.kind === "explicit-parent")) {
      return { kind: "explicit-parent" };
    }
    const values = new Set(results.flatMap((result) =>
      runtimeStringOptions(result) ?? []));
    if (values.size > 64) return { kind: "budget" };
    if (values.size === 0) return { kind: "unknown" };
    if (values.size === 1 && results.every((result) =>
      runtimeStringOptions(result) !== undefined)) {
      return { kind: "value", value: [...values][0] };
    }
    return { kind: "alternatives", values: [...values] };
  }
  const pathBuilder = pathBuilderName(node, bindings, scopeBindings, parents);
  if (pathBuilder === RUNTIME_PATH_ALIAS_BUDGET) return { kind: "budget" };
  if (pathBuilder !== undefined) {
    const parts = [];
    for (const argument of node.arguments) {
      if (argument?.type !== "SpreadElement") {
        parts.push(staticRuntimePathValue(
          argument,
          bindings,
          scopeBindings,
          parents,
          state,
        ));
        continue;
      }
      if (argument.argument.type !== "ArrayExpression") {
        parts.push({ kind: "unknown" });
        continue;
      }
      for (const element of argument.argument.elements) {
        if (element === null || element.type === "SpreadElement") {
          parts.push({ kind: "unknown" });
        } else {
          parts.push(staticRuntimePathValue(
            element,
            bindings,
            scopeBindings,
            parents,
            state,
          ));
        }
      }
    }
    if (parts.some((part) =>
      runtimeStringOptions(part)?.some(hasParentPathSegment))) {
      return { kind: "explicit-parent" };
    }
    return combineRuntimeStringResults(parts, "/");
  }
  if (node.type === "Identifier") {
    const binding = resolveBinding(node, scopeBindings, parents);
    const initializer = bindings.constantValues.get(binding);
    if (initializer === undefined) return { kind: "unknown" };
    if (state.bindings.has(binding)) return { kind: "budget" };
    state.bindings.add(binding);
    const result = staticRuntimePathValue(
      initializer,
      bindings,
      scopeBindings,
      parents,
      state,
    );
    state.bindings.delete(binding);
    return result;
  }
  return { kind: "unknown" };
}

function fsPathArgumentIndexes(name) {
  return FS_PATH_ARGUMENT_INDEXES.get(name) ?? [];
}

function fsRealpathNativeName(
  node,
  bindings,
  scopeBindings,
  parents,
) {
  const reference = unwrapSequenceTail(node);
  if (
    !isMemberLike(reference) ||
    memberPropertyName(reference) !== "native"
  ) return undefined;
  const realpathMember = unwrapSequenceTail(reference.object);
  if (!isMemberLike(realpathMember)) return undefined;
  const name = memberPropertyName(realpathMember);
  if (name !== "realpath" && name !== "realpathSync") return undefined;
  const namespace = runtimeNamespaceReference(
    realpathMember.object,
    bindings.fsNamespaces,
    NODE_FS_SPECIFIERS,
    bindings.constantValues,
    bindings.moduleLoaders,
    scopeBindings,
    parents,
  );
  return namespace === RUNTIME_PATH_ALIAS_BUDGET
    ? namespace
    : namespace
      ? name
      : undefined;
}

function aliasedFsRealpathNativeName(
  identifier,
  bindings,
  scopeBindings,
  parents,
) {
  let current = identifier;
  const visited = new Set();
  for (let depth = 0; depth < 64; depth += 1) {
    const binding = resolveBinding(current, scopeBindings, parents);
    if (visited.has(binding)) return RUNTIME_PATH_ALIAS_BUDGET;
    visited.add(binding);
    const initializer = bindings.constantValues.get(binding);
    if (initializer?.type === "Identifier") {
      current = initializer;
      continue;
    }
    return fsRealpathNativeName(
      initializer,
      bindings,
      scopeBindings,
      parents,
    );
  }
  return RUNTIME_PATH_ALIAS_BUDGET;
}

function fsPathCallName(node, bindings, scopeBindings, parents) {
  if (node.type !== "CallExpression") return undefined;
  const callee = unwrapSequenceTail(node.callee);
  if (callee?.type === "Identifier") {
    const direct = aliasedRuntimeFunctionName(
      callee,
      bindings.fsFunctions,
      bindings.fsNamespaces,
      NODE_FS_SPECIFIERS,
      FS_PATH_ARGUMENT_INDEXES,
      bindings.constantValues,
      bindings.moduleLoaders,
      scopeBindings,
      parents,
    );
    return direct ?? aliasedFsRealpathNativeName(
      callee,
      bindings,
      scopeBindings,
      parents,
    );
  }
  const native = fsRealpathNativeName(
    callee,
    bindings,
    scopeBindings,
    parents,
  );
  if (native !== undefined) return native;
  const name = namespaceMethodName(
    callee,
    bindings.fsNamespaces,
    NODE_FS_SPECIFIERS,
    bindings.constantValues,
    bindings.moduleLoaders,
    scopeBindings,
    parents,
  );
  return name === RUNTIME_PATH_ALIAS_BUDGET
    ? name
    : FS_PATH_ARGUMENT_INDEXES.has(name)
      ? name
      : undefined;
}

function dynamicImportArgument(node) {
  if (node.type === "ImportExpression") return node.source;
  if (
    node.type === "CallExpression" &&
    unwrapSequenceTail(node.callee)?.type === "Import"
  ) return node.arguments[0];
  return undefined;
}

function globalRequireArgument(node, scopeBindings, parents) {
  if (node.type !== "CallExpression") return undefined;
  const callee = unwrapSequenceTail(node.callee);
  return callee?.type === "Identifier" &&
      resolveBinding(callee, scopeBindings, parents) === "global:require"
    ? node.arguments[0]
    : undefined;
}

function newImportMetaUrlArgument(node, scopeBindings, parents) {
  if (node.type !== "NewExpression" || node.arguments.length !== 2) {
    return undefined;
  }
  const callee = unwrapSequenceTail(node.callee);
  const globalUrl = callee?.type === "Identifier" &&
    resolveBinding(callee, scopeBindings, parents) === "global:URL";
  const globalThisUrl = isMemberLike(callee) &&
    memberPropertyName(callee) === "URL" &&
    callee.object?.type === "Identifier" &&
    resolveBinding(callee.object, scopeBindings, parents) === "global:globalThis";
  return (globalUrl || globalThisUrl) &&
      isImportMetaUrl(node.arguments[1])
    ? node.arguments[0]
    : undefined;
}

function decodeRuntimeUrlPath(value) {
  if (typeof value !== "string" || value.length > 4_096) {
    return { kind: "budget" };
  }
  let decoded = value.replaceAll(/[\t\n\r]/gu, "");
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let next;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return { kind: "budget" };
    }
    if (next.length > 4_096) return { kind: "budget" };
    if (next === decoded) return { kind: "value", value: decoded };
    decoded = next;
  }
  return { kind: "budget" };
}

function runtimeUrlPathEscapes(value) {
  const decoded = decodeRuntimeUrlPath(value);
  return decoded.kind !== "value" || parentPathEscapes(decoded.value);
}

function assertNoUnsafeParentRuntimeReferences(
  path,
  source,
  sealedAsarPaths,
) {
  if (!PACKAGED_RUNTIME_PATH.test(path)) return;
  if (PARENT_RUNTIME_REFERENCE.test(path)) {
    throw new Error(`${path}: forbidden parent-directory runtime reference`);
  }
  const maximumBytes = /\.(?:c|m)?js$/iu.test(path) ? MAXIMUM_PACKAGE_JS_BYTES : MAXIMUM_EXTERNAL_TEXT_BYTES;
  if (Buffer.byteLength(source, "utf8") > maximumBytes) {
    throw new Error(`${path}: package runtime path scan exceeds byte limit`);
  }
  if (/\.html$/iu.test(path)) {
    if (htmlRuntimeUrls(source).some(runtimeUrlPathEscapes)) {
      throw new Error(`${path}: forbidden parent-directory runtime reference`);
    }
    return;
  }
  if (/\.css$/iu.test(path)) {
    if (cssRuntimeUrls(source).some((value) =>
      runtimeUrlPathEscapes(decodeCssRuntimeUrl(value)))) {
      throw new Error(`${path}: forbidden parent-directory runtime reference`);
    }
    return;
  }
  if (!/\.(?:c|m)?(?:j|t)sx?$/iu.test(path)) {
    if (PARENT_RUNTIME_REFERENCE.test(source)) {
      throw new Error(`${path}: forbidden parent-directory runtime reference`);
    }
    return;
  }
  let parsed;
  try {
    parsed = parseJavaScript(source, {
      attachComment: false,
      plugins: [
        ...(/\.(?:c|m)?tsx?$/iu.test(path) ? ["typescript"] : []),
        ...(/\.[jt]sx$/iu.test(path) ? ["jsx"] : []),
      ],
      sourceType: "unambiguous",
    });
  } catch (error) {
    if (PARENT_RUNTIME_REFERENCE.test(source)) {
      throw new Error(`${path}: forbidden parent-directory runtime reference`);
    }
    throw error;
  }
  const nodes = [];
  const parents = new WeakMap();
  const pending = [parsed.program];
  while (pending.length > 0) {
    const node = pending.pop();
    nodes.push(node);
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const entry of child) {
          if (entry?.type !== undefined) {
            parents.set(entry, node);
            pending.push(entry);
          }
        }
      } else if (child?.type !== undefined) {
        parents.set(child, node);
        pending.push(child);
      }
    }
  }
  const scopeBindings = buildScopeBindings(nodes, parents);
  const bindings = collectRuntimePathBindings(nodes, scopeBindings, parents);
  for (const node of nodes) {
    const moduleSource = staticModuleSource(node);
    if (
      moduleSource?.type === "StringLiteral" &&
      parentPathEscapes(moduleSource.value)
    ) {
      assertSealedParentRuntimeImport(
        path,
        moduleSource.value,
        sealedAsarPaths,
      );
    }
    const dynamicImport = dynamicImportArgument(node);
    if (
      dynamicImport !== undefined &&
      runtimePathExpressionEscapes(
        dynamicImport,
        bindings,
        scopeBindings,
        parents,
      )
    ) {
      throw new Error(`${path}: forbidden parent-directory runtime reference`);
    }
    const requireArgument = globalRequireArgument(node, scopeBindings, parents);
    if (
      requireArgument !== undefined &&
      runtimePathExpressionEscapes(
        requireArgument,
        bindings,
        scopeBindings,
        parents,
      )
    ) {
      throw new Error(`${path}: forbidden parent-directory runtime reference`);
    }
    const urlArgument = newImportMetaUrlArgument(node, scopeBindings, parents);
    if (urlArgument !== undefined) {
      const rawUrlValue = staticRuntimePathValue(
        urlArgument,
        bindings,
        scopeBindings,
        parents,
        { bindings: new Set(), remaining: 512 },
      );
      if (
        rawUrlValue.kind === "budget" ||
        rawUrlValue.kind === "explicit-parent"
      ) {
        throw new Error(`${path}: forbidden parent-directory runtime reference`);
      }
      const urlOptions = runtimeStringOptions(rawUrlValue);
      if (urlOptions !== undefined) {
        for (const option of urlOptions) {
          const decoded = decodeRuntimeUrlPath(option);
          if (decoded.kind !== "value") {
            throw new Error(`${path}: forbidden parent-directory runtime reference`);
          }
          if (parentPathEscapes(decoded.value)) {
            assertSealedParentRuntimeImport(path, decoded.value, sealedAsarPaths);
          }
        }
      } else if (
        runtimePathExpressionEscapes(
          urlArgument,
          bindings,
          scopeBindings,
          parents,
        )
      ) {
        throw new Error(`${path}: forbidden parent-directory runtime reference`);
      }
    }
    const fsName = fsPathCallName(node, bindings, scopeBindings, parents);
    if (fsName === RUNTIME_PATH_ALIAS_BUDGET) {
      throw new Error(`${path}: runtime path alias scan exceeds depth limit`);
    }
    if (
      fsName !== undefined &&
      fsPathArgumentIndexes(fsName).some((index) => {
        const argument = node.arguments[index];
        return argument?.type === "SpreadElement" ||
          runtimePathExpressionEscapes(
            argument,
            bindings,
            scopeBindings,
            parents,
          );
      })
    ) {
      throw new Error(`${path}: forbidden parent-directory runtime reference`);
    }
  }
}

function pythonProcessAstChildren(node) {
  const children = [];
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) {
        if (child !== null && typeof child === "object" &&
            typeof child.type === "string") {
          children.push(child);
        }
      }
    } else if (value !== null && typeof value === "object" &&
        typeof value.type === "string") {
      children.push(value);
    }
  }
  return children;
}

function createPythonProcessScope(parent, functionScope = false) {
  const scope = {
    bindings: new Map(),
    functionScope,
    parent,
  };
  return scope;
}

function pythonProcessVarScope(scope) {
  let current = scope;
  while (current.parent !== null && !current.functionScope) {
    current = current.parent;
  }
  return current;
}

function registerPythonProcessBinding(scope, name, binding) {
  const existing = scope.bindings.get(name);
  if (existing === undefined) {
    scope.bindings.set(name, {
      ...binding,
      ambiguous: false,
      written: false,
      writeOverflow: false,
      writes: [],
    });
  } else {
    existing.ambiguous = true;
  }
}

function pythonProcessPropertyName(node, computed) {
  if (node?.type === "Identifier" && computed !== true) return node.name;
  if (node?.type === "StringLiteral") return node.value;
  return undefined;
}

function registerPythonProcessPattern(
  pattern,
  source,
  sourceScope,
  targetScope,
  declarationKind,
  projection = [],
) {
  if (pattern?.type === "Identifier") {
    registerPythonProcessBinding(targetScope, pattern.name, {
      declarationKind,
      direct: undefined,
      projection,
      source,
      sourceScope,
    });
    return;
  }
  if (pattern?.type === "AssignmentPattern") {
    registerPythonProcessPattern(
      pattern.left,
      source,
      sourceScope,
      targetScope,
      declarationKind,
      projection,
    );
    return;
  }
  if (pattern?.type !== "ObjectPattern") {
    for (const identifier of pythonProcessPatternIdentifiers(pattern)) {
      registerPythonProcessBinding(targetScope, identifier.name, {
        declarationKind,
        direct: undefined,
        projection: [],
        source: undefined,
        sourceScope,
      });
    }
    return;
  }
  for (const property of pattern.properties) {
    if (property.type !== "ObjectProperty") {
      for (const identifier of pythonProcessPatternIdentifiers(property.argument)) {
        registerPythonProcessBinding(targetScope, identifier.name, {
          declarationKind,
          direct: undefined,
          projection: [],
          source: undefined,
          sourceScope,
        });
      }
      continue;
    }
    const key = pythonProcessPropertyName(property.key, property.computed);
    registerPythonProcessPattern(
      property.value,
      key === undefined ? undefined : source,
      sourceScope,
      targetScope,
      declarationKind,
      key === undefined ? [] : [...projection, key],
    );
  }
}

function pythonProcessPatternIdentifiers(pattern) {
  const identifiers = [];
  const pending = pattern === undefined ? [] : [pattern];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current?.type === "Identifier") {
      identifiers.push(current);
    } else if (current?.type === "RestElement") {
      pending.push(current.argument);
    } else if (current?.type === "AssignmentPattern") {
      pending.push(current.left);
    } else if (current?.type === "ObjectPattern") {
      for (const property of current.properties) {
        pending.push(property.type === "RestElement" ? property.argument : property.value);
      }
    } else if (current?.type === "ArrayPattern") {
      for (const element of current.elements) {
        if (element !== null) pending.push(element);
      }
    }
  }
  return identifiers;
}

function buildPythonProcessScanGraph(program) {
  const rootScope = createPythonProcessScope(null, true);
  const scopeByNode = new WeakMap();
  const nodes = [];
  const pending = [{ node: program, scope: rootScope }];
  while (pending.length > 0) {
    const { node, scope } = pending.pop();
    nodes.push(node);
    if (nodes.length > MAXIMUM_PYTHON_PROCESS_AST_NODES) {
      throw new Error("package Python process scan exceeds AST node limit");
    }
    scopeByNode.set(node, scope);

    let childScope = scope;
    if ([
      "ArrowFunctionExpression",
      "FunctionDeclaration",
      "FunctionExpression",
      "ObjectMethod",
      "ClassMethod",
      "ClassPrivateMethod",
    ].includes(node.type)) {
      if (node.type === "FunctionDeclaration" && node.id !== null) {
        registerPythonProcessBinding(scope, node.id.name, {
          declarationKind: "function",
          direct: undefined,
          projection: [],
          source: undefined,
          sourceScope: scope,
        });
      }
      childScope = createPythonProcessScope(scope, true);
      if (node.type === "FunctionExpression" && node.id !== null) {
        registerPythonProcessBinding(childScope, node.id.name, {
          declarationKind: "function",
          direct: undefined,
          projection: [],
          source: undefined,
          sourceScope: childScope,
        });
      }
      for (const parameter of node.params) {
        registerPythonProcessPattern(
          parameter,
          undefined,
          childScope,
          childScope,
          "parameter",
        );
      }
    } else if (node.type === "BlockStatement" ||
        node.type === "CatchClause" ||
        node.type === "ForStatement" ||
        node.type === "ForInStatement" ||
        node.type === "ForOfStatement" ||
        node.type === "SwitchStatement") {
      childScope = createPythonProcessScope(scope, false);
      if (node.type === "CatchClause" && node.param !== null) {
        registerPythonProcessPattern(
          node.param,
          undefined,
          childScope,
          childScope,
          "parameter",
        );
      }
    }

    if (node.type === "ImportDeclaration") {
      const childProcessModule = PYTHON_PROCESS_MODULES.has(node.source.value);
      for (const specifier of node.specifiers) {
        let direct;
        if (childProcessModule) {
          if (specifier.type === "ImportDefaultSpecifier" ||
              specifier.type === "ImportNamespaceSpecifier") {
            direct = { kind: "namespace" };
          } else {
            const imported = specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
            if (PYTHON_PROCESS_METHODS.has(imported)) {
              direct = { kind: "method", name: imported };
            }
          }
        }
        registerPythonProcessBinding(scope, specifier.local.name, {
          declarationKind: "import",
          direct,
          projection: [],
          source: undefined,
          sourceScope: scope,
        });
      }
    } else if (node.type === "VariableDeclaration") {
      const targetScope = node.kind === "var" ? pythonProcessVarScope(scope) : scope;
      for (const declaration of node.declarations) {
        registerPythonProcessPattern(
          declaration.id,
          declaration.init ?? undefined,
          scope,
          targetScope,
          node.kind,
        );
      }
    } else if (node.type === "ClassDeclaration" && node.id !== null) {
      registerPythonProcessBinding(scope, node.id.name, {
        declarationKind: "class",
        direct: undefined,
        projection: [],
        source: undefined,
        sourceScope: scope,
      });
    }

    for (const child of pythonProcessAstChildren(node)) {
      pending.push({ node: child, scope: childScope });
    }
  }

  for (const node of nodes) {
    if (node.type === "AssignmentExpression") {
      markPythonProcessPatternWritten(
        node.left,
        scopeByNode.get(node),
        node.right,
      );
    } else if (node.type === "UpdateExpression") {
      markPythonProcessPatternWritten(node.argument, scopeByNode.get(node));
    }
  }
  return { nodes, scopeByNode };
}

function resolvePythonProcessBinding(scope, name) {
  let current = scope;
  while (current !== null) {
    const binding = current.bindings.get(name);
    if (binding !== undefined) return binding;
    current = current.parent;
  }
  return undefined;
}

function markPythonProcessPatternWritten(pattern, scope, source) {
  for (const identifier of pythonProcessPatternIdentifiers(pattern)) {
    const binding = resolvePythonProcessBinding(scope, identifier.name);
    if (binding === undefined) continue;
    binding.written = true;
    if (source === undefined) continue;
    if (binding.writes.length >= MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS) {
      binding.writeOverflow = true;
    } else {
      binding.writes.push({ source, sourceScope: scope });
    }
  }
}

function unwrapPythonProcessExpression(node) {
  let current = node;
  for (let depth = 0; depth < MAXIMUM_PYTHON_PROCESS_ALIAS_DEPTH; depth += 1) {
    if ([
      "ParenthesizedExpression",
      "TSAsExpression",
      "TSInstantiationExpression",
      "TSNonNullExpression",
      "TSSatisfiesExpression",
      "TSTypeAssertion",
    ].includes(current?.type)) {
      current = current.expression;
    } else {
      return current;
    }
  }
  return undefined;
}

function pythonProcessIdentityOptions(identity) {
  if (identity?.kind === "union") return identity.identities;
  return identity === undefined ? [] : [identity];
}

function mergePythonProcessIdentities(identities) {
  const merged = new Map();
  for (const identity of identities) {
    if (identity?.kind === "budget") return identity;
    for (const option of pythonProcessIdentityOptions(identity)) {
      const key = option.kind === "namespace"
        ? "namespace"
        : `${option.kind}:${option.name}:${option.adapter ?? ""}`;
      merged.set(key, option);
      if (merged.size > MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS) {
        return { kind: "budget" };
      }
    }
  }
  const options = [...merged.values()];
  return options.length === 0
    ? undefined
    : options.length === 1
      ? options[0]
      : { identities: options, kind: "union" };
}

function projectPythonProcessIdentity(identity, property) {
  return mergePythonProcessIdentities(
    pythonProcessIdentityOptions(identity).map((option) => {
      if (option.kind === "namespace" && PYTHON_PROCESS_METHODS.has(property)) {
        return { kind: "method", name: property };
      }
      if (option.kind === "method" && (property === "call" || property === "apply")) {
        return { adapter: property, kind: "adapter", name: option.name };
      }
      return undefined;
    }),
  );
}

function projectPythonProcessIdentityPath(identity, projection) {
  let projected = identity;
  for (const property of projection) {
    if (projected?.kind === "budget") return projected;
    projected = projectPythonProcessIdentity(projected, property);
  }
  return projected;
}

function pythonProcessBindingIdentity(binding, state) {
  if (binding === undefined || binding.ambiguous) return undefined;
  if (binding.writeOverflow || state.remaining <= 0) return { kind: "budget" };
  if (binding.source === undefined && binding.writes.length === 0) {
    return binding.direct;
  }
  if (state.bindings.has(binding)) return binding.direct;
  state.remaining -= 1;
  state.bindings.add(binding);
  const identity = mergePythonProcessIdentities([
    binding.direct,
    ...(binding.source === undefined
      ? []
      : [projectPythonProcessIdentityPath(
        pythonProcessIdentity(binding.source, binding.sourceScope, state),
        binding.projection,
      )]),
    ...binding.writes.map((entry) =>
      pythonProcessIdentity(entry.source, entry.sourceScope, state)),
  ]);
  state.bindings.delete(binding);
  return identity;
}

function pythonProcessIdentity(rawNode, scope, state) {
  const node = unwrapPythonProcessExpression(rawNode);
  if (node === undefined || state.remaining <= 0) return { kind: "budget" };
  state.remaining -= 1;
  if (node.type === "Identifier") {
    return pythonProcessBindingIdentity(
      resolvePythonProcessBinding(scope, node.name),
      state,
    );
  }
  if (node.type === "SequenceExpression") {
    return pythonProcessIdentity(node.expressions.at(-1), scope, state);
  }
  if (node.type === "ConditionalExpression" || node.type === "LogicalExpression") {
    const branches = node.type === "ConditionalExpression"
      ? [node.consequent, node.alternate]
      : [node.left, node.right];
    return mergePythonProcessIdentities(branches.map((branch) =>
      pythonProcessIdentity(branch, scope, state)));
  }
  if (node.type === "CallExpression" || node.type === "OptionalCallExpression") {
    const callee = unwrapPythonProcessExpression(node.callee);
    if (callee?.type === "Identifier" && callee.name === "require" &&
        resolvePythonProcessBinding(scope, "require") === undefined &&
        node.arguments.length === 1 &&
        node.arguments[0]?.type === "StringLiteral" &&
        PYTHON_PROCESS_MODULES.has(node.arguments[0].value)) {
      return { kind: "namespace" };
    }
    return undefined;
  }
  if (node.type !== "MemberExpression" && node.type !== "OptionalMemberExpression") {
    return undefined;
  }
  const property = pythonProcessPropertyName(node.property, node.computed);
  if (property === undefined ||
      (!PYTHON_PROCESS_METHODS.has(property) &&
        property !== "call" && property !== "apply")) {
    return undefined;
  }
  const objectIdentity = pythonProcessIdentity(node.object, scope, state);
  return objectIdentity?.kind === "budget"
    ? objectIdentity
    : projectPythonProcessIdentity(objectIdentity, property);
}

function pythonProcessUnknownStaticResult(sample = "") {
  return {
    budget: false,
    complete: false,
    samples: new Set([sample]),
  };
}

function combinePythonProcessStaticResults(left, right) {
  if (left.budget || right.budget) {
    return { budget: true, complete: false, samples: new Set() };
  }
  const samples = new Set();
  for (const leftValue of left.samples) {
    for (const rightValue of right.samples) {
      const combined = leftValue + rightValue;
      if (combined.length > MAXIMUM_PYTHON_PROCESS_STATIC_LENGTH ||
          samples.size >= MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS) {
        return { budget: true, complete: false, samples: new Set() };
      }
      samples.add(combined);
    }
  }
  return {
    budget: false,
    complete: left.complete && right.complete,
    samples,
  };
}

function unionPythonProcessStaticResults(results) {
  const samples = new Set();
  let complete = true;
  for (const result of results) {
    if (result.budget) {
      return { budget: true, complete: false, samples: new Set() };
    }
    complete &&= result.complete;
    for (const sample of result.samples) {
      if (samples.size >= MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS) {
        return { budget: true, complete: false, samples: new Set() };
      }
      samples.add(sample);
    }
  }
  return { budget: false, complete, samples };
}

function pythonProcessStaticStrings(rawNode, scope, state) {
  const node = unwrapPythonProcessExpression(rawNode);
  if (node === undefined || state.remaining <= 0) {
    return { budget: true, complete: false, samples: new Set() };
  }
  state.remaining -= 1;
  if (node.type === "StringLiteral") {
    return {
      budget: node.value.length > MAXIMUM_PYTHON_PROCESS_STATIC_LENGTH,
      complete: true,
      samples: new Set([node.value]),
    };
  }
  if (node.type === "NumericLiteral" || node.type === "BooleanLiteral") {
    return { budget: false, complete: true, samples: new Set([String(node.value)]) };
  }
  if (node.type === "Identifier") {
    const binding = resolvePythonProcessBinding(scope, node.name);
    if (binding === undefined || binding.ambiguous || state.bindings.has(binding)) {
      return pythonProcessUnknownStaticResult();
    }
    if (binding.writeOverflow) {
      return { budget: true, complete: false, samples: new Set() };
    }
    const sources = [
      ...(binding.source === undefined
        ? []
        : [{ source: binding.source, sourceScope: binding.sourceScope }]),
      ...binding.writes,
    ];
    if (sources.length === 0) return pythonProcessUnknownStaticResult();
    state.bindings.add(binding);
    const result = unionPythonProcessStaticResults([
      ...sources.map((entry) =>
        pythonProcessStaticStrings(entry.source, entry.sourceScope, state)),
      ...(binding.written ? [pythonProcessUnknownStaticResult()] : []),
    ]);
    state.bindings.delete(binding);
    return result;
  }
  if (node.type === "TemplateLiteral") {
    let result = { budget: false, complete: true, samples: new Set([""]) };
    for (let index = 0; index < node.quasis.length; index += 1) {
      const cooked = node.quasis[index]?.value?.cooked;
      if (typeof cooked !== "string") return pythonProcessUnknownStaticResult();
      result = combinePythonProcessStaticResults(result, {
        budget: false,
        complete: true,
        samples: new Set([cooked]),
      });
      if (index < node.expressions.length) {
        result = combinePythonProcessStaticResults(
          result,
          pythonProcessStaticStrings(node.expressions[index], scope, state),
        );
      }
    }
    return result;
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    return combinePythonProcessStaticResults(
      pythonProcessStaticStrings(node.left, scope, state),
      pythonProcessStaticStrings(node.right, scope, state),
    );
  }
  if (node.type === "ConditionalExpression") {
    return unionPythonProcessStaticResults([
      pythonProcessStaticStrings(node.consequent, scope, state),
      pythonProcessStaticStrings(node.alternate, scope, state),
    ]);
  }
  if (node.type === "LogicalExpression") {
    return unionPythonProcessStaticResults([
      pythonProcessStaticStrings(node.left, scope, state),
      pythonProcessStaticStrings(node.right, scope, state),
    ]);
  }
  if (node.type === "SequenceExpression") {
    return pythonProcessStaticStrings(node.expressions.at(-1), scope, state);
  }
  return pythonProcessUnknownStaticResult();
}

function pythonProcessStaticArrays(rawNode, scope, state) {
  const node = unwrapPythonProcessExpression(rawNode);
  if (node === undefined || state.remaining <= 0) {
    return { arrays: [], budget: true, complete: false };
  }
  state.remaining -= 1;
  if (node.type === "Identifier") {
    const binding = resolvePythonProcessBinding(scope, node.name);
    if (binding === undefined || binding.ambiguous || state.bindings.has(binding)) {
      return { arrays: [], budget: false, complete: false };
    }
    if (binding.writeOverflow) {
      return { arrays: [], budget: true, complete: false };
    }
    const sources = [
      ...(binding.source === undefined
        ? []
        : [{ source: binding.source, sourceScope: binding.sourceScope }]),
      ...binding.writes,
    ];
    if (sources.length === 0) {
      return { arrays: [], budget: false, complete: false };
    }
    state.bindings.add(binding);
    const results = sources.map((entry) =>
      pythonProcessStaticArrays(entry.source, entry.sourceScope, state));
    state.bindings.delete(binding);
    const arrays = results.flatMap((result) => result.arrays);
    return {
      arrays,
      budget: results.some((result) => result.budget) ||
        arrays.length > MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS,
      complete: !binding.written && results.every((result) => result.complete),
    };
  }
  if (node.type === "ConditionalExpression" || node.type === "LogicalExpression") {
    const branches = node.type === "ConditionalExpression"
      ? [node.consequent, node.alternate]
      : [node.left, node.right];
    const results = branches.map((branch) =>
      pythonProcessStaticArrays(branch, scope, state));
    const arrays = results.flatMap((result) => result.arrays);
    return {
      arrays,
      budget: results.some((result) => result.budget) ||
        arrays.length > MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS,
      complete: results.every((result) => result.complete),
    };
  }
  if (node.type !== "ArrayExpression") {
    return { arrays: [], budget: false, complete: false };
  }
  let arrays = [[]];
  let complete = true;
  for (const element of node.elements) {
    if (element === null) {
      complete = false;
      continue;
    }
    if (element.type !== "SpreadElement") {
      if (arrays.some((array) =>
        array.length >= MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS)) {
        return { arrays: [], budget: true, complete: false };
      }
      for (const array of arrays) array.push({ expression: element, scope });
      continue;
    }
    const spread = pythonProcessStaticArrays(element.argument, scope, state);
    if (spread.budget) return { arrays: [], budget: true, complete: false };
    if (spread.arrays.length === 0) {
      complete = false;
      continue;
    }
    const expanded = [];
    for (const array of arrays) {
      for (const spreadArray of spread.arrays) {
        if (expanded.length >= MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS) {
          return { arrays: [], budget: true, complete: false };
        }
        expanded.push([...array, ...spreadArray]);
      }
    }
    arrays = expanded;
    complete &&= spread.complete;
  }
  return { arrays, budget: false, complete };
}

function normalizedPythonExecutable(value) {
  const trimmed = value.trim().replace(/^["']|["']$/gu, "");
  const leaf = trimmed.split(/[\\/]/u).at(-1)?.toLowerCase() ?? "";
  return /^(?:pythonw?(?:\d+(?:\.\d+)*)?(?:\.exe)?|py(?:\.exe)?)$/iu.test(leaf);
}

function pythonCommandTokens(command) {
  const tokens = [];
  const pattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|([^\s]+)/gu;
  for (const match of command.matchAll(pattern)) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
    if (tokens.length > MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS) return undefined;
  }
  return tokens;
}

function pythonShellCommandArgumentIndex(tokens, executableIndex) {
  const leaf = tokens[executableIndex]
    ?.split(/[\\/]/u)
    .at(-1)
    ?.toLowerCase()
    .replace(/\.exe$/u, "");
  if (["sh", "bash", "dash", "ksh", "zsh"].includes(leaf)) {
    const optionIndex = tokens.findIndex((token, index) =>
      index > executableIndex && /^-[A-Za-z]*c[A-Za-z]*$/u.test(token));
    return optionIndex === -1 ? undefined : optionIndex + 1;
  }
  if (leaf === "cmd") {
    const optionIndex = tokens.findIndex((token, index) =>
      index > executableIndex && /^\/[ck]$/iu.test(token));
    return optionIndex === -1 ? undefined : optionIndex + 1;
  }
  if (leaf === "powershell" || leaf === "pwsh") {
    const optionIndex = tokens.findIndex((token, index) =>
      index > executableIndex && /^-(?:c|command)$/iu.test(token));
    return optionIndex === -1 ? undefined : optionIndex + 1;
  }
  return undefined;
}

function pythonProcessWrapperExecutable(value) {
  const leaf = value
    .trim()
    .replace(/^["']|["']$/gu, "")
    .split(/[\\/]/u)
    .at(-1)
    ?.toLowerCase()
    .replace(/\.exe$/u, "");
  return [
    "bash",
    "cmd",
    "command",
    "dash",
    "env",
    "ksh",
    "powershell",
    "pwsh",
    "sh",
    "zsh",
  ].includes(leaf);
}

function pythonCommandSegmentInvokesPython(segment, depth = 0) {
  if (depth > MAXIMUM_PYTHON_PROCESS_ALIAS_DEPTH) return true;
  const tokens = pythonCommandTokens(segment.trim());
  if (tokens === undefined) return true;
  let index = 0;
  while (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index] ?? "")) index += 1;
  while (index < tokens.length) {
    const executable = tokens[index];
    const leaf = executable.split(/[\\/]/u).at(-1)?.toLowerCase();
    if (leaf === "env" || leaf === "command") {
      index += 1;
      while (tokens[index]?.startsWith("-") ||
          /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index] ?? "")) {
        index += 1;
      }
      continue;
    }
    if (normalizedPythonExecutable(executable)) return true;
    const shellCommandIndex = pythonShellCommandArgumentIndex(tokens, index);
    return shellCommandIndex === undefined || shellCommandIndex >= tokens.length
      ? false
      : pythonCommandInvokesPython(
        tokens.slice(shellCommandIndex).join(" "),
        depth + 1,
      );
  }
  return false;
}

function pythonCommandInvokesPython(command, depth = 0) {
  if (command.length > MAXIMUM_PYTHON_PROCESS_STATIC_LENGTH) return true;
  const segments = command.split(/[;&|\n]+/u);
  if (segments.length > MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS) return true;
  return segments.some((segment) =>
    pythonCommandSegmentInvokesPython(segment, depth));
}

function pythonStaticResultInvokes(result, commandMode) {
  if (result.budget) return true;
  return [...result.samples].some((sample) =>
    commandMode
      ? pythonCommandInvokesPython(sample)
      : normalizedPythonExecutable(sample));
}

function pythonProcessArgumentContext(argument, fallbackScope) {
  return argument?.expression?.type !== undefined && argument.scope !== undefined
    ? argument
    : { expression: argument, scope: fallbackScope };
}

function pythonProcessStaticCommandLines(executable, array, fallbackScope) {
  let commandLines = [executable];
  for (const argument of array) {
    const context = pythonProcessArgumentContext(argument, fallbackScope);
    if (context.expression.type === "SpreadElement") continue;
    const result = pythonProcessStaticStrings(
      context.expression,
      context.scope,
      { bindings: new Set(), remaining: 512 },
    );
    if (result.budget) return { budget: true, commandLines: [] };
    const next = [];
    for (const commandLine of commandLines) {
      for (const sample of result.samples) {
        if (next.length >= MAXIMUM_PYTHON_PROCESS_STATIC_OPTIONS) {
          return { budget: true, commandLines: [] };
        }
        next.push(`${commandLine} ${sample}`);
      }
    }
    commandLines = next;
  }
  return { budget: false, commandLines };
}

function pythonProcessArgumentsInvokePython(method, arguments_, scope) {
  const executableContext = pythonProcessArgumentContext(arguments_[0], scope);
  const executable = executableContext.expression;
  if (executable === undefined || executable.type === "SpreadElement") return false;
  const executableResult = pythonProcessStaticStrings(executable, executableContext.scope, {
    bindings: new Set(),
    remaining: 512,
  });
  if (pythonStaticResultInvokes(
    executableResult,
    PYTHON_PROCESS_COMMAND_METHODS.has(method),
  )) return true;
  if (PYTHON_PROCESS_COMMAND_METHODS.has(method)) return false;

  const wrappers = [...executableResult.samples].filter(
    pythonProcessWrapperExecutable,
  );
  if (wrappers.length === 0) return false;

  const processArgumentsContext = pythonProcessArgumentContext(arguments_[1], scope);
  const processArguments = processArgumentsContext.expression;
  if (processArguments === undefined || processArguments.type === "SpreadElement") {
    return false;
  }
  const arrays = pythonProcessStaticArrays(processArguments, processArgumentsContext.scope, {
    bindings: new Set(),
    remaining: 512,
  });
  if (arrays.budget) return true;
  for (const array of arrays.arrays) {
    for (const wrapper of wrappers) {
      const commands = pythonProcessStaticCommandLines(wrapper, array, scope);
      if (commands.budget ||
          commands.commandLines.some((command) =>
            pythonCommandSegmentInvokesPython(command))) {
        return true;
      }
    }
  }
  return false;
}

function assertNoPythonProcessInvocation(path, source) {
  if (!/\.(?:c|m)?js$/iu.test(path)) return;
  if (Buffer.byteLength(source, "utf8") > MAXIMUM_PACKAGE_JS_BYTES) {
    throw new Error(`${path}: package Python process scan exceeds byte limit`);
  }
  const parsed = parseJavaScript(source, {
    attachComment: false,
    sourceType: "unambiguous",
  });
  const { nodes, scopeByNode } = buildPythonProcessScanGraph(parsed.program);
  for (const node of nodes) {
    if (node.type !== "CallExpression" && node.type !== "OptionalCallExpression") {
      continue;
    }
    const scope = scopeByNode.get(node);
    const identity = pythonProcessIdentity(node.callee, scope, {
      bindings: new Set(),
      remaining: 512,
    });
    if (identity?.kind === "budget") {
      throw new Error(`${path}: Python process alias scan exceeds depth limit`);
    }
    for (const candidate of pythonProcessIdentityOptions(identity)) {
      let method;
      let invocationArguments;
      if (candidate.kind === "method") {
        method = candidate.name;
        invocationArguments = node.arguments;
      } else if (candidate.kind === "adapter" && candidate.adapter === "call") {
        method = candidate.name;
        invocationArguments = node.arguments.slice(1);
      } else if (candidate.kind === "adapter" && candidate.adapter === "apply") {
        method = candidate.name;
        const applied = node.arguments[1];
        if (applied === undefined || applied.type === "SpreadElement") continue;
        const arrays = pythonProcessStaticArrays(applied, scope, {
          bindings: new Set(),
          remaining: 512,
        });
        if (arrays.budget) {
          throw new Error(`${path}: Python process argument scan exceeds limit`);
        }
        for (const arguments_ of arrays.arrays) {
          if (pythonProcessArgumentsInvokePython(method, arguments_, scope)) {
            throw new Error(`forbidden Python invocation ${path}`);
          }
        }
        continue;
      } else {
        continue;
      }
      if (pythonProcessArgumentsInvokePython(method, invocationArguments, scope)) {
        throw new Error(`forbidden Python invocation ${path}`);
      }
    }
  }
}

function assertNoProviderTestMaterialWithSealedAsar(
  path,
  bytes,
  sealedAsarPaths,
) {
  const normalizedPath = normalizeArchiveEntry(path);
  const source = Buffer.isBuffer(bytes)
    ? bytes.toString("utf8")
    : Buffer.from(bytes).toString("utf8");
  if (
    PROVIDER_TEST_CAPABILITY.test(normalizedPath) ||
    PROVIDER_TEST_CAPABILITY.test(source) ||
    RAW_PROVIDER_MATERIAL.test(source)
  ) {
    throw new Error(`${normalizedPath}: forbidden provider test material`);
  }
  if (AUTHORIZATION_VALUE.test(source)) {
    throw new Error(`${normalizedPath}: forbidden packaged Authorization credential value`);
  }
  if (KNOWN_PROVIDER_KEY.test(source)) {
    throw new Error(`${normalizedPath}: forbidden packaged provider key value`);
  }
  assertNoSensitiveProviderProperties(normalizedPath, source);
  assertNoUnsafeParentRuntimeReferences(
    normalizedPath,
    source,
    sealedAsarPaths,
  );
  assertNoPythonProcessInvocation(normalizedPath, source);
  assertNoWorkflowProviderPackageMaterial(normalizedPath, bytes);
  assertNoDirectMediaProvidersPackageMaterial(normalizedPath, bytes);
  assertNoSpeechProvidersPackageMaterial(normalizedPath, bytes);
}

export function assertNoProviderTestMaterial(path, bytes) {
  return assertNoProviderTestMaterialWithSealedAsar(path, bytes, undefined);
}

function normalizedPropertyName(value) {
  return typeof value === "string"
    ? value.replaceAll(/[_-]/gu, "").toLowerCase()
    : undefined;
}

function staticStringResult(root) {
  if (root === null || typeof root !== "object") {
    return { kind: "unsupported" };
  }
  const maximumNodes = 512;
  const maximumDepth = 512;
  const maximumLength = 4_096;
  const results = new WeakMap();
  const pending = [{ depth: 0, node: root, visited: false }];
  let visitedNodes = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    const { depth, node, visited } = current;
    if (node === null || typeof node !== "object") {
      return { kind: "unsupported" };
    }
    if (!visited) {
      visitedNodes += 1;
      if (visitedNodes > maximumNodes || depth > maximumDepth) {
        return { kind: "budget" };
      }
      pending.push({ depth, node, visited: true });
      let children;
      if (node.type === "TemplateLiteral") {
        children = node.expressions;
      } else if (node.type === "BinaryExpression" && node.operator === "+") {
        children = [node.left, node.right];
      } else if (node.type === "ParenthesizedExpression") {
        children = [node.expression];
      } else if (node.type === "StringLiteral") {
        children = [];
      } else {
        results.set(node, { kind: "unsupported" });
        continue;
      }
      for (let index = children.length - 1; index >= 0; index -= 1) {
        pending.push({
          depth: depth + 1,
          node: children[index],
          visited: false,
        });
      }
      continue;
    }

    let result;
    if (node.type === "StringLiteral") {
      result = { kind: "value", value: node.value };
    } else if (node.type === "ParenthesizedExpression") {
      result = results.get(node.expression) ?? { kind: "unsupported" };
    } else if (node.type === "BinaryExpression" && node.operator === "+") {
      const left = results.get(node.left);
      const right = results.get(node.right);
      result =
        left?.kind === "budget" || right?.kind === "budget"
          ? { kind: "budget" }
          : left?.kind === "value" && right?.kind === "value"
            ? { kind: "value", value: left.value + right.value }
            : { kind: "unsupported" };
    } else if (node.type === "TemplateLiteral") {
      let value = "";
      result = { kind: "value", value };
      for (let index = 0; index < node.quasis.length; index += 1) {
        const quasi = node.quasis[index]?.value?.cooked;
        if (typeof quasi !== "string") {
          result = { kind: "unsupported" };
          break;
        }
        value += quasi;
        if (index < node.expressions.length) {
          const expression = results.get(node.expressions[index]);
          if (expression?.kind !== "value") {
            result = expression?.kind === "budget"
              ? { kind: "budget" }
              : { kind: "unsupported" };
            break;
          }
          value += expression.value;
        }
        if (value.length > maximumLength) {
          result = { kind: "budget" };
          break;
        }
        result = { kind: "value", value };
      }
    } else {
      result = { kind: "unsupported" };
    }
    if (result.kind === "value" && result.value.length > maximumLength) {
      result = { kind: "budget" };
    }
    results.set(node, result);
  }
  return results.get(root) ?? { kind: "unsupported" };
}

function staticPropertyName(node, computed) {
  if (node?.type === "Identifier" && computed !== true) {
    return { kind: "value", value: node.name };
  }
  return staticStringResult(node);
}

function unsupportedKeyCouldBeSensitive(node) {
  const results = new WeakMap();
  const pending = [{ depth: 0, node, visited: false }];
  let visitedNodes = 0;
  const combine = (parts) => {
    const merged = [];
    let visibleLength = 0;
    for (const part of parts) {
      if (part === null) {
        if (merged.at(-1) !== null) merged.push(null);
        continue;
      }
      visibleLength += part.length;
      if (visibleLength > 4_096 || merged.length > 512) {
        return { kind: "budget" };
      }
      if (typeof merged.at(-1) === "string") {
        merged[merged.length - 1] += part;
      } else {
        merged.push(part);
      }
    }
    return { kind: "parts", parts: merged };
  };
  while (pending.length > 0) {
    const current = pending.pop();
    const expression = current.node;
    if (expression === null || typeof expression !== "object") {
      return true;
    }
    if (!current.visited) {
      visitedNodes += 1;
      if (visitedNodes > 512 || current.depth > 512) return true;
      pending.push({ ...current, visited: true });
      let children = [];
      if (expression.type === "ParenthesizedExpression") {
        children = [expression.expression];
      } else if (
        expression.type === "BinaryExpression" &&
        expression.operator === "+"
      ) {
        children = [expression.left, expression.right];
      } else if (expression.type === "TemplateLiteral") {
        children = expression.expressions;
      }
      for (let index = children.length - 1; index >= 0; index -= 1) {
        pending.push({
          depth: current.depth + 1,
          node: children[index],
          visited: false,
        });
      }
      continue;
    }
    let result;
    if (expression.type === "StringLiteral") {
      result = combine([expression.value]);
    } else if (expression.type === "ParenthesizedExpression") {
      result = results.get(expression.expression) ?? { kind: "budget" };
    } else if (
      expression.type === "BinaryExpression" &&
      expression.operator === "+"
    ) {
      const left = results.get(expression.left);
      const right = results.get(expression.right);
      result =
        left?.kind === "parts" && right?.kind === "parts"
          ? combine([...left.parts, ...right.parts])
          : { kind: "budget" };
    } else if (expression.type === "TemplateLiteral") {
      const parts = [];
      result = { kind: "parts", parts };
      for (let index = 0; index < expression.quasis.length; index += 1) {
        const quasi = expression.quasis[index]?.value?.cooked;
        if (typeof quasi !== "string") {
          result = { kind: "budget" };
          break;
        }
        parts.push(quasi);
        if (index < expression.expressions.length) {
          const child = results.get(expression.expressions[index]);
          if (child?.kind !== "parts") {
            result = { kind: "budget" };
            break;
          }
          parts.push(...child.parts);
        }
      }
      if (result.kind === "parts") result = combine(parts);
    } else {
      result = { kind: "parts", parts: [null] };
    }
    results.set(expression, result);
  }
  const result = results.get(node);
  if (result?.kind !== "parts") return true;
  const segments = result.parts
    .filter((part) => typeof part === "string")
    .map((part) => normalizedPropertyName(part))
    .filter((part) => typeof part === "string" && part !== "");
  const visible = segments.join("");
  const hasUnknownGap = result.parts.includes(null);
  return [...SENSITIVE_RAW_PROPERTY, "authorization"].some((sensitive) => {
    const bracketsSensitiveName =
      hasUnknownGap &&
      segments.length >= 2 &&
      sensitive.startsWith(segments[0]) &&
      sensitive.endsWith(segments.at(-1));
    if (visible.length < 4 && !bracketsSensitiveName) return false;
    if (sensitive.includes(visible) || visible.includes(sensitive)) return true;
    let cursor = 0;
    for (const segment of segments) {
      const position = sensitive.indexOf(segment, cursor);
      if (position === -1) return false;
      cursor = position + segment.length;
    }
    return true;
  });
}

function assertSafeProperty(name, value, path) {
  const normalized = normalizedPropertyName(name);
  if (SENSITIVE_RAW_PROPERTY.has(normalized)) {
    throw new Error(`${path}: forbidden packaged provider response property`);
  }
  if (
    normalized === "authorization" &&
    typeof value === "string" &&
    /^(?:basic|bearer)\s+[A-Za-z0-9._~+/=-]{4,}$/iu.test(value.trim())
  ) {
    throw new Error(`${path}: forbidden packaged Authorization credential value`);
  }
}

function inspectJsonProperties(value, path) {
  if (Array.isArray(value)) {
    for (const item of value) inspectJsonProperties(item, path);
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [name, child] of Object.entries(value)) {
    assertSafeProperty(name, typeof child === "string" ? child : undefined, path);
    inspectJsonProperties(child, path);
  }
}

function sensitivePropertyCandidate(node) {
  if ([
    "ClassAccessorProperty",
    "ClassMethod",
    "ClassProperty",
    "ObjectMethod",
    "ObjectProperty",
  ].includes(node.type)) {
    return {
      computed: node.computed === true,
      key: node.key,
      value:
        node.type === "ObjectProperty" || node.type === "ClassProperty" ||
          node.type === "ClassAccessorProperty"
          ? node.value
          : undefined,
    };
  }
  if (
    node.type === "AssignmentExpression" &&
    node.left?.type === "MemberExpression"
  ) {
    return {
      computed: node.left.computed === true,
      key: node.left.property,
      value: node.right,
    };
  }
  return undefined;
}

function assertNoSensitiveProviderProperties(path, source) {
  let json;
  let parsedJson = false;
  try {
    json = JSON.parse(source);
    parsedJson = true;
  } catch (error) {
    if (/\.json$/iu.test(path)) throw error;
  }
  if (parsedJson) {
    inspectJsonProperties(json, path);
    return;
  }
  if (!/\.(?:c|m)?js$/iu.test(path)) return;
  const parsed = parseJavaScript(source, {
    attachComment: false,
    sourceType: "unambiguous",
  });
  const pending = [parsed.program];
  while (pending.length > 0) {
    const node = pending.pop();
    const property = sensitivePropertyCandidate(node);
    if (property !== undefined) {
      const key = staticPropertyName(property.key, property.computed);
      if (
        property.computed &&
        (key.kind === "budget" ||
          (key.kind === "unsupported" &&
            unsupportedKeyCouldBeSensitive(property.key)))
      ) {
        throw new Error(
          `${path}: forbidden ambiguous packaged provider property`,
        );
      }
      const value = property.value === undefined
        ? { kind: "unsupported" }
        : staticStringResult(property.value);
      if (
        key.kind === "value" &&
        normalizedPropertyName(key.value) === "authorization" &&
        value.kind === "budget"
      ) {
        throw new Error(
          `${path}: forbidden ambiguous packaged Authorization credential value`,
        );
      }
      assertSafeProperty(
        key.kind === "value" ? key.value : undefined,
        value.kind === "value" ? value.value : undefined,
        path,
      );
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) {
          if (child?.type !== undefined) pending.push(child);
        }
      } else if (value?.type !== undefined) {
        pending.push(value);
      }
    }
  }
}

export function runtimeImportsFromSource(source, options = {}) {
  // This guards trusted build output against accidental externalization. The
  // sealed ASAR inventory is the authority boundary; this is not a JavaScript
  // sandbox or a proof over adversarial, dynamically computed programs.
  const imports = new Set();
  const parsed = parseJavaScript(source, {
    attachComment: false,
    plugins: options.parserPlugins ?? [],
    sourceType: "unambiguous",
  });
  const nodes = [];
  const parents = new WeakMap();
  const pending = [parsed.program];
  while (pending.length > 0) {
    const node = pending.pop();
    nodes.push(node);
    if (
      (node.type === "ImportDeclaration" && hasRuntimeImport(node)) ||
      (node.type === "ExportAllDeclaration" && node.exportKind !== "type")
    ) {
      imports.add(node.source.value);
    } else if (
      node.type === "ExportNamedDeclaration" &&
      node.exportKind !== "type" &&
      node.source !== null
    ) {
      imports.add(node.source.value);
    } else if (node.type === "ImportExpression") {
      if (node.source.type !== "StringLiteral") {
        throw new TypeError("Dynamic runtime imports must use string literals");
      }
      imports.add(node.source.value);
    }

    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) {
          if (child !== null && typeof child === "object" && typeof child.type === "string") {
            parents.set(child, node);
            pending.push(child);
          }
        }
      } else if (
        value !== null &&
        typeof value === "object" &&
        typeof value.type === "string"
      ) {
        parents.set(value, node);
        pending.push(value);
      }
    }
  }

  const scopeBindings = buildScopeBindings(nodes, parents);
  const nodeLoaderObjects = new Set([
    "global:module",
    "global:process.mainModule",
  ]);
  const nodeProcessObjects = new Set(["global:process"]);

  const createRequireFactories = new Set();
  const nodeModuleNamespaces = new Set();
  for (const node of nodes) {
    if (
      node.type === "ImportDeclaration" &&
      isNodeModuleSpecifier(node.source.value)
    ) {
      for (const specifier of node.specifiers) {
        if (
          specifier.type === "ImportSpecifier" &&
          importedName(specifier.imported) === "createRequire"
        ) {
          createRequireFactories.add(resolveBinding(specifier.local, scopeBindings, parents));
        } else if (
          specifier.type === "ImportDefaultSpecifier" ||
          specifier.type === "ImportNamespaceSpecifier"
        ) {
          nodeModuleNamespaces.add(resolveBinding(specifier.local, scopeBindings, parents));
        }
      }
    }
    if (
      node.type === "VariableDeclarator" &&
      isNodeModuleRequire(node.init, scopeBindings, parents)
    ) {
      if (node.id.type === "Identifier") {
        nodeModuleNamespaces.add(resolveBinding(node.id, scopeBindings, parents));
      } else if (node.id.type === "ObjectPattern") {
        for (const property of node.id.properties) {
          if (
            property.type === "ObjectProperty" &&
            importedName(property.key) === "createRequire" &&
            property.value.type === "Identifier"
          ) {
            createRequireFactories.add(resolveBinding(property.value, scopeBindings, parents));
          }
        }
      }
    }
  }

  const runtimeLoaders = new Set(["global:require"]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of nodes) {
      const binding = staticBinding(node);
      const destructuringBinding = binding ?? (
        node.type === "AssignmentPattern" && node.left.type === "ObjectPattern"
          ? { target: node.left, value: node.right }
          : undefined
      );
      if (
        destructuringBinding?.target.type === "ObjectPattern" &&
        isNodeProcessReference(
          destructuringBinding.value,
          nodeProcessObjects,
          scopeBindings,
          parents,
        ) &&
        hasProcessLoaderBinding(destructuringBinding.target)
      ) {
        throw new TypeError("Process loader destructuring is forbidden");
      }
      if (binding === undefined) continue;
      if (binding.target.type === "ObjectPattern") {
        if (
          hasRuntimeRequireBinding(binding.target)
        ) {
          throw new TypeError("Runtime loader destructuring is forbidden");
        }
        if (hasNestedCreateRequireBinding(binding.target)) {
          throw new TypeError("Nested createRequire destructuring is forbidden");
        }
        if (hasCreateRequireDefault(binding.target)) {
          throw new TypeError("createRequire destructuring defaults are forbidden");
        }
        const hasCreateRequire = hasCreateRequireBinding(binding.target);
        const knownNamespace = isNodeModuleNamespaceReference(
          binding.value,
          nodeModuleNamespaces,
          nodeProcessObjects,
          scopeBindings,
          parents,
        );
        if (hasCreateRequire && !knownNamespace) {
          throw new TypeError("Unresolved createRequire namespace is forbidden");
        }
        if (knownNamespace) {
          changed =
            addCreateRequireBindings(
              binding.target,
              createRequireFactories,
              scopeBindings,
              parents,
            ) || changed;
        }
        continue;
      }
      if (binding.target.type !== "Identifier") continue;
      if (
        isNodeProcessReference(
          binding.value,
          nodeProcessObjects,
          scopeBindings,
          parents,
        ) &&
        !nodeProcessObjects.has(resolveBinding(binding.target, scopeBindings, parents))
      ) {
        nodeProcessObjects.add(resolveBinding(binding.target, scopeBindings, parents));
        changed = true;
      }
      if (
        isNodeLoaderObjectReference(
          binding.value,
          nodeLoaderObjects,
          nodeProcessObjects,
          scopeBindings,
          parents,
        )
      ) {
        const target = resolveBinding(binding.target, scopeBindings, parents);
        if (!nodeLoaderObjects.has(target)) {
          nodeLoaderObjects.add(target);
          changed = true;
        }
      }
      if (
        isNodeModuleNamespaceReference(
          binding.value,
          nodeModuleNamespaces,
          nodeProcessObjects,
          scopeBindings,
          parents,
        ) &&
        !nodeModuleNamespaces.has(resolveBinding(binding.target, scopeBindings, parents))
      ) {
        nodeModuleNamespaces.add(resolveBinding(binding.target, scopeBindings, parents));
        changed = true;
      }
      if (
        isCreateRequireFactoryExpression(
          binding.value,
          createRequireFactories,
          nodeModuleNamespaces,
          nodeProcessObjects,
          scopeBindings,
          parents,
        ) &&
        !createRequireFactories.has(resolveBinding(binding.target, scopeBindings, parents))
      ) {
        createRequireFactories.add(resolveBinding(binding.target, scopeBindings, parents));
        changed = true;
      }
      if (
        isRuntimeLoaderExpression(
          binding.value,
          runtimeLoaders,
          createRequireFactories,
          nodeModuleNamespaces,
          nodeLoaderObjects,
          nodeProcessObjects,
          scopeBindings,
          parents,
        ) &&
        !runtimeLoaders.has(resolveBinding(binding.target, scopeBindings, parents))
      ) {
        runtimeLoaders.add(resolveBinding(binding.target, scopeBindings, parents));
        changed = true;
      }
    }
  }

  validateLoaderUsage({
    factories: createRequireFactories,
    loaders: runtimeLoaders,
    loaderObjects: nodeLoaderObjects,
    namespaces: nodeModuleNamespaces,
    nodes,
    parents,
    processObjects: nodeProcessObjects,
    scopeBindings,
  });

  for (const node of nodes) {
    if (node.type !== "CallExpression") {
      continue;
    }
    const callee = unwrapSequenceTail(node.callee);
    if (
      isProcessGetBuiltinModuleAccess(
        callee,
        nodeProcessObjects,
        scopeBindings,
        parents,
      )
    ) {
      const [specifier] = node.arguments;
      if (specifier?.type !== "StringLiteral") {
        throw new TypeError("process.getBuiltinModule must use a string literal");
      }
      imports.add(specifier.value);
      continue;
    }
    const isDynamicImport = callee.type === "Import";
    const isRuntimeLoad = isRuntimeLoaderExpression(
      callee,
      runtimeLoaders,
      createRequireFactories,
      nodeModuleNamespaces,
      nodeLoaderObjects,
      nodeProcessObjects,
      scopeBindings,
      parents,
    );
    if (!isDynamicImport && !isRuntimeLoad) {
      continue;
    }
    const [specifier] = node.arguments;
    if (specifier?.type !== "StringLiteral") {
      throw new TypeError(
        `${isRuntimeLoad ? "Runtime requires" : "Dynamic runtime imports"} must use string literals`,
      );
    }
    imports.add(specifier.value);
  }
  return [...imports].sort(compareUtf8);
}

function importedName(node) {
  return node.type === "Identifier" ? node.name : staticString(node);
}

function hasRuntimeImport(node) {
  if (node.importKind === "type" || node.importKind === "typeof") return false;
  return node.specifiers.length === 0 || node.specifiers.some((specifier) =>
    specifier.importKind !== "type" && specifier.importKind !== "typeof"
  );
}

function memberPropertyName(node) {
  if (!node.computed && node.property.type === "Identifier") {
    return node.property.name;
  }
  return node.computed ? staticString(node.property) : undefined;
}

function staticString(node) {
  if (node?.type === "StringLiteral") return node.value;
  if (
    node?.type === "TemplateLiteral" &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0].value.cooked ?? node.quasis[0].value.raw;
  }
  if (node?.type === "BinaryExpression" && node.operator === "+") {
    const left = staticString(node.left);
    const right = staticString(node.right);
    return left === undefined || right === undefined ? undefined : `${left}${right}`;
  }
  return undefined;
}

function isNodeModuleRequire(node, scopeBindings, parents) {
  const callee = node?.type === "CallExpression"
    ? unwrapSequenceTail(node.callee)
    : undefined;
  return (
    node?.type === "CallExpression" &&
    callee?.type === "Identifier" &&
    resolveBinding(callee, scopeBindings, parents) === "global:require" &&
    node.arguments.length === 1 &&
    node.arguments[0]?.type === "StringLiteral" &&
    isNodeModuleSpecifier(node.arguments[0].value)
  );
}

function isNodeModuleSpecifier(value) {
  return value === "module" || value === "node:module";
}

function isCreateRequireCall(
  node,
  factories,
  namespaces,
  processObjects,
  scopeBindings,
  parents,
) {
  if (node?.type !== "CallExpression") {
    return false;
  }
  const callee = unwrapSequenceTail(node.callee);
  return isCreateRequireFactoryExpression(
    callee,
    factories,
    namespaces,
    processObjects,
    scopeBindings,
    parents,
  );
}

function isCreateRequireFactoryExpression(
  node,
  factories,
  namespaces,
  processObjects,
  scopeBindings,
  parents,
) {
  const reference = unwrapSequenceTail(node);
  return (
    (reference?.type === "Identifier" &&
      factories.has(resolveBinding(reference, scopeBindings, parents))) ||
    (reference?.type === "MemberExpression" &&
      memberPropertyName(reference) === "createRequire" &&
      isNodeModuleNamespaceReference(
        reference.object,
        namespaces,
        processObjects,
        scopeBindings,
        parents,
      ))
  );
}

function isNodeModuleNamespaceReference(
  node,
  namespaces,
  processObjects,
  scopeBindings,
  parents,
) {
  const reference = unwrapSequenceTail(node);
  if (reference?.type === "AwaitExpression") {
    return isNodeModuleNamespaceReference(
      reference.argument,
      namespaces,
      processObjects,
      scopeBindings,
      parents,
    );
  }
  if (reference?.type === "Identifier") {
    return namespaces.has(resolveBinding(reference, scopeBindings, parents));
  }
  if (
    isNodeModuleRequire(reference, scopeBindings, parents) ||
    isNodeModuleImport(reference)
  ) return true;
  if (
    isProcessGetBuiltinModuleCall(
      reference,
      processObjects,
      scopeBindings,
      parents,
    )
  ) return true;
  if (
    reference?.type === "MemberExpression" &&
    memberPropertyName(reference) === "default"
  ) {
    return isNodeModuleNamespaceReference(
      reference.object,
      namespaces,
      processObjects,
      scopeBindings,
      parents,
    );
  }
  return (
    reference?.type === "CallExpression" &&
    isModuleInteropWrapper(reference.callee) &&
    isNodeModuleNamespaceReference(
      reference.arguments[0],
      namespaces,
      processObjects,
      scopeBindings,
      parents,
    )
  );
}

function addCreateRequireBindings(
  pattern,
  factories,
  scopeBindings,
  parents,
) {
  let changed = false;
  for (const property of pattern.properties) {
    if (
      property.type === "ObjectProperty" &&
      importedName(property.key) === "createRequire" &&
      property.value.type === "Identifier" &&
      !factories.has(resolveBinding(property.value, scopeBindings, parents))
    ) {
      factories.add(resolveBinding(property.value, scopeBindings, parents));
      changed = true;
    }
  }
  return changed;
}

function hasCreateRequireBinding(pattern) {
  return pattern.properties.some((property) =>
    property.type === "ObjectProperty" &&
    importedName(property.key) === "createRequire"
  );
}

function hasCreateRequireDefault(pattern) {
  return patternProperties(pattern).some(({ name, value }) =>
    name === "createRequire" && value.type === "AssignmentPattern"
  );
}

function hasNestedCreateRequireBinding(pattern) {
  return pattern.properties.some((property) => {
    if (property.type !== "ObjectProperty") return false;
    const nested = nestedObjectPattern(property.value);
    return nested !== undefined &&
      (hasCreateRequireBinding(nested) || hasNestedCreateRequireBinding(nested));
  });
}

function hasRuntimeRequireBinding(pattern) {
  return patternProperties(pattern).some(({ name }) => name === "require");
}

function hasProcessLoaderBinding(pattern) {
  for (const property of pattern.properties) {
    if (property.type === "RestElement") return true;
    const name = property.computed
      ? staticString(property.key)
      : importedName(property.key);
    if (name === "mainModule" || name === "getBuiltinModule") return true;
    if (property.computed && name === undefined) return true;
    const nested = nestedObjectPattern(property.value);
    if (nested !== undefined && hasProcessLoaderBinding(nested)) return true;
  }
  return false;
}

function patternProperties(pattern) {
  const properties = [];
  for (const property of pattern.properties) {
    if (property.type !== "ObjectProperty") continue;
    properties.push({ name: importedName(property.key), value: property.value });
    const nested = nestedObjectPattern(property.value);
    if (nested !== undefined) properties.push(...patternProperties(nested));
  }
  return properties;
}

function nestedObjectPattern(node) {
  if (node.type === "ObjectPattern") return node;
  return node.type === "AssignmentPattern" && node.left.type === "ObjectPattern"
    ? node.left
    : undefined;
}

function isLexicalScope(node) {
  return node?.type === "Program" ||
    node?.type === "BlockStatement" ||
    node?.type === "CatchClause" ||
    isFunctionScope(node);
}

function isFunctionScope(node) {
  return node?.type === "FunctionDeclaration" ||
    node?.type === "FunctionExpression" ||
    node?.type === "ArrowFunctionExpression" ||
    node?.type === "ObjectMethod" ||
    node?.type === "ClassMethod" ||
    node?.type === "ClassPrivateMethod" ||
    node?.type === "TSDeclareMethod";
}

function functionScopeContains(scope, descendant) {
  if (
    scope.type !== "ObjectMethod" &&
    scope.type !== "ClassMethod" &&
    scope.type !== "ClassPrivateMethod" &&
    scope.type !== "TSDeclareMethod"
  ) return true;
  return scope.body === descendant || scope.params.includes(descendant);
}

function nearestScope(node, parents, predicate = isLexicalScope) {
  let current = node;
  while (current !== undefined) {
    if (predicate(current)) return current;
    current = parents.get(current);
  }
  return undefined;
}

function patternIdentifiers(pattern) {
  if (pattern?.type === "Identifier") return [pattern];
  if (pattern?.type === "AssignmentPattern") return patternIdentifiers(pattern.left);
  if (pattern?.type === "RestElement") return patternIdentifiers(pattern.argument);
  if (pattern?.type === "ArrayPattern") {
    return pattern.elements.flatMap((element) => patternIdentifiers(element));
  }
  if (pattern?.type === "ObjectPattern") {
    return pattern.properties.flatMap((property) =>
      property.type === "RestElement"
        ? patternIdentifiers(property.argument)
        : patternIdentifiers(property.value));
  }
  return [];
}

function buildScopeBindings(nodes, parents) {
  const bindings = new WeakMap();
  const bind = (scope, pattern) => {
    if (scope === undefined) return;
    let names = bindings.get(scope);
    if (names === undefined) {
      names = new Map();
      bindings.set(scope, names);
    }
    for (const identifier of patternIdentifiers(pattern)) {
      if (!names.has(identifier.name)) names.set(identifier.name, identifier);
    }
  };
  for (const node of nodes) {
    if (node.type === "ImportDeclaration") {
      const scope = nearestScope(node, parents, (value) => value?.type === "Program");
      for (const specifier of node.specifiers) bind(scope, specifier.local);
      continue;
    }
    if (node.type === "VariableDeclarator") {
      const declaration = parents.get(node);
      const scope = declaration?.kind === "var"
        ? nearestScope(declaration, parents, (value) =>
          value?.type === "Program" || isFunctionScope(value))
        : nearestScope(declaration, parents);
      bind(scope, node.id);
      continue;
    }
    if (isFunctionScope(node)) {
      if (node.type === "FunctionDeclaration" && node.id !== null) {
        bind(nearestScope(parents.get(node), parents), node.id);
      } else if (node.type === "FunctionExpression" && node.id !== null) {
        bind(node, node.id);
      }
      for (const parameter of node.params) bind(node, parameter);
      continue;
    }
    if (node.type === "ClassDeclaration" && node.id !== null) {
      bind(nearestScope(parents.get(node), parents), node.id);
      continue;
    }
    if (node.type === "CatchClause" && node.param !== null) bind(node, node.param);
  }
  return bindings;
}

function resolveBinding(identifier, scopeBindings, parents) {
  let current = identifier;
  let descendant;
  while (current !== undefined) {
    if (
      isLexicalScope(current) &&
      functionScopeContains(current, descendant)
    ) {
      const binding = scopeBindings.get(current)?.get(identifier.name);
      if (binding !== undefined) return binding;
    }
    descendant = current;
    current = parents.get(current);
  }
  return `global:${identifier.name}`;
}

function isNodeProcessReference(node, processObjects, scopeBindings, parents) {
  const reference = unwrapSequenceTail(node);
  return reference?.type === "Identifier" &&
    processObjects.has(resolveBinding(reference, scopeBindings, parents));
}

function isNodeLoaderObjectReference(
  node,
  loaderObjects,
  processObjects,
  scopeBindings,
  parents,
) {
  const reference = unwrapSequenceTail(node);
  if (reference?.type === "Identifier") {
    return loaderObjects.has(resolveBinding(reference, scopeBindings, parents));
  }
  return isMemberLike(reference) &&
    memberPropertyName(reference) === "mainModule" &&
    reference.object.type === "Identifier" &&
    processObjects.has(resolveBinding(reference.object, scopeBindings, parents)) &&
    loaderObjects.has("global:process.mainModule");
}

function isRuntimeLoaderExpression(
  node,
  loaders,
  factories,
  namespaces,
  loaderObjects,
  processObjects,
  scopeBindings,
  parents,
) {
  const reference = unwrapSequenceTail(node);
  return (
    (reference?.type === "Identifier" &&
      loaders.has(resolveBinding(reference, scopeBindings, parents))) ||
    (isMemberLike(reference) && isModuleRequireMember(
      reference,
      loaderObjects,
      processObjects,
      scopeBindings,
      parents,
    )) ||
    isCreateRequireCall(
      reference,
      factories,
      namespaces,
      processObjects,
      scopeBindings,
      parents,
    )
  );
}

function isModuleRequireMember(
  node,
  loaderObjects,
  processObjects,
  scopeBindings,
  parents,
) {
  return isMemberLike(node) &&
    memberPropertyName(node) === "require" &&
    isNodeLoaderObjectReference(
      node.object,
      loaderObjects,
      processObjects,
      scopeBindings,
      parents,
    );
}

function staticBinding(node) {
  if (node.type === "VariableDeclarator") {
    return { target: node.id, value: node.init };
  }
  if (node.type === "AssignmentExpression" && node.operator === "=") {
    return { target: node.left, value: node.right };
  }
  return undefined;
}

function isNodeModuleImport(node) {
  return (
    (node?.type === "ImportExpression" &&
      node.source.type === "StringLiteral" &&
      isNodeModuleSpecifier(node.source.value)) ||
    (node?.type === "CallExpression" &&
      unwrapSequenceTail(node.callee).type === "Import" &&
      node.arguments.length === 1 &&
      node.arguments[0]?.type === "StringLiteral" &&
      isNodeModuleSpecifier(node.arguments[0].value))
  );
}

function isProcessGetBuiltinModuleAccess(
  node,
  processObjects,
  scopeBindings,
  parents,
) {
  return (
    isMemberLike(node) &&
    node.object.type === "Identifier" &&
    processObjects.has(resolveBinding(node.object, scopeBindings, parents)) &&
    memberPropertyName(node) === "getBuiltinModule"
  );
}

function isProcessGetBuiltinModuleCall(
  node,
  processObjects,
  scopeBindings,
  parents,
) {
  return (
    node?.type === "CallExpression" &&
    isProcessGetBuiltinModuleAccess(
      unwrapSequenceTail(node.callee),
      processObjects,
      scopeBindings,
      parents,
    ) &&
    node.arguments.length === 1 &&
    node.arguments[0]?.type === "StringLiteral" &&
    isNodeModuleSpecifier(node.arguments[0].value)
  );
}

function isModuleInteropWrapper(node) {
  const callee = unwrapSequenceTail(node);
  const name = callee?.type === "Identifier"
    ? callee.name
    : callee?.type === "MemberExpression"
      ? memberPropertyName(callee)
      : undefined;
  return name === "__toESM" ||
    name === "__importStar" ||
    name === "__importDefault" ||
    name === "_interopRequireWildcard" ||
    name === "interopRequireWildcard" ||
    name === "_interopRequireDefault" ||
    name === "interopRequireDefault";
}

function validateLoaderUsage({
  factories,
  loaderObjects,
  loaders,
  namespaces,
  nodes,
  parents,
  processObjects,
  scopeBindings,
}) {
  for (const node of nodes) {
    if (
      isProcessGetBuiltinModuleAccess(
        node,
        processObjects,
        scopeBindings,
        parents,
      )
    ) {
      const parent = parents.get(node);
      const [specifier] = parent?.type === "CallExpression" && parent.callee === node
        ? parent.arguments
        : [];
      if (specifier?.type !== "StringLiteral") {
        throw new TypeError("process.getBuiltinModule must use a string literal");
      }
    }

    if (isMemberLike(node) && memberPropertyName(node) === "createRequire") {
      if (
        node.type !== "MemberExpression" ||
        !isNodeModuleNamespaceReference(
          node.object,
          namespaces,
          processObjects,
          scopeBindings,
          parents,
        )
      ) {
        throw new TypeError("Unresolved createRequire namespace is forbidden");
      }
      if (!isDirectCapabilityUse(node, parents)) {
        throw new TypeError("createRequire call adapters are forbidden");
      }
    }

    if (
      isModuleRequireMember(
        node,
        loaderObjects,
        processObjects,
        scopeBindings,
        parents,
      )
    ) {
      if (node.type !== "MemberExpression" || !isDirectCapabilityUse(node, parents)) {
        throw new TypeError("Runtime loader call adapters are forbidden");
      }
    }

    if (
      node.type === "CallExpression" &&
      isCreateRequireCall(
        node,
        factories,
        namespaces,
        processObjects,
        scopeBindings,
        parents,
      ) &&
      !isDirectCapabilityUse(node, parents)
    ) {
      throw new TypeError("Runtime loader call adapters are forbidden");
    }

    if (node.type !== "Identifier" || !isIdentifierReference(node, parents)) {
      continue;
    }
    if (
      factories.has(resolveBinding(node, scopeBindings, parents)) &&
      !isDirectCapabilityUse(node, parents)
    ) {
      throw new TypeError("createRequire call adapters are forbidden");
    }
    if (
      loaders.has(resolveBinding(node, scopeBindings, parents)) &&
      !isDirectCapabilityUse(node, parents)
    ) {
      throw new TypeError("Runtime loader call adapters are forbidden");
    }
  }
}

function isMemberLike(node) {
  return node?.type === "MemberExpression" || node?.type === "OptionalMemberExpression";
}

function isDirectCapabilityUse(node, parents) {
  let reference = node;
  let parent = parents.get(reference);
  while (parent?.type === "SequenceExpression") {
    if (parent.expressions.at(-1) !== reference) return false;
    reference = parent;
    parent = parents.get(reference);
  }
  if (parent?.type === "CallExpression" && parent.callee === reference) {
    return true;
  }
  const binding = parent === undefined ? undefined : staticBinding(parent);
  return binding?.value === reference && binding.target.type === "Identifier";
}

function isIdentifierReference(node, parents) {
  const parent = parents.get(node);
  if (parent === undefined) return true;
  if (
    (isMemberLike(parent) && parent.property === node && !parent.computed) ||
    (parent.type === "ObjectProperty" && parent.key === node && !parent.computed) ||
    ((parent.type === "ClassMethod" || parent.type === "ObjectMethod") &&
      parent.key === node && !parent.computed) ||
    parent.type === "ImportSpecifier" ||
    parent.type === "ImportDefaultSpecifier" ||
    parent.type === "ImportNamespaceSpecifier"
  ) {
    return false;
  }
  if (
    (parent.type === "VariableDeclarator" && parent.id === node) ||
    (parent.type === "AssignmentExpression" && parent.left === node) ||
    (parent.type === "AssignmentPattern" && parent.left === node) ||
    ((parent.type === "FunctionDeclaration" ||
      parent.type === "FunctionExpression" ||
      parent.type === "ArrowFunctionExpression") &&
      (parent.id === node || parent.params.includes(node)))
  ) {
    return false;
  }
  if (parent.type === "ObjectProperty" && parent.value === node) {
    return parents.get(parent)?.type !== "ObjectPattern";
  }
  return true;
}

function unwrapSequenceTail(node) {
  let current = node;
  while (current?.type === "SequenceExpression") {
    const tail = current.expressions.at(-1);
    if (tail === undefined) break;
    current = tail;
  }
  return current;
}

function isExternalPackagedRuntimeImport(specifier) {
  return (
    isBuiltin(specifier) ||
    specifier === "electron"
  );
}

function packedExtent(entry) {
  if (entry !== null && typeof entry === "object" && "files" in entry) {
    return Math.max(0, ...Object.values(entry.files).map(packedExtent));
  }
  if (
    entry !== null &&
    typeof entry === "object" &&
    entry.unpacked !== true &&
    typeof entry.offset === "string" &&
    typeof entry.size === "number"
  ) {
    const offset = Number.parseInt(entry.offset, 10);
    return Number.isSafeInteger(offset) && offset >= 0 ? offset + entry.size : 0;
  }
  return 0;
}

function asarLinkPaths(entry, prefix = "") {
  if (entry !== null && typeof entry === "object" && typeof entry.link === "string") {
    return [prefix];
  }
  if (entry !== null && typeof entry === "object" && "files" in entry) {
    return Object.entries(entry.files).flatMap(([name, child]) =>
      asarLinkPaths(child, prefix === "" ? name : `${prefix}/${name}`),
    );
  }
  return [];
}

function asarUnpackedFilePaths(entry, prefix = "") {
  if (entry !== null && typeof entry === "object" && "files" in entry) {
    return Object.entries(entry.files).flatMap(([name, child]) =>
      asarUnpackedFilePaths(child, prefix === "" ? name : `${prefix}/${name}`),
    );
  }
  if (
    entry !== null &&
    typeof entry === "object" &&
    entry.unpacked === true &&
    typeof entry.size === "number"
  ) {
    return [prefix];
  }
  return [];
}

function validatePackagedMetadata(contents, archiveLabel) {
  let metadata;
  try {
    metadata = JSON.parse(contents.toString("utf8"));
  } catch (error) {
    throw new Error(`${archiveLabel}: package.json metadata is invalid: ${errorMessage(error)}`);
  }
  for (const [key, expectedValue] of Object.entries(EXPECTED_APP_METADATA)) {
    if (metadata?.[key] !== expectedValue) {
      throw new Error(
        `${archiveLabel}: package.json metadata ${key} must be ${expectedValue}`,
      );
    }
  }
}

function isAllowedAsarEntry(entry) {
  return ALLOWED_ASAR_DIRECTORIES.has(entry) || ALLOWED_ASAR_FILE.test(entry);
}

async function inspectAsarUnpacked(
  archivePath,
  packageRoot,
  failures,
  expectedFiles,
) {
  const unpackedRoot = `${archivePath}.unpacked`;
  let rootMetadata;
  try {
    rootMetadata = await lstat(unpackedRoot);
  } catch (error) {
    if (error?.code === "ENOENT" && expectedFiles.size === 0) {
      return;
    }
    failures.push(`${relative(packageRoot, unpackedRoot)}: missing unpacked sidecar`);
    return;
  }
  if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
    failures.push(`${relative(packageRoot, unpackedRoot)}: invalid unpacked sidecar`);
    return;
  }

  const actualFiles = new Set();
  for await (const entry of walkFilesystemEntries(unpackedRoot)) {
    const unpackedPath = normalizeArchiveEntry(relative(unpackedRoot, entry.path));
    const label = relative(packageRoot, entry.path) || basename(entry.path);
    if (entry.type === "symlink") {
      failures.push(`${label}: forbidden symbolic link`);
      continue;
    }
    if (entry.type === "special") {
      failures.push(`${label}: unsupported filesystem entry`);
      continue;
    }
    actualFiles.add(unpackedPath);
    if (!expectedFiles.has(unpackedPath)) {
      failures.push(`${unpackedPath}: unexpected unpacked entry`);
      continue;
    }
    if (!ALLOWED_UNPACKED_FILE.test(unpackedPath)) {
      failures.push(`${unpackedPath}: unpacked entry is outside Renderer allowlist`);
      continue;
    }
    if (isForbiddenPythonPath(unpackedPath)) {
      failures.push(`${label}: forbidden Python artifact`);
      continue;
    }
  }
  for (const expectedFile of expectedFiles) {
    if (!actualFiles.has(expectedFile)) {
      failures.push(`${expectedFile}: missing unpacked entry`);
    }
  }
}

async function inspectFilesystem(root, packageRoot, failures, inspectText) {
  for await (const entry of walkFilesystemEntries(root)) {
    const filePath = entry.path;
    if (/\.asar$/iu.test(basename(filePath))) {
      continue;
    }
    const label = relative(packageRoot, filePath) || basename(filePath);
    if (entry.type === "symlink") {
      try {
        await validateMacFrameworkLink(packageRoot, filePath);
      } catch {
        failures.push(`${label}: forbidden symbolic link`);
      }
      continue;
    }
    if (entry.type === "special") {
      failures.push(`${label}: unsupported filesystem entry`);
      continue;
    }
    if (isForbiddenPythonPath(label)) {
      failures.push(`${label}: forbidden Python artifact`);
      continue;
    }
    if (inspectText) {
      try {
        const bytes = isTextPath(label)
          ? await readRegularFileBounded(
            filePath,
            label === "LICENSES.chromium.html"
              ? MAXIMUM_CHROMIUM_LICENSE_BYTES
              : MAXIMUM_EXTERNAL_TEXT_BYTES,
          )
          : await readOrdinaryTextBounded(
            filePath,
            MAXIMUM_EXTERNAL_TEXT_BYTES,
          );
        if (bytes === undefined) continue;
        if (!isReleaseInventoryDocument(label)) {
          assertNoProviderTestMaterial(label, bytes);
        }
      } catch (error) {
        failures.push(`${label}: ${errorMessage(error)}`);
      }
    }
  }
}

export async function readProviderCoreBoundedPackageDirectory(
  root,
  state = { entries: 0 },
  dependencies = {},
) {
  if (
    state === null ||
    typeof state !== "object" ||
    !Number.isSafeInteger(state.entries) ||
    state.entries < 0 ||
    state.entries > MAXIMUM_PACKAGE_ENTRIES
  ) {
    throw new TypeError("PROVIDER_CORE package traversal state is invalid");
  }
  let directory;
  try {
    directory = await (dependencies.openDirectory ?? opendir)(root);
  } catch (error) {
    throw new Error(`Unable to inspect package root ${root}: ${errorMessage(error)}`);
  }
  const entries = [];
  for await (const entry of directory) {
    state.entries += 1;
    if (state.entries > MAXIMUM_PACKAGE_ENTRIES) {
      throw new Error("PROVIDER_CORE package traversal exceeds entry limit");
    }
    entries.push(entry);
  }
  entries.sort((left, right) =>
    Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
  return entries;
}

async function* walkFilesystemEntries(
  root,
  state = { entries: 0 },
  dependencies = {},
  depth = 0,
) {
  if (depth > MAXIMUM_PACKAGE_DEPTH) {
    throw new Error("PROVIDER_CORE package traversal exceeds depth limit");
  }
  const entries = await readProviderCoreBoundedPackageDirectory(
    root,
    state,
    dependencies,
  );
  for (const entry of entries) {
    const entryPath = join(root, entry.name);
    const metadata = await lstat(entryPath);
    if (metadata.isSymbolicLink()) {
      yield { path: entryPath, type: "symlink" };
    } else if (metadata.isDirectory()) {
      yield* walkFilesystemEntries(
        entryPath,
        state,
        dependencies,
        depth + 1,
      );
    } else if (metadata.isFile()) {
      yield { path: entryPath, type: "file" };
    } else {
      yield { path: entryPath, type: "special" };
    }
  }
}

async function findFilesystemEntries(root) {
  const results = [];
  for await (const entry of walkFilesystemEntries(root)) {
    results.push(entry);
  }
  return results;
}

async function findFiles(root, predicate) {
  const files = [];
  for await (const entry of walkFilesystemEntries(root)) {
    if (entry.type === "file" && predicate(entry.path)) {
      files.push(entry.path);
      if (files.length > 128) {
        throw new Error("PROVIDER_CORE package file match exceeds limit");
      }
    }
  }
  return files;
}

async function readRegularFileBounded(path, maximumBytes) {
  const metadata = await lstat(path);
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size < 0 ||
    metadata.size > maximumBytes
  ) {
    throw new Error("ordinary text file exceeds package scan bound");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += chunk.length;
    if (size > maximumBytes || size > metadata.size) {
      throw new Error("ordinary text file exceeds package scan bound");
    }
    chunks.push(Buffer.from(chunk));
  }
  if (size !== metadata.size) {
    throw new Error("ordinary text file changed during package scan");
  }
  return Buffer.concat(chunks, size);
}

function hasBinaryControlBytes(bytes) {
  return bytes.some((value) =>
    value === 0 ||
    value === 0x7f ||
    (value < 0x20 && ![0x09, 0x0a, 0x0c, 0x0d].includes(value)));
}

async function readOrdinaryTextBounded(path, maximumBytes) {
  const metadata = await lstat(path);
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size < 0
  ) {
    throw new Error("ordinary text file exceeds package scan bound");
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks = [];
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    const bytes = Buffer.from(chunk);
    if (hasBinaryControlBytes(bytes)) return undefined;
    try {
      decoder.decode(bytes, { stream: true });
    } catch {
      return undefined;
    }
    size += bytes.length;
    if (size > maximumBytes || size > metadata.size) {
      throw new Error("ordinary text file exceeds package scan bound");
    }
    chunks.push(bytes);
  }
  try {
    decoder.decode();
  } catch {
    return undefined;
  }
  if (size !== metadata.size) {
    throw new Error("ordinary text file changed during package scan");
  }
  return Buffer.concat(chunks, size);
}

export async function validateProviderCoreExternalPackageFiles(packageRoot) {
  const failures = [];
  await inspectFilesystem(packageRoot, packageRoot, failures, true);
  if (failures.length > 0) {
    throw new Error(
      `Package external-file verification failed:\n${
        failures.map((failure) => `- ${failure}`).join("\n")
      }`,
    );
  }
}

function normalizeArchiveEntry(entry) {
  return entry.replaceAll("\\", "/").replace(/^\/+/, "");
}

function archiveLookupPath(entry) {
  return entry.replace(/^[/\\]+/, "");
}

function isForbiddenPythonPath(path) {
  return normalizeArchiveEntry(path)
    .split("/")
    .filter(Boolean)
    .some(
      (segment) =>
        PYTHON_SOURCE_NAME.test(segment) ||
        PYTHON_RUNTIME_NAME.test(segment) ||
        PYTHON_RUNTIME_DIRECTORY.test(segment),
    );
}

function isTextPath(path) {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  return TEXT_EXTENSIONS.has(extension);
}

function isReleaseInventoryDocument(path) {
  const normalized = normalizeArchiveEntry(path).toLowerCase();
  return normalized.endsWith("/licenses/third_party_notices.md") ||
    normalized.endsWith("/licenses/third-party.cdx.json");
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/** The document worker must remain a physical, closed extraResources tree. */
export async function verifyPackagedDocumentRuntime(packagedResourcesRoot, target, sourceRepositoryRoot = repositoryRoot) {
  if (!["darwin-arm64", "darwin-x64", "win32-x64"].includes(target)) {
    throw new Error("document runtime target is unsupported");
  }
  const nativeName = `@napi-rs/canvas-${target}${target.startsWith("win32-") ? "-msvc" : ""}`;
  const pins = { "pdfjs-dist": "6.3.289", mammoth: "1.13.0", "@napi-rs/canvas": "1.0.9", "@xmldom/xmldom": "0.8.15", [nativeName]: "1.0.9" };
  const lock = parseYaml((await readRegularFileBounded(join(sourceRepositoryRoot, "pnpm-lock.yaml"), 16 * 1024 * 1024)).toString("utf8"));
  const rootFiles = new Set(["worker.mjs", "pdf.mjs", "pdf.worker.mjs", "canvas.cjs", "canvas.node", "mammoth.cjs", "xml.cjs"]);
  const directories = new Set(["cmaps", "standard_fonts", "wasm"]);
  const assetPath = /^(?:cmaps\/[A-Za-z0-9_.-]+\.bcmap|cmaps\/LICENSE|standard_fonts\/(?:[A-Za-z0-9_.-]+\.(?:pfb|ttf)|LICENSE_[A-Z_]+)|wasm\/(?:[A-Za-z0-9_.-]+\.(?:wasm|js)|LICENSE_[A-Z0-9_]+))$/u;
  const inspect = async (root) => {
    if (await realpath(root) !== resolve(root) || !(await lstat(root)).isDirectory()) throw new Error("document runtime root is not physical");
    const bytes = await readRegularFileBounded(join(root, "manifest.json"), 1024 * 1024);
    const manifest = JSON.parse(bytes.toString("utf8"));
    if (!exactKeys(manifest, ["schema_version", "target", "node_major", "packages", "files"]) || manifest.schema_version !== 1 || manifest.target !== target || manifest.node_major !== 24 || !Array.isArray(manifest.packages) || manifest.packages.length !== 5 || !Array.isArray(manifest.files) || manifest.files.length > 1024) throw new Error("document runtime manifest is invalid");
    for (const [name, version] of Object.entries(pins)) {
      const matches = manifest.packages.filter(item => exactKeys(item, ["name", "version", "integrity"]) && item.name === name && item.version === version && typeof item.integrity === "string" && /^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(item.integrity) && item.integrity === lock.packages?.[`${name}@${version}`]?.resolution?.integrity);
      if (matches.length !== 1) throw new Error("document runtime package pin or integrity mismatch");
    }
    const files = new Map(); let total = 0;
    for (const file of manifest.files) {
      if (!exactKeys(file, ["path", "sha256", "bytes"]) || typeof file.path !== "string" || (!rootFiles.has(file.path) && !assetPath.test(file.path)) || files.has(file.path) || !/^[a-f0-9]{64}$/u.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes <= 0 || file.bytes > 100 * 1024 * 1024) throw new Error("document runtime manifest file is invalid");
      total += file.bytes; if (total > 256 * 1024 * 1024) throw new Error("document runtime exceeds tree bound");
      files.set(file.path, file);
    }
    if ([...rootFiles].some(name => !files.has(name)) || [...directories].some(name => ![...files.keys()].some(path => path.startsWith(name + "/")))) throw new Error("document runtime asset group missing");
    const found = new Set(); let entries = 0;
    const scan = async (directory, prefix = "") => {
      for (const entry of await readProviderCoreBoundedPackageDirectory(directory)) {
        if (++entries > 1030) throw new Error("document runtime exceeds entry bound");
        const path = join(directory, entry.name), name = prefix + entry.name, metadata = await lstat(path);
        if (metadata.isSymbolicLink() || await realpath(path) !== path) throw new Error("document runtime symlink refused");
        if (metadata.isDirectory()) {
          if (prefix || !directories.has(name)) throw new Error("document runtime unlisted directory");
          await scan(path, name + "/");
        } else {
          if (name === "manifest.json") continue;
          const file = files.get(name); if (!file) throw new Error("document runtime unlisted file set");
          const content = await readRegularFileBounded(path, file.bytes);
          if (content.length !== file.bytes || createHash("sha256").update(content).digest("hex") !== file.sha256) throw new Error("document runtime digest mismatch");
          found.add(name);
        }
      }
    };
    await scan(root); if (found.size !== files.size) throw new Error("document runtime file set incomplete");
    return bytes;
  };
  const source = await inspect(join(sourceRepositoryRoot, "apps/desktop/out/document-runtime"));
  const packaged = await inspect(join(packagedResourcesRoot, "document-runtime"));
  // Exact manifests plus independently checked bytes bind the complete shipped tree to the build.
  if (!source.equals(packaged)) throw new Error("document runtime manifest differs from source");
}

async function verifyPackagedMediaResources(packagedResourcesRoot, target) {
  if (!["darwin-arm64", "darwin-x64", "win32-x64"].includes(target)) {
    throw new Error(`Unsupported packaged FFmpeg target: ${String(target)}`);
  }
  await compareResourceTrees(join(sourceResourcesRoot, "knowledge"), join(packagedResourcesRoot, "knowledge"), "builtin creator knowledge");
  const [sourceExamples, packagedExamples] = await Promise.all([
    readRegularFileBounded(join(sourceResourcesRoot, "agent-resource-examples.v1.json"), MAXIMUM_EXTERNAL_TEXT_BYTES),
    readRegularFileBounded(join(packagedResourcesRoot, "agent-resource-examples.v1.json"), MAXIMUM_EXTERNAL_TEXT_BYTES),
  ]);
  if (!sourceExamples.equals(packagedExamples)) throw new Error("Packaged builtin creator examples differ from source");
  await compareCompiledAgentSkillInventory(
    repositoryRoot,
    packagedResourcesRoot,
  );
  await verifyPackagedDocumentRuntime(packagedResourcesRoot, target);
  await compareResourceTrees(
    join(repositoryRoot, "apps/desktop/out/agent-cli-runtime"),
    join(packagedResourcesRoot, "agent-cli-runtime"),
    "agent CLI runtime",
  );
  await compareResourceTrees(
    join(repositoryRoot, "skills/onepix-cli-dev"),
    join(packagedResourcesRoot, "cli-skill"),
    "agent CLI skill",
  );
  await verifyPackagedFfmpegFiles(packagedResourcesRoot, target);
  await verifyPackagedTask16Resources(packagedResourcesRoot);
  await verifyPackagedTemplateCatalog(join(packagedResourcesRoot, "templates"));
  await verifyPackagedWorkflowProvidersWorkflows(packagedResourcesRoot);
  const packagedEvidenceRoot = join(packagedResourcesRoot, "third-party", "ffmpeg");
  await compareResourceTrees(
    join(sourceResourcesRoot, "third-party", "ffmpeg"),
    packagedEvidenceRoot,
    "third-party FFmpeg evidence",
  );
  await assertExactRegularFileSet(
    packagedEvidenceRoot,
    REQUIRED_FFMPEG_EVIDENCE_FILES,
    "third-party FFmpeg evidence",
  );
  const packagedWsEvidenceRoot = join(packagedResourcesRoot, "third-party", "ws");
  await compareResourceTrees(
    join(sourceResourcesRoot, "third-party", "ws"),
    packagedWsEvidenceRoot,
    "third-party ws evidence",
  );
  await assertExactRegularFileSet(
    packagedWsEvidenceRoot,
    REQUIRED_WS_EVIDENCE_FILES,
    "third-party ws evidence",
  );
  await executePackagedFfmpegVerification(packagedResourcesRoot, target);
}

async function verifyPackagedWorkflowProvidersWorkflows(packagedResourcesRoot) {
  const sourceRoot = join(sourceResourcesRoot, "workflows");
  const packagedRoot = join(packagedResourcesRoot, "workflows");
  const sourceCompiledRoot = join(sourceRoot, "compiled");
  const packagedCompiledRoot = join(packagedRoot, "compiled");
  const compiledEntries = await findFilesystemEntries(sourceCompiledRoot);
  if (compiledEntries.some((entry) => entry.type !== "file")) {
    throw new Error("Reviewed workflow catalog must contain only real files");
  }
  const compiledFiles = compiledEntries
    .map((entry) => normalizeArchiveEntry(relative(sourceCompiledRoot, entry.path)))
    .sort(compareUtf8);
  if (compiledFiles.length !== 28) {
    throw new Error("Reviewed workflow compiled catalog must contain exactly 28 files");
  }
  await assertExactRegularFileSet(
    packagedRoot,
    ["manifest.json", ...compiledFiles.map((path) => `compiled/${path}`)],
    "packaged workflows",
  );
  await compareResourceTrees(
    sourceCompiledRoot,
    packagedCompiledRoot,
    "workflow compiled catalog",
  );
  const [sourceManifest, packagedManifest] = await Promise.all([
    readFile(join(sourceRoot, "manifest.json")),
    readFile(join(packagedRoot, "manifest.json")),
  ]);
  if (!sourceManifest.equals(packagedManifest)) {
    throw new Error("Packaged workflow manifest differs from source");
  }
  let manifest;
  let catalog;
  try {
    manifest = JSON.parse(packagedManifest.toString("utf8"));
    catalog = JSON.parse(await readFile(join(packagedCompiledRoot, "catalog.json"), "utf8"));
  } catch (error) {
    throw new Error(`Packaged workflow inventory is invalid: ${errorMessage(error)}`);
  }
  if (
    !Array.isArray(manifest?.entries) ||
    manifest.entries.length !== 29 ||
    !Array.isArray(catalog?.entries) ||
    catalog.entries.length !== 29
  ) {
    throw new Error("Packaged workflow inventory must contain exactly 29 entries");
  }
}

export function runtimeTargetForContext(context) {
  const target = `${context?.platform}-${context?.architecture}`;
  if (!["darwin-arm64", "darwin-x64", "win32-x64"].includes(target)) {
    throw new Error(`Unsupported packaged FFmpeg target: ${target}`);
  }
  return target;
}

async function verifyPackagedFfmpegFiles(packagedResourcesRoot, target) {
  const ffmpegRoot = join(packagedResourcesRoot, "ffmpeg");
  const executableNames = target === "win32-x64"
    ? ["ffmpeg.exe", "ffprobe.exe"]
    : ["ffmpeg", "ffprobe"];
  await assertExactRegularFileSet(
    ffmpegRoot,
    [...executableNames, "manifest.json"],
    "packaged FFmpeg directory",
  );

  const [sourceManifestBytes, packagedManifestBytes] = await Promise.all([
    readFile(join(sourceResourcesRoot, "runtime", "ffmpeg", "manifest.json"), "utf8"),
    readFile(join(ffmpegRoot, "manifest.json"), "utf8"),
  ]);
  let sourceManifest;
  let packagedManifest;
  try {
    sourceManifest = JSON.parse(sourceManifestBytes);
    packagedManifest = JSON.parse(packagedManifestBytes);
  } catch (error) {
    throw new Error(`Packaged FFmpeg manifest is invalid: ${errorMessage(error)}`);
  }
  const expectedSubset = {
    ffmpegVersion: sourceManifest.ffmpegVersion,
    record: sourceManifest.targets?.[target],
    schemaVersion: sourceManifest.schemaVersion,
    target,
  };
  if (stableJson(packagedManifest) !== stableJson(expectedSubset)) {
    throw new Error("Packaged FFmpeg manifest differs from the reviewed target subset");
  }
}

async function executePackagedFfmpegVerification(packagedResourcesRoot, target) {
  try {
    const { verifyRuntimeFromCli } = await import(
      "./verify-ffmpeg-runtime.mjs"
    );
    await verifyRuntimeFromCli([
      "--target",
      target,
      "--packaged-root",
      packagedResourcesRoot,
    ]);
  } catch (error) {
    throw new Error(`Packaged FFmpeg runtime verification failed: ${errorMessage(error)}`);
  }
}

async function assertExactRegularFileSet(root, expectedPaths, label) {
  let entries;
  try {
    entries = await findFilesystemEntries(root);
  } catch (error) {
    throw new Error(`${label} is missing or unreadable: ${errorMessage(error)}`);
  }
  const actualPaths = entries
    .map((entry) => normalizeArchiveEntry(relative(root, entry.path)))
    .sort(compareUtf8);
  const expected = [...expectedPaths].sort(compareUtf8);
  if (
    entries.some((entry) => entry.type !== "file") ||
    JSON.stringify(actualPaths) !== JSON.stringify(expected)
  ) {
    throw new Error(`${label} has an unexpected file set: ${actualPaths.join(", ")}`);
  }
}

async function verifyPackagedTemplateCatalog(templatesRoot) {
  const manifestPaths = await findFiles(
    join(templatesRoot, "builtin"),
    (path) => basename(path) === "manifest.json",
  );
  if (manifestPaths.length !== 31) {
    throw new Error(`Packaged template catalog must contain 31 manifests, found ${manifestPaths.length}`);
  }

  const identities = new Set();
  const referencedBlobs = new Map();
  for (const manifestPath of manifestPaths) {
    let manifest;
    try {
      manifest = parseTemplateManifest(JSON.parse(await readFile(manifestPath, "utf8")));
    } catch (error) {
      throw new Error(`Packaged template manifest is invalid: ${errorMessage(error)}`);
    }
    const expectedManifestPath = join(
      templatesRoot,
      "builtin",
      manifest.id,
      manifest.version,
      manifest.digest,
      "manifest.json",
    );
    if (resolve(manifestPath) !== resolve(expectedManifestPath)) {
      throw new Error(`Packaged template manifest path is not canonical: ${manifest.id}`);
    }
    const identity = `${manifest.id}\0${manifest.version}`;
    if (identities.has(identity)) {
      throw new Error(`Packaged template identity is duplicated: ${manifest.id}`);
    }
    identities.add(identity);
    if (await computeTemplateBundleDigest(manifest) !== manifest.digest) {
      throw new Error(`Packaged template digest is invalid: ${manifest.id}`);
    }
    for (const file of manifest.files) {
      const previousSize = referencedBlobs.get(file.sha256);
      if (previousSize !== undefined && previousSize !== file.size) {
        throw new Error(`Packaged template blob size is contradictory: ${file.sha256}`);
      }
      referencedBlobs.set(file.sha256, file.size);
    }
  }

  const blobRoot = join(templatesRoot, "blobs", "sha256");
  const expectedBlobPaths = [...referencedBlobs.keys()].map(
    (sha256) => `${sha256.slice(0, 2)}/${sha256}`,
  );
  await assertExactRegularFileSet(blobRoot, expectedBlobPaths, "packaged template blobs");
  for (const [sha256, size] of referencedBlobs) {
    const blob = await readFile(join(blobRoot, sha256.slice(0, 2), sha256));
    if (blob.byteLength !== size || createHash("sha256").update(blob).digest("hex") !== sha256) {
      throw new Error(`Packaged template blob failed verification: ${sha256}`);
    }
  }
}

function stableJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort(compareUtf8)
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function smokeUnpackedApplication(packageRoot, context, runtimeTarget, privateWindowsPreview) {
  const executable = await findUnpackedExecutable(
    packageRoot,
    context.platform,
  );
  const archivePath = archiveForExecutable(executable, context.platform);
  await verifyPackage(packageRoot, archivePath, { runtimeTarget });
  const expectedTemplates = await readExpectedTemplateIdentities();
  const profilePath = await mkdtemp(join(tmpdir(), "onepix-package-smoke-"));
  const output = [];
  let child;
  let smokeFailure;
  let readinessElapsedMs;
  try {
    const startupStarted = performance.now();
    child = spawn(
      executable,
      [
        "--force-color-profile=srgb",
        "--remote-debugging-port=0",
        `--user-data-dir=${profilePath}`,
      ],
      {
        detached: false,
        env: isolatedSmokeEnvironment(
          context.platform,
          profilePath,
          context.environment ?? context.env ?? {},
        ),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout.on("data", (chunk) => output.push(chunk.toString("utf8")));
    child.stderr.on("data", (chunk) => output.push(chunk.toString("utf8")));

    const spawnFailure = new Promise((_, reject) => {
      child.once("error", (error) =>
        reject(new Error(`Unable to launch unpacked app: ${errorMessage(error)}`)),
      );
    });
    await Promise.race([
      waitForRendererHealth(child, output, expectedTemplates, { privateWindowsPreview }),
      spawnFailure,
    ]);
    readinessElapsedMs = Math.max(0, Math.round(performance.now() - startupStarted));
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Unpacked app exited before the smoke window completed");
    }
    await delay(1_000);
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Unpacked app did not remain alive during the smoke window");
    }
  } catch (error) {
    smokeFailure = error;
  }

  let cleanupFailure;
  if (child !== undefined) {
    try {
      await terminateProcessTree(child, context.platform, privateWindowsPreview);
    } catch (error) {
      cleanupFailure = error;
    }
  }
  if (cleanupFailure === undefined) {
    await rm(profilePath, { force: true, recursive: true });
  } else {
    // Preserve diagnostics and let CI report the failure even if an owned child is still alive.
    child?.stdout?.destroy();
    child?.stderr?.destroy();
    child?.unref();
  }
  if (
    output.length > 0 &&
    (smokeFailure !== undefined || cleanupFailure !== undefined)
  ) {
    process.stderr.write(output.join(""));
  }
  if (smokeFailure !== undefined && cleanupFailure !== undefined) {
    throw new AggregateError(
      [smokeFailure, cleanupFailure],
      `Unpacked smoke and cleanup failed; profile retained at ${profilePath}: ${errorMessage(smokeFailure)}; cleanup: ${errorMessage(cleanupFailure)}`,
    );
  }
  if (cleanupFailure !== undefined) {
    throw new Error(
      `Unpacked smoke cleanup failed; profile retained at ${profilePath}: ${errorMessage(cleanupFailure)}`,
    );
  }
  if (smokeFailure !== undefined) {
    throw smokeFailure;
  }
  console.log(`Native unpacked-app smoke passed for ${executable}; readiness_ms=${readinessElapsedMs} readiness_budget_ms=${privateWindowsPreview ? PRIVATE_WINDOWS_PREVIEW_SMOKE_TIMEOUT_MS : SMOKE_TIMEOUT_MS}.`);
}

export function isolatedSmokeEnvironment(platform, profilePath, environment) {
  if (
    platform !== "darwin" &&
    platform !== "linux" &&
    platform !== "win32"
  ) {
    throw new TypeError("Packaged smoke platform is unsupported");
  }
  if (
    typeof profilePath !== "string" ||
    !isAbsolute(profilePath) ||
    profilePath.includes("\0")
  ) {
    throw new TypeError("Packaged smoke home is invalid");
  }
  return Object.freeze({
    ...environment,
    ...(platform === "darwin" ? { CFFIXED_USER_HOME: profilePath } : {}),
    ELECTRON_ENABLE_LOGGING: "1",
    HOME: profilePath,
    USERPROFILE: profilePath,
  });
}

async function readExpectedTemplateIdentities() {
  const manifests = await findFiles(
    join(sourceResourcesRoot, "templates", "builtin"),
    (path) => basename(path) === "manifest.json",
  );
  const identities = await Promise.all(
    manifests.map(async (path) => {
      let manifest;
      try {
        manifest = JSON.parse(await readFile(path, "utf8"));
      } catch (error) {
        throw new Error(
          `Unable to read expected template identity ${relative(repositoryRoot, path)}: ${errorMessage(error)}`,
        );
      }
      if (
        typeof manifest?.id !== "string" ||
        typeof manifest?.version !== "string" ||
        typeof manifest?.digest !== "string"
      ) {
        throw new Error(`Expected template manifest has no immutable identity: ${path}`);
      }
      return {
        digest: manifest.digest,
        id: manifest.id,
        version: manifest.version,
      };
    }),
  );
  identities.sort((left, right) =>
    compareUtf8(
      `${left.id}\0${left.version}\0${left.digest}`,
      `${right.id}\0${right.version}\0${right.digest}`,
    )
  );
  if (identities.length !== 31) {
    throw new Error(
      `Expected source catalog to contain 31 template identities, found ${identities.length}`,
    );
  }
  return identities;
}

async function hashRuntimeFont(path, expectedBytes) {
  const assertMetadata = metadata => {
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1 || metadata.size !== expectedBytes) {
      throw new Error("Runtime fonts must preserve protected bytes in real single-link files");
    }
  };
  const before = await lstat(path);
  assertMetadata(before);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    assertMetadata(opened);
    if (!sameAgentSkillFileIdentity(before, opened)) throw new Error("Runtime font identity changed");
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let size = 0;
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, expectedBytes - size + 1), size);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (size > expectedBytes) throw new Error("Runtime font bytes exceed their protected length");
      hash.update(buffer.subarray(0, bytesRead));
    }
    const [afterOpen, afterPath] = await Promise.all([handle.stat(), lstat(path)]);
    assertMetadata(afterOpen);
    assertMetadata(afterPath);
    if (size !== expectedBytes || !sameAgentSkillFileIdentity(before, afterOpen) || !sameAgentSkillFileIdentity(before, afterPath)) {
      throw new Error("Runtime font bytes changed during verification");
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

async function verifyPackagedRuntimeFonts(packagedResourcesRoot) {
  const source = await assertPhysicalAgentSkillRoot(repositoryRoot, ["resources", "fonts"], "Runtime fonts source");
  const packaged = await assertPhysicalAgentSkillRoot(packagedResourcesRoot, ["fonts"], "Runtime fonts");
  await assertExactRegularFileSet(packaged.root, REQUIRED_RUNTIME_FONTS.map(font => font.file), "Runtime fonts");
  for (const font of REQUIRED_RUNTIME_FONTS) {
    const [sourceDigest, packagedDigest] = await Promise.all([
      hashRuntimeFont(join(source.root, font.file), font.bytes),
      hashRuntimeFont(join(packaged.root, font.file), font.bytes),
    ]);
    if (sourceDigest !== font.sha256 || packagedDigest !== font.sha256) {
      throw new Error(`Runtime font bytes differ from their protected source: ${font.file}`);
    }
  }
  await recheckPhysicalAgentSkillDirectories(source.identities, "Runtime fonts source");
  await recheckPhysicalAgentSkillDirectories(packaged.identities, "Runtime fonts");
}

async function verifyPackagedTask16Resources(packagedResourcesRoot) {
  await verifyPackagedRuntimeFonts(packagedResourcesRoot);
  await compareResourceTrees(
    join(sourceResourcesRoot, "templates"),
    join(packagedResourcesRoot, "templates"),
    "production templates",
  );
  const packagedFontLicenses = join(packagedResourcesRoot, "licenses", "fonts");
  const entries = await findFilesystemEntries(packagedFontLicenses);
  const actualNames = entries
    .map((entry) => normalizeArchiveEntry(relative(packagedFontLicenses, entry.path)))
    .sort(compareUtf8);
  const expectedNames = [
    "LICENSE.json",
    "OFL.txt",
    "lxgw-marker-gothic-OFL.txt",
    "ma-shan-zheng-OFL.txt",
    "smiley-sans-OFL.txt",
    "zcool-kuaile-OFL.txt",
    "zhuque-fangsong-OFL.txt",
  ];
  if (
    entries.some((entry) => entry.type !== "file") ||
    JSON.stringify(actualNames) !== JSON.stringify(expectedNames)
  ) {
    throw new Error(
      `Packaged font licenses differ from the sealed file set: ${actualNames.join(", ")}`,
    );
  }
  for (const name of expectedNames) {
    const [source, packaged] = await Promise.all([
      readFile(join(sourceResourcesRoot, "fonts", name)),
      readFile(join(packagedFontLicenses, name)),
    ]);
    if (!source.equals(packaged)) {
      throw new Error(`Packaged font license differs from source: ${name}`);
    }
  }
  for (const name of ["THIRD_PARTY_NOTICES.md", "third-party.cdx.json"]) {
    const [source, packaged] = await Promise.all([
      readFile(join(sourceResourcesRoot, "third-party", "release", name)),
      readFile(join(packagedResourcesRoot, "licenses", name)),
    ]);
    if (!source.equals(packaged)) {
      throw new Error(`Packaged release inventory differs from source: ${name}`);
    }
  }
}

async function compareResourceTrees(sourceRoot, packagedRoot, label) {
  const [sourceEntries, packagedEntries] = await Promise.all([
    findFilesystemEntries(sourceRoot),
    findFilesystemEntries(packagedRoot),
  ]);
  if (
    sourceEntries.some((entry) => entry.type !== "file") ||
    packagedEntries.some((entry) => entry.type !== "file")
  ) {
    throw new Error(`The ${label} tree must contain only real files`);
  }
  const sourceFiles = sourceEntries
    .map((entry) => normalizeArchiveEntry(relative(sourceRoot, entry.path)))
    .sort(compareUtf8);
  const packagedFiles = packagedEntries
    .map((entry) => normalizeArchiveEntry(relative(packagedRoot, entry.path)))
    .sort(compareUtf8);
  if (JSON.stringify(sourceFiles) !== JSON.stringify(packagedFiles)) {
    throw new Error(`Packaged ${label} file set differs from source`);
  }
  for (const path of sourceFiles) {
    const [source, packaged] = await Promise.all([
      readFile(join(sourceRoot, path)),
      readFile(join(packagedRoot, path)),
    ]);
    if (!source.equals(packaged)) {
      throw new Error(`Packaged ${label} file differs from source: ${path}`);
    }
  }
}

function isCanonicalAgentSkillSegment(segment) {
  return typeof segment === "string" &&
    segment.length > 0 &&
    segment !== "." &&
    segment !== ".." &&
    !segment.includes("/") &&
    !segment.includes("\\") &&
    !segment.includes("\u0000");
}

function sameAgentSkillFileIdentity(left, right) {
  return left.dev === right.dev &&
    left.ino === right.ino &&
    left.nlink === right.nlink &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs;
}

function assertAgentSkillFileMetadata(metadata) {
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.nlink !== 1 ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size < 0
  ) {
    throw new Error("agent skill tree must contain only real single-link files");
  }
  if (metadata.size > MAXIMUM_AGENT_SKILL_BYTES) {
    throw new Error("agent skill file exceeds byte limit");
  }
}

async function assertPhysicalAgentSkillDirectory(path, label) {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new Error(`${label} path must contain only physical directories`);
  }
  return metadata;
}

async function assertPhysicalAgentSkillRoot(anchor, segments, label) {
  if (
    typeof anchor !== "string" ||
    !isAbsolute(anchor) ||
    anchor.includes("\u0000") ||
    resolve(anchor) !== anchor ||
    segments.some((segment) => !isCanonicalAgentSkillSegment(segment))
  ) {
    throw new Error(`${label} path must contain only physical directories`);
  }
  const identities = [];
  let current = anchor;
  identities.push({
    metadata: await assertPhysicalAgentSkillDirectory(current, label),
    path: current,
  });
  for (const segment of segments) {
    current = join(current, segment);
    identities.push({
      metadata: await assertPhysicalAgentSkillDirectory(current, label),
      path: current,
    });
  }
  return { identities, root: current };
}

function sameAgentSkillDirectoryIdentity(left, right) {
  return left.dev === right.dev &&
    left.ino === right.ino &&
    left.nlink === right.nlink &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs;
}

async function recheckPhysicalAgentSkillDirectories(identities, label) {
  for (const identity of identities) {
    const current = await assertPhysicalAgentSkillDirectory(identity.path, label);
    if (!sameAgentSkillDirectoryIdentity(identity.metadata, current)) {
      throw new Error(`${label} path identity changed`);
    }
  }
}

async function collectAgentSkillTree(root, label, dependencies = {}) {
  const records = [];
  const directoryIdentities = [];
  const state = { entries: 0 };
  async function visit(directory, segments, depth) {
    if (depth > MAXIMUM_PACKAGE_DEPTH) {
      throw new Error("agent skill tree exceeds depth limit");
    }
    const before = await assertPhysicalAgentSkillDirectory(directory, label);
    directoryIdentities.push({ metadata: before, path: directory });
    const entries = await readProviderCoreBoundedPackageDirectory(
      directory,
      state,
      { openDirectory: dependencies.openDirectory },
    );
    for (const entry of entries) {
      if (!isCanonicalAgentSkillSegment(entry.name)) {
        throw new Error("agent skill path segment is not canonical POSIX");
      }
      const childSegments = [...segments, entry.name];
      const relativePath = childSegments.join("/");
      if (
        posix.normalize(relativePath) !== relativePath ||
        relativePath.split("/").some((segment) =>
          !isCanonicalAgentSkillSegment(segment))
      ) {
        throw new Error("agent skill path segment is not canonical POSIX");
      }
      const path = join(root, ...childSegments);
      const metadata = await lstat(path);
      if (metadata.isSymbolicLink()) {
        throw new Error("agent skill tree must contain only real files and directories");
      }
      if (metadata.isDirectory()) {
        records.push({ path: relativePath, type: "directory" });
        await visit(path, childSegments, depth + 1);
      } else if (metadata.isFile()) {
        records.push({ path: relativePath, type: "file" });
      } else {
        throw new Error("agent skill tree must contain only real files and directories");
      }
    }
  }
  await visit(root, [], 0);
  await recheckPhysicalAgentSkillDirectories(directoryIdentities, label);
  records.sort((left, right) =>
    compareUtf8(`${left.type}\0${left.path}`, `${right.type}\0${right.path}`)
  );
  return { directoryIdentities, entries: records };
}

async function hashAgentSkillFile(path, dependencies = {}, keepOpen = false) {
  const before = await lstat(path);
  assertAgentSkillFileMetadata(before);
  const noFollow = typeof constants.O_NOFOLLOW === "number"
    ? constants.O_NOFOLLOW
    : 0;
  const handle = await (dependencies.openFile ?? open)(
    path,
    constants.O_RDONLY | noFollow,
  );
  let retained = false;
  try {
    const opened = await handle.stat();
    assertAgentSkillFileMetadata(opened);
    if (!sameAgentSkillFileIdentity(before, opened)) {
      throw new Error("agent skill file identity changed");
    }
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let observedSize = 0;
    while (true) {
      const maximumRead = Math.min(
        buffer.byteLength,
        MAXIMUM_AGENT_SKILL_BYTES - observedSize + 1,
      );
      const { bytesRead } = await handle.read(
        buffer,
        0,
        maximumRead,
        observedSize,
      );
      if (bytesRead === 0) break;
      observedSize += bytesRead;
      if (observedSize > MAXIMUM_AGENT_SKILL_BYTES) {
        throw new Error("agent skill file exceeds byte limit");
      }
      hash.update(buffer.subarray(0, bytesRead));
    }
    const [afterOpen, afterPath] = await Promise.all([
      handle.stat(),
      lstat(path),
    ]);
    assertAgentSkillFileMetadata(afterOpen);
    assertAgentSkillFileMetadata(afterPath);
    if (
      observedSize !== before.size ||
      !sameAgentSkillFileIdentity(before, afterOpen) ||
      !sameAgentSkillFileIdentity(before, afterPath)
    ) {
      throw new Error("agent skill file identity changed");
    }
    retained = keepOpen;
    return {
      digest: hash.digest("hex"),
      handle: keepOpen ? handle : undefined,
      identity: afterPath,
      path,
      size: observedSize,
    };
  } finally {
    if (!retained) await handle.close().catch(() => undefined);
  }
}

function agentSkillInventory(tree) {
  return tree.entries.map(({ path, type }) => `${type}:${path}`);
}

function assertSameAgentSkillInventory(...trees) {
  const expected = JSON.stringify(agentSkillInventory(trees[0]));
  if (trees.some((tree) => JSON.stringify(agentSkillInventory(tree)) !== expected)) {
    throw new Error("agent skill resource snapshot changed");
  }
}

function assertSameAgentSkillDirectorySnapshots(first, second) {
  const firstByPath = new Map(first.map((identity) => [identity.path, identity.metadata]));
  const secondByPath = new Map(second.map((identity) => [identity.path, identity.metadata]));
  if (
    firstByPath.size !== secondByPath.size ||
    [...firstByPath].some(([path, metadata]) => {
      const current = secondByPath.get(path);
      return current === undefined ||
        !sameAgentSkillDirectoryIdentity(metadata, current);
    })
  ) {
    throw new Error("agent skill resource snapshot changed");
  }
}

async function assertOpenAgentSkillFileUnchanged(snapshot) {
  const [opened, current] = await Promise.all([
    snapshot.handle.stat(),
    lstat(snapshot.path),
  ]);
  assertAgentSkillFileMetadata(opened);
  assertAgentSkillFileMetadata(current);
  if (
    !sameAgentSkillFileIdentity(snapshot.identity, opened) ||
    !sameAgentSkillFileIdentity(snapshot.identity, current)
  ) {
    throw new Error("agent skill resource snapshot changed");
  }
}

function canonicalCompiledSkillInventoryJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Compiled Skill inventory contains an invalid number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalCompiledSkillInventoryJson).join(",")}]`;
  if (typeof value !== "object") throw new TypeError("Compiled Skill inventory contains an invalid value");
  return `{${Object.keys(value).sort(compareUtf8).map((key) =>
    `${JSON.stringify(key)}:${canonicalCompiledSkillInventoryJson(value[key])}`
  ).join(",")}}`;
}

function isCompiledSkillDigest(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function parseCompiledSkillInventory(raw) {
  if (
    raw === null ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).length !== 3 ||
    raw.schema_version !== 2 ||
    !Array.isArray(raw.entries) ||
    !isCompiledSkillDigest(raw.inventory_digest)
  ) throw new Error("Compiled Skill inventory is invalid");
  const expectedDigest = createHash("sha256")
    .update(canonicalCompiledSkillInventoryJson({ entries: raw.entries, schema_version: 2 }))
    .digest("hex");
  if (raw.inventory_digest !== expectedDigest) throw new Error("Compiled Skill inventory digest is invalid");
  const identities = new Set();
  const paths = new Set();
  for (const entry of raw.entries) {
    if (
      entry === null ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      Object.keys(entry).length !== 5 ||
      !isCompiledSkillDigest(entry.bundle_digest) ||
      typeof entry.id !== "string" ||
      typeof entry.version !== "string" ||
      (entry.source !== "bundle-v2") ||
      entry.path !== `${entry.bundle_digest}.v2.json`
    ) throw new Error("Compiled Skill inventory entry is invalid");
    const identity = `${entry.id}@${entry.version}`;
    if (identities.has(identity) || paths.has(entry.path)) {
      throw new Error("Compiled Skill inventory contains duplicate entries");
    }
    identities.add(identity);
    paths.add(entry.path);
  }
  return Object.freeze({ entries: raw.entries, inventory_digest: raw.inventory_digest, schema_version: 2 });
}

async function readCompiledSkillInventory(root) {
  const bytes = await readFile(join(root, "index.v2.json"));
  let inventory;
  try {
    inventory = parseCompiledSkillInventory(JSON.parse(bytes.toString("utf8")));
  } catch (error) {
    throw new Error(`Compiled Skill inventory is invalid: ${errorMessage(error)}`);
  }
  return Object.freeze({ bytes, inventory });
}

export async function compareCompiledAgentSkillInventory(sourceRepositoryRoot, packagedResourcesRoot) {
  const sourceRoot = join(sourceRepositoryRoot, "resources", "compiled-skills");
  const packagedRoot = join(packagedResourcesRoot, "compiled-skills");
  const [source, packaged] = await Promise.all([
    readCompiledSkillInventory(sourceRoot),
    readCompiledSkillInventory(packagedRoot),
  ]);
  if (!source.bytes.equals(packaged.bytes)) {
    throw new Error("Packaged compiled Skill index differs from reviewed inventory");
  }
  const expectedFiles = ["index.v2.json", ...source.inventory.entries.map((entry) => entry.path)];
  await Promise.all([
    assertExactRegularFileSet(sourceRoot, expectedFiles, "reviewed compiled Skill inventory"),
    assertExactRegularFileSet(packagedRoot, expectedFiles, "packaged compiled Skill inventory"),
  ]);
  const digests = Object.freeze({
    async digest(bytes) {
      return createHash("sha256").update(bytes).digest("hex");
    },
  });
  for (const entry of source.inventory.entries) {
    const [sourceBytes, packagedBytes] = await Promise.all([
      readFile(join(sourceRoot, entry.path)),
      readFile(join(packagedRoot, entry.path)),
    ]);
    if (!sourceBytes.equals(packagedBytes)) {
      throw new Error(`Packaged compiled Skill bundle differs from reviewed inventory: ${entry.path}`);
    }
    let bundle;
    try {
      bundle = JSON.parse(sourceBytes.toString("utf8"));
      await verifyCompiledSkillBundleV2(bundle, digests);
    } catch (error) {
      throw new Error(`Compiled Skill bundle is invalid: ${entry.path}: ${errorMessage(error)}`);
    }
    if (
      bundle.bundle_digest !== entry.bundle_digest ||
      bundle.manifest.id !== entry.id ||
      bundle.manifest.version !== entry.version
    ) throw new Error(`Compiled Skill bundle differs from reviewed inventory: ${entry.path}`);
  }
}

export async function compareAgentSkillResourceTrees(
  sourceRepositoryRoot,
  packagedResourcesRoot,
  dependencies = {},
) {
  const [sourcePath, packagedPath] = await Promise.all([
    assertPhysicalAgentSkillRoot(
      sourceRepositoryRoot,
      ["resources", "skills"],
      "source agent skills",
    ),
    assertPhysicalAgentSkillRoot(
      packagedResourcesRoot,
      ["skills"],
      "packaged agent skills",
    ),
  ]);
  const [sourceTree, packagedTree] = await Promise.all([
    collectAgentSkillTree(sourcePath.root, "source agent skills", dependencies),
    collectAgentSkillTree(packagedPath.root, "packaged agent skills", dependencies),
  ]);
  if (JSON.stringify(agentSkillInventory(sourceTree)) !==
    JSON.stringify(agentSkillInventory(packagedTree))) {
    throw new Error("Packaged agent skills file set differs from source");
  }
  await Promise.all([
    recheckPhysicalAgentSkillDirectories(sourcePath.identities, "source agent skills"),
    recheckPhysicalAgentSkillDirectories(packagedPath.identities, "packaged agent skills"),
  ]);
  const firstFiles = new Map();
  for (const entry of sourceTree.entries) {
    if (entry.type !== "file") continue;
    const source = await hashAgentSkillFile(
      join(sourcePath.root, ...entry.path.split("/")),
      dependencies,
    );
    const packaged = await hashAgentSkillFile(
      join(packagedPath.root, ...entry.path.split("/")),
      dependencies,
    );
    if (source.size !== packaged.size || source.digest !== packaged.digest) {
      throw new Error(`Packaged agent skills file differs from source: ${entry.path}`);
    }
    firstFiles.set(entry.path, { packaged, source });
  }
  const [finalSourcePath, finalPackagedPath] = await Promise.all([
    assertPhysicalAgentSkillRoot(
      sourceRepositoryRoot,
      ["resources", "skills"],
      "source agent skills",
    ),
    assertPhysicalAgentSkillRoot(
      packagedResourcesRoot,
      ["skills"],
      "packaged agent skills",
    ),
  ]);
  assertSameAgentSkillDirectorySnapshots(
    sourcePath.identities,
    finalSourcePath.identities,
  );
  assertSameAgentSkillDirectorySnapshots(
    packagedPath.identities,
    finalPackagedPath.identities,
  );
  const [finalSourceTree, finalPackagedTree] = await Promise.all([
    collectAgentSkillTree(
      finalSourcePath.root,
      "source agent skills",
      dependencies,
    ),
    collectAgentSkillTree(
      finalPackagedPath.root,
      "packaged agent skills",
      dependencies,
    ),
  ]);
  assertSameAgentSkillInventory(
    sourceTree,
    packagedTree,
    finalSourceTree,
    finalPackagedTree,
  );
  assertSameAgentSkillDirectorySnapshots(
    sourceTree.directoryIdentities,
    finalSourceTree.directoryIdentities,
  );
  assertSameAgentSkillDirectorySnapshots(
    packagedTree.directoryIdentities,
    finalPackagedTree.directoryIdentities,
  );
  const retainedFiles = [];
  try {
    for (const entry of finalSourceTree.entries) {
      if (entry.type !== "file") continue;
      const source = await hashAgentSkillFile(
        join(finalSourcePath.root, ...entry.path.split("/")),
        dependencies,
        true,
      );
      retainedFiles.push(source);
      const packaged = await hashAgentSkillFile(
        join(finalPackagedPath.root, ...entry.path.split("/")),
        dependencies,
        true,
      );
      retainedFiles.push(packaged);
      const first = firstFiles.get(entry.path);
      if (
        first === undefined ||
        source.size !== packaged.size ||
        source.digest !== packaged.digest ||
        source.size !== first.source.size ||
        source.digest !== first.source.digest ||
        packaged.size !== first.packaged.size ||
        packaged.digest !== first.packaged.digest
      ) {
        throw new Error("agent skill resource snapshot changed");
      }
    }
    for (const snapshot of retainedFiles) {
      await assertOpenAgentSkillFileUnchanged(snapshot);
    }
    await Promise.all([
      recheckPhysicalAgentSkillDirectories(
        finalSourcePath.identities,
        "source agent skills",
      ),
      recheckPhysicalAgentSkillDirectories(
        finalPackagedPath.identities,
        "packaged agent skills",
      ),
      recheckPhysicalAgentSkillDirectories(
        finalSourceTree.directoryIdentities,
        "source agent skills",
      ),
      recheckPhysicalAgentSkillDirectories(
        finalPackagedTree.directoryIdentities,
        "packaged agent skills",
      ),
    ]);
  } finally {
    await Promise.all(retainedFiles.map(({ handle }) =>
      handle.close().catch(() => undefined)));
  }
}

function archiveForExecutable(executable, platform) {
  return platform === "win32"
    ? resolve(executable, "..", "resources", "app.asar")
    : resolve(executable, "..", "..", "Resources", "app.asar");
}

async function findUnpackedExecutable(packageRoot, platform) {
  const candidates = await findFiles(packageRoot, (path) => {
    if (platform === "win32") {
      return basename(path).toLowerCase() === "onepix.exe";
    }
    return basename(path) === "onePix" && path.includes(`${sep}Contents${sep}MacOS${sep}`);
  });
  if (candidates.length !== 1) {
    throw new Error(`Expected one unpacked native executable, found ${candidates.length}`);
  }
  const executable = candidates[0];
  if (platform !== "win32" && ((await stat(executable)).mode & 0o111) === 0) {
    throw new Error(`Unpacked executable is not executable: ${executable}`);
  }
  return executable;
}

export async function waitForRendererHealth(
  child,
  output,
  expectedTemplates,
  dependencies = {},
) {
  const currentTime = dependencies.now ?? Date.now;
  const request = dependencies.fetch ?? fetch;
  const wait = dependencies.delay ?? delay;
  const evaluate = dependencies.evaluateRendererProbe ?? evaluateRendererProbe;
  const validate = dependencies.validateRendererProbe ?? validateRendererProbe;
  const maximumStartupMs = dependencies.privateWindowsPreview === true
    ? PRIVATE_WINDOWS_PREVIEW_SMOKE_TIMEOUT_MS : SMOKE_TIMEOUT_MS;
  const startupTimeoutMs = dependencies.startupTimeoutMs === undefined
    ? maximumStartupMs : dependencies.startupTimeoutMs;
  if (!Number.isSafeInteger(startupTimeoutMs) || startupTimeoutMs <= 0 || startupTimeoutMs > maximumStartupMs) {
    throw new TypeError("Packaged startup readiness timeout is invalid");
  }
  const deadline = currentTime() + startupTimeoutMs;
  let lastProbeError = "DevTools endpoint has not appeared";
  let targetObservation;
  while (currentTime() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Unpacked app exited before renderer health: ${output.join("")}`);
    }
    try {
      const port = parseDevToolsPort(output.join(""));
      if (port === undefined) {
        throw new Error("DevTools endpoint has not appeared");
      }
      const response = await request(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (!response.ok) {
        throw new Error(`DevTools target list returned ${response.status}`);
      }
      const targets = await response.json();
      const target = selectSoleTrustedRendererTarget(targets);
      const settled = settleRendererTarget(
        targetObservation,
        target,
        currentTime(),
      );
      targetObservation = settled.observation;
      if (settled.target !== undefined) {
        const probe = await evaluate(
          settled.target.webSocketDebuggerUrl,
        );
        validate(probe, expectedTemplates);
        return;
      }
      lastProbeError = (target === undefined
        ? "DevTools target list must contain exactly one page target and it must be the trusted Renderer"
        : "Trusted Renderer target has not settled") + `; ${rendererTargetDiagnostic(targets)}`;
    } catch (error) {
      lastProbeError = error instanceof Error ? error.message : String(error);
    }
    const remaining = deadline - currentTime();
    if (remaining > 0) {
      await wait(Math.min(RENDERER_SETTLE_MS, remaining));
    }
  }
  throw new Error(
    `Timed out waiting for unpacked renderer health (${lastProbeError}): ${output.join("")}`,
  );
}

function rendererTargetDiagnostic(targets) {
  const pages = Array.isArray(targets)
    ? targets.filter((candidate) => candidate?.type === "page")
    : undefined;
  const hasID = (target) => typeof target.id === "string" && target.id.length > 0;
  const validDebuggerUrl = (target) => {
    if (typeof target.webSocketDebuggerUrl !== "string") return false;
    try {
      return ["ws:", "wss:"].includes(new URL(target.webSocketDebuggerUrl).protocol);
    } catch {
      return false;
    }
  };
  const classify = (target) => {
    if (target.url === TRUSTED_APP_URL) return "trustedRenderer";
    if (typeof target.url === "string" && target.url.startsWith(`${TRUSTED_APP_URL}#`)) return "onepixAppHash";
    if (target.url === "about:blank") return "aboutBlank";
    if (typeof target.url !== "string" || target.url.length > 2_048) return "unknown";
    try {
      const protocol = new URL(target.url).protocol;
      if (protocol === "file:") return "otherFile";
      if (["http:", "https:", "ws:", "wss:", "ftp:"].includes(protocol)) return "network";
    } catch {
      // Arbitrary URL text must never enter the diagnostic.
    }
    return "unknown";
  };
  let reason = "ready";
  if (pages === undefined) reason = "not_array";
  else if (pages.length !== 1) reason = "page_count";
  else if (pages[0].url !== TRUSTED_APP_URL) reason = "untrusted_url";
  else if (!hasID(pages[0])) reason = "missing_id";
  else if (!validDebuggerUrl(pages[0])) reason = "invalid_debugger_url";
  const summary = {
    pageCount: pages?.length ?? null,
    pages: (pages ?? []).slice(0, 8).map((target) => ({
      classification: classify(target), hasID: hasID(target), validDebuggerUrl: validDebuggerUrl(target),
    })),
    truncated: (pages?.length ?? 0) > 8,
  };
  return `selection_reason=${reason} target_summary=${JSON.stringify(summary)}`;
}

export function selectSoleTrustedRendererTarget(targets) {
  if (!Array.isArray(targets)) return undefined;
  const pages = targets.filter((candidate) => candidate?.type === "page");
  if (pages.length !== 1) return undefined;
  const [target] = pages;
  if (
    target?.url !== TRUSTED_APP_URL ||
    typeof target.id !== "string" ||
    target.id.length === 0 ||
    typeof target.webSocketDebuggerUrl !== "string"
  ) {
    return undefined;
  }
  try {
    const debuggerUrl = new URL(target.webSocketDebuggerUrl);
    if (debuggerUrl.protocol !== "ws:" && debuggerUrl.protocol !== "wss:") {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return target;
}

export function settleRendererTarget(observation, target, now) {
  if (target === undefined) {
    return { observation: undefined, target: undefined };
  }
  const identity = [target.id, target.url, target.webSocketDebuggerUrl].join("\0");
  if (observation === undefined || observation.identity !== identity) {
    return {
      observation: { firstSeenAt: now, identity },
      target: undefined,
    };
  }
  return {
    observation,
    target: now - observation.firstSeenAt >= RENDERER_SETTLE_MS ? target : undefined,
  };
}

export function parseDevToolsPort(output) {
  const match = output.match(
    /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\//u,
  );
  if (match === null) {
    return undefined;
  }
  const port = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(port) && port >= 1 && port <= 65_535 ? port : undefined;
}

function parseRendererProbeProgress(payload) {
  if (typeof payload !== "string" || Buffer.byteLength(payload) > 1_024) return undefined;
  try {
    const value = JSON.parse(payload);
    if (value === null || typeof value !== "object" || Array.isArray(value) ||
        JSON.stringify(value) !== payload || Object.keys(value).sort().join("\n") !== [
          "documentReadyState", "healthApiAvailable", "healthState", "schema_version", "stage", "templatesApiAvailable", "templatesState", "workbenchReady",
        ].join("\n") || value.schema_version !== 1 ||
        !["evaluation_started", "health_pending", "health_ready", "health_failed", "templates_pending", "templates_ready", "templates_failed", "complete"].includes(value.stage) ||
        !["loading", "interactive", "complete", "unknown"].includes(value.documentReadyState) ||
        !["not_started", "pending", "ready", "failed"].includes(value.healthState) ||
        !["not_started", "pending", "ready", "failed"].includes(value.templatesState) ||
        typeof value.healthApiAvailable !== "boolean" || typeof value.templatesApiAvailable !== "boolean" ||
        typeof value.workbenchReady !== "boolean") return undefined;
    return value;
  } catch {
    return undefined;
  }
}

export async function evaluateRendererProbe(webSocketDebuggerUrl, dependencies = {}) {
  const WebSocketImplementation = dependencies.WebSocket ?? globalThis.WebSocket;
  const schedule = dependencies.setTimeout ?? setTimeout;
  const cancel = dependencies.clearTimeout ?? clearTimeout;
  if (typeof WebSocketImplementation !== "function") {
    throw new Error("This Node runtime does not provide WebSocket for the CDP smoke probe");
  }
  const progressBinding = `__onepixPackageSmokeProgress${++rendererProbeSequence}`;
  const expression = `
    (async () => {
      const candidate = globalThis;
      let healthState = "not_started";
      let templatesState = "not_started";
      const progress = (stage) => {
        try {
          const readyState = candidate.document.readyState;
          candidate[${JSON.stringify(progressBinding)}]?.(JSON.stringify({
            schema_version: 1,
            stage,
            documentReadyState: ["loading", "interactive", "complete"].includes(readyState) ? readyState : "unknown",
            healthApiAvailable: typeof candidate.onePix?.health?.get === "function",
            templatesApiAvailable: typeof candidate.onePix?.templates?.list === "function",
            workbenchReady: candidate.document.querySelector('main[data-onepix-workbench="ready"]')?.textContent?.trim().length > 0,
            healthState,
            templatesState,
          }));
        } catch {}
      };
      progress("evaluation_started");
      let health;
      let templates = [];
      try {
        healthState = "pending";
        progress("health_pending");
        await candidate.onePix?.health?.get();
        health = { ok: true };
        healthState = "ready";
        progress("health_ready");
      } catch (error) {
        health = { ok: false, message: String(error) };
        healthState = "failed";
        progress("health_failed");
      }
      try {
        templatesState = "pending";
        progress("templates_pending");
        const listedTemplates = await candidate.onePix?.templates?.list();
        templates = Array.isArray(listedTemplates)
          ? listedTemplates
              .map(({ digest, id, version }) => ({ digest, id, version }))
              .sort((left, right) => {
                const leftKey = [left.id, left.version, left.digest].join("\\0");
                const rightKey = [right.id, right.version, right.digest].join("\\0");
                return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
              })
          : [];
        templatesState = "ready";
        progress("templates_ready");
      } catch {
        templates = [];
        templatesState = "failed";
        progress("templates_failed");
      }
      progress("complete");
      return {
        apiKeys: Object.keys(candidate.onePix ?? {}).sort(),
        electron: typeof candidate.electron,
        health,
        ipcRenderer: typeof candidate.ipcRenderer,
        process: typeof candidate.process,
        require: typeof candidate.require,
        templates,
        title: candidate.document.title,
        url: candidate.location.href,
        workbenchReady:
          candidate.document.querySelector('main[data-onepix-workbench="ready"]')
            ?.textContent?.trim().length > 0,
      };
    })()
  `;
  const socket = new WebSocketImplementation(webSocketDebuggerUrl);

  return new Promise((resolveProbe, rejectProbe) => {
    let settled = false;
    let socketOpened = false;
    let socketClosed = false;
    let evaluationSent = false;
    let bindingState = "not_requested";
    let rendererProgress;
    const diagnostic = () => `socketOpened=${socketOpened} socketClosed=${socketClosed} ` +
      `evaluationSent=${evaluationSent} binding=${bindingState} renderer_stage=${rendererProgress?.stage ?? "unavailable"} ` +
      `renderer_status=${JSON.stringify(rendererProgress ?? null)}`;
    const finish = (complete) => {
      if (settled) {
        return;
      }
      settled = true;
      cancel(timeout);
      try {
        socket.close();
      } catch {
        // The peer may already have closed after process failure.
      }
      complete();
    };
    const timeout = schedule(
      () => {
        const error = new Error(`CDP Renderer probe timed out: ${diagnostic()}`);
        finish(() => rejectProbe(error));
      },
      CDP_TIMEOUT_MS,
    );
    socket.addEventListener(
      "open",
      () => {
        socketOpened = true;
        bindingState = "pending";
        try {
          socket.send(JSON.stringify({ id: 2, method: "Runtime.addBinding", params: { name: progressBinding } }));
        } catch {
          bindingState = "failed";
        }
        evaluationSent = true;
        socket.send(
          JSON.stringify({
            id: 1,
            method: "Runtime.evaluate",
            params: { awaitPromise: true, expression, returnByValue: true },
          }),
        );
      },
      { once: true },
    );
    socket.addEventListener("message", (event) => {
      try {
        if (typeof event.data !== "string") {
          throw new Error("CDP Renderer probe returned non-text data");
        }
        const message = JSON.parse(event.data);
        if (message?.method === "Runtime.bindingCalled" && message.params?.name === progressBinding) {
          rendererProgress = parseRendererProbeProgress(message.params.payload) ?? rendererProgress;
          return;
        }
        if (message?.id === 2) {
          bindingState = message.error === undefined ? "ready" : "failed";
          return;
        }
        if (message?.id !== 1) {
          return;
        }
        if (message.error !== undefined) {
          const code = Number.isSafeInteger(message.error?.code) ? message.error.code : "unavailable";
          throw new Error(`CDP Renderer probe failed: code=${code}; ${diagnostic()}`);
        }
        if (message.result?.exceptionDetails !== undefined) {
          throw new Error(`CDP Renderer probe evaluation threw: ${diagnostic()}`);
        }
        finish(() => resolveProbe(message.result?.result?.value));
      } catch (error) {
        finish(() => rejectProbe(error));
      }
    });
    socket.addEventListener(
      "error",
      () => {
        const error = new Error(`CDP Renderer probe connection failed: ${diagnostic()}`);
        finish(() => rejectProbe(error));
      },
      { once: true },
    );
    socket.addEventListener("close", () => { socketClosed = true; }, { once: true });
  });
}

export function validateRendererProbe(probe, expectedTemplates) {
  if (probe === null || typeof probe !== "object") {
    throw new Error("Renderer smoke probe returned no structured result");
  }
  if (probe.url !== TRUSTED_APP_URL) {
    throw new Error(`Renderer smoke probe reached an untrusted URL: ${String(probe.url)}`);
  }
  if (JSON.stringify(probe.apiKeys) !== JSON.stringify(EXPECTED_API_KEYS)) {
    throw new Error("Renderer smoke probe found an unexpected Preload API surface");
  }
  if (probe.health?.ok !== true) {
    throw new Error("Renderer smoke probe could not reach healthy Utility IPC");
  }
  if (
    !Array.isArray(expectedTemplates) ||
    expectedTemplates.length !== 31 ||
    JSON.stringify(probe.templates) !== JSON.stringify(expectedTemplates)
  ) {
    throw new Error("Renderer smoke probe found an unexpected production template catalog");
  }
  if (probe.title !== "onePix / 一素") {
    throw new Error(`Renderer smoke probe found an unexpected title: ${String(probe.title)}`);
  }
  if (probe.workbenchReady !== true) {
    throw new Error("Renderer smoke probe did not find the mounted onePix workbench");
  }
  for (const globalName of ["electron", "ipcRenderer", "process", "require"]) {
    if (probe[globalName] !== "undefined") {
      throw new Error(`Renderer smoke probe exposed forbidden global ${globalName}`);
    }
  }
}

async function terminateProcessTree(child, platform, privateWindowsPreview) {
  const exitTimeoutMs = privateWindowsPreview ? PRIVATE_WINDOWS_PREVIEW_EXIT_TIMEOUT_MS : PROCESS_EXIT_TIMEOUT_MS;
  await terminateProviderCoreProcessTree(child, {
    forceTerminationMs: exitTimeoutMs,
    gracefulTerminationMs: exitTimeoutMs,
    ownedProcessGroup: false,
    platform,
  });
}

export const createWindowsCleanupScript = createProviderCoreWindowsCleanupScript;

async function waitForChildClose(child, timeoutMs) {
  if (child.exitCode !== null) {
    return child.exitCode;
  }
  if (child.signalCode !== null) {
    return 0;
  }
  return new Promise((resolveClose) => {
    const finish = (value) => {
      clearTimeout(timeout);
      child.removeListener("close", onClose);
      child.removeListener("error", onError);
      resolveClose(value);
    };
    const onClose = (code) => finish(code ?? 0);
    const onError = () => finish(-1);
    const timeout = setTimeout(() => finish(undefined), timeoutMs);
    child.once("close", onClose);
    child.once("error", onError);
  });
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
