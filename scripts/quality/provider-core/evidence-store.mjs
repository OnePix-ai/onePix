import { randomUUID } from "node:crypto";
import {
  link,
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
  assertPROVIDER_COREExpectedGeneration,
  assertPROVIDER_COREGenerationTransition,
  canonicalJson,
  parseJsonExact,
  parsePROVIDER_COREGenerationRecord,
  sha256,
} from "./evidence-schema.mjs";

const defaultMaximumFileBytes = 16 * 1_024 * 1_024;
const defaultMaximumFiles = 512;
const defaultMaximumTotalBytes = 64 * 1_024 * 1_024;
export const PROVIDER_CORE_EVIDENCE_MAXIMUM_DEPTH = 64;
export const PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS = 86_400_000;

const candidatePattern = /^[a-f0-9]{40}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const generationPattern = /^provider-core-generation-[a-f0-9-]{36}$/u;
const transitionOwnerTemporaryPrefix =
  "..generation-transition.lock.";
const transitionOwnerTemporaryPattern =
  /^\.\.generation-transition\.lock\.([1-9][0-9]{0,15})\.([a-f0-9]{64})\.tmp$/u;

function invalidPath() {
  throw new TypeError("PROVIDER_CORE evidence path is invalid");
}

function symbolicLinkPath() {
  throw new TypeError("PROVIDER_CORE evidence path cannot contain symbolic links");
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

function isAlreadyExists(error) {
  return error !== null &&
    typeof error === "object" &&
    error.code === "EEXIST";
}

function defaultIsProcessActive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error && typeof error === "object" && error.code === "ESRCH");
  }
}

function transitionOwnerTemporaryName(pid, ownerToken) {
  return `${transitionOwnerTemporaryPrefix}${pid}.${sha256(ownerToken)}.tmp`;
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

async function assertResetPathComponents(root, target) {
  const child = relative(root, target);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    invalidPath();
  }
  const rootMetadata = await lstat(root);
  if (rootMetadata.isSymbolicLink()) symbolicLinkPath();
  if (!rootMetadata.isDirectory()) invalidPath();
  let current = root;
  for (const segment of child.split(sep).filter(Boolean)) {
    current = join(current, segment);
    let metadata;
    try {
      metadata = await lstat(current);
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
    if (metadata.isSymbolicLink()) symbolicLinkPath();
    if (!metadata.isDirectory()) invalidPath();
  }
}

async function createTrustedDirectoryPath(root, target, api) {
  const child = relative(root, target);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    invalidPath();
  }
  const chain = [{
    identity: await assertDirectory(root, api.identifyPath),
    path: root,
  }];
  let current = root;
  for (const segment of child.split(sep).filter(Boolean)) {
    const parent = chain.at(-1);
    const beforeParent = await api.identifyPath(
      parent.path,
      identifyExisting,
    );
    if (!sameIdentity(parent.identity, beforeParent)) {
      throw new Error("PROVIDER_CORE evidence path identity changed");
    }
    current = join(current, segment);
    try {
      await api.mkdir(current, { mode: 0o700 });
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
    }
    const currentIdentity = await assertDirectory(
      current,
      api.identifyPath,
    );
    const afterParent = await api.identifyPath(
      parent.path,
      identifyExisting,
    );
    if (!sameIdentity(beforeParent, afterParent)) {
      throw new Error("PROVIDER_CORE evidence path identity changed");
    }
    chain.push({ identity: currentIdentity, path: current });
  }
  for (const entry of chain) {
    const currentIdentity = await api.identifyPath(
      entry.path,
      identifyExisting,
    );
    if (!sameIdentity(entry.identity, currentIdentity)) {
      throw new Error("PROVIDER_CORE evidence path identity changed");
    }
  }
  return Object.freeze(chain.map(Object.freeze));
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

function exactTransitionLock(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([
      "candidate",
      "createdAtMs",
      "expectedSha256",
      "generationId",
      "nextSha256",
      "ownerToken",
      "pid",
    ]) ||
    !candidatePattern.test(value.candidate) ||
    !Number.isSafeInteger(value.createdAtMs) ||
    value.createdAtMs < 0 ||
    !digestPattern.test(value.expectedSha256) ||
    !generationPattern.test(value.generationId) ||
    !digestPattern.test(value.nextSha256) ||
    typeof value.ownerToken !== "string" ||
    value.ownerToken.length < 1 ||
    value.ownerToken.length > 256 ||
    !Number.isSafeInteger(value.pid) ||
    value.pid < 1
  ) {
    throw new TypeError("PROVIDER_CORE evidence generation transition lock is invalid");
  }
  return Object.freeze(value);
}

export async function createPROVIDER_COREEvidenceStore(root, dependencies = {}) {
  if (typeof root !== "string" || !isAbsolute(root)) invalidPath();
  const absoluteRoot = resolve(root);
  const api = {
    beforeRename: dependencies.beforeRename,
    beforeOrphanedTransitionRecovery:
      dependencies.beforeOrphanedTransitionRecovery,
    beforeStaleTransitionRecovery:
      dependencies.beforeStaleTransitionRecovery,
    identifyPath: dependencies.identifyPath ??
      (async (path, identify) => identify(path)),
    isProcessActive:
      dependencies.isProcessActive ?? defaultIsProcessActive,
    link: dependencies.link ?? link,
    mkdir: dependencies.mkdir ?? mkdir,
    now: dependencies.now ?? Date.now,
    open: dependencies.open ?? open,
    ownerToken: dependencies.ownerToken ?? randomUUID,
    pid: dependencies.pid ?? process.pid,
    readFile: dependencies.readFile ?? readFile,
    readdir: dependencies.readdir ?? readdir,
    rename: dependencies.rename ?? rename,
    unlink: dependencies.unlink ?? unlink,
  };
  let trustedChain;
  if (dependencies.trustedRoot === undefined) {
    await api.mkdir(absoluteRoot, { mode: 0o700, recursive: true });
  } else {
    if (
      typeof dependencies.trustedRoot !== "string" ||
      !isAbsolute(dependencies.trustedRoot)
    ) {
      invalidPath();
    }
    trustedChain = await createTrustedDirectoryPath(
      resolve(dependencies.trustedRoot),
      absoluteRoot,
      api,
    );
  }
  const rootIdentity = trustedChain?.at(-1)?.identity ??
    await assertDirectory(absoluteRoot, identifyExisting);

  const assertTrustedPath = async () => {
    if (trustedChain === undefined) return;
    for (const entry of trustedChain) {
      const current = await api.identifyPath(
        entry.path,
        identifyExisting,
      );
      if (current.type === "symlink") symbolicLinkPath();
      if (!sameIdentity(entry.identity, current)) {
        throw new Error("PROVIDER_CORE evidence path identity changed");
      }
    }
  };

  const resolvePath = (value) => relativePath(absoluteRoot, value);

  const readExactState = async (path, maximumBytes) => {
    const before = await api.identifyPath(path, identifyExisting);
    if (
      before.type !== "file" ||
      before.size < 1 ||
      before.size > maximumBytes
    ) {
      throw new TypeError("PROVIDER_CORE evidence generation transition lock is invalid");
    }
    const bytes = Buffer.from(await api.readFile(path));
    const after = await api.identifyPath(path, identifyExisting);
    if (
      !sameIdentity(before, after) ||
      bytes.length !== before.size
    ) {
      throw new Error("PROVIDER_CORE evidence path identity changed");
    }
    return Object.freeze({ bytes, metadata: before });
  };

  const recoverOrphanedTransitionTemporaries = async (
    expected,
    next,
  ) => {
    await assertTrustedPath();
    const firstRoot = await api.identifyPath(
      absoluteRoot,
      identifyExisting,
    );
    if (
      firstRoot.type !== "directory" ||
      !sameIdentity(firstRoot, rootIdentity)
    ) {
      throw new Error("PROVIDER_CORE evidence path identity changed");
    }
    const names = await api.readdir(absoluteRoot);
    if (
      !Array.isArray(names) ||
      names.some((name) => typeof name !== "string")
    ) {
      throw new TypeError(
        "PROVIDER_CORE evidence generation transition temporary is invalid",
      );
    }
    if (names.length > defaultMaximumFiles) {
      throw new RangeError("PROVIDER_CORE evidence set exceeds bounds");
    }
    const candidates = names
      .filter((name) => name.startsWith(
        transitionOwnerTemporaryPrefix,
      ))
      .sort((left, right) =>
        Buffer.compare(Buffer.from(left), Buffer.from(right)));
    if (candidates.length === 0) return;

    const generationPath = resolvePath("generation.json");
    const firstGeneration = await readExactState(
      generationPath,
      defaultMaximumFileBytes,
    );
    let generation;
    try {
      generation = parsePROVIDER_COREGenerationRecord(
        parseJsonExact(firstGeneration.bytes),
      );
    } catch {
      throw new TypeError(
        "PROVIDER_CORE evidence generation transition temporary is invalid",
      );
    }
    const generationDigest = sha256(firstGeneration.bytes);
    const expectedDigest = expected === undefined
      ? undefined
      : sha256(Buffer.from(`${canonicalJson(expected)}\n`, "utf8"));
    const nextDigest = next === undefined
      ? undefined
      : sha256(Buffer.from(`${canonicalJson(next)}\n`, "utf8"));
    const now = api.now();
    if (!Number.isSafeInteger(now) || now < 0) {
      throw new TypeError(
        "PROVIDER_CORE evidence generation transition temporary is invalid",
      );
    }

    const validated = [];
    for (const name of candidates) {
      const match = transitionOwnerTemporaryPattern.exec(name);
      const pid = Number(match?.[1]);
      if (
        match === null ||
        !Number.isSafeInteger(pid) ||
        pid < 1
      ) {
        throw new TypeError(
          "PROVIDER_CORE evidence generation transition temporary is invalid",
        );
      }
      const path = join(absoluteRoot, name);
      await assertPathComponents(
        absoluteRoot,
        path,
        api.identifyPath,
      );
      const parent = dirname(path);
      const firstParent = await api.identifyPath(
        parent,
        identifyExisting,
      );
      if (
        firstParent.type !== "directory" ||
        !sameIdentity(firstParent, firstRoot)
      ) {
        throw new Error("PROVIDER_CORE evidence path identity changed");
      }
      const firstTemporary = await readExactState(path, 4_096);
      let owner;
      try {
        owner = exactTransitionLock(
          JSON.parse(firstTemporary.bytes.toString("utf8")),
        );
      } catch {
        throw new TypeError(
          "PROVIDER_CORE evidence generation transition temporary is invalid",
        );
      }
      if (
        owner.pid !== pid ||
        sha256(owner.ownerToken) !== match[2] ||
        owner.candidate !== generation.candidate ||
        owner.generationId !== generation.generation_id ||
        (
          generationDigest !== owner.expectedSha256 &&
          generationDigest !== owner.nextSha256
        ) ||
        (
          expected !== undefined &&
          (
            owner.candidate !== expected.candidate ||
            owner.generationId !== expected.generation_id ||
            owner.expectedSha256 !== expectedDigest ||
            owner.nextSha256 !== nextDigest
          )
        ) ||
        now - owner.createdAtMs <=
          PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS ||
        api.isProcessActive(owner.pid)
      ) {
        throw new Error(
          "PROVIDER_CORE evidence generation transition is locked",
        );
      }
      validated.push(Object.freeze({
        firstParent,
        firstTemporary,
        owner,
        parent,
        path,
      }));
    }

    for (const candidate of validated) {
      await api.beforeOrphanedTransitionRecovery?.(candidate.path);
      await assertTrustedPath();
      const secondRoot = await api.identifyPath(
        absoluteRoot,
        identifyExisting,
      );
      const secondParent = await api.identifyPath(
        candidate.parent,
        identifyExisting,
      );
      if (
        !sameIdentity(firstRoot, secondRoot) ||
        !sameIdentity(rootIdentity, secondRoot) ||
        !sameIdentity(candidate.firstParent, secondParent)
      ) {
        throw new Error("PROVIDER_CORE evidence path identity changed");
      }
      const secondTemporary = await readExactState(
        candidate.path,
        4_096,
      );
      const secondGeneration = await readExactState(
        generationPath,
        defaultMaximumFileBytes,
      );
      if (
        !sameIdentity(
          candidate.firstTemporary.metadata,
          secondTemporary.metadata,
        ) ||
        !candidate.firstTemporary.bytes.equals(secondTemporary.bytes) ||
        !sameIdentity(
          firstGeneration.metadata,
          secondGeneration.metadata,
        ) ||
        !firstGeneration.bytes.equals(secondGeneration.bytes)
      ) {
        throw new Error(
          "PROVIDER_CORE evidence generation transition is locked",
        );
      }
      await api.unlink(candidate.path);
    }
  };

  const recoverStaleTransitionLock = async (
    lockPath,
    expected,
  ) => {
    const firstLock = await readExactState(lockPath, 4_096);
    let staleLock;
    try {
      staleLock = exactTransitionLock(
        JSON.parse(firstLock.bytes.toString("utf8")),
      );
    } catch {
      throw new TypeError(
        "PROVIDER_CORE evidence generation transition lock is invalid",
      );
    }
    if (
      staleLock.candidate !== expected.candidate ||
      staleLock.generationId !== expected.generation_id ||
      api.now() - staleLock.createdAtMs <=
        PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS ||
      api.isProcessActive(staleLock.pid)
    ) {
      throw new Error("PROVIDER_CORE evidence generation transition is locked");
    }
    const generationPath = resolvePath("generation.json");
    const firstGeneration = await readExactState(
      generationPath,
      defaultMaximumFileBytes,
    );
    const generationDigest = sha256(firstGeneration.bytes);
    if (
      generationDigest !== staleLock.expectedSha256 &&
      generationDigest !== staleLock.nextSha256
    ) {
      throw new Error("PROVIDER_CORE evidence generation transition is locked");
    }
    await api.beforeStaleTransitionRecovery?.(lockPath);
    await assertTrustedPath();
    const secondLock = await readExactState(lockPath, 4_096);
    const secondGeneration = await readExactState(
      generationPath,
      defaultMaximumFileBytes,
    );
    if (
      !sameIdentity(firstLock.metadata, secondLock.metadata) ||
      !firstLock.bytes.equals(secondLock.bytes) ||
      !sameIdentity(firstGeneration.metadata, secondGeneration.metadata) ||
      !firstGeneration.bytes.equals(secondGeneration.bytes)
    ) {
      throw new Error("PROVIDER_CORE evidence generation transition is locked");
    }
    await api.unlink(lockPath);
  };

  const withGenerationTransitionLock = async (
    expected,
    next,
    operation,
  ) => {
    if (typeof operation !== "function") invalidPath();
    await recoverOrphanedTransitionTemporaries(expected, next);
    await assertTrustedPath();
    const lockPath = resolvePath(".generation-transition.lock");
    await assertPathComponents(
      absoluteRoot,
      lockPath,
      api.identifyPath,
    );
    const currentRoot = await api.identifyPath(
      absoluteRoot,
      identifyExisting,
    );
    if (!sameIdentity(currentRoot, rootIdentity)) {
      throw new Error("PROVIDER_CORE evidence path identity changed");
    }
    let acquired = false;
    let handle;
    let lockIdentity;
    let temporaryIdentity;
    const ownerToken = api.ownerToken();
    if (
      typeof ownerToken !== "string" ||
      ownerToken.length < 1 ||
      ownerToken.length > 256
    ) {
      throw new TypeError(
        "PROVIDER_CORE evidence generation transition lock is invalid",
      );
    }
    const lockBytes = Buffer.from(canonicalJson(exactTransitionLock({
      candidate: expected.candidate,
      createdAtMs: api.now(),
      expectedSha256: sha256(
        Buffer.from(`${canonicalJson(expected)}\n`, "utf8"),
      ),
      generationId: expected.generation_id,
      nextSha256: sha256(
        Buffer.from(`${canonicalJson(next)}\n`, "utf8"),
      ),
      ownerToken,
      pid: api.pid,
    })), "utf8");
    const temporary = join(
      dirname(lockPath),
      transitionOwnerTemporaryName(api.pid, ownerToken),
    );
    try {
      handle = await api.open(temporary, "wx", 0o600);
      await handle.writeFile(lockBytes);
      await handle.sync();
      await handle.close();
      handle = undefined;
      temporaryIdentity = await api.identifyPath(
        temporary,
        identifyExisting,
      );
      if (temporaryIdentity.type !== "file") invalidPath();
      let recovered = false;
      for (;;) {
        try {
          await api.link(temporary, lockPath);
          acquired = true;
          break;
        } catch (error) {
          if (!isAlreadyExists(error) || recovered) throw error;
          await recoverStaleTransitionLock(lockPath, expected);
          recovered = true;
        }
      }
      const publishedIdentity = await api.identifyPath(
        lockPath,
        identifyExisting,
      );
      if (
        publishedIdentity.type !== "file" ||
        !sameIdentity(temporaryIdentity, publishedIdentity)
      ) {
        throw new Error("PROVIDER_CORE evidence path identity changed");
      }
      lockIdentity = publishedIdentity;
      await removeOwnedTemporary(temporary, temporaryIdentity, api);
      temporaryIdentity = undefined;
      return await operation();
    } catch (error) {
      if (!acquired && isAlreadyExists(error)) {
        throw new Error("PROVIDER_CORE evidence generation transition is locked");
      }
      throw error;
    } finally {
      if (handle !== undefined) {
        try {
          await handle.close();
        } catch {
          // The transition result remains authoritative.
        }
      }
      await removeOwnedTemporary(temporary, temporaryIdentity, api);
      await removeOwnedTemporary(lockPath, lockIdentity, api);
    }
  };

  const writeAtomic = async (value, bytes) => {
    await assertTrustedPath();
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
      throw new Error("PROVIDER_CORE evidence path identity changed");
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
      throw new RangeError("PROVIDER_CORE evidence file exceeds byte limit");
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
        throw new Error("PROVIDER_CORE evidence path identity changed");
      }
      const finalTemporary = await api.identifyPath(
        temporary,
        identifyExisting,
      );
      if (!sameIdentity(temporaryIdentity, finalTemporary)) {
        throw new Error("PROVIDER_CORE evidence path identity changed");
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
    await assertTrustedPath();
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
      throw new TypeError("PROVIDER_CORE evidence file is invalid");
    }
    const bytes = Buffer.from(await api.readFile(target));
    const after = await api.identifyPath(target, identifyExisting);
    if (
      !sameIdentity(before, after) ||
      bytes.length !== before.size
    ) {
      throw new Error("PROVIDER_CORE evidence path identity changed");
    }
    return bytes;
  };

  const listRegularFilesBounded = async (options = {}) => {
    await recoverOrphanedTransitionTemporaries();
    await assertTrustedPath();
    const maximumFiles = options.maximumFiles ?? defaultMaximumFiles;
    const maximumDepth =
      options.maximumDepth ?? PROVIDER_CORE_EVIDENCE_MAXIMUM_DEPTH;
    const maximumTotalBytes =
      options.maximumTotalBytes ?? defaultMaximumTotalBytes;
    const files = [];
    let entriesVisited = 0;
    let totalBytes = 0;
    const visit = async (directory, prefix = "", depth = 0) => {
      const entries = await api.readdir(directory, { withFileTypes: true });
      entries.sort((left, right) =>
        Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
      for (const entry of entries) {
        entriesVisited += 1;
        if (entriesVisited > maximumFiles) {
          throw new RangeError("PROVIDER_CORE evidence set exceeds bounds");
        }
        const path = join(directory, entry.name);
        const entryIdentity = await api.identifyPath(path, identifyExisting);
        const entryPath = prefix === ""
          ? entry.name
          : `${prefix}/${entry.name}`;
        if (entryIdentity.type === "directory") {
          if (depth + 1 > maximumDepth) {
            throw new RangeError("PROVIDER_CORE evidence set exceeds bounds");
          }
          await visit(path, entryPath, depth + 1);
          continue;
        }
        if (entryIdentity.type === "symlink") symbolicLinkPath();
        if (
          entryIdentity.type !== "file" ||
          entryIdentity.size < 1 ||
          entryIdentity.size > defaultMaximumFileBytes
        ) {
          throw new TypeError("PROVIDER_CORE evidence file is invalid");
        }
        totalBytes += entryIdentity.size;
        files.push(Object.freeze({
          bytes: entryIdentity.size,
          path,
          relativePath: entryPath,
        }));
        if (
          totalBytes > maximumTotalBytes
        ) {
          throw new RangeError("PROVIDER_CORE evidence set exceeds bounds");
        }
      }
    };
    await visit(absoluteRoot);
    return Object.freeze(files);
  };

  return Object.freeze({
    assertTrustedPath,
    listRegularFilesBounded,
    readRegularBounded,
    recoverOrphanedTransitionTemporaries,
    root: absoluteRoot,
    withGenerationTransitionLock,
    writeAtomic,
  });
}

export async function writePROVIDER_COREEvidenceAtomic(store, relativePath, value) {
  const bytes = Buffer.from(`${canonicalJson(value)}\n`, "utf8");
  await store.writeAtomic(relativePath, bytes);
  return sha256(bytes);
}

export async function readPROVIDER_COREEvidenceRecord(
  store,
  relativePath,
  parser,
) {
  const bytes = await store.readRegularBounded(relativePath);
  return parser(parseJsonExact(bytes));
}

export async function transitionPROVIDER_COREGeneration(store, expected, next) {
  const validated = assertPROVIDER_COREGenerationTransition(expected, next);
  return store.withGenerationTransitionLock(expected, validated, async () => {
    const current = await readPROVIDER_COREEvidenceRecord(
      store,
      "generation.json",
      parsePROVIDER_COREGenerationRecord,
    );
    assertPROVIDER_COREExpectedGeneration(current, expected);
    await writePROVIDER_COREEvidenceAtomic(store, "generation.json", validated);
    return validated;
  });
}

export async function resetPROVIDER_COREEvidenceRoot(root, trustedRoot) {
  const absoluteRoot = resolve(root);
  if (typeof trustedRoot !== "string" || !isAbsolute(trustedRoot)) {
    invalidPath();
  }
  const absoluteTrustedRoot = resolve(trustedRoot);
  await assertResetPathComponents(absoluteTrustedRoot, absoluteRoot);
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
    const inspect = async (directory, depth = 0) => {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        entriesVisited += 1;
        if (entriesVisited > defaultMaximumFiles) {
          throw new RangeError("PROVIDER_CORE evidence set exceeds bounds");
        }
        const path = join(directory, entry.name);
        const entryMetadata = await lstat(path);
        if (entryMetadata.isSymbolicLink()) symbolicLinkPath();
        if (entryMetadata.isDirectory()) {
          if (depth + 1 > PROVIDER_CORE_EVIDENCE_MAXIMUM_DEPTH) {
            throw new RangeError("PROVIDER_CORE evidence set exceeds bounds");
          }
          await inspect(path, depth + 1);
        } else if (entryMetadata.isFile()) {
          bytesVisited += entryMetadata.size;
          if (bytesVisited > defaultMaximumTotalBytes) {
            throw new RangeError("PROVIDER_CORE evidence set exceeds bounds");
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
  return createPROVIDER_COREEvidenceStore(absoluteRoot, {
    trustedRoot: absoluteTrustedRoot,
  });
}
