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
  type FileHandle,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type { ArtifactStore, TaskCompletionPort } from "@onepix/application";
import {
  artifactRecordSchema,
  relativeArtifactPathSchema,
  taskIdSchema,
  taskWorkspaceRecordSchema,
  type ArtifactRecord,
  type RelativeArtifactPath,
  type TaskId,
} from "@onepix/domain";
import {
  MAX_ARTIFACT_BYTES,
  type ProjectRepository,
  type TaskWorkspaceStore,
} from "@onepix/persistence";

const OUTPUT_DIRECTORY = "生成结果";
const TEMPORARY_DIRECTORY_PREFIX = ".onepix-publish-";
const MAX_PORTABLE_PATH_BYTES = 4_096;
const PORTABLE_RESERVED_NAME = /^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])(?:\..*)?$/iu;

export interface ProjectOutputWarning {
  readonly code: "PROJECT_OUTPUT_UNAVAILABLE";
  readonly task_id: TaskId;
}

export interface ProjectOutputPublisherDependencies {
  readonly artifacts: ArtifactStore;
  readonly projects: ProjectRepository;
  readonly warning?: (warning: ProjectOutputWarning) => void;
  readonly workspaces: Pick<TaskWorkspaceStore, "load">;
}

export class ProjectOutputPublicationError extends Error {
  readonly code = "PROJECT_OUTPUT_FAILED" as const;
  readonly retryable = false;

  constructor() {
    super("Project output publication failed");
    this.name = "ProjectOutputPublicationError";
  }
}

interface DirectoryReference {
  readonly handle: FileHandle;
  readonly identity: FileIdentity;
  readonly path: string;
}

interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
}

export class ProjectOutputPublisher implements TaskCompletionPort {
  readonly #dependencies: ProjectOutputPublisherDependencies;

  constructor(dependencies: ProjectOutputPublisherDependencies) {
    this.#dependencies = dependencies;
  }

  async complete(rawTaskId: TaskId): Promise<void> {
    let taskId: TaskId | undefined;
    try {
      taskId = taskIdSchema.parse(rawTaskId);
      const workspace = taskWorkspaceRecordSchema.parse(
        await this.#dependencies.workspaces.load(taskId),
      );
      if (workspace.task_id !== taskId) throw failure();
      if (workspace.output_policy === "global") return;
      const project = await this.#dependencies.projects.get(workspace.project_id!);
      if (project === undefined) throw failure();
      const projectRoot = await openCanonicalDirectory(project.root_path);
      try {
        await publishArtifacts(
          projectRoot,
          taskId,
          await loadArtifacts(this.#dependencies.artifacts, taskId),
        );
      } finally {
        await projectRoot.handle.close().catch(() => undefined);
      }
    } catch {
      if (taskId !== undefined) {
        this.#warn(Object.freeze({
          code: "PROJECT_OUTPUT_UNAVAILABLE",
          task_id: taskId,
        }));
      }
      throw failure();
    }
  }

  #warn(warning: ProjectOutputWarning): void {
    try {
      this.#dependencies.warning?.(warning);
    } catch {
      // Observability cannot replace the closed publication failure.
    }
  }
}

async function loadArtifacts(
  store: ArtifactStore,
  taskId: TaskId,
): Promise<readonly { readonly bytes: Uint8Array; readonly record: ArtifactRecord }[]> {
  const records = (await store.list(taskId)).map((record) => artifactRecordSchema.parse(record));
  records.sort((left, right) => compareText(left.path, right.path));
  const seen = new Set<string>();
  let total = 0;
  for (const record of records) {
    const path = parsePortablePath(record.path);
    const key = path.toLowerCase();
    if (record.task_id !== taskId || seen.has(key)) throw failure();
    seen.add(key);
    if (!Number.isSafeInteger(record.size) || record.size > MAX_ARTIFACT_BYTES - total) {
      throw failure();
    }
    total += record.size;
  }
  const loaded = [];
  for (const record of records) {
    const bytes = await store.get(taskId, record.path);
    if (
      bytes === undefined ||
      bytes.byteLength !== record.size ||
      createHash("sha256").update(bytes).digest("hex") !== record.sha256
    ) {
      throw failure();
    }
    loaded.push(Object.freeze({ bytes: new Uint8Array(bytes), record }));
  }
  return Object.freeze(loaded);
}

async function publishArtifacts(
  projectRoot: DirectoryReference,
  taskId: TaskId,
  artifacts: readonly { readonly bytes: Uint8Array; readonly record: ArtifactRecord }[],
): Promise<void> {
  const outputRoot = await ensureChildDirectory(projectRoot, OUTPUT_DIRECTORY);
  let temporary: DirectoryReference | undefined;
  try {
    const finalPath = join(outputRoot.path, taskId);
    const existing = await openDirectory(finalPath);
    if (existing !== undefined) {
      try {
        await assertPublishedTree(existing, artifacts.map(({ record }) => record));
        await assertStable(projectRoot);
        await assertStable(outputRoot);
        await assertStable(existing);
        return;
      } finally {
        await existing.handle.close().catch(() => undefined);
      }
    }
    temporary = await createTemporaryDirectory(outputRoot);
    for (const artifact of artifacts) {
      await writeArtifact(temporary, artifact.record.path, artifact.bytes);
    }
    await temporary.handle.sync();
    await assertStable(projectRoot);
    await assertStable(outputRoot);
    await assertStable(temporary);
    await assertAbsent(finalPath);
    await rename(temporary.path, finalPath);
    await temporary.handle.close();
    temporary = undefined;
    await outputRoot.handle.sync();
    const final = await openDirectory(finalPath);
    try {
      if (final === undefined || basename(final.path) !== taskId) throw failure();
      await assertPublishedTree(final, artifacts.map(({ record }) => record));
      await assertStable(projectRoot);
      await assertStable(outputRoot);
      await assertStable(final);
    } finally {
      await final?.handle.close().catch(() => undefined);
    }
  } finally {
    if (temporary !== undefined) {
      await temporary.handle.close().catch(() => undefined);
      await rm(temporary.path, { force: true, recursive: true }).catch(() => undefined);
      await outputRoot.handle.sync().catch(() => undefined);
    }
    await outputRoot.handle.close().catch(() => undefined);
  }
}

async function assertPublishedTree(
  root: DirectoryReference,
  records: readonly ArtifactRecord[],
): Promise<void> {
  const expectedChildren = new Map<string, Set<string>>([["", new Set()]]);
  for (const record of records) {
    const path = parsePortablePath(record.path);
    const segments = path.split("/");
    let parentPath = "";
    for (const segment of segments.slice(0, -1)) {
      expectedChildren.get(parentPath)!.add(segment);
      parentPath = parentPath.length === 0 ? segment : `${parentPath}/${segment}`;
      if (!expectedChildren.has(parentPath)) expectedChildren.set(parentPath, new Set());
    }
    expectedChildren.get(parentPath)!.add(segments.at(-1)!);
  }
  for (const [relativePath, expected] of expectedChildren) {
    const directory = relativePath.length === 0
      ? root
      : await openDirectory(join(root.path, ...relativePath.split("/")));
    if (directory === undefined) throw failure();
    try {
      const entries = await readdir(directory.path, { withFileTypes: true });
      if (
        entries.some((entry) => entry.isSymbolicLink()) ||
        entries.map(({ name }) => name).sort(compareText).join("\0") !==
          [...expected].sort(compareText).join("\0")
      ) {
        throw failure();
      }
      await assertStable(directory);
    } finally {
      if (directory !== root) await directory.handle.close().catch(() => undefined);
    }
  }
  for (const record of records) {
    await assertArtifactFile(join(root.path, ...parsePortablePath(record.path).split("/")), record);
  }
  await assertStable(root);
}

async function writeArtifact(
  root: DirectoryReference,
  rawPath: RelativeArtifactPath,
  bytes: Uint8Array,
): Promise<void> {
  const path = parsePortablePath(rawPath);
  const segments = path.split("/");
  const fileName = segments.pop()!;
  let parent = root;
  const opened: DirectoryReference[] = [];
  try {
    for (const segment of segments) {
      const child = await ensureChildDirectory(parent, segment);
      opened.push(child);
      parent = child;
    }
    await assertStable(root);
    for (const directory of opened) await assertStable(directory);
    const target = join(parent.path, fileName);
    const temporary = join(parent.path, `${TEMPORARY_DIRECTORY_PREFIX}${randomUUID()}`);
    let handle: FileHandle | undefined;
    try {
      await assertAbsent(target);
      handle = await open(
        temporary,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollowFlag(),
        0o600,
      );
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await assertStable(parent);
      await assertAbsent(target);
      await rename(temporary, target);
      await parent.handle.sync();
      await assertRegularFile(target, bytes.byteLength);
    } finally {
      await handle?.close().catch(() => undefined);
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  } finally {
    for (const directory of opened.reverse()) {
      await directory.handle.close().catch(() => undefined);
    }
  }
}

async function openCanonicalDirectory(rawPath: string): Promise<DirectoryReference> {
  const canonical = await realpath(rawPath);
  if (canonical !== rawPath) throw failure();
  const directory = await openDirectory(canonical);
  if (directory === undefined) throw failure();
  return directory;
}

async function ensureChildDirectory(
  parent: DirectoryReference,
  name: string,
): Promise<DirectoryReference> {
  if (!safeSegment(name)) throw failure();
  await assertStable(parent);
  const path = join(parent.path, name);
  let directory = await openDirectory(path);
  if (directory === undefined) {
    await mkdir(path, { mode: 0o700 });
    await parent.handle.sync();
    directory = await openDirectory(path);
  }
  if (directory === undefined || dirname(directory.path) !== parent.path) throw failure();
  await assertStable(parent);
  await assertStable(directory);
  return directory;
}

async function createTemporaryDirectory(parent: DirectoryReference): Promise<DirectoryReference> {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const path = join(parent.path, `${TEMPORARY_DIRECTORY_PREFIX}${randomUUID()}`);
    try {
      await mkdir(path, { mode: 0o700 });
      await parent.handle.sync();
      const directory = await openDirectory(path);
      if (directory !== undefined) return directory;
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
  }
  throw failure();
}

async function openDirectory(path: string): Promise<DirectoryReference | undefined> {
  let handle: FileHandle | undefined;
  try {
    const metadata = await lstat(path);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) return undefined;
    handle = await open(path, constants.O_RDONLY | directoryFlag() | noFollowFlag());
    const opened = await handle.stat();
    if (!opened.isDirectory() || opened.dev !== metadata.dev || opened.ino !== metadata.ino) {
      throw failure();
    }
    return { handle, identity: identity(opened), path };
  } catch (error) {
    await handle?.close().catch(() => undefined);
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function assertStable(directory: DirectoryReference): Promise<void> {
  const opened = await directory.handle.stat();
  const current = await lstat(directory.path);
  if (
    !opened.isDirectory() ||
    !current.isDirectory() ||
    current.isSymbolicLink() ||
    opened.dev !== directory.identity.dev ||
    opened.ino !== directory.identity.ino ||
    current.dev !== directory.identity.dev ||
    current.ino !== directory.identity.ino
  ) {
    throw failure();
  }
}

async function assertAbsent(path: string): Promise<void> {
  try {
    await lstat(path);
    throw failure();
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
}

async function assertRegularFile(path: string, size: number): Promise<void> {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size !== size) throw failure();
}

async function assertArtifactFile(path: string, record: ArtifactRecord): Promise<void> {
  let handle: FileHandle | undefined;
  try {
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size !== record.size) {
      throw failure();
    }
    handle = await open(path, constants.O_RDONLY | noFollowFlag());
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.dev !== metadata.dev ||
      opened.ino !== metadata.ino ||
      opened.size !== record.size
    ) {
      throw failure();
    }
    const bytes = await handle.readFile();
    const afterRead = await handle.stat();
    const current = await lstat(path);
    if (
      createHash("sha256").update(bytes).digest("hex") !== record.sha256 ||
      afterRead.dev !== opened.dev ||
      afterRead.ino !== opened.ino ||
      afterRead.size !== opened.size ||
      !current.isFile() ||
      current.isSymbolicLink() ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino ||
      current.size !== opened.size
    ) {
      throw failure();
    }
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function parsePortablePath(value: unknown): RelativeArtifactPath {
  const path = relativeArtifactPathSchema.parse(value);
  if (Buffer.byteLength(path, "utf8") > MAX_PORTABLE_PATH_BYTES) throw failure();
  for (const segment of path.split("/")) {
    if (!safeSegment(segment)) throw failure();
  }
  return path;
}

function safeSegment(value: string): boolean {
  return (
    value.length > 0 &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !value.includes("\0") &&
    !value.includes(":") &&
    !/[ .]$/u.test(value) &&
    !PORTABLE_RESERVED_NAME.test(value) &&
    Buffer.byteLength(value, "utf8") <= 255
  );
}

function identity(value: { readonly dev: number; readonly ino: number }): FileIdentity {
  return Object.freeze({ dev: value.dev, ino: value.ino });
}

function directoryFlag(): number {
  return "O_DIRECTORY" in constants ? constants.O_DIRECTORY : 0;
}

function noFollowFlag(): number {
  return "O_NOFOLLOW" in constants ? constants.O_NOFOLLOW : 0;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}

function failure(): ProjectOutputPublicationError {
  return new ProjectOutputPublicationError();
}
