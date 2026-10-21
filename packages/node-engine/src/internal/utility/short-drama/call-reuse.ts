import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,type ResourceRef} from "@onepix/domain";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {StandardAssetPort,StandardServices} from "@onepix/pipelines";
import {NativeProductionStageStore} from "./records.js";
import {NativeProductionFiles,productionDigest} from "./files.js";
import type {NativeDramaScreenplayOptions} from "./screenplay-owner.js";

const object=z.record(z.string(),z.json());
/** Strip only transport custody. Prompt text, parameters, slot roles, order and exact bytes remain inputs. */
export function productionRequestContent(raw:unknown):unknown {
 const {task_id:_task,correlation_id:_correlation,...body}=object.parse(raw);
 const ref=(value:unknown)=>{const {task_id:_owner,id:_id,...content}=object.parse(value);return content;};
 const input=(value:unknown)=>{const row=object.parse(value);return {...row,...(row.resource?{resource:ref(row.resource)}:{}),...(row.artifact?{artifact:ref(row.artifact)}:{})};};
 return {...body,...(body.inputs?{inputs:z.array(z.json()).parse(body.inputs).map(input)}:{}),...(body.resources?{resources:z.array(z.json()).parse(body.resources).map(ref)}:{}),...(body.artifacts?{artifacts:z.array(z.json()).parse(body.artifacts).map(ref)}:{}),...(body.reference_audio?{reference_audio:ref(body.reference_audio)}:{})};
}
const proofSchema=z.object({schema_version:z.literal(1),kind:z.literal("production-call-reuse"),admission_digest:z.string(),node_id:z.string(),capability:z.enum(["image","speech","video"]),request_digest:z.string(),source:z.object({admission_digest:z.string(),request_digest:z.string(),provider_result:z.object({reference:resourceRefSchema,call_id:z.string()}).strict()}).strict(),artifact:artifactRefSchema}).strict();
export interface NativeCallReuseAuthority {
 /** An independently retained successful provider result, or permission for this exact affected node. */
 resolve(admission:CreationAdmissionV2,call:{capability:"image"|"speech"|"video";request:unknown},signal:AbortSignal):Promise<undefined|{kind:"generate"}|{kind:"reuse";node_id:string;source:CreationAdmissionV2;request:unknown;result_ref:ResourceRef;call_id:string;output:{artifact:unknown}}>; 
 verify(admission:CreationAdmissionV2,signal:AbortSignal):Promise<void>;
}
/** Reuse copies actual original bytes and retains explicit provenance; it never fabricates a new SDK result. */
export class NativeProductionCallReuse {
 readonly options:Pick<NativeDramaScreenplayOptions,"artifacts"|"resources"|"manifest"|"originalAdmission">&{reuse:NativeCallReuseAuthority};
 constructor(options:NativeProductionCallReuse["options"]){this.options=options;}
 wrap(assets:StandardAssetPort,probe:StandardServices["media"]["probe"]):StandardAssetPort {
  return {...assets,generateImage:(request,signal)=>this.run("image",request,signal,()=>assets.generateImage(request,signal)),synthesizeSpeech:async(request,signal)=>{let generated:Awaited<ReturnType<StandardAssetPort["synthesizeSpeech"]>>|undefined;const result=await this.run("speech",request,signal,async()=>{generated=await assets.synthesizeSpeech(request,signal);return generated;});return generated??{...result,probe:await probe(result.artifact,signal)};},generateVideo:async(request,signal)=>{let generated:Awaited<ReturnType<StandardAssetPort["generateVideo"]>>|undefined;const result=await this.run("video",request,signal,async()=>{generated=await assets.generateVideo(request,signal);return generated;});return generated??{...result,probe:await probe(result.artifact,signal)};}};
 }
 private async run(capability:"image"|"speech"|"video",request:{task_id:string},signal:AbortSignal,dispatch:()=>Promise<import("@onepix/pipelines").StandardPublishedArtifact>):Promise<import("@onepix/pipelines").StandardPublishedArtifact> {
  const admission=await this.options.originalAdmission(request.task_id);if(!admission)throw Error("production_reuse_original_missing");const selected=await this.options.reuse.resolve(admission,{capability,request},signal);if(!selected||selected.kind==="generate")return dispatch();
  if(productionDigest(productionRequestContent(request))!==productionDigest(productionRequestContent(selected.request)))throw Error("production_reuse_consumed_input_changed");
  const source=artifactRefSchema.parse(selected.output.artifact);if(source.task_id!==selected.source.task_id||source.kind!==(capability==="speech"?"audio":capability))throw Error("production_reuse_original_result");
  const old=new NativeProductionFiles({...this.options,task_id:source.task_id,admit:async()=>{throw Error("production_reuse_readonly");}}),current=new NativeProductionFiles({...this.options,task_id:admission.task_id,admit:()=>this.options.reuse.verify(admission,signal)}),{bytes,record}=await old.readArtifact(source,signal,512*1024*1024),extension=capability==="video"?"mp4":capability==="speech"?(record.path.endsWith(".mp3")?"mp3":"wav"):bytes[0]===137?"png":bytes[0]===255?"jpg":"webp",copied=await current.putArtifact(bytes,source.kind,extension,signal);
  const proof=proofSchema.parse({schema_version:1,kind:"production-call-reuse",admission_digest:admission.identity_digest,node_id:selected.node_id,capability,request_digest:productionDigest(request),source:{admission_digest:selected.source.identity_digest,request_digest:productionDigest(selected.request),provider_result:{reference:selected.result_ref,call_id:selected.call_id}},artifact:copied.artifact});
  const reference=await current.putJson(proof,signal);await new NativeProductionStageStore({...this.options,admission}).retain(`call_reuse_${productionDigest(request)}`,reference,signal);await this.options.reuse.verify(admission,signal);
  // The standard asset port returns publications, not provider SDK responses. The explicit native proof above owns their source.
  return {artifact:copied.artifact,path:copied.path,size:copied.size};
 }
}
