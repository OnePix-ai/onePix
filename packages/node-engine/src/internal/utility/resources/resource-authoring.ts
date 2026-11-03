import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalCreationValue, ResourceOwnerError, snapshotResourceOwnerInput, unwrapResource, type ResourceAttachmentStore, type ResourceMutationOutcome, type ResourceOwnedCurrent } from "@onepix/application";
import { resourceCommitReceiptSchema, sha256Schema, resourceMutableFieldsSchema, resourceScopeSchema, resourceRevisionRefSchema, resourceIdSchema, sameResourceScope, sameResourceRevision, styleSourceBodySchema, taskSessionIdSchema, type ResourceIdentity, type ResourceRevisionRef } from "@onepix/domain";
import { skillResourceBodySchema, type KnowledgeResourceOwner, type MemoryResourceOwner, type SkillResourceOwner, type StyleResourceOwner } from "@onepix/library-management";
import { parseSkillMarkdownV1, skillBundlePathV2Schema, skillBundleManifestV2ContractSchema } from "@onepix/skills";
import {portableJsonSchemaFromZod} from "@onepix/agent-contracts";
import { FileResourceManagementStore, FileResourceOwnerRepository, FileResourceIntentAdmissionStore, type ResourceManagementAdmission } from "@onepix/persistence";
import type { CreationResourceExecution } from "../task-session/creation-runner-factory.js";
import type { DesktopMemoryEvidence } from "./memory-evidence.js";
import { CreationManagementIntentError, creationManagementOperation, requireCreationManagementIntent } from "./resource-management-intent.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const byteHash=(value:Uint8Array)=>createHash("sha256").update(value).digest("hex");
const text=z.string().min(1).max(131072).refine(value=>Buffer.byteLength(value)<=131072);
const handle=z.string().min(1).max(128).regex(/^source_[a-zA-Z0-9_]+$/u);
const common={schema_version:z.literal(1),fields:resourceMutableFieldsSchema,scope:resourceScopeSchema.optional(),target:z.object({ref:resourceRevisionRefSchema,expected_state_revision:z.number().int().safe().nonnegative()}).strict().optional()};
const skillShape=skillResourceBodySchema.shape;
export const resourceAuthorInputSchema=z.discriminatedUnion("kind",[
 z.object({...common,kind:z.literal("knowledge"),source_handle:handle,content:text.optional()}).strict(),
 z.object({...common,kind:z.literal("memory"),preference_key:resourceIdSchema}).strict(),
 z.object({...common,kind:z.literal("skill"),retain_files:z.array(skillBundlePathV2Schema).max(16).describe("Existing bundle paths to retain while updating target. Omit for a new skill; files supplies all new files.").optional(),manifest:skillShape.manifest,markdown:skillShape.markdown.describe('Complete SKILL.md, starting with exactly two frontmatter fields, then the Markdown body: ---\nname: method\ndescription: Reusable method\n---\n# Instructions\nSteps to follow. Do not supply only the body or add other frontmatter fields.'),examples:skillShape.examples,resource_dependencies:skillShape.resource_dependencies,files:z.array(z.object({path:skillBundlePathV2Schema,media_type:z.string().max(128),text:text.optional(),source_handle:handle.optional()}).strict().refine(value=>(value.text===undefined)!==(value.source_handle===undefined))).max(16)}).strict(),
 z.object({...common,kind:z.literal("style"),body:styleSourceBodySchema.optional(),clone_source:resourceRevisionRefSchema.refine(ref=>ref.kind==="style").optional(),references:z.array(z.object({slot:z.enum(["logo","reference_image"]),source_handle:handle,purpose:z.string().max(512)}).strict()).max(4)}).strict().refine(value=>!!value.body||!!value.clone_source||!!value.target).refine(value=>!value.target||!value.clone_source),
]);
// Frozen bundle ingress is intentionally opaque to Zod's input-schema exporter.
// Describe the same structural contract without replacing dispatch validation.
export const resourceAuthorInputJsonSchema=portableJsonSchemaFromZod(z.discriminatedUnion("kind",[
 resourceAuthorInputSchema.options[0],resourceAuthorInputSchema.options[1],
 resourceAuthorInputSchema.options[2].extend({manifest:skillBundleManifestV2ContractSchema,resource_dependencies:z.array(resourceRevisionRefSchema.extend({kind:z.literal("skill")})).max(64).describe("Unique exact skill revisions only. Read knowledge, style or memory as reference content instead of declaring them as skill dependencies."),examples:skillShape.examples.describe("Every example must have a distinct id.")}),resourceAuthorInputSchema.options[3],
]),{reuseDefinitions:true});
export const resourceAuthorOutputSchema=z.object({schema_version:z.literal(1),receipt:resourceCommitReceiptSchema,settlement:z.enum(["not_required","pending","settled","superseded"]),completion_receipt:resourceCommitReceiptSchema.optional(),structural_proof:z.object({ref:resourceRevisionRefSchema,bundle_digest:sha256Schema}).strict().optional(),structural_diagnostic:z.object({state:z.literal("failed"),code:z.string().max(128),message:z.string().max(512)}).strict().optional(),saved:z.literal(true),readiness:z.object({validation:z.enum(["unverified","passed","pending","failed"]),projection:z.enum(["not_required","ready","pending","failed"]),evaluation:z.literal("not_run")}).strict(),applied:z.literal(false),source_handles:z.array(handle).max(32)}).strict();
export const resourceAuthorRejectionSchema=z.object({schema_version:z.literal(1),saved:z.literal(false),applied:z.literal(false),rejection:z.object({code:z.enum(["scope_denied","not_found","validation_failed","revision_conflict"]),reason:z.string().max(512)}).strict()}).strict();
export const resourceAuthorCommandOutputSchema=z.union([resourceAuthorOutputSchema,resourceAuthorRejectionSchema]);
export function resourceAuthorOutcomeStatus(output:z.infer<typeof resourceAuthorCommandOutputSchema>):"succeeded"|"failed"|"running"{
 if(!output.saved)return "failed";
 // Superseded is a completed historical save, never authority to overwrite its successor.
 return output.settlement==="pending"?"running":"succeeded";
}
export type ResourceAuthorInput=z.infer<typeof resourceAuthorInputSchema>;
/** Original invalid new-skill inputs cannot create a resource. Updates may have cloned before validation. */
export function resourceAuthorInputPreflight(input:ResourceAuthorInput,recovering=false){
 if(input.kind!=="skill")return;
 if(input.retain_files?.length&&!input.target)return {code:"resource_authoring_retained_skill_source_required",message:"retain_files requires an existing skill target. Omit retain_files when creating a new skill; put new files in files.",retryable:true};
 if(recovering&&input.target)return;
 if(input.resource_dependencies.some(ref=>ref.kind!=="skill")||new Set(input.resource_dependencies.map(ref=>canonicalCreationValue(ref))).size!==input.resource_dependencies.length)return {code:"resource_authoring_skill_dependencies_invalid",message:"resource_dependencies must contain unique exact skill revisions only. Use an empty array when there are no skill dependencies; knowledge, style and memory are reference content, not skill dependencies.",retryable:true};
 if(new Set(input.examples.map(example=>example.id)).size!==input.examples.length)return {code:"resource_authoring_skill_examples_invalid",message:"Every skill example must have a distinct id.",retryable:true};
 try{parseSkillMarkdownV1(input.markdown);}
 catch{return {code:"resource_authoring_skill_markdown_invalid",message:'markdown must be a complete SKILL.md with only name and description frontmatter: ---\nname: method\ndescription: Reusable method\n---\n# Instructions\nSteps to follow.',retryable:true};}
}
export type ResourceAuthorOutput=z.infer<typeof resourceAuthorOutputSchema>;
export type ResourceAuthorSource=ResourceManagementAdmission["sources"][number];
export interface ResourceAuthoringOptions {
 readonly root:string;
 readonly host:{readonly owners:{knowledge:KnowledgeResourceOwner;memory:MemoryResourceOwner;skill:SkillResourceOwner;style:StyleResourceOwner};readonly files:ResourceAttachmentStore;readonly catalog?:import("@onepix/application").ResourceCatalogPort;readonly memoryEvidence?:Pick<DesktopMemoryEvidence,"describe"|"resolve">};
 readonly execution:CreationResourceExecution;
 readonly signal:AbortSignal;
 resolveSources(handles?:readonly string[]):Promise<readonly ResourceAuthorSource[]>;
}
function binding(options:ResourceAuthoringOptions,raw:unknown){
 const input=snapshotResourceOwnerInput(raw,resourceAuthorInputSchema),execution=options.execution,scope=input.scope??execution.access.task_scope;
 const evidence=requireCreationManagementIntent(execution,{kind:input.kind,action:input.target?"update":input.kind==="style"&&input.clone_source?"clone":"create",scope});
 // An explicit global grant does not by itself publish private conversation/work content.
 if(!sameResourceScope(scope,evidence.scope)&&evidence.scope.kind!=="global")throw new CreationManagementIntentError("resource_authoring_private_source_scope_denied");
 const operation=creationManagementOperation(evidence,["author",input.kind,...(input.target?["update",input.target.ref.id]:[])]);
 return {input,execution,scope,evidence,operation,store:new FileResourceManagementStore(options.root)};
}
const preflightFailureCodes:Readonly<Record<string,"not_found"|"validation_failed"|"revision_conflict">>={
 resource_authoring_source_unavailable:"not_found",resource_authoring_target_missing:"not_found",resource_authoring_clone_source_missing:"not_found",
 resource_authoring_target_kind_mismatch:"validation_failed",resource_authoring_source_limit:"validation_failed",resource_authoring_journal_limit:"validation_failed",resource_authoring_skill_path_invalid:"validation_failed",resource_authoring_retained_skill_source_required:"validation_failed",resource_authoring_skill_markdown_invalid:"validation_failed",resource_authoring_skill_dependencies_invalid:"validation_failed",resource_authoring_skill_examples_invalid:"validation_failed",resource_authoring_stable_preference_required:"validation_failed",resource_authoring_revision_conflict:"revision_conflict",
};
/** Only prove rejection before any original admission; existing/uncertain effects still require recovery. */
export async function runResourceAuthorCommand(options:ResourceAuthoringOptions,raw:unknown,lookup=false):Promise<z.infer<typeof resourceAuthorCommandOutputSchema>|undefined>{
 const input=snapshotResourceOwnerInput(raw,resourceAuthorInputSchema),evidence=options.execution.management_evidence;
 await options.execution.revalidate();options.signal.throwIfAborted();
 try{return lookup?await lookupAuthoredResource(options,input):await authorCreationResource(options,input);}
 catch(error){
  if(!(error instanceof Error)||!evidence)throw error;
  const operation=creationManagementOperation(evidence,["author",input.kind,...(input.target?["update",input.target.ref.id]:[])]);
  const original=await new FileResourceManagementStore(options.root).get(operation,true);
  // Changed input is rejected before any effects, even if an earlier input already committed.
  if(error.message==="resource_management_original_conflict"&&original&&original.event_digest===evidence.digest&&original.input_digest!==hash(input)){
   await options.execution.revalidate();options.signal.throwIfAborted();
   return resourceAuthorRejectionSchema.parse({schema_version:1,saved:false,applied:false,rejection:{code:"revision_conflict",reason:error.message}});
  }
  const deniedScope=error instanceof ResourceOwnerError&&error.failure.code==="scope_denied";
  const code=error instanceof CreationManagementIntentError||deniedScope?"scope_denied":preflightFailureCodes[error.message];
  if(!code)throw error;
  if(original)throw error;
  await options.execution.revalidate();options.signal.throwIfAborted();
  return resourceAuthorRejectionSchema.parse({schema_version:1,saved:false,applied:false,rejection:{code,reason:deniedScope?"resource_authoring_source_scope_denied":error.message}});
 }
}
export async function lookupAuthoredResource(options:ResourceAuthoringOptions,raw:unknown):Promise<ResourceAuthorOutput|undefined>{
 const b=binding(options,raw);await b.execution.revalidate();options.signal.throwIfAborted();
 const admission=await b.store.get(b.operation,true);
 if(!admission)return undefined;
 if(admission.input_digest!==hash(b.input)||admission.event_digest!==b.evidence.digest)throw Error("resource_management_original_conflict");
 const result=await b.store.result(b.operation,resourceAuthorOutputSchema,true)??await lookupSettledAuthorSteps(options,b,admission);
 await b.execution.revalidate();options.signal.throwIfAborted();return result;
}
/** Recover delivered facts from exact child admissions/commits, without repeating effects. */
async function lookupSettledAuthorSteps(options:ResourceAuthoringOptions,b:ReturnType<typeof binding>,admission:ResourceManagementAdmission):Promise<ResourceAuthorOutput|undefined>{
 if(b.input.kind!=="knowledge")return undefined;
 if(!sameResourceScope(admission.scope,b.scope))throw Error("resource_management_original_conflict");
 const kind=b.input.kind,steps=new FileResourceIntentAdmissionStore({root:options.root,kind,body:z.unknown(),isSystemId:()=>false});
 const repository=new FileResourceOwnerRepository({root:options.root,kind,body:z.unknown(),isSystemId:()=>false});
 const read=async(operation_id:string)=>{
  const original=unwrapResource(await steps.readOriginal(b.execution.access,operation_id));
  if(!original)return undefined;
  const committed=await repository.lookupOperation(b.execution.access,operation_id,original.command_digest);
  if(committed.status==="conflict")throw Error("resource_management_original_conflict");
  if(committed.status!=="committed")return undefined;
  if(committed.receipt.command_digest!==original.command_digest||original.admitted_at!==admission.timestamp)throw Error("resource_management_original_conflict");
  return {original,receipt:committed.receipt};
 };
 const stepId=(name:string)=>`resource_operation_${hash([b.operation,name])}`;
 const saved=await read(stepId("save"));if(!saved)return undefined;
 const ref=saved.receipt.resource_ref,primary=saved.original.command.primary;
 if(!ref||ref.kind!==kind||!sameResourceScope(ref.scope,b.scope)||ref.id!==(b.input.target?.ref.id??`authored-${hash(b.operation).slice(0,48)}`)||primary?.kind!=="content"||primary.content.metadata.name!==b.input.fields.name||!sameResourceRevision(primary.content.metadata.ref,ref))throw Error("resource_management_original_conflict");
 const settled=async(name:string)=>{
  const base=await read(stepId(name));if(!base)return undefined;
  const completion=await read(`resource_operation_settle_${hash({parent:base.original.operation_id,intent_digest:base.original.intent_digest,command_digest:base.original.command_digest})}`);
  if(!completion)return undefined;
  if(!base.receipt.resource_ref||!completion.receipt.resource_ref||!sameResourceRevision(base.receipt.resource_ref,ref)||!sameResourceRevision(completion.receipt.resource_ref,ref))throw Error("resource_management_original_conflict");
  return completion.receipt;
 };
 const validated=await settled("validate");if(!validated)return undefined;
 const completed=await settled("index");if(!completed)return undefined;
 const result=completed.result;
 return resourceAuthorOutputSchema.parse({schema_version:1,receipt:saved.receipt,settlement:"settled",completion_receipt:completed,saved:true,applied:false,source_handles:admission.sources.map(source=>source.handle),readiness:{validation:"validation"in result?result.validation:"pending",projection:"projection"in result?result.projection:"pending",evaluation:"not_run"}});
}
export async function authorCreationResource(options:ResourceAuthoringOptions,raw:unknown):Promise<ResourceAuthorOutput>{
 const b=binding(options,raw),{input,execution,scope,evidence,operation,store}=b;
 const invalid=resourceAuthorInputPreflight(input);if(invalid)throw Error(invalid.code);
 let retainedSources:readonly ResourceAuthorSource[]=[];
 const check=async()=>{
  options.signal.throwIfAborted();await execution.revalidate();options.signal.throwIfAborted();
  if(retainedSources.length){const current=await options.resolveSources(retainedSources.map(source=>source.handle));for(const source of retainedSources){const actual=current.find(item=>item.handle===source.handle);if(!actual||actual.digest!==source.digest||actual.media_type!==source.media_type)throw Error("resource_authoring_source_permission_changed");}}
  options.signal.throwIfAborted();
 };
 await check();
 let admission=await store.get(operation);
 if(admission&&admission.input_digest!==hash(input))throw Error("resource_management_original_conflict");
 const previous=await store.result(operation,resourceAuthorOutputSchema);if(previous){await check();return previous;}
 const target=input.target;
 if(target&&target.ref.kind!==input.kind)throw Error("resource_authoring_target_kind_mismatch");
 const originalTarget=target?unwrapResource<import("@onepix/application").ResourceOwnedRevision<unknown>|undefined>(await options.host.owners[input.kind].readRevision(execution.access,target.ref)):undefined;
 await check();
 if(target&&!originalTarget)throw Error("resource_authoring_target_missing");
 const protectedTarget=originalTarget?.metadata.origin==="system";
 const requireUnambiguous=async(ref:ResourceRevisionRef,name:string)=>{
  // A matching immutable original admission has already bound this exact source; mutable names cannot revoke replay.
  if(admission)return;
  if(!options.host.catalog)throw Error("resource_authoring_target_catalog_required");
  const scopes=execution.access.task_scope.kind==="global"?[execution.access.task_scope]:[execution.access.task_scope,...(execution.access.allow_global?[{kind:"global" as const}]:[])];
  let count=0,unbounded=false;
  for(const candidateScope of scopes){const page=unwrapResource(await options.host.catalog.list(execution.access,{scope:candidateScope,kinds:[ref.kind],query:name,lifecycle:"all",defaults_only:false,limit:64}));await check();count+=page.items.filter(item=>item.name===name).length;unbounded ||= !!page.next_cursor;}
  requireCreationManagementIntent(execution,{kind:input.kind,action:target?"update":"clone",scope,target:{id:ref.id,scope:ref.scope,name,name_ambiguous:unbounded||count!==1}});
 };
 if(target)await requireUnambiguous(target.ref,originalTarget!.metadata.name);
 if(target){
   requireCreationManagementIntent(execution,{kind:input.kind,action:"update",scope,target:{id:target.ref.id,scope:target.ref.scope,name:originalTarget!.metadata.name}});
   if(!protectedTarget&&!sameResourceScope(target.ref.scope,scope))throw new CreationManagementIntentError("resource_authoring_target_scope_mismatch");
   if(protectedTarget&&input.kind!=="style"&&input.kind!=="skill")throw new CreationManagementIntentError("resource_authoring_protected_target");
   if(!admission){const current=unwrapResource<ResourceOwnedCurrent<unknown>|undefined>(await options.host.owners[input.kind].get(execution.access,{id:target.ref.id,kind:target.ref.kind,scope:target.ref.scope}));await check();if(!current||!sameResourceRevision(current.content.metadata.ref,target.ref)||current.state.state_revision!==target.expected_state_revision)throw Error("resource_authoring_revision_conflict");}
 }
 if(input.kind==="style"&&input.clone_source){
  const original=unwrapResource(await options.host.owners.style.readRevision(execution.access,input.clone_source));await check();
  if(!original)throw Error("resource_authoring_clone_source_missing");
  await requireUnambiguous(input.clone_source,original.metadata.name);
  requireCreationManagementIntent(execution,{kind:"style",action:"clone",scope,target:{id:input.clone_source.id,scope:input.clone_source.scope,name:original.metadata.name}});
 }
 if(input.kind==="skill"){
  const paths=input.files.map(file=>file.path.normalize("NFC"));if(new Set(paths).size!==paths.length||paths.some(path=>! /^(assets|references|scripts|templates|tests)\//u.test(path)))throw Error("resource_authoring_skill_path_invalid");
 }
 let memoryEvidence:Awaited<ReturnType<DesktopMemoryEvidence["describe"]>>,memoryContent:string|undefined;
 if(input.kind==="memory"){
  const projected=`task_session_event_${createHash("sha256").update(JSON.stringify(evidence.event_id)).digest("hex").slice(0,26)}`;
  memoryEvidence=await options.host.memoryEvidence?.describe(execution.access,taskSessionIdSchema.parse(execution.task_session_id),projected);await check();
  const resolved=memoryEvidence&&await options.host.memoryEvidence?.resolve(execution.access,memoryEvidence);await check();
  if(!memoryEvidence||!resolved?.preference)throw Error("resource_authoring_stable_preference_required");
  memoryContent=resolved.preference.content;
 }
 if(!admission){
  const requested=input.kind==="knowledge"?[input.source_handle]:input.kind==="skill"?input.files.flatMap(file=>file.source_handle?[file.source_handle]:[]):input.kind==="style"?input.references.map(reference=>reference.source_handle):[];
  const available=await options.resolveSources(requested);await check();
  const sources=[...new Set(requested)].map(id=>{const found=available.find(source=>source.handle===id);if(!found)throw Error("resource_authoring_source_unavailable");return found;});
  if(sources.some(source=>Buffer.from(source.base64,"base64").length>2_097_152)||sources.reduce((sum,source)=>sum+Buffer.from(source.base64,"base64").length,0)>4_194_304)throw Error("resource_authoring_source_limit");
  admission=await store.admit({schema_version:1,operation_id:operation,task_session_id:execution.task_session_id,event_id:evidence.event_id,event_digest:evidence.digest,scope,input_digest:hash(input),timestamp:execution.action.timestamp,input:JSON.parse(JSON.stringify(input)),sources},check);
 }
 if(admission.event_digest!==evidence.digest||!sameResourceScope(admission.scope,scope))throw Error("resource_management_original_conflict");
 retainedSources=admission.sources;
 await check();
 const identity:ResourceIdentity={kind:input.kind,id:target&&!protectedTarget?target.ref.id:`authored-${hash(operation).slice(0,48)}`,scope};
 const step=(name:string)=>({...execution.access,operation_id:`resource_operation_${hash([operation,name])}`,timestamp:admission!.timestamp});
 const source=(id:string)=>{const found=admission!.sources.find(item=>item.handle===id);if(!found)throw Error("resource_authoring_source_unavailable");const bytes=Buffer.from(found.base64,"base64");if(bytes.toString("base64")!==found.base64||byteHash(bytes)!==found.digest)throw Error("resource_authoring_source_digest_mismatch");return {found,bytes};};
 const put=async(bytes:Uint8Array,media_type:string,owner:ResourceIdentity=identity)=>{await check();const ref=unwrapResource(await options.host.files.put(execution.access,owner,{media_type,bytes}));await check();return ref;};
 const owner=options.host.owners[input.kind];
 const mutate=async(name:string,intent:unknown):Promise<ResourceMutationOutcome>=>{await check();const outcome=unwrapResource(await owner.mutate(step(name),intent));await check();return outcome;};
 const cloneSource=(protectedTarget?target!.ref:input.kind==="style"?input.clone_source:undefined);
 let cloned:import("@onepix/application").ResourceOwnedRevision<unknown>|undefined;
 if(cloneSource){
   if(!protectedTarget){const original=unwrapResource<import("@onepix/application").ResourceOwnedRevision<unknown>|undefined>(await owner.readRevision(execution.access,cloneSource));await check();if(!original)throw Error("resource_authoring_clone_source_missing");await requireUnambiguous(cloneSource,original.metadata.name);requireCreationManagementIntent(execution,{kind:input.kind,action:"clone",scope,target:{id:cloneSource.id,scope:cloneSource.scope,name:original.metadata.name}});}
   const copy=await mutate("clone",{schema_version:1,action:"clone",identity,source:cloneSource,reason:"Clone original protected or selected resource before editing"});
   cloned=unwrapResource<import("@onepix/application").ResourceOwnedRevision<unknown>|undefined>(await owner.readRevision(execution.access,copy.receipt.resource_ref!));await check();
   if(!cloned)throw Error("resource_authoring_clone_missing");
 }
 const expectedRevision=cloned?0:target?.ref.revision;
 const create=(body:unknown)=>mutate("save",{schema_version:1,action:expectedRevision===undefined?"create":"update",...(expectedRevision===undefined?{}:{expected_revision:expectedRevision,expected_state_revision:cloned?0:target!.expected_state_revision}),identity,fields:input.fields,body,reason:"Save original user-requested authored resource"});
 let saved:ResourceMutationOutcome;
 let structural:Pick<ResourceAuthorOutput,"structural_proof"|"structural_diagnostic">={};
 let validation:ResourceAuthorOutput["readiness"]["validation"]="unverified",projection:ResourceAuthorOutput["readiness"]["projection"]="pending";
 if(input.kind==="knowledge"){
  let collectionRef:ResourceRevisionRef;
  if(target){const previous=originalTarget!.body as import("@onepix/library-management").KnowledgeResourceBody;if(previous.subtype!=="document")throw Error("resource_authoring_document_target_required");collectionRef=previous.collection;}
  else {
   const collectionIdentity:ResourceIdentity={kind:"knowledge",id:`collection-${hash(operation).slice(0,48)}`,scope};
   await check();const collection=unwrapResource(await options.host.owners.knowledge.mutate(step("collection"),{schema_version:1,action:"create",identity:collectionIdentity,fields:{...input.fields,name:"Conversation knowledge"},body:{schema_version:1,subtype:"collection",description:"Original conversation and retained source snapshots"},reason:"Create collection for original authored document"}));await check();
   unwrapResource(await options.host.owners.knowledge.mutate(step("collection-validate"),{schema_version:1,action:"validate",identity:collectionIdentity,expected_revision:0,expected_state_revision:0,reason:"Validate collection structure"}));await check();collectionRef=collection.receipt.resource_ref!;
  }
  const original=source(input.source_handle),literal=new TextDecoder("utf-8",{fatal:true}).decode(original.bytes),content=input.content??literal;
  if(!content.trim()||content.includes("\0"))throw Error("resource_authoring_text_invalid");
  const snapshot=await put(original.bytes,original.found.media_type),section=await put(Buffer.from(content),"text/plain");
  let quote="";for(const point of literal){if(Buffer.byteLength(quote+point)>4096)break;quote+=point;}
  const inference=original.found.kind!=="user"||input.content!==undefined;
  saved=await create({schema_version:1,subtype:"document",collection:collectionRef,source:{origin:{kind:"authored",description:original.found.provenance},snapshot,captured_at:admission.timestamp,attribution:original.found.provenance,usage:{state:"unknown"}},interpretation:inference?"inference":"source_material",evidence:{authority:{level:"unassessed",rationale:""},inference:inference?{rationale:"Conversation-authored material; no independent factual assessment",sources:[{kind:"source_excerpt",content_digest:snapshot.digest,offset:0,byte_length:Buffer.byteLength(quote),quote}]}:null,assessments:[],human_reviews:[]},sections:[{id:"text",title:input.fields.name,format:"text",content:section}]});
 }else if(input.kind==="memory"){
  saved=await create({schema_version:1,preference_key:input.preference_key,content:memoryContent!,basis:"explicit",evidence:[memoryEvidence!],merged_sources:[]});projection="not_required";
 }else if(input.kind==="skill"){
  const paths=input.files.map(file=>file.path.normalize("NFC"));if(new Set(paths).size!==paths.length||paths.some(path=>! /^(assets|references|scripts|templates|tests)\//u.test(path)))throw Error("resource_authoring_skill_path_invalid");
  const files:import("@onepix/library-management").SkillResourceBody["files"]=[];
  if(input.retain_files?.length){
   const prior=(cloned??originalTarget)?.body as import("@onepix/library-management").SkillResourceBody|undefined;
   if(!prior)throw Error("resource_authoring_retained_skill_source_required");
   for(const path of input.retain_files){const file=prior.files.find(file=>file.path===path);if(!file||paths.includes(path))throw Error("resource_authoring_retained_skill_file_mismatch");files.push(file);}
  }
  for(const file of input.files){const bytes=file.source_handle?source(file.source_handle).bytes:Buffer.from(file.text!);files.push({path:file.path,encoding:file.media_type.startsWith("text/")?"utf8":"base64",ref:await put(bytes,file.media_type)});}
  const markdown=parseSkillMarkdownV1(input.markdown);
  saved=await create({schema_version:1,manifest:{...input.manifest,id:identity.id},markdown:`---\nname: ${JSON.stringify(identity.id)}\ndescription: ${JSON.stringify(input.manifest.description)}\n---\n${markdown.body}`,files,resource_dependencies:input.resource_dependencies,examples:input.examples});projection="not_required";
  const compiled=await options.host.owners.skill.readCandidateSource(execution.access,saved.receipt.resource_ref!);await check();
  structural=compiled.status==="ok"&&compiled.value?{structural_proof:{ref:compiled.value.ref,bundle_digest:compiled.value.bundle.bundle_digest}}:{structural_diagnostic:{state:"failed",code:compiled.status==="error"?compiled.error.code:"candidate_unavailable",message:compiled.status==="error"?compiled.error.message.slice(0,512):"Saved source is no longer the current live candidate"}};
 }else{
  let body=input.body??((cloned??originalTarget)?.body as import("@onepix/domain").StyleSourceBody|undefined);
  if(body&&cloned){
   const original=originalTarget??unwrapResource(await options.host.owners.style.readRevision(execution.access,cloneSource!));
   const replacements=new Map<string,unknown>();
   const collect=(before:unknown,after:unknown):void=>{if(!before||typeof before!=="object"||!after||typeof after!=="object")return;if("manifest_digest"in before){replacements.set(canonicalCreationValue(before),after);return;}for(const [key,value]of Object.entries(before))collect(value,Reflect.get(after,key));};
   collect(original?.body,cloned.body);
   const replace=(value:unknown):unknown=>{if(!value||typeof value!=="object")return value;const replacement=replacements.get(canonicalCreationValue(value));if(replacement)return replacement;return Array.isArray(value)?value.map(replace):Object.fromEntries(Object.entries(value).map(([key,item])=>[key,replace(item)]));};
   body=styleSourceBodySchema.parse(replace(body));
  }
  if(!body)throw Error("resource_authoring_style_body_required");body=structuredClone(body);
  for(const reference of input.references){const original=source(reference.source_handle),file=await put(original.bytes,original.found.media_type);
   if(body.schema_version===2&&body.style_type==="brand"&&reference.slot==="logo")body.spec.logo=file;
   else if(body.schema_version===2&&body.style_type==="art"&&reference.slot==="reference_image")body.spec.reference_images.push({file,purpose:reference.purpose});
   else if(body.schema_version===1&&reference.slot==="reference_image")body.guidance.reference_images.push({file,purpose:reference.purpose});
   else throw Error("resource_authoring_style_reference_slot_invalid");
  }
  body=styleSourceBodySchema.parse(body);
  saved=await create(body);
 }
 if(input.kind==="knowledge"||input.kind==="memory"){
  const verified=await mutate("validate",{schema_version:1,action:"validate",identity,expected_revision:saved.receipt.resource_ref!.revision,expected_state_revision:saved.receipt.state_revision!,reason:"Check saved source structure and original evidence"});
  const indexed=input.kind==="knowledge"?await mutate("index",{schema_version:1,action:"rebuild_projection",identity,expected_revision:saved.receipt.resource_ref!.revision,expected_state_revision:(verified.completion_receipt??verified.receipt).state_revision!,reason:"Index exact saved text locally"}):undefined;
  saved={...saved,settlement:(indexed??verified).settlement,completion_receipt:(indexed??verified).completion_receipt??(indexed??verified).receipt};
  const result=saved.completion_receipt!.result;
  validation="validation"in result?result.validation:"pending";
  projection=input.kind==="memory"?"not_required":"projection"in result?result.projection:"pending";
 }
 const output=resourceAuthorOutputSchema.parse({schema_version:1,...saved,...structural,saved:true,readiness:{validation,projection,evaluation:"not_run"},applied:false,source_handles:admission.sources.map(source=>source.handle)});
 return store.complete(operation,output,resourceAuthorOutputSchema,check);
}
