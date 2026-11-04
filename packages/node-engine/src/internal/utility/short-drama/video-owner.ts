import {createHash} from "node:crypto";
import {z} from "zod";
import {DramaVideoService,shortDramaPipelineInputSchema,dramaVideoInputSchema,canonicalCreationValue,type ArtifactStore,type DramaVideoPorts,type DramaVideoInputV2,type DramaVideoBundleV2,type DramaVideoRequestV1} from "@onepix/application";
import {artifactRefSchema,resourceRefSchema} from "@onepix/domain";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
const envelope=z.object({schema_version:z.literal(2),kind:z.literal("drama-video-node"),key:z.string().regex(/^drama_[a-f0-9]{64}$/u),part:z.enum(["inputs","request","raw-result","result","postprocess-source"]),payload:z.json()}).strict();
export const dramaVideoSourceMediaSchema=z.object({artifact:artifactRefSchema.refine(row=>row.kind==="video"),resource:resourceRefSchema,media_type:z.string().min(1),byte_count:z.number().int().positive().max(512*1024*1024)}).strict();
type Part=z.infer<typeof envelope>["part"];
export interface DramaVideoNodeStore {read(key:string,part:Part,signal:AbortSignal):Promise<unknown|undefined>;retain(key:string,part:Part,value:unknown):Promise<void>;}
/** Existing task artifact transactions retain immutable node facts; no independent execution/budget store. */
export class NativeDramaVideoStore implements DramaVideoNodeStore {
 constructor(private readonly options:{task_id:string;artifacts:ArtifactStore;admitRetention():Promise<void>}){}
 private path(key:string,part:Part){if(!/^drama_[a-f0-9]{64}$/u.test(key)||!["inputs","request","raw-result","result","postprocess-source"].includes(part))throw Error("drama_video_record_key");return `production/drama-video-v2/${key}/${part}.json`;}
 async read(key:string,part:Part,signal:AbortSignal){signal.throwIfAborted();const path=this.path(key,part),records=(await this.options.artifacts.list(this.options.task_id)).filter(row=>row.path===path);if(!records.length)return undefined;const record=records[0]!;if(records.length!==1||record.task_id!==this.options.task_id||record.kind!=="drama-video-node"||record.size>1_000_000)throw Error("drama_video_record_invalid");const bytes=this.options.artifacts.getVerified?await this.options.artifacts.getVerified(record):await this.options.artifacts.get(this.options.task_id,path);if(!bytes||bytes.byteLength!==record.size||createHash("sha256").update(bytes).digest("hex")!==record.sha256)throw Error("drama_video_record_digest");const value=envelope.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));if(value.key!==key||value.part!==part)throw Error("drama_video_record_identity");signal.throwIfAborted();return value.payload;}
 async retain(key:string,part:Part,value:unknown){const data=envelope.parse({schema_version:2,kind:"drama-video-node",key,part,payload:value}),bytes=new TextEncoder().encode(canonicalCreationValue(data));if(bytes.byteLength>1_000_000)throw Error("drama_video_record_capacity");await this.options.admitRetention();const record=await this.options.artifacts.put({task_id:this.options.task_id,path:this.path(key,part),kind:"drama-video-node",bytes,admit:()=>this.options.admitRetention()});if(record.sha256!==createHash("sha256").update(bytes).digest("hex"))throw Error("drama_video_record_digest");}
}
export interface DramaVideoOwnerPorts {
 readOnly?:boolean;
 readAdmission(operationId:string):Promise<CreationAdmissionV2|undefined>;
 load(admission:CreationAdmissionV2,input:DramaVideoInputV2,signal:AbortSignal):Promise<unknown>;
 isCurrent(admission:CreationAdmissionV2,bundle:DramaVideoBundleV2,input:DramaVideoInputV2,signal:AbortSignal):Promise<boolean>;
 store:DramaVideoNodeStore;
 prepareInputs:DramaVideoPorts["prepareInputs"];
 readPrimaryOutcome?:DramaVideoPorts["readPrimaryOutcome"];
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
  const store=this.options.store,sourceKey=`drama_${createHash("sha256").update(canonicalCreationValue(["drama-video-v2",input])).digest("hex")}`,service=new DramaVideoService({load:(current,active)=>this.options.load(admission,current,active),assertCurrent:async(current,bundle,active)=>{const original=await this.options.readAdmission(current.operation_id);if(!original||canonicalCreationValue(original)!==canonicalCreationValue(admission)||bundle.snapshot.work.id!==admission.document.id||bundle.snapshot.dialogue_mode!==dialogueMode||!await this.options.isCurrent(admission,bundle,current,active))throw Error("drama_video_original_owner");},
   read:async(key,active)=>{const result=await store.read(key,"result",active);if(result===undefined&&this.options.readOnly)throw Error("drama_video_readonly_cache_required");return result;},retain:(key,receipt)=>store.retain(key,"result",receipt),
   prepareInputs:async(current,bundle,key,active)=>{if(this.options.readOnly)throw Error("drama_video_readonly_cache_required");const cached=await store.read(key,"inputs",active);if(cached)return cached;const value=await this.options.prepareInputs(current,bundle,key,active);await store.retain(key,"inputs",value);return value;},
   ...(this.options.readPrimaryOutcome?{readPrimaryOutcome:async(primary:{key:string;request?:Record<string,unknown>},active:AbortSignal)=>{const cached=await store.read(primary.key,"request",active);if(cached&&primary.request&&canonicalCreationValue(cached)!==canonicalCreationValue({key:primary.key,kind:"direct",request:primary.request}))throw Error("drama_video_original_request_changed");return this.options.readPrimaryOutcome!(primary,active);}}:{}),
   generate:async(request:DramaVideoRequestV1,active)=>{const cached=await store.read(request.key,"request",active);if(cached&&canonicalCreationValue(cached)!==canonicalCreationValue(request))throw Error("drama_video_original_request_changed");await store.retain(request.key,"request",request);const result=await this.options.generate(request,active);await store.retain(request.key,"raw-result",result);return result;},materializeVideo:async(artifact,active)=>{const cached=await store.read(sourceKey,"postprocess-source",active);if(cached!==undefined){const media=dramaVideoSourceMediaSchema.parse(cached);if(canonicalCreationValue(media.artifact)!==canonicalCreationValue(artifact))throw Error("drama_video_original_request_changed");return media;}if(this.options.readOnly)throw Error("drama_video_readonly_cache_required");const media=dramaVideoSourceMediaSchema.parse(await this.options.materializeVideo(artifact,active));if(canonicalCreationValue(media.artifact)!==canonicalCreationValue(artifact))throw Error("drama_video_original_request_changed");await store.retain(sourceKey,"postprocess-source",media);return media;},probe:(artifact,active)=>this.options.probe(artifact,active)});return service.produce(input,signal);
 }
}
