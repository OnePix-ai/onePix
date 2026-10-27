import { executeSettingsResource } from "./settings-service.js";
import { isSettingsResourceMutation, taskResourceUtilityCommandSchema, taskResourceUtilityEventSchema, type UtilityCommand, type UtilityEvent, type TaskResourceTarget, type TaskResourceResult } from "@onepix/contracts";
import { ResourceOwnerError, unwrapResource } from "@onepix/application";
import { sameResourceScope, type ResourceScope } from "@onepix/domain";
import { CreationResourceSourceReader, MemoryResourceOwner, type MemoryEvidencePort, type SkillResourceOwner, type StyleResourceOwner } from "@onepix/library-management";
import type { TaskResourceStore } from "@onepix/persistence";
import type { FileSettingsEffectControl } from "./settings-effect-control.js";
import { importKnowledgeFile, describeSelectedResource, ImportCollectionUnavailableError, ImportSourceInvalidError } from "./task-selection.js";
import type { createDesktopCreationResourceSources } from "./sources.js";
export class DesktopTaskResourceService {
 readonly #active = new Map<string, AbortController>();
 readonly #activeEffects = new Map<string, AbortController>();
 // Bounded recent replay window; completed traffic does not impose a lifetime quota.
 readonly #recent = new Set<string>();
 #disposed = false;
 constructor(readonly dependencies:{materials?:import("@onepix/application").MaterialManagementPort;readAsset?:(version:import("@onepix/domain").AssetVersionRefV1,signal:AbortSignal,check:()=>Promise<void>)=>Promise<Extract<import("@onepix/contracts").SettingsResourceValue,{kind:"read_asset"}>>;previewCases?:import("./style-preview-cases.js").DesktopStylePreviewCases;prepareSystem?:(trigger:Extract<import("@onepix/application").SystemStylePreparation["first_trigger"],{kind:"settings"}>,signal:AbortSignal,check:()=>Promise<void>)=>Promise<void>;settingsEvidence?:MemoryEvidencePort;settingsOwners?:(sources:Awaited<ReturnType<typeof createDesktopCreationResourceSources>>,context:import("@onepix/application").ResourceMutationContext,signal:AbortSignal,check:()=>Promise<void>)=>Promise<{skill:SkillResourceOwner;style:StyleResourceOwner}>;previewResources?:Pick<TaskResourceStore,"resolve">;effectControl?:FileSettingsEffectControl;sources:()=>ReturnType<typeof createDesktopCreationResourceSources>;resolve:(target:TaskResourceTarget)=>Promise<ResourceScope>;emit:(event:UtilityEvent)=>void}){}
 dispose(){this.#disposed=true;for(const controller of this.#active.values())controller.abort();this.#active.clear();}
 async handle(raw:UtilityCommand){
  const command=taskResourceUtilityCommandSchema.parse(raw);
  if(command.type==="task-resources.cancel"){this.#active.get(command.request_id)?.abort();return;}
  if(this.#disposed)return;
  const envelope={schema_version:1 as const,request_id:command.request_id,timestamp:command.timestamp};
  if(this.#recent.has(command.request_id)||this.#active.has(command.request_id)||this.#active.size>=64){this.dependencies.emit(taskResourceUtilityEventSchema.parse({...envelope,type:"task-resources.failed",code:"operation_conflict"}));return;}
  const controller = new AbortController();
  this.#active.set(command.request_id, controller);
  this.#recent.add(command.request_id);
  if (this.#recent.size > 4096) this.#recent.delete(this.#recent.values().next().value!);
  const check=async()=>{controller.signal.throwIfAborted();if(!sameResourceScope(await this.dependencies.resolve(command.input.target),command.scope))throw new ResourceOwnerError("scope_denied","Task workspace changed");controller.signal.throwIfAborted();};
  try {
   await check();
   if(command.input.kind==="settings"&&command.input.action.kind==="material"){
    if(!this.dependencies.materials)throw new ResourceOwnerError("recovery_required","Material host is unavailable");
    const value=await this.dependencies.materials(command.input.action.action,{actor:"user",task_scope:command.scope,operation_id:command.operation_id,timestamp:command.timestamp},controller.signal,check);
    await check();this.dependencies.emit(taskResourceUtilityEventSchema.parse({...envelope,type:"task-resources.result",result:{kind:"settings",value:{kind:"material",value}}}));return;
   }
   const host=await this.dependencies.sources();await check();
   const context={actor:"user" as const,task_scope:command.scope,allow_global:true as const,operation_id:command.operation_id,timestamp:command.timestamp};
   const input=command.input;let result:TaskResourceResult;
   if(input.kind==="settings") {
    const effectBearing=input.action.kind==="lifecycle"&&(input.action.resource_kind==="skill"&&input.action.action==="validate"||input.action.resource_kind==="style"&&input.action.action==="rebuild_projection");
    if(effectBearing)this.#activeEffects.set(command.operation_id,controller);
    if(!this.dependencies.settingsEvidence)throw new ResourceOwnerError("recovery_required","Settings evidence host is unavailable");
    const memory=new MemoryResourceOwner({...host.ownerDependencies.memory,evidence:this.dependencies.settingsEvidence,publications:host.repositories.memory});
    const needsTypedOwner=isSettingsResourceMutation(input.action)&&(
      input.action.kind==="upgrade_style"||input.action.kind==="save_skill"||input.action.kind==="save_style"||
      input.action.kind==="clone"&&["skill","style"].includes(input.action.source.kind)||
      "resource_kind" in input.action&&input.action.resource_kind!==undefined&&["skill","style"].includes(input.action.resource_kind)
    );
    const owners=needsTypedOwner&&this.dependencies.settingsOwners?await this.dependencies.settingsOwners(host,context,controller.signal,check):undefined;
    result={kind:"settings",value:await executeSettingsResource({host,memory,context,action:input.action,check,...(this.dependencies.readAsset?{readAsset:(version:import("@onepix/domain").AssetVersionRefV1)=>this.dependencies.readAsset!(version,controller.signal,check)}:{}),...(this.dependencies.previewCases?{previewCases:this.dependencies.previewCases,previewSignal:controller.signal}:{}),...(input.action.kind==="prepare_system"&&this.dependencies.prepareSystem?{prepareSystem:async(ref:import("@onepix/domain").ResourceRevisionRef)=>this.dependencies.prepareSystem!({kind:"settings",request_id:command.request_id,context,action:{kind:"prepare_system",ref}},controller.signal,check)}:{}),...(this.dependencies.previewResources?{previewResources:this.dependencies.previewResources}:{}),...(this.dependencies.effectControl?{effectControl:this.dependencies.effectControl}:{}),...(owners?{owners}:{})})};
    if(input.action.kind==="cancel_effect"&&result.value.kind==="effect_status"&&result.value.cancelled)this.#activeEffects.get(input.action.effect_operation_id)?.abort(new DOMException("Settings effect cancelled","AbortError"));
   }
   else if(input.kind==="list") result={kind:"list",page:unwrapResource(await host.catalog.list(context,{scope:command.scope,kinds:[input.resource_kind],query:"",lifecycle:"live",defaults_only:false,limit:64,...(input.cursor?{cursor:input.cursor}:{})}))};
   else if(input.kind==="resolve")result={kind:"resolve",descriptor:await describeSelectedResource(host,context,input.ref)};
   else if(input.kind==="read"){
    await describeSelectedResource(host,context,input.page.ref);
    result={kind:"read",page:unwrapResource(await new CreationResourceSourceReader({toolkit:host.toolkit,bytesDigest:host.bytesDigest}).read(context,input.page))};
    await describeSelectedResource(host,context,input.page.ref);
   }else result={kind:"import",descriptor:await importKnowledgeFile({host,context,source:input.source,...(input.collection_ref?{collection_ref:input.collection_ref}:{}),signal:controller.signal,check})};
   await check();this.dependencies.emit(taskResourceUtilityEventSchema.parse({...envelope,type:"task-resources.result",result}));
  }catch(error){if(!this.#disposed)this.dependencies.emit(taskResourceUtilityEventSchema.parse({...envelope,type:"task-resources.failed",code:error instanceof ImportSourceInvalidError?"import_source_invalid":error instanceof ImportCollectionUnavailableError?"collection_unavailable":error instanceof ResourceOwnerError?error.failure.code:"recovery_required"}));}
  finally{this.#active.delete(command.request_id);if(this.#activeEffects.get(command.operation_id)===controller)this.#activeEffects.delete(command.operation_id);}
 }
}
