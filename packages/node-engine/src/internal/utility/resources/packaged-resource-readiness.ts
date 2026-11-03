import {ResourceOwnerError,unwrapResource,type ResourceAttachmentStore,type ResourceOwnerRepository} from "@onepix/application";
import {resourceStateSchema,sameResourceRevision,type ResourceRevisionRef,type ResourceState,type StyleSourceBody} from "@onepix/domain";
import {type KnowledgeResourceOwner} from "@onepix/library-management";
import {type FileKnowledgeProjectionStore} from "@onepix/persistence";
import {StyleFontLoader,StyleSourceValidator} from "@onepix/resources/node";
import type {loadPackagedCreationResources} from "./packaged-inventory.js";
import type {DesktopCreationResourceSourcesOptions} from "./sources.js";
import {canonicalAgentJson} from "../../../../../persistence/src/agent-record-file.js";
interface Options{
 readonly inventory:Awaited<ReturnType<typeof loadPackagedCreationResources>>;
 readonly knowledge:KnowledgeResourceOwner;
 readonly index:Pick<FileKnowledgeProjectionStore,"ensure">;
 readonly styles:Pick<ResourceOwnerRepository<StyleSourceBody>,"readRevision">;
 readonly files:ResourceAttachmentStore;
 readonly resourcesRoot:string;
 readonly policyKeys:DesktopCreationResourceSourcesOptions["policyKeys"];
 readonly now:()=>string;
 readonly signal:AbortSignal;
}
const key=(ref:ResourceRevisionRef)=>canonicalAgentJson(ref);
/** Host-only package validation. This state grants no task/tool authority. */
export function createPackagedResourceReadiness(){
 const states=new Map<string,ResourceState>();
 const read=async(ref:ResourceRevisionRef)=>{const state=states.get(key(ref));return state?structuredClone(state):undefined;};
 const assert=async(ref:ResourceRevisionRef)=>{const state=await read(ref);if(!state?.status.effective_ref||!sameResourceRevision(state.status.effective_ref,ref))throw new ResourceOwnerError("validation_failed",state?.status.validation.issues.join("; ")||"Exact packaged source is not ready");};
 return Object.freeze({read,assert,async initialize(options:Options){
  options.signal.throwIfAborted();
  const context={actor:"system",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_builtinready",timestamp:options.now()} as const;
  const guard={check:async()=>options.signal.throwIfAborted(),assertActive:()=>options.signal.throwIfAborted()};
  await new StyleFontLoader({packagedRoot:options.resourcesRoot,files:options.files}).withPackagedSnapshot(async fonts=>{
  const validator=new StyleSourceValidator({files:options.files,fonts,styles:options.styles});
  const active=new Set<string>();
  const visit=async(ref:ResourceRevisionRef):Promise<void>=>{
   options.signal.throwIfAborted();if(states.has(key(ref)))return;
   if(active.has(key(ref)))throw Error("Packaged resource dependency cycle");active.add(key(ref));
   const source=await options.inventory.read(ref);if(!source||source.content.metadata.origin!=="system")throw Error("Exact package source is unavailable");
   let issues:string[]=[],projection:ResourceState["status"]["projection"]={ref,state:"not_required",issues:[]};
   try{
    for(const dependency of source.content.metadata.dependencies){await visit(dependency);await assert(dependency);}
    if(ref.kind==="knowledge"){
     const validated=unwrapResource(await options.knowledge.validateVersion(context,ref,guard));issues=[...validated.validation.issues];if(validated.validation.state!=="passed")throw Error(issues.join("; ")||"Knowledge source validation failed");
     const content=unwrapResource(await options.knowledge.readRevision(context,ref));
     if(content?.body.subtype==="document")projection=unwrapResource(await options.index.ensure(context,{...content,body:content.body},guard));
    }else if(ref.kind==="style"){
     const content=unwrapResource(await options.styles.readRevision(context,ref));if(!content)throw Error("Packaged style is missing");
     const result=await validator.validate(context,content);issues=[...result.issues];if(result.state!=="passed")throw Error(issues.join("; ")||"Style source validation failed");
    }
    // Skill schemas, full attachment bytes, compiled bundles and dependency pins
    // were verified by the package loader; no creator trial is impersonated.
    if(projection.state!=="ready"&&projection.state!=="not_required")throw Error(projection.issues.join("; ")||"Knowledge index is unavailable");
   }catch(error){options.signal.throwIfAborted();issues=[error instanceof Error?error.message.slice(0,512):"Package source validation failed"];}
   options.signal.throwIfAborted();active.delete(key(ref));
   states.set(key(ref),resourceStateSchema.parse({ref,state_revision:0,status:{lifecycle:"live",requested_enabled:true,effective_ref:issues.length?null:ref,validation:{ref,state:issues.length?"failed":"passed",issues},projection}}));
  };
  for(const header of await options.inventory.headers())await visit(header.metadata.ref);
  options.signal.throwIfAborted();
  });
 }});
}
