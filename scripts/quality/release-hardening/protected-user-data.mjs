import { constants } from "node:fs";
import {
  lstat,
  open,
  readdir,
  realpath,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, isAbsolute, join, normalize, resolve } from "node:path";

const MAX_ENTRIES = 10_000;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const digestPattern = /^[a-f0-9]{64}$/u;
const relativePathPattern = /^(?!\.\.?$)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._ -]+(?:\/[A-Za-z0-9._ -]+)*$/u;

function fail(message) {
  throw new TypeError(message);
}

function plainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected) {
  return plainRecord(value) &&
    Object.keys(value).sort().join("\n") === [...expected].sort().join("\n");
}

function stableMode(stats) {
  return Number(stats.mode & 0o777n);
}

function sameIdentity(left, right) {
  return left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.nlink === right.nlink &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs;
}

function assertCanonicalName(name) {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0")
  ) {
    fail("Protected user data contains an invalid path entry");
  }
}

async function directorySnapshot(path) {
  const entries = await readdir(path, { withFileTypes: true });
  const names = entries.map(({ name }) => {
    assertCanonicalName(name);
    return name;
  }).sort();
  if (new Set(names).size !== names.length) {
    fail("Protected user data contains a duplicate path entry");
  }
  return { entries, names };
}

function freezeEntry(entry) {
  return Object.freeze(entry);
}

export async function snapshotProtectedUserData(root, options = {}) {
  if (
    typeof root !== "string" ||
    root.length === 0 ||
    root.includes("\0") ||
    !isAbsolute(root) ||
    normalize(root) !== root ||
    basename(root) !== ".onepix"
  ) {
    fail("Protected user data root must be an absolute canonical .onepix path");
  }
  if (!plainRecord(options) ||
      Object.keys(options).some((key) => key !== "afterFileOpened") ||
      (options.afterFileOpened !== undefined &&
        typeof options.afterFileOpened !== "function")) {
    fail("Protected user data snapshot options are invalid");
  }
  const canonicalRoot = await realpath(root);
  if (canonicalRoot !== resolve(root)) {
    fail("Protected user data root cannot be a link");
  }
  const rootBefore = await lstat(root, { bigint: true });
  if (!rootBefore.isDirectory() || rootBefore.isSymbolicLink()) {
    fail("Protected user data root must be a real directory");
  }

  const entries = [];
  let totalBytes = 0;
  async function visit(directory, prefix) {
    const directoryBefore = await lstat(directory, { bigint: true });
    if (!directoryBefore.isDirectory() || directoryBefore.isSymbolicLink()) {
      fail("Protected user data directory identity changed");
    }
    const initial = await directorySnapshot(directory);
    const byName = new Map(initial.entries.map((entry) => [entry.name, entry]));
    for (const name of initial.names) {
      const dirent = byName.get(name);
      const path = join(directory, name);
      const relativePath = prefix === "" ? name : `${prefix}/${name}`;
      if (entries.length >= MAX_ENTRIES) {
        fail("Protected user data inventory exceeds its entry bound");
      }
      if (dirent.isSymbolicLink()) {
        fail("Protected user data cannot contain a link");
      }
      const before = await lstat(path, { bigint: true });
      if (before.isSymbolicLink()) {
        fail("Protected user data cannot contain a link");
      }
      if (before.isDirectory()) {
        entries.push(freezeEntry({
          kind: "directory",
          mode: stableMode(before),
          path: relativePath,
          sha256: null,
          size: 0,
        }));
        await visit(path, relativePath);
        const after = await lstat(path, { bigint: true });
        if (!sameIdentity(before, after)) {
          fail("Protected user data directory changed during snapshot");
        }
        continue;
      }
      if (!before.isFile()) {
        fail("Protected user data contains an unsupported entry kind");
      }
      if (before.nlink !== 1n) {
        fail("Protected user data cannot contain a hard link");
      }
      if (before.size > BigInt(MAX_FILE_BYTES)) {
        fail("Protected user data file exceeds its size bound");
      }
      const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
      const handle = await open(path, flags);
      let bytes;
      try {
        const opened = await handle.stat({ bigint: true });
        if (!opened.isFile() || !sameIdentity(before, opened)) {
          fail("Protected user data file identity changed before read");
        }
        await options.afterFileOpened?.(relativePath);
        bytes = await handle.readFile();
        const openedAfter = await handle.stat({ bigint: true });
        if (!sameIdentity(opened, openedAfter) ||
            BigInt(bytes.byteLength) !== opened.size) {
          fail("Protected user data file changed during read");
        }
      } finally {
        await handle.close();
      }
      const after = await lstat(path, { bigint: true });
      if (!sameIdentity(before, after)) {
        fail("Protected user data file identity changed after read");
      }
      totalBytes += bytes.byteLength;
      if (totalBytes > MAX_TOTAL_BYTES) {
        fail("Protected user data tree exceeds its byte bound");
      }
      entries.push(freezeEntry({
        kind: "file",
        mode: stableMode(before),
        path: relativePath,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        size: bytes.byteLength,
      }));
    }
    const final = await directorySnapshot(directory);
    const directoryAfter = await lstat(directory, { bigint: true });
    if (initial.names.join("\n") !== final.names.join("\n") ||
        !sameIdentity(directoryBefore, directoryAfter)) {
      fail("Protected user data directory changed during snapshot");
    }
  }

  await visit(root, "");
  const rootAfter = await lstat(root, { bigint: true });
  if (!sameIdentity(rootBefore, rootAfter)) {
    fail("Protected user data root changed during snapshot");
  }
  entries.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0
  );
  return Object.freeze({
    entries: Object.freeze(entries),
    schema_version: 1,
  });
}

function parseManifest(value) {
  if (!exactKeys(value, ["entries", "schema_version"]) ||
      value.schema_version !== 1 ||
      !Array.isArray(value.entries) ||
      value.entries.length > MAX_ENTRIES) {
    fail("Protected user data manifest is invalid");
  }
  const entries = [];
  let previous = "";
  let totalBytes = 0;
  for (const valueEntry of value.entries) {
    if (!exactKeys(valueEntry, ["kind", "mode", "path", "sha256", "size"]) ||
        typeof valueEntry.path !== "string" ||
        valueEntry.path.length > 1024 ||
        !relativePathPattern.test(valueEntry.path) ||
        valueEntry.path.includes("\\") ||
        !Number.isInteger(valueEntry.mode) ||
        valueEntry.mode < 0 ||
        valueEntry.mode > 0o777 ||
        !Number.isSafeInteger(valueEntry.size) ||
        valueEntry.size < 0) {
      fail("Protected user data manifest entry is invalid");
    }
    if (previous !== "" && valueEntry.path <= previous) {
      fail("Protected user data manifest contains duplicate or unsorted paths");
    }
    previous = valueEntry.path;
    if (valueEntry.kind === "directory") {
      if (valueEntry.sha256 !== null || valueEntry.size !== 0) {
        fail("Protected user data directory manifest entry is invalid");
      }
    } else if (valueEntry.kind === "file") {
      if (typeof valueEntry.sha256 !== "string" ||
          !digestPattern.test(valueEntry.sha256) ||
          valueEntry.size > MAX_FILE_BYTES) {
        fail("Protected user data file manifest entry is invalid");
      }
      totalBytes += valueEntry.size;
      if (totalBytes > MAX_TOTAL_BYTES) {
        fail("Protected user data manifest exceeds its byte bound");
      }
    } else {
      fail("Protected user data manifest entry kind is invalid");
    }
    entries.push({
      kind: valueEntry.kind,
      mode: valueEntry.mode,
      path: valueEntry.path,
      sha256: valueEntry.sha256,
      size: valueEntry.size,
    });
  }
  return entries;
}

export function assertProtectedUserDataUnchanged(before, after) {
  const left = parseManifest(before);
  const right = parseManifest(after);
  if (JSON.stringify(left) !== JSON.stringify(right)) {
    fail("Protected user data changed during lifecycle operation");
  }
  return true;
}
