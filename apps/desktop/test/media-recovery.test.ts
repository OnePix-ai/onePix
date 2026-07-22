import { createHash, randomUUID } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { PNG } from "pngjs";

import {
  parseCheckpoint,
  type ArtifactStore,
  type CheckpointStore,
  type TaskStore,
} from "@onepix/application";
import {
  artifactRecordSchema,
  type ArtifactRecord,
  type PipelineCheckpointV1,
  type TaskId,
} from "@onepix/domain";
import { TaskMediaWorkspace } from "@onepix/media/node";

import {
  DefaultMediaRecoveryArtifactVerifier,
  FfmpegMediaRecoveryProbe,
  MediaRecoveryService,
  mediaArtifactCheckpointSchema,
} from "../src/utility/media/recovery.js";

const taskId = `task_${"a".repeat(26)}` as TaskId;
const bytes = new TextEncoder().encode("committed-media-bytes");
const digest = createHash("sha256").update(bytes).digest("hex");

function artifact(
  overrides: Partial<ArtifactRecord> = {},
): ArtifactRecord {
  return artifactRecordSchema.parse({
    created_at: "2026-07-22T00:00:00.000Z",
    kind: "image",
    path: "media/committed.bin",
    schema_version: 1,
    sha256: digest,
    size: bytes.byteLength,
    task_id: taskId,
    ...overrides,
  });
}

function checkpoint(
  mediaCheckpoint: unknown,
): PipelineCheckpointV1 {
  return parseCheckpoint({
    completed_stage: "finalize",
    context: { media_artifact_checkpoint: mediaCheckpoint },
    external_task_refs: {},
    next_stage: null,
    pipeline_id: "media.pipeline",
    pipeline_version: "1.0.0",
    request_sha256: "b".repeat(64),
    schema_version: 1,
    task_id: taskId,
    updated_at: "2026-07-22T00:00:00.000Z",
  });
}

function imageCheckpoint(record = artifact()) {
  return mediaArtifactCheckpointSchema.parse({
    artifact: record,
    schema_version: 1,
    summary: {
      image: {
        has_alpha: false,
        height: 1,
        sha256: record.sha256,
        width: 1,
      },
      kind: "image",
    },
  });
}

interface HarnessOptions {
  readonly artifacts?: readonly ArtifactRecord[];
  readonly artifactBytes?: Uint8Array;
  readonly checkpoint?: PipelineCheckpointV1;
  readonly interrupted?: readonly TaskId[];
  readonly verifyArtifact?: (checkpoint: unknown, bytes: Uint8Array) => boolean;
}

function harness(utilityRoot: string, options: HarnessOptions = {}) {
  const checkpoints = new Map<TaskId, PipelineCheckpointV1>();
  if (options.checkpoint !== undefined) {
    checkpoints.set(taskId, options.checkpoint);
  }
  const removedCheckpoints: TaskId[] = [];
  const interruptionCalls: string[] = [];
  let firstInterruption = true;
  const persistedInterrupted = new Set<TaskId>();
  const checkpointStore: CheckpointStore = {
    async load(requestedTaskId) {
      return checkpoints.get(requestedTaskId);
    },
    async remove(requestedTaskId) {
      removedCheckpoints.push(requestedTaskId);
      checkpoints.delete(requestedTaskId);
    },
    async save(value) {
      checkpoints.set(value.task_id, value);
    },
  };
  const artifactStore: ArtifactStore = {
    async get(requestedTaskId, path) {
      if (requestedTaskId !== taskId || path !== "media/committed.bin") {
        return undefined;
      }
      return options.artifactBytes;
    },
    async list(requestedTaskId) {
      return requestedTaskId === taskId ? options.artifacts ?? [] : [];
    },
    async put() {
      throw new Error("not used");
    },
  };
  const taskStore = {
    async listInterrupted() {
      return [...persistedInterrupted].sort();
    },
    async markUnfinishedInterrupted(at: string) {
      interruptionCalls.push(at);
      if (!firstInterruption) return [];
      firstInterruption = false;
      const changed = options.interrupted ?? [];
      for (const interruptedTaskId of changed) {
        persistedInterrupted.add(interruptedTaskId);
      }
      return changed;
    },
  } as Pick<TaskStore, "listInterrupted" | "markUnfinishedInterrupted">;
  const service = new MediaRecoveryService({
    artifactStore,
    artifactVerifier: {
      async verify(mediaCheckpoint, storedBytes) {
        return options.verifyArtifact?.(mediaCheckpoint, storedBytes) ?? true;
      },
    },
    checkpointStore,
    clock: { now: () => new Date("2026-07-22T01:02:03.000Z") },
    taskStore,
    utilityRoot,
  });
  return {
    checkpoints,
    interruptionCalls,
    removedCheckpoints,
    service,
  };
}

describe("MediaRecoveryService", () => {
  let temporaryRoot: string;
  let utilityRoot: string;

  beforeEach(async () => {
    temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-media-recovery-"));
    utilityRoot = join(temporaryRoot, "utility-media");
    await mkdir(utilityRoot, { mode: 0o700 });
  });

  afterEach(async () => {
    await rm(temporaryRoot, { force: true, recursive: true });
  });

  test("interrupts orphaned tasks, removes candidates, and replays persisted interruption state", async () => {
    const workspace = await TaskMediaWorkspace.create(utilityRoot, taskId);
    const candidate = await workspace.createCandidate("mp4");
    await writeFile(candidate.path, "partial-output");
    await workspace.preserveForDeferredRecovery();
    const state = harness(utilityRoot, { interrupted: [taskId] });

    await expect(state.service.recover()).resolves.toEqual({
      interrupted_task_ids: [taskId],
      removed_checkpoint_task_ids: [],
      recovered_workspace_count: 1,
      schema_version: 1,
    });
    await expect(access(workspace.root)).rejects.toMatchObject({ code: "ENOENT" });
    expect(state.interruptionCalls).toEqual(["2026-07-22T01:02:03.000Z"]);

    await expect(state.service.recover()).resolves.toEqual({
      interrupted_task_ids: [taskId],
      removed_checkpoint_task_ids: [],
      recovered_workspace_count: 0,
      schema_version: 1,
    });
    expect(state.interruptionCalls).toHaveLength(2);
  });

  test("finishes an owned recovery quarantine left by an interrupted prior startup", async () => {
    const workspace = await TaskMediaWorkspace.create(utilityRoot, taskId);
    await workspace.preserveForDeferredRecovery();
    const quarantine = join(utilityRoot, `.onepix-media-recovery-${randomUUID()}`);
    await rename(workspace.root, quarantine);
    const state = harness(utilityRoot);

    await expect(state.service.recover()).resolves.toMatchObject({
      recovered_workspace_count: 1,
    });
    await expect(access(quarantine)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("finishes a partially deleted recovery quarantine after its marker is gone", async () => {
    const quarantine = join(utilityRoot, `.onepix-media-recovery-${randomUUID()}`);
    const remainingWork = join(quarantine, "work");
    await mkdir(remainingWork, { mode: 0o700, recursive: true });
    await writeFile(join(remainingWork, "partial.bin"), "partial");
    const state = harness(utilityRoot);

    await expect(state.service.recover()).resolves.toMatchObject({
      recovered_workspace_count: 1,
    });
    await expect(access(quarantine)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("retains a committed checkpoint whose artifact digest and image summary agree", async () => {
    const workspace = await TaskMediaWorkspace.create(utilityRoot, taskId);
    await workspace.preserveForDeferredRecovery();
    const record = artifact();
    const savedCheckpoint = checkpoint(imageCheckpoint(record));
    const state = harness(utilityRoot, {
      artifactBytes: bytes,
      artifacts: [record],
      checkpoint: savedCheckpoint,
    });

    await expect(state.service.recover()).resolves.toMatchObject({
      removed_checkpoint_task_ids: [],
      recovered_workspace_count: 1,
    });
    expect(state.checkpoints.get(taskId)).toEqual(savedCheckpoint);
    expect(state.removedCheckpoints).toEqual([]);
  });

  test("removes a committed checkpoint when stored bytes do not match its digest", async () => {
    const workspace = await TaskMediaWorkspace.create(utilityRoot, taskId);
    await workspace.preserveForDeferredRecovery();
    const record = artifact();
    const state = harness(utilityRoot, {
      artifactBytes: new TextEncoder().encode("tampered-bytes"),
      artifacts: [record],
      checkpoint: checkpoint(imageCheckpoint(record)),
    });

    await expect(state.service.recover()).resolves.toMatchObject({
      removed_checkpoint_task_ids: [taskId],
      recovered_workspace_count: 1,
    });
    expect(state.checkpoints.has(taskId)).toBe(false);
  });

  test("removes a digest-valid checkpoint when exact-byte inspection rejects its summary", async () => {
    const record = artifact();
    const state = harness(utilityRoot, {
      artifactBytes: bytes,
      artifacts: [record],
      checkpoint: checkpoint(imageCheckpoint(record)),
      interrupted: [taskId],
      verifyArtifact: () => false,
    });

    await expect(state.service.recover()).resolves.toMatchObject({
      removed_checkpoint_task_ids: [taskId],
    });
    expect(state.checkpoints.has(taskId)).toBe(false);
  });

  test("verifies an interrupted task checkpoint even when no workspace survived", async () => {
    const record = artifact();
    const state = harness(utilityRoot, {
      artifactBytes: new TextEncoder().encode("tampered-without-workspace"),
      artifacts: [record],
      checkpoint: checkpoint(imageCheckpoint(record)),
      interrupted: [taskId],
    });

    await expect(state.service.recover()).resolves.toMatchObject({
      interrupted_task_ids: [taskId],
      recovered_workspace_count: 0,
      removed_checkpoint_task_ids: [taskId],
    });
    expect(state.checkpoints.has(taskId)).toBe(false);
  });

  test("removes a committed checkpoint whose normalized probe contradicts artifact kind", async () => {
    const workspace = await TaskMediaWorkspace.create(utilityRoot, taskId);
    await workspace.preserveForDeferredRecovery();
    const record = artifact({ kind: "audio" });
    const mediaCheckpoint = mediaArtifactCheckpointSchema.parse({
      artifact: record,
      schema_version: 1,
      summary: {
        artifact_sha256: record.sha256,
        kind: "audio",
        probe: {
          format: { duration: 1, format_name: "mp4" },
          streams: [{
            codec_name: "h264",
            codec_type: "video",
            height: 180,
            width: 320,
          }],
        },
      },
    });
    const state = harness(utilityRoot, {
      artifactBytes: bytes,
      artifacts: [record],
      checkpoint: checkpoint(mediaCheckpoint),
    });

    await expect(state.service.recover()).resolves.toMatchObject({
      removed_checkpoint_task_ids: [taskId],
      recovered_workspace_count: 1,
    });
  });

  test.skipIf(process.platform === "win32")(
    "fails closed on a prefixed symlink without deleting outside the owned root",
    async () => {
      const outside = join(temporaryRoot, "outside");
      await mkdir(outside);
      const outsideFile = join(outside, "keep.txt");
      await writeFile(outsideFile, "keep");
      await symlink(
        outside,
        join(utilityRoot, `media-task-${randomUUID()}`),
        "dir",
      );
      const state = harness(utilityRoot);

      await expect(state.service.recover()).rejects.toThrow("Media recovery failed");
      await expect(access(outsideFile)).resolves.toBeUndefined();
    },
  );

  test.skipIf(process.platform === "win32")(
    "retries checkpoint verification after a prior startup failed post-interruption",
    async () => {
      const outside = join(temporaryRoot, "retry-outside");
      await mkdir(outside);
      const invalidWorkspace = join(utilityRoot, `media-task-${randomUUID()}`);
      await symlink(outside, invalidWorkspace, "dir");
      const record = artifact();
      const state = harness(utilityRoot, {
        artifactBytes: new TextEncoder().encode("tampered-retry-bytes"),
        artifacts: [record],
        checkpoint: checkpoint(imageCheckpoint(record)),
        interrupted: [taskId],
      });

      await expect(state.service.recover()).rejects.toThrow("Media recovery failed");
      expect(state.checkpoints.has(taskId)).toBe(true);
      await rm(invalidWorkspace);

      await expect(state.service.recover()).resolves.toMatchObject({
        interrupted_task_ids: [taskId],
        removed_checkpoint_task_ids: [taskId],
      });
      expect(state.checkpoints.has(taskId)).toBe(false);
    },
  );
});

describe("DefaultMediaRecoveryArtifactVerifier", () => {
  test("fully decodes exact PNG bytes and compares dimensions and alpha", async () => {
    const png = new PNG({ height: 1, width: 1 });
    png.data = Buffer.from([255, 0, 0, 255]);
    const pngBytes = PNG.sync.write(png);
    const record = artifact({
      path: "media/committed.png",
      sha256: createHash("sha256").update(pngBytes).digest("hex"),
      size: pngBytes.byteLength,
    });
    const valid = imageCheckpoint(record);
    if (valid.summary.kind !== "image") throw new Error("Expected image checkpoint");
    const wrongDimensions = mediaArtifactCheckpointSchema.parse({
      ...valid,
      summary: {
        ...valid.summary,
        image: { ...valid.summary.image, width: 2 },
      },
    });
    const verifier = new DefaultMediaRecoveryArtifactVerifier({
      mediaProbe: {
        async probe() {
          throw new Error("media probe must not run for images");
        },
      },
    });

    await expect(verifier.verify(valid, pngBytes)).resolves.toBe(true);
    await expect(verifier.verify(wrongDimensions, pngBytes)).resolves.toBe(false);
  });

  test("compares the normalized probe produced from exact audio or video bytes", async () => {
    const record = artifact({ kind: "audio" });
    const expectedProbe = {
      format: { duration: 1, format_name: "mp3" },
      streams: [{
        channels: 2,
        codec_name: "mp3",
        codec_type: "audio" as const,
        sample_rate: 44_100,
      }],
    };
    const mediaCheckpoint = mediaArtifactCheckpointSchema.parse({
      artifact: record,
      schema_version: 1,
      summary: {
        artifact_sha256: record.sha256,
        kind: "audio",
        probe: expectedProbe,
      },
    });
    const exact = new DefaultMediaRecoveryArtifactVerifier({
      mediaProbe: { async probe() { return expectedProbe; } },
    });
    const mismatch = new DefaultMediaRecoveryArtifactVerifier({
      mediaProbe: {
        async probe() {
          return { ...expectedProbe, format: { ...expectedProbe.format, duration: 2 } };
        },
      },
    });

    await expect(exact.verify(mediaCheckpoint, bytes)).resolves.toBe(true);
    await expect(mismatch.verify(mediaCheckpoint, bytes)).resolves.toBe(false);
  });
});

describe("FfmpegMediaRecoveryProbe", () => {
  test("materializes exact bytes in an owned workspace and removes it after probing", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-recovery-probe-"));
    const utilityRoot = join(temporaryRoot, "media");
    await mkdir(utilityRoot, { mode: 0o700 });
    let observedBytes: Uint8Array | undefined;
    let observedWorkspace: string | undefined;
    try {
      const probe = new FfmpegMediaRecoveryProbe({
        createSupervisor(_runtime, workspaceRoot) {
          observedWorkspace = workspaceRoot;
          return {
            async run(request) {
              observedBytes = await readFile(request.argv.at(-1)!);
              expect(request.candidateRoot?.startsWith(workspaceRoot)).toBe(true);
              return {
                exitCode: 0,
                ok: true,
                stderr: "",
                stdout: JSON.stringify({
                  format: { duration: "1.000", format_name: "mp3" },
                  streams: [{
                    channels: 2,
                    codec_name: "mp3",
                    codec_type: "audio",
                    index: 0,
                    sample_rate: "44100",
                  }],
                }),
              };
            },
          };
        },
        async resolveRuntime() {
          return {} as never;
        },
        utilityRoot,
      });

      await expect(probe.probe(bytes, { task_id: taskId })).resolves.toEqual({
        format: { duration: 1, format_name: "mp3" },
        streams: [{
          channels: 2,
          codec_name: "mp3",
          codec_type: "audio",
          sample_rate: 44_100,
        }],
      });
      expect([...observedBytes!]).toEqual([...bytes]);
      expect(observedWorkspace).toMatch(/media-task-/u);
      await expect(readdir(utilityRoot)).resolves.toEqual([]);
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });
});
