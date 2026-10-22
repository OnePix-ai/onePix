import {unwrapResource,canonicalCreationValue,type ResourceAccessContext} from "@onepix/application";
import {ResourceSelectionResolver,readSkillGuidance,SkillResourceOwner} from "@onepix/library-management";
import {creationDocumentSchema,currentTaskComposition,sameResourceRevision,type CreationDocumentV2,type TaskSessionV1} from "@onepix/domain";
import {resolveCreationStylePins} from "../task-session/creation-resources.js";
import type {createDesktopCreationResourceSources} from "./sources.js";
type Sources=Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
/** Metadata only; a directory entry neither adopts content nor grants its actions. */
export async function readCreationResourceDirectory(sources:Sources,access:ResourceAccessContext,signal:AbortSignal){
 signal.throwIfAborted();
 const page=unwrapResource(await sources.catalog.list(access,{scope:access.task_scope,kinds:["knowledge","skill","style"],query:"",lifecycle:"live",defaults_only:false,limit:16}));
 signal.throwIfAborted();return page;
}
/** Rechecked by the existing original mutation admission, including immediately before CAS. */
export async function validateCreationResourceBindings(host:Sources,task:TaskSessionV1,from:CreationDocumentV2,raw:CreationDocumentV2,signal:AbortSignal){
 from=creationDocumentSchema.parse(from);
 const proposed=creationDocumentSchema.parse(raw),explicit=currentTaskComposition(task.agent_composition)!.source_selections;
 const access={actor:"agent" as const,task_scope:task.project_id?{kind:"project" as const,project_id:task.project_id}:{kind:"global" as const},allow_global:true};
 const resolver=new ResourceSelectionResolver({catalog:host.catalog,owners:host.repositories});
 const style=(doc:CreationDocumentV2)=>({bindings:doc.resource_bindings.filter(b=>b.ref.kind==="style"),selection:doc.style_selection??null});
 if(explicit.style&&canonicalCreationValue(style(from))!==canonicalCreationValue(style(proposed)))throw Error("creation_resource_explicit_selection");
 if(canonicalCreationValue(style(from))!==canonicalCreationValue(style(proposed))){
  const roots=proposed.resource_bindings.filter(binding=>binding.ref.kind==="style"&&!binding.target_shot_id),preset=proposed.style_selection?.preset;
  if(roots.length>1||proposed.style_selection&&roots.length!==1||preset&&roots[0]&&!sameResourceRevision(roots[0].ref,preset)||preset===null&&roots[0]?.ref.id!=="onepix-neutral")throw Error("creation_resource_style_root_mismatch");
 }
 const structural=new SkillResourceOwner({...host.ownerDependencies.skill,files:host.files,bytesDigest:host.bytesDigest,runtime:{snapshot:async()=>{throw Error("Guidance grants no execution");}}});
 const checks: (()=>Promise<unknown>)[]=[];
 for(const binding of proposed.resource_bindings){
  signal.throwIfAborted();
  if(from.resource_bindings.some(old=>canonicalCreationValue(old)===canonicalCreationValue(binding))&&(binding.ref.kind!=="style"||canonicalCreationValue(from.style_selection??null)===canonicalCreationValue(proposed.style_selection??null)))continue;
  const selected=binding.ref.kind==="knowledge"?explicit.knowledge:binding.ref.kind==="skill"?explicit.skills:[];
  if(selected.length&&!selected.some(ref=>sameResourceRevision(ref,binding.ref)))throw Error("creation_resource_explicit_selection");
  const exact=async()=>{
   for(const ref of [binding.ref,...(binding.dependencies??[])]){signal.throwIfAborted();unwrapResource(await resolver.resolve(access,{kind:"exact",ref}));if(host.inventory.isSystemId(ref.kind,ref.id))await host.readiness.assert(ref);}
  };
  await exact();checks.push(exact);
  const source=unwrapResource<import("@onepix/application").ResourceOwnedRevision<unknown>|undefined>(await host.repositories[binding.ref.kind].readRevision(access,binding.ref));if(!source)throw Error("creation_resource_source_missing");
  const expected=binding.ref.kind==="style"?(await resolveCreationStylePins(host,access,binding.ref,binding.target_shot_id?undefined:proposed.style_selection)).stylePins.filter(ref=>!sameResourceRevision(ref,binding.ref)):binding.ref.kind==="skill"?(await readSkillGuidance(access,[binding.ref],structural)).filter(source=>!sameResourceRevision(source.ref,binding.ref)).map(source=>source.ref):source.metadata.dependencies;
  if(expected.length!==(binding.dependencies??[]).length||expected.some(ref=>!binding.dependencies?.some(pin=>sameResourceRevision(pin,ref))))throw Error("creation_resource_dependency_mismatch");
 }
 for(const check of checks)await check();signal.throwIfAborted();
}
