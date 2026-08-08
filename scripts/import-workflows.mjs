import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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

async function writeAtomic(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(temporary, bytes, { flag: "wx", mode: 0o644 });
  await rename(temporary, path);
}

async function replaceSourceRoot(stagedRoot, sourceRoot, workflowsRoot) {
  const backupRoot = join(workflowsRoot, `.source-backup-${process.pid}-${randomUUID()}`);
  await rename(sourceRoot, backupRoot);
  try {
    await rename(stagedRoot, sourceRoot);
  } catch (error) {
    await rename(backupRoot, sourceRoot);
    throw error;
  }
  await rm(backupRoot, { force: true, recursive: true });
}

function pathIsWithin(root, candidate) {
  const location = relative(root, candidate);
  return location === "" || (!location.startsWith(`..${sep}`) && location !== ".." && !isAbsolute(location));
}

export async function writeReviewedSources({ frozen, sourceRoot, upstreamRoot, workflowsRoot }) {
  if (typeof upstreamRoot !== "string" || upstreamRoot.length === 0) {
    throw new TypeError("Workflow write mode requires an explicit upstream root");
  }
  if (!isAbsolute(upstreamRoot)) {
    throw new TypeError("Explicit upstream root must be absolute");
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
  const stagingRoot = join(verifiedWorkflowsRoot, `.source-build-${process.pid}-${randomUUID()}`);
  const entries = [];
  try {
    for (const expected of frozen) {
      const path = sourcePathFromInventory(expected.path);
      const bytes = await readVerifiedFile(upstream, path, `Reviewed sibling workflow ${path}`);
      const digest = sha256(bytes);
      if (digest !== expected.sha256) throw new TypeError(`Reviewed workflow digest differs: ${path}`);
      await writeAtomic(join(stagingRoot, path), bytes);
      entries.push({ path, sha256: digest, size: bytes.byteLength });
    }
    await replaceSourceRoot(stagingRoot, verifiedSourceRoot, verifiedWorkflowsRoot);
    await writeAtomic(join(verifiedWorkflowsRoot, "manifest.json"), canonicalBytes(manifestFor(entries)));
  } finally {
    await rm(stagingRoot, { force: true, recursive: true });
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
