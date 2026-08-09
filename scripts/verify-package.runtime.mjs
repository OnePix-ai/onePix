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
import { fileURLToPath } from "node:url";

import { extractFile, getRawHeader, listPackage } from "@electron/asar";
import { parse as parseJavaScript } from "@babel/parser";
import { build as buildWithEsbuild } from "esbuild";

import {
  assertNoSensitiveProviderSource,
  M5A_PROVIDER_SOURCE_ALLOWLIST,
} from "./m5a/sensitive-source-policy.mjs";
import {
  M5A_LOCAL_TRUST_SCOPE,
  M5A_RUNTIME_TARGETS,
  isM5ACandidate,
  isM5ARelativePath,
  isM5ASha256,
  isM5ATimestamp,
} from "./m5a/evidence-schema.mjs";
import {
  createM5AEvidenceStore,
  writeM5AEvidenceAtomic,
} from "./m5a/evidence-store.mjs";
import {
  createM5AWindowsCleanupScript,
  terminateM5AProcessTree,
} from "./m5a/process-tree.mjs";
import { assertNoM5BWorkflowPackageMaterial } from "./m5b/package-material.mjs";
import { M5B_PROVIDER_SOURCE_PATHS } from "./m5b/provider-source-paths.mjs";
import { assertNoM5CPackageMaterial } from "./m5c/package-material.mjs";
import { M5C_PROVIDER_SOURCE_PATHS } from "./m5c/provider-source-paths.mjs";
import { assertNoM5DPackageMaterial } from "./m5d/package-material.mjs";
import { M5D_PROVIDER_SOURCE_PATHS } from "./m5d/provider-source-paths.mjs";
import { readExpectedDesktopPackageMetadata } from "./release/package-policy.mjs";

const REQUIRED_ASAR_ENTRIES = [
  "package.json",
  "out/main/index.js",
  "out/main/utility.js",
  "out/main/m5a-build-inputs.json",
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
const ALLOWED_ASAR_FILE = /^(?:package\.json|out\/main\/(?:index|utility)\.js|out\/main\/m5a-build-inputs\.json|out\/main\/chunks\/[A-Za-z0-9_-]+\.js|out\/preload\/index\.mjs|out\/renderer\/index\.html|out\/renderer\/assets\/[A-Za-z0-9_.-]+\.(?:css|js)|out\/renderer\/render-window\/(?:host\.(?:css|js)|index\.html))$/u;
const ALLOWED_UNPACKED_FILE = /^out\/renderer\/(?:index\.html|assets\/[A-Za-z0-9_.-]+\.(?:css|js)|render-window\/(?:host\.(?:css|js)|index\.html))$/u;
const PYTHON_SOURCE_NAME = /\.(?:py|pyc|pyd|pyo|pyw)$/iu;
const PYTHON_RUNTIME_NAME = /^(?:(?:lib)?python(?:w)?(?:\d+(?:[._]?\d+)*)?(?:\.exe|\.dll|\.dylib|\.so(?:\.\d+)*|\.zip)?|py(?:\.exe)?|pyvenv\.cfg)$/iu;
const PYTHON_RUNTIME_DIRECTORY = /^(?:__pycache__|dist-packages|site-packages)$/iu;
const PYTHON_REFERENCE = /(?:\bpythonw?(?:\d+(?:\.\d+)*)?(?:\.exe)?\b|\bpy\.exe\b|(["'`])py(?=\1|\s)|\bpy(?=\s+-[A-Za-z0-9]))/iu;
const PROVIDER_TEST_CAPABILITY =
  /(?:@onepix\/testing|provider[-_]fixture|ONEPIX_M5A_FIXTURE|fixture-secret|tests?\/fixtures?\/providers?\/|test-only-provider-http-grant|createTestOnlyProviderHttpGrant|provider-http-transport-test-seam|setProviderHttpRequestExecutorForTests|observeProviderHttpAgentSelectionForTests)/u;
const RAW_PROVIDER_MATERIAL =
  /\b(?:raw_provider_response|rawProviderResponse|raw_body|rawBody)\b\s*=/u;
const AUTHORIZATION_VALUE =
  /(?:["'`]authorization\s*:\s*(?:basic|bearer)\s+[A-Za-z0-9._~+/=-]{4,}|authorization\s*=\s*["'`]\s*(?:basic|bearer)\s+[A-Za-z0-9._~+/=-]{4,})/iu;
const KNOWN_PROVIDER_KEY =
  /(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AIzaSy[A-Za-z0-9_-]{24,}|(?:AKIA|ASIA)[A-Z0-9]{16})/u;
const GOVERNED_PROVIDER_SOURCE_PATHS = new Set([
  ...M5A_PROVIDER_SOURCE_ALLOWLIST,
  ...M5B_PROVIDER_SOURCE_PATHS,
  ...M5C_PROVIDER_SOURCE_PATHS,
  ...M5D_PROVIDER_SOURCE_PATHS,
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
const SMOKE_TIMEOUT_MS = 20_000;
const CDP_TIMEOUT_MS = 3_000;
const RENDERER_SETTLE_MS = 250;
const PROCESS_EXIT_TIMEOUT_MS = 5_000;
const TRUSTED_APP_URL = "onepix://app/index.html";
const MAXIMUM_EXTERNAL_TEXT_BYTES = 4 * 1024 * 1024;
const MAXIMUM_PACKAGE_ENTRIES = 32_768;
const MAXIMUM_PACKAGE_BYTES = 8 * 1_024 * 1_024 * 1_024;
const MAXIMUM_PACKAGE_DEPTH = 64;
const MAXIMUM_AGENT_SKILL_BYTES = 262_144;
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
  "batch",
  "health",
  "history",
  "providers",
  "resource",
  "settings",
  "task",
  "templates",
  "updates",
];
const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");
const sourceResourcesRoot = join(repositoryRoot, "resources");
const {
  computeTemplateBundleDigest,
  parseTemplateManifest,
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
      ].join("\n"),
      loader: "ts",
      resolveDir: repositoryRoot,
      sourcefile: "onepix-package-resource-validators.ts",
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
    typeof module.parseTemplateManifest !== "function"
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
    if (args.length !== 2) {
      throw new Error("Usage: node scripts/verify-package.mjs --smoke <package-root>");
    }
    await smokeUnpackedApplication(resolve(args[1]), context, runtimeTarget);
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
    await validatePackageResourceRoot(dirname(archives[0]), failures);
    try {
      await verifyPackagedM3Resources(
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
    const record = await createM5APackageEvidenceRecord({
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
      throw new TypeError("M5A package evidence path is invalid");
    }
    const store = await createM5AEvidenceStore(
      await realpath(options.repositoryRoot ?? repositoryRoot),
    );
    await writeM5AEvidenceAtomic(
      store,
      child.split(sep).join("/"),
      record,
    );
  }
  console.log(`Verified ${archives.length} app.asar archive(s) under ${packageRoot}.`);
}

async function validatePackageResourceRoot(resourcesRoot, failures) {
  const allowed = new Set([
    "app.asar",
    "app.asar.unpacked",
    "default_app.asar",
    "electron.icns",
    "elevate.exe",
    "ffmpeg",
    "licenses",
    "skills",
    "templates",
    "third-party",
    "workflows",
  ]);
  const required = [
    "app.asar",
    "ffmpeg",
    "licenses",
    "skills",
    "templates",
    "third-party",
    "workflows",
  ];
  const entries = await readM5ABoundedPackageDirectory(resourcesRoot);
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
}

function exactKeys(value, keys) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));
}

export function parseM5APackageEvidenceRecord(value) {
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
    !isM5ACandidate(value.candidate) ||
    !isM5ATimestamp(value.completed_at) ||
    !isM5ASha256(value.inventory_sha256) ||
    !isM5ARelativePath(value.package_path) ||
    !isM5ASha256(value.package_sha256) ||
    !M5A_RUNTIME_TARGETS.includes(value.runtime_target) ||
    value.schema_version !== 2 ||
    value.status !== "PASS" ||
    value.trust_scope !== M5A_LOCAL_TRUST_SCOPE
  ) {
    throw new TypeError("M5A package evidence record is invalid");
  }
  return Object.freeze({ ...value });
}

async function hashRegularFile(path, expectedSize) {
  const hash = createHash("sha256");
  let observedSize = 0;
  for await (const chunk of createReadStream(path)) {
    observedSize += chunk.length;
    if (observedSize > expectedSize) {
      throw new TypeError("M5A package evidence inventory is invalid");
    }
    hash.update(chunk);
  }
  if (observedSize !== expectedSize) {
    throw new TypeError("M5A package evidence inventory is invalid");
  }
  return hash.digest("hex");
}

function relativePackagePath(packageRoot, path) {
  return relative(packageRoot, path).split(sep).join("/");
}

function macFrameworkLink(relativePath) {
  const marker = "Contents/Frameworks/";
  const markerIndex = relativePath.indexOf(marker);
  if (markerIndex === -1) return undefined;
  const bundlePrefix = relativePath.slice(0, markerIndex).replace(/\/$/u, "");
  if (
    bundlePrefix !== "onePix.app" &&
    !/(?:^|\/)(?:mac|mac-arm64)\/onePix\.app$/u.test(bundlePrefix)
  ) {
    return undefined;
  }
  const suffix = relativePath.slice(markerIndex + marker.length);
  const target = MAC_FRAMEWORK_LINKS.get(suffix);
  return target === undefined ? undefined : { bundlePrefix, target };
}

async function validateMacFrameworkLink(packageRoot, path) {
  const relativePath = relativePackagePath(packageRoot, path);
  const expected = macFrameworkLink(relativePath);
  if (expected === undefined) {
    throw new TypeError("M5A package evidence inventory is invalid");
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
    throw new TypeError("M5A package evidence inventory is invalid");
  }
  const resolvedDestination = await realpath(destination);
  const resolvedChild = relative(packageRoot, resolvedDestination);
  if (
    resolvedChild === "" ||
    resolvedChild === ".." ||
    resolvedChild.startsWith(`..${sep}`) ||
    isAbsolute(resolvedChild)
  ) {
    throw new TypeError("M5A package evidence inventory is invalid");
  }
  return { relativePath, target };
}

async function collectM5APackageInventory(packageRoot, runtimeTarget) {
  const entries = [];
  const symlinks = new Set();
  let totalBytes = 0;
  for await (const entry of walkFilesystemEntries(packageRoot)) {
    const path = entry.path;
    if (entry.type === "symlink") {
      if (!runtimeTarget.startsWith("darwin-")) {
        throw new TypeError("M5A package evidence inventory is invalid");
      }
      const link = await validateMacFrameworkLink(packageRoot, path);
      const linkBytes = Buffer.from(`symlink\0${link.target}`, "utf8");
      if (
        entries.length + 1 > MAXIMUM_PACKAGE_ENTRIES ||
        totalBytes + linkBytes.length > MAXIMUM_PACKAGE_BYTES
      ) {
        throw new TypeError("M5A package evidence inventory is invalid");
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
      throw new TypeError("M5A package evidence inventory is invalid");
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
      throw new TypeError("M5A package evidence inventory is invalid");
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
      throw new TypeError("M5A package evidence inventory is invalid");
    }
  }
  return entries;
}

export async function createM5APackageEvidenceRecord(options) {
  const packageRoot = await realpath(resolve(options.packageRoot));
  const repository = await realpath(resolve(options.repositoryRoot));
  const child = relative(repository, packageRoot);
  if (
    !isM5ACandidate(options.candidate) ||
    !M5A_RUNTIME_TARGETS.includes(options.runtimeTarget) ||
    (
      child !== "" &&
      (
        child === ".." ||
        child.startsWith(`..${sep}`) ||
        isAbsolute(child)
      )
    )
  ) {
    throw new TypeError("M5A package evidence record is invalid");
  }
  const completedAt = options.completedAt instanceof Date
    ? options.completedAt.toISOString()
    : undefined;
  if (!isM5ATimestamp(completedAt)) {
    throw new TypeError("M5A package evidence record is invalid");
  }
  const inventory = await collectM5APackageInventory(
    packageRoot,
    options.runtimeTarget,
  );
  const archives = inventory.filter(({ path }) => basename(path) === "app.asar");
  if (archives.length !== 1) {
    throw new TypeError("M5A package evidence record is invalid");
  }
  const archive = archives[0];
  const packagePath = relative(
    repository,
    join(packageRoot, ...archive.path.split("/")),
  ).split(sep).join("/");
  return parseM5APackageEvidenceRecord({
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
    trust_scope: M5A_LOCAL_TRUST_SCOPE,
  });
}

async function verifyCandidateSensitiveSources(failures) {
  for (const candidatePath of M5A_PROVIDER_SOURCE_ALLOWLIST) {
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
      if (requiredEntry === "out/main/m5a-build-inputs.json") {
        validateM5ABuildInputManifest(contents, archiveLabel);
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
        if (entry !== "out/main/m5a-build-inputs.json") {
          assertNoProviderTestMaterial(entry, entryBytes);
        }
        if (PYTHON_REFERENCE.test(contents)) {
          failures.push(`${archiveLabel}: forbidden Python invocation ${entry}`);
        }
        if (/\.(?:c|m)?js$/u.test(entry)) {
          for (const specifier of runtimeImportsFromSource(contents)) {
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
  return unpackedFiles;
}

export function validateM5ABuildInputManifest(
  contents,
  archiveLabel,
  options = {},
) {
  const candidateRoot = resolve(options.repositoryRoot ?? repositoryRoot);
  let manifest;
  try {
    manifest = JSON.parse(contents.toString("utf8"));
  } catch {
    throw new Error(`${archiveLabel}: M5A build-input manifest is invalid`);
  }
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    JSON.stringify(Object.keys(manifest).sort()) !== JSON.stringify(["inputs", "schemaVersion"]) ||
    manifest.schemaVersion !== 1 ||
    !Array.isArray(manifest.inputs)
  ) {
    throw new Error(`${archiveLabel}: M5A build-input manifest is invalid`);
  }
  let previous = "";
  const paths = new Set();
  for (const input of manifest.inputs) {
    if (
      input === null ||
      typeof input !== "object" ||
      JSON.stringify(Object.keys(input).sort()) !== JSON.stringify(["path", "sha256"]) ||
      typeof input.path !== "string" ||
      !/^(?:apps|packages|scripts)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|mjs|cjs)$/u.test(input.path) ||
      input.path.includes("..") ||
      input.path <= previous ||
      typeof input.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(input.sha256)
    ) {
      throw new Error(`${archiveLabel}: M5A build-input manifest is invalid`);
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
      throw new Error(`${archiveLabel}: M5A build-input manifest path escapes candidate root`);
    }
    const bytes = readFileSync(candidatePath);
    if (createHash("sha256").update(bytes).digest("hex") !== input.sha256) {
      throw new Error(`${archiveLabel}: M5A build-input manifest digest is invalid: ${input.path}`);
    }
  }
  for (const expectedPath of GOVERNED_PROVIDER_SOURCE_PATHS) {
    if (!paths.has(expectedPath)) {
      throw new Error(`${archiveLabel}: missing governed provider source ${expectedPath}`);
    }
  }
}

export function assertNoProviderTestMaterial(path, bytes) {
  const normalizedPath = normalizeArchiveEntry(path);
  const source = Buffer.isBuffer(bytes)
    ? bytes.toString("utf8")
    : Buffer.from(bytes).toString("utf8");
  assertNoM5BWorkflowPackageMaterial(normalizedPath, bytes);
  assertNoM5CPackageMaterial(normalizedPath, bytes);
  assertNoM5DPackageMaterial(normalizedPath, bytes);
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
    if (isTextPath(unpackedPath) && await fileContainsPython(entry.path)) {
      failures.push(`${label}: forbidden Python invocation`);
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
            MAXIMUM_EXTERNAL_TEXT_BYTES,
          )
          : await readOrdinaryTextBounded(
            filePath,
            MAXIMUM_EXTERNAL_TEXT_BYTES,
          );
        if (bytes === undefined) continue;
        if (!isReleaseInventoryDocument(label)) {
          assertNoProviderTestMaterial(label, bytes);
        }
        if (
          !isLicenseDocument(label) &&
          PYTHON_REFERENCE.test(bytes.toString("utf8"))
        ) {
          failures.push(`${label}: forbidden Python invocation`);
        }
      } catch (error) {
        failures.push(`${label}: ${errorMessage(error)}`);
      }
    }
  }
}

export async function readM5ABoundedPackageDirectory(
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
    throw new TypeError("M5A package traversal state is invalid");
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
      throw new Error("M5A package traversal exceeds entry limit");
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
    throw new Error("M5A package traversal exceeds depth limit");
  }
  const entries = await readM5ABoundedPackageDirectory(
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
        throw new Error("M5A package file match exceeds limit");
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

export async function validateM5AExternalPackageFiles(packageRoot) {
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

function isLicenseDocument(path) {
  const normalized = normalizeArchiveEntry(path).toLowerCase();
  const name = basename(normalized);
  return name === "licenses.chromium.html" ||
    name === "license.electron.txt" ||
    normalized.endsWith("/licenses/third_party_notices.md") ||
    normalized.endsWith("/licenses/third-party.cdx.json") ||
    normalized.endsWith("/licenses/fonts/license.json") ||
    normalized.endsWith("/licenses/fonts/ofl.txt");
}

function isReleaseInventoryDocument(path) {
  const normalized = normalizeArchiveEntry(path).toLowerCase();
  return normalized.endsWith("/licenses/third_party_notices.md") ||
    normalized.endsWith("/licenses/third-party.cdx.json");
}

async function fileContainsPython(path) {
  const contents = await readRegularFileBounded(
    path,
    MAXIMUM_EXTERNAL_TEXT_BYTES,
  );
  return PYTHON_REFERENCE.test(contents.toString("utf8"));
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function verifyPackagedM3Resources(packagedResourcesRoot, target) {
  if (!["darwin-arm64", "darwin-x64", "win32-x64"].includes(target)) {
    throw new Error(`Unsupported packaged FFmpeg target: ${String(target)}`);
  }
  await compareAgentSkillResourceTrees(
    repositoryRoot,
    packagedResourcesRoot,
  );
  await verifyPackagedFfmpegFiles(packagedResourcesRoot, target);
  await verifyPackagedTask16Resources(packagedResourcesRoot);
  await verifyPackagedTemplateCatalog(join(packagedResourcesRoot, "templates"));
  await verifyPackagedM5BWorkflows(packagedResourcesRoot);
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

async function verifyPackagedM5BWorkflows(packagedResourcesRoot) {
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

async function smokeUnpackedApplication(packageRoot, context, runtimeTarget) {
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
  try {
    child = spawn(
      executable,
      [
        "--force-color-profile=srgb",
        "--remote-debugging-port=0",
        `--user-data-dir=${profilePath}`,
      ],
      {
        detached: false,
        env: {
          ...(context.environment ?? context.env),
          ELECTRON_ENABLE_LOGGING: "1",
        },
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
      waitForRendererHealth(child, output, expectedTemplates),
      spawnFailure,
    ]);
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
      await terminateProcessTree(child, context.platform);
    } catch (error) {
      cleanupFailure = error;
    }
  }
  if (cleanupFailure === undefined) {
    await rm(profilePath, { force: true, recursive: true });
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
      `Unpacked smoke and cleanup failed; profile retained at ${profilePath}`,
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
  console.log(`Native unpacked-app smoke passed for ${executable}.`);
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

async function verifyPackagedTask16Resources(packagedResourcesRoot) {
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
  const expectedNames = ["LICENSE.json", "OFL.txt"];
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
    const entries = await readM5ABoundedPackageDirectory(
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
  const deadline = currentTime() + SMOKE_TIMEOUT_MS;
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
      lastProbeError =
        target === undefined
          ? "DevTools target list must contain exactly one page target and it must be the trusted Renderer"
          : "Trusted Renderer target has not settled";
    } catch (error) {
      targetObservation = undefined;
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

async function evaluateRendererProbe(webSocketDebuggerUrl) {
  if (typeof globalThis.WebSocket !== "function") {
    throw new Error("This Node runtime does not provide WebSocket for the CDP smoke probe");
  }
  const expression = `
    (async () => {
      const candidate = globalThis;
      let health;
      let templates = [];
      try {
        await candidate.onePix?.health?.get();
        health = { ok: true };
      } catch (error) {
        health = { ok: false, message: String(error) };
      }
      try {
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
      } catch {
        templates = [];
      }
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
  const socket = new WebSocket(webSocketDebuggerUrl);

  return new Promise((resolveProbe, rejectProbe) => {
    let settled = false;
    const finish = (complete) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      try {
        socket.close();
      } catch {
        // The peer may already have closed after process failure.
      }
      complete();
    };
    const timeout = setTimeout(
      () => finish(() => rejectProbe(new Error("CDP Renderer probe timed out"))),
      CDP_TIMEOUT_MS,
    );
    socket.addEventListener(
      "open",
      () => {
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
        if (message?.id !== 1) {
          return;
        }
        if (message.error !== undefined) {
          throw new Error(`CDP Renderer probe failed: ${JSON.stringify(message.error)}`);
        }
        if (message.result?.exceptionDetails !== undefined) {
          throw new Error("CDP Renderer probe evaluation threw");
        }
        finish(() => resolveProbe(message.result?.result?.value));
      } catch (error) {
        finish(() => rejectProbe(error));
      }
    });
    socket.addEventListener(
      "error",
      () => finish(() => rejectProbe(new Error("CDP Renderer probe connection failed"))),
      { once: true },
    );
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

async function terminateProcessTree(child, platform) {
  await terminateM5AProcessTree(child, {
    forceTerminationMs: PROCESS_EXIT_TIMEOUT_MS,
    gracefulTerminationMs: PROCESS_EXIT_TIMEOUT_MS,
    ownedProcessGroup: false,
    platform,
  });
}

export const createWindowsCleanupScript = createM5AWindowsCleanupScript;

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
