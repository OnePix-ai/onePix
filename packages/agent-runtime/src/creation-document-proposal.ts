import {z} from "zod";
import {creationDocumentSchema,type CreationDocumentV2} from "@onepix/domain";

function objectSchema(schema:z.ZodType):z.ZodObject|undefined{
 if(schema instanceof z.ZodOptional||schema instanceof z.ZodNullable)return objectSchema(schema.unwrap() as z.ZodType);
 if(!(schema instanceof z.ZodObject))return;
 // References are atomic identities, never merged with a different reference.
 if("digest" in schema.shape||"task_id" in schema.shape||"ref" in schema.shape)return;
 return schema;
}
function partialObject(schema:z.ZodObject):z.ZodObject{
 return z.object(Object.fromEntries(Object.entries(schema.shape).map(([key,field])=>{
  const original=field as z.ZodType,nested=objectSchema(original);
  let proposal:z.ZodType=nested?partialObject(nested):original;
  if(original.isOptional()&&!original.isNullable())proposal=proposal.nullable();
  return [key,proposal.optional()];
 }))).strict();
}
function shape(document:CreationDocumentV2){return creationDocumentSchema.options.find(schema=>schema.shape.work_kind.value===document.work_kind)!;}
export function creationDocumentProposalSchema(document:CreationDocumentV2){
 return partialObject(z.object({...shape(document).shape,id:z.literal(document.id),revision:z.literal(document.revision+1)})).superRefine((proposal,ctx)=>{
  if(!Object.keys(proposal).some(key=>!["id","revision","schema_version","work_kind"].includes(key)))ctx.addIssue({code:"custom",message:"Document proposal requires a changed section",params:{constraint:"document_changes_required"}});
 });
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
export function compileCreationDocumentProposal(document:CreationDocumentV2,proposal:Record<string,unknown>):unknown{
 // A newly proposed continuity section has no existing inventory to preserve.
 // Seed only its host version and empty collections; explicit values still merge
 // unchanged and the complete document validator must resolve every reference.
 const continuity=proposal.continuity;
 const base=document.work_kind==="video"&&document.continuity===undefined&&continuity!==null&&typeof continuity==="object"&&!Array.isArray(continuity)?
  {...document,continuity:{schema_version:1,visual_pins:[],voice_pins:[]}}:document;
 return {...merge(base as unknown as Record<string,unknown>,proposal,shape(document)),id:document.id,revision:document.revision+1};
}
