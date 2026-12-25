import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  requireCleanAgentCreationCandidate,
  requireSameCleanAgentCreationCandidate,
  validAgentCreationCandidate,
  writeAgentCreationEvidence,
} from "./evidence.mjs";

const FRAMEWORK_IMPORT = /\b(?:import\s*|from\s*|(?:require|import)\s*\(\s*)["'](@(?:openai\/agents(?:\/[^"']*)?|deepseek-ai\/[^"']+))["']/gu;
const PUBLIC_DSH_ENTRY = /^@deepseek-ai\/(?:cordis|dsh-[a-z0-9-]+(?:\/client)?)$/u;

const AGENT_AUTHORITY_PATTERNS = [
  /\bPipelineRunner\b/u,
  /\bnew\s+AgentPlanningCoordinator\b/u,
  /\bcoordinator\.(?:start|cancel|resume)\s*\(/u,
];

const EXECUTABLE_SKILL_KEYS = ["code", "function", "handler", "execute", "script", "entry"];

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const COMPILED_SKILL_INDEX_FILE = "index.v2.json";
const SHA256 = /^[a-f0-9]{64}$/u;

async function readSourceFiles(dir, readText, acc = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "out" || entry.name === "dist") continue;
      await readSourceFiles(path, readText, acc);
    } else if (SOURCE_EXTENSIONS.has(entry.name.match(/\.[^.]+$/u)?.[0] ?? "")) {
      acc.push({ path, source: await readText(path) });
    }
  }
  return acc;
}

function inFrameworkAdapter(root, filePath) {
  const rel = relative(resolve(root), filePath).replaceAll("\\", "/");
  return rel.startsWith("packages/dsh-integration/");
}

function inUtility(root, filePath) {
  const rel = relative(resolve(root), filePath).replaceAll("\\", "/");
  return rel.startsWith("apps/desktop/src/utility/");
}

function inSkills(root, filePath) {
  const rel = relative(resolve(root), filePath).replaceAll("\\", "/");
  return rel.startsWith("resources/skills/");
}

export async function scanAgentCreationProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const readText = options.readText ?? ((path) => readFile(path, "utf8"));
  const violations = [];

  const [packagesSources, desktopSources] = await Promise.all([
    readSourceFiles(join(root, "packages"), readText),
    readSourceFiles(join(root, "apps", "desktop", "src"), readText),
  ]);
  const allSources = [...packagesSources, ...desktopSources];

  for (const { path, source } of allSources) {
    for (const [, id] of source.matchAll(FRAMEWORK_IMPORT)) {
      if (!inFrameworkAdapter(root, path) || !PUBLIC_DSH_ENTRY.test(id)) {
        violations.push("agent_framework_outside_adapter");
        break;
      }
    }
  }
  for (const { path, source } of desktopSources) {
    if (!inUtility(root, path) && AGENT_AUTHORITY_PATTERNS.some((re) => re.test(source))) {
      violations.push("agent_authority_outside_utility");
    }
  }

  const skillEntries = await readdir(join(root, "resources", "skills"), {
    withFileTypes: true,
  });
  for (const entry of skillEntries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw new TypeError("Current skill source must be a package directory");
    }
    const skillPath = join(root, "resources", "skills", entry.name, "skill.json");
    const raw = await readText(skillPath);
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TypeError("Agent-creation skill manifest must be a JSON object");
    }
    if (EXECUTABLE_SKILL_KEYS.some((key) => key in parsed)) {
      violations.push("executable_skill_manifest");
    }
  }

  if (!await hasExactCompiledSkillInventory(root)) {
    violations.push("compiled_skill_inventory_invalid");
  }

  return Object.freeze([...new Set(violations)].sort());
}

async function hasExactCompiledSkillInventory(repositoryRoot) {
  const root = join(repositoryRoot, "resources", "compiled-skills");
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
    if (entries.some((entry) => !entry.isFile() || entry.isSymbolicLink())) return false;
    const indexBytes = await readFile(join(root, COMPILED_SKILL_INDEX_FILE));
    const index = JSON.parse(indexBytes.toString("utf8"));
    if (!validInventory(index)) return false;
    const expected = [
      COMPILED_SKILL_INDEX_FILE,
      ...index.entries.map((entry) => entry.path),
    ].sort();
    const actual = entries.map((entry) => entry.name).sort();
    if (
      actual.length !== expected.length ||
      actual.some((name, index) => name !== expected[index])
    ) return false;
    for (const entry of index.entries) {
      const rawBundle = JSON.parse(await readFile(join(root, entry.path), "utf8"));
      if (
        rawBundle === null ||
        typeof rawBundle !== "object" ||
        Array.isArray(rawBundle) ||
        rawBundle.schema_version !== 2 ||
        rawBundle.bundle_digest !== entry.bundle_digest ||
        rawBundle.manifest?.id !== entry.id ||
        rawBundle.manifest?.version !== entry.version
      ) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function validInventory(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value.schema_version !== 2 ||
    !Array.isArray(value.entries) ||
    !SHA256.test(value.inventory_digest) ||
    Object.keys(value).length !== 3 ||
    !Object.hasOwn(value, "entries") ||
    !Object.hasOwn(value, "inventory_digest") ||
    !Object.hasOwn(value, "schema_version")
  ) return false;
  const expectedDigest = createHash("sha256")
    .update(canonicalJson({ entries: value.entries, schema_version: 2 }))
    .digest("hex");
  if (expectedDigest !== value.inventory_digest) return false;
  const identities = new Set();
  return value.entries.every((entry) => {
    if (
      entry === null ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      Object.keys(entry).length !== 5 ||
      !SHA256.test(entry.bundle_digest) ||
      typeof entry.id !== "string" ||
      typeof entry.version !== "string" ||
      (entry.source !== "bundle-v2") ||
      entry.path !== `${entry.bundle_digest}.v2.json`
    ) return false;
    const identity = `${entry.id}@${entry.version}`;
    if (identities.has(identity)) return false;
    identities.add(identity);
    return true;
  });
}

function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : (() => { throw new TypeError("Invalid JSON number"); })();
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value !== "object") throw new TypeError("Invalid JSON value");
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

export async function runAgentCreationProductionScan(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? process.cwd());
  const inspectedCandidate = options.candidate === undefined;
  const candidate = inspectedCandidate
    ? await requireCleanAgentCreationCandidate(
      repositoryRoot,
      options.inspectCandidate,
    )
    : validAgentCreationCandidate(options.candidate);
  const violations = await scanAgentCreationProductionSources(
    repositoryRoot,
    options.scanOptions,
  );
  if (violations.length > 0) {
    throw new Error(`Agent-creation production scan found violations: ${violations.join(", ")}`);
  }
  const record = Object.freeze({
    candidate_sha: candidate,
    local_status: "LOCAL_PASS",
    schema_version: 1,
    violations,
  });
  if (inspectedCandidate) {
    await requireSameCleanAgentCreationCandidate(
      repositoryRoot,
      candidate,
      options.inspectCandidate,
    );
  }
  await (options.writeEvidence ?? writeAgentCreationEvidence)(
    resolve(
      options.outputPath ??
        join(repositoryRoot, "test-results", "agent-creation", "scan-report.json"),
    ),
    record,
    repositoryRoot,
  );
  return record;
}

if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  runAgentCreationProductionScan().then((record) => {
    process.stdout.write(
      `AGENT_CREATION_PRODUCTION_SCAN_PASS violations=${record.violations.length}\n`,
    );
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
