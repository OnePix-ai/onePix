import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

const packageNamePattern = /^(?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+$/u;
const versionPattern = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u;

function invalidTooling() {
  throw new TypeError("M5A tooling package identity is invalid");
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
    throw new TypeError("M5A tooling virtual store lock is invalid");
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
  let entryPath;
  let manifest;
  let lockIdentity;
  try {
    const ownerRequire = api.createRequire(join(repositoryRoot, "package.json"));
    manifestPath = ownerRequire.resolve(`${packageName}/package.json`);
    entryPath = api.realpathSync(ownerRequire.resolve(packageName));
    assertNoSymlinkAncestry(repositoryRoot, entryPath, api);
    if (!isContained(repositoryRoot, entryPath)) invalidTooling();
    assertNoSymlinkAncestry(repositoryRoot, manifestPath, api);
    const exactManifestPath = api.realpathSync(manifestPath);
    if (!isContained(repositoryRoot, exactManifestPath)) invalidTooling();
    const nearestManifest = nearestManifestPath(repositoryRoot, entryPath, api);
    if (nearestManifest !== exactManifestPath) invalidTooling();
    manifestPath = nearestManifest;
    manifest = api.readJson(manifestPath);
    lockIdentity = api.readLockedIdentity(context.lockfile, packageName);
    api.assertVirtualStoreLockMatches({ ...context, repositoryRoot });
  } catch (error) {
    if (error instanceof TypeError && error.message.startsWith("M5A tooling")) throw error;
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
  const root = api.realpathSync(dirname(manifestPath));
  if (!isContained(repositoryRoot, root)) invalidTooling();
  return Object.freeze({
    manifestPath,
    name: manifest.name,
    root,
    version: manifest.version,
  });
}
