import {afterEach,expect,it,vi} from "vitest";
import {creationAdmissionSchema} from "@onepix/agent-contracts";
import {compositionAdmissionSchema} from "@onepix/application";
import {resourceRefSchema,artifactRecordSchema,type ResourceRef} from "@onepix/domain";
import {FileCompositionExecutionStore,FileCompositionPreparationStore,FileCreationCompositionStore,FsTaskStore} from "@onepix/persistence";
import {createHash} from "node:crypto";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {DesktopCompletedCompositionPublication} from "../../src/utility/composition/completed-publication.js";
import {DesktopCompositionPreparation} from "../../src/utility/composition/preparation.js";
import {DesktopCreationTaskInitializer} from "../../src/utility/task-session/creation-task-initializer.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";

const signal=new AbortController().signal,now="2026-11-02T00:00:00.000Z",sha="a".repeat(64);
afterEach(()=>vi.restoreAllMocks());

/** The terminal common reader is tested separately with real media. This fixture
 * isolates the historical source admission before that reader can be reached. */
type InventoryChange="inventory_path"|"inventory_size"|"malformed_inventory"|"conflicting_inventory";
function fixture(change?:InventoryChange){
 const document=creationFixture();document.brief.title="";document.resource_bindings=[];
 document.shots=document.shots.slice(0,1);document.timeline.clips=document.timeline.clips.slice(0,1);document.artifacts=[document.artifacts[0]!,document.artifacts[2]!];
 document.shots[0]!.candidates=[{id:document.artifacts[0]!.id,revision:0}];
 document.brief.output.duration_frames=200;
 const audio=document.artifacts[1]!;
 document.audio_tracks=[{id:"source_video",role:"source",locked:true,clips:[{id:"original_audio",artifact:{id:audio.id,revision:audio.revision},start_frame:0,duration_frames:200,source_in_frame:0,gain:.6}]}];
 const task_id="task_composition_history",task_session_id=`task_session_${"h".repeat(26)}`,operation_id="current_compose",id="history_child";
 const values=new Map<string,{reference:ResourceRef;bytes:Uint8Array;mediaType:string;size:number;displayName:string}>();let counter=0;
 const json=(task:string,value:unknown)=>{const bytes=new TextEncoder().encode(JSON.stringify(value)),reference=resourceRefSchema.parse({schema_version:1,task_id:task,id:`res_${String(++counter).padStart(26,"0")}`,digest:createHash("sha256").update(bytes).digest("hex")});values.set(reference.id,{reference,bytes,mediaType:"application/json",size:bytes.length,displayName:"proof.json"});return reference;};
 const intent={execution_id:"history_execution",owner:{kind:"creation",admission_id:id}},input={schema_version:1,intent,expected_owner_digest:sha},request={schema_version:1,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input};
 const parent=creationAdmissionSchema.parse({schema_version:2,operation_id,task_id,task_session_id,scope:"global",input_revision:0,document,resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0},request,source:{kind:"direct"},input_digest:compositionDigest(request),identity_digest:sha,intent_journal_revision:null,admitted_at:now});
 const run={schema_version:1,task_id,pipeline_id:"creation.compose",pipeline_version:"1.0.0",provider_invocation_scope:"direct",origin:{kind:"creation",operation_id,task_session_id},status:"completed",created_at:now,updated_at:now};
 const records=document.artifacts.map((artifact,index)=>artifactRecordSchema.parse({schema_version:1,task_id:artifact.kind==="text"?"":artifact.content.task_id,path:`original/source_${index}.${index?"mp4":"png"}`,kind:artifact.kind,sha256:artifact.digest,size:100,created_at:now}));
 const checkpoint={schema_version:1,task_id:"task_fixture",pipeline_id:"standard",pipeline_version:"1.0.0",request_sha256:sha,completed_stage:"finalize",next_stage:null,context:{task_id:"task_fixture",inventory:[{artifact:document.artifacts[0]!.content,frame_index:0,operation:"visual",path:records[0]!.path,size_bytes:100}]},external_task_refs:{},updated_at:now};
 if(change){
  const inventory=checkpoint.context.inventory;
  if(change==="malformed_inventory")(inventory as unknown[]).push({invalid:true});
  else{inventory.push({artifact:audio.content,frame_index:1,operation:"visual",path:change==="inventory_path"?"wrong.mp4":records[1]!.path,size_bytes:change==="inventory_size"?101:100});if(change==="conflicting_inventory")inventory.push({artifact:audio.content,frame_index:2,operation:"visual",path:"conflicting.mp4",size_bytes:100});}
 }
 const variant={id:"authored",revision:0,kind:"authored",purpose:"preview",policy_version:"composition-v1",title_policy:"first_visual_shot"};
 const origins=document.artifacts.map(artifact=>({artifact:{id:artifact.id,revision:artifact.revision},producer_operation_id:"original_producer",checkpoint_digest:compositionDigest(checkpoint)}));
 const preparation={schema_version:1,id,origin:{schema_version:1,kind:"creation.compose.origin",task_id,task_session_id,operation_id,scope:{kind:"global"},work:{id:document.id,revision:document.revision,digest:compositionDigest(document)},pipeline:{id:"creation.compose",version:"1.0.0"},intent},variant,styles:[],origins};
 const child=compositionAdmissionSchema.parse({schema_version:1,id,request:{schema_version:1,id,parent_operation_id:operation_id,expected_parent_digest:compositionDigest(parent),task_session_id,work:{kind:"existing",revision:document.revision},variant,styles:[],origins},task_id,task_session_id,scope:{kind:"global"},parent:{operation_id,admission_digest:compositionDigest(parent),identity_digest:parent.identity_digest,input_digest:parent.input_digest,document_revision:document.revision,run_created_at:now,pipeline_id:"creation.compose",pipeline_version:"1.0.0"},document,document_digest:compositionDigest(document),output:document.brief.output,variant,styles:[],provenance:[{operation_id:"original_producer",admission_digest:sha,checkpoint_digest:compositionDigest(checkpoint),checkpoint}],sources:document.artifacts.map((artifact,index)=>({original:{id:artifact.id,revision:artifact.revision,digest:artifact.digest},source:artifact.content,record:records[index],producer_operation_id:"original_producer",intended:{schema_version:1,id:`art_${String(index+1).padStart(26,"0")}`,task_id,kind:artifact.kind,digest:artifact.digest,path:`sources/${index}.${index?"mp4":"png"}`}})),output_artifact:{schema_version:1,id:`art_${"o".repeat(26)}`,task_id,kind:"video",path:`media/art_${"o".repeat(26)}.mp4`}});
 const publications=child.sources.map(pin=>({schema_version:1,admission_id:id,admission_digest:compositionDigest(child),source:{id:pin.original.id,revision:pin.original.revision},artifact:{...pin.source,task_id,id:pin.intended.id},record:{...pin.record,task_id,path:pin.intended.path}}));
 const probes=publications.map((publication,index)=>({schema_version:1,admission_id:id,admission_digest:compositionDigest(child),source:publication.source,publication_digest:compositionDigest(publication),evidence:index?{kind:"video",width:1080,height:1920,time_base:{numerator:1,denominator:30},frames:[{pts:"0",duration:"1"}],audio:{samples:320000,sample_rate:48000,channels:2}}:{kind:"image",width:1080,height:1920,orientation:1,pixel_digest:sha},evidence_digest:sha}));
 const scene={shot_id:document.shots[0]!.id,background:"#000000",media:{rect:{x:0,y:0,width:1080,height:1920},fit:"contain",position:"center",corner_radius_px:0},layers:[{kind:"media"}]};
 const childDigest=compositionDigest(child),binding={owner_digest:childDigest,task_id,scope:child.scope,document,document_digest:compositionDigest(document),styles:[],output:{schema_version:1,id:child.output_artifact.id,task_id,kind:"video"},output_path:child.output_artifact.path,variant:{id:"authored",revision:0,purpose:"preview",policy_version:"composition-v1"},budget:{id:`creation_media_${childDigest}`,policy_version:"composition-v1:media-1",parent:{id,digest:childDigest},composition:{max_attempts:1,max_input_bytes:256*1024*1024,max_output_bytes:512*1024*1024,max_duration_ms:600000},thumbnail:{max_attempts:1,max_input_bytes:512*1024*1024,max_output_bytes:24*1024*1024,max_duration_ms:30000}},thumbnail:{frame:0,width:360,height:640,fit:"contain",output:{schema_version:1,id:`art_${compositionDigest([id,childDigest,"thumbnail"]).slice(0,26)}`,task_id,kind:"image"}},sources:publications.map((publication,index)=>({original:child.sources[index]!.original,artifact:publication.artifact,evidence:probes[index]!.evidence})),source_receipts:publications.map((publication,index)=>json(task_id,{schema_version:1,kind:"creation-composition-source",admission_id:id,admission_digest:childDigest,publication,probe:probes[index]})),scenes:[scene],scene_receipts:[json(task_id,{schema_version:1,kind:"creation-unstyled-scene",policy_version:"composition-v1",admission_id:id,admission_digest:childDigest,scene})],inputs:publications.map(publication=>publication.artifact)};
 const output={schema_version:1,task_id,pipeline:{id:"creation.compose",version:"1.0.0"},final_video:{...binding.output,digest:sha},thumbnail:{...binding.thumbnail.output,digest:sha},receipt_ref:json(task_id,{completed:true}),work:{id:document.id,revision:document.revision,digest:compositionDigest(document)},variant:binding.variant,probe:{},evidence:{}};
 const verifyPublished=vi.fn(async()=>({receipt_ref:output.receipt_ref,video:{artifact:output.final_video,probe:output.probe,evidence:output.evidence},thumbnail:{artifact:output.thumbnail}}));
 vi.spyOn(FsTaskStore.prototype,"loadRun").mockResolvedValue(run as never);
 vi.spyOn(FsTaskStore.prototype,"loadMetadata").mockResolvedValue({task_id,created_at:now,input,status:"completed",result:output});
 vi.spyOn(DesktopCreationTaskInitializer.prototype,"completedOriginal").mockResolvedValue({admission:parent,request,run,scope:child.scope} as never);
 vi.spyOn(DesktopCompositionPreparation.prototype,"get").mockResolvedValue({preparation,input} as never);
 vi.spyOn(FileCreationCompositionStore.prototype,"get").mockResolvedValue(child);
 vi.spyOn(FileCreationCompositionStore.prototype,"getPublication").mockImplementation(async(_id,ref)=>publications.find(value=>value.source.id===ref.id) as never);
 vi.spyOn(FileCreationCompositionStore.prototype,"getProbe").mockImplementation(async(_id,ref)=>probes.find(value=>value.source.id===ref.id) as never);
 vi.spyOn(FileCompositionPreparationStore.prototype,"getScenes").mockResolvedValue({schema_version:1,id,preparation_digest:compositionDigest(preparation),admission_digest:childDigest,manifests:[]});
 vi.spyOn(FileCompositionExecutionStore.prototype,"lookup").mockResolvedValue({binding} as never);
 const resolve=vi.fn(async(ref:ResourceRef)=>{const value=values.get(ref.id);if(!value)throw Error("Uncaptured source bytes must not be read");return value;});
 const retainedAudioSource=vi.fn(async()=>records[1]!);
 const create=(withCallback=true)=>new DesktopCompletedCompositionPublication({root:"/unused-history-fixture",tasksRoot:"/unused-history-tasks",resources:{resolve},common:{verifyPublished} as never,...(withCallback?{retainedAudioSource}:{})});
 return{parent,child,checkpoint,output,create,retainedAudioSource,verifyPublished,records,resolve};
}
it("reads an unchanged locked audio-only source missing from the captured final inventory before verifying the terminal child",async()=>{
 const f=fixture();expect(await f.create().verify(f.parent,f.output,signal)).toEqual(f.output);
 expect(f.retainedAudioSource).toHaveBeenCalledExactlyOnceWith({parent:f.parent,document:f.child.document,pin:f.child.sources[1],provenance:f.child.provenance[0]},signal);
 expect(f.verifyPublished).toHaveBeenCalledTimes(1);
});
it.each(["inventory_path","inventory_size","malformed_inventory","conflicting_inventory","no_callback"] as const)("refuses %s without using historical audio proof",async change=>{
 const f=fixture(change==="no_callback"?undefined:change);
 await expect(f.create(change!=="no_callback").verify(f.parent,f.output,signal)).rejects.toThrow();
 expect(f.retainedAudioSource).not.toHaveBeenCalled();expect(f.verifyPublished).not.toHaveBeenCalled();
});
it("propagates retained proof IO errors and rejects a different proved record before reading the child terminal",async()=>{
 const f=fixture();f.retainedAudioSource.mockRejectedValueOnce(Error("retained_receipt_io_error"));
 await expect(f.create().verify(f.parent,f.output,signal)).rejects.toThrow("retained_receipt_io_error");
 f.retainedAudioSource.mockResolvedValueOnce({...f.records[1]!,path:"another.mp4"});
 await expect(f.create().verify(f.parent,f.output,signal)).rejects.toThrow();
 expect(f.verifyPublished).not.toHaveBeenCalled();
});
