import { createHash } from "node:crypto";
import { z } from "zod";
import { browserObservationSchema, browserElementSchema, creatorBrowserInputs, type BrowserObservationV1, type CreatorBrowserTool } from "@onepix/research";
import { normalizeResearchSnapshot, type BrowserResearchHostDependencies, type ResearchBrowserPage } from "./browser-research-host.js";
import { validatePublicResearchUrl } from "./browser-research-policy.js";
import { CreatorPageActionError } from "./creator-browser-scripts.js";
import { ClosedResearchOpenError, CommittedResearchResult, RejectedResearchDownload, type CreatorResearchBrowserContext, type CreatorResearchBrowserPort } from "./creator-research-host.js";
export interface ResearchImportSource {readonly kind:"screenshot"|"download";readonly source_url:string;readonly observed:BrowserObservationV1["observed"];readonly retrieved_at:string;readonly content_digest:string;readonly content_type:string;readonly rights:"unknown";}
export interface CreatorResearchBrowserOptions extends BrowserResearchHostDependencies {
 readonly prepareImport?:(context:CreatorResearchBrowserContext)=>Promise<unknown>;
 readonly commit:(context:CreatorResearchBrowserContext,bytes:Uint8Array,source:ResearchImportSource)=>Promise<unknown>;
}
interface Page {page:ResearchBrowserPage;owner:string;openingOperation:string;epoch:number;history:string[];observation?:BrowserObservationV1;active?:CreatorResearchBrowserContext;busy:boolean;}
/** Ephemeral page state is owned by original research grant; durable results live in its receipt. */
export class CreatorResearchBrowser implements CreatorResearchBrowserPort {
 readonly #pages=new Map<string,Page>();
 readonly #opening=new Set<string>();
 readonly #downloads=new Set<string>();
 originalDownloadIsClosed(grantId:string,operationId:string){return !this.#downloads.has(JSON.stringify([grantId,operationId]));}
 originalOpenIsClosed(grantId:string,operationId:string){
  return !this.#opening.has(JSON.stringify([grantId,operationId]))&&![...this.#pages.values()].some(page=>page.owner===grantId&&page.openingOperation===operationId);
 }
 constructor(readonly options:CreatorResearchBrowserOptions){}
 async perform(context:CreatorResearchBrowserContext):Promise<unknown>{
  await context.revalidate();
  const tool=context.owner.request.command.id as CreatorBrowserTool,schema=creatorBrowserInputs[tool];
  if(!schema)throw Error("research_browser_action_unavailable");
  const input=schema.parse(context.owner.request.input);
  if(tool==="browser.open"){
   const request=creatorBrowserInputs["browser.open"].parse(input);
   if(this.#pages.size>=8)throw Error("research_page_limit");
   await validatePublicResearchUrl(request.url,this.options.resolver);
   const id=this.options.ids.nextPageId(),partition=this.options.ids.nextPartitionId();
   if(!/^page_[a-f0-9]{32}$/u.test(id)||this.#pages.has(id)||!/^onepix-research-[a-z0-9-]+$/u.test(partition))throw Error("research_page_identity_invalid");
   const state:Page={page:undefined as unknown as ResearchBrowserPage,owner:context.grant_id,openingOperation:context.owner.operation_id,epoch:0,history:[],active:context,busy:true};
   const opening=JSON.stringify([context.grant_id,context.owner.operation_id]);
   this.#opening.add(opening);
   try{state.page=await this.options.pages.create({partition,denyDownloads:true,denyPermissions:true,denyPopups:true,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true},acceptResponseBytes:async(bytes)=>{const active=state.active;if(!active)throw Error("research_action_inactive");await active.consume({network_requests:0,bytes});},authorizeUrl:async(url,method="GET",human=false,phase="request")=>{
    const active=state.active;if(!active||active.signal.aborted)return false;
    try{await validatePublicResearchUrl(url,this.options.resolver);if(!human&&!["GET","HEAD"].includes(method.toUpperCase()))return false;if(phase==="request")await active.consume({network_requests:1,bytes:0});return true;}catch{return false;}
   }});}catch(error){this.#opening.delete(opening);throw error;}
   this.#pages.set(id,state);
   try{context.markDispatched();await state.page.load(request.url,context.signal);return await this.#observe(id,state,context);}
   catch(error){state.page.close();this.#pages.delete(id);throw new ClosedResearchOpenError(error);}
   finally{this.#opening.delete(opening);delete state.active;state.busy=false;}
  }
  if(!("observed" in input))throw Error("research_observation_required");
  const state=this.#pages.get(input.observed.page_id);
  if(!state)throw new CreatorPageActionError("research_page_unavailable");
  if(state.owner!==context.grant_id)throw Error("research_page_owner_mismatch");
  if(state.busy)throw Error("research_page_busy");
  if(tool!=="browser.read"&&(!state.observation||JSON.stringify(state.observation.observed)!==JSON.stringify(input.observed)))throw Error("research_stale_observation");
  state.busy=true;state.active=context;const id=input.observed.page_id,downloadKey=JSON.stringify([context.grant_id,context.owner.operation_id]);
  if(tool==="browser.download")this.#downloads.add(downloadKey);
  try{
   if(tool==="browser.close"){this.#pages.delete(id);state.page.close();return {closed:true};}
   if(tool==="browser.read")return await this.#observe(id,state,context);
   if(!state.observation)throw Error("research_stale_observation");
   if(tool==="browser.find"){
    const {query}=creatorBrowserInputs["browser.find"].parse(input),text=state.observation.page.text,index=text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
    return {observed:input.observed,query,matches:index<0?[]:[{excerpt:text.slice(Math.max(0,index-160),index+query.length+160)}]};
   }
   if(!state.page.act)throw Error("research_interactive_page_unavailable");
   if(tool==="browser.screenshot"||tool==="browser.download"){
    await this.options.prepareImport?.(context);
    if(tool==="browser.screenshot")await state.page.act({type:"check"});const observation=state.observation;
    let bytes:Uint8Array,content_type:string,url=observation.page.canonical_url;
    if(tool==="browser.screenshot"){
     if(!state.page.capture)throw Error("research_screenshot_unavailable");state.page.show?.();bytes=await state.page.capture();content_type="image/png";await state.page.act({type:"check"});await context.consume({network_requests:0,bytes:bytes.byteLength});
    }else{
     const download=creatorBrowserInputs["browser.download"].parse(input);
     const target=browserElementSchema.parse(await state.page.act({type:"target",element_id:download.element_id,purpose:"download"}));
     if(target.role!=="link"||target.research_action!=="navigate"||!target.href||!state.page.download)throw Error("research_download_not_authorized");
     await validatePublicResearchUrl(target.href,this.options.resolver);await context.revalidate();
     delete state.observation;context.markDispatched();
     let received:Awaited<ReturnType<NonNullable<ResearchBrowserPage["download"]>>>;
     try{received=await state.page.download(target.href,context.signal,amount=>context.consume({network_requests:0,bytes:amount}));}
     catch(error){
      await context.revalidate();context.signal.throwIfAborted();
      const reason=error instanceof Error&&["research_download_not_authorized","research_download_redirect_invalid","research_download_type_rejected","research_download_size_limit","research_download_empty","research_download_redirect_limit"].includes(error.message)?error.message:"research_download_failed";
      throw new RejectedResearchDownload(reason);
     }
     bytes=received.bytes;content_type=received.content_type;url=received.url;
     if(download.expected_sha256&&digest(bytes)!==download.expected_sha256){
      await context.revalidate();context.signal.throwIfAborted();
      return new RejectedResearchDownload();
     }
    }
    await context.revalidate();
    const source:ResearchImportSource={kind:tool==="browser.screenshot"?"screenshot":"download",source_url:url,observed:observation.observed,retrieved_at:this.options.clock.now().toISOString(),content_digest:digest(bytes),content_type,rights:"unknown"};
    const imported=await this.options.commit(context,bytes,source);
    try{return new CommittedResearchResult({imported,source,observation:await this.#observe(id,state,context)});}
    catch{delete state.observation;return new CommittedResearchResult({imported,source,observation:null,missing:"Fresh page observation is unavailable; committed material is retained."});}
   }
   if(tool==="browser.wait"){
    const {milliseconds}=creatorBrowserInputs["browser.wait"].parse(input);delete state.observation;await wait(milliseconds,context.signal);return await this.#observe(id,state,context);
   }
   state.page.show?.();await context.revalidate();delete state.observation;
   if(tool==="browser.follow"){
    const request=creatorBrowserInputs["browser.follow"].parse(input),target=browserElementSchema.parse(await state.page.act({type:"target",element_id:request.element_id}));
    if(!target.href||target.research_action!=="navigate")throw Error("research_navigation_not_authorized");await validatePublicResearchUrl(target.href,this.options.resolver);context.markDispatched();await state.page.load(target.href,context.signal);
   }else if(tool==="browser.back"){
    await state.page.act({type:"check"});if(state.history.length<2)throw Error("research_history_unavailable");const target=state.history[state.history.length-2]!;
    await validatePublicResearchUrl(target,this.options.resolver);context.markDispatched();await state.page.load(target,context.signal);state.history.pop();
   }
   else{
    const request=tool==="browser.click"?{type:"click" as const,target:creatorBrowserInputs["browser.click"].parse(input).target}:tool==="browser.fill"?{type:"fill" as const,...(({element_id,value})=>({element_id,value}))(creatorBrowserInputs["browser.fill"].parse(input))}:tool==="browser.select"?{type:"select" as const,...(({element_id,value})=>({element_id,value}))(creatorBrowserInputs["browser.select"].parse(input))}:{type:"scroll" as const,delta_y:creatorBrowserInputs["browser.scroll"].parse(input).delta_y};
    context.markDispatched();const result=z.object({status:z.enum(["performed","human_required","navigate"]),url:z.string().optional()}).strict().parse(await state.page.act(request));
    if(result.status==="human_required")return {status:"human_required",reason:"This page control needs direct user interaction",observation:await this.#observe(id,state,context)};
    if(result.status==="navigate"){await validatePublicResearchUrl(result.url!,this.options.resolver);await state.page.load(result.url!,context.signal);}
   }
   return await this.#observe(id,state,context);
  }catch(error){delete state.observation;throw error;}
  finally{delete state.active;state.busy=false;this.#downloads.delete(downloadKey);}
 }
 async #observe(id:string,state:Page,context:CreatorResearchBrowserContext){
  if(!state.page.observe)throw Error("research_interactive_page_unavailable");
  await state.page.settle?.(context.signal);
  let raw=await state.page.observe();
  if(raw.requires_user_action===true){await state.page.awaitUserAction(context.signal);raw=await state.page.observe();if(raw.requires_user_action===true)throw Error("research_user_action_incomplete");}
  await context.revalidate();context.signal.throwIfAborted();
  const page=await normalizeResearchSnapshot(raw,id,this.options),epoch=++state.epoch;
  const observation=browserObservationSchema.parse({schema_version:1,page,observed:{page_id:id,snapshot_epoch:epoch,viewport_epoch:epoch},elements:raw.elements,viewport:raw.viewport});
  if(Buffer.byteLength(JSON.stringify(observation),"utf8")>240*1024)throw Error("research_observation_limit");
  if(state.history.at(-1)!==page.canonical_url)state.history.push(page.canonical_url);
  state.observation=observation;return observation;
 }
 dispose(){for(const state of this.#pages.values())state.page.close();this.#pages.clear();}
}
const digest=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
function wait(ms:number,signal:AbortSignal){return new Promise<void>((resolve,reject)=>{const abort=()=>{clearTimeout(timer);reject(signal.reason);};const timer=setTimeout(()=>{signal.removeEventListener("abort",abort);resolve();},ms);signal.addEventListener("abort",abort,{once:true});if(signal.aborted)abort();});}
