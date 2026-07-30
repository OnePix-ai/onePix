import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  assertM5AExpectedGeneration,
  assertM5AGenerationTransition,
  canonicalJson,
  parseJsonExact,
  parseM5AGenerationRecord,
  sha256,
} from "./evidence-schema.mjs";

const defaultMaximumFileBytes = 16 * 1_024 * 1_024;
const defaultMaximumFiles = 512;
const defaultMaximumTotalBytes = 64 * 1_024 * 1_024;

function invalidPath() {
  throw new TypeError("M5A evidence path is invalid");
}

function symbolicLinkPath() {
  throw new TypeError("M5A evidence path cannot contain symbolic links");
}

function relativePath(root, value) {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 4_096 ||
    isAbsolute(value) ||
    value.includes("\0")
  ) {
    invalidPath();
  }
  const path = resolve(root, value);
  const child = relative(root, path);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    invalidPath();
  }
  return path;
}

function identity(metadata) {
  return Object.freeze({
    dev: metadata.dev,
    ino: metadata.ino,
    mode: metadata.mode,
    size: metadata.size,
    type: metadata.isDirectory()
      ? "directory"
      : metadata.isFile()
        ? "file"
        : metadata.isSymbolicLink()
          ? "symlink"
          : "other",
  });
}

function sameIdentity(left, right) {
  return left !== undefined &&
    right !== undefined &&
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.type === right.type;
}

function isNotFound(error) {
  return error !== null &&
    typeof error === "object" &&
    error.code === "ENOENT";
}

async function identifyExisting(path) {
  return identity(await lstat(path));
}

async function identifyOptional(path, identifyPath) {
  try {
    return await identifyPath(path, identifyExisting);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function assertDirectory(path, identifyPath) {
  const current = await identifyPath(path, identifyExisting);
  if (current.type === "symlink") symbolicLinkPath();
  if (current.type !== "directory") invalidPath();
  return current;
}

async function assertPathComponents(root, target, identifyPath) {
  const child = relative(root, target);
  if (
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    invalidPath();
  }
  const segments = child.split(sep).filter(Boolean);
  let current = root;
  const rootIdentity = await assertDirectory(root, identifyPath);
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment);
    const currentIdentity = await assertDirectory(current, identifyPath);
    if (currentIdentity.type !== "directory") invalidPath();
  }
  return rootIdentity;
}

async function removeOwnedTemporary(path, expected, api) {
  if (expected === undefined) return;
  let current;
  try {
    current = await api.identifyPath(path, identifyExisting);
  } catch (error) {
    if (isNotFound(error)) return;
    throw error;
  }
  if (!sameIdentity(current, expected)) return;
  await api.unlink(path);
}

export async function createM5AEvidenceStore(root, dependencies = {}) {
  if (typeof root !== "string" || !isAbsolute(root)) invalidPath();
  const absoluteRoot = resolve(root);
  const api = {
    beforeRename: dependencies.beforeRename,
    identifyPath: dependencies.identifyPath ??
      (async (path, identify) => identify(path)),
    mkdir: dependencies.mkdir ?? mkdir,
    open: dependencies.open ?? open,
    readFile: dependencies.readFile ?? readFile,
    readdir: dependencies.readdir ?? readdir,
    rename: dependencies.rename ?? rename,
    unlink: dependencies.unlink ?? unlink,
  };
  await api.mkdir(absoluteRoot, { mode: 0o700, recursive: true });
  const rootIdentity = await assertDirectory(absoluteRoot, identifyExisting);

  const resolvePath = (value) => relativePath(absoluteRoot, value);

  const writeAtomic = async (value, bytes) => {
    const target = resolvePath(value);
    const parent = dirname(target);
    await api.mkdir(parent, { mode: 0o700, recursive: true });
    await assertPathComponents(
      absoluteRoot,
      target,
      api.identifyPath,
    );
    const initialRoot = await api.identifyPath(
      absoluteRoot,
      identifyExisting,
    );
    const initialParent = await api.identifyPath(parent, identifyExisting);
    if (
      !sameIdentity(initialRoot, rootIdentity) ||
      initialParent.type !== "directory"
    ) {
      throw new Error("M5A evidence path identity changed");
    }
    const initialTarget = await identifyOptional(target, api.identifyPath);
    if (
      initialTarget !== undefined &&
      initialTarget.type !== "file"
    ) {
      if (initialTarget.type === "symlink") symbolicLinkPath();
      invalidPath();
    }
    const source = Buffer.from(bytes);
    if (source.length < 1 || source.length > defaultMaximumFileBytes) {
      throw new RangeError("M5A evidence file exceeds byte limit");
    }
    const temporary = join(
      parent,
      `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`,
    );
    let handle;
    let temporaryIdentity;
    try {
      handle = await api.open(temporary, "wx", 0o600);
      await handle.writeFile(source);
      await handle.sync();
      await handle.close();
      handle = undefined;
      temporaryIdentity = await api.identifyPath(
        temporary,
        identifyExisting,
      );
      if (temporaryIdentity.type !== "file") invalidPath();
      await api.beforeRename?.({ parent, target, temporary });
      const finalRoot = await api.identifyPath(
        absoluteRoot,
        identifyExisting,
      );
      const finalParent = await api.identifyPath(parent, identifyExisting);
      const finalTarget = await identifyOptional(target, api.identifyPath);
      const targetUnchanged = initialTarget === undefined
        ? finalTarget === undefined
        : sameIdentity(initialTarget, finalTarget);
      if (
        !sameIdentity(initialRoot, finalRoot) ||
        !sameIdentity(initialParent, finalParent) ||
        !targetUnchanged
      ) {
        throw new Error("M5A evidence path identity changed");
      }
      const finalTemporary = await api.identifyPath(
        temporary,
        identifyExisting,
      );
      if (!sameIdentity(temporaryIdentity, finalTemporary)) {
        throw new Error("M5A evidence path identity changed");
      }
      await api.rename(temporary, target);
      temporaryIdentity = undefined;
      const published = await api.identifyPath(target, identifyExisting);
      if (published.type !== "file") invalidPath();
    } finally {
      if (handle !== undefined) {
        try {
          await handle.close();
        } catch {
          // The original write error remains authoritative.
        }
      }
      await removeOwnedTemporary(temporary, temporaryIdentity, api);
    }
  };

  const readRegularBounded = async (
    value,
    maximumBytes = defaultMaximumFileBytes,
  ) => {
    const target = resolvePath(value);
    await assertPathComponents(
      absoluteRoot,
      target,
      api.identifyPath,
    );
    const before = await api.identifyPath(target, identifyExisting);
    if (before.type === "symlink") symbolicLinkPath();
    if (
      before.type !== "file" ||
      !Number.isSafeInteger(before.size) ||
      before.size < 1 ||
      before.size > maximumBytes
    ) {
      throw new TypeError("M5A evidence file is invalid");
    }
    const bytes = Buffer.from(await api.readFile(target));
    const after = await api.identifyPath(target, identifyExisting);
    if (
      !sameIdentity(before, after) ||
      bytes.length !== before.size
    ) {
      throw new Error("M5A evidence path identity changed");
    }
    return bytes;
  };

  const listRegularFilesBounded = async (options = {}) => {
    const maximumFiles = options.maximumFiles ?? defaultMaximumFiles;
    const maximumTotalBytes =
      options.maximumTotalBytes ?? defaultMaximumTotalBytes;
    const files = [];
    let totalBytes = 0;
    const visit = async (directory, prefix = "") => {
      const entries = await api.readdir(directory, { withFileTypes: true });
      entries.sort((left, right) =>
        Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
      for (const entry of entries) {
        const path = join(directory, entry.name);
        const entryIdentity = await api.identifyPath(path, identifyExisting);
        const entryPath = prefix === ""
          ? entry.name
          : `${prefix}/${entry.name}`;
        if (entryIdentity.type === "directory") {
          await visit(path, entryPath);
          continue;
        }
        if (entryIdentity.type === "symlink") symbolicLinkPath();
        if (
          entryIdentity.type !== "file" ||
          entryIdentity.size < 1 ||
          entryIdentity.size > defaultMaximumFileBytes
        ) {
          throw new TypeError("M5A evidence file is invalid");
        }
        totalBytes += entryIdentity.size;
        files.push(Object.freeze({
          bytes: entryIdentity.size,
          path,
          relativePath: entryPath,
        }));
        if (
          files.length > maximumFiles ||
          totalBytes > maximumTotalBytes
        ) {
          throw new RangeError("M5A evidence set exceeds bounds");
        }
      }
    };
    await visit(absoluteRoot);
    return Object.freeze(files);
  };

  return Object.freeze({
    listRegularFilesBounded,
    readRegularBounded,
    root: absoluteRoot,
    writeAtomic,
  });
}

export async function writeM5AEvidenceAtomic(store, relativePath, value) {
  const bytes = Buffer.from(`${canonicalJson(value)}\n`, "utf8");
  await store.writeAtomic(relativePath, bytes);
  return sha256(bytes);
}

export async function readM5AEvidenceRecord(
  store,
  relativePath,
  parser,
) {
  const bytes = await store.readRegularBounded(relativePath);
  return parser(parseJsonExact(bytes));
}

export async function transitionM5AGeneration(store, expected, next) {
  const current = await readM5AEvidenceRecord(
    store,
    "generation.json",
    parseM5AGenerationRecord,
  );
  assertM5AExpectedGeneration(current, expected);
  const validated = assertM5AGenerationTransition(current, next);
  await writeM5AEvidenceAtomic(store, "generation.json", validated);
  return validated;
}

export async function resetM5AEvidenceRoot(root) {
  const absoluteRoot = resolve(root);
  let metadata;
  try {
    metadata = await lstat(absoluteRoot);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  if (metadata !== undefined) {
    if (metadata.isSymbolicLink()) symbolicLinkPath();
    if (!metadata.isDirectory()) invalidPath();
    let entriesVisited = 0;
    let bytesVisited = 0;
    const inspect = async (directory) => {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        entriesVisited += 1;
        if (entriesVisited > defaultMaximumFiles) {
          throw new RangeError("M5A evidence set exceeds bounds");
        }
        const path = join(directory, entry.name);
        const entryMetadata = await lstat(path);
        if (entryMetadata.isSymbolicLink()) symbolicLinkPath();
        if (entryMetadata.isDirectory()) {
          await inspect(path);
        } else if (entryMetadata.isFile()) {
          bytesVisited += entryMetadata.size;
          if (bytesVisited > defaultMaximumTotalBytes) {
            throw new RangeError("M5A evidence set exceeds bounds");
          }
        } else {
          invalidPath();
        }
      }
    };
    await inspect(absoluteRoot);
    await rm(absoluteRoot, { force: true, recursive: true });
  }
  await mkdir(absoluteRoot, { mode: 0o700, recursive: true });
  return createM5AEvidenceStore(absoluteRoot);
}
