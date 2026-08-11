import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalProviderJson } from "../packages/provider-adapters/src/core/canonical-json.ts";
import { parseJsonWithoutDuplicateKeys } from "../packages/provider-adapters/src/workflow/compiler.ts";
import {
  readVerifiedFile,
  requireVerifiedDirectory,
  resolveVerifiedDirectory,
  verifiedFilesBelow,
} from "./workflow-file-guard.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");
const encoder = new TextEncoder();
const maximumReviewedWorkflowBytes = 4 * 1024 * 1024;

let beforeWorkflowWriteBoundaryForTest;

export function setWorkflowWriteHookForTest(hook) {
  beforeWorkflowWriteBoundaryForTest = hook;
  return () => {
    if (beforeWorkflowWriteBoundaryForTest === hook) beforeWorkflowWriteBoundaryForTest = undefined;
  };
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function parseJson(text, label) {
  return parseJsonWithoutDuplicateKeys(text, label);
}

function sourcePathFromInventory(path) {
  if (!/^workflows\/(?:runninghub|selfhost)\/[A-Za-z0-9_.-]+\.json$/u.test(path)) {
    throw new TypeError(`Frozen workflow inventory has unsafe path: ${path}`);
  }
  return path.slice("workflows/".length);
}

async function readVerifiedAbsoluteFile(path, label) {
  const root = await requireVerifiedDirectory(dirname(path), `${label} parent`);
  return readVerifiedFile(root, basename(path), label);
}

async function inventory(inventoryPath) {
  const parsed = parseJson((await readVerifiedAbsoluteFile(inventoryPath, "Frozen workflow inventory")).toString("utf8"), "Frozen workflow inventory");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) ||
    parsed.schema_version !== 1 || !Number.isInteger(parsed.expected_count) ||
    !Array.isArray(parsed.files) || parsed.files.length !== parsed.expected_count) {
    throw new TypeError("Frozen workflow inventory has an invalid shape");
  }
  const files = parsed.files.map((entry) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry) ||
      typeof entry.path !== "string" || !/^[a-f0-9]{64}$/u.test(entry.sha256)) {
      throw new TypeError("Frozen workflow inventory has an invalid entry");
    }
    return Object.freeze({ path: entry.path, sha256: entry.sha256 });
  }).sort((left, right) => compareUtf8(left.path, right.path));
  if (new Set(files.map(({ path }) => path)).size !== files.length) throw new TypeError("Frozen workflow inventory has duplicate paths");
  return Object.freeze(files);
}

function manifestFor(entries) {
  return Object.freeze({
    entries: entries.map(({ path, sha256: digest, size }) => Object.freeze({ path, sha256: digest, size }))
      .sort((left, right) => compareUtf8(left.path, right.path)),
    schema_version: 1,
  });
}

function canonicalBytes(value) {
  return encoder.encode(`${canonicalProviderJson(value)}\n`);
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode;
}

function snapshotFrozenEntries(value) {
  if (!Array.isArray(value)) throw new TypeError("Frozen workflow inventory entries must be an array");
  return Object.freeze(value.map((entry) => {
    const path = entry?.path;
    const digest = entry?.sha256;
    sourcePathFromInventory(path);
    if (typeof digest !== "string" || !/^[a-f0-9]{64}$/u.test(digest)) {
      throw new TypeError("Frozen workflow inventory has an invalid digest");
    }
    return Object.freeze({ path, sha256: digest });
  }));
}

function ancestorPaths(path) {
  const root = parse(path).root;
  const paths = [];
  let current = path;
  while (true) {
    paths.push(current);
    if (current === root) break;
    current = dirname(current);
  }
  return paths.reverse();
}

async function captureDirectory(path, label) {
  const supplied = resolve(path);
  const canonical = await requireVerifiedDirectory(supplied, label);
  if (canonical !== supplied) throw new TypeError(`${label} rejects symlinked path components`);
  const chain = [];
  for (const component of ancestorPaths(canonical)) {
    const identity = await lstat(component);
    if (!identity.isDirectory() || identity.isSymbolicLink()) {
      throw new TypeError(`${label} ancestor is not a regular directory`);
    }
    chain.push(Object.freeze({ identity, path: component }));
  }
  return Object.freeze({ chain: Object.freeze(chain), path: canonical });
}

async function assertDirectory(snapshot, label) {
  for (const component of snapshot.chain) {
    const identity = await lstat(component.path);
    if (
      !identity.isDirectory() ||
      identity.isSymbolicLink() ||
      !sameIdentity(component.identity, identity)
    ) {
      throw new TypeError(`${label} identity changed during workflow import`);
    }
  }
}

function containedPath(root, candidate, label) {
  const target = resolve(root, candidate);
  const location = relative(root, target);
  if (
    location === "" ||
    location === ".." ||
    location.startsWith(`..${sep}`) ||
    isAbsolute(location)
  ) {
    throw new TypeError(`${label} escaped its verified root`);
  }
  return target;
}

async function captureFileParents(root, target, label) {
  const parents = [];
  let current = root.path;
  for (const segment of relative(root.path, dirname(target)).split(sep).filter(Boolean)) {
    current = join(current, segment);
    const identity = await lstat(current);
    if (!identity.isDirectory() || identity.isSymbolicLink()) {
      throw new TypeError(`${label} parent is not a regular directory`);
    }
    parents.push(Object.freeze({ identity, path: current }));
  }
  return Object.freeze(parents);
}

async function assertFileParents(root, parents, label) {
  await assertDirectory(root, `${label} root`);
  for (const parent of parents) {
    const identity = await lstat(parent.path);
    if (!identity.isDirectory() || identity.isSymbolicLink() || !sameIdentity(parent.identity, identity)) {
      throw new TypeError(`${label} parent changed during read`);
    }
  }
}

async function readBounded(handle, size, maximum, label) {
  if (size > maximum) throw new TypeError(`${label} is too large`);
  const bytes = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
    if (bytesRead === 0) throw new TypeError(`${label} changed during read`);
    offset += bytesRead;
  }
  const extra = Buffer.allocUnsafe(1);
  if ((await handle.read(extra, 0, 1, size)).bytesRead !== 0) {
    throw new TypeError(`${label} changed during read`);
  }
  return bytes;
}

async function readReviewedFile(root, candidate, label) {
  const path = containedPath(root.path, candidate, label);
  const parents = await captureFileParents(root, path, label);
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink()) throw new TypeError(`${label} is not a regular file`);
  await beforeWorkflowWriteBoundaryForTest?.({ path, phase: "before-reviewed-file-open" });
  await assertFileParents(root, parents, label);
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = await handle.stat();
    if (!opened.isFile() || !sameIdentity(before, opened)) throw new TypeError(`${label} changed during read`);
    const bytes = await readBounded(handle, opened.size, maximumReviewedWorkflowBytes, label);
    await assertFileParents(root, parents, label);
    const after = await lstat(path);
    if (!after.isFile() || after.isSymbolicLink() || !sameIdentity(opened, after)) {
      throw new TypeError(`${label} changed during read`);
    }
    return bytes;
  } catch (error) {
    if (error?.code === "ELOOP") throw new TypeError(`${label} is not a regular file`);
    throw error;
  } finally {
    await handle?.close();
  }
}

async function openExclusiveFile(path, bytes, label) {
  let handle;
  try {
    handle = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o644,
    );
    await handle.writeFile(bytes);
    await handle.sync();
  } catch (error) {
    if (error?.code === "ELOOP") throw new TypeError(`${label} rejects symlink`);
    throw error;
  } finally {
    await handle?.close();
  }
}

async function createStagingRoot(path, parent, boundaries) {
  await beforeWorkflowWriteBoundaryForTest?.({ path, phase: "before-staging-write" });
  for (const [snapshot, label] of boundaries) await assertDirectory(snapshot, label);
  await assertDirectory(parent, "Workflow parent");
  await mkdir(path, { mode: 0o700 });
  return captureDirectory(path, "Workflow staging root");
}

async function writeStagedFile(staging, path, bytes, boundaries) {
  const target = containedPath(staging.path, path, "Staged workflow");
  const providerRoot = dirname(target);
  await beforeWorkflowWriteBoundaryForTest?.({ path: target, phase: "before-staging-write" });
  for (const [snapshot, label] of boundaries) await assertDirectory(snapshot, label);
  await assertDirectory(staging, "Workflow staging root");
  try {
    await mkdir(providerRoot, { mode: 0o700 });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  const provider = await captureDirectory(providerRoot, "Workflow staging provider root");
  await assertDirectory(staging, "Workflow staging root");
  await assertDirectory(provider, "Workflow staging provider root");
  await openExclusiveFile(target, bytes, "Staged workflow");
  await assertDirectory(staging, "Workflow staging root");
  await assertDirectory(provider, "Workflow staging provider root");
}

async function publishSource({ parent, source, staging, workflows }) {
  const backupPath = join(parent.path, `.workflow-source-backup-${process.pid}-${randomUUID()}`);
  await beforeWorkflowWriteBoundaryForTest?.({ path: source.path, phase: "before-source-publication" });
  await assertDirectory(parent, "Workflow parent");
  await assertDirectory(workflows, "Workflow root");
  await assertDirectory(source, "Committed workflow source root");
  await assertDirectory(staging, "Workflow staging root");
  await rename(source.path, backupPath);
  try {
    await assertDirectory(parent, "Workflow parent");
    await assertDirectory(workflows, "Workflow root");
    await assertDirectory(staging, "Workflow staging root");
    await rename(staging.path, source.path);
  } catch (error) {
    await assertDirectory(parent, "Workflow parent");
    await assertDirectory(workflows, "Workflow root");
    await rename(backupPath, source.path);
    throw error;
  }
  await assertDirectory(parent, "Workflow parent");
  await assertDirectory(workflows, "Workflow root");
  await rm(backupPath, { force: true, recursive: true });
}

async function publishManifest({ manifestPath, manifestTemporary, parent, workflows }) {
  await beforeWorkflowWriteBoundaryForTest?.({ path: manifestPath, phase: "before-manifest-publication" });
  await assertDirectory(parent, "Workflow parent");
  await assertDirectory(workflows, "Workflow root");
  await rename(manifestTemporary, manifestPath);
  await assertDirectory(parent, "Workflow parent");
  await assertDirectory(workflows, "Workflow root");
}

async function cleanupSibling(path, parent) {
  try {
    await assertDirectory(parent, "Workflow parent");
    await rm(path, { force: true, recursive: true });
  } catch {
    // If the verified parent changed, pathname cleanup is intentionally skipped:
    // portable Node has no openat/unlinkat equivalent that can safely bind it.
  }
}

async function committedEntries(frozen, sourceRoot) {
  const entries = [];
  for (const expected of frozen) {
    const path = sourcePathFromInventory(expected.path);
    const bytes = await readVerifiedFile(sourceRoot, path, `Committed workflow ${path}`);
    const digest = sha256(bytes);
    if (digest !== expected.sha256) throw new TypeError(`Committed workflow digest differs: ${path}`);
    entries.push({ path, sha256: digest, size: bytes.byteLength });
  }
  const actualFiles = (await verifiedFilesBelow(sourceRoot)).sort(compareUtf8);
  const expectedFiles = entries.map(({ path }) => path).sort(compareUtf8);
  if (actualFiles.length !== expectedFiles.length || actualFiles.some((path, index) => path !== expectedFiles[index])) {
    throw new TypeError("Committed workflow source set differs from the frozen inventory");
  }
  return entries;
}

export async function verifyCommittedImport({ inventoryPath, sourceRoot, workflowsRoot }) {
  const verifiedWorkflowsRoot = await requireVerifiedDirectory(workflowsRoot, "Workflow root");
  const verifiedSourceRoot = await resolveVerifiedDirectory(verifiedWorkflowsRoot, "source", "Committed workflow source root");
  const explicitSourceRoot = await requireVerifiedDirectory(sourceRoot, "Explicit committed workflow source root");
  if (explicitSourceRoot !== verifiedSourceRoot) throw new TypeError("Committed workflow source root escaped workflow root");
  const manifest = await readVerifiedFile(verifiedWorkflowsRoot, "manifest.json", "Workflow manifest");
  const frozen = await inventory(inventoryPath);
  const entries = await committedEntries(frozen, verifiedSourceRoot);
  const expected = Buffer.from(canonicalBytes(manifestFor(entries)));
  if (!manifest.equals(expected)) throw new TypeError("Committed workflow manifest differs from canonical inventory output");
  return entries;
}

function pathIsWithin(root, candidate) {
  const location = relative(root, candidate);
  return location === "" || (!location.startsWith(`..${sep}`) && location !== ".." && !isAbsolute(location));
}

export async function writeReviewedSources(input) {
  const suppliedFrozen = input?.frozen;
  const suppliedSourceRoot = input?.sourceRoot;
  const suppliedUpstreamRoot = input?.upstreamRoot;
  const suppliedWorkflowsRoot = input?.workflowsRoot;
  const frozen = snapshotFrozenEntries(suppliedFrozen);
  const sourceRoot = suppliedSourceRoot;
  const upstreamRoot = suppliedUpstreamRoot;
  const workflowsRoot = suppliedWorkflowsRoot;
  if (typeof upstreamRoot !== "string" || upstreamRoot.length === 0) {
    throw new TypeError("Workflow write mode requires an explicit upstream root");
  }
  if (!isAbsolute(upstreamRoot)) {
    throw new TypeError("Explicit upstream root must be absolute");
  }
  if (typeof sourceRoot !== "string" || typeof workflowsRoot !== "string") {
    throw new TypeError("Workflow output roots must be explicit paths");
  }
  const verifiedWorkflowsRoot = await requireVerifiedDirectory(workflowsRoot, "Workflow root");
  const verifiedSourceRoot = await resolveVerifiedDirectory(
    verifiedWorkflowsRoot,
    "source",
    "Committed workflow source root",
  );
  const explicitSourceRoot = await requireVerifiedDirectory(
    sourceRoot,
    "Explicit committed workflow source root",
  );
  if (explicitSourceRoot !== verifiedSourceRoot) {
    throw new TypeError("Committed workflow source root escaped workflow root");
  }
  const upstream = await requireVerifiedDirectory(upstreamRoot, "Explicit reviewed workflow root");
  if (upstream !== resolve(upstreamRoot)) {
    throw new TypeError("Explicit upstream root rejects symlinked path components");
  }
  if (pathIsWithin(verifiedWorkflowsRoot, upstream)) {
    throw new TypeError("Explicit upstream root cannot be a repository workflow output path");
  }
  const workflowSnapshot = await captureDirectory(verifiedWorkflowsRoot, "Workflow root");
  const sourceSnapshot = await captureDirectory(verifiedSourceRoot, "Committed workflow source root");
  const upstreamSnapshot = await captureDirectory(upstream, "Explicit reviewed workflow root");
  const parentSnapshot = await captureDirectory(dirname(verifiedWorkflowsRoot), "Workflow parent");
  await assertDirectory(workflowSnapshot, "Workflow root");
  await assertDirectory(sourceSnapshot, "Committed workflow source root");
  await assertDirectory(upstreamSnapshot, "Explicit reviewed workflow root");
  const stagingPath = join(parentSnapshot.path, `.workflow-source-build-${process.pid}-${randomUUID()}`);
  const manifestTemporary = join(parentSnapshot.path, `.workflow-manifest-${process.pid}-${randomUUID()}`);
  const boundaries = Object.freeze([
    Object.freeze([workflowSnapshot, "Workflow root"]),
    Object.freeze([sourceSnapshot, "Committed workflow source root"]),
    Object.freeze([upstreamSnapshot, "Explicit reviewed workflow root"]),
  ]);
  const entries = [];
  try {
    const staging = await createStagingRoot(stagingPath, parentSnapshot, boundaries);
    for (const expected of frozen) {
      const path = sourcePathFromInventory(expected.path);
      const bytes = await readReviewedFile(upstreamSnapshot, path, `Reviewed workflow ${path}`);
      const digest = sha256(bytes);
      if (digest !== expected.sha256) throw new TypeError(`Reviewed workflow digest differs: ${path}`);
      await writeStagedFile(staging, path, bytes, boundaries);
      entries.push({ path, sha256: digest, size: bytes.byteLength });
    }
    await beforeWorkflowWriteBoundaryForTest?.({ path: manifestTemporary, phase: "before-staging-write" });
    for (const [snapshot, label] of boundaries) await assertDirectory(snapshot, label);
    await assertDirectory(parentSnapshot, "Workflow parent");
    await openExclusiveFile(manifestTemporary, canonicalBytes(manifestFor(entries)), "Workflow manifest staging");
    await publishSource({
      parent: parentSnapshot,
      source: sourceSnapshot,
      staging,
      workflows: workflowSnapshot,
    });
    await publishManifest({
      manifestPath: join(verifiedWorkflowsRoot, "manifest.json"),
      manifestTemporary,
      parent: parentSnapshot,
      workflows: workflowSnapshot,
    });
  } finally {
    await cleanupSibling(stagingPath, parentSnapshot);
    await cleanupSibling(manifestTemporary, parentSnapshot);
  }
  return entries;
}

function parseArguments(arguments_) {
  if (arguments_.length === 1 && arguments_[0] === "--check") {
    return Object.freeze({ mode: "--check", upstreamRoot: undefined });
  }
  if (
    arguments_.length === 4 &&
    arguments_[0] === "--write" &&
    arguments_[1] === "--accept-reviewed-output" &&
    arguments_[2] === "--source"
  ) {
    return Object.freeze({ mode: "--write", upstreamRoot: arguments_[3] });
  }
  throw new TypeError(
    "Usage: node scripts/import-workflows.mjs --check | " +
      "--write --accept-reviewed-output --source /absolute/reviewed/workflows",
  );
}

async function main() {
  const { mode, upstreamRoot } = parseArguments(process.argv.slice(2));
  const verifiedRepositoryRoot = await requireVerifiedDirectory(repositoryRoot, "Repository root");
  const workflowsRoot = await resolveVerifiedDirectory(verifiedRepositoryRoot, "resources/workflows", "Workflow root");
  const sourceRoot = await resolveVerifiedDirectory(workflowsRoot, "source", "Committed workflow source root");
  const inventoryPath = join(verifiedRepositoryRoot, "tests/fixtures/compatibility/workflows/expected-inventory.json");
  const frozen = await inventory(inventoryPath);
  const entries = mode === "--write"
    ? await writeReviewedSources({ frozen, sourceRoot, upstreamRoot, workflowsRoot })
    : await verifyCommittedImport({ inventoryPath, sourceRoot, workflowsRoot });
  process.stdout.write(`${entries.length} reviewed workflow sources verified\n`);
}

if (resolve(process.argv[1] ?? "") === scriptPath) await main();
