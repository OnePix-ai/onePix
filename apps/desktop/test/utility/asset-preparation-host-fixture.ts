import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {CreationStateV2} from "@onepix/application";
import type {VideoGenerationRequest,ProviderConfigSnapshot} from "@onepix/model-ports";
import {createHash} from "node:crypto";
import {PNG} from "pngjs";
import {assetPreparationDocumentSchema,artifactRefSchema,resourceRefSchema} from "@onepix/domain";
import {canonicalCreationValue,assetPreparationPipelineInputSchema} from "@onepix/application";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {fixture} from "./creation-provider-recovery-fixture.js";
import {assetFixture} from "../../../../packages/application/test/asset-preparation-fixture.js";
import {openAiImageProductionCapability} from "../../../../packages/provider-adapters/src/openai-image/production-capability.js";
import {StandardArtifactManifestRegistry} from "../../../../packages/node-engine/src/internal/utility/standard/media-service.js";
import {NativeProductionRequestOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/request-owner.js";
import {createUtilityAssetPreparationTaskServiceFactory} from "../../../../packages/node-engine/src/internal/utility/assets/preparation-services.js";
const sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex"),digest=(value:unknown)=>sha(new TextEncoder().encode(canonicalCreationValue(value)));
export async function assetHostFixture(){
 const original=fixture(),f:{admission:CreationAdmissionV2;state:CreationStateV2;request:VideoGenerationRequest;snapshot:ProviderConfigSnapshot}=original,asset=assetFixture("object",["front","left","top"],[]).asset;asset.definition.source_binding_ids=[];
 const document=assetPreparationDocumentSchema.parse({schema_version:2,work_kind:"asset_preparation",id:f.admission.document.id,revision:0,brief:{title:"Cup",objective:"Prepare cup views",language:"en"},artifacts:[],resource_bindings:[],preparation:{schema_version:1,id:"cup_plan",revision:0,assets:[asset],publish:false},packages:[]});
 const selection=f.request.selection,input=assetPreparationPipelineInputSchema.parse({schema_version:1,work:{id:document.id,revision:0,digest:digest(document)},plan:document.preparation,width:32,height:32,projection:"orthographic",framing:"full-subject",image:{selection,route_id:"reference-image"}});
 f.admission.document=document;f.admission.input_revision=0;f.admission.request={schema_version:1,pipeline_id:"asset-preparation",pipeline_version:"1.0.0",input:JSON.parse(JSON.stringify(input))};f.admission.input_digest=digest(f.admission.request);f.admission.identity_digest=digest(creationAdmissionIdentity(f.admission));f.state.document=document;f.state.operations[0]!.id=f.admission.operation_id;
 const records=new Map<string,any>(),contents=new Map<string,Uint8Array>(),resources=new Map<string,{bytes:Uint8Array;mediaType:string;reference:any}>(),manifest=new StandardArtifactManifestRegistry();let submits=0;
 const artifacts={list:async()=>[...records.values()],get:async(_task:string,path:string)=>contents.get(path),put:async(value:any)=>{await value.admit?.();const row={schema_version:1 as const,task_id:value.task_id,path:value.path,kind:value.kind,size:value.bytes.byteLength,sha256:sha(value.bytes),created_at:"2026-10-21T00:00:00Z"};records.set(value.path,row);contents.set(value.path,value.bytes);return row;}};
 const put=async(task:string,bytes:Uint8Array,mediaType:string)=>{const hash=sha(bytes),reference=resourceRefSchema.parse({schema_version:1,task_id:task,id:`res_${hash.slice(0,26)}`,digest:hash});resources.set(reference.id,{bytes,mediaType,reference});return reference;};
 const resourceStore={putJson:async(task:string,value:unknown)=>put(task,new TextEncoder().encode(`${canonicalCreationValue(value)}\n`),"application/json"),putDerivedMedia:async(task:string,value:any,admit:()=>Promise<void>)=>{await admit();return put(task,value.bytes,value.mediaType);},resolve:async(ref:any)=>{const row=resources.get(ref.id);if(!row||row.reference.digest!==ref.digest)throw Error("missing resource");return{...row,size:row.bytes.length};}};
 const requests:unknown[]=[],standard={services:{assets:{generateImage:async(request:any)=>{submits++;requests.push(request);const pixels=new PNG({width:request.width,height:request.height});pixels.data.fill(submits*30);for(let i=3;i<pixels.data.length;i+=4)pixels.data[i]=255;const bytes=PNG.sync.write(pixels),row=await artifacts.put({task_id:request.task_id,path:`provider/${submits}.png`,kind:"image",bytes}),artifact=artifactRefSchema.parse({schema_version:1,task_id:request.task_id,id:`art_${String(submits).padStart(26,"0")}`,kind:"image",digest:row.sha256});manifest.bind(artifact,row);return{artifact,path:row.path,size:bytes.length};}}}};
 const entry={originalAdmission:async()=>f.admission,sessions:{get:async()=>f.state}},requestOwner=new NativeProductionRequestOwner({artifacts:artifacts as never,originalAdmission:entry.originalAdmission}),factory=createUtilityAssetPreparationTaskServiceFactory({entry:()=>entry as never,artifacts:artifacts as never,resources:resourceStore as never,manifest,requests:requestOwner,standardTaskServices:{create:()=>standard as never},canvas:{normalize:async()=>{throw Error("exact canvas needs no conversion");}} as never});
 const lease={snapshot:f.snapshot,snapshot_id:f.snapshot.snapshot_id,productionCapabilities:()=>({...openAiImageProductionCapability,model_id:selection.model_id})},context=factory.create(lease as never);
 return {f,input,context,submits:()=>submits,resources,requests,records,nativeOptions:{artifacts:artifacts as never,resources:resourceStore as never,manifest,originalAdmission:entry.originalAdmission}};
}
