import { open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

function invalid(message) {
  throw new TypeError(`Release JSON ${message}`);
}

function isPlainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalValue(value, seen) {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid("contains a non-finite number");
    return value;
  }
  if (typeof value !== "object" || seen.has(value)) {
    invalid("contains an unsupported or cyclic value");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((entry) => canonicalValue(entry, seen));
    }
    if (!isPlainRecord(value)) invalid("contains a non-plain object");
    const canonical = {};
    for (const key of Object.keys(value).sort()) {
      canonical[key] = canonicalValue(value[key], seen);
    }
    return canonical;
  } finally {
    seen.delete(value);
  }
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value, new Set()));
}

export async function writeCanonicalJsonAtomic(path, value, options = {}) {
  const prefix = options.prefix ?? ".onepix-release-json-";
  const temporary = join(
    dirname(path),
    `${prefix}${basename(path)}-${process.pid}-${randomUUID()}.tmp`,
  );
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${canonicalJson(value)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
