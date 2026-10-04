import { rm, mkdir, realpath, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { FsArtifactStore, FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, TaskResourceStore, FilePipelineRunCompositionStore } from "@onepix/persistence";
import * as host from "../../src/utility/composition/host.js";
import { compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import { harness, imagePlan, imageBytes, taskId } from "../../../../packages/media/test/composition-fixture.js";

it.each([{ styled: false, lostResponse: false }, { styled: true, lostResponse: false }, { styled: false, lostResponse: true }])("composes exact same-task sources with styled=%s under its running standalone owner and reads terminal evidence after checkpoint cleanup", async ({ styled, lostResponse }) => {
  expect(host).toHaveProperty("DesktopPipelineRunCompositionPort");
  const h = await harness();
  try {
    const clock = { now: () => new Date("2026-09-12T00:00:00Z") }, tasksRoot = join(h.root, "tasks"), root = join(h.root, "owners");
    const artifacts = new FsArtifactStore(tasksRoot, clock), tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot), resources = new TaskResourceStore(tasksRoot);
    await workspaces.create({ schema_version: 1, task_id: taskId, display_title: "真实单任务", output_policy: "global", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
    const run = { schema_version: 1 as const, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", origin: { kind: "standalone" as const }, provider_invocation_scope: "direct" as const, status: "running" as const, created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() };
    await tasks.saveRun(run); await tasks.saveMetadata(taskId, { task_id: taskId, status: "running", created_at: run.created_at, input: { text: "original" } });
    const bytes = imageBytes([80, 120, 30]), plan = imagePlan([bytes]); plan.document.resource_bindings = [];
    const styles = new FileResourceOwnerRepository({ root, kind: "style", body: styleProfileBodySchema, isSystemId: () => false });
    if (styled) {
      const content = styleSource(), ref = content.metadata.ref;
      const context = { actor: "system" as const, task_scope: { kind: "global" as const }, allow_global: true, timestamp: clock.now().toISOString(), operation_id: "resource_operation_pipeline_style" };
      const command: ResourceOwnerCommit<typeof content.body> = { schema_version: 1, action: "create", primary: { kind: "content", expected_revision: null, expected_state_revision: null, content, state: { ref, state_revision: 0, status: { lifecycle: "live", requested_enabled: true, effective_ref: ref, validation: { state: "passed", ref, issues: [] }, projection: { state: "ready", ref, issues: [] } } } }, default_changes: [] };
      expect((await styles.commit({ ...context, command_digest: resourceOwnerCommandDigest(command, context) }, command)).status).toBe("ok");
      plan.document.brief.title = "山河 · 一素"; plan.document.brief.output.width = 1080; plan.document.brief.output.height = 1920; plan.document.resource_bindings = [{ ref }];
    }
    const repositoryRoot = new URL("../../../..", import.meta.url).pathname;
    await mkdir(join(h.root, "managed")); const managed = await realpath(join(h.root, "managed"));
    let renders = 0;
    const styleScenes = new PipelineRunStyleScenes({ styles, artifacts, resources, attempts: new FileStyleRenderAttemptStore(root), publisher: new StylePlanePublisher(managed), fonts: new StyleFontLoader({ packagedRoot: join(repositoryRoot, "resources"), files: new FileResourceAttachmentStore({ root, isSystemId: () => false }) }),
      render: new TemplateRenderService({ bundleLoader: new ImmutableTemplateBundleLoader(managed), ids: { nextRenderRequestId: () => `render_${String(++renders).padStart(26, "0")}`, nextCorrelationId: () => `correlation_${String(renders).padStart(26, "0")}` }, bridge: { render: async payload => {
        const fixtureRoot = join(repositoryRoot, "packages/media/test/fixtures/composition-style");
        const captures = JSON.parse(await readFile(join(fixtureRoot, "representative-captures.json"), "utf8")) as { captures: { file: string; original_capture: { text_measurements: unknown[]; host: { png_sha256: string } } }[] };
        const fixture = captures.captures.find(capture => capture.file === `representative-${payload.request.measure_text?.[0]}.png`)!;
        const png = new Uint8Array(await readFile(join(fixtureRoot, fixture.file)));
        return { schema_version: 1, task_id: payload.request.task_id, correlation_id: payload.request.correlation_id, width: 1080, height: 1920, has_alpha: true, png: png.buffer, png_sha256: fixture.original_capture.host.png_sha256, text_measurements: renderTextMeasurementsSchema.parse(fixture.original_capture.text_measurements), diagnostics: [], render_duration_ms: 30 };
      } } }),
    });
    const record = await artifacts.put({ task_id: taskId, path: "original/source.png", kind: "image", bytes });
    const selectedModel = (model_id: string) => ({ provider_id: "fixture", profile_id: `provider_profile_${"a".repeat(26)}`, model_id });
    const context = { task_id: taskId, input: { text: "original", text_selection: selectedModel("text"), analysis_selection: selectedModel("analysis"), animation: { selection: selectedModel("animation") }, authoring: { shots: [{ selection: selectedModel("shot") }] } }, provider_snapshot: { provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}`, provider_snapshot_sha256: "a".repeat(64) }, inventory: [{ artifact: plan.sources[0]!.artifact, frame_index: 0, operation: "visual", path: record.path, size_bytes: record.size }] };
    await checkpoints.save({ schema_version: 1, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", request_sha256: compositionDigest({ schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input: context.input }), completed_stage: "produce_assets", next_stage: "post_production", context, updated_at: clock.now().toISOString(), external_task_refs: {} });
    let writes = 0;
    const options = { styleScenes, root, tasksRoot, utilityRoot: h.root, tasks, workspaces, checkpoints, resources, runtime: h.runtime, artifacts: { get: artifacts.get.bind(artifacts), list: artifacts.list.bind(artifacts), put: async (request: Parameters<typeof artifacts.put>[0]) => { writes++; const value = await artifacts.put(request); if (lostResponse && writes === 1) throw Error("original_publication_response_lost"); return value; } } };
    const request = { task_id: taskId, pipeline_id: "standard" as const, context, document: plan.document };
    const port = new host.DesktopPipelineRunCompositionPort(options);
    if (lostResponse) await expect(port.compose(request, new AbortController().signal)).rejects.toThrow();
    const ready = await port.compose(request, new AbortController().signal);
    await port.verifyPublication({ ...request, publication: ready }, new AbortController().signal);
    for (const publication of [
      { ...ready, owner_id: "pipeline_missing" },
      { ...ready, receipt_ref: { ...ready.receipt_ref, digest: "f".repeat(64) } },
      { ...ready, work_ref: { ...ready.work_ref, digest: "f".repeat(64) } },
      { ...ready, size: ready.size + 1 },
    ]) await expect(port.verifyPublication({ ...request, publication }, new AbortController().signal)).rejects.toThrow();
    await expect(port.verifyPublication({ ...request, document: { ...request.document, brief: { ...request.document.brief, objective: "tampered" } }, publication: ready }, new AbortController().signal)).rejects.toThrow();
    expect(ready.artifact.task_id).toBe(taskId); expect(ready.probe.streams).toEqual([expect.objectContaining({ codec_type: "video", width: styled ? 1080 : 160, height: styled ? 1920 : 90 })]); expect(writes).toBe(2);
    const owner = await new FilePipelineRunCompositionStore(root).get(ready.owner_id);
    expect(owner?.snapshots.models.map(model => model.model_id)).toEqual(["text", "analysis", "animation", "shot"]);
    expect(owner?.run.origin).toEqual({ kind: "standalone" }); expect(owner?.sources[0]?.artifact).toEqual(plan.sources[0]!.artifact); expect(owner?.document).toEqual(plan.document);
    if (!styled && !lostResponse) {
      const originalGet = FilePipelineRunCompositionStore.prototype.get;
      let reads = 0;
      const get = vi.spyOn(FilePipelineRunCompositionStore.prototype, "get").mockImplementation(async function(this: FilePipelineRunCompositionStore, id) {
        reads++; return reads === 2 ? undefined : originalGet.call(this, id);
      });
      const admit = vi.spyOn(FilePipelineRunCompositionStore.prototype, "admit");
      try {
        await expect(port.verifyPublication({ ...request, publication: ready }, new AbortController().signal)).rejects.toThrow();
        expect(admit).not.toHaveBeenCalled(); expect(writes).toBe(2);
      } finally { get.mockRestore(); admit.mockRestore(); }
    }
    await checkpoints.remove(taskId); await tasks.saveRun({ ...run, status: "completed" });
    expect(await new host.DesktopPipelineRunCompositionPort(options).compose(request, new AbortController().signal)).toEqual(ready); expect(writes).toBe(2);
    expect(await artifacts.get(taskId, record.path)).toEqual(bytes);
    const changed = structuredClone(request); changed.document.brief.objective = "different";
    await expect(port.compose(changed, new AbortController().signal)).rejects.toThrow(); expect(writes).toBe(2);
  } finally { await rm(h.root, { recursive: true, force: true }); }
}, 45000);

import { styleRenderBudgetSchema } from "@onepix/library-management";
it("admits style rendering under its exact pipeline-run owner without creation identity", () => {
  expect(styleRenderBudgetSchema.safeParse({ schema_version: 1, id: "pipeline_style_original", task_id: taskId, scope: { kind: "global" }, parent: { kind: "pipeline-run", id: "pipeline_original", digest: "a".repeat(64) }, policy_version: 1, created_at: "2026-09-12T00:00:00Z", max_attempts: 1, max_bytes: 1024, max_duration_ms: 1000 }).success).toBe(true);
});

import { FileResourceOwnerRepository, FileResourceAttachmentStore, FileStyleRenderAttemptStore, resourceOwnerCommandDigest } from "@onepix/persistence";
import { styleProfileBodySchema } from "@onepix/domain";
import type { ResourceOwnerCommit } from "@onepix/application";
import { source as styleSource } from "../../../../packages/resources/test/style-profile-fixture.js";
import { StyleFontLoader, StylePlanePublisher, ImmutableTemplateBundleLoader } from "@onepix/resources/node";
import { renderTextMeasurementsSchema } from "@onepix/media";
import { PipelineRunStyleScenes } from "../../src/utility/composition/pipeline-run-style-owner.js";
import { TemplateRenderService } from "../../src/utility/media/template-render-service.js";

it("requires original materialization receipts for animation inputs, not the generated video", async () => {
  const { requiresPipelineSourceReceipt } = await import("../../src/utility/composition/full-pipeline-port.js");
  const shot = { source: { id: "original-image" } };
  expect(requiresPipelineSourceReceipt("materialized", shot)).toBe(true);
  expect(requiresPipelineSourceReceipt("animated", shot)).toBe(false);
  expect(requiresPipelineSourceReceipt("speech", shot)).toBe(false);
  expect(requiresPipelineSourceReceipt("visual", shot)).toBe(true);
  expect(requiresPipelineSourceReceipt("visual", {source_work:{id:"adopted",revision:0}})).toBe(true);
  expect(requiresPipelineSourceReceipt("visual", undefined)).toBe(false);
  expect(requiresPipelineSourceReceipt("music", undefined)).toBe(true);
  expect(requiresPipelineSourceReceipt("effect", undefined)).toBe(true);
});

it("requires the exact logical source and destination shot in final inventory receipts",async()=>{
 const {verifyPipelineSourceInventory}=await import("../../src/utility/composition/full-pipeline-port.js");
 const artifact={schema_version:1,id:`art_${"l".repeat(26)}`,task_id:"task_original",kind:"image",digest:"a".repeat(64)},ref={schema_version:1,id:`res_${"l".repeat(26)}`,task_id:"task_original",digest:"b".repeat(64)},selected={id:"adopted_original",revision:4};
 const expected={run:{task_id:"task_original"},request:{input:{}},workspace:{task_id:"task_original"},workspace_root_digest:"c".repeat(64)},input={authoring:{shots:[{id:"shot_original",source_work:selected}]}},inventory=[{operation:"visual",frame_index:0,artifact,source_receipt:ref}];
 const materialization={phase:"production",...expected,intended:{artifact},selection:{kind:"creation-artifact",original:selected,target:{role:"visual",shot_id:"shot_original"}},logical_selection:{kind:"creation-work",original:selected,target:{role:"visual",shot_id:"shot_original"}}};
 const verify=(value:unknown)=>verifyPipelineSourceInventory(inventory as never,input as never,expected as never,async()=>value as never);
 await verify(materialization);
 await expect(verify({...materialization,logical_selection:{...materialization.logical_selection,target:{role:"visual",shot_id:"other_shot"}}})).rejects.toThrow("pipeline_composition_source_materialization_mismatch");
 await expect(verify({...materialization,logical_selection:undefined})).rejects.toThrow("pipeline_composition_source_materialization_mismatch");
});
