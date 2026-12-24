import { applyCreationEdit, requireVideoCreationDocument } from "@onepix/domain";
import { compositionEvidenceSchema, compositionSceneSchema } from "@onepix/media";
import { mkdtemp, rm, readFile, writeFile, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import * as scenePolicy from "../../src/utility/media/creation-scene-policy.js";
import { FileCompositionPreparationStore } from "@onepix/persistence";
import { DesktopCompositionPreparation } from "../../src/utility/composition/preparation.js";
import { compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import { creationCompositionExecutionIntent } from "../../src/utility/media/creation-composition-execution.js";
import { imagePlan, imageBytes } from "../../../../packages/media/test/composition-fixture.js";
import { nativeStyleRenderBridge } from "./native-style-render-bridge.js";
import { projectHistoryBundle } from "../../src/utility/history/project-history.js";

const roots: string[] = [];
const signal = () => new AbortController().signal;
const clock = { now: () => new Date("2026-09-08T00:00:00.000Z") };
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function preparationFixture(purpose: "preview" | "export" = "preview") {
  const root = await mkdtemp(join(tmpdir(), "onepix-standalone-preparation-")); roots.push(root);
  const document = imagePlan([imageBytes([80, 20, 130], 192, 96, true)]).document;
  document.resource_bindings = [];
  const task_id = `task_${"t".repeat(26)}`, task_session_id = `task_session_${"t".repeat(26)}`;
  const request = { schema_version: 1 as const, id: "standalone_child", task_id, task_session_id, operation_id: `direct_${compositionDigest(task_id).slice(0, 40)}`, scope: { kind: "global" as const }, document,
    variant: { id: "authored", revision: 0, kind: "authored" as const, purpose, policy_version: "composition-v1" as const, title_policy: "first_visual_shot" as const }, styles: [],
    origins: [{ artifact: { id: "image_a", revision: 0 }, producer_operation_id: "original_producer", checkpoint_digest: "a".repeat(64) }] };
  const store = new FileCompositionPreparationStore(root), create = () => new DesktopCompositionPreparation(new FileCompositionPreparationStore(root));
  return { root, request, store, create };
}
it("persists exact noncircular original choices before a PipelineRequest and reconstructs after restart", async () => {
  const f = await preparationFixture(), first = await f.create().prepare(f.request);
  expect(first.input.intent).toEqual(creationCompositionExecutionIntent(f.request.id));
  expect(first.input.expected_owner_digest).toBe(compositionDigest({ schema_version: 1, kind: "creation.compose.origin", task_id: f.request.task_id, task_session_id: f.request.task_session_id, operation_id: f.request.operation_id, scope: f.request.scope, work: { id: f.request.document.id, revision: f.request.document.revision, digest: compositionDigest(f.request.document) }, pipeline: { id: "creation.compose", version: "1.0.0" }, intent: first.input.intent }));
  expect(await f.create().get(f.request.id)).toEqual(first);
  expect(await f.create().prepare(f.request)).toEqual(first);
});
it.each(["work", "style", "origin", "variant", "intent"])("rejects changed %s under the same child identity", async change => {
  const f = await preparationFixture(), first = await f.create().prepare(f.request), next = structuredClone(f.request);
  if (change === "intent") {
    const altered = structuredClone(first.preparation); altered.origin.intent.execution_id = "another_execution";
    await expect(f.store.save(altered)).rejects.toThrow(); return;
  }
  if (change === "work") next.document.brief.objective = "Changed immutable work";
  if (change === "style") (next.styles as unknown[]) .push({ ref: styleSource().metadata.ref, selection: { kind: "authored" } });
  if (change === "origin") next.origins[0]!.checkpoint_digest = "c".repeat(64);
  if (change === "variant") next.variant.revision = 1;
  await expect(f.create().prepare(next)).rejects.toThrow();
  expect(await f.create().get(next.id)).toEqual(first);
});

import { CreationSessionService, CreationOperationService } from "@onepix/application";
import { agentPlanBundleSchema, creationAdmissionSchema, creationAdmissionAuthorization } from "@onepix/agent-contracts";
import { FileCreationAdmissionStore, FileCreationSessionStore, FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, FsArtifactStore, FileCreationCompositionStore, FileProducerCheckpointStore, TaskResourceStore, FileCompositionExecutionStore } from "@onepix/persistence";
import { DesktopProducerCheckpointStore } from "../../src/utility/composition/producer-checkpoint-store.js";
import { createDesktopCompositionHost, type DesktopCompositionHostOptions } from "../../src/utility/composition/host.js";
import { DesktopCreationTaskInitializer } from "../../src/utility/task-session/creation-task-initializer.js";
import { FfmpegRuntimeResolver } from "@onepix/media/node";

async function integrationFixture(approved = false, styled = false, unstyledRecipe = false, reusedVisual = false, dialogue = false, editedDrama = false, readyPrefix = false) {
  const f = await preparationFixture(editedDrama ? "export" : "preview"), tasksRoot = join(f.root, "tasks"), tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot, clock), checkpoints = new FsCheckpointStore(tasksRoot);
  const sessions = new FileCreationSessionStore(f.root), admissions = new FileCreationAdmissionStore(f.root), resources = new TaskResourceStore(tasksRoot);
  const bytes = imageBytes([80, 20, 130], 192, 96, true), media = imagePlan([bytes]); media.document.resource_bindings = [];
  async function owner(task_id: string, task_session_id: string, document: typeof media.document, request: { schema_version: 1; pipeline_id: string; pipeline_version: string; input: unknown }, plan = false, originalDocument?: typeof media.document) {
    const operation_id = `${plan ? "plan" : "direct"}_${compositionDigest(task_id).slice(0, 40)}`;
    const budget = { max_calls: 1, max_cost_microunits: 0 };
    const source = plan ? { kind: "approved_plan", plan_revision: 2, approval_id: "approval1", approved_at: clock.now().toISOString(), bundle: agentPlanBundleSchema.parse({ schema_version: 1, agent_session_id: `agt_${"a".repeat(32)}`, plan_id: `pln_${"f".repeat(32)}`, bundle_digest: compositionDigest(request), citations: [], context_digest: "a".repeat(64), execution_request: request, model_digest: "b".repeat(64), prompt_digest: "c".repeat(64), registry_digest: "d".repeat(64), skill_set_digest: "e".repeat(64), skill: { id: "script-to-video", version: "1.0.0" }, status: "awaiting_approval", plan: { schema_version: 1, approval_points: [], budget: { max_approval_points: 1, max_cost_microunits: 0, max_time_ms: 120000, max_tool_calls: 1 }, capability_requirements: [], constraints: {}, estimates: { approval_points: 0, cost_microunits: 0, time_ms: 100, tool_calls: 1 }, max_steps: 1, pipeline: { id: request.pipeline_id, version: request.pipeline_version }, steps: [{ id: "compose", description: "Compose admitted work", stage: "post_production", tools: [{ id: "composition.execute", version: "1.0.0" }], version: "1.0.0" }], target_artifacts: [{ kind: "video", path: "media/final.mp4" }] } }) } : { kind: "direct" };
    const input = { operation_id, task_id, task_session_id, scope: "global" as const, input_revision: document.revision, document, resource_catalog_revision: 0, request, resources: [], models: [], budget, estimated_cost: { kind: "known" as const, microunits: 0 } };
    const admission = creationAdmissionSchema.parse({ ...input, schema_version: 2, source, identity_digest: compositionDigest(plan ? { ...input, source } : { kind: "direct", ...input }), input_digest: compositionDigest(request), intent_journal_revision: null, admitted_at: clock.now().toISOString() });
    await admissions.save(admission);
    const sessionService = new CreationSessionService({ store: sessions, clock });
    await sessionService.create({ task_session_id, scope: "global", document: originalDocument ?? document, resource_catalog_revision: 0, execution_policy: plan ? { schema_version: 1, mode: "plan_review", approved_plan_revision: 2 } : { schema_version: 1, mode: "direct", submitted_input_revision: document.revision } });
    if (originalDocument) {
      await sessionService.edit({ task_session_id, expected_revision: 0, operation_id: "edit_short_drama_overlays", edit: {
        type: "set_short_drama_overlays", expected_revision: originalDocument.revision,
        shot_id: document.shots[0]!.id, overlays: document.shots[0]!.overlays!,
      } });
    }
    const revision = originalDocument ? 1 : 0;
    const operations = new CreationOperationService({ store: sessions, clock, authorization: { resolve: async () => ({ scope: "global", capabilities: [request.pipeline_id], ...creationAdmissionAuthorization(admission) }) }, port: { id: "desktop_pipeline", supports_idempotency_lookup: false, submit: async () => { throw Error("No provider calls"); }, lookup: async () => undefined } });
    await operations.prepare({ task_session_id, expected_revision: revision, operation_id, stage: "brief", document_revision: document.revision, input_revision: document.revision, input_digest: admission.input_digest, capability: request.pipeline_id, resource_versions: document.resource_bindings, estimated_cost: { kind: "known", microunits: 0 } });
    await operations.markDispatched({ task_session_id, operation_id, expected_revision: revision + 1 });
    await workspaces.create({ schema_version: 1, task_id, display_title: "Actual standalone owner", output_policy: "global", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
    await tasks.saveRun({ schema_version: 1, origin:{kind:"creation",operation_id,task_session_id}, task_id, pipeline_id: request.pipeline_id, pipeline_version: request.pipeline_version, provider_invocation_scope: plan ? "agent-interactive" : "direct", status: "running", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
    return { admission, operations };
  }
  const producer = await owner(media.sources[0]!.artifact.task_id, `task_session_${"p".repeat(26)}`, media.document, { schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input: { topic: "Original producer" } });
  const record = await artifacts.put({ task_id: producer.admission.task_id, bytes, kind: "image", path: "original/source.png" });
  const checkpoint = { schema_version: 1 as const, task_id: producer.admission.task_id, pipeline_id: "standard", pipeline_version: "1.0.0", request_sha256: producer.admission.input_digest, updated_at: clock.now().toISOString(), completed_stage: "produce_assets" as const, next_stage: "post_production" as const, external_task_refs: {}, context: { task_id: producer.admission.task_id, inventory: [{ artifact: media.sources[0]!.artifact, frame_index: 0, operation: "visual", path: record.path, size_bytes: record.size }] } };
  if (reusedVisual) checkpoint.context.inventory.push({ ...structuredClone(checkpoint.context.inventory[0]!), frame_index: 1 });
  const styles = new FileResourceOwnerRepository({ root: f.root, kind: "style", body: styleProfileBodySchema, isSystemId: () => false });
  if (styled) {
    const content = styleSource(), ref = content.metadata.ref;
    const context = { actor: "system" as const, task_scope: { kind: "global" as const }, allow_global: true, timestamp: clock.now().toISOString(), operation_id: "resource_operation_composed_style" };
    const command: ResourceOwnerCommit<typeof content.body> = { schema_version: 1, action: "create", primary: { kind: "content", expected_revision: null, expected_state_revision: null, content, state: { ref, state_revision: 0, status: { lifecycle: "live", requested_enabled: true, effective_ref: ref, validation: { state: "passed", ref, issues: [] }, projection: { state: "ready", ref, issues: [] } } } }, default_changes: [] };
    expect((await styles.commit({ ...context, command_digest: resourceOwnerCommandDigest(command, context) }, command)).status).toBe("ok");
    f.request.document.brief.title = "山河 · 一素"; f.request.document.brief.output.width = 1080; f.request.document.brief.output.height = 1920;
    f.request.document.shots[0]!.caption = "光影之间，看见故事。";
    f.request.document.resource_bindings = [{ ref }];
    (f.request.styles as unknown[]).push({ ref, selection: { kind: "authored" } });
  }
  const observations = { probes: 0, videos: 0, thumbnails: 0, interruptVideo: false };
  const repositoryRoot = new URL("../../../..", import.meta.url).pathname;
  const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot });
  await mkdir(join(f.root, "managed"));
  const managedPlaneRoot = await realpath(join(f.root, "managed"));
  let ids = 0;
  const observedArtifacts = { get: artifacts.get.bind(artifacts), list: artifacts.list.bind(artifacts), put: async (input: Parameters<typeof artifacts.put>[0]) => {
    const result = await artifacts.put(input);
    if (input.kind === "video") { observations.videos++; if (observations.interruptVideo) { observations.interruptVideo = false; throw Error("Original video publication acknowledgement lost"); } }
    else if (input.kind === "image" && input.path?.startsWith("media/")) observations.thumbnails++;
    return result;
  } };
  let options: DesktopCompositionHostOptions = { root: f.root, tasksRoot, utilityRoot: f.root, tasks, workspaces, checkpoints, admissions, sessions, artifacts: observedArtifacts, resources,
    runtime, runtimeResolver: async () => { observations.probes++; return runtime; }, styles,
    catalog: new FileResourceCatalog({ root: f.root, describe: () => { throw Error("No catalog projection in authored fixture"); } }),
    files: new FileResourceAttachmentStore({ root: f.root, isSystemId: () => false }), packagedResourcesRoot: join(repositoryRoot, "resources"), managedPlaneRoot,
    bridge: { render: async () => { throw Error("No text renderer expected for unstyled work"); } },
    ids: { nextRenderRequestId: () => `render_${String(++ids).padStart(26, "0")}`, nextCorrelationId: () => `correlation_${String(++ids).padStart(26, "0")}` }, clock };
  const host = (overrides: Partial<DesktopCompositionHostOptions> = {}) => createDesktopCompositionHost({ ...options, ...overrides });
  const authority = host().sourceAuthority;
  const wrapper = new DesktopProducerCheckpointStore({ checkpoints, authority, captures: new FileProducerCheckpointStore(f.root) });
  await wrapper.save(checkpoint); await wrapper.remove(producer.admission.task_id);
  await tasks.saveRun({ ...(await tasks.loadRun(producer.admission.task_id))!, status: "completed" });
  f.request.operation_id = `${approved ? "plan" : "direct"}_${compositionDigest(f.request.task_id).slice(0, 40)}`;
  f.request.origins = [{ artifact: { id: "image_a", revision: 0 }, producer_operation_id: producer.admission.operation_id, checkpoint_digest: compositionDigest(checkpoint) }];
  if (unstyledRecipe) {
    const { PipelineRecipeOwner } = await import("../../src/utility/composition/pipeline-recipe-owner.js");
    const { ImmutableTemplateBundleLoader } = await import("@onepix/resources/node");
    const { templateBundleRefSchema } = await import("@onepix/domain");
    const recipeBundles = new ImmutableTemplateBundleLoader(join(repositoryRoot, "resources"));
    options = { ...options, recipeBundles };
    const recipes = new PipelineRecipeOwner(recipeBundles);
    const [preparedRecipe] = await recipes.prepare({ recipe: {
      bundle: templateBundleRefSchema.parse({ id: "onepix.1080x1920.video-default", version: "1.0.0", digest: "8d1fceaeacc456fe69592d2e11341c95c02e455ca58eabc9049e1d4dd1a12bfc" }),
      parameters: { title: "Unused unstyled recipe title", text: "Unused recipe caption" },
    } }, signal());
    f.request.document.shots[0]!.recipe = preparedRecipe!.recipe;
    expect(f.request.document.brief.title).toBe("");
  }
  if(dialogue){
    const {shotPerformanceSchema}=await import("@onepix/domain"),shot=f.request.document.shots[0]!;
    shot.performance=shotPerformanceSchema.parse({schema_version:2,shot_id:shot.id,layout:{id:"room",revision:0,digest:"a".repeat(64)},visible_instance_ids:[],dialogue_cues:["A1","B2","A3"].map(utterance_id=>({utterance_id,delivery:"off_screen"})),speaker_targets:[],views:[],start_states:[],end_states:[],action:"",gaze:"",axis_id:"axis"});
    const caption=shot.caption!;delete shot.caption;
    shot.dialogue_captions={schema_version:1,cues:["A1","B2","A3"].map((utterance_id,index)=>({utterance_id,text:caption,start_frame:index*10,duration_frames:10,text_source:"screenplay",timing_source:"clock"}))};
  }
  let originalDrama: typeof media.document | undefined;
  if (editedDrama) {
    const document = f.request.document;
    document.production = { schema_version: 1, recipe: { id: "short-drama", version: "1.0.0" } };
    document.style_selection = { schema_version: 1, title_font: "smiley-sans" };
    originalDrama = document;
    f.request.document = applyCreationEdit(document, {
      type: "set_short_drama_overlays", expected_revision: document.revision, shot_id: document.shots[0]!.id,
      overlays: [
        { id: "opening", kind: "opening", series_title: "窗边故事", episode_number: 3, start_frame: 0, duration_frames: 8 },
        { id: "ending", kind: "ending", series_title: "窗边故事", episode_number: 3, start_frame: 22, duration_frames: 8 },
        { id: "character_lin", kind: "character", role_id: "lin", name: "林清", identity: "记者", background: "回到故乡", placement: "left", start_frame: 8, duration_frames: 12 },
      ],
    });
  }
  if (readyPrefix) {
    const first=f.request.document.shots[0]!, duration_frames=first.duration_frames;
    f.request.document.shots.push({id:"later",intent:"An unfinished shot",duration_frames,candidates:[],locked:{visual:false,duration:false,caption:false}});
    f.request.document.brief.output.duration_frames+=duration_frames;
    Object.assign(f.request.variant,{id:"ready_prefix",preview_prefix_frames:duration_frames});
  }
  const prepared = await host().preparation.prepare(f.request), request = { schema_version: 1 as const, pipeline_id: "creation.compose", pipeline_version: "1.0.0", input: prepared.input };
  const admitParent = () => owner(f.request.task_id, f.request.task_session_id, f.request.document, request, approved, originalDrama);
  const store = new FileCreationCompositionStore(f.root);
  const initializer = () => new DesktopCreationTaskInitializer({ root: f.root, tasksRoot });
  const build = (overrides?: Partial<DesktopCompositionHostOptions>) => host(overrides).pipeline;
  return { ...f, tasksRoot, tasks, workspaces, sessions, admissions, artifacts, resources, producer, checkpoint, checkpoints, prepared, pipelineRequest: request, admitParent, initializer, observations, build, store, repositoryRoot, styles, host, options };

}
it.each([false, true])("requires the real %s parent and original captured source after producer cleanup", async approved => {
  const f = await integrationFixture(approved), request = { task_id: f.request.task_id, input: f.prepared.input };
  await expect(f.build().admit(request, signal())).rejects.toThrow();
  expect(await f.store.get(f.request.id)).toBeUndefined();
  const parent = await f.admitParent(); await f.initializer().prepare({ run: (await f.tasks.loadRun(f.request.task_id))! });
  await f.build().admit(request, signal());
  const child = await f.store.get(f.request.id);
  expect(child?.parent.admission_digest).toBe(compositionDigest(parent.admission));
  expect(child?.parent.admission_digest).not.toBe(f.prepared.input.expected_owner_digest);
  expect(child?.parent.pipeline_id).toBe("creation.compose");
  expect(child?.document).toEqual(parent.admission.document);
  expect(child?.provenance[0]?.checkpoint).toEqual(f.checkpoint);
  expect(await f.checkpoints.load(f.producer.admission.task_id)).toBeUndefined();
  expect((await f.tasks.loadRun(f.producer.admission.task_id))?.status).toBe("completed");
  await f.build().admit(request, signal());
  const bad = { ...request, input: { ...request.input, expected_owner_digest: "f".repeat(64) } };
  await expect(f.build().reconcile(bad, signal())).rejects.toThrow();
  await parent.operations.cancel({ task_session_id: parent.admission.task_session_id, operation_id: parent.admission.operation_id, expected_revision: 2 });
  await expect(f.build().admit(request, signal())).rejects.toThrow();
  expect(f.observations.probes).toBe(0);
});
it("runs real materialization, composition and thumbnail; lost acknowledgement resumes only original receipts", async () => {
  const f = await integrationFixture(); await f.admitParent(); await f.initializer().prepare({ run: (await f.tasks.loadRun(f.request.task_id))! });
  const request = { task_id: f.request.task_id, input: f.prepared.input };
  await f.build().admit(request, signal());
  f.observations.interruptVideo = true;
  await expect(f.build().reconcile(request, signal())).rejects.toThrow("Media execution failed");
  expect(f.observations.videos).toBe(1);
  const ready = await f.build().reconcile(request, signal()); if (ready.status !== "ready") throw Error("Actual composition remains pending");
  const output = await f.build().finalize({ ...request, receipt_ref: ready.receipt_ref }, signal());
  expect(output.probe).toMatchObject({ streams: [{ codec_type: "video", width: 160, height: 90 }] });
  expect(output.work).toEqual({ id: f.request.document.id, revision: f.request.document.revision, digest: compositionDigest(f.request.document) });
  expect(output.final_video.task_id).toBe(f.request.task_id); expect(output.thumbnail.task_id).toBe(f.request.task_id);
  expect(f.observations).toMatchObject({ probes: 1, videos: 1, thumbnails: 1 });
  const path = join(f.tasksRoot, f.request.task_id, "metadata.json"), before = await readFile(path);
  expect(await f.build().finalize({ ...request, receipt_ref: ready.receipt_ref }, signal())).toEqual(output);
  expect(await readFile(path)).toEqual(before);
  const forged = await f.resources.putJson(f.request.task_id, { ...ready.receipt_ref, forged: true });
  await expect(f.build().finalize({ ...request, receipt_ref: forged }, signal())).rejects.toThrow();
  const video = (await f.artifacts.list(f.request.task_id)).find(record => record.sha256 === output.final_video.digest)!;
  const videoPath = join(f.tasksRoot, f.request.task_id, video.path), originalVideo = await readFile(videoPath);
  await writeFile(videoPath, "different video bytes");
  await expect(f.build().finalize({ ...request, receipt_ref: ready.receipt_ref }, signal())).rejects.toThrow();
  await writeFile(videoPath, originalVideo);
  const thumbnail = (await f.artifacts.list(f.request.task_id)).find(record => record.sha256 === output.thumbnail.digest)!;
  await writeFile(join(f.tasksRoot, f.request.task_id, thumbnail.path), "different thumbnail bytes");
  await expect(f.build().finalize({ ...request, receipt_ref: ready.receipt_ref }, signal())).rejects.toThrow();
  expect(f.observations).toMatchObject({ probes: 1, videos: 1, thumbnails: 1 });
}, 45000);

it("renders just the contiguous adopted prefix and replays the preview without trimming the adopted work", async () => {
  const f = await integrationFixture(false,false,false,false,false,false,true);
  const parent=await f.admitParent(); await f.initializer().prepare({ run: (await f.tasks.loadRun(f.request.task_id))! });
  const request = {task_id:f.request.task_id,input:f.prepared.input};
  await f.build().admit(request,signal());
  const ready=await f.build().reconcile(request,signal());
  if(ready.status!=="ready")throw Error("prefix preview did not finish");
  const finalize={...request,receipt_ref:ready.receipt_ref};
  const output=await f.build().finalize(finalize,signal());
  expect(output.variant).toMatchObject({id:"ready_prefix",purpose:"preview"});
  expect(output.probe).toMatchObject({format:{duration:1}});
  expect(await f.build().finalize(finalize,signal())).toEqual(output);
  const completed=f.host().completed;
  const running=(await f.tasks.loadRun(f.request.task_id))!;
  expect(await completed.isStagePreviewBeforeCompletion(running,signal())).toBe(true);
  const run={...(await f.tasks.loadRun(f.request.task_id))!,status:"completed" as const};
  await f.tasks.saveRun(run);
  expect(await f.host().completed.verify(parent.admission,output,signal())).toEqual(output);
  const events=new FsEventStore(f.tasksRoot);
  await events.append(run.task_id,{kind:"pipeline",event:{schema_version:1,sequence:0,type:"pipeline.completed",timestamp:clock.now().toISOString(),output}});
  const detail=projectHistoryBundle({run,metadata:await f.tasks.loadMetadata(run.task_id),events:await events.read(run.task_id),artifacts:await f.artifacts.list(run.task_id),storyboard:undefined});
  expect(detail.summary).toMatchObject({stage_preview:true,has_final_video:false});
  expect(detail.final_media?.digest).toBe(output.final_video.digest);
  expect((await f.sessions.get(f.request.task_session_id))?.document).toEqual(f.request.document);
  expect(f.observations).toMatchObject({videos:1,thumbnails:1});
},90000);

it("rejects partial work for export before probing or materializing sources", async () => {
  const f = await integrationFixture(false, false, false, false, false, false, true);
  const { admission } = await f.admitParent();
  const { variant, ...prepared } = f.prepared.preparation;
  await expect(f.host().sourceAuthority.prepare({
    schema_version: 1, id: prepared.id, parent_operation_id: admission.operation_id,
    expected_parent_digest: compositionDigest(admission), task_session_id: admission.task_session_id,
    work: { kind: "existing", revision: admission.document.revision },
    variant: { id: "authored", revision: variant.revision, purpose: "export", kind: variant.kind, policy_version: variant.policy_version, title_policy: variant.title_policy },
    styles: prepared.styles, origins: prepared.origins,
  }, signal())).rejects.toThrow("composition_final_incomplete_coverage_denied");
  expect(f.observations).toMatchObject({ probes: 0, videos: 0, thumbnails: 0 });
});

import { type ResourceOwnerCommit } from "@onepix/application";
import { styleProfileBodySchema } from "@onepix/domain";
import { source as styleSource } from "../../../../packages/resources/test/style-profile-fixture.js";
import { FileResourceOwnerRepository, FileResourceAttachmentStore, FileResourceCatalog, resourceOwnerCommandDigest } from "@onepix/persistence";
import { renderTextMeasurementsSchema } from "@onepix/media";
async function renderer(f: Awaited<ReturnType<typeof integrationFixture>>, fail: boolean, publicationFail = false) {
  const fixturesRoot = join(f.repositoryRoot, "packages/media/test/fixtures/composition-style");
  const fixtures = JSON.parse(await readFile(join(fixturesRoot, "representative-captures.json"), "utf8")) as { captures: { file: string; original_capture: { text_measurements: unknown[]; host: { png_sha256: string } } }[] };
  let renders = 0;
  const dispatched: { task_id: string; request_id: string; correlation_id: string; field: string | undefined }[] = [];
  const bridge: DesktopCompositionHostOptions["bridge"] = { render: async payload => {
    dispatched.push({ task_id: payload.request.task_id, request_id: payload.request.request_id, correlation_id: payload.request.correlation_id, field: payload.request.measure_text?.[0] });
    renders++; if (fail) throw Error("Original browser result unknown");
    const fixture = fixtures.captures.find(value => value.file === `representative-${payload.request.measure_text?.[0]}.png`)!;
    const bytes = new Uint8Array(await readFile(join(fixturesRoot, fixture.file)));
    // Existing actual development PNG/DOM captures replayed into the real consumer; not a new Electron capture.
    return { schema_version: 1, task_id: payload.request.task_id, correlation_id: payload.request.correlation_id, width: 1080, height: 1920, has_alpha: true, png: bytes.buffer, png_sha256: fixture.original_capture.host.png_sha256, text_measurements: renderTextMeasurementsSchema.parse(fixture.original_capture.text_measurements), diagnostics: [], render_duration_ms: 30 };
  } };
  const options: Partial<DesktopCompositionHostOptions> = { bridge, artifacts: { ...f.options.artifacts, put: async input => {
    if (publicationFail && input.path?.startsWith("style-renders/")) throw Error("Original raster publication interrupted");
    return f.options.artifacts.put(input);
  } } };
  return { renders: () => renders, dispatched: () => structuredClone(dispatched), options };
}
it.each(["unknown", "publication"] as const)("original scene %s cannot encode or rerender and finalize cannot manufacture missing evidence", async reason => {
  const f = await integrationFixture(false, true); await f.admitParent(); await f.initializer().prepare({ run: (await f.tasks.loadRun(f.request.task_id))! });
  const r = await renderer(f, reason === "unknown", reason === "publication"), request = { task_id: f.request.task_id, input: f.prepared.input };
  await f.build(r.options).admit(request, signal());
  await expect(f.build(r.options).reconcile(request, signal())).rejects.toThrow();
  const originalDispatches = r.dispatched();
  expect(originalDispatches.map(draw => draw.field)).toEqual(["caption"]);
  expect(originalDispatches.every(draw => draw.task_id === f.request.task_id)).toBe(true);
  expect(new Set(originalDispatches.map(draw => draw.request_id)).size).toBe(1);
  expect(new Set(originalDispatches.map(draw => draw.correlation_id)).size).toBe(1);
  expect(await f.build(r.options).reconcile(request, signal())).toEqual({ status: "pending", stage: "composition", reason });
  expect(r.dispatched()).toEqual(originalDispatches);
  const forged = await f.resources.putJson(f.request.task_id, { claimed: "ready" });
  await expect(f.build(r.options).finalize({ ...request, receipt_ref: forged }, signal())).rejects.toThrow(/scene_index_missing/);
  expect(r.dispatched()).toEqual(originalDispatches);
  expect(r.renders()).toBe(1); expect(f.observations).toMatchObject({ probes: 1, videos: 0, thumbnails: 0 });
  expect(await f.store.get(f.request.id)).toBeDefined();
  expect(await f.create().store.getScenes(f.request.id)).toBeUndefined();
}, 30000);
it("composes a private Chinese caption without an implicit brief title and verifies original manifests after restart", async () => {
  const f = await integrationFixture(false, true); const parent = await f.admitParent(); await f.initializer().prepare({ run: (await f.tasks.loadRun(f.request.task_id))! });
  const r = await renderer(f, false), request = { task_id: f.request.task_id, input: f.prepared.input };
  await f.build(r.options).admit(request, signal());
  const ready = await f.build(r.options).reconcile(request, signal()); if (ready.status !== "ready") throw Error("Original private scene pending");
  const output = await f.build(r.options).finalize({ ...request, receipt_ref: ready.receipt_ref }, signal());
  expect(output.evidence).toMatchObject({ video: { width: 1080, height: 1920, frames: 30 } });
  expect(r.renders()).toBe(1);
  expect(r.dispatched().map(draw => draw.field)).toEqual(["caption"]);
  const index = await f.create().store.getScenes(f.request.id); expect(index?.manifests).toHaveLength(1);
  expect(index?.admission_digest).toBe(compositionDigest(await f.store.get(f.request.id)));
  expect(await f.build(r.options).finalize({ ...request, receipt_ref: ready.receipt_ref }, signal())).toEqual(output);
  const manifest = await f.resources.resolve(index!.manifests[0]!.ref);
  const value = JSON.parse(new TextDecoder().decode(manifest.bytes));
  expect(value.scene.layers.map((layer: { kind: string }) => layer.kind)).toEqual(["media", "raster"]);
  expect(value.planes).toHaveLength(1);
  expect(f.observations).toMatchObject({ probes: 1, videos: 1, thumbnails: 1 });
  expect((await f.sessions.get(parent.admission.task_session_id))?.document).toEqual(parent.admission.document);
  await expect(f.create().store.saveScenes({ ...index!, admission_digest: "f".repeat(64) })).rejects.toThrow("composition_prepared_scenes_conflict");
  if (process.env.ONEPIX_COMPOSITION_PREPARATION_EVIDENCE) {
    const evidenceRoot = process.env.ONEPIX_COMPOSITION_PREPARATION_EVIDENCE;
    await mkdir(evidenceRoot, { recursive: true });
    for (const [file, ref] of [["portrait.mp4", output.final_video], ["thumbnail.png", output.thumbnail]] as const) {
      const record = (await f.artifacts.list(f.request.task_id)).find(record => record.sha256 === ref.digest)!;
      await writeFile(join(evidenceRoot, file), (await f.artifacts.get(f.request.task_id, record.path))!);
    }
    await writeFile(join(evidenceRoot, "publication.json"), JSON.stringify({ output, prepared: f.prepared, scene_index: index, manifest: value, observations: f.observations, renders: r.renders(), renderer_evidence: "Existing actual development capture consumer replay; not a new Electron capture" }, null, 2) + "\n");
  }
  // The derived index cannot self-attest a forged manifest, even with matching original digests.
  const forged = await f.resources.putJson(f.request.task_id, { ...value, renderer_id: "claimed" });
  const { writeAgentRecord } = await import("../../../../packages/persistence/src/agent-record-file.js");
  await writeAgentRecord(f.root, "composition-preparations-v1", `scenes:${f.request.id}`, { ...index, manifests: [{ shot_id: "shot_1", ref: forged }] });
  await expect(f.build(r.options).finalize({ ...request, receipt_ref: ready.receipt_ref }, signal())).rejects.toThrow();
  expect(r.renders()).toBe(1); expect(f.observations).toMatchObject({ probes: 1, videos: 1, thumbnails: 1 });
}, 60000);

it(
  "exports locally edited short-drama overlays through the native authoring composition", async () => {
    const f = await integrationFixture(false, true, false, false, false, true);
    const events: string[] = [];
    const native = await nativeStyleRenderBridge({
      managedPlaneRoot: f.options.managedPlaneRoot, resources: f.resources, artifacts: f.artifacts,
      lifecycle: event => events.push(event.kind),
    });
    try {
      await f.admitParent();
      await f.initializer().prepare({ run: (await f.tasks.loadRun(f.request.task_id))! });
      const request = { task_id: f.request.task_id, input: f.prepared.input };
      const port = f.build({ bridge: native.bridge });
      await port.admit(request, signal());
      const ready = await port.reconcile(request, signal());
      if (ready.status !== "ready") throw Error("Edited short-drama composition remains pending");
      const output = await port.finalize({ ...request, receipt_ref: ready.receipt_ref }, signal());
      expect(output.work).toEqual({ id: f.request.document.id, revision: f.request.document.revision, digest: compositionDigest(f.request.document) });
      expect(compositionEvidenceSchema.parse(output.evidence).video).toMatchObject({ width: 1080, height: 1920, frames: 30 });
      expect(output.final_video.task_id).toBe(f.request.task_id);
      expect(native.captures()).toBe(4);
      const video = (await f.artifacts.list(f.request.task_id)).find(record => record.sha256 === output.final_video.digest);
      if (!video) throw Error("Edited short-drama export has no published video record");
      const bytes = await f.artifacts.get(f.request.task_id, video.path);
      expect(bytes?.length).toBe(video.size);
      expect(new TextDecoder().decode(bytes?.slice(4, 8))).toBe("ftyp");
      expect(await port.finalize({ ...request, receipt_ref: ready.receipt_ref }, signal())).toEqual(output);
      expect(native.captures()).toBe(4);
      expect((await f.artifacts.list(f.producer.admission.task_id)).some(record => record.path === "original/source.png")).toBe(true);
      const index = await f.create().store.getScenes(f.request.id);
      const scene = JSON.parse(new TextDecoder().decode((await f.resources.resolve(index!.manifests[0]!.ref)).bytes));
      const rasters = compositionSceneSchema.parse(scene.scene).layers.filter(layer => layer.kind === "raster");
      const { getPackagedStyleFont } = await import("../../../../packages/resources/src/node/style-font-loader.js");
      const artistic = getPackagedStyleFont("smiley-sans").digest;
      const cjk = getPackagedStyleFont("noto-sans-sc").digest;
      expect(rasters).toEqual(expect.arrayContaining([
        expect.objectContaining({ start_frame: 0, duration_frames: 8, text: expect.objectContaining({ measurement: expect.objectContaining({ role: "opening", content: "窗边故事\n第 3 集" }) }) }),
        expect.objectContaining({ start_frame: 22, duration_frames: 8, text: expect.objectContaining({ measurement: expect.objectContaining({ role: "ending", content: "窗边故事\n第 3 集" }) }) }),
        expect.objectContaining({ start_frame: 8, duration_frames: 12, text: expect.objectContaining({ measurement: expect.objectContaining({ role: "character", content: "林清\n记者\n回到故乡" }) }) }),
      ]));
      expect(rasters.map(layer => [layer.text?.measurement.role, layer.text?.measurement.font_digests])).toEqual([
        ["caption", [cjk]], ["opening", [artistic, cjk]], ["ending", [artistic, cjk]], ["character", [cjk]],
      ]);
    } finally { await native.close(); }
    expect(events.filter(kind => kind === "render_ready")).toHaveLength(4);
    expect(events.filter(kind => kind === "render_settled")).toHaveLength(4);
    expect(events.at(-1)).toBe("renderer_closed");
    expect(events.every(kind => ["render_started", "render_ready", "render_settled", "renderer_closed"].includes(kind))).toBe(true);
  }, 120_000,
);

it.each(["foreign-task", "changed-parent", "changed-work", "cancelled-run"])("rejects %s on original child recovery before source probing", async fault => {
  const f = await integrationFixture(), parent = await f.admitParent();
  const request = { task_id: f.request.task_id, input: f.prepared.input };
  await f.build().admit(request, signal());
  if (fault === "foreign-task") request.task_id = f.producer.admission.task_id;
  if (fault === "cancelled-run") await f.tasks.saveRun({ ...(await f.tasks.loadRun(request.task_id))!, status: "cancelled" });
  if (fault === "changed-parent" || fault === "changed-work") {
    const { writeAgentRecord } = await import("../../../../packages/persistence/src/agent-record-file.js");
    const changed = structuredClone(parent.admission);
    if (fault === "changed-parent") changed.admitted_at = "2026-09-08T00:00:01.000Z";
    else {
      changed.document.brief.objective = "Foreign original work";
      const { schema_version: _v, source, input_digest: _input, identity_digest: _identity, admitted_at: _at, intent_journal_revision: _journal, ...input } = changed;
      changed.identity_digest = compositionDigest({ kind: "direct", ...input });
    }
    await writeAgentRecord(f.root, "creation-admissions-v2", parent.admission.operation_id, changed);
  }
  await expect(f.build().reconcile(request, signal())).rejects.toThrow();
  expect(f.observations).toMatchObject({ probes: 0, videos: 0, thumbnails: 0 });
});

import { FsEventStore, FileTaskSessionStore, FileCreationJournalStore } from "@onepix/persistence";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
it.each(["current-styled", "v1-styled", "approved-unstyled", "reused-source"] as const)("verifies completed %s historical output and adopts once after source removal without execution", async policy => {
 const approved = policy === "approved-unstyled";
 // Reconstruct the exact immutable producing policy from the frozen dirty-before
 // CreationStyleSceneOwner. This fixture changes only producer budget identity;
 // its authored work has no recipe and therefore identical v1 title/layout inputs.
 const currentBudget = scenePolicy.creationSceneBudget;
 const historical = policy === "v1-styled" ? vi.spyOn(scenePolicy, "creationSceneBudget").mockImplementation(admission => ({
   ...currentBudget(admission),
   id: `creation_style_${compositionDigest({ admission: compositionDigest(admission), policy: { id: "creation-style-v1", title: "first_visual_shot", layout: "automatic" } })}`,
 })) : undefined;
 const f=await integrationFixture(approved,!approved,false,policy==="reused-source"),parent=await f.admitParent();await f.initializer().prepare({run:(await f.tasks.loadRun(f.request.task_id))!});
 const renderEvidence=!approved?await renderer(f,false):undefined;
 const request={task_id:f.request.task_id,input:f.prepared.input};await f.build(renderEvidence?.options).admit(request,signal());
 const ready=await f.build(renderEvidence?.options).reconcile(request,signal());if(ready.status!=="ready")throw Error("Original media pending");
 const output=await f.build(renderEvidence?.options).finalize({...request,receipt_ref:ready.receipt_ref},signal());
 historical?.mockRestore();
 const run={...(await f.tasks.loadRun(f.request.task_id))!,status:"completed" as const};await f.tasks.saveRun(run);
 await rm(join(f.tasksRoot,f.producer.admission.task_id,"original/source.png"));
 // Historical publication needs the proof JSON and final outputs, not uncomposed source/raster bytes.
 for(const artifact of await f.artifacts.list(f.request.task_id))if(artifact.kind==="image"&&artifact.sha256!==output.thumbnail.digest)await rm(join(f.tasksRoot,f.request.task_id,artifact.path));
 const before=await readFile(join(f.tasksRoot,f.request.task_id,"metadata.json"));
 const forbidden=()=>{throw Error("Terminal must not publish or execute");};
 const journals=new FileCompositionExecutionStore(f.root);
 const beforeJournal=await journals.lookup(request.input.intent);
 // Construct the actual host again with original stores and read ports. Any execution,
 // publication, current style selection or browser work from terminal verification fails.
 const completed=()=>f.host({resources:{resolve:f.resources.resolve.bind(f.resources),putJson:async()=>forbidden()},artifacts:{get:f.artifacts.get.bind(f.artifacts),list:f.artifacts.list.bind(f.artifacts),put:async()=>forbidden()},
  styles:{get:async()=>forbidden(),readRevision:async()=>forbidden()},catalog:{getDefault:async()=>forbidden()},runtimeResolver:async()=>forbidden(),bridge:{render:async()=>forbidden()}}).completed;
 if (policy === "approved-unstyled") {
   await f.tasks.saveRun({ ...run, status: "failed", error: { code: "WORKFLOW_FAILED", message: "Final event rejected", retryable: false } });
   await completed().verifyStoppedPublication(parent.admission, output, signal());
   await expect(completed().verifyStoppedPublication(parent.admission, { ...output, final_video: { ...output.final_video, digest: "0".repeat(64) } }, signal())).rejects.toThrow();
   await expect(completed().verify(parent.admission, output, signal())).rejects.toThrow();
   await f.tasks.saveRun({ ...run, status: "running" });
   const observed = (await f.tasks.observeRunForRecovery(run.task_id))!;
   await f.tasks.interruptObservedRun(observed, run.updated_at, async () => {}, () => {});
   expect((await f.tasks.loadRun(run.task_id))?.status).toBe("interrupted");
   await completed().verifyStoppedPublication(parent.admission, output, signal());
   await expect(completed().verify(parent.admission, output, signal())).rejects.toThrow();
   await f.tasks.saveRun(run);
 }
 expect(await completed().verify(parent.admission,output,signal())).toEqual(output);
 if (policy === "v1-styled") {
   const { historicalScenePolicy } = await import("../../src/utility/composition/historical-scene-policy.js");
   const child = (await f.store.get(f.request.id))!;
   const currentId = scenePolicy.creationSceneBudget(child).id;
   const oldId = `creation_style_${compositionDigest({ admission: compositionDigest(child), policy: { id: "creation-style-v1", title: "first_visual_shot", layout: "automatic" } })}`;
   expect(() => historicalScenePolicy(child, [oldId, currentId])).toThrow("producing scene policy differs");
   expect(() => historicalScenePolicy(child, ["creation_style_unknown"])).toThrow();
   expect(() => historicalScenePolicy(child, [`${oldId.slice(0, -1)}x`])).toThrow();
   const { creationFixture } = await import("../../../../packages/domain/test/creation-fixture.js");
   const { PipelineRecipeOwner } = await import("../../src/utility/composition/pipeline-recipe-owner.js");
   const { ImmutableTemplateBundleLoader } = await import("@onepix/resources/node");
   const { templateBundleRefSchema } = await import("@onepix/domain");
   const recipes = new PipelineRecipeOwner(new ImmutableTemplateBundleLoader(join(f.repositoryRoot, "resources")));
   const [recipe] = await recipes.prepare({ recipe: {
     bundle: templateBundleRefSchema.parse({ id: "onepix.1080x1920.video-default", version: "1.0.0", digest: "8d1fceaeacc456fe69592d2e11341c95c02e455ca58eabc9049e1d4dd1a12bfc" }),
     parameters: { title: "Explicit recipe title", text: "Prior recipe caption" },
   } }, signal());
   const document = creationFixture();
   for (const shot of document.shots) { shot.recipe = recipe!.recipe; shot.caption = "Current caption"; }
   // Persisted documents order clips in time; title allocation follows the first visual,
   // not the shots array. Recipe titles override only in the current producing policy.
   document.shots.reverse();
   const alternative = { ...child, document };
   const v1Id = `creation_style_${compositionDigest({ admission: compositionDigest(alternative), policy: { id: "creation-style-v1", title: "first_visual_shot", layout: "automatic" } })}`;
   const old = historicalScenePolicy(alternative, [v1Id]);
   const current = historicalScenePolicy(alternative, [scenePolicy.creationSceneBudget(alternative).id]);
   expect(old.text(document, document.shots[0]!)).toMatchObject({ title: null, caption: "Current caption" });
   expect(old.text(document, document.shots[2]!)).toMatchObject({ title: document.brief.title });
   expect(current.text(document, document.shots[0]!)).toMatchObject({ title: "Explicit recipe title", caption: "Current caption" });
   expect(old.budget.max_attempts).toBe(4);
   expect(current.budget.max_attempts).toBe(6);
 }
 expect(await journals.lookup(request.input.intent)).toEqual(beforeJournal);
 await expect(f.initializer().original(run)).rejects.toThrow();
 const {adoptCompletedVideo}=await import("../../src/utility/task-session/creation-output.js");
 const adopted=adoptCompletedVideo(requireVideoCreationDocument(parent.admission.document),output.final_video,output.probe);
 expect(requireVideoCreationDocument(adopted).shots).toEqual(requireVideoCreationDocument(parent.admission.document).shots);expect(requireVideoCreationDocument(adopted).timeline).toEqual(requireVideoCreationDocument(parent.admission.document).timeline);expect(requireVideoCreationDocument(adopted).audio_tracks).toEqual(requireVideoCreationDocument(parent.admission.document).audio_tracks);
 const events=new FsEventStore(f.tasksRoot);
 await events.append(f.request.task_id,{kind:"pipeline",event:{schema_version:1,sequence:0,type:"pipeline.completed",timestamp:clock.now().toISOString(),output}});
 const entry=()=>new DesktopCreationEntry({root:f.root,clock,metadata:new FileTaskSessionStore(f.root),workspaces:f.workspaces,tasks:f.tasks,artifacts:f.artifacts,events,composition:completed(),snapshots:{retainForTasks:async()=>forbidden()},kernel:{startWithAcceptance:()=>forbidden(),cancel:async()=>forbidden()}});
 expect(await entry().lookup(parent.admission)).toMatchObject({status:"succeeded",artifacts:[output.final_video]});
 await entry().controller.recover(parent.admission.task_session_id,parent.admission.operation_id);
 const state=await f.sessions.get(parent.admission.task_session_id);expect(state?.operations[0]?.status).toBe("succeeded");expect(state?.document).toEqual(adopted);
 expect(await completed().verify(parent.admission,output,signal())).toEqual(output);
 await entry().controller.recover(parent.admission.task_session_id,parent.admission.operation_id);
 expect((await f.sessions.get(parent.admission.task_session_id))?.document).toEqual(adopted);
 expect(await readFile(join(f.tasksRoot,f.request.task_id,"metadata.json"))).toEqual(before);
 // Deliberately wrong host result cannot bypass the terminal output binding in Entry.
 const wrong=completed();wrong.verify=async()=>({...output,variant:{...output.variant,revision:99}});
 const badEntry=new DesktopCreationEntry({...entry().dependencies,composition:wrong});
 await expect(badEntry.lookup(parent.admission)).rejects.toThrow("creation_completed_publication_differs");
 const {composition:_composition,...withoutComposition}=entry().dependencies;
 const absentEntry=new DesktopCreationEntry(withoutComposition);
 expect(await absentEntry.lookup(parent.admission)).toMatchObject({status:"unknown"});
 await expect(completed().verify(parent.admission,{...output,variant:{...output.variant,revision:99}},signal())).rejects.toThrow();
 const metadataPath=join(f.tasksRoot,f.request.task_id,"metadata.json");
 await writeFile(metadataPath,JSON.stringify({...JSON.parse(before.toString()),input:{forged:true}}));
 await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await writeFile(metadataPath,before);
 await f.tasks.saveRun({...run,created_at:"2026-09-08T00:00:01.000Z"});
 await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await f.tasks.saveRun(run);
 const {writeAgentRecord,recordFileName}=await import("../../../../packages/persistence/src/agent-record-file.js");
 await writeAgentRecord(f.root,"creation-admissions-v2",parent.admission.operation_id,{...parent.admission,admitted_at:"2026-09-08T00:00:01.000Z"});
 await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await writeAgentRecord(f.root,"creation-admissions-v2",parent.admission.operation_id,parent.admission);
 const preparation=await f.create().get(f.request.id);
 await writeAgentRecord(f.root,"composition-preparations-v1",f.request.id,{...preparation.preparation,variant:{...preparation.preparation.variant,revision:77}});
 await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await writeAgentRecord(f.root,"composition-preparations-v1",f.request.id,preparation.preparation);
 const bound=(await journals.lookup(request.input.intent))!;
 const commonPath=join(f.root,"composition-executions-v1",recordFileName(`execution:${request.input.intent.execution_id}`)),commonBytes=await readFile(commonPath);
 await writeAgentRecord(f.root,"composition-executions-v1",`execution:${request.input.intent.execution_id}`,{...bound,binding:{...bound.binding,scope:{kind:"project",project_id:`project_${"p".repeat(26)}`}}});
 await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await writeFile(commonPath,commonBytes);
 const sourceReceipt=bound.binding.source_receipts[0]!;const resolved=await f.resources.resolve(sourceReceipt);
 const proofPath=join(f.tasksRoot,f.request.task_id,"resources",`j${sourceReceipt.digest.slice(0,58)}.json`),proofBytes=await readFile(proofPath);
 expect(resolved.reference).toEqual(sourceReceipt);await rm(proofPath);
 await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await writeFile(proofPath,proofBytes);
 if(renderEvidence){
  const plane=bound.binding.scenes.flatMap(value=>(value as {layers:Array<{kind:string;text?:{measurement_ref:import("@onepix/domain").ResourceRef}}>}).layers).find(value=>value.kind==="raster")!;
  const measurementRef=plane.text!.measurement_ref,measurementPath=join(f.tasksRoot,f.request.task_id,"resources",`j${measurementRef.digest.slice(0,58)}.json`),measurementBytes=await readFile(measurementPath);
  await rm(measurementPath);await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await writeFile(measurementPath,measurementBytes);
 }
 const thumb=(await f.artifacts.list(f.request.task_id)).find(value=>value.sha256===output.thumbnail.digest)!;
 const thumbPath=join(f.tasksRoot,f.request.task_id,thumb.path),thumbBytes=await readFile(thumbPath);await rm(thumbPath);
 await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await writeFile(thumbPath,thumbBytes);
 const workspacePath=join(f.tasksRoot,f.request.task_id,"workspace.json"),workspaceBytes=await readFile(workspacePath);
 await writeFile(workspacePath,JSON.stringify({...JSON.parse(workspaceBytes.toString()),project_id:`project_${"p".repeat(26)}`}));
 await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await writeFile(workspacePath,workspaceBytes);
 const journal=new FileCreationJournalStore(f.root),head=await journal.readHead(parent.admission.task_session_id);
 await journal.append({schema_version:2,task_session_id:parent.admission.task_session_id,event_id:`control_${compositionDigest(`cancel_${compositionDigest(f.request.task_id).slice(0,40)}`)}`,sequence:head?.event_count??0,timestamp:clock.now().toISOString(),stage:"brief",document_revision:parent.admission.document.revision,payload:{type:"control.notice",text:"cancel"}},head?.revision??null);
 // A real cancellation request cannot erase a completed publication or reopen its effect.
 const completedState=(await f.sessions.get(parent.admission.task_session_id))!;
 const cancelled=await parent.operations.cancel({task_session_id:parent.admission.task_session_id,operation_id:parent.admission.operation_id,expected_revision:completedState.revision});
 expect(cancelled.status).toBe("succeeded");
 expect(await completed().verify(parent.admission,output,signal())).toEqual(output);
 await expect(f.initializer().original(run)).rejects.toThrow();
 expect(f.observations).toMatchObject({probes:1,videos:1,thumbnails:1});
},60000);

it.each(["styles", "catalog", "files", "bridge", "ids", "runtimeResolver"] as const)("composition host rejects absent %s dependency before work", async dependency => {
  const f = await integrationFixture();
  const invalid = { ...f.options, [dependency]: undefined } as unknown as DesktopCompositionHostOptions;
  expect(() => createDesktopCompositionHost(invalid)).toThrow(/Composition host requires/);
  expect(f.observations).toEqual({ probes: 0, videos: 0, thumbnails: 0, interruptVideo: false });
  expect(await f.store.get(f.request.id)).toBeUndefined();
});

it.each(["video", "owner", "scope", "cancel", "cancel_after_thumbnail"] as const)("rejects derivative publication after original %s changes", async change => {
 const f = await integrationFixture();
 const parent = await f.admitParent();
 await f.initializer().prepare({ run: (await f.tasks.loadRun(f.request.task_id))! });
 let altered = false;
 const port = f.build({ artifacts: {
  ...f.options.artifacts,
  put: async input => {
   const record = await f.options.artifacts.put(input);
   const boundary = change === "cancel_after_thumbnail" ? input.kind === "image" && input.path.startsWith("media/") : input.kind === "video";
   if (!boundary || altered) return record;
   altered = true;
   if (change === "video") {
    const path = join(f.tasksRoot, input.task_id, record.path), bytes = await readFile(path);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    await writeFile(path, bytes);
   } else if (change === "owner") {
    const run = (await f.tasks.loadRun(f.request.task_id))!;
    await f.tasks.saveRun({ ...run, origin: { kind: "creation", operation_id: "foreign_operation", task_session_id: parent.admission.task_session_id } });
   } else if (change === "scope") {
    const path = join(f.tasksRoot, f.request.task_id, "workspace.json");
    const workspace = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify({ ...workspace, project_id: `project_${"q".repeat(26)}` }));
   } else {
    const state = (await f.sessions.get(parent.admission.task_session_id))!;
    await parent.operations.cancel({ task_session_id: parent.admission.task_session_id, operation_id: parent.admission.operation_id, expected_revision: state.revision });
   }
   return record;
  },
 } });
 await port.admit({ task_id: f.request.task_id, input: f.prepared.input }, signal());
 await expect(port.reconcile({ task_id: f.request.task_id, input: f.prepared.input }, signal())).rejects.toThrow();
 expect(altered).toBe(true);
 expect(f.observations.videos).toBe(1);
 expect(f.observations.thumbnails).toBe(change === "cancel_after_thumbnail" ? 1 : 0);
 const journal = await new FileCompositionExecutionStore(f.root).lookup(f.prepared.input.intent);
 expect(journal?.attempts.thumbnail?.terminal_ref).toBeUndefined();
}, 30000);


it("rejects an unstyled recipe title before media encoding", async () => {
  const f = await integrationFixture(true, false, true);
  await f.admitParent();
  await f.initializer().prepare({ run: (await f.tasks.loadRun(f.request.task_id))! });
  const request = { task_id: f.request.task_id, input: f.prepared.input };
  await f.build().admit(request, signal());
  await expect(f.build().reconcile(request, signal())).rejects.toThrow(/^Creation text requires an explicitly admitted and rendered style$/u);
  expect(f.observations.videos).toBe(0);
  expect(f.observations.thumbnails).toBe(0);
});


it("cold reads all original dialogue captures and rejects wrong second, missing third or missing host receipts without rendering",async()=>{
 const f=await integrationFixture(false,true,false,false,true),parent=await f.admitParent();await f.initializer().prepare({run:(await f.tasks.loadRun(f.request.task_id))!});
 const r=await renderer(f,false),request={task_id:f.request.task_id,input:f.prepared.input};await f.build(r.options).admit(request,signal());
 const ready=await f.build(r.options).reconcile(request,signal());if(ready.status!=="ready")throw Error("Expected original dialogue publication");
 const output=await f.build(r.options).finalize({...request,receipt_ref:ready.receipt_ref},signal());await f.tasks.saveRun({... (await f.tasks.loadRun(f.request.task_id))!,status:"completed"});
 const forbidden=async()=>{throw Error("Cold read must not publish or render");};
 const completed=()=>f.host({resources:{resolve:f.resources.resolve.bind(f.resources),putJson:forbidden},artifacts:{get:f.artifacts.get.bind(f.artifacts),list:f.artifacts.list.bind(f.artifacts),put:forbidden},bridge:{render:forbidden},runtimeResolver:forbidden,styles:{get:forbidden,readRevision:forbidden}}).completed;
 expect(r.renders()).toBe(3);expect(await completed().verify(parent.admission,output,signal())).toEqual(output);
 const binding=(await new FileCompositionExecutionStore(f.root).lookup(request.input.intent))!.binding;
 const scene=binding.scenes[0] as import("@onepix/media").CompositionScene,planes=scene.layers.filter(layer=>layer.kind==="raster");expect(planes.map(plane=>plane.text?.measurement.schema_version===2?plane.text.measurement.utterance_id:undefined)).toEqual(["A1","B2","A3"]);
 const manifestRef=binding.scene_receipts[0]!,manifestResource=await f.resources.resolve(manifestRef),manifest=JSON.parse(new TextDecoder().decode(manifestResource.bytes));
 const pathFor=(ref:import("@onepix/domain").ResourceRef)=>join(f.tasksRoot,f.request.task_id,"resources",`j${ref.digest.slice(0,58)}.json`);
 for(const ref of [planes[1]!.text!.measurement_ref,manifest.planes[2].host_receipt_ref]){
  const path=pathFor(ref),bytes=await readFile(path);await rm(path);await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await writeFile(path,bytes);
 }
 const path=pathFor(planes[1]!.text!.measurement_ref),bytes=await readFile(path),wrong=JSON.parse(bytes.toString());wrong.utterance_id="A1";await writeFile(path,JSON.stringify(wrong));await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await writeFile(path,bytes);
 const manifestPath=pathFor(manifestRef),manifestBytes=await readFile(manifestPath);manifest.planes.pop();await writeFile(manifestPath,JSON.stringify(manifest));await expect(completed().verify(parent.admission,output,signal())).rejects.toThrow();await writeFile(manifestPath,manifestBytes);
 expect(await completed().verify(parent.admission,output,signal())).toEqual(output);expect(r.renders()).toBe(3);
},60000);
