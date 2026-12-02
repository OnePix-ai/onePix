import {tmpdir} from "node:os";
import {createHash,randomUUID} from "node:crypto";
import { cp, mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { expect, it, vi } from "vitest";
import { canonicalCreationValue, createStandardInput } from "@onepix/application";
import { templateBundleRefSchema, pipelineCheckpointSchema, styleSourceBodySchema } from "@onepix/domain";
import { compositionSceneSchema } from "@onepix/media";
import { FileResourceIntentAdmissionStore, FileResourceOwnerRepository, FileStylePreviewTaskOwner, FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, FsArtifactStore, TaskResourceStore } from "@onepix/persistence";
import { harness, taskId } from "../../../../packages/media/test/composition-fixture.js";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import * as preparation from "../../src/utility/resources/system-style-preparation.js";
import { nativeStyleRenderBridge } from "./native-style-render-bridge.js";
import { createDesktopStyleResourceServices } from "../../../../packages/node-engine/src/internal/utility/resources/host.js";
import { loadPackagedCreationResources } from "../../../../packages/node-engine/src/internal/utility/resources/packaged-inventory.js";
import { DesktopStylePreviewCases } from "../../../../packages/node-engine/src/internal/utility/resources/style-preview-cases.js";

// Use the real packaged source revisions and repositories. Unrelated knowledge
// indexing and skill startup do not participate in explicit style previews.
async function previewSources(root: string, resourcesRoot: string) {
 const inventory = await loadPackagedCreationResources({root,resourcesRoot});
 const isSystemId = inventory.isSystemId;
 const repository = new FileResourceOwnerRepository({root,kind:"style",body:styleSourceBodySchema,...inventory.repositoryOptions("style",styleSourceBodySchema)});
 const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
 return {
  inventory,
  repositories: {style:repository},
  bytesDigest: {digest: async (bytes: Uint8Array) => digest(bytes)},
  ownerDependencies: {style:{repository,isSystemId,
   admissions:new FileResourceIntentAdmissionStore({root,kind:"style",body:styleSourceBodySchema,isSystemId}),
   digests:{digest:async (value:unknown)=>digest(canonicalCreationValue(value))},
  }},
 };
}

it.each(["human-short", "scene-long-zh", "short-drama-presentation"] as const)("renders the %s local case through native Chromium and verifies its cache after restart",async(id)=>{
 let h:Awaited<ReturnType<typeof harness>>|undefined,native:Awaited<ReturnType<typeof nativeStyleRenderBridge>>|undefined,passed=false;
 let stage = "initialize FFmpeg fixture";
 const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(Error("case_preview_deadline")),330000);
 try{
  h=await harness();stage="load packaged style sources";
  const root=join(h.root,"owners"),tasksRoot=join(h.root,"tasks"),clock={now:()=>new Date("2026-10-16T00:00:00Z")},resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock);
  const sources=await previewSources(root,resolve("resources"));
  stage="initialize Chromium renderer";
  await mkdir(join(h.root,"case-planes"));const managedPlaneRoot=await realpath(join(h.root,"case-planes"));native=await nativeStyleRenderBridge({managedPlaneRoot,artifacts,resources});
  let taskIds=0,renders=0;
  const options={root,tasksRoot,sources,resourcesRoot:resolve("resources"),managedPlaneRoot,resources,artifacts,projects:{get:async()=>undefined},runtime:h.runtime,utilityRoot:h.root,clock,ids:{nextTaskId:()=>`task_${String(++taskIds).padStart(26,"c")}`,nextRenderRequestId:()=>`render_${String(++renders).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(renders).padStart(26,"0")}`},bridge:native.bridge,resolveStyleExecution:async()=>({signal:controller.signal})};
  const openPreviews = (ids:typeof options.ids) => {
   const taskOwner=new FileStylePreviewTaskOwner({...options,ids});
   const {projections}=createDesktopStyleResourceServices({...options,ids,taskOwner});
   return new DesktopStylePreviewCases({root,sources,taskOwner,projections,resources});
  };
  const previews=openPreviews(options.ids);
  const ref=(await sources.inventory.headers()).find(value=>value.metadata.ref.id==="onepix-neutral")!.metadata.ref;
  const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_case_native",timestamp:clock.now().toISOString()},sample={schema_version:1 as const,id,aspect:"9:16" as const};
  const before=await sources.inventory.read(ref),check=async()=>controller.signal.throwIfAborted();
  expect(await previews.read(context,ref,sample,controller.signal,check)).toBeUndefined();expect(renders).toBe(0);expect(taskIds).toBe(0);
  stage="render and publish preview";
  expect(await previews.prepare(context,ref,sample,controller.signal,check)).toEqual({state:"ready",issues:[]});const count=renders;expect(count).toBeGreaterThan(0);
  const media=await previews.read(context,ref,sample,controller.signal,check);expect(media?.admission.request.sample).toEqual(sample);
  if (id === "short-drama-presentation") {
   const original = await resources.resolve(media!.scene_manifest, controller.signal);
   const scene = compositionSceneSchema.parse(JSON.parse(new TextDecoder().decode(original.bytes)).scene);
   expect(scene.layers.flatMap(plane => plane.kind === "raster" && plane.text ? [{ role: plane.text.measurement.role, start: plane.start_frame, frames: plane.duration_frames }] : [])).toEqual([
    { role: "caption", start: 0, frames: 180 },
    { role: "opening", start: 0, frames: 50 },
    { role: "character", start: 56, frames: 60 },
    { role: "ending", start: 126, frames: 54 },
   ]);
  }
  stage="verify the persisted preview after restart";
  const reopened=openPreviews({...options.ids,nextTaskId:()=>{throw Error("Cached browsing cannot create another task");}});
  expect(await reopened.prepare({...context,operation_id:"resource_operation_case_native_reopen"},ref,sample,controller.signal,check)).toEqual({state:"ready",issues:[]});expect(renders).toBe(count);expect(taskIds).toBe(1);expect(await sources.inventory.read(ref)).toEqual(before);passed=true;
 }catch(cause){
  throw new Error(`Could not ${stage} for ${id}`,{cause});
 }finally{
  clearTimeout(deadline);controller.abort();await native?.close();
  if(h){
   if(!passed){const destination=resolve("test-results/native-evidence",`style-case-failed-${randomUUID()}`);await mkdir(destination,{recursive:true});await cp(h.root,destination,{recursive:true});console.log(`Preserved local style case evidence: ${destination}`);}
   await rm(h.root,{recursive:true,force:true});
  }
 }
},360000);

it("builtin style: effective source does not require a preview",async({signal})=>{
 const h={root:await mkdtemp(join(tmpdir(),"onepix-style-source-"))};let owner:preparation.DesktopSystemStylePreparation|undefined;
 try{
  const root=join(h.root,"owners"),tasksRoot=join(h.root,"tasks"),clock={now:()=>new Date("2026-10-22T00:00:00Z")};
  const tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),checkpoints=new FsCheckpointStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock),resources=new TaskResourceStore(tasksRoot);
  const sources=await createDesktopCreationResourceSources({root,resourcesRoot:resolve("resources"),now:()=>clock.now().toISOString(),signal,deferredKnowledgeSignal:signal,policyKeys:{knowledge:"a".repeat(64),style:"b".repeat(64),skill:"c".repeat(64)}});
  const run={schema_version:1 as const,task_id:taskId,pipeline_id:"standard" as const,pipeline_version:"1.0.0" as const,origin:{kind:"standalone" as const},provider_invocation_scope:"direct" as const,status:"running" as const,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()};
  await tasks.saveRun(run);await workspaces.create({schema_version:1,task_id:taskId,display_title:"Source ready",output_policy:"global",created_at:run.created_at,updated_at:run.created_at});
  const input=createStandardInput({schema_version:2,mode:"fixed",text:"Local source",visual:{mode:"none"},text_selection:{model_id:"fixture",profile_id:"provider_profile_01j00000000000000000000000",provider_id:"fixture"},authoring:{schema_version:1,narration:false,visual_kind:"image"}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)})});
  const request={schema_version:1,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,input};
  const checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id:taskId,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,original_request:request,request_sha256:compositionDigest(request),completed_stage:null,next_stage:"setup_environment",context:{input},external_task_refs:{},updated_at:run.created_at});await checkpoints.save(checkpoint);
  const planes=join(h.root,"planes");await mkdir(planes);const render=vi.fn(async()=>{throw Error("No implicit preview");});
  owner=new preparation.DesktopSystemStylePreparation({root,tasksRoot,sources,tasks,workspaces,checkpoints,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),artifacts,resources,projects:{get:async()=>undefined},runtime:async()=>{throw Error("No implicit FFmpeg");},utilityRoot:h.root,clock,ids:{nextTaskId:()=>{throw Error("No implicit preview task");},nextRenderRequestId:()=>"render_local",nextCorrelationId:()=>"correlation_local"},bridge:{render}});
  const selected=await owner.prepare(taskId,new AbortController().signal);
  expect(selected.style.id).toBe("onepix-neutral");expect(selected.operation_id).toBeUndefined();expect(render).not.toHaveBeenCalled();
  const saved=await sources.inventory.read(selected.style);expect(saved?.state.status.effective_ref).toEqual(selected.style);expect(saved?.state.status.projection.state).toBe("not_required");
  await owner.verifyChoice({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,origin:run.origin,provider_invocation_scope:run.provider_invocation_scope},request as import("@onepix/domain").PipelineRequestV1,selected.style,new AbortController().signal);
  const styleContext={...checkpoint.context,prepared_style:selected.style};await checkpoints.save({...checkpoint,next_stage:"plan_visuals",context:styleContext});
  const plan=await owner.resolvePlan({task_id:taskId,pipeline_id:"standard",context:styleContext,shots:[{id:"shot1",kind:"video",existing:false,locked:false}]},new AbortController().signal);
  expect(plan.root).toEqual(selected.style);expect(plan.task_slots.layout.ref?.id).toBe("onepix-neutral.layout");expect(plan.task_slots.brand.ref?.id).toBe("onepix-neutral.brand");
  const brand=plan.sources.find(source=>source.metadata.ref.id==="onepix-neutral.brand")!;expect(brand.body.schema_version===2&&brand.body.style_type==="brand"?brand.body.spec.fonts.map(font=>font.kind==="packaged"?font.id:font.family):[]).toEqual(["noto-sans","noto-sans-sc"]);
  expect(plan.shots[0]?.slots.layout.ref).toEqual(plan.task_slots.layout.ref);expect(render).not.toHaveBeenCalled();
  await checkpoints.save({...checkpoint,request_sha256:"f".repeat(64)});await expect(owner.prepare(taskId,new AbortController().signal)).rejects.toThrow("request_mismatch");
 }finally{await owner?.close();await rm(h.root,{recursive:true,force:true});}
},120_000);
