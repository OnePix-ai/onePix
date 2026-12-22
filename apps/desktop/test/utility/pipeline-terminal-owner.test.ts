import { DesktopPipelineRunCompositionPort } from "../../src/utility/composition/full-pipeline-port.js";
import { imageToVideoOutputSchema } from "@onepix/pipelines";
import { open, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { DefaultTaskCoordinator, createImageToVideoInput, createStandardInput } from "@onepix/application";
import { artifactRefSchema, historyJsonValueSchema, templateBundleRefSchema, pipelineCheckpointSchema } from "@onepix/domain";
import { FsEventStore, FileWorkspaceOwnerStore, FsArtifactStore, FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, TaskResourceStore } from "@onepix/persistence";
import { createImageToVideoDefinition, PipelineRunner, type ImageToVideoServices } from "@onepix/pipelines";
import { harness, imageBytes, imagePlan, taskId } from "../../../../packages/media/test/composition-fixture.js";
import { compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import { FfmpegMediaRecoveryProbe } from "../../../../packages/node-engine/src/internal/utility/media/recovery.js";
import { DesktopPipelineTerminalOwner } from "../../src/utility/composition/pipeline-terminal-owner.js";

it("captures an actual standalone specialized runner before cleanup and reads its exact completed source without regeneration", async () => {
  const h = await harness();
  try {
    const clock = { now: () => new Date("2026-09-12T00:00:00Z") }, tasksRoot = join(h.root, "tasks"), root = join(h.root, "owners");
    const tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot, clock), resources = new TaskResourceStore(tasksRoot);
    await workspaces.create({ schema_version: 1, task_id: taskId, display_title: "专业来源", output_policy: "global", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
    const run = { schema_version: 1 as const, task_id: taskId, pipeline_id: "image-to-video", pipeline_version: "1.0.0", origin: { kind: "standalone" as const }, provider_invocation_scope: "direct" as const, status: "running" as const, created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() };
    await tasks.saveRun(run);
    const pngPath = join(h.root, "selected.png"); await writeFile(pngPath, imageBytes([30, 60, 90]));
    const handle = await open(pngPath, "r");
    const image = await resources.import(taskId, { handle, assertIdentity: async () => undefined, displayName: "selected.png", mediaType: "image/png" }); await handle.close();
    const input = createImageToVideoInput({ schema_version: 2, images: [image], prompt: "Slow pan", selection: { model_id: "fixture-video", profile_id: "provider_profile_01j00000000000000000000000", provider_id: "fixture" } });
    const clip = await h.run(["-f", "lavfi", "-i", "color=c=blue:s=160x90:r=30", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p"], "mp4");
    const candidateRecord = await artifacts.put({ task_id: taskId, kind: "video", path: "provider/candidate.mp4", bytes: clip.bytes });
    const candidate = artifactRefSchema.parse({ schema_version: 1, task_id: taskId, id: `art_${"c".repeat(26)}`, kind: "video", digest: candidateRecord.sha256 }); h.values.set(candidate.digest, clip.bytes);
    const measured = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", media: candidate }, { taskId, correlationId: `correlation_${"c".repeat(26)}`, signal: new AbortController().signal });
    if (measured.kind !== "probe") throw Error("Expected real media probe");
    const recoveryProbe = new FfmpegMediaRecoveryProbe({resolveRuntime:async()=>h.runtime,utilityRoot:h.root});
    expect(await recoveryProbe.probe(clip.bytes,{task_id:taskId})).toEqual(measured.probe);
    let generated = 0;
    const owner = new DesktopPipelineTerminalOwner({ root, tasksRoot, tasks, workspaces, checkpoints, artifacts });
    const services: ImageToVideoServices = {
      clock, workspace: { prepare: async () => undefined }, persistence: { saveMetadata: async (id, metadata) => tasks.saveMetadata(id, metadata) },
      capabilities: { resolve: async request => ({ selection: request.selection, source: "direct" }) },
      generation: { generate: async () => { generated++; return candidate; } },
      media: { assertImage: async request => { expect((await resources.resolve(request.resource)).mediaType).toBe("image/png"); }, publishFinal: async request => {
        const record = await artifacts.put({ task_id: taskId, kind: "video", path: request.output.path, bytes: clip.bytes });
        return { artifact: artifactRefSchema.parse({ ...request.output.artifact, digest: record.sha256 }), path: record.path, probe: measured.probe, size: record.size };
      } },
    };
    const definition = createImageToVideoDefinition({ provider_snapshot: { provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}`, provider_snapshot_sha256: "a".repeat(64) } });
    const runner = new PipelineRunner({ terminalCapture: owner, checkpointStore: checkpoints, clock, pipelineEventSink: { emit: async event => { if (event.type === "pipeline.completed") await tasks.saveRun({ ...run, status: "completed" }); } }, requestHasher: { hash: async request => compositionDigest(request) }, sleeper: { sleep: async () => undefined }, traceSink: { emit: async () => undefined } });
    const completed = await runner.run({ definition, input, services, signal: new AbortController().signal, taskId });
    if (completed.status !== "completed") throw Error("Expected completed pipeline");
    const output = imageToVideoOutputSchema.parse(completed.output);
    expect(await checkpoints.load(taskId)).toBeUndefined(); expect(generated).toBe(1);
    const source = await new DesktopPipelineTerminalOwner({ root, tasksRoot, tasks, workspaces, checkpoints, artifacts }).readCompleted(output.final_video.artifact, new AbortController().signal);
    expect(source.owner.capture.request.input).toEqual(input); expect(source.publication).toEqual(output.final_video); expect(source.owner.capture.checkpoint.original_request).toEqual(source.owner.capture.request); expect(generated).toBe(1);
    const targetId = `task_${"d".repeat(26)}`, targetRun = { ...run, task_id: targetId, pipeline_id: "standard" };
    await workspaces.create({ schema_version: 1, task_id: targetId, display_title: "采用专业来源", output_policy: "global", created_at: run.created_at, updated_at: run.created_at });
    await tasks.saveRun(targetRun); await tasks.saveMetadata(targetId, { task_id: targetId, status: "running", created_at: run.created_at, input: { text: "采用原输出" } });
    const targetInput = createStandardInput({ schema_version: 2, mode: "fixed", text: "采用原输出", visual: { mode: "none" }, text_selection: input.selection, authoring: { schema_version: 1, narration: false, visual_kind: "video", shots: [{ id: "adopted", visual_kind: "video", source_artifact: output.final_video.artifact }] } }, { defaultTemplate: templateBundleRefSchema.parse({ id: "onepix.1080x1920.fixture", version: "1.0.0", digest: "a".repeat(64) }) });
    const original = { schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input: targetInput }, context = { task_id: targetId, input: targetInput, inventory: [], provider_snapshot: { provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}`, provider_snapshot_sha256: "a".repeat(64) } };
    const checkpoint = pipelineCheckpointSchema.parse({ schema_version: 1, task_id: targetId, pipeline_id: "standard", pipeline_version: "1.0.0", original_request: original, request_sha256: compositionDigest(original), completed_stage: "initialize_storyboard", next_stage: "produce_assets", context, updated_at: run.created_at, external_task_refs: {} });
    await checkpoints.save(checkpoint);
    const port = new DesktopPipelineRunCompositionPort({ root, tasksRoot, tasks, workspaces, checkpoints, artifacts, resources, runtime: h.runtime, utilityRoot: h.root });
    // The old initialize_storyboard -> produce_assets shortcut must remain invalid.
    await expect(port.materialize({ task_id: targetId, pipeline_id: "standard", context, kind: "video", source: { kind: "specialized-output", artifact: output.final_video.artifact } }, new AbortController().signal)).rejects.toThrow(/Source materialization must bind its original selected source and producer stage/u);
    expect(await artifacts.list(targetId)).toEqual([]); expect(generated).toBe(1);
    await checkpoints.save(pipelineCheckpointSchema.parse({ ...checkpoint, completed_stage: "prepare_production", next_stage: "produce_assets" }));
    await expect(port.materialize({ task_id: targetId, pipeline_id: "standard", context, kind: "video", source: { kind: "specialized-output", artifact: { ...output.final_video.artifact, digest: "b".repeat(64) } } }, new AbortController().signal)).rejects.toThrow(/pipeline_source_not_originally_selected/u);
    expect(await artifacts.list(targetId)).toEqual([]); expect(generated).toBe(1);
    const materialized = await port.materialize({ task_id: targetId, pipeline_id: "standard", context, kind: "video", source: { kind: "specialized-output", artifact: output.final_video.artifact } }, new AbortController().signal);
    expect(materialized.artifact.task_id).toBe(targetId); expect(materialized.artifact.digest).toBe(output.final_video.artifact.digest);
    const plan = imagePlan([imageBytes([30, 60, 90])]); plan.document.resource_bindings = [];
    plan.document.artifacts[0] = { ...plan.document.artifacts[0]!, kind: "video", digest: materialized.artifact.digest, content: materialized.artifact };
    plan.document.shots[0]!.visual_motion = { kind: "native_video" };
    const produced = { ...context, inventory: [{ artifact: materialized.artifact, frame_index: 0, operation: "visual", path: materialized.path, size_bytes: materialized.size, probe: materialized.probe, source_receipt: materialized.source_receipt }] };
    await checkpoints.save(pipelineCheckpointSchema.parse({ ...checkpoint, context: produced, completed_stage: "produce_assets", next_stage: "post_production" }));
    const final = await port.compose({ task_id: targetId, pipeline_id: "standard", context: produced, document: plan.document }, new AbortController().signal);
    expect(final.probe.streams).toEqual([expect.objectContaining({ codec_type: "video", width: 160, height: 90 })]); expect(generated).toBe(1);
    await tasks.saveRun({ ...run, status: "interrupted" });
    await expect(owner.readCompleted(output.final_video.artifact, new AbortController().signal)).rejects.toThrow(/not_completed/u);

    // Reproduce a completed local copy rejected after the paid generation.
    const session="task_session_"+"b".repeat(26),operation_id="c".repeat(32);
    const signal=new AbortController().signal;
    const originalImage=await resources.copyInto(targetId,image,async()=>{});
    const selection={...input.selection,provider_id:"dashscope",model_id:"happywan"};
    const proposed={...input,selection,images:[],media:[{kind:"reference_image" as const,resource:originalImage}]};
    const bound={...proposed,media:[{kind:"reference_image" as const,resource:image}]};
    const request={...source.owner.capture.request,input:proposed};
    const stopped={...run,origin:{kind:"creation" as const,operation_id,task_session_id:session},
      provider_invocation_scope:"agent-interactive" as const,status:"failed" as const,
      error:{code:"WORKFLOW_FAILED" as const,message:"publication",retryable:false}};
    const saved=source.owner.capture.checkpoint;
    await checkpoints.save(pipelineCheckpointSchema.parse({...saved,original_request:request,request_sha256:compositionDigest(request),
      context:{...saved.context,input:bound,resolved_capability:{selection,source:"direct"}}}));
    const metadata=(await tasks.loadMetadata(taskId))!;
    const copiedInput=historyJsonValueSchema.parse(bound);
    if(!copiedInput || typeof copiedInput!=="object" || Array.isArray(copiedInput))throw Error("Expected an input object");
    await tasks.saveMetadata(taskId,{...metadata,input:copiedInput});
    // A distinct run store preserves the standalone fixture's immutable origin.
    const recoveryRoot=join(h.root,"recovery");
    const taskStore=new FsTaskStore(recoveryRoot),eventJournal=new FsEventStore(recoveryRoot);
    await taskStore.saveRun(stopped);
    await eventJournal.append(taskId,{kind:"pipeline",event:{schema_version:1,type:"pipeline.failed",sequence:0,
      timestamp:clock.now().toISOString(),error:stopped.error}});
    const coordinator=new DefaultTaskCoordinator({clock,taskStore,eventJournal,publisher:{publish:async()=>{}},
      execution:{} as never});
    const proof={task_session_id:session,task_id:targetId,original_sha256:"f".repeat(64)};
    const parent={task_id:taskId,task_session_id:session,operation_id,request,workspace_output_owner:proof,scope:"global"};
    const creationAuthority={resolveProducerOwner:async()=>({parent,run:stopped}) as never};
    const repair=new DesktopPipelineTerminalOwner({root,tasksRoot,tasks:taskStore,workspaces,checkpoints,artifacts,creationAuthority});
    const recover=()=>repair.recover(taskId,session,signal,tasks,recoveryProbe,coordinator);
    const authority=vi.spyOn(FileWorkspaceOwnerStore.prototype,"get");
    try {
      authority.mockResolvedValue({...proof,scope:{kind:"global"},revoked:true} as never);
      await expect(recover()).rejects.toThrow("motion_source_workspace_mismatch");
      expect((await taskStore.loadRun(taskId))?.status).toBe("failed");
      authority.mockResolvedValue({...proof,scope:{kind:"global"}} as never);
      await recover();
      await recover();
      expect((await taskStore.loadRun(taskId))?.status).toBe("completed");
      expect((await eventJournal.read(taskId)).map(row=>row.kind==="pipeline" && row.event.type)).toEqual(["pipeline.failed","pipeline.completed"]);
      expect((await repair.readCompleted(output.final_video.artifact,signal)).publication).toEqual(output.final_video);
      expect(generated).toBe(1);
    } finally {authority.mockRestore();}
  } finally { await rm(h.root, { recursive: true, force: true }); }
}, 120_000);
