import {access} from "node:fs/promises";
import {isAbsolute} from "node:path";
import {chromium,type Browser,type BrowserContext} from "playwright-core";
import {renderRequestedPayloadSchema,type RenderRequestedPayload} from "@onepix/contracts";
import {inspectPng} from "@onepix/media/node";
import type {RenderRequest} from "@onepix/media";
import {RenderWindowPool} from "./internal/main/render-window/pool.js";
import {parseReadyPayload,renderHostReadyPrefix,renderHostErrorPrefix,type RenderCapture} from "./internal/main/render-window/create-render-window.js";
import {createVerifiedRenderBootstrapFactory} from "./internal/main/render-window/bootstrap.js";
import {assertRenderGrantMatchesRequest} from "./internal/main/render-window/bootstrap.js";
import {createStandaloneFileRenderHost,standaloneRenderOrigin} from "./internal/main/render-window/standalone-host-assets.js";
import {createScopedProtocolHandlers,RenderGrantRegistry,type ActiveRenderGrant,type VerifiedContentPort,type VerifiedTemplateBundleLoader} from "./internal/main/protocols/index.js";
const origin=standaloneRenderOrigin;
export type StandaloneChromiumLaunchPort=Pick<typeof chromium,"launch">;
export function logicalRenderUrl(raw:string):string{
 const url=new URL(raw);
 if(url.origin!==origin||url.username||url.password||url.search||url.hash||!raw.startsWith(`${origin}/`)||raw.includes("\\"))throw Error("render_url_denied");
 return `onepix-render://host${url.pathname}`;
}
export interface StandaloneRenderOptions {executablePath:string;assetsRoot:string;templateLoader:VerifiedTemplateBundleLoader;content:VerifiedContentPort;lifecycle?:(event:{kind:string;request_id?:string})=>void}
export async function standaloneRenderAvailable(options: Pick<StandaloneRenderOptions, "executablePath" | "assetsRoot">) {
  try {
    await access(options.executablePath);
    await Promise.all(["host.js", "host.css", "index.html"].map(name => access(`${options.assetsRoot}/${name}`)));
    return true;
  } catch {
    return false;
  }
}
/** A real Chromium adapter over the same verified grants, browser binder and capture result validator. */
export class StandaloneRenderHost {
 readonly #registry=new RenderGrantRegistry();readonly #pool:RenderWindowPool;
 readonly #jobs=new Set<Promise<RenderCapture>>();readonly #contexts=new Set<BrowserContext>();
 #browser:Promise<Browser>|undefined;#closed=false;
 constructor(private readonly options:StandaloneRenderOptions){
  if(!isAbsolute(options.executablePath)||!isAbsolute(options.assetsRoot))throw Error("render_host_installation_required");
  this.#pool=new RenderWindowPool({revoke:grant=>this.#registry.revoke(grant),execute:(request,grant,signal)=>{
   const job=this.#execute(request,grant,signal);this.#jobs.add(job);void job.finally(()=>this.#jobs.delete(job)).catch(()=>{});return job;
  }});
 }
 available(){return standaloneRenderAvailable(this.options);}
 async render(raw:RenderRequestedPayload,signal:AbortSignal){
  if(this.#closed)throw Error("render_host_closed");
  const {request,grant_scope:scope}=renderRequestedPayloadSchema.parse(raw);
  const map=(item:typeof scope.resources[number])=>({digest:item.digest,mediaType:item.media_type,size:item.size,target:item.target});
  const binding={bundle:scope.bundle,media:scope.media.map(map),resources:scope.resources.map(map),purpose:scope.purpose,taskId:scope.task_id};
  const grant=this.#registry.consume(this.#registry.issue(binding,request.timeout_ms),binding);if(!grant)throw Error("render_grant_unavailable");
  return this.#pool.render(request,grant,signal);
 }
 async #execute(request:RenderRequest,grant:ActiveRenderGrant,signal:AbortSignal):Promise<RenderCapture>{
  let context:BrowserContext|undefined;let closeOnAbort:Promise<void>|undefined;
  const abort=()=>{if(context)closeOnAbort??=context.close();};
  try{
   // Execution ownership starts before setup; a setup rejection must still have a paired settlement.
   this.options.lifecycle?.({kind:"render_started",request_id:request.request_id});
   signal.throwIfAborted();assertRenderGrantMatchesRequest(this.#registry,grant,request);
   if(!await this.available())throw Error("render_host_unavailable");
   this.#browser??=chromium.launch({executablePath:this.options.executablePath,headless:true,timeout:request.timeout_ms,chromiumSandbox:true});
   const browser=await this.#browser;signal.throwIfAborted();
   context=await browser.newContext({viewport:request.expected_canvas,deviceScaleFactor:1,serviceWorkers:"block",acceptDownloads:false,permissions:[]});this.#contexts.add(context);
   signal.addEventListener("abort",abort,{once:true});if(signal.aborted)abort();
   const renderBootstrap=await createVerifiedRenderBootstrapFactory({loader:this.options.templateLoader,registry:this.#registry})(request,grant);
   const handlers=createScopedProtocolHandlers({registry:this.#registry,grant,renderBootstrap,renderHost:createStandaloneFileRenderHost(this.options.assetsRoot),templateLoader:this.options.templateLoader,content:this.options.content});
   await context.routeWebSocket("**/*",socket=>socket.close());
   await context.route("**/*",async route=>{
    try{const url=logicalRenderUrl(route.request().url());const response=await handlers["onepix-render"]({url,method:route.request().method(),headers:new Headers(route.request().headers())});
     await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
    }catch{await route.abort("blockedbyclient").catch(()=>{});}
   });
   const page=await context.newPage();page.setDefaultTimeout(request.timeout_ms);page.on("popup",popup=>{void popup.close();});page.on("download",download=>{void download.cancel();});
   let readyResolve!:(value:ReturnType<typeof parseReadyPayload>)=>void,readyReject!:(error:Error)=>void;
   const ready=new Promise<ReturnType<typeof parseReadyPayload>>((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});void ready.catch(()=>{});
   page.on("console",message=>{if(message.location().url!==`${origin}/host.js`)return;const value=message.text();try{if(value.startsWith(renderHostErrorPrefix))throw Error("render_host_failed");if(value.startsWith(renderHostReadyPrefix))readyResolve(parseReadyPayload(JSON.parse(value.slice(renderHostReadyPrefix.length)),request));}catch{readyReject(Error("render_host_readiness_invalid"));}});
   page.on("pageerror",()=>readyReject(Error("render_host_failed")));page.on("close",()=>readyReject(Error("render_host_closed")));
   this.options.lifecycle?.({kind:"render_page_started",request_id:request.request_id});
   await page.goto(`${origin}/index.html`,{waitUntil:"load",timeout:request.timeout_ms});const textMeasurements=await ready;
   this.options.lifecycle?.({kind:"render_page_ready",request_id:request.request_id});
   signal.throwIfAborted();assertRenderGrantMatchesRequest(this.#registry,grant,request);
   const png=await page.screenshot({type:"png",omitBackground:true,animations:"disabled",timeout:request.timeout_ms});
   const inspection=inspectPng(png,{...request.expected_canvas,maxBytes:request.max_png_bytes});
   return {hasAlpha:inspection.hasAlpha,...request.expected_canvas,png:Uint8Array.from(png).buffer,...(textMeasurements?{textMeasurements}:{})};
  }finally{
   signal.removeEventListener("abort",abort);this.#registry.revoke(grant);
   if(context){await (closeOnAbort??context.close());this.#contexts.delete(context);}
   this.options.lifecycle?.({kind:"render_settled",request_id:request.request_id});
  }
 }
 async close(){this.#closed=true;await Promise.all([...this.#contexts].map(context=>context.close()));await Promise.allSettled([...this.#jobs]);if(this.#browser){const browser=await this.#browser.catch(()=>undefined);await browser?.close();}this.options.lifecycle?.({kind:"browser_closed"});}
}
