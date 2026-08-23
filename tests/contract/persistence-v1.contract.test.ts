import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  EventJournalPort,
  TaskStore,
} from "@onepix/application";
import { storyboardConfigSchema, type TaskId } from "@onepix/domain";
import { afterEach, describe, expect, expectTypeOf, it } from "vitest";

import { FsEventStore, FsTaskStore, LegacyHistoryReader } from "@onepix/persistence";

const TASK_ID = "20250102_030405_abcd" as TaskId;
const FIXTURE_DIRECTORY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/compatibility/history/v1",
);

describe("persistence v1 contract", () => {
  const temporaryRoots: string[] = [];

  afterEach(async () => {
    await Promise.all(
      temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
    );
  });

  it("keeps TaskStore and EventJournalPort application-owned and implementation-free", async () => {
    expectTypeOf<FsTaskStore>().toMatchTypeOf<TaskStore>();
    expectTypeOf<FsEventStore>().toMatchTypeOf<EventJournalPort>();

    const applicationPorts = await readFile(
      resolve(dirname(fileURLToPath(import.meta.url)), "../../packages/application/src/ports.ts"),
      "utf8",
    );
    expect(applicationPorts).not.toMatch(/node:|node\/fs|@onepix\/persistence/u);
  });

  it("reads the frozen legacy-v1 fixture without mutating it", async () => {
    const tasksRoot = await mkdtemp(join(tmpdir(), "onepix-persistence-contract-"));
    temporaryRoots.push(tasksRoot);
    const taskDirectory = join(tasksRoot, TASK_ID);
    await mkdir(taskDirectory);
    const fixtureBefore = {
      metadata: await readFile(join(FIXTURE_DIRECTORY, "metadata.json"), "utf8"),
      storyboard: await readFile(join(FIXTURE_DIRECTORY, "storyboard.json"), "utf8"),
    };
    await copyFile(join(FIXTURE_DIRECTORY, "metadata.json"), join(taskDirectory, "metadata.json"));
    await copyFile(join(FIXTURE_DIRECTORY, "storyboard.json"), join(taskDirectory, "storyboard.json"));

    const store = new LegacyHistoryReader(tasksRoot);
    const loaded = await store.loadStoryboard(TASK_ID);

    expect(loaded?.config).toMatchObject({
      api_video_params: null,
      frame_template: "1080x1920/image_default.html",
      max_image_prompt_words: 60,
      max_narration_words: 20,
      media_height: 1920,
      media_width: 1080,
      media_workflow: "selfhost/image_flux.json",
      min_image_prompt_words: 30,
      min_narration_words: 5,
      ref_audio: null,
      template_params: null,
      tts_inference_mode: "local",
      tts_speed: null,
      tts_workflow: null,
      video_fps: 30,
      voice_id: null,
    });
    expect(loaded?.config).not.toHaveProperty("image_width");
    expect(loaded?.frames[0]?.image_prompt).toBeNull();
    expect(await readFile(join(FIXTURE_DIRECTORY, "metadata.json"), "utf8")).toBe(
      fixtureBefore.metadata,
    );
    expect(await readFile(join(FIXTURE_DIRECTORY, "storyboard.json"), "utf8")).toBe(
      fixtureBefore.storyboard,
    );
  });

  it("persists the current schema-versioned run envelope", async () => {
    const tasksRoot = await mkdtemp(join(tmpdir(), "onepix-persistence-run-"));
    temporaryRoots.push(tasksRoot);
    const store: TaskStore = new FsTaskStore(tasksRoot);
    const run = {
      created_at: "2026-07-13T12:00:00.000Z",
      pipeline_id: "fixture",
      pipeline_version: "1.0.0",
      provider_invocation_scope: "direct" as const,
      schema_version: 1 as const,
      status: "running" as const,
      task_id: TASK_ID,
      updated_at: "2026-07-13T12:00:00.000Z",
    };

    await store.saveRun(run);

    expect(JSON.parse(await readFile(join(tasksRoot, TASK_ID, "run.json"), "utf8"))).toEqual(
      expect.objectContaining({ schema_version: 1, status: "running" }),
    );
  });

  it("persists the exact schema-versioned configuration snapshot envelope", async () => {
    const tasksRoot = await mkdtemp(join(tmpdir(), "onepix-persistence-config-"));
    temporaryRoots.push(tasksRoot);
    const store: TaskStore = new FsTaskStore(tasksRoot);
    const config = storyboardConfigSchema.parse({
      api_video_params: { duration: 5 },
      media_height: 1920,
      media_width: 1080,
      task_id: TASK_ID,
    });

    await store.saveConfigSnapshot(TASK_ID, config);

    expect(
      JSON.parse(await readFile(join(tasksRoot, TASK_ID, "config.snapshot.json"), "utf8")),
    ).toEqual({
      config,
      schema_version: 1,
      task_id: TASK_ID,
    });
  });
});
