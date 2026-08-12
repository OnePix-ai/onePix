import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  requireCleanAgentCreationCandidate,
  requireSameCleanAgentCreationCandidate,
  validAgentCreationCandidate,
  writeAgentCreationEvidence,
} from "./evidence.mjs";

const AGENT_FRAMEWORK_PATTERNS = [
  /\bimport\s+["']@openai\/agents["']/u,
  /\bfrom\s+["']@openai\/agents["']/u,
  /\brequire\s*\(\s*["']@openai\/agents["']\)/u,
  /\bimport\s*\(\s*["']@openai\/agents["']\)/u,
];

const AGENT_AUTHORITY_PATTERNS = [
  /\bPipelineRunner\b/u,
  /\bnew\s+AgentPlanningCoordinator\b/u,
  /\bcoordinator\.(?:start|cancel|resume)\s*\(/u,
];

const EXECUTABLE_SKILL_KEYS = ["code", "function", "handler", "execute", "script", "entry"];

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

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

function inAgentRuntime(root, filePath) {
  const rel = relative(resolve(root), filePath).replaceAll("\\", "/");
  return rel.startsWith("packages/agent-runtime/");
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
    if (AGENT_FRAMEWORK_PATTERNS.some((re) => re.test(source))) {
      if (!inAgentRuntime(root, path)) {
        violations.push("agent_framework_outside_adapter");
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
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const skillPath = join(root, "resources", "skills", entry.name);
    const raw = await readText(skillPath);
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TypeError("Agent-creation skill manifest must be a JSON object");
    }
    if (EXECUTABLE_SKILL_KEYS.some((key) => key in parsed)) {
      violations.push("executable_skill_manifest");
    }
  }

  return Object.freeze([...new Set(violations)].sort());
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
