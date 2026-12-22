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
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";

import type {
  ArtifactStore,
  CheckpointStore,
  Clock,
  MediaRecoveryResult,
  MediaRecoveryService as MediaRecoveryPort,
  TaskStore,
} from "@onepix/application";
import {
  artifactRecordSchema,
  sha256Schema,
  taskIdSchema,
  type ArtifactRecord,
  type PipelineCheckpointV1,
  type TaskId,
} from "@onepix/domain";
import {
  imageSummarySchema,
  mediaLimits,
  normalizedProbeSchema,
  type NormalizedProbe,
} from "@onepix/media";
import {
  FfmpegProbeAdapter,
  MediaExecutionError,
  MediaProcessSupervisor,
  TaskMediaWorkspace,
  inspectPng,
  type MediaProcessRunner,
  type VerifiedFfmpegRuntime,
} from "@onepix/media/node";
import { z } from "zod";

const markerName = ".onepix-media-workspace.json";
const workspacePrefix = "media-task-";
const recoveryPrefix = ".onepix-media-recovery-";
const candidatePattern = /^candidate-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const quarantinePattern = /^\.onepix-candidate-cleanup-[A-Za-z0-9._-]+$/u;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const opaqueTaskIdPattern = /^task_[a-z0-9]{26}$/u;
const rootMode = 0o700;
const markerMaxBytes = 4 * 1024;
const noFollowFlag = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
const directoryFlag = typeof constants.O_DIRECTORY === "number" ? constants.O_DIRECTORY : 0;

const workspaceMarkerSchema = z.strictObject({
  kind: z.literal("onepix-media-workspace"),
  nonce: z.string().regex(uuidPattern),
  task_id: taskIdSchema,
  version: z.literal(1),
});

const imageRecoverySummarySchema = z.strictObject({
  image: imageSummarySchema,
  kind: z.literal("image"),
});

const mediaRecoverySummarySchema = z.strictObject({
  artifact_sha256: sha256Schema,
  kind: z.enum(["audio", "video"]),
  probe: normalizedProbeSchema,
});

export const mediaArtifactCheckpointSchema = z.strictObject({
  artifact: artifactRecordSchema,
  schema_version: z.literal(1),
  summary: z.discriminatedUnion("kind", [
    imageRecoverySummarySchema,
    mediaRecoverySummarySchema,
  ]),
});

export type MediaArtifactCheckpoint = z.infer<typeof mediaArtifactCheckpointSchema>;

export interface MediaRecoveryArtifactVerifier {
  verify(
    checkpoint: MediaArtifactCheckpoint,
    bytes: Uint8Array,
  ): Promise<boolean>;
}

export interface MediaRecoveryProbePort {
  probe(
    bytes: Uint8Array,
    input: { readonly task_id: TaskId },
  ): Promise<NormalizedProbe | undefined>;
}

export interface FfmpegMediaRecoveryProbeDependencies {
  readonly createSupervisor?: (
    runtime: VerifiedFfmpegRuntime,
    workspaceRoot: string,
  ) => MediaProcessRunner;
  readonly resolveRuntime: () => Promise<VerifiedFfmpegRuntime>;
  readonly utilityRoot: string;
}

export class FfmpegMediaRecoveryProbe implements MediaRecoveryProbePort {
  readonly #createSupervisor: NonNullable<
    FfmpegMediaRecoveryProbeDependencies["createSupervisor"]
  >;
  readonly #resolveRuntime: FfmpegMediaRecoveryProbeDependencies["resolveRuntime"];
  readonly #utilityRoot: string;

  constructor(dependencies: FfmpegMediaRecoveryProbeDependencies) {
    if (
      !isAbsolute(dependencies.utilityRoot) ||
      normalize(dependencies.utilityRoot) !== dependencies.utilityRoot ||
      dependencies.utilityRoot.includes("\u0000")
    ) {
      throw new Error("Invalid media recovery probe dependencies");
    }
    this.#createSupervisor = dependencies.createSupervisor ??
      ((runtime, workspaceRoot) => new MediaProcessSupervisor({ runtime, workspaceRoot }));
    this.#resolveRuntime = dependencies.resolveRuntime;
    this.#utilityRoot = dependencies.utilityRoot;
  }

  async probe(
    bytes: Uint8Array,
    input: { readonly task_id: TaskId },
  ): Promise<NormalizedProbe | undefined> {
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.buffer instanceof SharedArrayBuffer ||
      bytes.byteLength === 0 ||
      bytes.byteLength > mediaLimits.downloadBytes ||
      !opaqueTaskIdPattern.test(input.task_id)
    ) {
      return undefined;
    }
    const runtime = await this.#resolveRuntime();
    const workspace = await TaskMediaWorkspace.create(this.#utilityRoot, input.task_id);
    let result: NormalizedProbe | undefined;
    let probeError: unknown;
    try {
      const candidate = await workspace.createCandidate("bin");
      await writeFile(candidate.path, bytes, { flag: "wx", mode: 0o600 });
      const runner = this.#createSupervisor(runtime, workspace.root);
      result = await new FfmpegProbeAdapter(runner).probe(candidate.path, {
        candidatePath: candidate.path,
        candidateRoot: candidate.root,
        correlationId: `correlation_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
        cwd: workspace.work,
        signal: AbortSignal.timeout(mediaLimits.renderTimeoutMs),
      });
    } catch (error) {
      probeError = error;
    }
    try {
      await workspace.cleanup();
    } catch {
      throw new Error("Media recovery probe cleanup failed");
    }
    if (probeError !== undefined) {
      if (
        probeError instanceof MediaExecutionError &&
        probeError.diagnostic.code === "MEDIA_INPUT_INVALID"
      ) {
        return undefined;
      }
      throw new Error("Media recovery probe failed");
    }
    return result;
  }
}

export class DefaultMediaRecoveryArtifactVerifier
  implements MediaRecoveryArtifactVerifier
{
  readonly #mediaProbe: MediaRecoveryProbePort;

  constructor(dependencies: { readonly mediaProbe: MediaRecoveryProbePort }) {
    this.#mediaProbe = dependencies.mediaProbe;
  }

  async verify(
    checkpoint: MediaArtifactCheckpoint,
    bytes: Uint8Array,
  ): Promise<boolean> {
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.buffer instanceof SharedArrayBuffer ||
      bytes.byteLength !== checkpoint.artifact.size
    ) {
      return false;
    }
    if (checkpoint.summary.kind === "image") {
      if (bytes.byteLength > mediaLimits.maxPngBytes) return false;
      try {
        const inspected = inspectPng(bytes, {
          height: checkpoint.summary.image.height,
          maxBytes: mediaLimits.maxPngBytes,
          width: checkpoint.summary.image.width,
        });
        return inspected.hasAlpha === checkpoint.summary.image.has_alpha;
      } catch {
        return false;
      }
    }
    if (bytes.byteLength > mediaLimits.downloadBytes) return false;
    const probed = await this.#mediaProbe.probe(
      Uint8Array.from(bytes),
      { task_id: checkpoint.artifact.task_id },
    );
    if (probed === undefined) return false;
    const normalized = normalizedProbeSchema.safeParse(probed);
    return normalized.success &&
      JSON.stringify(normalized.data) === JSON.stringify(checkpoint.summary.probe);
  }
}

interface MediaRecoveryDependencies {
  readonly artifactStore: ArtifactStore;
  readonly artifactVerifier: MediaRecoveryArtifactVerifier;
  readonly checkpointStore: CheckpointStore;
  readonly clock: Clock;
  readonly taskStore: Pick<TaskStore, "listInterrupted" | "markUnfinishedInterrupted">;
  readonly utilityRoot: string;
}

interface FileIdentity {
  readonly dev: bigint | number;
  readonly ino: bigint | number;
}

interface OwnedRoot {
  readonly handle: FileHandle;
  readonly identity: FileIdentity;
  readonly path: string;
}

interface OwnedWorkspace {
  readonly identity: FileIdentity;
  readonly path: string;
  readonly taskId?: TaskId;
}

export class MediaRecoveryService implements MediaRecoveryPort {
  readonly #artifactStore: ArtifactStore;
  readonly #artifactVerifier: MediaRecoveryArtifactVerifier;
  readonly #checkpointStore: CheckpointStore;
  readonly #clock: Clock;
  readonly #taskStore: Pick<TaskStore, "listInterrupted" | "markUnfinishedInterrupted">;
  readonly #utilityRoot: string;

  constructor(dependencies: MediaRecoveryDependencies) {
    if (
      !isAbsolute(dependencies.utilityRoot) ||
      normalize(dependencies.utilityRoot) !== dependencies.utilityRoot ||
      dependencies.utilityRoot.includes("\u0000")
    ) {
      throw new Error("Invalid media recovery dependencies");
    }
    this.#artifactStore = dependencies.artifactStore;
    this.#artifactVerifier = dependencies.artifactVerifier;
    this.#checkpointStore = dependencies.checkpointStore;
    this.#clock = dependencies.clock;
    this.#taskStore = dependencies.taskStore;
    this.#utilityRoot = dependencies.utilityRoot;
  }

  async recover(): Promise<MediaRecoveryResult> {
    let root: OwnedRoot | undefined;
    try {
      root = await openOwnedRoot(this.#utilityRoot);
      const previouslyInterrupted = await this.#taskStore.listInterrupted();
      const interrupted = Object.freeze([
        ...(await this.#taskStore.markUnfinishedInterrupted(
          this.#clock.now().toISOString(),
        )),
      ].sort());
      const durableInterrupted = Object.freeze([
        ...new Set([...previouslyInterrupted, ...interrupted]),
      ].sort());
      const workspaces = await discoverWorkspaces(root);
      const removedCheckpoints: TaskId[] = [];
      const recoveryTaskIds = [...new Set([
        ...durableInterrupted,
        ...workspaces.flatMap((workspace) =>
          workspace.taskId === undefined ? [] : [workspace.taskId]
        ),
      ])].sort();

      for (const taskId of recoveryTaskIds) {
        const checkpoint = await this.#checkpointStore.load(taskId);
        if (
          checkpoint !== undefined &&
          Object.hasOwn(checkpoint.context, "media_artifact_checkpoint") &&
          !(await this.#isCommittedCheckpointValid(checkpoint, taskId))
        ) {
          await this.#checkpointStore.remove(taskId);
          removedCheckpoints.push(taskId);
        }
      }
      for (const workspace of workspaces) {
        await removeOwnedWorkspace(root, workspace);
      }

      await assertIdentity(root.path, root.identity);
      return Object.freeze({
        interrupted_task_ids: durableInterrupted,
        recovered_workspace_count: workspaces.length,
        removed_checkpoint_task_ids: Object.freeze(removedCheckpoints.sort()),
        schema_version: 1 as const,
      });
    } catch {
      throw new Error("Media recovery failed");
    } finally {
      await root?.handle.close().catch(() => undefined);
    }
  }

  async #isCommittedCheckpointValid(
    checkpoint: PipelineCheckpointV1,
    taskId: TaskId,
  ): Promise<boolean> {
    const parsed = mediaArtifactCheckpointSchema.safeParse(
      checkpoint.context.media_artifact_checkpoint,
    );
    if (
      !parsed.success ||
      checkpoint.task_id !== taskId ||
      parsed.data.artifact.task_id !== taskId ||
      !summaryMatchesArtifact(parsed.data)
    ) {
      return false;
    }

    const records = await this.#artifactStore.list(taskId);
    const matching = records.find((record) => record.path === parsed.data.artifact.path);
    if (matching === undefined || !sameArtifactRecord(matching, parsed.data.artifact)) {
      return false;
    }
    const storedBytes = await this.#artifactStore.get(taskId, parsed.data.artifact.path);
    if (
      storedBytes === undefined ||
      storedBytes.byteLength !== parsed.data.artifact.size ||
      createHash("sha256").update(storedBytes).digest("hex") !== parsed.data.artifact.sha256
    ) {
      return false;
    }
    return this.#artifactVerifier.verify(
      parsed.data,
      Uint8Array.from(storedBytes),
    );
  }
}

async function openOwnedRoot(path: string): Promise<OwnedRoot> {
  await mkdir(path, { mode: rootMode, recursive: true });
  const before = await lstat(path, { bigint: true });
  if (
    !before.isDirectory() ||
    before.isSymbolicLink() ||
    !hasOwnedMode(before.mode, before.uid)
  ) {
    throw new Error("Invalid media recovery root");
  }
  const canonicalPath = await realpath(path);
  const canonical = await lstat(canonicalPath, { bigint: true });
  if (
    !canonical.isDirectory() ||
    canonical.isSymbolicLink() ||
    canonical.dev !== before.dev ||
    canonical.ino !== before.ino
  ) {
    throw new Error("Invalid media recovery root");
  }
  const handle = await open(canonicalPath, constants.O_RDONLY | noFollowFlag | directoryFlag);
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isDirectory() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino
    ) {
      throw new Error("Invalid media recovery root");
    }
    return {
      handle,
      identity: { dev: before.dev, ino: before.ino },
      path: canonicalPath,
    };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

async function discoverWorkspaces(root: OwnedRoot): Promise<readonly OwnedWorkspace[]> {
  await assertIdentity(root.path, root.identity);
  const entries = await readdir(root.path, { withFileTypes: true });
  await assertIdentity(root.path, root.identity);
  const workspaces: OwnedWorkspace[] = [];
  for (const entry of entries) {
    const isWorkspace = entry.name.startsWith(workspacePrefix);
    const isRecoveryQuarantine = entry.name.startsWith(recoveryPrefix);
    if (!isWorkspace && !isRecoveryQuarantine) {
      continue;
    }
    const nonce = entry.name.slice(
      isWorkspace ? workspacePrefix.length : recoveryPrefix.length,
    );
    if (!uuidPattern.test(nonce) || entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error("Invalid media recovery workspace");
    }
    workspaces.push(isWorkspace
      ? await openWorkspace(root, entry.name, nonce)
      : await openRecoveryQuarantine(root, entry.name));
  }
  workspaces.sort((left, right) => left.path.localeCompare(right.path));
  return Object.freeze(workspaces);
}

async function openWorkspace(
  root: OwnedRoot,
  name: string,
  expectedNonce: string,
): Promise<OwnedWorkspace> {
  await assertIdentity(root.path, root.identity);
  const path = join(root.path, name);
  const metadata = await lstat(path, { bigint: true });
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    !hasOwnedMode(metadata.mode, metadata.uid)
  ) {
    throw new Error("Invalid media recovery workspace");
  }
  const marker = await readMarker(path);
  if (
    marker.nonce !== expectedNonce ||
    !opaqueTaskIdPattern.test(marker.task_id)
  ) {
    throw new Error("Invalid media recovery workspace");
  }
  await validateWorkspaceChildren(path);
  await assertIdentity(root.path, root.identity);
  return Object.freeze({
    identity: { dev: metadata.dev, ino: metadata.ino },
    path,
    taskId: marker.task_id,
  });
}

async function openRecoveryQuarantine(
  root: OwnedRoot,
  name: string,
): Promise<OwnedWorkspace> {
  await assertIdentity(root.path, root.identity);
  const path = join(root.path, name);
  const metadata = await lstat(path, { bigint: true });
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    !hasOwnedMode(metadata.mode, metadata.uid)
  ) {
    throw new Error("Invalid media recovery quarantine");
  }
  const handle = await open(path, constants.O_RDONLY | noFollowFlag | directoryFlag);
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isDirectory() ||
      opened.dev !== metadata.dev ||
      opened.ino !== metadata.ino
    ) {
      throw new Error("Invalid media recovery quarantine");
    }
  } finally {
    await handle.close().catch(() => undefined);
  }
  await assertIdentity(root.path, root.identity);
  return Object.freeze({
    identity: { dev: metadata.dev, ino: metadata.ino },
    path,
  });
}

async function readMarker(workspacePath: string) {
  const path = join(workspacePath, markerName);
  const before = await lstat(path, { bigint: true });
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1n ||
    before.size <= 0n ||
    before.size > BigInt(markerMaxBytes)
  ) {
    throw new Error("Invalid media recovery marker");
  }
  const handle = await open(path, constants.O_RDONLY | noFollowFlag);
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino
    ) {
      throw new Error("Invalid media recovery marker");
    }
    const value = JSON.parse(await handle.readFile("utf8")) as unknown;
    const after = await lstat(path, { bigint: true });
    if (after.dev !== before.dev || after.ino !== before.ino) {
      throw new Error("Invalid media recovery marker");
    }
    return workspaceMarkerSchema.parse(value);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function validateWorkspaceChildren(workspacePath: string): Promise<void> {
  const entries = await readdir(workspacePath, { withFileTypes: true });
  const requiredDirectories = new Set([".tmp", "inputs", "work"]);
  let markerSeen = false;
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      throw new Error("Invalid media recovery workspace child");
    }
    if (entry.name === markerName) {
      if (!entry.isFile()) throw new Error("Invalid media recovery workspace child");
      markerSeen = true;
      continue;
    }
    if (requiredDirectories.has(entry.name)) {
      if (!entry.isDirectory()) throw new Error("Invalid media recovery workspace child");
      requiredDirectories.delete(entry.name);
      continue;
    }
    if (candidatePattern.test(entry.name) || quarantinePattern.test(entry.name)) {
      if (!entry.isDirectory()) throw new Error("Invalid media recovery workspace child");
      continue;
    }
    throw new Error("Invalid media recovery workspace child");
  }
  if (!markerSeen || requiredDirectories.size !== 0) {
    throw new Error("Invalid media recovery workspace child");
  }
}

async function removeOwnedWorkspace(
  root: OwnedRoot,
  workspace: OwnedWorkspace,
): Promise<void> {
  await assertIdentity(root.path, root.identity);
  await assertIdentity(workspace.path, workspace.identity);
  const quarantinePath = join(root.path, `${recoveryPrefix}${randomUUID()}`);
  await rename(workspace.path, quarantinePath);
  const moved = await lstat(quarantinePath, { bigint: true });
  if (
    !moved.isDirectory() ||
    moved.isSymbolicLink() ||
    moved.dev !== workspace.identity.dev ||
    moved.ino !== workspace.identity.ino
  ) {
    throw new Error("Invalid media recovery quarantine");
  }
  await rm(quarantinePath, { recursive: true });
  await assertIdentity(root.path, root.identity);
}

async function assertIdentity(path: string, expected: FileIdentity): Promise<void> {
  const metadata = await lstat(path, { bigint: true });
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    metadata.dev !== expected.dev ||
    metadata.ino !== expected.ino
  ) {
    throw new Error("Media recovery ownership changed");
  }
}

function hasOwnedMode(mode: bigint, uid: bigint): boolean {
  if (process.platform === "win32") return true;
  return (
    (mode & 0o777n) === BigInt(rootMode) &&
    typeof process.getuid === "function" &&
    uid === BigInt(process.getuid())
  );
}

function sameArtifactRecord(left: ArtifactRecord, right: ArtifactRecord): boolean {
  const parsed = artifactRecordSchema.safeParse(left);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(right);
}

function summaryMatchesArtifact(checkpoint: MediaArtifactCheckpoint): boolean {
  const { artifact, summary } = checkpoint;
  if (summary.kind === "image") {
    return artifact.kind === "image" && summary.image.sha256 === artifact.sha256;
  }
  if (
    artifact.kind !== summary.kind ||
    summary.artifact_sha256 !== artifact.sha256
  ) {
    return false;
  }
  const hasAudio = summary.probe.streams.some((stream) => stream.codec_type === "audio");
  const hasVideo = summary.probe.streams.some((stream) => stream.codec_type === "video");
  return summary.kind === "audio"
    ? hasAudio && !hasVideo
    : hasVideo;
}
