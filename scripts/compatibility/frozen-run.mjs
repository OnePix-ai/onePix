import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_DIRECTORY_DEPTH = 8;
export const MAX_FIXTURE_BYTES = 1024 * 1024;
export const MAX_FIXTURE_FILES = 64;
export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_MANIFEST_ENTRIES = 64;

let beforeOpenForTest;
let beforeManifestPathForTest;

export function setFrozenReadHookForTest(hook) {
  beforeOpenForTest = hook;
  return () => { beforeOpenForTest = undefined; };
}

export function setFrozenManifestPathHookForTest(hook) {
  beforeManifestPathForTest = hook;
  return () => { beforeManifestPathForTest = undefined; };
}

function exactRecord(value, keys, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
  if (JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...keys].sort())) throw new TypeError(`${label} fields differ`);
  return value;
}

function rejectDuplicateMembers(text, label) {
  let index = 0;
  const whitespace = () => { while (/\s/u.test(text[index] ?? "")) index += 1; };
  const string = () => {
    const start = index;
    if (text[index++] !== '"') throw new TypeError(`${label} is not valid JSON`);
    while (index < text.length && text[index] !== '"') {
      if (text[index] === "\\") index += text[index + 1] === "u" ? 6 : 2;
      else index += 1;
    }
    if (text[index++] !== '"') throw new TypeError(`${label} is not valid JSON`);
    return JSON.parse(text.slice(start, index));
  };
  const value = () => {
    whitespace();
    if (text[index] === '"') return string();
    if (text[index] === "{") {
      index += 1; whitespace(); const keys = new Set();
      if (text[index] === "}") { index += 1; return; }
      while (true) {
        whitespace(); const key = string();
        if (keys.has(key)) throw new TypeError(`${label} has duplicate JSON member: ${key}`);
        keys.add(key); whitespace();
        if (text[index++] !== ":") throw new TypeError(`${label} is not valid JSON`);
        value(); whitespace();
        if (text[index] === "}") { index += 1; return; }
        if (text[index++] !== ",") throw new TypeError(`${label} is not valid JSON`);
      }
    }
    if (text[index] === "[") {
      index += 1; whitespace();
      if (text[index] === "]") { index += 1; return; }
      while (true) { value(); whitespace(); if (text[index] === "]") { index += 1; return; } if (text[index++] !== ",") throw new TypeError(`${label} is not valid JSON`); }
    }
    const start = index;
    while (index < text.length && !/[\s,}\]]/u.test(text[index])) index += 1;
    if (start === index) throw new TypeError(`${label} is not valid JSON`);
  };
  value(); whitespace();
  if (index !== text.length) throw new TypeError(`${label} is not valid JSON`);
}

export function parseJsonWithoutDuplicateMembers(bytes, label) {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new TypeError(`${label} is not valid UTF-8`);
  rejectDuplicateMembers(text, label);
  try { return JSON.parse(text); } catch { throw new TypeError(`${label} is not valid JSON`); }
}

function freeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
  return value;
}

function sameIdentity(left, right) { return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode; }
function filesystemPath(value) { return typeof value === "string" ? value : fileURLToPath(value); }

async function canonicalRoot(root) {
  const supplied = resolve(filesystemPath(root));
  const canonical = await realpath(supplied);
  if (supplied !== canonical) throw new TypeError("Frozen root must be canonical without symlinked components");
  const metadata = await lstat(canonical);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new TypeError("Frozen root is not a regular directory");
  return { identity: metadata, path: canonical };
}

function containedPath(root, candidate, label) {
  const path = resolve(root, candidate);
  const location = relative(root, path);
  if (location === "" || location === ".." || location.startsWith(`..${sep}`) || location.includes(`..${sep}`)) throw new TypeError(`${label} escaped root`);
  return path;
}

async function hierarchy(root, path, label) {
  // The root and every ancestor are treated as immutable during one read: their
  // device/inode identities are captured before opening and enforced afterwards.
  const chain = [{ path: root.path, identity: root.identity }];
  const parts = relative(root.path, path).split(sep);
  let current = root.path;
  for (const part of parts.slice(0, -1)) {
    current = resolve(current, part);
    const metadata = await lstat(current);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new TypeError(`${label} parent is not a regular directory`);
    chain.push({ path: current, identity: metadata });
  }
  return chain;
}

async function assertHierarchy(chain, label) {
  for (const item of chain) {
    const metadata = await lstat(item.path);
    if (!metadata.isDirectory() || metadata.isSymbolicLink() || !sameIdentity(item.identity, metadata)) throw new TypeError(`${label} parent changed during read`);
  }
}

async function readBounded(handle, size, maximum, label) {
  if (size > maximum) throw new TypeError(`${label} is too large`);
  const bytes = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
    if (bytesRead === 0) throw new TypeError(`${label} changed during read`);
    offset += bytesRead;
  }
  const extra = Buffer.allocUnsafe(1);
  if ((await handle.read(extra, 0, 1, size)).bytesRead !== 0) throw new TypeError(`${label} changed during read`);
  return bytes;
}

async function verifiedFile(root, candidate, label, maximum) {
  const path = containedPath(root.path, candidate, label);
  const chain = await hierarchy(root, path, label);
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink()) throw new TypeError(`${label} is not a regular file`);
  await beforeOpenForTest?.({ label, path });
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = await handle.stat();
    if (!opened.isFile() || !sameIdentity(before, opened)) throw new TypeError(`${label} changed during read`);
    const bytes = await readBounded(handle, opened.size, maximum, label);
    await assertHierarchy(chain, label);
    const after = await lstat(path);
    if (!after.isFile() || after.isSymbolicLink() || !sameIdentity(opened, after)) throw new TypeError(`${label} changed during read`);
    return bytes;
  } catch (error) {
    if (error?.code === "ELOOP") throw new TypeError(`${label} is not a regular file`);
    throw error;
  } finally { await handle?.close(); }
}

async function indexedFiles(root, directory = root.path, depth = 0, files = []) {
  if (depth > MAX_DIRECTORY_DEPTH) throw new TypeError("Frozen fixture directory depth exceeds limit");
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink()) throw new TypeError("Frozen fixture contains a symlink");
    if (metadata.isDirectory()) await indexedFiles(root, path, depth + 1, files);
    else if (metadata.isFile()) files.push(relative(root.path, path).split(sep).join("/"));
    else throw new TypeError("Frozen fixture contains a non-regular file");
    if (files.length > MAX_FIXTURE_FILES) throw new TypeError("Frozen fixture file count exceeds limit");
  }
  return files.sort();
}

function parseEntry(value, index) {
  const entry = exactRecord(value, ["path", "sha256"], `manifest entry ${index}`);
  if (typeof entry.path !== "string" || !/^[A-Za-z0-9._/-]+\.json$/u.test(entry.path)) throw new TypeError(`manifest entry ${index} path is invalid`);
  if (typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(entry.sha256)) throw new TypeError(`manifest entry ${index} digest is invalid`);
  return { path: entry.path, sha256: entry.sha256 };
}

export async function readFrozenEntrySnapshot(root, entry) {
  const canonical = await canonicalRoot(root);
  const parsed = parseEntry(entry, 0);
  const bytes = await verifiedFile(canonical, parsed.path, "Frozen entry", MAX_FIXTURE_BYTES);
  if (createHash("sha256").update(bytes).digest("hex") !== parsed.sha256) throw new TypeError(`Frozen entry digest differs: ${parsed.path}`);
  const value = freeze(parseJsonWithoutDuplicateMembers(bytes, `Frozen entry ${parsed.path}`));
  return Object.freeze({ get bytes() { return Buffer.from(bytes); }, value });
}

export async function readFrozenEntry(root, entry) {
  return (await readFrozenEntrySnapshot(root, entry)).value;
}

export async function readFrozenManifest(root, manifestPath) {
  const canonical = await canonicalRoot(root);
  await beforeManifestPathForTest?.({ manifestPath, root: canonical.path });
  const location = relative(canonical.path, resolve(filesystemPath(manifestPath))).split(sep).join("/");
  const bytes = await verifiedFile(canonical, location, "Frozen manifest", MAX_MANIFEST_BYTES);
  const manifest = exactRecord(parseJsonWithoutDuplicateMembers(bytes, "Frozen manifest"), ["entries", "schema_version"], "manifest");
  if (manifest.schema_version !== 1 || !Array.isArray(manifest.entries) || manifest.entries.length > MAX_MANIFEST_ENTRIES) throw new TypeError("manifest schema_version, entries, or entry count is invalid");
  const entries = manifest.entries.map(parseEntry);
  const paths = entries.map((entry) => entry.path);
  if (new Set(paths).size !== paths.length) throw new TypeError("manifest has duplicate entry paths");
  if (JSON.stringify(paths) !== JSON.stringify([...paths].sort())) throw new TypeError("manifest entries are not sorted");
  for (const entry of entries) await readFrozenEntry(canonical.path, entry);
  const retained = (await indexedFiles(canonical)).filter((path) => path !== location);
  if (JSON.stringify(paths) !== JSON.stringify(retained)) throw new TypeError("Frozen fixture has unindexed or missing files");
  return freeze({ entries, schema_version: 1 });
}
