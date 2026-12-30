import {z} from "zod";
import {sourceBatchSchema} from "@onepix/agent-contracts";
import {applyCreationEdit,CreationEditError,creationDocumentSchema,precisionEditSchema,type CreationDocumentV2} from "@onepix/domain";
import {audioBindingsSchema,compileAudioBindings,compileSeriesAudioBindings,seriesAudioBindingsSchema,type AudioSources} from "./creation-audio-bindings.js";
import {audioGainRangeSchema,canAdjustAudioRange,canReplaceDialogueRange,compileAudioGainRange,compileDialogueRange,dialogueRangeSchema} from "./creation-dialogue-range.js";

function objectSchema(schema:z.ZodType):z.ZodObject|undefined{
 if(schema instanceof z.ZodOptional||schema instanceof z.ZodNullable)return objectSchema(schema.unwrap() as z.ZodType);
 if(!(schema instanceof z.ZodObject))return;
 // References are atomic identities, never merged with a different reference.
 if("digest" in schema.shape||"task_id" in schema.shape||"ref" in schema.shape)return;
 return schema;
}
function partialObject(schema:z.ZodObject):z.ZodObject{
 return z.object(Object.fromEntries(Object.entries(schema.shape).map(([key,field])=>{
  const original=field as z.ZodType;
  if(key==="delivery_fps")return [key,original];
  const nested=objectSchema(original);
  let proposal:z.ZodType=nested?partialObject(nested):original;
  if(original.isOptional()&&!original.isNullable())proposal=proposal.nullable();
  return [key,proposal.optional()];
 }))).strict();
}
function shape(document:CreationDocumentV2){return creationDocumentSchema.options.find(schema=>schema.shape.work_kind.value===document.work_kind)!;}
export function creationDocumentProposalKinds(document:CreationDocumentV2,initialWorkKinds:readonly CreationDocumentV2["work_kind"][]=[]):readonly CreationDocumentV2["work_kind"][]{
 if(document.work_kind!=="video"||document.shots.length||document.artifacts.length||document.audio_tracks.length||document.timeline.clips.length||document.production)return[document.work_kind];
 return creationDocumentSchema.options.map(schema=>schema.shape.work_kind.value).filter(kind=>kind===document.work_kind||initialWorkKinds.includes(kind));
}
export function creationInitialDocumentProposalSchema(document:CreationDocumentV2,initialWorkKinds:readonly CreationDocumentV2["work_kind"][],kind:unknown){
 const selected=creationDocumentSchema.options.find(schema=>schema.shape.work_kind.value!==document.work_kind&&schema.shape.work_kind.value===kind&&creationDocumentProposalKinds(document,initialWorkKinds).includes(schema.shape.work_kind.value));
 return selected?partialObject(z.object({...selected.shape,id:z.string().pipe(z.literal(document.id)),revision:z.number().pipe(z.literal(document.revision+1))})).required({work_kind:true}):undefined;
}
export function canEditTimeline(document:CreationDocumentV2) {
 return document.work_kind==="video"&&(document.timeline.clips.length>0 ||
   document.audio_tracks.some(t=>t.role==="source"&&!t.locked&&t.clips.length));
}

export function creationDocumentProposalSchema(document:CreationDocumentV2,initialWorkKinds:readonly CreationDocumentV2["work_kind"][]=[],sources:AudioSources=new Map(),batchLimit=0){
 const base=partialObject(z.object({...shape(document).shape,id:z.literal(document.id),revision:z.literal(document.revision+1)}));
 const withBindings=!sources.size?base:document.work_kind==="series"
  ?base.extend({bind_audio_sources:seriesAudioBindingsSchema.optional()})
  :base.extend({bind_audio_tracks:audioBindingsSchema().optional()});
 const withDialogue=sources.size&&document.work_kind==="video"&&canReplaceDialogueRange(document)
  ?withBindings.extend({replace_dialogue_range:dialogueRangeSchema.optional()})
  :withBindings;
 const withGain=canAdjustAudioRange(document)?withDialogue.extend({adjust_audio_range:audioGainRangeSchema.optional()}):withDialogue;
 const withTimeline=canEditTimeline(document)?withGain.extend({timeline_edit:precisionEditSchema.optional()}):withGain;
 const withBatch=batchLimit?withTimeline.extend({
  prepare_sources:sourceBatchSchema.shape.files.max(batchLimit).superRefine((files,ctx)=>{
   const occupied=new Set(document.artifacts.map(artifact=>artifact.id));
   for(const [index,file] of files.entries()){
    if(occupied.has(file.id))ctx.addIssue({code:"custom",path:[index,"id"],message:"Artifact ID already exists"});
   }
  }).optional(),
 }):withTimeline;
 const current=withBatch.superRefine((proposal,ctx)=>{
  if(proposal.prepare_sources!==undefined&&Object.keys(proposal).length!==1){
   ctx.addIssue({code:"custom",path:["prepare_sources"],message:"Submit source preparation alone"});
  }
  for(const key of ["bind_audio_sources","bind_audio_tracks","replace_dialogue_range","adjust_audio_range","timeline_edit"]){
   if(proposal[key]!==undefined&&Object.keys(proposal).some(field=>!["id","revision","schema_version","work_kind",key].includes(field))){
    ctx.addIssue({code:"custom",path:[key],message:"Submit this edit without other document changes"});
   }
  }
  if(!Object.keys(proposal).some(key=>!["id","revision","schema_version","work_kind"].includes(key)))ctx.addIssue({code:"custom",message:"Document proposal requires a changed section",params:{constraint:"document_changes_required"}});
 });
 const declarations=creationDocumentSchema.options.flatMap(schema=>{const selected=creationInitialDocumentProposalSchema(document,initialWorkKinds,schema.shape.work_kind.value);return selected?[selected]:[];});
 return declarations.length?z.union([current,...declarations]):current;
}
function merge(base:Record<string,unknown>,patch:Record<string,unknown>,schema:z.ZodObject):Record<string,unknown>{
 const next=structuredClone(base);
 for(const [key,value] of Object.entries(patch)){
  const field=schema.shape[key] as z.ZodType,nested=objectSchema(field);
  if(value===null&&field.isOptional()&&!field.isNullable()){delete next[key];continue;}
  const previous=next[key];
  next[key]=nested&&value!==null&&typeof value==="object"&&!Array.isArray(value)?merge(previous!==null&&typeof previous==="object"&&!Array.isArray(previous)?previous as Record<string,unknown>:{},value as Record<string,unknown>,nested):structuredClone(value);
 }
 return next;
}
/** A model proposal never becomes state until the complete canonical validator and owner admit it. */
export function compileCreationDocumentProposal(document:CreationDocumentV2,proposal:Record<string,unknown>,initialWorkKinds:readonly CreationDocumentV2["work_kind"][]=[],sources:AudioSources=new Map()):unknown{
 if(document.work_kind==="video"&&proposal.timeline_edit!==undefined){
  const edit=precisionEditSchema.parse(proposal.timeline_edit);
  try {return applyCreationEdit(document,edit);}
  catch(error){
   if(!(error instanceof CreationEditError))throw error;
   const field=error.code==="STALE_REVISION"?"expected_revision":"delta_frames";
   throw new z.ZodError([{code:"custom",path:["document","timeline_edit",field],message:error.code}]);
  }
 }
 if(document.work_kind==="series"&&proposal.bind_audio_sources!==undefined)return compileSeriesAudioBindings(document,proposal.bind_audio_sources,sources);
 if(document.work_kind==="video" && proposal.bind_audio_tracks!==undefined)return compileAudioBindings(document,proposal.bind_audio_tracks,sources);
 if(document.work_kind==="video" && proposal.replace_dialogue_range!==undefined)return compileDialogueRange(document,proposal.replace_dialogue_range,sources);
 if(document.work_kind==="video" && proposal.adjust_audio_range!==undefined)return compileAudioGainRange(document,proposal.adjust_audio_range);
 if(proposal.work_kind!==undefined&&proposal.work_kind!==document.work_kind){
  const patch=creationDocumentProposalSchema(document,initialWorkKinds).parse(proposal),selected=creationDocumentSchema.options.find(schema=>schema.shape.work_kind.value===proposal.work_kind)!;
  const base={schema_version:document.schema_version,id:document.id,revision:document.revision+1,work_kind:proposal.work_kind,brief:{title:document.brief.title,objective:document.brief.objective,language:document.brief.language},artifacts:document.artifacts,resource_bindings:document.resource_bindings,...(document.style_selection?{style_selection:document.style_selection}:{}),...(proposal.work_kind==="asset_preparation"?{packages:[]}:{series:{}})};
  return {...merge(base,patch,selected),id:document.id,revision:document.revision+1};
 }
 // A newly proposed continuity section has no existing inventory to preserve.
 // Seed only its host version and empty collections; explicit values still merge
 // unchanged and the complete document validator must resolve every reference.
 const continuity=proposal.continuity;
 const base=document.work_kind==="video"&&document.continuity===undefined&&continuity!==null&&typeof continuity==="object"&&!Array.isArray(continuity)?
  {...document,continuity:{schema_version:1,visual_pins:[],voice_pins:[]}}:document;
 return {...merge(base as unknown as Record<string,unknown>,proposal,shape(document)),id:document.id,revision:document.revision+1};
}
