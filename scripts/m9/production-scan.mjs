import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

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
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "out" || entry.name === "dist") continue;
      await readSourceFiles(path, readText, acc);
    } else if (SOURCE_EXTENSIONS.has(entry.name.match(/\.[^.]+$/u)?.[0] ?? "")) {
      try {
        acc.push({ path, source: await readText(path) });
      } catch {}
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

export async function scanM9ProductionSources(repositoryRoot, options = {}) {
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
    if (!inUtility(root, path) && AGENT_AUTHORITY_PATTERNS.some((re) => re.test(source))) {
      violations.push("agent_authority_outside_utility");
    }
  }

  let skillEntries = [];
  try {
    skillEntries = await readdir(join(root, "resources", "skills"), { withFileTypes: true });
  } catch {}
  for (const entry of skillEntries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const skillPath = join(root, "resources", "skills", entry.name);
    try {
      const raw = await readText(skillPath);
      const parsed = JSON.parse(raw);
      if (EXECUTABLE_SKILL_KEYS.some((key) => key in parsed)) {
        violations.push("executable_skill_manifest");
      }
    } catch {}
  }

  return Object.freeze([...new Set(violations)].sort());
}
