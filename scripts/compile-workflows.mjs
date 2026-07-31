import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalProviderJson } from "../packages/provider-adapters/src/core/canonical-json.ts";
import {
  compileComfyUiBundle,
  compileRunningHubSource,
  parseJsonWithoutDuplicateKeys,
} from "../packages/provider-adapters/src/workflow/compiler.ts";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");
const workflowsRoot = join(repositoryRoot, "resources", "workflows");
const sourceRoot = join(workflowsRoot, "source");
const compiledRoot = join(workflowsRoot, "compiled");
const encoder = new TextEncoder();

function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function parseJson(text, label) {
  return parseJsonWithoutDuplicateKeys(text, label);
}

function canonicalBytes(value) {
  return Buffer.from(`${canonicalProviderJson(value)}\n`, "utf8");
}

async function manifestEntries() {
  const parsed = parseJson(await readFile(join(workflowsRoot, "manifest.json"), "utf8"), "Workflow manifest");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) || parsed.schema_version !== 1 || !Array.isArray(parsed.entries)) {
    throw new TypeError("Workflow manifest has an invalid shape");
  }
  const entries = parsed.entries.map((entry) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry) ||
      typeof entry.path !== "string" || !/^(?:runninghub|selfhost)\/[A-Za-z0-9_.-]+\.json$/u.test(entry.path) ||
      typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(entry.sha256) ||
      !Number.isInteger(entry.size) || entry.size < 1) throw new TypeError("Workflow manifest has an invalid entry");
    return entry;
  }).sort((left, right) => compareUtf8(left.path, right.path));
  if (entries.length !== 29 || new Set(entries.map(({ path }) => path)).size !== entries.length) {
    throw new TypeError("Workflow manifest must contain the 29 reviewed entries exactly once");
  }
  return entries;
}

async function build() {
  const entries = await manifestEntries();
  const catalogEntries = [];
  const files = new Map();
  for (const entry of entries) {
    const text = await readFile(join(sourceRoot, entry.path), "utf8");
    const source = { path: entry.path, text };
    if (entry.path.startsWith("runninghub/")) {
      const compiled = compileRunningHubSource(source);
      catalogEntries.push({ availability: "mapping-required", descriptor: compiled.descriptor });
      continue;
    }
    const compiled = compileComfyUiBundle(source);
    const availability = compiled.outputs.length === 0 ? "unsupported-output" : "ready";
    catalogEntries.push({ availability, descriptor: compiled.descriptor });
    if (availability === "ready") {
      files.set(`comfyui/${compiled.descriptor.workflow_id}.json`, canonicalBytes(compiled));
    }
  }
  catalogEntries.sort((left, right) => compareUtf8(
    `${left.descriptor.provider_id}:${left.descriptor.model_id}:${left.descriptor.workflow_id}`,
    `${right.descriptor.provider_id}:${right.descriptor.model_id}:${right.descriptor.workflow_id}`,
  ));
  const catalog = { entries: catalogEntries, schema_version: 1 };
  const counts = Object.fromEntries(["ready", "mapping-required", "unsupported-output"].map((availability) => [
    availability,
    catalog.entries.filter((entry) => entry.availability === availability).length,
  ]));
  if (counts.ready !== 6 || counts["mapping-required"] !== 21 || counts["unsupported-output"] !== 2) {
    throw new TypeError("Workflow availability classification is not the reviewed 6/21/2 catalog");
  }
  files.set("catalog.json", canonicalBytes(catalog));
  return { catalog, files };
}

async function filesBelow(root, prefix = "") {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => compareUtf8(left.name, right.name))) {
    if (entry.isSymbolicLink()) throw new TypeError(`Compiled workflows reject symlink ${entry.name}`);
    const path = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await filesBelow(join(root, entry.name), path));
    else if (entry.isFile()) files.push(path);
    else throw new TypeError(`Compiled workflows reject non-file ${path}`);
  }
  return files;
}

async function check(files) {
  const actualFiles = await filesBelow(compiledRoot);
  const expectedFiles = [...files.keys()].sort(compareUtf8);
  if (actualFiles.length !== expectedFiles.length || actualFiles.some((path, index) => path !== expectedFiles[index])) {
    throw new TypeError("Committed compiled workflow file set differs from canonical output");
  }
  for (const path of expectedFiles) {
    const actual = await readFile(join(compiledRoot, path));
    if (!actual.equals(files.get(path))) throw new TypeError(`Committed compiled workflow differs: ${path}`);
  }
}

async function write(files) {
  const stagingRoot = join(workflowsRoot, `.compiled-build-${process.pid}`);
  const backupRoot = join(workflowsRoot, `.compiled-backup-${process.pid}`);
  await rm(stagingRoot, { force: true, recursive: true });
  try {
    for (const [path, bytes] of files) {
      const target = join(stagingRoot, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: "wx", mode: 0o644 });
    }
    await rename(compiledRoot, backupRoot).catch((error) => { if (error.code !== "ENOENT") throw error; });
    try {
      await rename(stagingRoot, compiledRoot);
    } catch (error) {
      await rename(backupRoot, compiledRoot).catch(() => undefined);
      throw error;
    }
    await rm(backupRoot, { force: true, recursive: true });
  } finally {
    await rm(stagingRoot, { force: true, recursive: true });
  }
}

function parseArguments() {
  const [mode, confirmation, ...extra] = process.argv.slice(2);
  if (extra.length !== 0 || (mode === "--check" && confirmation !== undefined) ||
    (mode === "--write" && confirmation !== "--accept-reviewed-output") ||
    (mode !== "--check" && mode !== "--write")) {
    throw new TypeError("Usage: node scripts/compile-workflows.mjs --check | --write --accept-reviewed-output");
  }
  return mode;
}

async function main() {
  const mode = parseArguments();
  const result = await build();
  if (mode === "--check") await check(result.files);
  else await write(result.files);
  process.stdout.write(`${result.catalog.entries.length} workflow catalog entries verified\n`);
}

if (resolve(process.argv[1] ?? "") === scriptPath) await main();
