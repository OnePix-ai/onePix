import {createHash} from "node:crypto";
import {z} from "zod";
import {resourceRefSchema,screenplaySchema,type ScreenplayV1,type ResourceRef} from "@onepix/domain";
import {shortDramaPipelineInputSchema,validateShortDramaScreenplay,canonicalCreationValue,screenplaySourceMapSchema,mapScreenplaySources,type ScreenplaySourceMapInputV1,type ArtifactStore} from "@onepix/application";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {TaskResourceStore} from "@onepix/persistence";
import type {DesktopCreationCompositionAuthority} from "../media/creation-composition-authority.js";
import type {StandardArtifactManifestRegistry} from "../standard/media-service.js";
import {NativeProductionFiles,productionDigest} from "./files.js";
import {NativeProductionStageStore} from "./records.js";
const resultSchema=z.object({reference:resourceRefSchema,value:screenplaySchema,original:resourceRefSchema.optional(),source_copy:resourceRefSchema.optional()}).strict().refine(value=>Boolean(value.original)===Boolean(value.source_copy),"drama_screenplay_source_copy_required");
interface AdoptedScreenplay {original:{reference:ResourceRef;value:ScreenplayV1;copy:ResourceRef};adopted:{reference:ResourceRef;value:ScreenplayV1};}
export interface NativeDramaScreenplayOptions {artifacts:ArtifactStore;resources:TaskResourceStore;manifest:StandardArtifactManifestRegistry;originalAdmission(taskId:string):Promise<CreationAdmissionV2|undefined>;authority:Pick<DesktopCreationCompositionAuthority,"resolveProducerOwner">;retained?:{readExtraction?(admission:CreationAdmissionV2,source:ResourceRef,evidence:ResourceRef,signal:AbortSignal):Promise<{text:string;locations:Array<{start:number;end:number;page?:number;paragraph?:number}>}>;adopt(admission:CreationAdmissionV2,reference:ResourceRef,signal:AbortSignal):Promise<AdoptedScreenplay>};}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const canonical=(script:ScreenplayV1)=>{const {source_map:_map,...body}=script;return body;};
/** Canonical adoption has no model port. An opaque JSON reference alone never grants a source read. */
export class NativeDramaScreenplayOwner {
 private readonly options:NativeDramaScreenplayOptions;
 constructor(options:NativeDramaScreenplayOptions){this.options=options;}
 async resolve(admission:CreationAdmissionV2,signal:AbortSignal){
  signal.throwIfAborted();if("kind"in admission.request||admission.request.pipeline_id!=="short-drama"||admission.document.work_kind!=="video")throw Error("drama_screenplay_original_owner");const input=shortDramaPipelineInputSchema.parse(admission.request.input),owner=await this.options.authority.resolveProducerOwner(admission.operation_id,signal);if(!same(owner.parent,admission))throw Error("drama_screenplay_original_owner");
  const sealed=admission.document.production?.screenplay;if(sealed&&(input.screenplay.kind!=="retained"||!same(input.screenplay.reference,sealed)))throw Error("drama_sealed_screenplay_rewrite_denied");
  if(input.work.id!==admission.document.id||input.work.revision!==admission.document.revision||input.work.digest!==productionDigest(admission.document))throw Error("drama_screenplay_original_work");
  const stages=new NativeProductionStageStore({artifacts:this.options.artifacts,admission,originalAdmission:this.options.originalAdmission}),admit=async()=>{const original=await this.options.originalAdmission(admission.task_id);if(!same(original,admission))throw Error("drama_screenplay_original_owner");},files=new NativeProductionFiles({task_id:admission.task_id,artifacts:this.options.artifacts,resources:this.options.resources,manifest:this.options.manifest,admit}),cached=await stages.read("screenplay",signal);
  if(cached){const result=resultSchema.parse(cached);if(!same(await files.readJson(result.reference,signal),result.value))throw Error("drama_screenplay_retained_bytes");
   if(input.screenplay.kind==="inline"){if(result.value.source_map)throw Error("drama_inline_source_map_requires_sealing");if(result.original||!same(result.value,input.screenplay.value))throw Error("drama_screenplay_original_changed");}
   else{if(!same(result.original,input.screenplay.reference)||!result.source_copy||result.source_copy.task_id!==admission.task_id||result.source_copy.digest!==input.screenplay.reference.digest)throw Error("drama_screenplay_original_changed");const source=screenplaySchema.parse(await files.readJson(result.source_copy,signal));if(!same(canonical(source),canonical(result.value)))throw Error("drama_screenplay_original_changed");}
   await verifySourceClosure(result.value,files,signal,admission,this.options.retained);validateShortDramaScreenplay(input,result.value);return result;
  }
  let value:ScreenplayV1,reference:ResourceRef,original:ResourceRef|undefined,sourceCopy:ResourceRef|undefined;
  if(input.screenplay.kind==="inline"){
   value=screenplaySchema.parse(input.screenplay.value);if(value.source_map)throw Error("drama_inline_source_map_requires_sealing");validateShortDramaScreenplay(input,value);reference=await files.putJson(value,signal);
  }else{
   if(!this.options.retained)throw Error("drama_screenplay_original_reader_missing");const selected=input.screenplay.reference,adoption=await this.options.retained.adopt(admission,selected,signal);value=screenplaySchema.parse(adoption.adopted.value);const source=screenplaySchema.parse(adoption.original.value);
   if(!same(adoption.original.reference,selected)||adoption.adopted.reference.task_id!==admission.task_id||!same(canonical(source),canonical(value))||adoption.original.copy.task_id!==admission.task_id||adoption.original.copy.digest!==selected.digest||adoption.adopted.reference.digest!==productionDigestWithNewline(value)||source.source_map&&!value.source_map||value.source_map&&value.source_map.task_id!==admission.task_id)throw Error("drama_screenplay_adoption_changed");
   reference=resourceRefSchema.parse(adoption.adopted.reference);if(!same(await files.readJson(reference,signal),value))throw Error("drama_screenplay_retained_bytes");validateShortDramaScreenplay(input,value);original=selected;sourceCopy=resourceRefSchema.parse(adoption.original.copy);if(!same(screenplaySchema.parse(await files.readJson(sourceCopy,signal)),source))throw Error("drama_screenplay_original_changed");
  }
  await verifySourceClosure(value,files,signal,admission,this.options.retained);const result=resultSchema.parse({reference,value,...(original?{original,source_copy:sourceCopy}:{})});await stages.retain("screenplay",result,signal);signal.throwIfAborted();return result;
 }
}
function productionDigestWithNewline(value:unknown){return createHash("sha256").update(`${canonicalCreationValue(value)}\n`).digest("hex");}

/** Verify retained source bytes on every read. No adoption, extraction, or writes occur here. */
async function verifySourceClosure(value:ScreenplayV1,files:NativeProductionFiles,signal:AbortSignal,admission:CreationAdmissionV2,retained:NativeDramaScreenplayOptions["retained"]){
 if(!value.source_map)return;const map=screenplaySourceMapSchema.parse(await files.readJson(value.source_map,signal));if(map.screenplay_id!==value.id||map.screenplay_revision!==value.revision)throw Error("screenplay_source_map_identity");
 const locations=[...map.anchors.map(row=>row.source),...map.utterances.map(row=>row.source)],sources:Array<ScreenplaySourceMapInputV1["sources"][number]>=[],ids=new Map<string,string>(),key=(location:typeof locations[number])=>productionDigest({resource:location.resource,basis:location.basis,extraction_evidence:location.extraction_evidence??null});
 for(const location of locations){const identity=key(location);if(ids.has(identity))continue;const id=`source_${sources.length}`;if(location.basis==="extracted-text"){if(!location.extraction_evidence||!retained?.readExtraction)throw Error("screenplay_extraction_original_reader_required");await files.readDocumentBytes(location.resource,signal);const original=await retained.readExtraction(admission,location.resource,location.extraction_evidence,signal);sources.push({id,resource:location.resource,text:original.text,extraction:{evidence:location.extraction_evidence,locations:original.locations}});}else{if(location.extraction_evidence)throw Error("screenplay_source_map_identity");sources.push({id,resource:location.resource,text:await files.readSourceText(location.resource,signal)});}ids.set(identity,id);}
 const locate=(location:typeof locations[number])=>({source_id:ids.get(key(location))!,start:location.start,end:location.end,...(location.page===undefined?{}:{page:location.page}),...(location.paragraph===undefined?{}:{paragraph:location.paragraph})}),verified=mapScreenplaySources({schema_version:1,mode:map.mode,screenplay:value,sources,mappings:map.utterances.map(row=>({utterance_id:row.utterance_id,...locate(row.source)})),anchors:map.anchors.map(row=>({kind:row.kind,target_id:row.target_id,...locate(row.source)}))});
 if(!same(verified.utterances,map.utterances)||!same(verified.unmapped_targets,map.unmapped_targets)||verified.complete!==map.complete)throw Error("screenplay_source_map_identity");
}
