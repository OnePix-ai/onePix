import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, resolve, sep } from "node:path";

import {
  relativeWorkspacePathSchema,
  type AgentWorkspaceEntryV1,
  type AgentWorkspacePort,
  type AgentWorkspaceReadResultV1,
  type AgentWorkspaceWriteResultV1,
} from "@onepix/agent-execution";

const MAX_WORKSPACE_FILE_BYTES = 256 * 1_024;

export class NodeAgentWorkspace implements AgentWorkspacePort {
  readonly #root: string;

  constructor(root: string) {
    if (typeof root !== "string" || !isAbsolute(root) || root.includes("\0")) {
      throw new Error("Agent workspace root is invalid");
    }
    this.#root = resolve(root);
  }

  async createDirectory(
    path: string,
    signal: AbortSignal,
  ): Promise<{ readonly created: true; readonly path: string }> {
    signal.throwIfAborted();
    const relative = parseRelativePath(path);
    await ensureConfinedDirectory(this.#root, relative);
    await this.#assertConfinedExisting(join(this.#root, relative), relative, "directory");
    signal.throwIfAborted();
    return Object.freeze({ created: true as const, path: relative });
  }

  async list(path: string | undefined, signal: AbortSignal): Promise<readonly AgentWorkspaceEntryV1[]> {
    signal.throwIfAborted();
    const relative = path === undefined ? undefined : parseRelativePath(path);
    const target = relative === undefined ? this.#root : join(this.#root, relative);
    await this.#assertConfinedExisting(target, relative, "directory");
    const entries = await readdir(target, { withFileTypes: true });
    const output: AgentWorkspaceEntryV1[] = [];
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      signal.throwIfAborted();
      if (entry.isSymbolicLink()) throw new Error("Agent workspace symlink entries are not allowed");
      if (!entry.isFile() && !entry.isDirectory()) {
        throw new Error("Agent workspace contains an unsupported entry");
      }
      const entryPath = relative === undefined ? entry.name : posix.join(relative, entry.name);
      const metadata = await lstat(join(target, entry.name));
      output.push(Object.freeze({
        kind: entry.isDirectory() ? "directory" : "file",
        path: parseRelativePath(entryPath),
        size_bytes: entry.isDirectory() ? 0 : metadata.size,
      }));
    }
    signal.throwIfAborted();
    return Object.freeze(output);
  }

  async readText(
    path: string,
    maxBytes: number,
    signal: AbortSignal,
  ): Promise<AgentWorkspaceReadResultV1> {
    signal.throwIfAborted();
    const relative = parseRelativePath(path);
    if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_WORKSPACE_FILE_BYTES) {
      throw new Error("Agent workspace read byte limit is invalid");
    }
    const target = join(this.#root, relative);
    await this.#assertConfinedExisting(target, relative, "file");
    const handle = await open(
      target,
      constants.O_RDONLY | (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0),
    );
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile() || metadata.size > MAX_WORKSPACE_FILE_BYTES) {
        throw new Error("Agent workspace file exceeds the byte limit");
      }
      const bytes = await handle.readFile();
      signal.throwIfAborted();
      const content = decodeUtf8Prefix(bytes, maxBytes);
      return Object.freeze({
        bytes: bytes.byteLength,
        content,
        digest: sha256(bytes),
        truncated: bytes.byteLength > maxBytes,
      });
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  async move(
    source: string,
    destination: string,
    signal: AbortSignal,
  ): Promise<{
    readonly from: string;
    readonly moved: true;
    readonly to: string;
  }> {
    signal.throwIfAborted();
    const from = parseRelativePath(source);
    const to = parseRelativePath(destination);
    if (from === to) throw new Error("Agent workspace move paths must differ");
    const sourceTarget = join(this.#root, from);
    const destinationTarget = join(this.#root, to);
    await this.#assertConfinedExistingNode(sourceTarget, from);
    await assertTreeHasNoSymlink(sourceTarget);
    await ensureConfinedDirectory(this.#root, dirnameRelative(to));
    await assertMissing(destinationTarget);
    signal.throwIfAborted();
    await rename(sourceTarget, destinationTarget);
    signal.throwIfAborted();
    return Object.freeze({ from, moved: true as const, to });
  }

  async remove(
    path: string,
    recursive: boolean,
    signal: AbortSignal,
  ): Promise<{ readonly removed: true }> {
    signal.throwIfAborted();
    const relative = parseRelativePath(path);
    const target = join(this.#root, relative);
    const metadata = await this.#assertConfinedExistingNode(target, relative);
    await assertTreeHasNoSymlink(target);
    signal.throwIfAborted();
    if (metadata.isDirectory()) {
      if (recursive) await rm(target, { force: false, recursive: true });
      else await rmdir(target);
    } else {
      await unlink(target);
    }
    signal.throwIfAborted();
    return Object.freeze({ removed: true as const });
  }

  async writeText(
    path: string,
    content: string,
    signal: AbortSignal,
  ): Promise<AgentWorkspaceWriteResultV1> {
    signal.throwIfAborted();
    const relative = parseRelativePath(path);
    if (typeof content !== "string") throw new Error("Agent workspace content is invalid");
    const bytes = Buffer.from(content, "utf8");
    if (bytes.byteLength > MAX_WORKSPACE_FILE_BYTES) {
      throw new Error("Agent workspace write exceeds the byte limit");
    }
    const target = join(this.#root, relative);
    const parent = dirname(target);
    await ensureConfinedDirectory(this.#root, dirnameRelative(relative));
    await this.#assertConfinedExisting(parent, dirnameRelative(relative), "directory");
    await assertNotSymlink(target);
    signal.throwIfAborted();
    const temporary = join(parent, `.${basename(target)}.${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await open(
        temporary,
        constants.O_CREAT |
          constants.O_EXCL |
          constants.O_WRONLY |
          (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0),
        0o600,
      );
      await handle.writeFile(bytes);
      await handle.sync();
      signal.throwIfAborted();
      await handle.close();
      handle = undefined;
      await rename(temporary, target);
      signal.throwIfAborted();
      return Object.freeze({
        bytes: bytes.byteLength,
        digest: sha256(bytes),
        path: relative,
      });
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }

  async #assertConfinedExisting(
    target: string,
    relative: string | undefined,
    kind: "directory" | "file",
  ): Promise<void> {
    const metadata = await this.#assertConfinedExistingNode(target, relative);
    if (kind === "directory" ? !metadata.isDirectory() : !metadata.isFile()) {
      throw new Error(`Agent workspace path is not a ${kind}`);
    }
  }

  async #assertConfinedExistingNode(
    target: string,
    relative: string | undefined,
  ): Promise<Awaited<ReturnType<typeof lstat>>> {
    const rootMetadata = await lstat(this.#root);
    if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
      throw new Error("Agent workspace root must be a real directory");
    }
    if (relative !== undefined) await assertPathHasNoSymlink(this.#root, relative);
    const [rootReal, targetReal] = await Promise.all([realpath(this.#root), realpath(target)]);
    if (!isBelow(rootReal, targetReal)) throw new Error("Agent workspace path escaped its root");
    const metadata = await lstat(target);
    if (metadata.isSymbolicLink()) throw new Error("Agent workspace symlink paths are not allowed");
    if (!metadata.isDirectory() && !metadata.isFile()) {
      throw new Error("Agent workspace path has an unsupported kind");
    }
    return metadata;
  }
}

function parseRelativePath(value: unknown): string {
  try {
    return relativeWorkspacePathSchema.parse(value);
  } catch {
    throw new Error("Agent workspace path is invalid");
  }
}

function dirnameRelative(relative: string): string | undefined {
  const parent = posix.dirname(relative);
  return parent === "." ? undefined : parseRelativePath(parent);
}

async function assertPathHasNoSymlink(root: string, relative: string): Promise<void> {
  let current = root;
  for (const segment of relative.split("/")) {
    current = join(current, segment);
    const metadata = await lstat(current);
    if (metadata.isSymbolicLink()) throw new Error("Agent workspace symlink paths are not allowed");
  }
}

async function assertNotSymlink(target: string): Promise<void> {
  try {
    const metadata = await lstat(target);
    if (metadata.isSymbolicLink()) throw new Error("Agent workspace symlink targets are not allowed");
    if (!metadata.isFile()) throw new Error("Agent workspace write target is not a file");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function assertMissing(target: string): Promise<void> {
  try {
    await lstat(target);
    throw new Error("Agent workspace destination already exists");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function assertTreeHasNoSymlink(root: string): Promise<void> {
  const pending = [root];
  let visited = 0;
  while (pending.length > 0) {
    const current = pending.pop()!;
    visited += 1;
    if (visited > 4_096) throw new Error("Agent workspace tree exceeds the mutation limit");
    const metadata = await lstat(current);
    if (metadata.isSymbolicLink()) {
      throw new Error("Agent workspace symlink trees are not allowed");
    }
    if (!metadata.isDirectory()) continue;
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        throw new Error("Agent workspace symlink trees are not allowed");
      }
      pending.push(join(current, entry.name));
    }
  }
}

async function ensureConfinedDirectory(root: string, relative: string | undefined): Promise<void> {
  const rootMetadata = await lstat(root);
  if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
    throw new Error("Agent workspace root must be a real directory");
  }
  const rootReal = await realpath(root);
  if (relative === undefined) return;
  let current = root;
  for (const segment of relative.split("/")) {
    current = join(current, segment);
    let metadata;
    try {
      metadata = await lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw mkdirError;
      }
      metadata = await lstat(current);
    }
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new Error("Agent workspace symlink paths are not allowed");
    }
    if (!isBelow(rootReal, await realpath(current))) {
      throw new Error("Agent workspace path escaped its root");
    }
  }
}

function isBelow(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${sep}`);
}

function decodeUtf8Prefix(bytes: Buffer, maxBytes: number): string {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Agent workspace file is not valid UTF-8 text");
  }
  const limit = Math.min(bytes.byteLength, maxBytes);
  for (let length = limit; length >= 0; length -= 1) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
    } catch {
      // Reduce only enough to avoid splitting one UTF-8 code point.
    }
  }
  throw new Error("Agent workspace file is not valid UTF-8 text");
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
