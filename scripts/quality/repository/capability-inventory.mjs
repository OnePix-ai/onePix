import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const CAPABILITY_GROUP_IDS = Object.freeze([
  "compatibility-baseline",
  "desktop-foundation",
  "deterministic-core",
  "media-resources",
  "standard-pipeline",
  "provider-platform",
  "specialized-pipelines",
  "desktop-workflows",
  "release-hardening",
  "agent-creation",
]);
const CAPABILITY_GROUP_FIELDS = Object.freeze(["capabilities", "owners", "tests", "gates"]);
const CAPABILITY_GROUP_SCHEMA_FIELDS = Object.freeze([
  "capabilities",
  "gates",
  "id",
  "owners",
  "tests",
  "verification",
]);
const INVENTORY_FIELDS = Object.freeze(["capability_groups", "schema_version"]);
const VERIFICATION_FIELDS = Object.freeze(["local_status"]);

export function validateCapabilityInventory(value) {
  if (!isRecord(value)) {
    throw new TypeError("Capability inventory must be an object");
  }
  if (!hasOnlyFields(value, INVENTORY_FIELDS)) {
    throw new TypeError("Capability inventory fields differ");
  }
  if (value.schema_version !== 2) {
    throw new TypeError("Capability inventory schema_version must be 2");
  }
  if (!Array.isArray(value.capability_groups) || value.capability_groups.length !== CAPABILITY_GROUP_IDS.length) {
    throw new TypeError("Capability inventory must contain exactly ten capability groups");
  }

  const capabilities = new Set();
  const capabilityGroups = value.capability_groups.map((group, index) => {
    if (!isRecord(group)) {
      throw new TypeError("Capability inventory groups must be objects");
    }
    if (!hasOnlyFields(group, CAPABILITY_GROUP_SCHEMA_FIELDS)) {
      throw new TypeError(`Capability inventory ${group.id ?? index} fields differ`);
    }
    if (group.id !== CAPABILITY_GROUP_IDS[index]) {
      throw new TypeError("Capability inventory groups must use the canonical order");
    }
    const normalized = { id: group.id };
    for (const field of CAPABILITY_GROUP_FIELDS) {
      if (!isNonemptyStringArray(group[field])) {
        throw new TypeError(`Capability inventory ${group.id} ${field} must be a nonempty string array`);
      }
      if ((field === "owners" || field === "tests") && !group[field].every(isCanonicalRepositoryPath)) {
        throw new TypeError(`Capability inventory ${group.id} ${field} must use canonical repository-relative paths`);
      }
      normalized[field] = Object.freeze([...group[field]]);
    }
    if (!isCapabilityVerification(group.verification)) {
      throw new TypeError(`Capability inventory ${group.id} verification must record a local PASS`);
    }
    normalized.verification = Object.freeze({
      local_status: group.verification.local_status,
    });
    for (const capability of normalized.capabilities) {
      if (capabilities.has(capability)) {
        throw new TypeError(`Capability inventory capability is duplicated: ${capability}`);
      }
      capabilities.add(capability);
    }
    return Object.freeze(normalized);
  });

  return Object.freeze({
    schema_version: value.schema_version,
    capability_groups: Object.freeze(capabilityGroups),
  });
}

export async function verifyCapabilityInventory(repositoryRoot, value) {
  const inventory = validateCapabilityInventory(value);
  const canonicalRoot = await realpath(resolve(repositoryRoot));
  for (const group of inventory.capability_groups) {
    for (const path of [...group.owners, ...group.tests]) {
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

function hasExactFields(value, fields) {
  const keys = Object.keys(value).sort();
  return keys.length === fields.length && keys.every((key, index) => key === fields[index]);
}

function hasOnlyFields(value, fields) {
  return Object.keys(value).every((key) => fields.includes(key));
}

function isCapabilityVerification(value) {
  if (!isRecord(value)) {
    return false;
  }
  if (!hasExactFields(value, VERIFICATION_FIELDS)) {
    return false;
  }
  return value.local_status === "PASS";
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
    throw new TypeError(`Capability inventory path resolves outside the repository: ${inventoryPath}`);
  }
}

async function main(inventoryArgument) {
  const inventoryPath = resolve(process.cwd(), inventoryArgument ?? "docs/quality/capability-inventory.json");
  const inventory = await verifyCapabilityInventory(process.cwd(), JSON.parse(await readFile(inventoryPath, "utf8")));
  process.stdout.write(`CAPABILITY_INVENTORY_VALID groups=${inventory.capability_groups.length}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv[2]);
}
