import {findStyleComponent,resolveStyleSelection,sameResourceRevision,styleSourceRevisionSchema,styleSelectionReferences,type ResourceRevisionRef,type StyleSelection,type StyleSourceBody,type StyleSourceRevision} from "@onepix/domain";
import {productionStyleInputSchema,readStyleDependencies,requireOwnerScope,unwrapResource,type AssetPreparationPipelineInputV1,type ResourceOwnerRepository,type ResourceAccessContext} from "@onepix/application";
import {creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {productionDigest} from "./files.js";
type StyleInput=NonNullable<AssetPreparationPipelineInputV1["style"]>;
export interface NativeProductionStyleResolution {value:StyleInput;sources:ResourceRevisionRef[];root?:ResourceRevisionRef;composition_fields?:Array<"brand"|"layout">;}
interface Options {originalAdmission(taskId:string):Promise<CreationAdmissionV2|undefined>;styles:Pick<ResourceOwnerRepository<StyleSourceBody>,"readRevision">;neutral(signal:AbortSignal):Promise<ResourceRevisionRef>;}
const schema=productionStyleInputSchema.omit({purpose:true,technical_view:true,generation_requested:true});
/** Reads exact selected resource revisions, with no current-head/default substitution or generation permission. */
export class NativeProductionStyleOwner {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 async resolve(admission:CreationAdmissionV2,raw:AssetPreparationPipelineInputV1["style"],signal:AbortSignal,shotId?:string,purpose:"asset-view"|"storyboard"|"shot-video"|"composition"="storyboard"):Promise<NativeProductionStyleResolution>{
  signal.throwIfAborted();const original=await this.options.originalAdmission(admission.task_id);if(!original||productionDigest(original)!==productionDigest(admission)||admission.identity_digest!==productionDigest(creationAdmissionIdentity(admission)))throw Error("production_style_original_owner");
  let authoring=schema.parse(raw??{schema_version:1,locked_invariants:[]});
  if(shotId&&(purpose==="storyboard"||purpose==="shot-video")&&admission.document.work_kind==="video"){
   const locks=[...authoring.locked_invariants];
   for(const requirement of admission.document.continuity?.requirements??[]){
    if(!requirement.shot_ids.includes(shotId))continue;
    const kind=requirement.kind==="appearance"?"costume":requirement.kind==="character"?"identity":"other",lock:StyleInput["locked_invariants"][number]={id:`continuity_${productionDigest([requirement.id,requirement.kind]).slice(0,32)}`,kind,value:requirement.invariants,locked:true};
    const previous=locks.find(value=>value.id===lock.id);
    if(previous&&productionDigest(previous)!==productionDigest(lock))throw Error("production_continuity_invariant_conflict");
    if(!previous)locks.push(lock);
   }
   authoring=schema.parse({...authoring,locked_invariants:locks});
  }
  const bindings=admission.document.resource_bindings.filter(binding=>binding.ref.kind==="style"),binding=(shotId?bindings.find(row=>row.target_shot_id===shotId):undefined)??bindings.find(row=>row.target_shot_id===undefined);if(!binding)return{value:authoring,sources:[]};
  const scope=admission.scope==="global"?{kind:"global" as const}:{kind:"project" as const,project_id:admission.project_id!},access:ResourceAccessContext={actor:"system",task_scope:scope,allow_global:true},sources:StyleSourceRevision[]=[],admitted=bindings.flatMap(row=>[row.ref,...(row.dependencies??[])]);
  const retain=(rawSource:unknown,ref:ResourceRevisionRef)=>{const value=styleSourceRevisionSchema.parse(rawSource);if(!sameResourceRevision(value.metadata.ref,ref))throw Error("production_style_exact_source_missing");const {digest,...identity}=value.metadata.ref;if(productionDigest({metadata:{...value.metadata,ref:identity},body:value.body})!==digest)throw Error("production_style_source_digest");if(!sources.some(row=>sameResourceRevision(row.metadata.ref,ref))){if(sources.length>=64)throw Error("production_style_source_limit");sources.push(value);}return value;};
  const read=async(ref:ResourceRevisionRef,neutral=false)=>{requireOwnerScope(access,ref.scope);if(!neutral&&!admitted.some(row=>sameResourceRevision(row,ref)))throw Error("production_style_reference_not_admitted");const cached=sources.find(row=>sameResourceRevision(row.metadata.ref,ref));if(cached)return cached;signal.throwIfAborted();const value=unwrapResource(await this.options.styles.readRevision(access,ref));if(!value)throw Error("production_style_exact_source_missing");return retain(value,ref);};
  const root=await read(binding.ref);for(const source of await readStyleDependencies(access,root,this.options.styles)){if(!admitted.some(ref=>sameResourceRevision(ref,source.metadata.ref)))throw Error("production_style_reference_not_admitted");retain(source,source.metadata.ref);}
  if(root.body.schema_version===1)return{value:authoring,sources:sources.map(row=>row.metadata.ref),root:binding.ref};
  let selection:StyleSelection=admission.document.style_selection??{schema_version:1,preset:{...binding.ref,kind:"style"}};
  if(root.body.style_type!=="preset"&&selection.preset&&sameResourceRevision(selection.preset,binding.ref)){const {preset:_preset,...rest}=selection;selection={...rest,components:{[root.body.style_type]:{...binding.ref,kind:"style"},...selection.components}};}
  for(const ref of styleSelectionReferences(selection)){const source=await read(ref);for(const leaf of await readStyleDependencies(access,source,this.options.styles)){if(!admitted.some(ref=>sameResourceRevision(ref,leaf.metadata.ref)))throw Error("production_style_reference_not_admitted");retain(leaf,leaf.metadata.ref);}}
  const neutral=await this.options.neutral(signal);await read(neutral,true);const snapshots=sources.map(source=>({ref:source.metadata.ref,body:source.body})),resolved=resolveStyleSelection({selection,neutral,assets:snapshots}),slots=(shotId?resolved.shots.find(row=>row.shot_id===shotId)?.slots:undefined)??resolved.task,value:StyleInput={...authoring};
  const override=shotId?selection.shots?.find(row=>row.shot_id===shotId):undefined;
  for(const slot of ["art","brand","camera","layout"] as const){const ref=slots[slot].ref;
   if(!ref){if((override?.components[slot]===null||selection.components?.[slot]===null)&&authoring[slot]!==undefined)throw Error("production_style_selected_component_conflict");continue;}
   const applicable=slot==="layout"?purpose==="composition":slot==="camera"?purpose==="storyboard"||purpose==="shot-video":slot==="art"?purpose!=="composition":true,selected=findStyleComponent(ref,slot,snapshots).spec;if(applicable&&authoring[slot]!==undefined&&productionDigest(authoring[slot])!==productionDigest(selected))throw Error("production_style_selected_component_conflict");
   if(slot==="art")value.art=findStyleComponent(ref,slot,snapshots).spec;else if(slot==="brand")value.brand=findStyleComponent(ref,slot,snapshots).spec;else if(slot==="camera")value.camera=findStyleComponent(ref,slot,snapshots).spec;else value.layout=findStyleComponent(ref,slot,snapshots).spec;
  }
  signal.throwIfAborted();if(productionDigest(await this.options.originalAdmission(admission.task_id))!==productionDigest(admission))throw Error("production_style_original_owner");return{value:schema.parse(value),sources:sources.map(row=>row.metadata.ref),root:binding.ref,composition_fields:(["brand","layout"] as const).filter(slot=>Boolean(slots[slot].ref))};
 }
}
