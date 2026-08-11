import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const MILESTONE_IDS = Object.freeze(Array.from({ length: 10 }, (_, index) => `M${index}`));
const MILESTONE_FIELDS = Object.freeze(["capabilities", "owners", "tests", "gates"]);
const EVIDENCE_FIELDS = Object.freeze(["audit_anchor", "local_status"]);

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
    if (!isCompletionEvidence(milestone.evidence)) {
      throw new TypeError(`Completion inventory ${milestone.id} evidence must bind a local PASS to a canonical audit anchor`);
    }
    normalized.evidence = Object.freeze({
      audit_anchor: milestone.evidence.audit_anchor,
      local_status: milestone.evidence.local_status,
    });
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
  const auditAnchorsByPath = new Map();
  for (const milestone of inventory.milestones) {
    const anchorSeparator = milestone.evidence.audit_anchor.indexOf("#");
    const auditPath = milestone.evidence.audit_anchor.slice(0, anchorSeparator);
    const auditFragment = milestone.evidence.audit_anchor.slice(anchorSeparator + 1);
    const lexicalAuditPath = resolve(canonicalRoot, auditPath);
    assertContained(canonicalRoot, lexicalAuditPath, auditPath);
    const physicalAuditPath = await realpath(lexicalAuditPath);
    assertContained(canonicalRoot, physicalAuditPath, auditPath);
    let auditAnchors = auditAnchorsByPath.get(physicalAuditPath);
    if (auditAnchors === undefined) {
      auditAnchors = markdownHeadingAnchors(await readFile(physicalAuditPath, "utf8"));
      auditAnchorsByPath.set(physicalAuditPath, auditAnchors);
    }
    if (!auditAnchors.has(auditFragment)) {
      throw new TypeError(`Completion inventory audit anchor does not exist: ${milestone.evidence.audit_anchor}`);
    }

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

function isCompletionEvidence(value) {
  if (!isRecord(value)) {
    return false;
  }
  const keys = Object.keys(value).sort();
  if (keys.length !== EVIDENCE_FIELDS.length || keys.some((key, index) => key !== EVIDENCE_FIELDS[index])) {
    return false;
  }
  if (value.local_status !== "PASS" || typeof value.audit_anchor !== "string") {
    return false;
  }
  const separator = value.audit_anchor.indexOf("#");
  if (separator <= 0 || separator !== value.audit_anchor.lastIndexOf("#")) {
    return false;
  }
  const path = value.audit_anchor.slice(0, separator);
  const fragment = value.audit_anchor.slice(separator + 1);
  return path.endsWith(".md") && isCanonicalRepositoryPath(path) &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(fragment);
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

function markdownHeadingAnchors(source) {
  const anchors = new Set();
  for (const line of source.split(/\r?\n/u)) {
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/u.exec(line)?.[1];
    if (heading === undefined) {
      continue;
    }
    const anchor = heading.toLowerCase()
      .replace(/[^a-z0-9\s-]/gu, "")
      .trim()
      .replace(/\s+/gu, "-")
      .replace(/-+/gu, "-");
    if (anchor.length > 0) {
      anchors.add(anchor);
    }
  }
  return anchors;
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
