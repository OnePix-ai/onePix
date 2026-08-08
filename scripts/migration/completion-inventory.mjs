import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const MILESTONE_IDS = Object.freeze(Array.from({ length: 10 }, (_, index) => `M${index}`));
const MILESTONE_FIELDS = Object.freeze(["capabilities", "owners", "tests", "gates"]);

export function validateCompletionInventory(value) {
  if (!isRecord(value)) {
    throw new TypeError("Completion inventory must be an object");
  }
  if (value.schema_version !== 1) {
    throw new TypeError("Completion inventory schema_version must be 1");
  }
  if (typeof value.source_task_id !== "string" || value.source_task_id.length === 0) {
    throw new TypeError("Completion inventory source_task_id must be a nonempty string");
  }
  if (!Array.isArray(value.milestones) || value.milestones.length !== MILESTONE_IDS.length) {
    throw new TypeError("Completion inventory must contain exactly M0 through M9");
  }

  const capabilities = new Set();
  const milestones = value.milestones.map((milestone, index) => {
    if (!isRecord(milestone) || milestone.id !== MILESTONE_IDS[index]) {
      throw new TypeError("Completion inventory milestones must be ordered M0 through M9");
    }
    const normalized = { id: milestone.id };
    for (const field of MILESTONE_FIELDS) {
      if (!isNonemptyStringArray(milestone[field])) {
        throw new TypeError(`Completion inventory ${milestone.id} ${field} must be a nonempty string array`);
      }
      if ((field === "owners" || field === "tests") && !milestone[field].every(isCanonicalRepositoryPath)) {
        throw new TypeError(`Completion inventory ${milestone.id} ${field} must use canonical repository-relative paths`);
      }
      normalized[field] = Object.freeze([...milestone[field]]);
    }
    for (const capability of normalized.capabilities) {
      if (capabilities.has(capability)) {
        throw new TypeError(`Completion inventory capability is duplicated: ${capability}`);
      }
      capabilities.add(capability);
    }
    return Object.freeze(normalized);
  });

  return Object.freeze({
    schema_version: value.schema_version,
    source_task_id: value.source_task_id,
    milestones: Object.freeze(milestones),
  });
}

export async function verifyCompletionInventory(repositoryRoot, value) {
  const inventory = validateCompletionInventory(value);
  const canonicalRoot = await realpath(resolve(repositoryRoot));
  for (const milestone of inventory.milestones) {
    for (const path of [...milestone.owners, ...milestone.tests]) {
      const lexicalPath = resolve(canonicalRoot, path);
      assertContained(canonicalRoot, lexicalPath, path);
      const physicalPath = await realpath(lexicalPath);
      assertContained(canonicalRoot, physicalPath, path);
    }
  }
  return inventory;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonemptyStringArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === "string" && entry.length > 0);
}

function isCanonicalRepositoryPath(path) {
  if (typeof path !== "string" || path.length === 0 || path.includes("\\") || path.includes("\0")) {
    return false;
  }
  if (isAbsolute(path) || /^[A-Za-z]:/u.test(path)) {
    return false;
  }
  return path.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function assertContained(repositoryRoot, candidate, inventoryPath) {
  const fromRoot = relative(repositoryRoot, candidate);
  if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new TypeError(`Completion inventory path resolves outside the repository: ${inventoryPath}`);
  }
}

async function main(inventoryArgument) {
  const inventoryPath = resolve(process.cwd(), inventoryArgument ?? "docs/migration/completion-inventory.json");
  const inventory = await verifyCompletionInventory(process.cwd(), JSON.parse(await readFile(inventoryPath, "utf8")));
  process.stdout.write(`MIGRATION_INVENTORY_VALID milestones=${inventory.milestones.length}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv[2]);
}
