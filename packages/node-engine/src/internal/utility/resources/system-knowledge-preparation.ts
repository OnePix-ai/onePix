import {canonicalCreationValue,ResourceOwnerError,systemStylePreparationSchema,unwrapResource,type ResourceAccessContext,type SystemStylePreparation} from "@onepix/application";
import {sameResourceRevision,type ResourceRevisionRef} from "@onepix/domain";
import {knowledgeResourceBodySchema} from "@onepix/library-management";
import {FileSystemResourceAvailabilityStore,FileSystemStylePreparationStore} from "@onepix/persistence";
import {DesktopSystemResourceAvailability} from "./system-availability.js";
import {compositionDigest} from "../media/creation-composition-authority.js";
import type {createDesktopCreationResourceSources} from "./sources.js";
type Trigger=Exclude<SystemStylePreparation["first_trigger"],{run:unknown}>;
/** Protected Knowledge uses the actual typed validation/index owner under original host admissions. */
export class DesktopSystemKnowledgePreparation {
 readonly #controls:FileSystemStylePreparationStore;
 readonly #store:FileSystemResourceAvailabilityStore;
 readonly #availability:DesktopSystemResourceAvailability;
 readonly #pending=new Map<string,Promise<void>>();
 readonly #lifetimes=new Map<string,{control:SystemStylePreparation;controller:AbortController;timer:ReturnType<typeof setTimeout>}>();
 #closed=false;
 constructor(readonly options:{root:string;sources:Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;clock:{now():Date}}){
  this.#controls=new FileSystemStylePreparationStore(options.root);this.#store=new FileSystemResourceAvailabilityStore(options.root);
  this.#availability=new DesktopSystemResourceAvailability({store:this.#store,source:options.sources.inventory,owners:{knowledge:options.sources.knowledge},policyKeys:{knowledge:options.sources.policies.knowledge},clock:()=>options.clock.now().toISOString()});
 }
 async prepareSettings(raw:Extract<Trigger,{kind:"settings"}>,signal:AbortSignal,check:()=>Promise<void>){
  const trigger=structuredClone(raw);if(trigger.context.actor!=="user"||trigger.action.kind!=="prepare_system")throw Error("system_knowledge_settings_admission_mismatch");
  await check();signal.throwIfAborted();await this.#prepare(trigger.action.ref,trigger,trigger.context,signal);await check();signal.throwIfAborted();
 }
 async prepareCreator(raw:Extract<Trigger,{kind:"creator"}>,access:ResourceAccessContext,signal:AbortSignal,check:()=>Promise<void>){
  const trigger=structuredClone(raw);await check();signal.throwIfAborted();await this.#prepare(trigger.ref,trigger,access,signal);await check();signal.throwIfAborted();
 }
 async verifyCreator(trigger:Extract<Trigger,{kind:"creator"}>,access:ResourceAccessContext,signal:AbortSignal,check:()=>Promise<void>){
  await check();await this.#verify(trigger.ref,access,signal);await check();signal.throwIfAborted();
 }
 /** Only current host-validated package revisions use the initialized read-only index. */
 async #initializedSource(ref:ResourceRevisionRef,access:ResourceAccessContext,signal:AbortSignal,includeDocuments=true):Promise<boolean>{
  signal.throwIfAborted();if(this.#closed)throw Error("system_knowledge_preparation_shutdown");
  const {inventory,ensureKnowledge,readiness}=this.options.sources;
  if(ref.kind!=="knowledge"||!inventory.isSystemId("knowledge",ref.id))return false;
  await wait(ensureKnowledge(),signal);
  if(this.#closed)throw Error("system_knowledge_preparation_shutdown");
  if(!await readiness.read(ref))return false;
  await this.options.sources.readiness.assert(ref);
  const saved=unwrapResource(await this.options.sources.repositories.knowledge.get(access,{kind:"knowledge",id:ref.id,scope:ref.scope}));
  if(!saved||!sameResourceRevision(saved.content.metadata.ref,ref)||!saved.state.status.effective_ref||!sameResourceRevision(saved.state.status.effective_ref,ref))throw Error("system_knowledge_initialized_source_missing");
  const body=knowledgeResourceBodySchema.parse(saved.content.body);
  if(body.subtype==="document")unwrapResource(await this.options.sources.knowledge.search(access,ref,{query:"readiness-integrity-probe",limit:1}));
  else if(includeDocuments)for(const header of await this.options.sources.inventory.headers()){
   if(header.metadata.ref.kind!=="knowledge")continue;
   const source=await this.options.sources.inventory.read(header.metadata.ref);if(!source)throw Error("system_knowledge_exact_source_missing");
   const document=knowledgeResourceBodySchema.parse(source.content.body);
   if(document.subtype==="document"&&sameResourceRevision(document.collection,ref))await this.#initializedSource(header.metadata.ref,access,signal,false);
  }
  signal.throwIfAborted();if(this.#closed)throw Error("system_knowledge_preparation_shutdown");return true;
 }
 async #verify(ref:ResourceRevisionRef,access:ResourceAccessContext,signal:AbortSignal,includeDocuments=true){
  if(await this.#initializedSource(ref,access,signal,includeDocuments))return;
  signal.throwIfAborted();const binding={ref,policy_key:this.options.sources.policies.knowledge},id=`resource_operation_${compositionDigest(binding)}`;
  const control=await this.#controls.get(id),receipt=unwrapResource(await this.#store.get(binding));
  if(!control||!receipt||canonicalCreationValue(control.availability.context)!==canonicalCreationValue(receipt.context)||control.availability.admission_digest!==compositionDigest({binding:receipt.binding,context:receipt.context})||receipt.validation?.validation.state!=="passed"||receipt.validation.projection_required&&receipt.projection?.state!=="ready")throw Error("system_knowledge_adopted_readiness_missing");
  const saved=unwrapResource(await this.options.sources.repositories.knowledge.get(access,{kind:"knowledge",id:ref.id,scope:ref.scope}));
  if(!saved||!sameResourceRevision(saved.content.metadata.ref,ref)||!saved.state.status.requested_enabled||!saved.state.status.effective_ref||!sameResourceRevision(saved.state.status.effective_ref,ref)||saved.state.status.validation.state!=="passed")throw Error("system_knowledge_adopted_source_missing");
  const body=knowledgeResourceBodySchema.parse(saved.content.body);
  if(body.subtype==="document"){await this.#verify(body.collection,access,signal,false);unwrapResource(await this.options.sources.knowledge.search(access,ref,{query:"readiness-integrity-probe",limit:1}));}
  else if(includeDocuments)for(const header of await this.options.sources.inventory.headers()){
   if(header.metadata.ref.kind!=="knowledge")continue;const candidate=await this.options.sources.inventory.read(header.metadata.ref);if(!candidate)throw Error("system_knowledge_exact_source_missing");
   const document=knowledgeResourceBodySchema.parse(candidate.content.body);if(document.subtype==="document"&&sameResourceRevision(document.collection,ref))await this.#verify(header.metadata.ref,access,signal,false);
  }
  signal.throwIfAborted();
 }
 async #prepare(ref:ResourceRevisionRef,trigger:Trigger,access:ResourceAccessContext,signal:AbortSignal,includeDocuments=true){
  if(this.#closed)throw Error("system_knowledge_preparation_shutdown");
  if(await this.#initializedSource(ref,access,signal,includeDocuments))return;
  if(ref.kind!=="knowledge"||!this.options.sources.inventory.isSystemId("knowledge",ref.id))throw new ResourceOwnerError("protected_resource","Custom Knowledge uses its own validation workflow");
  const saved=await this.options.sources.inventory.read(ref);
  if(!saved||!sameResourceRevision(saved.content.metadata.ref,ref))throw Error("system_knowledge_exact_source_missing");
  const body=knowledgeResourceBodySchema.parse(saved.content.body);
  if(body.subtype==="document")await this.#prepare(body.collection,trigger,access,signal,false);
  await this.#exact(ref,trigger,access,signal);
  if(body.subtype==="collection"&&includeDocuments)for(const header of await this.options.sources.inventory.headers()){
   if(header.metadata.ref.kind!=="knowledge")continue;
   const document=await this.options.sources.inventory.read(header.metadata.ref);if(!document)throw Error("system_knowledge_exact_source_missing");
   const candidate=knowledgeResourceBodySchema.parse(document.content.body);
   if(candidate.subtype==="document"&&sameResourceRevision(candidate.collection,ref))await this.#exact(header.metadata.ref,trigger,access,signal);
  }
 }
 async #exact(ref:ResourceRevisionRef,trigger:Trigger,access:ResourceAccessContext,signal:AbortSignal){
  signal.throwIfAborted();const binding={ref,policy_key:this.options.sources.policies.knowledge},id=`resource_operation_${compositionDigest(binding)}`;
  let pending=this.#pending.get(id);
  if(!pending){pending=(async()=>{
   let originalControl:SystemStylePreparation|undefined;
   const guard={assertActive:()=>{if(this.#closed||!originalControl||Date.parse(originalControl.availability.context.timestamp)+originalControl.lifetime_ms<=this.options.clock.now().getTime())throw Error("system_knowledge_original_lifetime_unavailable");this.#lifetimes.get(id)?.controller.signal.throwIfAborted();},check:async()=>{if(originalControl&&(this.#closed||Date.parse(originalControl.availability.context.timestamp)+originalControl.lifetime_ms<=this.options.clock.now().getTime()))await this.#fence(id,this.#closed?"shutdown":"expired");guard.assertActive();const saved=await this.#controls.get(id);if(!saved||canonicalCreationValue(saved)!==canonicalCreationValue(originalControl)||await this.#controls.getFence(id))throw Error("system_knowledge_original_lifetime_unavailable");guard.assertActive();}};
   const result=unwrapResource(await this.#availability.ensure(access,ref,{guard,beforeEffects:async original=>{
    let control=await this.#controls.get(id);
    if(!control&&original.revision>0)throw Error("system_knowledge_original_admission_missing");
    if(!control)control=await this.#controls.admit(systemStylePreparationSchema.parse({schema_version:1,availability:{binding:original.binding,context:original.context,admission_digest:compositionDigest({binding:original.binding,context:original.context})},first_trigger:trigger,policy:"system-knowledge-index-v1",lifetime_ms:240000}));
    if(canonicalCreationValue(control.availability.context)!==canonicalCreationValue(original.context)||control.availability.admission_digest!==compositionDigest({binding:original.binding,context:original.context}))throw Error("system_knowledge_original_admission_mismatch");
    originalControl=control;
    const needsEffect=!original.validation||original.validation.validation.state==="pending"||original.validation.validation.state==="passed"&&original.validation.projection_required&&(!original.projection||original.projection.state==="pending");
    if(needsEffect){
     if(!this.#lifetimes.has(id)){
      const controller=new AbortController(),remaining=Date.parse(original.context.timestamp)+control.lifetime_ms-this.options.clock.now().getTime();
      const timer=setTimeout(()=>{controller.abort(Error("system_knowledge_original_lifetime_expired"));void this.#controls.fence({schema_version:1,operation_id:id,control_digest:compositionDigest(control!),reason:"expired"}).catch(()=>undefined);},Math.max(0,remaining));timer.unref();this.#lifetimes.set(id,{control,controller,timer});
     }
     if(this.#closed||Date.parse(original.context.timestamp)+control.lifetime_ms<=this.options.clock.now().getTime())await this.#fence(id,this.#closed?"shutdown":"expired");
     await guard.check();
    }
   }}));
   if(result.validation?.validation.state!=="passed"||result.validation.projection_required&&result.projection?.state!=="ready")throw new ResourceOwnerError("dependency_conflict",[...(result.validation?.validation.issues??[]),...(result.projection?.issues??[])].join("; ")||"Original Knowledge preparation is unavailable");
   const source=await this.options.sources.inventory.read(ref);if(!source)throw Error("system_knowledge_exact_source_missing");
   const body=knowledgeResourceBodySchema.parse(source.content.body);
   // The actual owner's search verifies every immutable manifest/chunk; no rebuild during reuse.
   if(body.subtype==="document")unwrapResource(await this.options.sources.knowledge.search(access,ref,{query:"readiness-integrity-probe",limit:1}));
  })();this.#pending.set(id,pending);void pending.finally(()=>this.#pending.delete(id)).catch(()=>undefined);}
  await wait(pending,signal);
 }
 async #fence(id:string,reason:"shutdown"|"expired"){
  const lifetime=this.#lifetimes.get(id);if(!lifetime)return;clearTimeout(lifetime.timer);lifetime.controller.abort(Error(`system_knowledge_original_${reason}`));await this.#controls.fence({schema_version:1,operation_id:id,control_digest:compositionDigest(lifetime.control),reason});
 }
 async close(){this.#closed=true;await Promise.all([...this.#lifetimes.keys()].map(id=>this.#fence(id,"shutdown")));await Promise.allSettled([...this.#pending.values()]);}
}
function wait(work:Promise<void>,signal:AbortSignal){signal.throwIfAborted();return new Promise<void>((resolve,reject)=>{const abort=()=>{signal.removeEventListener("abort",abort);reject(signal.reason);};signal.addEventListener("abort",abort,{once:true});work.then(()=>{signal.removeEventListener("abort",abort);resolve();},error=>{signal.removeEventListener("abort",abort);reject(error);});});}
