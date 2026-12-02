import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { PNG } from "pngjs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createStandardInput } from "@onepix/application";
import {
  artifactRefSchema,
  pipelineRequestSchema,
  templateBundleRefSchema,
  type TaskId,
} from "@onepix/domain";
import {
  normalizeProbe,
  type NormalizedProbe,
} from "@onepix/media";
import {
  FfmpegRuntimeResolver,
  type VerifiedFfmpegRuntime,
} from "@onepix/media/node";
import { standardOutputSchema } from "@onepix/pipelines";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters";
import { createStandardRealMediaOwnerFixture, joinStandardMediaChild, joinStandardMediaInitialization, type StandardRealMediaOwnerFixture } from "../support/standard-real-media-owner-fixture.js";
import type {
  ProviderRegistryLease,
  TextGenerationPort,
  WorkflowDescriptor,
  WorkflowExecutionPort,
} from "@onepix/model-ports";
import { workflowSubmitRequestSchema } from "@onepix/model-ports";
import {
  FsArtifactStore,
} from "@onepix/persistence";
import {
  ImmutableTemplateCatalog,
} from "@onepix/resources/node";

import {
  createUtilityStandardServices,
} from "../../apps/desktop/src/utility/standard/services.js";

const repositoryRoot = new URL("../..", import.meta.url).pathname;
const resourcesRoot = join(repositoryRoot, "resources");
const fixtureRoot = join(repositoryRoot, "tests", "fixtures", "media");
const roots: string[] = [];
const require = createRequire(import.meta.url);
const http = require("node:http") as typeof import("node:http");
const https = require("node:https") as typeof import("node:https");
const net = require("node:net") as typeof import("node:net");
const tls = require("node:tls") as typeof import("node:tls");
const execFileAsync = promisify(execFile);
const runningHubTaskId = "task_00000000000000000000000004";
const fixtureProfileId = "provider_profile_00000000000000000000000000";
const fixtureSelection = Object.freeze({
  model_id: "fixture",
  profile_id: fixtureProfileId,
  provider_id: "deterministic",
});
// Actual runtime verification, encoding/probes and native resource readiness run in sequence.
const initializationDeadlineMs = 60_000;
const initializationDrainMs = 20_000;

describe("Standard real-media Utility integration", () => {
  let artifactStore: FsArtifactStore;
  let assembly: ReturnType<typeof createUtilityStandardServices>;
  let bgmBytes: Uint8Array;
  let fixtureVideoBytes: Uint8Array;
  let fixtureVideoProbe: NormalizedProbe;
  let runtime: VerifiedFfmpegRuntime;
  let owned: StandardRealMediaOwnerFixture;
  let preserveFailureRoots = false;
  let initializationComplete = false;
  let initialization: Promise<void> | undefined;
  const initializationController = new AbortController();
  let runningHubInFlight = 0;
  let runningHubPeakInFlight = 0;
  let releaseRunningHubOverlap!: () => void;
  const runningHubOverlap = new Promise<void>((resolve) => {
    releaseRunningHubOverlap = resolve;
  });
  const externalIoAttempts: string[] = [];
  const networkSpies: Array<{ mockRestore(): void }> = [];
  const collections: Array<{ frame: number; external: string; signal: AbortSignal }> = [];
  const completedCollections: number[] = [];
  let frameOneComplete!: () => void;
  const frameOneCompleted = new Promise<void>(resolve => { frameOneComplete = resolve; });
  const clock = { now: () => new Date("2026-07-26T00:00:00.000Z") };

  beforeAll(() => {
    const startedAt = performance.now();
    const phase = (name: "ffmpeg_verified" | "source_probed" | "composition_encoded"
      | "composition_probed" | "owner_initializing" | "owner_ready" | "failed") => console.info("standard-real-media-initialization-phase", JSON.stringify({
      phase: name, elapsed_ms: Math.round(performance.now() - startedAt), cancelled: initializationController.signal.aborted,
    }));
    const deadline = setTimeout(() => initializationController.abort(Error("Standard media initialization deadline exceeded")), initializationDeadlineMs);
    initialization = (async () => {
    const signal = initializationController.signal;
    signal.throwIfAborted();
    const denyExternalIo = (boundary: string) => () => {
      externalIoAttempts.push(boundary);
      throw new TypeError(`External I/O is denied: ${boundary}`);
    };
    vi.stubGlobal("fetch", denyExternalIo("fetch"));
    networkSpies.push(
      vi.spyOn(http, "request").mockImplementation(
        denyExternalIo("http.request") as typeof http.request,
      ),
      vi.spyOn(http, "get").mockImplementation(
        denyExternalIo("http.get") as typeof http.get,
      ),
      vi.spyOn(https, "request").mockImplementation(
        denyExternalIo("https.request") as typeof https.request,
      ),
      vi.spyOn(https, "get").mockImplementation(
        denyExternalIo("https.get") as typeof https.get,
      ),
      vi.spyOn(net, "connect").mockImplementation(
        denyExternalIo("net.connect") as typeof net.connect,
      ),
      vi.spyOn(net, "createConnection").mockImplementation(
        denyExternalIo("net.createConnection") as typeof net.createConnection,
      ),
      vi.spyOn(tls, "connect").mockImplementation(
        denyExternalIo("tls.connect") as typeof tls.connect,
      ),
    );
    runtime = await new FfmpegRuntimeResolver().resolve({
      isPackaged: false,
      repositoryRoot,
    }).catch((cause: unknown) => {
      throw new Error(
        "Standard real-media integration requires verified FFmpeg",
        { cause },
      );
    });
    phase("ffmpeg_verified");
    signal.throwIfAborted();
    const root = await mkdtemp(join(tmpdir(), "onepix-standard-integration-"));
    roots.push(root);
    signal.throwIfAborted();
    const fixtureVideoPath = join(fixtureRoot, "square-input.mp4");
    fixtureVideoBytes = new Uint8Array(await readFile(fixtureVideoPath, { signal }));
    signal.throwIfAborted();
    fixtureVideoProbe = await probeFixture(fixtureVideoPath, runtime, signal);
    phase("source_probed");
    signal.throwIfAborted();
    bgmBytes = new Uint8Array(await readFile(join(fixtureRoot, "bgm.wav"), { signal }));
    signal.throwIfAborted();
    // Full composition selects 150 frames per shot; keep the original short source for lease/probe cases.
    const compositionFixturePath = join(root, "square-composition-5s.mp4");
    const compositionFixtureSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    const encoding = execFileAsync(runtime.ffmpegPath, [
      "-hide_banner", "-loglevel", "error", "-nostdin",
      "-f", "lavfi", "-i", "color=c=0x335577:s=360x360:r=30:d=5",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=5",
      "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30",
      "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
      "-metadata", "creation_time=1970-01-01T00:00:00Z", "-movflags", "+faststart",
      "-n", compositionFixturePath,
    ], { encoding: "utf8", maxBuffer: 1024 * 1024, shell: false,
      timeout: 15_000, signal: compositionFixtureSignal });
    await joinStandardMediaChild(encoding, encoding.child);
    phase("composition_encoded");
    signal.throwIfAborted();
    const compositionFixtureProbe = await probeFixture(compositionFixturePath, runtime, compositionFixtureSignal);
    phase("composition_probed");
    signal.throwIfAborted();
    const compositionVideo = compositionFixtureProbe.streams.find(stream => stream.codec_type === "video");
    const compositionAudio = compositionFixtureProbe.streams.find(stream => stream.codec_type === "audio");
    if (compositionFixtureProbe.format.duration < 5 || compositionVideo?.codec_type !== "video"
      || compositionVideo.width !== 360 || compositionVideo.height !== 360
      || compositionVideo.r_frame_rate !== "30/1" || compositionVideo.codec_name !== "h264"
      || compositionVideo.pixel_format !== "yuv420p" || compositionAudio?.codec_type !== "audio"
      || compositionAudio.codec_name !== "aac" || compositionAudio.sample_rate !== 48000) {
      throw new Error("Composition fixture requires a real five-second square H264/AAC source");
    }
    const compositionFixtureBytes = new Uint8Array(await readFile(compositionFixturePath, { signal: compositionFixtureSignal }));
    signal.throwIfAborted();
    phase("owner_initializing");
    owned = await createStandardRealMediaOwnerFixture({ home: root, repositoryRoot, resourcesRoot,
      initializationSignal: signal,
      clock, runtime, fixtureVideoBytes: compositionFixtureBytes,
      fixtureVideoDurationSeconds: compositionFixtureProbe.format.duration,
      localSnapshot: createProviderConfigSnapshot({ schema_version: 6, revision: 1,
        agent_defaults: {}, defaults: {}, profiles: [] }),
      async collect(request, signal, original) {
        if (request.request.task_id !== runningHubTaskId) return original();
        const frame = Number(request.request.parameters.frame_index);
        expect(request.request.selection.provider_id).toBe("runninghub");
        expect(request.request.selection.workflow_id).toBe("workflow.image.runninghub");
        collections.push({ frame, external: request.external_task_ref, signal });
        runningHubInFlight += 1;
        runningHubPeakInFlight = Math.max(runningHubPeakInFlight, runningHubInFlight);
        if (runningHubInFlight === 2) releaseRunningHubOverlap();
        const observerDeadline = performance.now() + 5_000;
        const wait = (barrier: Promise<void>) => new Promise<void>((resolve, reject) => {
          const abort = () => finish(signal.reason);
          const timeout = setTimeout(() => finish(Error("RunningHub concurrency did not overlap")), Math.max(0, observerDeadline - performance.now()));
          const finish = (error?: unknown) => {
            clearTimeout(timeout); signal.removeEventListener("abort", abort);
            error ? reject(error) : resolve();
          };
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
          void barrier.then(() => finish(), finish);
        });
        try {
          await wait(runningHubOverlap);
          if (frame === 0) await wait(frameOneCompleted);
          const result = await original(); completedCollections.push(frame);
          if (frame === 1) frameOneComplete();
          return result;
        } finally { if (frame === 1) frameOneComplete(); runningHubInFlight -= 1; }
      },
    });
    phase("owner_ready");
    artifactStore = owned.artifactStore; assembly = owned.assembly;
    initializationComplete = !signal.aborted;
    })().catch(error => { phase("failed"); throw error; }).finally(() => clearTimeout(deadline));
    return initialization;
  }, initializationDeadlineMs + initializationDrainMs);

  // Vitest 4 marks the callback failure before invoking afterEach (see sealed references).
  afterEach(({ task }) => {
    if (task.result?.state === "fail") {
      preserveFailureRoots = true;
      owned?.noteCaseFailure();
    }
  });

  afterAll(async () => {
    initializationController.abort(Error("Standard media initialization stopped"));
    releaseRunningHubOverlap(); frameOneComplete();
    await joinStandardMediaInitialization(initialization, async () => { await owned?.close(); }, () => {
      vi.unstubAllGlobals();
      for (const spy of networkSpies.splice(0)) spy.mockRestore();
    });
    if (initializationComplete && !preserveFailureRoots && !owned?.retainFailureRoot) {
      await Promise.all(roots.splice(0).map((root) =>
        rm(root, { force: true, recursive: true })
      ));
    }
  }, initializationDeadlineMs + initializationDrainMs);

  it("requires verified FFmpeg and a genuinely square video source", () => {
    expect(runtime.metadata.capabilities.ffprobeJson).toBe(true);
    const video = fixtureVideoProbe.streams.find(
      ({ codec_type }) => codec_type === "video",
    );
    if (video?.codec_type !== "video") {
      throw new TypeError("Square fixture video stream is unavailable");
    }
    expect(video).toMatchObject({
      codec_name: "h264",
      height: 360,
      r_frame_rate: "30/1",
      width: 360,
    });
    expect(video.width).toBe(video.height);
  });

  const scenarios = [
    {
      bgm: undefined,
      id: "static portrait + one segment + no BGM",
      index: 1,
      templateId: "onepix.1080x1920.static-default",
      text: "One static segment.",
    },
    {
      bgm: { mode: "loop" as const },
      id: "image landscape + two segments + loop BGM",
      index: 2,
      templateId: "onepix.1920x1080.image-book",
      text: "First image segment.\n\nSecond image segment.",
    },
    {
      bgm: { mode: "truncate" as const },
      id: "video square + two segments + truncate BGM",
      index: 3,
      templateId: "onepix.1080x1920.video-default",
      text: "First video segment.\n\nSecond video segment.",
    },
    {
      concurrency: 2,
      id: "simulated RunningHub image + concurrency 2 + stable order",
      index: 4,
      templateId: "onepix.1080x1080.image-minimal-framed",
      text: "First workflow segment.\n\nSecond workflow segment.",
      visual: {
        model_id: "fixture",
        profile_id: fixtureProfileId,
        provider_id: "runninghub",
        workflow_id: "workflow.image.runninghub",
      },
    },
  ] as const;

  it.each(scenarios)("$id", async (scenario) => {
    const taskId =
      `task_${scenario.index.toString(36).padStart(26, "0")}` as TaskId;
    const entries = await new ImmutableTemplateCatalog(resourcesRoot).list();
    const entry = entries.find(({ id }) => id === scenario.templateId);
    if (entry === undefined) throw new Error("Scenario template is unavailable");
    const bgmPolicy = "bgm" in scenario ? scenario.bgm : undefined;
    const music = bgmPolicy ? await owned.importMedia(taskId, join(fixtureRoot, "bgm.wav"), "audio/wav") : undefined;
    if (bgmPolicy && !music) throw Error("Original BGM resource is unavailable");
    const frameCount = scenario.text.includes("\n\n") ? 2 : 1;
    const dimensions = scenario.index === 1 ? { width: 1080, height: 1920 }
      : scenario.index === 2 ? { width: 1920, height: 1080 } : { width: 1080, height: 1080 };
    const draft = {
      authoring: { schema_version: 1 as const, narration: true,
        visual_kind: scenario.index === 1 ? "graphic" as const : scenario.index === 3 ? "video" as const : "image" as const,
        output: { schema_version: 1 as const, ...dimensions, fps: { numerator: 30, denominator: 1 },
          duration_frames: frameCount * 150, duration_tolerance_frames: 0 },
      },
      ...(bgmPolicy
        ? {
            bgm: {
              mode: bgmPolicy.mode,
              music: music!,
              volume: 0.2,
            },
          }
        : {}),
      execution: {
        runninghub_concurrency: "concurrency" in scenario
          ? scenario.concurrency
          : 1,
      },
      mode: "fixed" as const,
      schema_version: 2 as const,
      speech: {
        mode: "direct" as const,
        selection: fixtureSelection,
      },
      template: {
        digest: entry.digest,
        id: entry.id,
        version: entry.version,
      },
      text: scenario.text,
      text_selection: fixtureSelection,
      visual: "visual" in scenario
        ? scenario.visual
        : scenario.templateId.includes(".static-")
          ? { mode: "none" as const }
          : fixtureSelection,
    };
    const input = createStandardInput(draft, {
      defaultTemplate: templateBundleRefSchema.parse({
        digest: entry.digest,
        id: entry.id,
        version: entry.version,
      }),
    });
    const result = await owned.execution.start(taskId, pipelineRequestSchema.parse({
      schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input,
    }));

    if (result.status !== "completed") throw Error("Expected completed pipeline");
    expect(result.output).toMatchObject({
      frame_count: scenario.text.includes("\n\n") ? 2 : 1,
      pipeline: { id: "standard", version: "1.0.0" },
      task_id: taskId,
    });
    const output = standardOutputSchema.parse(result.output);
    const publication = await owned.assertPublication(taskId, output);
    expect(publication.owner.document.brief.output).toEqual(draft.authoring.output);
    expect(output.final_video.task_id).toBe(taskId);
    expect(output.inventory.every((item) =>
      item.artifact.task_id === taskId
    )).toBe(true);
    expect(output.inventory.filter(({ operation }) => operation === "visual" || operation === "composed")
      .map(({ frame_index }) => frame_index)).toEqual(
        scenario.text.includes("\n\n") ? [0, 1] : [0],
      );
    if ("concurrency" in scenario) {
      expect(runningHubPeakInFlight).toBe(2); expect(runningHubInFlight).toBe(0);
      expect(collections.map(({ frame }) => frame).sort()).toEqual([0, 1]);
      expect(new Set(collections.map(({ external }) => external)).size).toBe(2);
      expect(collections.every(({ signal }) => !signal.aborted)).toBe(true);
      expect(completedCollections).toEqual([1, 0]);
      expect(output.inventory.filter(({ operation }) => operation === "visual")
        .map(({ frame_index }) => frame_index)).toEqual([0, 1]);
    }
    expect(output.inventory.filter(item => item.operation === "final")).toHaveLength(1);
    expect(publication.owner.document.timeline.clips.map(clip => clip.shot_id))
      .toEqual(publication.owner.document.shots.map(shot => shot.id));
    if (bgmPolicy) {
      if (!music) throw Error("Original BGM resource is unavailable");
      const source = await owned.resources.resolve(music);
      expect(source.reference.digest).toBe(createHash("sha256").update(bgmBytes).digest("hex"));
      expect(output.inventory.find(item => item.operation === "music")?.source_receipt).toBeDefined();
      const track = publication.owner.document.audio_tracks.find(track => track.role === "music");
      const item = output.inventory.find(row => row.operation === "music");
      expect(track?.locked).toBe(true);
      expect(track?.clips.every(clip => clip.gain === 0.2 && clip.source_in_frame === 0)).toBe(true);
      if (!track || !item?.probe) throw Error("Original music track/probe is unavailable");
      const sourceFrames = Math.floor(item.probe.format.duration * 30);
      const coveredFrames = track.clips.reduce((sum, clip) => sum + clip.duration_frames, 0);
      expect(track.clips[0]?.start_frame).toBe(0);
      expect(track.clips.every((clip, index) => index === 0 || clip.start_frame === track.clips[index - 1]!.start_frame + track.clips[index - 1]!.duration_frames)).toBe(true);
      expect(coveredFrames).toBe(bgmPolicy.mode === "loop" ? frameCount * 150 : Math.min(sourceFrames, frameCount * 150));
      if (bgmPolicy.mode === "truncate") expect(track.clips).toHaveLength(1);
      expect(publication.context.input.bgm.mode).toBe(bgmPolicy.mode);
    } else {
      expect(output.inventory.filter(item => item.operation === "music")).toEqual([]);
      expect(publication.owner.document.audio_tracks.filter(track => track.role === "music")).toEqual([]);
    }
    expect(output.media_summary.streams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          codec_name: "h264",
          codec_type: "video",
          r_frame_rate: "30/1",
        }),
        expect.objectContaining({
          codec_name: "aac",
          codec_type: "audio",
        }),
      ]),
    );

    // Opt-in expected failure: only reached after every original publication assertion above.
    if (process.env.ONEPIX_STANDARD_POST_PUBLICATION_RETENTION === "portrait-v1" && scenario.index === 1) {
      const { constants } = await import("node:fs");
      const { lstat, open, writeFile } = await import("node:fs/promises");
      const { canonicalCreationValue } = await import("@onepix/application");
      const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
      const rootIdentity = await lstat(owned.layout.root);
      if (!rootIdentity.isDirectory() || rootIdentity.isSymbolicLink()) throw Error("retention_root_invalid");
      const partsOf = (path: string) => {
        const parts = path.split("/");
        if (path.length > 1024 || path.includes("\\") || /[\u0000-\u001f\u007f]/u.test(path)
          || parts.length > 16 || parts.some(part => part === "" || part === "." || part === "..")) {
          throw Error("retention_relative_path_invalid");
        }
        return parts;
      };
      let attestedBytes = 0;
      const readRetained = async (path: string, maximum: number, capture = false) => {
        const parts = partsOf(path);
        const directories = [{ path: owned.layout.root, identity: rootIdentity }];
        let directory = owned.layout.root;
        for (const part of parts.slice(0, -1)) {
          directory = join(directory, part);
          const identity = await lstat(directory);
          if (!identity.isDirectory() || identity.isSymbolicLink()) throw Error("retention_parent_invalid");
          directories.push({ path: directory, identity });
        }
        const fullPath = join(owned.layout.root, ...parts), before = await lstat(fullPath);
        if (!before.isFile() || before.isSymbolicLink() || !Number.isSafeInteger(before.size)
          || before.size < 0 || before.size > maximum || attestedBytes + before.size > 128 * 1024 * 1024) {
          throw Error("retention_file_bound_invalid");
        }
        const handle = await open(fullPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const held = await handle.stat();
          if (!held.isFile() || held.dev !== before.dev || held.ino !== before.ino || held.size !== before.size) {
            throw Error("retention_file_changed");
          }
          const hash = createHash("sha256"), chunk = Buffer.alloc(64 * 1024), chunks: Buffer[] = [];
          let total = 0;
          for (;;) {
            const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, before.size - total + 1), null);
            if (bytesRead === 0) break;
            total += bytesRead;
            if (total > before.size) throw Error("retention_file_grew");
            hash.update(chunk.subarray(0, bytesRead));
            if (capture) chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
          }
          const after = await handle.stat(), named = await lstat(fullPath);
          if (total !== before.size || !named.isFile() || named.isSymbolicLink()
            || named.dev !== held.dev || named.ino !== held.ino || named.size !== held.size
            || after.size !== held.size || after.mtimeMs !== held.mtimeMs || after.ctimeMs !== held.ctimeMs) {
            throw Error("retention_file_changed");
          }
          for (const original of directories) {
            const current = await lstat(original.path);
            if (!current.isDirectory() || current.isSymbolicLink()
              || current.dev !== original.identity.dev || current.ino !== original.identity.ino) {
              throw Error("retention_parent_changed");
            }
          }
          attestedBytes += total;
          return { file: { path, size_bytes: total, sha256: hash.digest("hex") },
            bytes: capture ? Buffer.concat(chunks) : undefined };
        } finally { await handle.close(); }
      };
      const originalRequest = pipelineRequestSchema.parse({
        schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input,
      });
      expect(digest(originalRequest) === publication.owner.request_digest, "retention_original_request").toBe(true);
      const ownerKey = publication.owner.id;
      const recordPath = (key: string) => `data/agent/pipeline-run-compositions-v1/r${createHash("sha256").update(key).digest("hex").slice(0, 58)}.json`;
      const ownerFile = await readRetained(recordPath(ownerKey), 1024 * 1024, true);
      const expectedOwnerBytes = Buffer.from(`${canonicalCreationValue({ schema_version: 1,
        record: publication.owner, digest: digest(publication.owner) })}\n`);
      expect(ownerFile.bytes?.equals(expectedOwnerBytes) === true, "retention_persisted_original_owner").toBe(true);
      const publicationFile = await readRetained(recordPath(`publication:${ownerKey}`), 1024 * 1024);
      const metadata = await owned.taskStore.loadMetadata(taskId);
      if (!metadata || metadata.status !== "completed" || metadata.task_id !== taskId) throw Error("retention_metadata_missing");
      const resultMetadata = metadata.result;
      if (!resultMetadata || typeof resultMetadata !== "object" || Array.isArray(resultMetadata)) throw Error("retention_metadata_result_invalid");
      expect(digest(metadata.input) === digest(input), "retention_metadata_input").toBe(true);
      expect(digest(resultMetadata.media_summary) === digest(publication.probe), "retention_persisted_probe").toBe(true);
      expect(digest(resultMetadata.final_video) === digest(output.final_video), "retention_metadata_final_video").toBe(true);
      const metadataFile = await readRetained(`data/tasks/${taskId}/metadata.json`, 1024 * 1024, true);
      expect(metadataFile.bytes?.equals(Buffer.from(`${JSON.stringify(metadata, undefined, 2)}\n`)) === true,
        "retention_metadata_exact_bytes").toBe(true);
      if (output.inventory.length === 0 || output.inventory.length > 64) throw Error("retention_inventory_bound_invalid");
      const inventory: Array<{ operation: string; path: string; artifact_id: string; size_bytes: number; sha256: string }> = [];
      for (const item of output.inventory) {
        partsOf(item.path);
        if (item.artifact.task_id !== taskId || !Number.isSafeInteger(item.size_bytes) || item.size_bytes < 0) {
          throw Error("retention_inventory_identity_invalid");
        }
        const captured = await readRetained(`data/tasks/${taskId}/${item.path}`, item.size_bytes);
        expect(captured.file.size_bytes === item.size_bytes && captured.file.sha256 === item.artifact.digest,
          "retention_inventory_exact_bytes").toBe(true);
        inventory.push({ operation: item.operation, path: item.path, artifact_id: item.artifact.id,
          size_bytes: captured.file.size_bytes, sha256: captured.file.sha256 });
      }
      const final = inventory.find(item => item.operation === "final");
      if (!final || final.size_bytes === 0 || !final.path.endsWith(".mp4")
        || !inventory.some(item => item.operation === "speech")
        || !inventory.some(item => item.operation === "composed")) throw Error("retention_publication_inventory_incomplete");
      const expectationName = "standard-post-publication-retention-v1.json";
      const expectation = Buffer.from(`${JSON.stringify({ schema_version: 1, task_id: taskId,
        kind: "standard-portrait-post-publication-assertion", owner_id: ownerKey,
        execution_id: publication.owner.execution_id, request_sha256: publication.owner.request_digest,
        owner_sha256: digest(publication.owner), checkpoint_sha256: publication.owner.checkpoint_digest,
        normalized_probe_sha256: digest(publication.probe), final_artifact_id: output.final_video.id,
        final_mp4: final, inventory, records: { owner: ownerFile.file,
          publication: publicationFile.file, metadata: metadataFile.file } })}\n`);
      if (expectation.byteLength > 16 * 1024) throw Error("retention_expectation_bound_invalid");
      await writeFile(join(owned.layout.root, expectationName), expectation, { flag: "wx", mode: 0o600 });
      const marker = JSON.stringify({ schema_version: 1, event: "standard-post-publication-retention-ready",
        task_id: taskId, expectation: expectationName, bytes: expectation.byteLength,
        sha256: createHash("sha256").update(expectation).digest("hex") });
      if (Buffer.byteLength(`standard-post-publication-retention ${marker}\n`) > 2 * 1024) throw Error("retention_marker_bound_invalid");
      console.info("standard-post-publication-retention", marker);
      expect("publication-completed", "STANDARD_POST_PUBLICATION_RETENTION_SENTINEL").toBe("intentional-assertion-failure");
    }
  }, 120_000);

  it("denies every external network boundary and retains actual scoped Node renders", () => {
    expect(owned.renderRequests.length).toBeGreaterThan(0);
    expect(owned.renderRequests.every(request => request.purpose === "frame" && request.measured && /^[a-f0-9]{64}$/u.test(request.png_sha256))).toBe(true);
    expect(externalIoAttempts).toEqual([]);
  });

  it("publishes a lease-resolved workflow artifact without provider-specific Standard branching", async () => {
    const taskId = "task_00000000000000000000000005" as TaskId;
    const profileId = "provider_profile_01j00000000000000000000005";
    const bytes = Uint8Array.from(PNG.sync.write(new PNG({ height: 2, width: 2 })));
    const workflow: WorkflowDescriptor = {
      adapter: { id: "comfyui", version: "1.0.0" },
      capabilities: ["image"],
      digest: "e".repeat(64),
      display_name: "ComfyUI image",
      model_id: "workflow-runtime",
      parameter_schema: { type: "object" },
      provider_id: "comfyui.local",
      supports_cancel: true,
      version: "1.0.0",
      workflow_id: "image-comfyui",
    };
    const artifact = artifactRefSchema.parse({
      digest: createHash("sha256").update(bytes).digest("hex"),
      id: "art_00000000000000000000000005",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const workflowPort: WorkflowExecutionPort = {
      async cancel() {},
      async collect(request) {
        await artifactStore.put({
          bytes,
          kind: "image",
          path: "workflow/image-comfyui.png",
          task_id: taskId,
        });
        return {
          adapter: workflow.adapter,
          artifacts: [artifact],
          diagnostics: [],
          external_task_ref: request.external_task_ref,
          task_id: request.task_id,
        };
      },
      async submit() {
        return {
          adapter: workflow.adapter,
          external_task_ref: "prompt_05",
          schema_version: 1,
          submitted_at: "2026-07-26T00:00:00.000Z",
        };
      },
    };
    const text: TextGenerationPort = {
      async generate() {
        throw new Error("Text generation is not used by this workflow publication test");
      },
    };
    const lease = {
      catalog: [],
      defaults: { text: { model_id: "text", profile_id: profileId, provider_id: "text" } },
      release() {},
      resolveImage() { throw new Error("unused"); },
      resolveSpeech() { throw new Error("unused"); },
      resolveTranscription() { throw new Error("unused"); },
      resolveText: () => text,
      videoInputRoles() { throw new Error("unused"); },
      resolveVideo() { throw new Error("unused"); },
      resolveVision() { throw new Error("unused"); },
      resolveWorkflow: () => workflowPort,
      retain() { return this; },
      snapshot: {
        defaults: {},
        profiles: [],
        revision: 1,
        agent_defaults: {},
        schema_version: 6,
        snapshot_id: `provider_snapshot_${"f".repeat(64)}`,
      },
      snapshot_id: `provider_snapshot_${"f".repeat(64)}`,
      workflow_catalog: [{ alias: "local-comfyui", profile_id: profileId, workflow }],
    } satisfies ProviderRegistryLease;
    const task = assembly.taskServices.create(lease);
    const request = workflowSubmitRequestSchema.parse({
      artifacts: [],
      correlation_id: "correlation_00000000000000000000000005",
      parameters: { operation: "image" },
      resources: [],
      selection: {
        model_id: "workflow-runtime",
        profile_id: profileId,
        provider_id: "comfyui.local",
        workflow_id: "image-comfyui",
      },
      task_id: taskId,
    });

    const submission = await task.services.assets.submitWorkflow(
      request,
      new AbortController().signal,
    );
    await expect(task.services.assets.collectWorkflow({
      external_task_ref: submission.external_task_ref,
      request,
    }, new AbortController().signal)).resolves.toMatchObject({
      artifact,
      path: "workflow/image-comfyui.png",
      size: bytes.byteLength,
    });
  });

  it("publishes a fresh task-owned lease-resolved MP4 with its exact probe", async () => {
    const taskId = "task_00000000000000000000000006" as TaskId;
    const profileId = "provider_profile_01j00000000000000000000006";
    const digest = createHash("sha256").update(fixtureVideoBytes).digest("hex");
    const workflow: WorkflowDescriptor = {
      adapter: { id: "runninghub", version: "1.0.0" },
      capabilities: ["video"],
      digest: "c".repeat(64),
      display_name: "Lease video workflow",
      model_id: "workflow-runtime",
      parameter_schema: { type: "object" },
      provider_id: "runninghub",
      supports_cancel: false,
      version: "1.0.0",
      workflow_id: "video-lease",
    };
    const artifact = artifactRefSchema.parse({
      digest,
      id: "art_00000000000000000000000006",
      kind: "video",
      schema_version: 1,
      task_id: taskId,
    });
    await artifactStore.put({
      bytes: fixtureVideoBytes,
      kind: "video",
      path: "workflow/stale-video.mp4",
      task_id: taskId,
    });
    const workflowPort: WorkflowExecutionPort = {
      async cancel() {},
      async collect(request) {
        await artifactStore.put({
          bytes: fixtureVideoBytes,
          kind: "video",
          path: "workflow/video-lease.mp4",
          task_id: taskId,
        });
        return {
          adapter: workflow.adapter,
          artifacts: [artifact],
          diagnostics: [],
          external_task_ref: request.external_task_ref,
          task_id: request.task_id,
        };
      },
      async submit() {
        return {
          adapter: workflow.adapter,
          external_task_ref: "video_prompt_06",
          schema_version: 1,
          submitted_at: "2026-07-26T00:00:00.000Z",
        };
      },
    };
    const text: TextGenerationPort = {
      async generate() {
        throw new Error("Text generation is not used by this workflow publication test");
      },
    };
    const lease = {
      catalog: [],
      defaults: { text: { model_id: "text", profile_id: profileId, provider_id: "text" } },
      release() {},
      resolveImage() { throw new Error("unused"); },
      resolveSpeech() { throw new Error("unused"); },
      resolveTranscription() { throw new Error("unused"); },
      resolveText: () => text,
      videoInputRoles() { throw new Error("unused"); },
      resolveVideo() { throw new Error("unused"); },
      resolveVision() { throw new Error("unused"); },
      resolveWorkflow(selection, workflowId) {
        expect(selection).toEqual({
          model_id: "workflow-runtime",
          profile_id: profileId,
          provider_id: "runninghub",
          workflow_id: "video-lease",
        });
        expect(workflowId).toBe("video-lease");
        return workflowPort;
      },
      retain() { return this; },
      snapshot: {
        defaults: {},
        profiles: [],
        revision: 1,
        agent_defaults: {},
        schema_version: 6,
        snapshot_id: `provider_snapshot_${"b".repeat(64)}`,
      },
      snapshot_id: `provider_snapshot_${"b".repeat(64)}`,
      workflow_catalog: [{ alias: "runninghub-video", profile_id: profileId, workflow }],
    } satisfies ProviderRegistryLease;
    const task = assembly.taskServices.create(lease);
    const request = workflowSubmitRequestSchema.parse({
      artifacts: [],
      correlation_id: "correlation_00000000000000000000000006",
      parameters: { operation: "video" },
      resources: [],
      selection: {
        model_id: "workflow-runtime",
        profile_id: profileId,
        provider_id: "runninghub",
        workflow_id: "video-lease",
      },
      task_id: taskId,
    });

    const submission = await task.services.assets.submitWorkflow(
      request,
      new AbortController().signal,
    );
    await expect(task.services.assets.collectWorkflow({
      external_task_ref: submission.external_task_ref,
      request,
    }, new AbortController().signal)).resolves.toEqual({
      artifact,
      path: "workflow/video-lease.mp4",
      probe: fixtureVideoProbe,
      size: fixtureVideoBytes.byteLength,
    });
  });
});

async function probeFixture(
  path: string,
  runtime: VerifiedFfmpegRuntime,
  signal?: AbortSignal,
): Promise<NormalizedProbe> {
  const original = execFileAsync(runtime.ffprobePath, [
    "-v",
    "error",
    "-show_entries",
    "format=duration,format_name:stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels",
    "-of",
    "json",
    path,
  ], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    shell: false,
    timeout: 15_000,
    ...(signal ? { signal } : {}),
  });
  const { stdout } = await joinStandardMediaChild(original, original.child);
  return normalizeProbe(JSON.parse(stdout));
}
