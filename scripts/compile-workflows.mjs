import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalProviderJson } from "../packages/provider-adapters/src/core/canonical-json.ts";
import {
  compileComfyUiSource,
  compileRunningHubSource,
  parseJsonWithoutDuplicateKeys,
} from "../packages/provider-adapters/src/workflow/compiler.ts";
import {
  readVerifiedFile,
  requireVerifiedDirectory,
  resolveVerifiedDirectory,
  verifiedFilesBelow,
} from "./workflow-file-guard.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "..");

function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function parseJson(text, label) {
  return parseJsonWithoutDuplicateKeys(text, label);
}

function canonicalBytes(value) {
  return Buffer.from(`${canonicalProviderJson(value)}\n`, "utf8");
}

async function manifestEntries(workflowsRoot) {
  const parsed = parseJson((await readVerifiedFile(workflowsRoot, "manifest.json", "Workflow manifest")).toString("utf8"), "Workflow manifest");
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

async function build(workflowsRoot, sourceRoot) {
  const entries = await manifestEntries(workflowsRoot);
  const catalogEntries = [];
  const files = new Map();
  for (const entry of entries) {
    const source = { path: entry.path, text: (await readVerifiedFile(sourceRoot, entry.path, `Committed workflow ${entry.path}`)).toString("utf8") };
    if (entry.path.startsWith("runninghub/")) {
      const compiled = compileRunningHubSource(source);
      catalogEntries.push({ availability: "mapping-required", descriptor: compiled.descriptor });
      files.set(`runninghub/${compiled.workflow_id}.json`, canonicalBytes({
        kind: compiled.kind,
        source: compiled.source,
        source_sha256: compiled.source_sha256,
        workflow_id: compiled.workflow_id,
      }));
      continue;
    }
    const compiled = compileComfyUiSource(source);
    catalogEntries.push({ availability: compiled.availability, descriptor: compiled.availability === "ready" ? compiled.bundle.descriptor : compiled.descriptor });
    if (compiled.availability === "ready") {
      files.set(`comfyui/${compiled.bundle.descriptor.workflow_id}.json`, canonicalBytes(compiled.bundle));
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

async function check(files, compiledRoot) {
  const actualFiles = (await verifiedFilesBelow(compiledRoot)).sort(compareUtf8);
  const expectedFiles = [...files.keys()].sort(compareUtf8);
  if (actualFiles.length !== expectedFiles.length || actualFiles.some((path, index) => path !== expectedFiles[index])) {
    throw new TypeError("Committed compiled workflow file set differs from canonical output");
  }
  for (const path of expectedFiles) {
    const actual = await readVerifiedFile(compiledRoot, path, `Compiled workflow ${path}`);
    if (!actual.equals(files.get(path))) throw new TypeError(`Committed compiled workflow differs: ${path}`);
  }
}

export async function verifyCompiledWorkflows({ repositoryRoot: root }) {
  const verifiedRepositoryRoot = await requireVerifiedDirectory(root, "Repository root");
  const workflowsRoot = await resolveVerifiedDirectory(verifiedRepositoryRoot, "resources/workflows", "Workflow root");
  const sourceRoot = await resolveVerifiedDirectory(workflowsRoot, "source", "Committed workflow source root");
  const compiledRoot = await resolveVerifiedDirectory(workflowsRoot, "compiled", "Compiled workflow root");
  const result = await build(workflowsRoot, sourceRoot);
  await check(result.files, compiledRoot);
  return result.catalog.entries;
}

async function write(files, compiledRoot, workflowsRoot) {
  const stagingRoot = join(workflowsRoot, `.compiled-build-${process.pid}`);
  const backupRoot = join(workflowsRoot, `.compiled-backup-${process.pid}`);
  await rm(stagingRoot, { force: true, recursive: true });
  try {
    for (const [path, bytes] of files) {
      const target = join(stagingRoot, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: "wx", mode: 0o644 });
    }
    await rename(compiledRoot, backupRoot);
    try {
      await rename(stagingRoot, compiledRoot);
    } catch (error) {
      await rename(backupRoot, compiledRoot);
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
  const verifiedRepositoryRoot = await requireVerifiedDirectory(repositoryRoot, "Repository root");
  const workflowsRoot = await resolveVerifiedDirectory(verifiedRepositoryRoot, "resources/workflows", "Workflow root");
  const sourceRoot = await resolveVerifiedDirectory(workflowsRoot, "source", "Committed workflow source root");
  const compiledRoot = await resolveVerifiedDirectory(workflowsRoot, "compiled", "Compiled workflow root");
  const result = await build(workflowsRoot, sourceRoot);
  if (mode === "--check") await check(result.files, compiledRoot);
  else await write(result.files, compiledRoot, workflowsRoot);
  process.stdout.write(`${result.catalog.entries.length} workflow catalog entries verified\n`);
}

if (resolve(process.argv[1] ?? "") === scriptPath) await main();
