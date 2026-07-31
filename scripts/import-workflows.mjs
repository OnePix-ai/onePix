import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalProviderJson } from "../packages/provider-adapters/src/core/canonical-json.ts";
import { parseJsonWithoutDuplicateKeys } from "../packages/provider-adapters/src/workflow/compiler.ts";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");
const workflowsRoot = join(repositoryRoot, "resources", "workflows");
const sourceRoot = join(workflowsRoot, "source");
const inventoryPath = join(repositoryRoot, "reference", "python", "tests", "fixtures", "workflows", "expected-inventory.json");
const encoder = new TextEncoder();

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function parseJson(text, label) {
  return parseJsonWithoutDuplicateKeys(text, label);
}

function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function sourcePathFromInventory(path) {
  if (!/^workflows\/(?:runninghub|selfhost)\/[A-Za-z0-9_.-]+\.json$/u.test(path)) {
    throw new TypeError(`Frozen workflow inventory has unsafe path: ${path}`);
  }
  return path.slice("workflows/".length);
}

async function inventory() {
  const parsed = parseJson(await readFile(inventoryPath, "utf8"), "Frozen workflow inventory");
  if (
    parsed === null || typeof parsed !== "object" || Array.isArray(parsed) ||
    parsed.schema_version !== 1 || !Number.isInteger(parsed.expected_count) ||
    !Array.isArray(parsed.files) || parsed.files.length !== parsed.expected_count
  ) {
    throw new TypeError("Frozen workflow inventory has an invalid shape");
  }
  const files = parsed.files.map((entry) => {
    if (
      entry === null || typeof entry !== "object" || Array.isArray(entry) ||
      typeof entry.path !== "string" || !/^[a-f0-9]{64}$/u.test(entry.sha256)
    ) throw new TypeError("Frozen workflow inventory has an invalid entry");
    return Object.freeze({ path: entry.path, sha256: entry.sha256 });
  }).sort((left, right) => compareUtf8(left.path, right.path));
  if (new Set(files.map(({ path }) => path)).size !== files.length) {
    throw new TypeError("Frozen workflow inventory has duplicate paths");
  }
  return Object.freeze(files);
}

function manifestFor(entries) {
  return Object.freeze({
    entries: entries.map(({ path, sha256: digest, size }) => Object.freeze({
      path,
      sha256: digest,
      size,
    })).sort((left, right) => compareUtf8(left.path, right.path)),
    schema_version: 1,
  });
}

function canonicalBytes(value) {
  return encoder.encode(`${canonicalProviderJson(value)}\n`);
}

async function filesBelow(root, prefix = "") {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => compareUtf8(left.name, right.name))) {
    if (entry.isSymbolicLink()) throw new TypeError(`Workflow sources reject symlink ${entry.name}`);
    const path = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await filesBelow(join(root, entry.name), path));
    else if (entry.isFile()) files.push(path);
    else throw new TypeError(`Workflow sources reject non-file ${path}`);
  }
  return files;
}

async function committedEntries(frozen) {
  const entries = [];
  for (const expected of frozen) {
    const path = sourcePathFromInventory(expected.path);
    const bytes = await readFile(join(sourceRoot, path));
    const digest = sha256(bytes);
    if (digest !== expected.sha256) throw new TypeError(`Committed workflow digest differs: ${path}`);
    entries.push({ path, sha256: digest, size: bytes.byteLength });
  }
  const actualFiles = await filesBelow(sourceRoot);
  const expectedFiles = entries.map(({ path }) => path).sort(compareUtf8);
  if (actualFiles.length !== expectedFiles.length || actualFiles.some((path, index) => path !== expectedFiles[index])) {
    throw new TypeError("Committed workflow source set differs from the frozen inventory");
  }
  return entries;
}

function siblingWorkflowsRoot() {
  return repositoryRoot.includes(`${sep}.worktrees${sep}`)
    ? resolve(repositoryRoot, "..", "..", "..", "Pixelle-Video", "workflows")
    : resolve(repositoryRoot, "..", "Pixelle-Video", "workflows");
}

async function writeAtomic(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(temporary, bytes, { flag: "wx", mode: 0o644 });
  await rename(temporary, path);
}

async function replaceSourceRoot(stagedRoot) {
  const backupRoot = join(workflowsRoot, `.source-backup-${process.pid}-${randomUUID()}`);
  let hadSource = false;
  try {
    await rename(sourceRoot, backupRoot);
    hadSource = true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  try {
    await rename(stagedRoot, sourceRoot);
  } catch (error) {
    if (hadSource) await rename(backupRoot, sourceRoot);
    throw error;
  }
  if (hadSource) await rm(backupRoot, { force: true, recursive: true });
}

async function writeReviewedSources(frozen) {
  const upstream = siblingWorkflowsRoot();
  const stagingRoot = join(workflowsRoot, `.source-build-${process.pid}-${randomUUID()}`);
  const entries = [];
  try {
    for (const expected of frozen) {
      const sourcePath = sourcePathFromInventory(expected.path);
      const bytes = await readFile(join(upstream, sourcePath));
      const digest = sha256(bytes);
      if (digest !== expected.sha256) throw new TypeError(`Reviewed workflow digest differs: ${sourcePath}`);
      await writeAtomic(join(stagingRoot, sourcePath), bytes);
      entries.push({ path: sourcePath, sha256: digest, size: bytes.byteLength });
    }
    await replaceSourceRoot(stagingRoot);
    await writeAtomic(join(workflowsRoot, "manifest.json"), canonicalBytes(manifestFor(entries)));
  } finally {
    await rm(stagingRoot, { force: true, recursive: true });
  }
  return entries;
}

function parseArguments() {
  const [mode, confirmation, ...extra] = process.argv.slice(2);
  if (
    extra.length !== 0 ||
    (mode === "--check" && confirmation !== undefined) ||
    (mode === "--write" && confirmation !== "--accept-reviewed-output") ||
    (mode !== "--check" && mode !== "--write")
  ) throw new TypeError("Usage: node scripts/import-workflows.mjs --check | --write --accept-reviewed-output");
  return mode;
}

async function main() {
  const mode = parseArguments();
  const frozen = await inventory();
  const entries = mode === "--write" ? await writeReviewedSources(frozen) : await committedEntries(frozen);
  if (mode === "--check") {
    const actual = await readFile(join(workflowsRoot, "manifest.json"));
    const expected = Buffer.from(canonicalBytes(manifestFor(entries)));
    if (!actual.equals(expected)) throw new TypeError("Committed workflow manifest differs from canonical inventory output");
  }
  process.stdout.write(`${entries.length} reviewed workflow sources verified\n`);
}

if (resolve(process.argv[1] ?? "") === scriptPath) await main();
