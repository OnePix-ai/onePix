import { requireVideoCreationDocument } from "@onepix/domain";
import {expect,it,vi} from "vitest";
import * as filesystem from "node:fs/promises";
vi.mock("node:fs/promises",async importOriginal=>{const actual=await importOriginal<typeof import("node:fs/promises")>();return {...actual,lstat:vi.fn(actual.lstat)};});
import {z} from "zod";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {pipelineRunCompositionIdentitySchema} from "@onepix/application";
import {artifactRecordSchema,artifactRefSchema,pipelineCheckpointSchema} from "@onepix/domain";
import {standardContextSchema} from "@onepix/pipelines";
import {standardAuthoredWork} from "@onepix/pipelines/composition-sources";
import {FileCompositionExecutionStore,FilePipelineRunCompositionStore} from "@onepix/persistence";
import {CompositionExecutionService,type VerifiedCompositionThumbnail} from "../../../../packages/node-engine/src/internal/utility/media/composition-execution-service.js";
import {DesktopPipelineRunCompositionPort} from "../../../../packages/node-engine/src/internal/utility/composition/full-pipeline-port.js";
import {verifyFinalProductionTiming} from "../../../../packages/node-engine/src/internal/utility/composition/final-production-timing.js";
import {finalTimingFixture,digest} from "./final-production-timing-fixture.js";
const signal=()=>new AbortController().signal;
it("authenticates the original native video size separately from the final timing canvas", async () => {
 const f = await finalTimingFixture({videoSize:{width:720,height:1280}});
 try {
  const timing = await new DesktopPipelineRunCompositionPort(f.options).resolveFinalTiming({
   task_id:f.taskId,pipeline_id:"standard",context:f.checkpoint.context,
  },signal());
  expect(timing).toBeDefined();
  expect(standardAuthoredWork(standardContextSchema.parse({...f.checkpoint.context,final_timing:timing})).brief.output)
    .toMatchObject({width:1080,height:1920});
 } finally { await f.close(); }
});
it.each(["approved","existing","locked","source-audio","reviewed-clock"] as const)("keeps short narration on the existing %s clock path",async kind=>{const f=await finalTimingFixture();try{
 const context=standardContextSchema.parse(f.checkpoint.context);
 if(kind==="approved")f.admission.source={kind:"approved_plan",plan_revision:1} as never;
 if(kind==="existing")requireVideoCreationDocument(f.admission.document).shots.push(structuredClone(requireVideoCreationDocument(f.state.document).shots[0]!));
 if(kind==="locked")context.production_plan!.document.shots[0]!.locked.duration=true;
 if(kind==="source-audio")context.production_plan!.effective.shots[0]!.source_audio={locked:false,gain:1} as never;
 if(kind==="reviewed-clock"){context.production_plan!.document.shots[0]!.duration_frames--;context.production_plan!.document.timeline.clips[0]!.duration_frames--;}
 f.admission.identity_digest=digest(creationAdmissionIdentity(f.admission));
 const timing=await new DesktopPipelineRunCompositionPort(f.options).resolveFinalTiming({task_id:f.taskId,pipeline_id:"standard",context:JSON.parse(JSON.stringify(context))},signal());
 expect(timing).toBeUndefined();expect(f.probe).not.toHaveBeenCalled();expect(f.puts).not.toHaveBeenCalled();
 if(kind==="approved"||kind==="existing"){context.inventory[0]!.probe!.format.duration=1;expect(standardAuthoredWork(context).brief.output.duration_frames).toBe(150);}
 }finally{await f.close();}});
it.each(["missing","bytes","header","foreign-task","extra-field"] as const)("rejects a %s successful text result before measuring media",async defect=>{const f=await finalTimingFixture();try{
 const call={...f.state.operations[0]!.provider_calls![0]!,id:"provider_original_text",capability:"text" as const,request_digest:"f".repeat(64)};
 const body={schema_version:1,kind:"creation-provider-result",call_id:call.id,request_digest:call.request_digest,provider_task_id:f.taskId,provider_snapshot_digest:f.admission.provider_snapshot!.digest,output:{text:"Original"}};
 if(defect==="header")body.request_digest="e".repeat(64);if(defect==="foreign-task")body.provider_task_id="task_foreign";
 call.result_ref=f.resource(defect==="extra-field"?{...body,untrusted:true}:body,"x");f.state.operations[0]!.provider_calls!.push(call);
 if(defect==="missing")f.resources.delete(call.result_ref.id);if(defect==="bytes")(f.resources.get(call.result_ref.id) as {bytes:Uint8Array}).bytes[0]=255;
 await expect(new DesktopPipelineRunCompositionPort(f.options).verifyCompletedProduction(f.taskId,signal())).rejects.toBeDefined();expect(f.probe).not.toHaveBeenCalled();expect(f.puts).not.toHaveBeenCalled();
 }finally{await f.close();}});
async function retained(){const f=await finalTimingFixture(),port=new DesktopPipelineRunCompositionPort(f.options),timing=(await port.resolveFinalTiming({task_id:f.taskId,pipeline_id:"standard",context:f.checkpoint.context},signal()))!,verified=await verifyFinalProductionTiming(f.options,timing,z.record(z.string(),z.json()).parse({...f.checkpoint.context,final_timing:timing}),signal());
 const identity=pipelineRunCompositionIdentitySchema.parse(f.owner.run),id=`pipeline_${digest(identity)}`,owner={...f.owner,id,phase:{kind:"final"},checkpoint:verified.checkpoint,checkpoint_digest:digest(verified.checkpoint),document:verified.document,document_digest:digest(verified.document)};
 f.ownerRead.mockImplementation(async value=>(value.endsWith("_storyboard")?f.owner:owner) as never);return {...f,port,timing,verified,finalOwner:owner};}
it.each(["cleared","replaced"] as const)("reads an original completed timing receipt after the current phase is %s",async mode=>{const f=await retained();try{
 f.run.status="completed";f.state.operations[0]!.status="succeeded";f.state.document={...f.verified.document,revision:f.verified.document.revision+1,shots:[],timeline:{clips:[]}};f.options.checkpoints.load=async()=>undefined;
 if(mode==="cleared")delete f.state.production_phase;else f.state.production_phase={...f.state.production_phase!,proof:{...f.state.production_phase!.proof,task_id:"task_later_generation"}};
 const before=f.intent.mock.calls.length;await expect(verifyFinalProductionTiming(f.options,f.timing,f.verified.checkpoint.context,signal(),true)).resolves.toMatchObject({document:f.verified.document});expect(f.intent).toHaveBeenCalledTimes(before);
 await expect(verifyFinalProductionTiming(f.options,f.timing,f.verified.checkpoint.context,signal(),false)).rejects.toBeDefined();
 }finally{await f.close();}});
it("rejects a historical timing receipt without its exact immutable final owner",async()=>{const f=await retained();try{f.run.status="completed";f.state.operations[0]!.status="succeeded";delete f.state.production_phase;f.finalOwner.document_digest="e".repeat(64);await expect(verifyFinalProductionTiming(f.options,f.timing,f.verified.checkpoint.context,signal(),true)).rejects.toBeDefined();}finally{await f.close();}});
it.each(["valid","changed-context","changed-publication"] as const)("authenticates a %s finalize checkpoint from the retained produced owner",async defect=>{const f=await retained();let lookup,terminal,publication;try{
 const final=artifactRefSchema.parse({schema_version:1,task_id:f.taskId,id:`art_${"f".repeat(26)}`,kind:"video",digest:"f".repeat(64)}),ref=f.resource({kind:"final-publication"},"q"),work=f.resource(f.verified.document,"w"),probe={format:{duration:8.567,format_name:"mov,mp4"},streams:[{codec_type:"video",codec_name:"h264",width:1080,height:1920}]},record={...f.records[1]!,path:`assets/${final.id}.mp4`,size:999,sha256:final.digest};
 const thumbnailArtifact=artifactRefSchema.parse({schema_version:1,task_id:f.taskId,id:`art_${"h".repeat(26)}`,kind:"image",digest:"a".repeat(64)});
 const thumbnail:VerifiedCompositionThumbnail={artifact:thumbnailArtifact,record:artifactRecordSchema.parse({...record,kind:"image",path:`assets/${thumbnailArtifact.id}.png`,sha256:thumbnailArtifact.digest}),image:{width:1080,height:1920,hasAlpha:false},capture_ref:ref,receipt_ref:ref};
 const context=standardContextSchema.parse({...f.verified.checkpoint.context,final_video:final,final_probe:probe,composition:{document:f.verified.document,owner_id:f.finalOwner.id,receipt_ref:ref,work_ref:work},inventory:[...(f.verified.checkpoint.context.inventory as unknown[]),{artifact:final,frame_index:null,operation:"final",path:record.path,size_bytes:record.size}],progress:{completed_work:1,total_work:1}}),active=pipelineCheckpointSchema.parse({...f.verified.checkpoint,completed_stage:"post_production",next_stage:"finalize",context});
 f.options.checkpoints.load=async()=>active;f.run.status="failed";
 if(defect==="changed-context")active.context.title="Injected";
 const binding={owner_digest:digest(f.finalOwner),document:f.finalOwner.document,document_digest:digest(f.finalOwner.document),work_ref:work};
 lookup=vi.spyOn(FileCompositionExecutionStore.prototype,"lookup").mockResolvedValue({binding} as never);terminal=vi.spyOn(FilePipelineRunCompositionStore.prototype,"getPublication").mockResolvedValue({schema_version:1,id:f.finalOwner.id,owner_digest:digest(f.finalOwner),receipt_ref:ref} as never);publication=vi.spyOn(CompositionExecutionService.prototype,"verifyPublished").mockImplementation(async()=>{if(defect==="changed-publication")throw Error("changed final bytes");return {binding,video:{artifact:final,record,probe},thumbnail,receipt_ref:ref} as never;});
 const result=f.port.verifyCompletedProduction(f.taskId,signal());if(defect==="valid"){await expect(result).resolves.toMatchObject({checkpoint_digest:digest(active)});expect(publication).toHaveBeenCalledOnce();}else await expect(result).rejects.toBeDefined();
 }finally{lookup?.mockRestore();terminal?.mockRestore();publication?.mockRestore();await f.close();}});
it.each(["unchanged","remounted"] as const)("keeps public completed-work and quality reads available after a later manual generation clears its phase with %s disk identity",async disk=>{
 const f=await retained();let lookup,terminal,publication,stat;try{
  const creation={operation_id:f.admission.operation_id,task_session_id:f.admission.task_session_id,admission_digest:digest(f.admission),identity_digest:f.admission.identity_digest,input_digest:f.admission.input_digest,source_kind:f.admission.source.kind};f.owner.snapshots.creation=creation;f.finalOwner.snapshots.creation=creation;
  f.run.status="completed";f.state.operations[0]!.status="succeeded";delete f.state.production_phase;f.state.document={...f.verified.document,revision:f.verified.document.revision+1,shots:[],timeline:{clips:[]}};f.options.checkpoints.load=async()=>undefined;
  const ref=f.resource({kind:"terminal"},"q"),binding={owner_digest:digest(f.finalOwner),document:f.finalOwner.document,document_digest:digest(f.finalOwner.document)};
  lookup=vi.spyOn(FileCompositionExecutionStore.prototype,"lookup").mockResolvedValue({binding} as never);terminal=vi.spyOn(FilePipelineRunCompositionStore.prototype,"getPublication").mockResolvedValue({schema_version:1,id:f.finalOwner.id,owner_digest:digest(f.finalOwner),receipt_ref:ref} as never);publication=vi.spyOn(CompositionExecutionService.prototype,"verifyPublished").mockResolvedValue({binding} as never);
  if(disk==="remounted"){const original=(await vi.importActual<typeof filesystem>("node:fs/promises")).lstat;stat=vi.spyOn(filesystem,"lstat").mockImplementation(async(...args)=>{const value=await original(...args);return new Proxy(value,{get(target,key,receiver){return key==="dev"?Number(target.dev)+1:Reflect.get(target,key,receiver);}}) as never;});}
  await expect(f.port.readCompletedWork(f.taskId,signal())).resolves.toEqual(f.verified.document);
  await expect(f.port.readQualityPublication(f.finalOwner.id,signal())).resolves.toMatchObject({owner:f.finalOwner});expect(publication).toHaveBeenCalledTimes(2);
 }finally{stat?.mockRestore();lookup?.mockRestore();terminal?.mockRestore();publication?.mockRestore();await f.close();}
});
it("keeps the runtime directory fence for fresh timing verification after a remount",async()=>{
 const f=await retained();let stat;try{
  await expect(verifyFinalProductionTiming(f.options,f.timing,f.verified.checkpoint.context,signal(),false)).resolves.toBeDefined();
  const original=(await vi.importActual<typeof filesystem>("node:fs/promises")).lstat;
  stat=vi.spyOn(filesystem,"lstat").mockImplementation(async(...args)=>{const value=await original(...args);return new Proxy(value,{get(target,key,receiver){return key==="dev"?Number(target.dev)+1:Reflect.get(target,key,receiver);}}) as never;});
  const writes=f.puts.mock.calls.length;
  await expect(verifyFinalProductionTiming(f.options,f.timing,f.verified.checkpoint.context,signal(),false)).rejects.toBeDefined();
  expect(f.puts).toHaveBeenCalledTimes(writes);
 }finally{stat?.mockRestore();await f.close();}
});
it.each(["running","awaiting_review","completed"] as const)("keeps published storyboard %s reads fenced before they can authorize production",async status=>{
 const f=await finalTimingFixture();let stat,terminal;try{
  f.run.status=status;const ref=f.resource({kind:"storyboard-terminal"},"q");
  terminal=vi.spyOn(FilePipelineRunCompositionStore.prototype,"getPublication").mockResolvedValue({schema_version:1,id:f.owner.id,owner_digest:digest(f.owner),receipt_ref:ref} as never);
  const original=(await vi.importActual<typeof filesystem>("node:fs/promises")).lstat;
  stat=vi.spyOn(filesystem,"lstat").mockImplementation(async(...args)=>{const value=await original(...args);return new Proxy(value,{get(target,key,receiver){return key==="dev"?Number(target.dev)+1:Reflect.get(target,key,receiver);}}) as never;});
  await expect(new DesktopPipelineRunCompositionPort(f.options).readStoryboardPublication(f.owner.id,signal())).rejects.toThrow("pipeline_composition_original_binding_conflict");
  expect(f.puts).not.toHaveBeenCalled();
 }finally{stat?.mockRestore();terminal?.mockRestore();await f.close();}
});
it.each(["workspace","media"] as const)("still rejects changed historical %s evidence",async defect=>{
 const f=await retained();try{
  f.run.status="completed";f.state.operations[0]!.status="succeeded";delete f.state.production_phase;f.options.checkpoints.load=async()=>undefined;
  if(defect==="workspace"){const original=f.options.workspaces.load;f.options.workspaces.load=async id=>({...await original(id),display_title:"Changed metadata"}) as never;}
  else {const [id]=f.bytesById.keys();f.bytesById.set(id!,new Uint8Array([255]));}
  await expect(verifyFinalProductionTiming(f.options,f.timing,f.verified.checkpoint.context,signal(),true)).rejects.toBeDefined();
 }finally{await f.close();}
});
