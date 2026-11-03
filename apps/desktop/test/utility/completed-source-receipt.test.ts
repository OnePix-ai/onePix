import {createHash} from "node:crypto";
import {mkdtemp,mkdir,lstat,realpath,readdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {createStandardInput,pipelineSourceMaterializationSchema} from "@onepix/application";
import {FilePipelineSourceStore} from "@onepix/persistence";
import {resourceRefSchema,templateBundleRefSchema} from "@onepix/domain";
import {DesktopPipelineSourceOwner} from "../../src/utility/composition/pipeline-source-owner.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
const roots:string[]=[],signal=new AbortController().signal,hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
afterEach(async()=>{vi.restoreAllMocks();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function fixture(){
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-completed-source-")));roots.push(root);
 const task_id=`task_${"a".repeat(26)}`,task_session_id=`task_session_${"s".repeat(26)}`,now="2026-11-02T00:00:00Z",bytes=new Uint8Array([1,2,3,4]),digest=hash(bytes),ref=resourceRefSchema.parse({schema_version:1,task_id,id:`res_${"r".repeat(26)}`,digest});
 const input=createStandardInput({schema_version:2,mode:"fixed",text:"Original locked source",text_selection:{provider_id:"fixture",profile_id:`provider_profile_${"p".repeat(26)}`,model_id:"text"},visual:{mode:"none"},authoring:{schema_version:1,narration:false,visual_kind:"video",shots:[{id:"video",visual_kind:"video",source:ref,duration_frames:120,source_audio:{gain:.6,locked:true}}]}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)})});
 const request={schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input},run={task_id,pipeline_id:"standard",pipeline_version:"1.0.0",created_at:now,provider_invocation_scope:"direct",origin:{kind:"creation",operation_id:"producer",task_session_id}},selection={kind:"task-resource",ref},id=`source_${compositionDigest([run,"storyboard",selection,"video"])}`;
 const artifact={schema_version:1,task_id,id:`art_${compositionDigest(id).slice(0,26)}`,kind:"video",digest},record={schema_version:1,task_id,path:`assets/${artifact.id}.mp4`,kind:"video",sha256:digest,size:bytes.length,created_at:now};
 await mkdir(join(root,task_id));const path=await realpath(join(root,task_id)),stat=await lstat(path),workspace={schema_version:1,task_id,display_title:"Original",output_policy:"global",created_at:now,updated_at:now};
 const parent={task_id,task_session_id,operation_id:"producer",scope:"global",request,input_digest:compositionDigest(request)},checkpoint={schema_version:1,task_id,pipeline_id:"standard",pipeline_version:"1.0.0",request_sha256:parent.input_digest,original_request:request,completed_stage:"initialize_storyboard",next_stage:"prepare_production",context:{task_id,input},external_task_refs:{},updated_at:now};
 const proof=pipelineSourceMaterializationSchema.parse({schema_version:1,id,phase:"storyboard",run,request,request_digest:parent.input_digest,checkpoint,checkpoint_digest:compositionDigest(checkpoint),workspace,workspace_root_digest:compositionDigest({path,dev:stat.dev,ino:stat.ino}),selection,source:{kind:"task-resource",ref,display_name:"Original.mp4",media_type:"video/mp4",size:bytes.length},intended:{artifact,path:record.path},creation_proof:{operation_id:"producer",admission_digest:compositionDigest(parent)}});
 const receiptBytes=new TextEncoder().encode(JSON.stringify({schema_version:1,kind:"pipeline-source",id,owner_digest:compositionDigest(proof)})),receipt=resourceRefSchema.parse({...ref,id:`res_${"q".repeat(26)}`,digest:hash(receiptBytes)});
 const publication={schema_version:1,id,owner_digest:compositionDigest(proof),artifact,record,source_receipt:receipt,probe:null};
 const effects:unknown[]=[],get=vi.spyOn(FilePipelineSourceStore.prototype,"get").mockResolvedValue(proof),published=vi.spyOn(FilePipelineSourceStore.prototype,"publication").mockResolvedValue(publication as never);
 vi.spyOn(FilePipelineSourceStore.prototype,"admit").mockImplementation(async()=>{effects.push("admit");throw Error("unexpected_admit");});
 vi.spyOn(FilePipelineSourceStore.prototype,"publish").mockImplementation(async()=>{effects.push("publish");throw Error("unexpected_publish");});
 const currentRun={schema_version:1,...run,status:"completed",updated_at:now},loadRun=vi.fn(async()=>currentRun),loadWorkspace=vi.fn(async()=>workspace),original=vi.fn(async()=>({parent,run:currentRun})),read=vi.fn(async()=>bytes),resolve=vi.fn(async(resource:{id:string})=>resource.id===receipt.id?{reference:receipt,bytes:receiptBytes,mediaType:"application/json",size:receiptBytes.length}:{reference:ref,bytes,mediaType:"video/mp4",displayName:"Original.mp4",size:bytes.length});
 const owner=new DesktopPipelineSourceOwner({root:join(root,"owners"),tasksRoot:root,tasks:{loadRun},workspaces:{load:loadWorkspace},creationAuthority:{resolveProducerOwner:original},resources:{resolve,putJson:async()=>{effects.push("putJson");throw Error("unexpected_write");}},artifacts:{getVerified:read,put:async()=>{effects.push("put");throw Error("unexpected_copy");}}} as never);
 return{root,owner,proof,publication,receipt,ref,bytes,parent,currentRun,workspace,loadRun,loadWorkspace,original,get,published,read,resolve,effects};
}
it("revalidates a completed storyboard receipt without admitting, copying, probing or creating a namespace",async()=>{
 const f=await fixture(),before=await readdir(f.root);
 expect(await f.owner.verifyCompletedReceipt(f.receipt,f.proof.run,signal)).toEqual(f.proof);
 expect(f.effects).toEqual([]);expect(await readdir(f.root)).toEqual(before);
 expect(f.get).toHaveBeenCalledTimes(2);expect(f.published).toHaveBeenCalledTimes(2);
 expect(f.original).toHaveBeenCalledWith("producer",signal,true);
});
it.each(["missing","receipt","publication","producer","scope","resource","bytes","late_owner"] as const)("refuses completed receipt %s without effects",async change=>{
 const f=await fixture(),before=await readdir(f.root);
 switch(change){
  case"missing":f.get.mockResolvedValueOnce(undefined);break;
  case"receipt":f.resolve.mockResolvedValueOnce({reference:f.receipt,bytes:new TextEncoder().encode("{}"),mediaType:"application/json",size:2} as never);break;
  case"publication":f.publication.owner_digest="f".repeat(64);break;
  case"producer":f.currentRun.status="running";break;
  case"scope":f.workspace.output_policy="project";(f.workspace as unknown as {project_id:string}).project_id=`project_${"p".repeat(26)}`;break;
  case"resource":f.proof.source={...f.proof.source,ref:{...f.ref,id:`res_${"x".repeat(26)}`}} as never;break;
  case"bytes":f.read.mockResolvedValueOnce(new Uint8Array([9,9,9,9]));break;
  case"late_owner":f.get.mockResolvedValueOnce(f.proof).mockResolvedValueOnce({...f.proof,id:"changed_owner"});break;
 }
 await expect(f.owner.verifyCompletedReceipt(f.receipt,f.proof.run,signal)).rejects.toThrow();
 expect(f.effects).toEqual([]);expect(await readdir(f.root)).toEqual(before);
});
