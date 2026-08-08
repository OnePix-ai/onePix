import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

function exactRecord(value, keys, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  const actualKeys = Object.keys(value).sort();
  const expectedKeys = [...keys].sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    throw new TypeError(`${label} fields differ`);
  }
  return value;
}

function decodeJson(bytes, label) {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) {
    throw new TypeError(`${label} is not valid UTF-8`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new TypeError(`${label} is not valid JSON`);
  }
}

function freeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
  return value;
}

async function canonicalRoot(root) {
  const metadata = await lstat(root);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new TypeError("Frozen root is not a regular directory");
  }
  return realpath(root);
}

function containedPath(root, candidate, label) {
  const path = resolve(root, candidate);
  const location = relative(root, path);
  if (location === "" || location === ".." || location.startsWith(`..${sep}`) || location.includes(`..${sep}`)) {
    throw new TypeError(`${label} escaped root`);
  }
  return path;
}

async function verifiedFile(root, candidate, label) {
  const path = containedPath(root, candidate, label);
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new TypeError(`${label} is not a regular file`);
  }
  const canonical = await realpath(path);
  if (relative(root, canonical).startsWith(`..${sep}`) || relative(root, canonical) === "..") {
    throw new TypeError(`${label} escaped root`);
  }
  return { bytes: await readFile(path), path };
}

async function indexedFiles(root, directory = root) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink()) throw new TypeError("Frozen fixture contains a symlink");
    if (metadata.isDirectory()) {
      files.push(...await indexedFiles(root, path));
    } else if (metadata.isFile()) {
      files.push(relative(root, path).split(sep).join("/"));
    } else {
      throw new TypeError("Frozen fixture contains a non-regular file");
    }
  }
  return files.sort();
}

function parseEntry(value, index) {
  const entry = exactRecord(value, ["path", "sha256"], `manifest entry ${index}`);
  if (typeof entry.path !== "string" || !/^[A-Za-z0-9._/-]+\.json$/u.test(entry.path)) {
    throw new TypeError(`manifest entry ${index} path is invalid`);
  }
  if (typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(entry.sha256)) {
    throw new TypeError(`manifest entry ${index} digest is invalid`);
  }
  return { path: entry.path, sha256: entry.sha256 };
}

export async function readFrozenEntry(root, entry) {
  const canonical = await canonicalRoot(root);
  const parsed = parseEntry(entry, 0);
  const { bytes } = await verifiedFile(canonical, parsed.path, "Frozen entry");
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== parsed.sha256) {
    throw new TypeError(`Frozen entry digest differs: ${parsed.path}`);
  }
  return freeze(decodeJson(bytes, `Frozen entry ${parsed.path}`));
}

export async function readFrozenManifest(root, manifestPath) {
  const canonical = await canonicalRoot(root);
  const manifestMetadata = await lstat(manifestPath);
  if (!manifestMetadata.isFile() || manifestMetadata.isSymbolicLink()) {
    throw new TypeError("Frozen manifest is not a regular file");
  }
  const manifestLocation = relative(canonical, await realpath(manifestPath)).split(sep).join("/");
  const { bytes } = await verifiedFile(canonical, manifestLocation, "Frozen manifest");
  const manifest = exactRecord(decodeJson(bytes, "Frozen manifest"), ["entries", "schema_version"], "manifest");
  if (manifest.schema_version !== 1 || !Array.isArray(manifest.entries)) {
    throw new TypeError("manifest schema_version or entries is invalid");
  }
  const entries = manifest.entries.map(parseEntry);
  const paths = entries.map((entry) => entry.path);
  if (new Set(paths).size !== paths.length) throw new TypeError("manifest has duplicate entry paths");
  if (JSON.stringify(paths) !== JSON.stringify([...paths].sort())) throw new TypeError("manifest entries are not sorted");
  for (const entry of entries) await readFrozenEntry(canonical, entry);

  const retained = (await indexedFiles(canonical)).filter((path) => path !== manifestLocation);
  if (JSON.stringify(paths) !== JSON.stringify(retained)) {
    throw new TypeError("Frozen fixture has unindexed or missing files");
  }
  return freeze({ entries, schema_version: 1 });
}
