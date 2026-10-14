import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createStandardInput } from "@onepix/application";
import { storyboardSchema, templateBundleRefSchema, taskMetadataSchema } from "@onepix/domain";
import { FsArtifactStore, FsTaskStore } from "@onepix/persistence";

/** Write current task artifacts directly; fixture source bytes are never changed. */
export async function seedCurrentHistoryFixture(tasksRoot: string, sourceRoot: string): Promise<void> {
  const store = new FsTaskStore(tasksRoot);
  const original = JSON.parse(await readFile(join(sourceRoot, "metadata.json"), "utf8"));
  const taskId: string = original.task_id;
  const selection = { model_id: "fixture-model", provider_id: "fixture", profile_id: "provider_profile_01j00000000000000000000000" };
  const input = createStandardInput({
    schema_version: 2, mode: "generate", title: "Current fixture", text: "Current fixture narration",
    text_selection: selection, visual: { mode: "none" }, speech: { mode: "direct", selection },
  }, { defaultTemplate: templateBundleRefSchema.parse({ id: "onepix.1080x1920.image-default", version: "1.0.0", digest: "a".repeat(64) }) });
  await store.saveRun({ schema_version: 1, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", provider_invocation_scope: "direct", status: "completed", created_at: original.created_at, updated_at: original.completed_at });
  await store.saveMetadata(taskId, taskMetadataSchema.parse({ task_id: taskId, created_at: original.created_at, completed_at: original.completed_at, status: "completed", input }));
  await store.saveStoryboard(taskId, storyboardSchema.parse(JSON.parse(await readFile(join(sourceRoot, "storyboard.json"), "utf8"))));
  const artifacts = new FsArtifactStore(tasksRoot, { now: () => new Date("2026-10-13T00:00:00Z") });
  await artifacts.put({ task_id: taskId, kind: "video", path: "final.mp4", bytes: await readFile(join(sourceRoot, "final.mp4")) });
  for (const name of await readdir(join(sourceRoot, "frames"))) {
    await artifacts.put({ task_id: taskId, kind: "image", path: `frames/${name}`, bytes: await readFile(join(sourceRoot, "frames", name)) });
  }
}
