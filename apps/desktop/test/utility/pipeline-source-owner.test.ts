import { open, writeFile, rm, stat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createAssetBasedInput, createStandardInput } from "@onepix/application";
import { pipelineRequestSchema, templateBundleRefSchema, pipelineCheckpointSchema } from "@onepix/domain";
import { FsArtifactStore, FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, TaskResourceStore } from "@onepix/persistence";
import { harness, imageBytes, imagePlan, taskId } from "../../../../packages/media/test/composition-fixture.js";
import { compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import { DesktopPipelineSourceOwner } from "../../../../packages/node-engine/src/internal/utility/composition/pipeline-source-owner.js";
import * as host from "../../src/utility/composition/full-pipeline-port.js";
it.each(["normal", "lost-put-response"])("materializes an exact admitted task resource once (%s)", async mode => {
  const h = await harness();
  try {
    const clock = { now: () => new Date("2026-09-12T00:00:00Z") }, tasksRoot = join(h.root, "tasks"), root = join(h.root, "owners");
    const tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot, clock), resources = new TaskResourceStore(tasksRoot);
    await workspaces.create({ schema_version: 1, task_id: taskId, display_title: "本地原始来源", output_policy: "global", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
    const run = { schema_version: 1 as const, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", origin: { kind: "standalone" as const }, provider_invocation_scope: "direct" as const, status: "running" as const, created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() }; await tasks.saveRun(run); await tasks.saveMetadata(taskId, { task_id: taskId, status: "running", created_at: run.created_at, input: { text: "original" } });
    const png = imageBytes([90, 60, 30]), path = join(h.root, "user-selected.png"); await writeFile(path, png); const file = await open(path, "r");
    const resource = await resources.import(taskId, { handle: file, assertIdentity: async () => undefined, displayName: "user-selected.png", mediaType: "image/png" }); await file.close();
    const input = createStandardInput({ schema_version: 2, mode: "fixed", text: "本地素材", visual: { mode: "none" }, text_selection: { model_id: "fixture-text", profile_id: "provider_profile_01j00000000000000000000000", provider_id: "fixture" }, authoring: { schema_version: 1, narration: false, visual_kind: "image", shots: [{ id: "local", visual_kind: "image", source: resource }] } }, { defaultTemplate: templateBundleRefSchema.parse({ id: "onepix.1080x1920.fixture", version: "1.0.0", digest: "a".repeat(64) }) });
    const original = { schema_version: 1 as const, pipeline_id: "standard", pipeline_version: "1.0.0", input };
    const context = { task_id: taskId, input, inventory: [], provider_snapshot: { provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}`, provider_snapshot_sha256: "a".repeat(64) } };
    await checkpoints.save(pipelineCheckpointSchema.parse({ schema_version: 1, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", original_request: original, request_sha256: compositionDigest(original), completed_stage: "prepare_production", next_stage: "produce_assets", context, updated_at: run.created_at, external_task_refs: {} }));
    let writes = 0;
    const options = { root, tasksRoot, tasks, workspaces, checkpoints, resources, runtime: h.runtime, utilityRoot: h.root, artifacts: { get: artifacts.get.bind(artifacts), list: artifacts.list.bind(artifacts), put: async (value: Parameters<typeof artifacts.put>[0]) => { writes++; const result = await artifacts.put(value); if (mode === "lost-put-response" && writes === 1) throw Error("fixture_put_response_lost"); return result; } } };
    const port = new host.DesktopPipelineRunCompositionPort(options);
    expect(port).toHaveProperty("materialize");
    const request = { task_id: taskId, pipeline_id: "standard" as const, context, kind: "image" as const, source: { kind: "task-resource" as const, ref: resource } };
    if (mode === "lost-put-response") {
      await expect(port.materialize(request, new AbortController().signal)).rejects.toThrow("fixture_put_response_lost");
      expect(writes).toBe(1); expect(await artifacts.list(taskId)).toHaveLength(1);
      const [record] = await artifacts.list(taskId);
      const target = join(tasksRoot, taskId, record!.path), recovery = new host.DesktopPipelineRunCompositionPort(options);
      await expect(new DesktopPipelineSourceOwner(options).materialize(request,new AbortController().signal,"read")).rejects.toThrow("pipeline_source_materialization_unknown");
      expect(writes).toBe(1);
      const withoutCopy = new host.DesktopPipelineRunCompositionPort({...options,artifacts:{...options.artifacts,list:async()=>[]}});
      await expect(withoutCopy.materialize(request, new AbortController().signal)).rejects.toThrow("pipeline_source_materialization_unknown");
      const wrongKind = new host.DesktopPipelineRunCompositionPort({...options,artifacts:{...options.artifacts,list:async()=>[{...record!,kind:"video" as const}]}});
      await expect(wrongKind.materialize(request,new AbortController().signal)).rejects.toThrow();
      await tasks.saveRun({...run,status:"failed"});
      await expect(recovery.materialize(request,new AbortController().signal)).rejects.toThrow("pipeline_source_original_run_missing");
      await tasks.saveRun(run);
      await writeFile(target, new Uint8Array(png.length));
      await expect(recovery.materialize(request, new AbortController().signal)).rejects.toThrow();
      expect(writes).toBe(1);
      await writeFile(target,png);
      const originalFile = await stat(target);
      const [recovered, concurrent] = await Promise.all([
        recovery.materialize(request,new AbortController().signal),
        new host.DesktopPipelineRunCompositionPort(options).materialize(request,new AbortController().signal),
      ]);
      expect(concurrent).toEqual(recovered);
      expect(recovered.artifact.digest).toBe(resource.digest);
      expect(recovered.path).toBe(record!.path);
      expect(await artifacts.list(taskId)).toEqual([record]);
      const after = await stat(target);
      expect([after.ino, after.mtimeMs]).toEqual([originalFile.ino, originalFile.mtimeMs]);
      expect(await readFile(target)).toEqual(png);
      expect((await resources.resolve(resource)).bytes).toEqual(new Uint8Array(png));
      const attempts = writes;
      expect(await recovery.materialize(request,new AbortController().signal)).toEqual(recovered);
      expect(writes).toBe(attempts);
      return;
    }
    const published = await port.materialize(request, new AbortController().signal);
    expect(published.artifact.digest).toBe(resource.digest); expect(published.source_receipt.task_id).toBe(taskId); expect(writes).toBe(1);
    expect((await resources.resolve(resource)).bytes).toEqual(new Uint8Array(png));
    expect(await new host.DesktopPipelineRunCompositionPort(options).materialize(request, new AbortController().signal)).toEqual(published); expect(writes).toBe(1);
    await expect(port.materialize({ ...request, source: { kind: "task-resource", ref: { ...resource, digest: "b".repeat(64) } } }, new AbortController().signal)).rejects.toThrow(); expect(writes).toBe(1);
    const plan = imagePlan([png]); plan.document.resource_bindings = [];
    plan.document.artifacts[0]!.content = published.artifact;
    const produced = { ...context, inventory: [{ artifact: published.artifact, frame_index: 0, operation: "visual", path: published.path, size_bytes: published.size, source_receipt: published.source_receipt }] };
    await checkpoints.save(pipelineCheckpointSchema.parse({ schema_version: 1, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", original_request: original, request_sha256: compositionDigest(original), completed_stage: "produce_assets", next_stage: "post_production", context: produced, updated_at: run.created_at, external_task_refs: {} }));
    const originalCheckpoint = await checkpoints.load(taskId);
    const missingReceipt = { ...produced, inventory: produced.inventory.map(({ source_receipt: _receipt, ...item }) => item) };
    await checkpoints.save(pipelineCheckpointSchema.parse({ ...originalCheckpoint, context: missingReceipt }));
    await expect(port.compose({ task_id: taskId, pipeline_id: "standard", context: missingReceipt, document: plan.document }, new AbortController().signal)).rejects.toThrow("pipeline_composition_materialized_receipt_missing");
    await checkpoints.save(originalCheckpoint!);
    const composed = await port.compose({ task_id: taskId, pipeline_id: "standard", context: produced, document: plan.document }, new AbortController().signal);
    expect(composed.probe.streams).toEqual([expect.objectContaining({ codec_type: "video", width: 160, height: 90 })]);
    await checkpoints.remove(taskId); await tasks.saveRun({ ...run, status: "completed" });
    const count = writes;
    expect(await new host.DesktopPipelineRunCompositionPort(options).compose({ task_id: taskId, pipeline_id: "standard", context: produced, document: plan.document }, new AbortController().signal)).toEqual(composed);
    expect(writes).toBe(count);

  } finally { await rm(h.root, { recursive: true, force: true }); }
}, 30000);

it.each(["image", "audio", "effect"] as const)("rejects an unavailable original %s before style preparation effects", async kind => {
  const h = await harness();
  try {
    const clock = { now: () => new Date("2026-09-19T00:00:00Z") }, tasksRoot = join(h.root, "tasks");
    const tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot, clock), resources = new TaskResourceStore(tasksRoot);
    await workspaces.create({ schema_version: 1, task_id: taskId, display_title: "Preflight", output_policy: "global", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
    await tasks.saveRun({ schema_version: 1, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", origin: { kind: "standalone" }, provider_invocation_scope: "direct", status: "running", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
    const missing = { schema_version: 1, task_id: taskId, id: `res_${"a".repeat(26)}`, digest: "a".repeat(64) };
    const input = createStandardInput({ schema_version: 2, mode: "fixed", text: "Original", visual: { mode: "none" }, text_selection: { model_id: "fixture", profile_id: `provider_profile_${"a".repeat(26)}`, provider_id: "fixture" }, authoring: { schema_version: 1, narration: false, visual_kind: "image", ...(kind === "effect" ? { effect_tracks: [{ id: "effect", locked: true, clips: [{ id: "hit", source: missing, start_frame: 0, duration_frames: 10, source_in_frame: 0, gain: 0.4 }] }] } : {}), ...(kind === "image" ? { shots: [{ id: "local", visual_kind: "image", source: missing }] } : {}) }, ...(kind === "audio" ? { bgm: { mode: "loop", music: missing, volume: 0.5 } } : {}) }, { defaultTemplate: templateBundleRefSchema.parse({ id: "onepix.1080x1920.fixture", version: "1.0.0", digest: "a".repeat(64) }) });
    const original = { schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input };
    await checkpoints.save(pipelineCheckpointSchema.parse({ schema_version: 1, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", original_request: original, request_sha256: compositionDigest(original), completed_stage: null, next_stage: "setup_environment", context: { input }, updated_at: clock.now().toISOString(), external_task_refs: {} }));
    let effects = 0;
    const port = new host.DesktopPipelineRunCompositionPort({ root: join(h.root, "owners"), tasksRoot, tasks, workspaces, checkpoints, resources, artifacts, runtime: h.runtime, utilityRoot: h.root, stylePreparation: { prepare: async () => { effects++; throw Error("style_effect_reached"); } } });
    await expect(port.prepare(taskId, new AbortController().signal)).rejects.not.toThrow("style_effect_reached");
    expect(effects).toBe(0); expect(await artifacts.list(taskId)).toEqual([]);
  } finally { await rm(h.root, { recursive: true, force: true }); }
});


it("preflights and publishes a Qwen-selected large video using the original task-scoped bytes", async () => {
  const h = await harness();
  try {
    const clock = { now: () => new Date("2026-09-12T00:00:00Z") }, tasksRoot = join(h.root, "tasks");
    const tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot);
    const resources = new TaskResourceStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot, clock);
    const signal = new AbortController().signal;
    const run = { schema_version: 1 as const, task_id: taskId, pipeline_id: "asset-based" as const, pipeline_version: "1.0.0", origin: { kind: "standalone" as const }, provider_invocation_scope: "direct" as const, status: "running" as const, created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() };
    await workspaces.create({ schema_version: 1, task_id: taskId, display_title: "Selected video", output_policy: "global", created_at: run.created_at, updated_at: run.updated_at });
    await tasks.saveRun(run);
    await tasks.saveMetadata(taskId, {task_id:taskId, status:"running", created_at:run.created_at, input:{text:"video"}});
    const bytes = await readFile(new URL("../../../../tests/fixtures/media/input.mp4", import.meta.url));
    const free = Buffer.alloc(16 * 1024 * 1024);
    free.writeUInt32BE(free.length); free.write("free", 4);
    const path = join(h.root, "original.mp4");
    await writeFile(path, Buffer.concat([bytes, free]));
    const file = await open(path, "r");
    const resource = await resources.import(taskId, { handle: file, assertIdentity: async () => undefined, displayName: "original.mp4", mediaType: "video/mp4" }, signal, "seedance-video").finally(() => file.close());
    const selection = { model_id: "qwen3.8-max", profile_id: "provider_profile_01j00000000000000000000000", provider_id: "dashscope" };
    const input = createAssetBasedInput({schema_version:2, assets:[{display_name:"original.mp4",kind:"video",resource}], analysis_selection:selection,text_selection:selection,speech:{mode:"direct",selection}}, {defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)})});
    const original = pipelineRequestSchema.parse({schema_version:1,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,input});
    const context = {task_id:taskId,input,inventory:[],provider_snapshot:{provider_snapshot_id:`provider_snapshot_${"a".repeat(64)}`,provider_snapshot_sha256:"a".repeat(64)}};
    await checkpoints.save(pipelineCheckpointSchema.parse({schema_version:1,task_id:taskId,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,original_request:original,request_sha256:compositionDigest(original),completed_stage:"prepare_production",next_stage:"produce_assets",context,updated_at:run.created_at,external_task_refs:{}}));
    let enabled = false;
    const owner = new DesktopPipelineSourceOwner({ root:join(h.root,"owners"), tasksRoot, tasks, workspaces, checkpoints, resources, artifacts, runtime:h.runtime, utilityRoot:h.root, temporaryVideoHostingEnabled:async () => enabled });
    await expect(owner.preflight(taskId, original, signal)).rejects.toThrow();
    enabled = true;
    await expect(owner.preflight(taskId, original, signal)).resolves.toBeUndefined();
    const request = {task_id:taskId,pipeline_id:run.pipeline_id,context,kind:"video" as const,source:{kind:"task-resource" as const,ref:resource}};
    const result = await owner.materialize(request, signal);
    expect(result.artifact.digest).toBe(resource.digest);
    expect(result.size).toBe(bytes.length + free.length);
    enabled = false;
    expect((await owner.verifyReceipt(result.source_receipt, signal)).source).toMatchObject({kind:"task-resource", size:result.size});
  } finally { await rm(h.root, {recursive:true, force:true}); }
});
