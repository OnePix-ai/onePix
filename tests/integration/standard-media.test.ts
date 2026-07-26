import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createStandardInput } from "@onepix/application";
import {
  templateBundleRefSchema,
  type TaskId,
} from "@onepix/domain";
import { FfmpegRuntimeResolver } from "@onepix/media/node";
import { PipelineRunner } from "@onepix/pipelines";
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

async function runtimeAvailable(): Promise<boolean> {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const root = join(
    repositoryRoot,
    ".cache",
    "ffmpeg",
    `${process.platform}-${process.arch}`,
  );
  try {
    await Promise.all([
      access(join(root, `ffmpeg${suffix}`)),
      access(join(root, `ffprobe${suffix}`)),
    ]);
    return true;
  } catch {
    return false;
  }
}

const hasRuntime = await runtimeAvailable();

describe.runIf(hasRuntime)("Standard real-media Utility integration", () => {
  let artifactStore: FsArtifactStore;
  let checkpointStore: FsCheckpointStore;
  let taskStore: FsTaskStore;
  let assembly: ReturnType<typeof createUtilityStandardServices>;
  let bgmBytes: Uint8Array;
  let tasksRoot: string;
  const externalRequests: unknown[] = [];
  const resourceRequests: string[] = [];
  const clock = { now: () => new Date("2026-07-26T00:00:00.000Z") };

  beforeAll(async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-standard-integration-"));
    roots.push(root);
    tasksRoot = join(root, "tasks");
    artifactStore = new FsArtifactStore(tasksRoot, clock);
    checkpointStore = new FsCheckpointStore(tasksRoot);
    taskStore = new FsTaskStore(tasksRoot);
    const bundleLoader = new ImmutableTemplateBundleLoader(resourcesRoot);
    const fixtureVideoBytes = await readFile(join(fixtureRoot, "input.mp4"));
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
          const png = new PNG({
            height: request.expected_canvas.height,
            width: request.expected_canvas.width,
          });
          png.data.fill(0xff);
          const bytes = PNG.sync.write(png);
          const pngBytes = Uint8Array.from(bytes);
          externalRequests.push({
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
      runtimeResolver: () => new FfmpegRuntimeResolver().resolve({
        isPackaged: false,
        repositoryRoot,
      }),
      speech: undefined,
      taskStore,
      templateCatalog: new ImmutableTemplateCatalog(resourcesRoot),
      utilityRoot: join(root, "media"),
    });
  });

  afterAll(async () => {
    await Promise.all(roots.splice(0).map((root) =>
      rm(root, { force: true, recursive: true })
    ));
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
      schema_version: 1 as const,
      template: {
        digest: entry.digest,
        id: entry.id,
        version: entry.version,
      },
      text: scenario.text,
      ...("visual" in scenario ? { visual: scenario.visual } : {}),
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

  it("uses only the local RenderWindow bridge fixture", () => {
    expect(externalRequests.length).toBeGreaterThan(0);
    expect(externalRequests.every((request) =>
      (request as { purpose?: unknown }).purpose === "frame"
    )).toBe(true);
    expect(resourceRequests.sort()).toEqual([
      "task_00000000000000000000000002",
      "task_00000000000000000000000003",
    ]);
  });
});
