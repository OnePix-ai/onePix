import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

const packageNamePattern = /^(?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+$/u;
const versionPattern = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u;

function invalidTooling() {
  throw new TypeError("PROVIDER_CORE tooling package identity is invalid");
}

function isContained(root, path) {
  const child = relative(root, path);
  return child !== "" && child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readLockedIdentity(lockfile, packageName) {
  const source = Buffer.isBuffer(lockfile)
    ? lockfile.toString("utf8")
    : typeof lockfile === "string" && lockfile.includes("\n")
      ? lockfile
      : typeof lockfile === "string"
        ? readFileSync(lockfile, "utf8")
        : undefined;
  if (source === undefined) invalidTooling();
  const importers = /^importers:\r?\n([\s\S]*?)(?=^[^\s]|(?![\s\S]))/mu.exec(source)?.[1];
  const rootImporter = /^ {2}\.:\r?\n([\s\S]*?)(?=^ {2}[^\s]|(?![\s\S]))/mu.exec(importers ?? "")?.[1];
  if (rootImporter === undefined) invalidTooling();
  const escaped = packageName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const key = packageName.startsWith("@") ? `['\"]${escaped}['\"]` : escaped;
  const match = new RegExp(
    `^ {6}${key}:\\s*\\r?\\n(?: {8}[^\\r\\n]*\\r?\\n){0,4}? {8}version:\\s*([^\\s]+)`,
    "mu",
  ).exec(rootImporter);
  const version = /^([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)/u.exec(
    match?.[1]?.replace(/^['"]|['"]$/gu, "") ?? "",
  )?.[1];
  if (version === undefined || !versionPattern.test(version)) invalidTooling();
  return Object.freeze({ name: packageName, version });
}

function assertVirtualStoreLockMatches(context) {
  const root = context.repositoryRoot;
  const committed = typeof context.lockfile === "string" && context.lockfile.includes("\n")
    ? context.lockfile
    : readFileSync(context.lockfile ?? join(root, "pnpm-lock.yaml"), "utf8");
  const active = readFileSync(join(root, "node_modules", ".pnpm", "lock.yaml"), "utf8");
  if (active !== committed) {
    throw new TypeError("PROVIDER_CORE tooling virtual store lock is invalid");
  }
}

function assertNoSymlinkAncestry(root, target, dependencies) {
  const relativeTarget = relative(root, target);
  if (!isContained(root, target)) invalidTooling();
  let current = root;
  for (const part of relativeTarget.split(sep)) {
    current = join(current, part);
    const metadata = dependencies.lstatSync(current);
    if (metadata.isSymbolicLink()) invalidTooling();
  }
}

function nearestManifestPath(repositoryRoot, entryPath, dependencies) {
  let directory = dirname(entryPath);
  while (isContained(repositoryRoot, directory)) {
    const candidate = join(directory, "package.json");
    if (dependencies.existsSync(candidate)) {
      assertNoSymlinkAncestry(repositoryRoot, candidate, dependencies);
      const exactCandidate = dependencies.realpathSync(candidate);
      if (!isContained(repositoryRoot, exactCandidate)) invalidTooling();
      return exactCandidate;
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  invalidTooling();
}

function installedPackageRoot(repositoryRoot, manifestPath, packageName) {
  const manifestSegments = relative(repositoryRoot, manifestPath).split(sep);
  const expectedSuffix = [
    "node_modules",
    ...packageName.split("/"),
    "package.json",
  ];
  if (
    manifestSegments.length < expectedSuffix.length ||
    expectedSuffix.some((segment, index) =>
      manifestSegments[
        manifestSegments.length - expectedSuffix.length + index
      ] !== segment)
  ) {
    invalidTooling();
  }
  return dirname(manifestPath);
}

function isMissingDefaultEntry(error) {
  return error !== null &&
    typeof error === "object" &&
    (
      error.code === "MODULE_NOT_FOUND" ||
      error.code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
    );
}

function declaresDefaultEntry(manifest) {
  return manifest !== null &&
    typeof manifest === "object" &&
    (
      Object.hasOwn(manifest, "main") ||
      Object.hasOwn(manifest, "exports")
    );
}

export function resolveInstalledToolingIdentity(context, packageName, dependencies = {}) {
  if (
    context === null ||
    typeof context !== "object" ||
    typeof context.repositoryRoot !== "string" ||
    !isAbsolute(context.repositoryRoot) ||
    !packageNamePattern.test(packageName)
  ) {
    invalidTooling();
  }
  const api = {
    assertVirtualStoreLockMatches: dependencies.assertVirtualStoreLockMatches ?? assertVirtualStoreLockMatches,
    createRequire: dependencies.createRequire ?? createRequire,
    existsSync: dependencies.existsSync ?? existsSync,
    lstatSync: dependencies.lstatSync ?? lstatSync,
    readJson: dependencies.readJson ?? readJson,
    readLockedIdentity: dependencies.readLockedIdentity ?? readLockedIdentity,
    realpathSync: dependencies.realpathSync ?? realpathSync,
  };
  const repositoryRoot = api.realpathSync(context.repositoryRoot);
  let manifestPath;
  let manifest;
  let lockIdentity;
  let root;
  try {
    const ownerRequire = api.createRequire(join(repositoryRoot, "package.json"));
    manifestPath = ownerRequire.resolve(`${packageName}/package.json`);
    assertNoSymlinkAncestry(repositoryRoot, manifestPath, api);
    manifestPath = api.realpathSync(manifestPath);
    assertNoSymlinkAncestry(repositoryRoot, manifestPath, api);
    root = installedPackageRoot(repositoryRoot, manifestPath, packageName);
    manifest = api.readJson(manifestPath);
    lockIdentity = api.readLockedIdentity(context.lockfile, packageName);
    api.assertVirtualStoreLockMatches({ ...context, repositoryRoot });

    if (declaresDefaultEntry(manifest)) {
      let entryPath;
      try {
        entryPath = ownerRequire.resolve(packageName);
      } catch (error) {
        if (!isMissingDefaultEntry(error)) throw error;
      }
      if (entryPath !== undefined) {
        entryPath = api.realpathSync(entryPath);
        assertNoSymlinkAncestry(repositoryRoot, entryPath, api);
        const nearestManifest = nearestManifestPath(
          repositoryRoot,
          entryPath,
          api,
        );
        if (nearestManifest !== manifestPath) invalidTooling();
      }
    }
  } catch (error) {
    if (error instanceof TypeError && error.message.startsWith("PROVIDER_CORE tooling")) throw error;
    invalidTooling();
  }
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    manifest.name !== packageName ||
    typeof manifest.version !== "string" ||
    !versionPattern.test(manifest.version) ||
    lockIdentity === null ||
    typeof lockIdentity !== "object" ||
    lockIdentity.name !== packageName ||
    lockIdentity.version !== manifest.version
  ) {
    invalidTooling();
  }
  return Object.freeze({
    manifestPath,
    name: manifest.name,
    root,
    version: manifest.version,
  });
}
