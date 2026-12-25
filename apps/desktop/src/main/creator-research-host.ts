import { creatorResearchActionTimeoutMs } from "../shared/creator-research-limits.js";
import { fetchCreatorPage } from "./creator-web-fetch.js";
import { CreatorPageActionError } from "./creator-browser-scripts.js";
import { creationResearchGrantSchema, type CreationResearchOutcomeV1 } from "@onepix/agent-contracts";
import { webSearchRequestSchema } from "@onepix/research";
import type { FileCreationResearchStore } from "@onepix/persistence";
import { ExternalSearchError } from "@onepix/provider-adapters";
import { CreatorResearchAuthority, researchDigest } from "./creator-research-authority.js";
import type { ExternalSearchService } from "./external-search-service.js";
export interface CreatorResearchBrowserContext {
 readonly owner:Awaited<ReturnType<CreatorResearchAuthority["resolve"]>>;
 readonly grant_id:string;
 readonly signal:AbortSignal;
 readonly deadline:string;
 consume(usage:{network_requests:number;bytes:number}):Promise<void>;
 revalidate():Promise<void>;
 /** Called by the trusted adapter immediately before a page-changing effect. */
 markDispatched():void;
}
/** Trusted imported bytes already have their immutable owner receipt, even if the page is lost. */
export class CommittedResearchResult {constructor(readonly output:unknown){}}
/** Confirmed rejection before any native import effect; safe for Agent correction. */
export class RejectedResearchDownload extends Error {
 constructor(readonly reason="research_operation_failed"){super(reason);}
}
/** The original read-only opening ended and its isolated page has been closed. */
export class ClosedResearchOpenError extends Error {
 constructor(cause?:unknown){super("research_browser_open_failed",{cause});this.name="ClosedResearchOpenError";}
}
export interface CreatorResearchBrowserPort {
 perform(context:CreatorResearchBrowserContext):Promise<unknown>;
 /** No network or page effect: verifies the original ephemeral open is gone. */
 originalOpenIsClosed?(grantId:string,operationId:string):boolean;
 /** The original transfer/import promise has ended; never closes or repeats it. */
 originalDownloadIsClosed?(grantId:string,operationId:string):boolean;
 dispose?():void;
}
export interface CreatorResearchHostOptions {
 readonly authority:CreatorResearchAuthority;
 readonly store:FileCreationResearchStore;
 readonly clock:{now():Date};
 readonly search:Pick<ExternalSearchService,"pinConnectors"|"searchPinned">;
 readonly browser:CreatorResearchBrowserPort;
}
// A replacement Utility bridge can look up an action while its original Main
// host is still publishing the receipt. Share this fence across bridge hosts.
const pendingWebPublications=new Set<string>();
const webPublicationKey=(store:FileCreationResearchStore,operationId:string)=>JSON.stringify([store.root,operationId]);

/** One durable research action owner, independent of the media generation route. */
export class CreatorResearchHost {
 #physicalEffects=0;
 constructor(readonly options:CreatorResearchHostOptions){}
 dispose(){this.options.browser.dispose?.();}
 async lookup(raw:unknown){
  const owner=await this.options.authority.resolve(raw,"lookup");
  const {store,browser,clock}=this.options;
  const result=await store.lookup(owner.grant_id,owner.operation_id);
  const tool=owner.request.command.id,download=tool==="browser.download",web=tool==="web.search"||tool==="web.fetch";
  if(result?.status!=="unknown"||!web&&!download&&tool!=="browser.open")return result;
  const reservation=(await store.get(owner.grant_id))?.operations.find(item=>item.operation_id===owner.operation_id);
  // An exact expired read can be reported unavailable after its local execution
  // ends. Lookup preserves its original reservation, usage and any receipts.
  if(!reservation||reservation.status!=="reserved"||clock.now().getTime()<Date.parse(reservation.deadline))return result;
  const closed=web?!pendingWebPublications.has(webPublicationKey(store,owner.operation_id)):download?browser.originalDownloadIsClosed?.(owner.grant_id,owner.operation_id):browser.originalOpenIsClosed?.(owner.grant_id,owner.operation_id);
  if(closed!==true)return result;
  if(reservation.tool_id!==tool||reservation.action_id!==owner.action_event_id||reservation.input_digest!==owner.input_digest)throw Error("research_receipt_conflict");
  if(web){
   // A receipt may have been published while lookup was reading the reservation.
   const latest=await store.lookup(owner.grant_id,owner.operation_id);
   if(latest?.status!=="unknown")return latest??result;
   return {status:"failed" as const,output:{reason:tool==="web.fetch"?"research_fetch_result_unavailable":"research_search_result_unavailable"}};
  }
  if(download){
   const destination=await store.getImportDestination(owner.grant_id,owner.operation_id);
   // An admitted native import is still uncertain without its publication. Never
   // retire or replay it. Missing old destination state is retired read-only;
   // any old files and its charged unknown reservation remain untouched.
   if(destination?.phase==="importing"){
    if(destination.native_import)return result;
    // An incomplete pre-release import cannot be reconstructed. Retire only
    // its unavailable publication; retain every possible file/effect and its
    // unknown reservation. A new user intent must use a fresh action/path.
    return {status:"failed" as const,output:{reason:"research_import_publication_unavailable",retained_files:true,original_result:"unknown"}};
   }
  }
  return {status:"failed" as const,output:{reason:download?"research_download_session_unavailable":"research_browser_session_unavailable"}};
 }
 async execute(raw:unknown,signal:AbortSignal):Promise<CreationResearchOutcomeV1|{status:"unknown";output:{reason:string}}>{
  signal.throwIfAborted();
  const owner=await this.options.authority.resolve(raw,"dispatch"),{store,clock}=this.options;
  // The dispatch ceiling may change between actions. Native publication and replay are
  // bound to the original journal evidence only, including after the workspace commit.
  const {budgetLimit,...originalOwner}=owner;
  const previous=await store.get(owner.grant_id);
  const grant=creationResearchGrantSchema.parse({schema_version:1,id:owner.grant_id,task_session_id:owner.task_session_id,work_id:owner.work_id,scope:owner.scope,...(owner.project_id?{project_id:owner.project_id}:{}),original_owner:owner.owner,request_digest:owner.request_digest,model_digest:owner.model_digest,resource_digest:owner.resource_digest,authorization:owner.authorization,created_at:owner.created_at,connectors:previous?.grant.connectors??(owner.authorization.connectors.length?await this.options.search.pinConnectors(owner.authorization.connectors):[])});
  const action={operation_id:owner.operation_id,action_id:owner.action_event_id,input_digest:owner.input_digest,tool_id:owner.request.command.id,cost:owner.request.command.id==="web.search"?{kind:"unknown" as const}:{kind:"known" as const,microunits:0}};
  let tail:Promise<void>=Promise.resolve(),queued:ReturnType<CreatorResearchAuthority["resolve"]>|undefined;
  const freshAuthority=()=>{
   if(!queued){
    const next=tail.then(()=>{
     // Only calls queued before this full read starts share its evidence.
     // Late callers join the next fresh read; completed owners are never cached.
     queued=undefined;signal.throwIfAborted();return this.options.authority.resolve(raw,"dispatch");
    });
    queued=next;tail=next.then(()=>undefined,()=>undefined);
   }
   return queued;
  };
  const revalidate=async()=>{signal.throwIfAborted();const current=await freshAuthority();signal.throwIfAborted();if(researchDigest(current)!==researchDigest(owner))throw Error("research_authority_changed");};
  // Navigation can include the same-page human login handoff. These are action
  // limits, clipped by the original task's cumulative remaining time in reserve.
  const timeout=creatorResearchActionTimeoutMs(action.tool_id);
  const search=action.tool_id==="web.search",fetch=action.tool_id==="web.fetch",web=search||fetch;
  let pendingWebKey:string|undefined;
  try{
   const reserved=await store.reserve(grant,action,async()=>{
    await revalidate();
    // Only the original reservation calls this hook, under the grant lease.
    if(web){
     pendingWebKey=webPublicationKey(store,action.operation_id);
     pendingWebPublications.add(pendingWebKey);
    }
   },timeout,budgetLimit);
   if(!reserved.created)return await store.lookup(grant.id,action.operation_id)??{status:"unknown",output:{reason:"original_research_reply_unavailable"}};
   const remaining=Date.parse(reserved.reservation.deadline)-clock.now().getTime();
   const controller=new AbortController(),abort=()=>controller.abort(signal.reason);signal.addEventListener("abort",abort,{once:true});if(signal.aborted)abort();
   const timer=setTimeout(()=>controller.abort(new Error("research_deadline_exhausted")),Math.max(0,remaining));
   let dispatched=false;
   const consume=async(usage:{network_requests:number;bytes:number})=>{controller.signal.throwIfAborted();await revalidate();await store.consume(grant.id,action.operation_id,usage,budgetLimit);controller.signal.throwIfAborted();if(usage.network_requests>0)dispatched=true;};
   let outcome:CreationResearchOutcomeV1;
   try{
    await revalidate();controller.signal.throwIfAborted();
    if(this.#physicalEffects>=32)throw Error("research_running_limit");
    this.#physicalEffects++;
    const effect=Promise.resolve().then(()=>search
     ?this.options.search.searchPinned(grant.connectors,webSearchRequestSchema.parse(owner.request.input),controller.signal,consume)
     :fetch?fetchCreatorPage(owner.request.input,controller.signal,consume)
     :this.options.browser.perform({owner:originalOwner,grant_id:grant.id,signal:controller.signal,deadline:reserved.reservation.deadline,consume,markDispatched:()=>{controller.signal.throwIfAborted();dispatched=true;},revalidate:async()=>{controller.signal.throwIfAborted();await revalidate();}}));
    // A timed-out caller does not make its underlying effect cease to exist.
    // Keep the bounded slot until that promise actually settles.
    void effect.then(()=>{this.#physicalEffects--;},()=>{this.#physicalEffects--;});
    const output=await untilAborted(effect,controller.signal);
    if(!(output instanceof CommittedResearchResult))controller.signal.throwIfAborted();
    outcome=output instanceof RejectedResearchDownload&&["browser.download","browser.screenshot"].includes(action.tool_id)
     ?{status:"failed",output:{reason:output.reason}}
     :{status:"succeeded",output:JSON.parse(JSON.stringify(output instanceof CommittedResearchResult?output.output:output))};
   }catch(error){
    // A settled search error produces no usable evidence. The original network
    // and unknown provider cost remain charged by the reservation.
    if(fetch&&!controller.signal.aborted){
     outcome={status:"failed",output:{reason:"research_fetch_failed"}};
    }else if(search&&!controller.signal.aborted&&error instanceof ExternalSearchError){
     outcome={status:"failed",output:{reason:`research_search_${error.code}`}};
    }else{
     const closedRead=action.tool_id==="browser.open"&&error instanceof ClosedResearchOpenError;
     if(error instanceof RejectedResearchDownload&&["browser.download","browser.screenshot"].includes(action.tool_id))outcome={status:"failed",output:{reason:error.reason}};
     else {
      // Lost observations can still hide a completed browser effect or charge.
      if(dispatched&&!closedRead)return {status:"unknown",output:{reason:"original_research_reply_unavailable"}};
      const reason=closedRead?"research_browser_open_failed":controller.signal.aborted?"research_cancelled_or_deadline_exhausted":error instanceof CreatorPageActionError?error.reason:error instanceof Error&&error.message==="Original search connector is unavailable"?"research_original_search_connector_unavailable":"research_operation_failed";
      outcome={status:"failed",output:{reason}};
     }
    }
   }finally{clearTimeout(timer);signal.removeEventListener("abort",abort);}
   // Persistence failure is not an external operation failure: keep the original
   // completed receipt, including the receipt-before-ledger recovery window.
   try{return await store.finish(grant.id,action.operation_id,outcome);}
   catch(error){const receipt=await store.lookup(grant.id,action.operation_id);if(receipt&&receipt.status!=="unknown")return receipt;throw error;}
  }finally{
   if(pendingWebKey)pendingWebPublications.delete(pendingWebKey);
  }
 }
}

function untilAborted<T>(effect:Promise<T>,signal:AbortSignal):Promise<T>{
 return new Promise((resolve,reject)=>{const abort=()=>reject(signal.reason??new Error("research_deadline_exhausted"));signal.addEventListener("abort",abort,{once:true});if(signal.aborted)abort();effect.then(resolve,reject).finally(()=>signal.removeEventListener("abort",abort));});
}
