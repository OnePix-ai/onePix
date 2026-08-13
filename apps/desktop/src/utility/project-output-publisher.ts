import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import type { ArtifactStore, TaskCompletionPort } from "@onepix/application";
import {
  artifactRecordSchema,
  relativeArtifactPathSchema,
  taskIdSchema,
  taskWorkspaceRecordSchema,
  type ArtifactRecord,
  type ProjectId,
  type RelativeArtifactPath,
  type TaskId,
} from "@onepix/domain";
import {
  MAX_ARTIFACT_BYTES,
  type ProjectRepository,
  type StoredProjectV1,
  type TaskWorkspaceStore,
} from "@onepix/persistence";

import { projectOutputHelperSource } from "./project-output-helper-source.js";

const OUTPUT_DIRECTORY = "生成结果";
const MAX_PORTABLE_PATH_BYTES = 4_096;
const MAX_HELPER_LINE_BYTES = 512 * 1_024;
const MAX_HELPER_OUTPUT_BYTES = 2 * 1_024 * 1_024;
const HELPER_TIMEOUT_MS = 120_000;
const ARTIFACT_CHUNK_BYTES = 256 * 1_024;
const MAX_ARTIFACT_COUNT = 16_384;
const PORTABLE_RESERVED_NAME = /^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])(?:\..*)?$/iu;

export interface ProjectOutputWarning {
  readonly code: "PROJECT_OUTPUT_UNAVAILABLE";
  readonly task_id: TaskId;
}

interface PublicationLifecycleEvent {
  readonly index?: number;
  readonly phase: string;
  readonly relative_path?: string;
  readonly temporary_path?: string;
}

export interface ProjectOutputPublisherDependencies {
  readonly artifacts: ArtifactStore;
  readonly lifecycle?: (event: PublicationLifecycleEvent) => Promise<void> | void;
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

interface LoadedArtifact {
  readonly bytes: Uint8Array;
  readonly record: ArtifactRecord;
}

type HelperFrame = Record<string, unknown>;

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
        await this.#lifecycle({ phase: "project-root-pinned" });
        await publishArtifacts({
          artifacts: await loadArtifacts(this.#dependencies.artifacts, taskId),
          lifecycle: (event) => this.#lifecycle(event),
          project,
          projectRoot,
          projects: this.#dependencies.projects,
          taskId,
        });
      } finally {
        await projectRoot.handle.close().catch(() => undefined);
      }
    } catch {
      if (taskId !== undefined) {
        this.#warn(Object.freeze({ code: "PROJECT_OUTPUT_UNAVAILABLE", task_id: taskId }));
      }
      throw failure();
    }
  }

  async #lifecycle(event: PublicationLifecycleEvent): Promise<void> {
    await this.#dependencies.lifecycle?.(Object.freeze({ ...event }));
  }

  #warn(warning: ProjectOutputWarning): void {
    try {
      this.#dependencies.warning?.(warning);
    } catch {
      // Observability cannot replace the closed publication failure.
    }
  }
}

async function publishArtifacts(input: {
  readonly artifacts: readonly LoadedArtifact[];
  readonly lifecycle: (event: PublicationLifecycleEvent) => Promise<void>;
  readonly project: StoredProjectV1;
  readonly projectRoot: DirectoryReference;
  readonly projects: ProjectRepository;
  readonly taskId: TaskId;
}): Promise<void> {
  const helper = new AnchoredPublicationHelper(input.project.root_path);
  let outputRoot: DirectoryReference | undefined;
  let completed = false;
  try {
    const hello = await helper.start();
    assertFrame(hello, ["dev", "ino", "type"]);
    if (
      hello.type !== "hello" ||
      parseSafeInteger(hello.dev) !== input.projectRoot.identity.dev ||
      parseSafeInteger(hello.ino) !== input.projectRoot.identity.ino
    ) {
      throw failure();
    }
    await assertStable(input.projectRoot);
    await helper.send({ type: "enter" });
    const ready = await helper.next();
    assertFrame(ready, ["dev", "ino", "type"]);
    if (ready.type !== "ready") throw failure();
    outputRoot = await openDirectory(join(input.project.root_path, OUTPUT_DIRECTORY));
    if (
      outputRoot === undefined ||
      outputRoot.identity.dev !== parseSafeInteger(ready.dev) ||
      outputRoot.identity.ino !== parseSafeInteger(ready.ino)
    ) {
      throw failure();
    }
    await input.lifecycle({ phase: "output-root-pinned" });
    await assertStable(input.projectRoot);
    await assertStable(outputRoot);
    await helper.send({
      artifacts: input.artifacts.map(({ record }) => ({
        path: parsePortablePath(record.path),
        sha256: record.sha256,
        size: record.size,
      })),
      task_id: input.taskId,
      type: "begin",
    });

    for (;;) {
      const frame = await helper.next();
      if (frame.type === "existing") {
        assertFrame(frame, ["type"]);
        await assertProjectCurrent(input.projects, input.project);
        await assertStable(input.projectRoot);
        await assertStable(outputRoot);
        await helper.send({ type: "continue" });
        continue;
      }
      if (frame.type === "phase") {
        const event = parsePhase(frame);
        if (event.phase === "before-final-cleanup") {
          await input.lifecycle(event).catch(() => undefined);
          await helper.send({ type: "continue" });
          continue;
        }
        try {
          await input.lifecycle(event);
          if (
            event.phase === "before-final-rename" ||
            event.phase === "after-final-rename-before-parent-sync" ||
            event.phase === "before-project-postcheck"
          ) {
            await assertProjectCurrent(input.projects, input.project);
          }
          await assertStable(input.projectRoot);
          await assertStable(outputRoot);
          if (event.phase === "before-artifact-open") {
            const artifact = requireArtifact(input.artifacts, event);
            await helper.send({ index: event.index, type: "artifact-begin" });
            await helper.sendBytes(artifact.bytes);
            await helper.send({ type: "artifact-end" });
          } else {
            await helper.send({ type: "continue" });
          }
        } catch (error) {
          await helper.abort(input.lifecycle);
          throw error;
        }
        continue;
      }
      if (frame.type === "verified") {
        assertFrame(frame, ["type"]);
        await input.lifecycle({ phase: "before-commit-accept" });
        await assertProjectCurrent(input.projects, input.project);
        await assertStable(input.projectRoot);
        await assertStable(outputRoot);
        await helper.send({ type: "accept" });
        continue;
      }
      if (frame.type === "accepted") {
        assertFrame(frame, ["type"]);
        await input.lifecycle({ phase: "before-final-release" });
        await assertProjectCurrent(input.projects, input.project);
        await assertStable(input.projectRoot);
        await assertStable(outputRoot);
        await helper.send({ type: "release" });
        continue;
      }
      if (frame.type === "success") {
        assertFrame(frame, ["type"]);
        await helper.finish(true);
        completed = true;
        return;
      }
      if (frame.type === "failed") {
        assertFrame(frame, ["type"]);
        await helper.finish(false);
        completed = true;
        throw failure();
      }
      throw failure();
    }
  } catch (error) {
    if (!completed) await helper.abort(input.lifecycle).catch(() => undefined);
    throw error;
  } finally {
    await outputRoot?.handle.close().catch(() => undefined);
    await helper.dispose();
  }
}

class AnchoredPublicationHelper {
  readonly #cwd: string;
  #buffer = "";
  #child: ChildProcessWithoutNullStreams | undefined;
  #error: Error | undefined;
  #exited: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined;
  #outputBytes = 0;
  #queue: HelperFrame[] = [];
  #readers: Array<{ reject(error: Error): void; resolve(value: HelperFrame): void }> = [];
  #timer: NodeJS.Timeout | undefined;

  constructor(cwd: string) {
    this.#cwd = cwd;
  }

  async start(): Promise<HelperFrame> {
    if (this.#child !== undefined) throw failure();
    const child = spawn(process.execPath, ["-e", projectOutputHelperSource], {
      cwd: this.#cwd,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.#child = child;
    this.#timer = setTimeout(() => this.#closeWithError(), HELPER_TIMEOUT_MS);
    this.#timer.unref();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.#receive(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      this.#outputBytes += chunk.byteLength;
      if (this.#outputBytes > MAX_HELPER_OUTPUT_BYTES) this.#closeWithError();
    });
    child.once("error", () => this.#closeWithError());
    child.once("exit", (code, signal) => {
      this.#exited = { code, signal };
      if (this.#buffer.length !== 0) this.#closeWithError();
      else this.#rejectReaders();
    });
    return this.next();
  }

  next(): Promise<HelperFrame> {
    const queued = this.#queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.#error !== undefined || this.#exited !== undefined) return Promise.reject(failure());
    return new Promise((resolve, reject) => this.#readers.push({ reject, resolve }));
  }

  async send(value: object): Promise<void> {
    const child = this.#child;
    if (child === undefined || child.stdin.destroyed || this.#error !== undefined) throw failure();
    const line = `${JSON.stringify(value)}\n`;
    if (Buffer.byteLength(line, "utf8") > MAX_HELPER_LINE_BYTES) throw failure();
    if (!child.stdin.write(line, "utf8")) {
      await new Promise<void>((resolve, reject) => {
        child.stdin.once("drain", resolve);
        child.stdin.once("error", reject);
      });
    }
  }

  async sendBytes(bytes: Uint8Array): Promise<void> {
    for (let offset = 0; offset < bytes.byteLength; offset += ARTIFACT_CHUNK_BYTES) {
      await this.send({
        data: Buffer.from(bytes.subarray(offset, offset + ARTIFACT_CHUNK_BYTES)).toString("base64"),
        type: "chunk",
      });
    }
  }

  async abort(lifecycle: (event: PublicationLifecycleEvent) => Promise<void>): Promise<void> {
    if (this.#child === undefined || this.#exited !== undefined) return;
    await this.send({ type: "abort" }).catch(() => undefined);
    try {
      for (;;) {
        const frame = await this.next();
        if (frame.type === "phase") {
          const event = parsePhase(frame);
          if (event.phase !== "before-final-cleanup") throw failure();
          await lifecycle(event).catch(() => undefined);
          await this.send({ type: "continue" });
          continue;
        }
        if (frame.type === "failed") {
          await this.finish(false);
          return;
        }
        throw failure();
      }
    } catch {
      this.#child.kill("SIGKILL");
    }
  }

  async finish(success: boolean): Promise<void> {
    const child = this.#child;
    if (child === undefined) throw failure();
    child.stdin.end();
    const exit = this.#exited ?? await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => child.once("exit", (code, signal) => resolve({ code, signal })),
    );
    if ((success && (exit.code !== 0 || exit.signal !== null)) ||
      (!success && exit.code === 0 && exit.signal === null)) {
      throw failure();
    }
  }

  async dispose(): Promise<void> {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    const child = this.#child;
    if (child !== undefined && this.#exited === undefined) {
      child.kill("SIGKILL");
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    }
  }

  #receive(chunk: string): void {
    this.#outputBytes += Buffer.byteLength(chunk, "utf8");
    if (this.#outputBytes > MAX_HELPER_OUTPUT_BYTES) return this.#closeWithError();
    this.#buffer += chunk;
    for (;;) {
      const newline = this.#buffer.indexOf("\n");
      if (newline < 0) {
        if (Buffer.byteLength(this.#buffer, "utf8") > MAX_HELPER_LINE_BYTES) this.#closeWithError();
        return;
      }
      const line = this.#buffer.slice(0, newline);
      this.#buffer = this.#buffer.slice(newline + 1);
      if (line.length === 0 || Buffer.byteLength(line, "utf8") > MAX_HELPER_LINE_BYTES) {
        return this.#closeWithError();
      }
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        return this.#closeWithError();
      }
      if (!isPlainObject(frame)) return this.#closeWithError();
      const reader = this.#readers.shift();
      if (reader === undefined) this.#queue.push(frame);
      else reader.resolve(frame);
    }
  }

  #closeWithError(): void {
    if (this.#error !== undefined) return;
    this.#error = failure();
    this.#child?.kill("SIGKILL");
    this.#rejectReaders();
  }

  #rejectReaders(): void {
    for (const reader of this.#readers.splice(0)) reader.reject(failure());
  }
}

async function loadArtifacts(store: ArtifactStore, taskId: TaskId): Promise<readonly LoadedArtifact[]> {
  const records = (await store.list(taskId)).map((record) => artifactRecordSchema.parse(record));
  if (records.length > MAX_ARTIFACT_COUNT) throw failure();
  records.sort((left, right) => compareText(left.path, right.path));
  const seen = new Set<string>();
  let total = 0;
  for (const record of records) {
    const path = parsePortablePath(record.path);
    const key = path.toLowerCase();
    if (record.task_id !== taskId || seen.has(key)) throw failure();
    seen.add(key);
    if (!Number.isSafeInteger(record.size) || record.size > MAX_ARTIFACT_BYTES - total) throw failure();
    total += record.size;
  }
  const loaded: LoadedArtifact[] = [];
  for (const record of records) {
    const bytes = await store.get(taskId, record.path);
    if (bytes === undefined || bytes.byteLength !== record.size ||
      createHash("sha256").update(bytes).digest("hex") !== record.sha256) throw failure();
    loaded.push(Object.freeze({ bytes: new Uint8Array(bytes), record }));
  }
  return Object.freeze(loaded);
}

async function assertProjectCurrent(
  projects: ProjectRepository,
  expected: StoredProjectV1,
): Promise<void> {
  const current = await projects.get(expected.project_id as ProjectId);
  if (current === undefined || current.project_id !== expected.project_id ||
    current.revision !== expected.revision || current.root_path !== expected.root_path) throw failure();
}

function requireArtifact(
  artifacts: readonly LoadedArtifact[],
  event: PublicationLifecycleEvent,
): LoadedArtifact {
  if (!Number.isSafeInteger(event.index) || event.index! < 0 || event.index! >= artifacts.length) {
    throw failure();
  }
  const artifact = artifacts[event.index!];
  if (artifact === undefined || event.relative_path !== artifact.record.path) throw failure();
  return artifact;
}

function parsePhase(frame: HelperFrame): PublicationLifecycleEvent {
  if (frame.type !== "phase" || typeof frame.phase !== "string") throw failure();
  const artifactPhase = frame.phase === "before-artifact-open" ||
    frame.phase === "before-artifact-rename";
  const temporaryPhase = frame.phase === "before-final-rename" ||
    frame.phase === "before-final-cleanup";
  const simplePhase = frame.phase === "after-final-rename-before-parent-sync" ||
    frame.phase === "after-parent-sync-before-reopen" ||
    frame.phase === "after-reopen-before-tree-verify" ||
    frame.phase === "before-project-postcheck" || frame.phase === "before-stability-check";
  if (artifactPhase) {
    assertFrame(frame, ["index", "phase", "relative_path", "temporary_path", "type"]);
    if (!Number.isSafeInteger(frame.index) || typeof frame.relative_path !== "string" ||
      typeof frame.temporary_path !== "string") throw failure();
  } else if (temporaryPhase) {
    assertFrame(frame, ["phase", "temporary_path", "type"]);
    if (typeof frame.temporary_path !== "string") throw failure();
  } else if (simplePhase) {
    assertFrame(frame, ["phase", "type"]);
  } else {
    throw failure();
  }
  const index = frame.index;
  const relativePath = frame.relative_path;
  const temporaryPath = frame.temporary_path;
  return Object.freeze({
    ...(typeof index === "number" ? { index } : {}),
    phase: frame.phase,
    ...(typeof relativePath === "string" ? { relative_path: relativePath } : {}),
    ...(typeof temporaryPath === "string" ? { temporary_path: temporaryPath } : {}),
  });
}

async function openCanonicalDirectory(rawPath: string): Promise<DirectoryReference> {
  const canonical = await realpath(rawPath);
  if (canonical !== rawPath) throw failure();
  const directory = await openDirectory(canonical);
  if (directory === undefined) throw failure();
  return directory;
}

async function openDirectory(path: string): Promise<DirectoryReference | undefined> {
  let handle: FileHandle | undefined;
  try {
    const metadata = await lstat(path);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) return undefined;
    handle = await open(path, constants.O_RDONLY | directoryFlag() | noFollowFlag());
    const opened = await handle.stat();
    if (!opened.isDirectory() || opened.dev !== metadata.dev || opened.ino !== metadata.ino) throw failure();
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
  if (!opened.isDirectory() || !current.isDirectory() || current.isSymbolicLink() ||
    opened.dev !== directory.identity.dev || opened.ino !== directory.identity.ino ||
    current.dev !== directory.identity.dev || current.ino !== directory.identity.ino) throw failure();
}

function parsePortablePath(value: unknown): RelativeArtifactPath {
  const path = relativeArtifactPathSchema.parse(value);
  if (Buffer.byteLength(path, "utf8") > MAX_PORTABLE_PATH_BYTES) throw failure();
  for (const segment of path.split("/")) if (!safeSegment(segment)) throw failure();
  return path;
}

function safeSegment(value: string): boolean {
  return value.length > 0 && value !== "." && value !== ".." && !value.includes("/") &&
    !value.includes("\\") && !value.includes("\0") && !value.includes(":") &&
    !/[ .]$/u.test(value) && !PORTABLE_RESERVED_NAME.test(value) &&
    Buffer.byteLength(value, "utf8") <= 255;
}

function assertFrame(frame: HelperFrame, keys: readonly string[]): void {
  if (Object.keys(frame).sort().join("\0") !== [...keys].sort().join("\0")) throw failure();
}

function parseSafeInteger(value: unknown): number {
  if (typeof value !== "string" || !/^\d+$/u.test(value)) throw failure();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw failure();
  return parsed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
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
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;
}

function failure(): ProjectOutputPublicationError {
  return new ProjectOutputPublicationError();
}
