import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createStandardInput } from "@onepix/application";
import {
  artifactRefSchema,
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
import { PipelineRunner } from "@onepix/pipelines";
import type {
  ProviderRegistryLease,
  TextGenerationPort,
  WorkflowDescriptor,
  WorkflowExecutionPort,
} from "@onepix/model-ports";
import { workflowSubmitRequestSchema } from "@onepix/model-ports";
import {
  FsArtifactStore,
  FsCheckpointStore,
  FsTaskStore,
} from "@onepix/persistence";
import {
  ImmutableTemplateBundleLoader,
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

describe("Standard real-media Utility integration", () => {
  let artifactStore: FsArtifactStore;
  let checkpointStore: FsCheckpointStore;
  let taskStore: FsTaskStore;
  let assembly: ReturnType<typeof createUtilityStandardServices>;
  let bgmBytes: Uint8Array;
  let fixtureVideoBytes: Uint8Array;
  let fixtureVideoProbe: NormalizedProbe;
  let runtime: VerifiedFfmpegRuntime;
  let tasksRoot: string;
  let runningHubInFlight = 0;
  let runningHubPeakInFlight = 0;
  let releaseRunningHubOverlap!: () => void;
  const runningHubOverlap = new Promise<void>((resolve) => {
    releaseRunningHubOverlap = resolve;
  });
  const externalIoAttempts: string[] = [];
  const localRenderRequests: unknown[] = [];
  const networkSpies: Array<{ mockRestore(): void }> = [];
  const resourceRequests: string[] = [];
  const clock = { now: () => new Date("2026-07-26T00:00:00.000Z") };

  beforeAll(async () => {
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
    const root = await mkdtemp(join(tmpdir(), "onepix-standard-integration-"));
    roots.push(root);
    tasksRoot = join(root, "tasks");
    artifactStore = new FsArtifactStore(tasksRoot, clock);
    checkpointStore = new FsCheckpointStore(tasksRoot);
    taskStore = new FsTaskStore(tasksRoot);
    const bundleLoader = new ImmutableTemplateBundleLoader(resourcesRoot);
    const fixtureVideoPath = join(fixtureRoot, "square-input.mp4");
    fixtureVideoBytes = new Uint8Array(await readFile(fixtureVideoPath));
    fixtureVideoProbe = await probeFixture(fixtureVideoPath, runtime);
    bgmBytes = new Uint8Array(await readFile(join(fixtureRoot, "bgm.wav")));
    let sequence = 0;
    assembly = createUtilityStandardServices({
      artifactStore,
      bundleLoader,
      clock,
      fixtureCapabilities: true,
      fixtureVideoBytes,
      ids: {
        nextArtifactId: () =>
          `art_${(sequence++).toString(36).padStart(26, "0")}`,
        nextCorrelationId: () =>
          `correlation_${(sequence++).toString(36).padStart(26, "0")}`,
        nextExternalTaskRef: () =>
          `fixture.${(sequence++).toString(36).padStart(26, "0")}`,
        nextRenderRequestId: () =>
          `render_${(sequence++).toString(36).padStart(26, "0")}`,
      },
      renderBridge: {
        async render(payload) {
          const { request } = payload;
          const tracksConcurrency = request.task_id === runningHubTaskId;
          if (tracksConcurrency) {
            runningHubInFlight += 1;
            runningHubPeakInFlight = Math.max(
              runningHubPeakInFlight,
              runningHubInFlight,
            );
            if (runningHubInFlight === 2) releaseRunningHubOverlap();
          }
          try {
            if (tracksConcurrency) {
              await new Promise<void>((resolve, reject) => {
                const timeout = setTimeout(
                  () => reject(new Error("RunningHub concurrency did not overlap")),
                  5_000,
                );
                void runningHubOverlap.then(() => {
                  clearTimeout(timeout);
                  resolve();
                }, reject);
              });
            }
            const png = new PNG({
              height: request.expected_canvas.height,
              width: request.expected_canvas.width,
            });
            png.data.fill(0xff);
            const bytes = PNG.sync.write(png);
            const pngBytes = Uint8Array.from(bytes);
            localRenderRequests.push({
              purpose: request.purpose,
              task_id: request.task_id,
            });
            return {
              correlation_id: request.correlation_id,
              diagnostics: [],
              has_alpha: false,
              height: request.expected_canvas.height,
              png: pngBytes.buffer,
              png_sha256: await crypto.subtle.digest(
                "SHA-256",
                pngBytes,
              ).then((value) => Buffer.from(value).toString("hex")),
              render_duration_ms: 1,
              schema_version: 1,
              task_id: request.task_id,
              width: request.expected_canvas.width,
            };
          } finally {
            if (tracksConcurrency) runningHubInFlight -= 1;
          }
        },
      },
      resourceBytes: {
        async resolve(reference) {
          resourceRequests.push(reference.task_id);
          if (
            reference.digest !==
              createHash("sha256").update(bgmBytes).digest("hex")
          ) {
            return undefined;
          }
          return {
            bytes: new Uint8Array(bgmBytes),
            reference,
          };
        },
      },
      runtimeResolver: async () => runtime,
      taskStore,
      templateCatalog: new ImmutableTemplateCatalog(resourcesRoot),
      utilityRoot: join(root, "media"),
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    for (const spy of networkSpies.splice(0)) spy.mockRestore();
    await Promise.all(roots.splice(0).map((root) =>
      rm(root, { force: true, recursive: true })
    ));
  });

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
    const draft = {
      ...("bgm" in scenario && scenario.bgm !== undefined
        ? {
            bgm: {
              mode: scenario.bgm.mode,
              music: {
                digest: createHash("sha256").update(bgmBytes).digest("hex"),
                id: "res_000000000000000000000000bg",
                schema_version: 1 as const,
                task_id: taskId,
              },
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
    const runner = new PipelineRunner({
      checkpointStore,
      clock,
      pipelineEventSink: { async emit() {} },
      requestHasher: { async hash() { return "a".repeat(64); } },
      sleeper: { async sleep() {} },
      traceSink: { async emit() {} },
    });
    const result = await runner.run({
      definition: assembly.registry.get("standard", "1.0.0")!,
      input,
      services: assembly.services,
      signal: new AbortController().signal,
      taskId,
    });

    if (result.status !== "completed") throw Error("Expected completed pipeline");
    expect(result.output).toMatchObject({
      frame_count: scenario.text.includes("\n\n") ? 2 : 1,
      pipeline: { id: "standard", version: "1.0.0" },
      task_id: taskId,
    });
    const output = result.output as unknown as {
      final_video: { task_id: string };
      inventory: readonly {
        artifact: { task_id: string };
        frame_index: number | null;
        operation: string;
      }[];
      media_summary: {
        streams: readonly {
          codec_name: string;
          codec_type: string;
          r_frame_rate?: string;
        }[];
      };
    };
    expect(output.final_video.task_id).toBe(taskId);
    expect(output.inventory.every((item) =>
      item.artifact.task_id === taskId
    )).toBe(true);
    expect(output.inventory.filter(({ operation }) => operation === "segment")
      .map(({ frame_index }) => frame_index)).toEqual(
        scenario.text.includes("\n\n") ? [0, 1] : [0],
      );
    if ("concurrency" in scenario) {
      expect(output.inventory.filter(({ operation }) => operation === "visual")
        .map(({ frame_index }) => frame_index)).toEqual([0, 1]);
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
  }, 120_000);

  it("uses concurrency two and denies every external network boundary", () => {
    expect(runningHubPeakInFlight).toBe(2);
    expect(localRenderRequests.length).toBeGreaterThan(0);
    expect(localRenderRequests.every((request) =>
      (request as { purpose?: unknown }).purpose === "frame"
    )).toBe(true);
    expect(externalIoAttempts).toEqual([]);
    expect(resourceRequests.sort()).toEqual([
      "task_00000000000000000000000002",
      "task_00000000000000000000000003",
    ]);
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
): Promise<NormalizedProbe> {
  const { stdout } = await execFileAsync(runtime.ffprobePath, [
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
  });
  return normalizeProbe(JSON.parse(stdout));
}
