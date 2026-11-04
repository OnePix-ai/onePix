import {createHash} from "node:crypto";
import {z} from "zod";
import {DramaVideoService,shortDramaPipelineInputSchema,dramaVideoInputSchema,canonicalCreationValue,type ArtifactStore,type DramaVideoPorts,type DramaVideoInputV1,type DramaVideoBundleV1,type DramaVideoRequestV1} from "@onepix/application";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
const envelope=z.object({schema_version:z.literal(1),kind:z.literal("drama-video-node"),key:z.string().regex(/^drama_[a-f0-9]{64}$/u),part:z.enum(["inputs","request","raw-result","result"]),payload:z.json()}).strict();
type Part=z.infer<typeof envelope>["part"];
export interface DramaVideoNodeStore {read(key:string,part:Part,signal:AbortSignal):Promise<unknown|undefined>;retain(key:string,part:Part,value:unknown):Promise<void>;}
/** Existing task artifact transactions retain immutable node facts; no independent execution/budget store. */
export class NativeDramaVideoStore implements DramaVideoNodeStore {
 constructor(private readonly options:{task_id:string;artifacts:ArtifactStore;admitRetention():Promise<void>}){}
 private path(key:string,part:Part){if(!/^drama_[a-f0-9]{64}$/u.test(key)||!["inputs","request","raw-result","result"].includes(part))throw Error("drama_video_record_key");return `production/drama-video/${key}/${part}.json`;}
 async read(key:string,part:Part,signal:AbortSignal){signal.throwIfAborted();const path=this.path(key,part),records=(await this.options.artifacts.list(this.options.task_id)).filter(row=>row.path===path);if(!records.length)return undefined;const record=records[0]!;if(records.length!==1||record.task_id!==this.options.task_id||record.kind!=="drama-video-node"||record.size>1_000_000)throw Error("drama_video_record_invalid");const bytes=this.options.artifacts.getVerified?await this.options.artifacts.getVerified(record):await this.options.artifacts.get(this.options.task_id,path);if(!bytes||bytes.byteLength!==record.size||createHash("sha256").update(bytes).digest("hex")!==record.sha256)throw Error("drama_video_record_digest");const value=envelope.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));if(value.key!==key||value.part!==part)throw Error("drama_video_record_identity");signal.throwIfAborted();return value.payload;}
 async retain(key:string,part:Part,value:unknown){const data=envelope.parse({schema_version:1,kind:"drama-video-node",key,part,payload:value}),bytes=new TextEncoder().encode(canonicalCreationValue(data));if(bytes.byteLength>1_000_000)throw Error("drama_video_record_capacity");await this.options.admitRetention();const record=await this.options.artifacts.put({task_id:this.options.task_id,path:this.path(key,part),kind:"drama-video-node",bytes,admit:()=>this.options.admitRetention()});if(record.sha256!==createHash("sha256").update(bytes).digest("hex"))throw Error("drama_video_record_digest");}
}
export interface DramaVideoOwnerPorts {
 readAdmission(operationId:string):Promise<CreationAdmissionV2|undefined>;
 load(admission:CreationAdmissionV2,input:DramaVideoInputV1,signal:AbortSignal):Promise<unknown>;
 isCurrent(admission:CreationAdmissionV2,bundle:DramaVideoBundleV1,input:DramaVideoInputV1,signal:AbortSignal):Promise<boolean>;
 store:DramaVideoNodeStore;
 prepareInputs:DramaVideoPorts["prepareInputs"];
 generate:DramaVideoPorts["generate"];
 materializeVideo:DramaVideoPorts["materializeVideo"];
 probe:DramaVideoPorts["probe"];
}
/** The injected generation port is the original accounted direct/Workflow owner, never a raw SDK. */
export class DramaVideoOwner {
 constructor(private readonly options:DramaVideoOwnerPorts){}
 async produce(raw:unknown,signal:AbortSignal){const input=dramaVideoInputSchema.parse(raw),admission=await this.options.readAdmission(input.operation_id);
  if(!admission||admission.schema_version!==2||admission.operation_id!==input.operation_id||admission.task_id!==input.task_id||"kind"in admission.request||admission.request.pipeline_id!=="short-drama"||admission.document.work_kind!=="video")throw Error("drama_video_original_owner");
  const dialogueMode=shortDramaPipelineInputSchema.parse(admission.request.input).video.dialogue_route==="voiceover"?"voiceover":undefined;
  const store=this.options.store,service=new DramaVideoService({load:(current,active)=>this.options.load(admission,current,active),assertCurrent:async(current,bundle,active)=>{const original=await this.options.readAdmission(current.operation_id);if(!original||canonicalCreationValue(original)!==canonicalCreationValue(admission)||bundle.snapshot.work.id!==admission.document.id||bundle.snapshot.dialogue_mode!==dialogueMode||!await this.options.isCurrent(admission,bundle,current,active))throw Error("drama_video_original_owner");},
   read:(key,active)=>store.read(key,"result",active),retain:(key,receipt)=>store.retain(key,"result",receipt),
   prepareInputs:async(current,bundle,key,active)=>{const cached=await store.read(key,"inputs",active);if(cached)return cached;const value=await this.options.prepareInputs(current,bundle,key,active);await store.retain(key,"inputs",value);return value;},
   generate:async(request:DramaVideoRequestV1,active)=>{const cached=await store.read(request.key,"request",active);if(cached&&canonicalCreationValue(cached)!==canonicalCreationValue(request))throw Error("drama_video_original_request_changed");await store.retain(request.key,"request",request);const result=await this.options.generate(request,active);await store.retain(request.key,"raw-result",result);return result;},materializeVideo:(artifact,active)=>this.options.materializeVideo(artifact,active),probe:(artifact,active)=>this.options.probe(artifact,active)});return service.produce(input,signal);
 }
}
