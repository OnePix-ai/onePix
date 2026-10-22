import {tmpdir} from "node:os";
import {randomUUID} from "node:crypto";
import { cp, mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createStandardInput } from "@onepix/application";
import { templateBundleRefSchema, pipelineCheckpointSchema } from "@onepix/domain";
import { FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, FsArtifactStore, TaskResourceStore } from "@onepix/persistence";
import { harness, taskId } from "../../../../packages/media/test/composition-fixture.js";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import * as preparation from "../../src/utility/resources/system-style-preparation.js";
import { nativeStyleRenderBridge } from "./native-style-render-bridge.js";
it("renders one explicit local case through native Chromium, reads its cache after restart and leaves resource availability unchanged",async()=>{
 const h=await harness();let native:Awaited<ReturnType<typeof nativeStyleRenderBridge>>|undefined,host:preparation.DesktopSystemStylePreparation|undefined,passed=false;
 const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(Error("case_preview_deadline")),120000);
 try{
  const root=join(h.root,"owners"),tasksRoot=join(h.root,"tasks"),clock={now:()=>new Date("2026-10-16T00:00:00Z")},resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock);
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"a".repeat(64),style:"b".repeat(64),skill:"c".repeat(64)}});
  await mkdir(join(h.root,"case-planes"));const managedPlaneRoot=await realpath(join(h.root,"case-planes"));native=await nativeStyleRenderBridge({managedPlaneRoot,artifacts,resources});
  let taskIds=0,renders=0;
  const options={root,tasksRoot,sources,tasks:new FsTaskStore(tasksRoot),workspaces:new FsTaskWorkspaceStore(tasksRoot),checkpoints:new FsCheckpointStore(tasksRoot),resourcesRoot:resolve("resources"),managedPlaneRoot,resources,artifacts,projects:{get:async()=>undefined},runtime:h.runtime,utilityRoot:h.root,clock,ids:{nextTaskId:()=>`task_${String(++taskIds).padStart(26,"c")}`,nextRenderRequestId:()=>`render_${String(++renders).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(renders).padStart(26,"0")}`},bridge:native.bridge};
  host=new preparation.DesktopSystemStylePreparation(options);
  const ref=(await sources.inventory.headers()).find(value=>value.metadata.ref.id==="onepix-neutral")!.metadata.ref;
  const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_case_native",timestamp:clock.now().toISOString()},sample={schema_version:1 as const,id:"human-short" as const,aspect:"9:16" as const};
  const before=await sources.inventory.read(ref),check=async()=>controller.signal.throwIfAborted();
  expect(await host.previewCases.read(context,ref,sample,controller.signal,check)).toBeUndefined();expect(renders).toBe(0);expect(taskIds).toBe(0);
  expect(await host.previewCases.prepare(context,ref,sample,controller.signal,check)).toEqual({state:"ready",issues:[]});const count=renders;expect(count).toBeGreaterThan(0);
  const media=await host.previewCases.read(context,ref,sample,controller.signal,check);expect(media?.admission.request.sample).toEqual(sample);
  await host.close();host=new preparation.DesktopSystemStylePreparation({...options,ids:{...options.ids,nextTaskId:()=>{throw Error("Cached browsing cannot create another task");}}});
  expect(await host.previewCases.prepare({...context,operation_id:"resource_operation_case_native_reopen"},ref,sample,controller.signal,check)).toEqual({state:"ready",issues:[]});expect(renders).toBe(count);expect(taskIds).toBe(1);expect(await sources.inventory.read(ref)).toEqual(before);passed=true;
 }finally{
  clearTimeout(deadline);controller.abort();await host?.close();await native?.close();
  if(!passed){const destination=resolve("test-results/native-evidence",`style-case-failed-${randomUUID()}`);await mkdir(destination,{recursive:true});await cp(h.root,destination,{recursive:true});console.log(`Preserved local style case evidence: ${destination}`);}
  await rm(h.root,{recursive:true,force:true});
 }
},150000);

it("builtin style: effective source does not require a preview",async()=>{
 const h={root:await mkdtemp(join(tmpdir(),"onepix-style-source-"))};let owner:preparation.DesktopSystemStylePreparation|undefined;
 try{
  const root=join(h.root,"owners"),tasksRoot=join(h.root,"tasks"),clock={now:()=>new Date("2026-10-22T00:00:00Z")};
  const tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),checkpoints=new FsCheckpointStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock),resources=new TaskResourceStore(tasksRoot);
  const sources=await createDesktopCreationResourceSources({root,resourcesRoot:resolve("resources"),now:()=>clock.now().toISOString(),signal:new AbortController().signal,policyKeys:{knowledge:"a".repeat(64),style:"b".repeat(64),skill:"c".repeat(64)}});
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
});
