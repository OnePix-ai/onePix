import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import type { TaskId } from "@onepix/domain";

const markerName = ".onepix-media-workspace.json";
const workspacePrefix = "media-task-";
const extensionPattern = /^[a-z0-9]{1,8}$/u;
const taskIdPattern = /^task_[a-z0-9]{26}$/u;
const authenticMediaCandidates = new WeakSet<object>();
const authenticMediaWorkspaces = new WeakSet<object>();
const authenticMediaWorkspaceTasks = new WeakMap<object, TaskId>();

export interface MediaCandidate {
  readonly path: string;
  readonly root: string;
}

export interface MediaWorkspace {
  readonly inputs: string;
  readonly root: string;
  readonly temporary: string;
  readonly work: string;
  cleanup(): Promise<void>;
  createCandidate(extension: string): Promise<MediaCandidate>;
  preserveForDeferredRecovery(): Promise<void>;
}

interface WorkspaceMarker {
  readonly kind: "onepix-media-workspace";
  readonly nonce: string;
  readonly task_id: TaskId;
  readonly version: 1;
}

export class TaskMediaWorkspace implements MediaWorkspace {
  readonly inputs: string;
  readonly root: string;
  readonly temporary: string;
  readonly work: string;
  readonly #marker: WorkspaceMarker;
  readonly #utilityRoot: string;
  #preserved = false;

  private constructor(
    utilityRoot: string,
    root: string,
    marker: WorkspaceMarker,
  ) {
    this.#utilityRoot = utilityRoot;
    this.#marker = marker;
    this.root = root;
    this.inputs = join(root, "inputs");
    this.temporary = join(root, ".tmp");
    this.work = join(root, "work");
    authenticMediaWorkspaces.add(this);
    authenticMediaWorkspaceTasks.set(this, marker.task_id);
  }

  static async create(
    utilityRoot: string,
    taskId: TaskId,
  ): Promise<TaskMediaWorkspace> {
    if (!taskIdPattern.test(taskId)) {
      throw new Error("Media workspace task ID is invalid");
    }
    const canonicalUtilityRoot = await validateUtilityRoot(utilityRoot);
    const nonce = randomUUID();
    const root = join(canonicalUtilityRoot, `${workspacePrefix}${nonce}`);
    const marker = Object.freeze({
      kind: "onepix-media-workspace" as const,
      nonce,
      task_id: taskId,
      version: 1 as const,
    });
    await mkdir(root, { mode: 0o700 });
    try {
      await Promise.all([
        mkdir(join(root, ".tmp"), { mode: 0o700 }),
        mkdir(join(root, "inputs"), { mode: 0o700 }),
        mkdir(join(root, "work"), { mode: 0o700 }),
      ]);
      const handle = await open(join(root, markerName), "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(marker)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      return new TaskMediaWorkspace(canonicalUtilityRoot, root, marker);
    } catch (error) {
      await rm(root, { force: true, recursive: true });
      throw error;
    }
  }

  async createCandidate(extension: string): Promise<MediaCandidate> {
    if (!extensionPattern.test(extension)) {
      throw new Error("Media candidate extension is invalid");
    }
    await this.#validateOwnedRoot();
    const root = join(this.root, `candidate-${randomUUID()}`);
    await mkdir(root, { mode: 0o700 });
    const candidate = Object.freeze({
      path: join(root, `output.${extension}`),
      root,
    });
    authenticMediaCandidates.add(candidate);
    return candidate;
  }

  async preserveForDeferredRecovery(): Promise<void> {
    await this.#validateOwnedRoot();
    this.#preserved = true;
  }

  async cleanup(): Promise<void> {
    if (this.#preserved) {
      return;
    }
    try {
      await lstat(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw error;
    }
    await this.#validateOwnedRoot();
    await rm(this.root, { recursive: true });
  }

  async #validateOwnedRoot(): Promise<void> {
    const ownership = relative(this.#utilityRoot, this.root);
    if (
      ownership === "" ||
      ownership === ".." ||
      ownership.startsWith(`..${sep}`) ||
      ownership.includes(sep) ||
      !ownership.startsWith(workspacePrefix)
    ) {
      throw new Error("Media workspace ownership is invalid");
    }
    const [metadata, canonicalParent] = await Promise.all([
      lstat(this.root),
      realpath(this.#utilityRoot),
    ]);
    if (
      !metadata.isDirectory() ||
      metadata.isSymbolicLink() ||
      canonicalParent !== this.#utilityRoot ||
      (process.platform !== "win32" && (metadata.mode & 0o777) !== 0o700)
    ) {
      throw new Error("Media workspace root is invalid");
    }
    const marker = JSON.parse(
      await readFile(join(this.root, markerName), "utf8"),
    ) as unknown;
    if (JSON.stringify(marker) !== JSON.stringify(this.#marker)) {
      throw new Error("Media workspace marker is invalid");
    }
  }
}

export function isTaskMediaCandidate(value: unknown): value is MediaCandidate {
  return (
    typeof value === "object" &&
    value !== null &&
    authenticMediaCandidates.has(value)
  );
}

export function isTaskMediaWorkspace(
  value: unknown,
): value is TaskMediaWorkspace {
  return (
    typeof value === "object" &&
    value !== null &&
    authenticMediaWorkspaces.has(value)
  );
}

export function isTaskMediaWorkspaceForTask(
  value: unknown,
  taskId: TaskId,
): value is TaskMediaWorkspace {
  return (
    isTaskMediaWorkspace(value) &&
    authenticMediaWorkspaceTasks.get(value) === taskId
  );
}

async function validateUtilityRoot(path: string): Promise<string> {
  if (!isAbsolute(path)) {
    throw new Error("Media utility root must be absolute");
  }
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error("Media utility root is invalid or symlinked");
  }
  if (
    process.platform !== "win32" &&
    ((metadata.mode & 0o777) !== 0o700 ||
      typeof process.getuid !== "function" ||
      metadata.uid !== process.getuid())
  ) {
    throw new Error("Media utility root ownership is invalid");
  }
  return realpath(path);
}
