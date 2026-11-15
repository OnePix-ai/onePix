import {z} from "zod";
import {requireOwnerScope,readStyleDependencies,unwrapResource,type ResourceMutationContext} from "@onepix/application";
import {sameResourceRevision,stylePreviewCaseSchema,styleSourceRevisionSchema,type StylePreviewCase,type ResourceRevisionRef} from "@onepix/domain";
import {FileStylePreviewCaseStore,type FileStylePreviewTaskOwner,type TaskResourceStore,type StylePreviewCaseCacheRecord} from "@onepix/persistence";
import {styleRepresentativeManifestSchema} from "@onepix/library-management";
import {compositionDigest} from "../media/creation-composition-authority.js";
import type {StyleRepresentativeProjectionService} from "../media/style-representative-projection.js";
import type {createDesktopCreationResourceSources} from "./sources.js";
const same=(a:unknown,b:unknown)=>compositionDigest(a)===compositionDigest(b);
export class DesktopStylePreviewCases {
 readonly #store:FileStylePreviewCaseStore;
 readonly #pending=new Map<string,Promise<{state:"ready"|"pending";issues:readonly string[]}>>();
 constructor(readonly options:{root:string;sources:{repositories:Pick<Awaited<ReturnType<typeof createDesktopCreationResourceSources>>["repositories"],"style">};taskOwner:Pick<FileStylePreviewTaskOwner,"ensure"|"verify"|"complete">;projections:Pick<StyleRepresentativeProjectionService,"forCase">;resources:Pick<TaskResourceStore,"resolve">}){this.#store=new FileStylePreviewCaseStore(options.root);}
 async #source(context:ResourceMutationContext,ref:ResourceRevisionRef,sample:StylePreviewCase,check:()=>Promise<void>){
  const selected=stylePreviewCaseSchema.parse(sample);requireOwnerScope(context,ref.scope);await check();
  const current=unwrapResource(await this.options.sources.repositories.style.get(context,{kind:"style",id:ref.id,scope:ref.scope}));
  if(!current||current.state.status.lifecycle!=="live"||!sameResourceRevision(current.content.metadata.ref,ref))throw Error("Preview case requires the exact live saved source");
  const source=styleSourceRevisionSchema.parse(current.content),components=await readStyleDependencies(context,source,this.options.sources.repositories.style);await check();
  return {source,input:{ref,components:components.map(value=>value.metadata.ref),sample:selected}};
 }
 #context(record:StylePreviewCaseCacheRecord):ResourceMutationContext{return {...record.context,task_scope:record.input.ref.scope};}
 async prepare(context:ResourceMutationContext,ref:ResourceRevisionRef,sample:StylePreviewCase,signal:AbortSignal,check:()=>Promise<void>){
  const {source,input}=await this.#source(context,ref,sample,check),record=await this.#store.admit(input,context);
  await check();
  if(record.manifest_ref){await this.#verify(record,source,signal);await check();return {state:"ready" as const,issues:[]};}
  const running=this.#pending.get(record.id);if(running)return running;
  const pending=(async()=>{
   const originalContext=this.#context(record),taskOwner=this.options.taskOwner;
   const admittedOwner:Pick<FileStylePreviewTaskOwner,"ensure"|"complete">={
    ensure:async(actual,request)=>{
     if(!same(actual,originalContext))throw Error("Style case context changed");await check();
     const latest=await this.#store.read(input);if(!latest||!same(latest.context,record.context))throw Error("Style case original disappeared");
     const admitted=latest.task?unwrapResource(await taskOwner.verify(originalContext,latest.task.directory_digest)).admission:unwrapResource(await taskOwner.ensure(originalContext,request));
     if(!same(admitted.request,request))throw Error("Style case original request changed");
     const verified=unwrapResource(await taskOwner.verify(originalContext,latest.task?.directory_digest));
     await this.#store.pinTask(record,admitted.task_id,verified.directory_digest);await check();
     return {status:"ok" as const,value:admitted};
    },
    complete:async(actual,admission,manifest,at)=>{
     const latest=await this.#store.read(input);if(!same(actual,originalContext)||!latest?.task)throw Error("Style case original directory pin is missing");
     await check();return taskOwner.complete(originalContext,admission,manifest,at,latest.task.directory_digest);
    },
   };
   const projection=this.options.projections.forCase(sample,admittedOwner);
   const outcome=unwrapResource(await projection.reconcile(originalContext,source,signal));await check();
   if(outcome.state!=="ready"||!outcome.manifest_ref)return {state:"pending" as const,issues:outcome.issues};
   const latest=await this.#store.read(input);if(!latest?.task)throw Error("Style case original task pin is missing");
   await projection.verify(originalContext,source,outcome.manifest_ref,signal);
   await this.#store.complete(record,outcome.manifest_ref,latest.task.directory_digest);await check();
   return {state:"ready" as const,issues:[]};
  })();
  this.#pending.set(record.id,pending);try{return await pending;}finally{if(this.#pending.get(record.id)===pending)this.#pending.delete(record.id);}
 }
 async #verify(record:StylePreviewCaseCacheRecord,source:z.infer<typeof styleSourceRevisionSchema>,signal:AbortSignal){
  if(!record.manifest_ref||!record.task)throw Error("Style case is not complete");
  const context=this.#context(record);
  const original=unwrapResource(await this.options.taskOwner.verify(context,record.task.directory_digest));
  if(original.admission.task_id!==record.task.id)throw Error("Style case original task changed");
  const projection=this.options.projections.forCase(record.input.sample,this.options.taskOwner);
  await projection.verify(context,source,record.manifest_ref,signal);
  const resource=await this.options.resources.resolve(record.manifest_ref,signal);
  if(resource.mediaType!=="application/json"||resource.bytes.length>4*1024*1024)throw Error("Style case manifest media is invalid");
  const manifest=styleRepresentativeManifestSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(resource.bytes)));
  if(!same(manifest.admission.request.sample,record.input.sample))throw Error("Style case manifest sample changed");
  return manifest;
 }
 async read(context:ResourceMutationContext,ref:ResourceRevisionRef,sample:StylePreviewCase,signal:AbortSignal,check:()=>Promise<void>){
  const {source,input}=await this.#source(context,ref,sample,check),record=await this.#store.read(input);await check();
  if(!record?.manifest_ref)return;
  const manifest=await this.#verify(record,source,signal);await check();return manifest;
 }
}
