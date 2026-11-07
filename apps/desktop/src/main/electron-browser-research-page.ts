import { z } from "zod";
import { CREATOR_OBSERVE_SCRIPT, creatorActionScript, creatorPageActionFailureSchema, CreatorPageActionError, type CreatorPageAction } from "./creator-browser-scripts.js";
import type {
  ResearchBrowserPage,
  ResearchBrowserPageFactory,
  ResearchBrowserPageOptions,
  ResearchBrowserRawSnapshot,
} from "./browser-research-host.js";
import {
  RESEARCH_EXTRACTION_SCRIPT,
  RESEARCH_USER_ACTION_DETECTION_SOURCE,
} from "./browser-research-host.js";

export const RESEARCH_USER_ACTION_CHECK_SCRIPT = `(() => {
  ${RESEARCH_USER_ACTION_DETECTION_SOURCE}
  return onePixRequiresUserAction();
})()`;

type BeforeRequestListener = (
  details: { readonly url: string; readonly method?:string;readonly id?:number },
  callback: (result: { readonly cancel: boolean }) => void,
) => void;
type DownloadListener = (event: { preventDefault(): void }) => void;
type PermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (allowed: boolean) => void,
) => void;
type NavigationListener = (event: { preventDefault(): void }) => void;
type DidNavigateListener = (event: unknown, url: string) => void;
type PageTitleListener = (event: { preventDefault(): void }) => void;

export interface ElectronResearchSessionLike {
  clearStorageData(): Promise<void>;
  fetch?(input:string|Request,options:{signal?:AbortSignal;redirect:"manual";method?:"GET";bypassCustomProtocolHandlers?:boolean}):Promise<Response>;
  readonly protocol?:{handle(scheme:string,handler:(request:Request)=>Promise<Response>):void;unhandle(scheme:string):void};
  on(event: "will-download", listener: DownloadListener): void;
  removeListener(event: "will-download", listener: DownloadListener): void;
  setPermissionCheckHandler(handler: ((...args: unknown[]) => boolean) | null): void;
  setPermissionRequestHandler(handler: PermissionRequestHandler | null): void;
  readonly webRequest: {
    onBeforeRequest(
      filter: { readonly urls: readonly string[] },
      listener: BeforeRequestListener | null,
    ): void;
  };
}

export interface ElectronResearchWebContentsLike {
  close(options: { readonly waitForBeforeUnload: false }): void;
  sendInputEvent?(event:{type:"mouseMove"|"mouseDown"|"mouseUp";x:number;y:number;button?:"left";clickCount?:number}):void;
  capturePage?():Promise<{toPNG():Uint8Array}>;
  executeJavaScript(script: string, userGesture: boolean): Promise<unknown>;
  executeJavaScriptInIsolatedWorld?(worldId:number,scripts:{code:string}[],userGesture:boolean):Promise<unknown>;
  getURL(): string;
  isDestroyed(): boolean;
  loadURL(url: string): Promise<void>;
  on(event: "will-navigate", listener: NavigationListener): void;
  on(event: "did-navigate", listener: DidNavigateListener): void;
  on(event: "page-title-updated", listener: PageTitleListener): void;
  removeListener(event: "will-navigate", listener: NavigationListener): void;
  removeListener(event: "did-navigate", listener: DidNavigateListener): void;
  removeListener(event: "page-title-updated", listener: PageTitleListener): void;
  setWindowOpenHandler(handler: () => { readonly action: "deny" }): void;
  stop(): void;
}

interface ElectronResearchViewLike {
  hide?(): void;
  focus?(): void;
  isDestroyed?(): boolean;
  setTitle?(title: string): void;
  show?(): void;
  readonly webContents: ElectronResearchWebContentsLike;
}

export interface ElectronResearchBrowserRuntime {
  /** Trusted assembly/test transport only; never a model-provided URL resolver. */
  forwardRequest?(session:ElectronResearchSessionLike,request:Request):Promise<Response>;
  createView(options: {
    readonly webPreferences: ResearchBrowserPageOptions["webPreferences"] & {
      readonly session: ElectronResearchSessionLike;
    };
  }): ElectronResearchViewLike;
  sessionFromPartition(
    partition: string,
    options: { readonly cache: false },
  ): ElectronResearchSessionLike;
}

const allRequestFilter = Object.freeze({ urls: Object.freeze(["*://*/*"]) });

export class ElectronResearchBrowserPageFactory
implements ResearchBrowserPageFactory {
  readonly #runtime: ElectronResearchBrowserRuntime;

  constructor(runtime: ElectronResearchBrowserRuntime) {
    this.#runtime = runtime;
  }

  async create(options: ResearchBrowserPageOptions): Promise<ResearchBrowserPage> {
    if (
      options.partition.startsWith("persist:") ||
      !options.denyDownloads ||
      !options.denyPermissions ||
      !options.denyPopups
    ) {
      throw new Error("Unsafe browser research page options");
    }
    const researchSession = this.#runtime.sessionFromPartition(
      options.partition,
      { cache: false },
    );
    let userActionActive = false;let trustedActionActive=false;let coordinateNetworkBlocked=false;
    const pendingNetwork=new Set<symbol>();let accountingError:unknown;
    const controlled=options.acceptResponseBytes!==undefined;
    if(controlled){
      if(!researchSession.protocol||!researchSession.fetch)throw Error("research_network_accounting_unavailable");
      const forward=this.#runtime.forwardRequest??((isolated,request)=>isolated.fetch!(request,{redirect:"manual",bypassCustomProtocolHandlers:true}));
      researchSession.protocol.handle("https",async request=>{
        if(coordinateNetworkBlocked)throw Error("research_coordinate_network_blocked");
        if(!await options.authorizeUrl(request.url,request.method,userActionActive,"request"))throw Error("research_network_not_authorized");
        const token=Symbol();pendingNetwork.add(token);
        try{
          const response=await forward(researchSession,request),headers=new Headers(response.headers);
          // Electron fetch exposes decoded body chunks; do not advertise encoded
          // length/encoding again when handing the controlled stream to Chromium.
          headers.delete("content-length");headers.delete("content-encoding");
          if(!response.body){pendingNetwork.delete(token);return new Response(null,{status:response.status,statusText:response.statusText,headers});}
          const reader=response.body.getReader();let total=0;
          const body=new ReadableStream<Uint8Array>({
            async pull(controller){try{
              const {done,value}=await reader.read();if(done){pendingNetwork.delete(token);controller.close();reader.releaseLock();return;}
              total+=value.byteLength;
              try{if(total>128*1024*1024)throw Error("research_response_size_limit");await options.acceptResponseBytes!(value.byteLength);}
              catch(error){accountingError??=error;throw error;}
              controller.enqueue(value);
            }catch(error){pendingNetwork.delete(token);await reader.cancel().catch(()=>undefined);controller.error(error);}},
            async cancel(reason){pendingNetwork.delete(token);await reader.cancel(reason).catch(()=>undefined);}
          });
          return new Response(body,{status:response.status,statusText:response.statusText,headers});
        // A failed optional resource (for example an automatic login redirect)
        // is not a failed byte ledger. Chromium still rejects that resource;
        // loadURL remains authoritative for the main document's load result.
        }catch(error){pendingNetwork.delete(token);throw error;}
      });
    }
    const beforeRequest: BeforeRequestListener = (details, callback) => {
      if(coordinateNetworkBlocked){callback({cancel:true});return;}
      let completed = false;
      const finish = (cancel: boolean): void => {
        if (completed) return;
        completed = true;
        callback({ cancel });
      };
      void options.authorizeUrl(details.url,details.method??"GET",userActionActive,controlled?"validate":"request")
        .then((allowed) => finish(!allowed))
        .catch(() => finish(true));
    };
    const denyDownload: DownloadListener = (event) => event.preventDefault();
    researchSession.webRequest.onBeforeRequest(allRequestFilter, beforeRequest);
    researchSession.setPermissionCheckHandler(() => false);
    researchSession.setPermissionRequestHandler(
      (_webContents, _permission, callback) => callback(false),
    );
    researchSession.on("will-download", denyDownload);

    let view: ElectronResearchViewLike;
    try {
      view = this.#runtime.createView({
        webPreferences: {
          ...options.webPreferences,
          session: researchSession,
        },
      });
    } catch (error) {
      uninstallSessionPolicy(researchSession, denyDownload);
      if(controlled)researchSession.protocol?.unhandle("https");
      throw error;
    }
    const webContents = view.webContents;
    const denyNavigation: NavigationListener = (event) => {
      if (coordinateNetworkBlocked||!userActionActive&&!trustedActionActive) event.preventDefault();
    };
    const setTrustedTitle = (url: string): void => {
      if (view.setTitle === undefined) return;
      view.setTitle(trustedLoginTitle(url));
    };
    const didNavigate: DidNavigateListener = (_event, url) => setTrustedTitle(url);
    const denyRemoteTitle: PageTitleListener = (event) => event.preventDefault();
    webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    webContents.on("will-navigate", denyNavigation);
    webContents.on("did-navigate", didNavigate);
    webContents.on("page-title-updated", denyRemoteTitle);
    let closed = false;

    return {
      async settle(signal:AbortSignal){
        while(pendingNetwork.size){signal.throwIfAborted();if(accountingError){const error=accountingError;accountingError=undefined;throw error;}await waitForNextCheck(signal);}
        trustedActionActive=false;if(accountingError){const error=accountingError;accountingError=undefined;throw error;}
      },
      async capture(){
        if(closed||!webContents.capturePage)throw Error("research_screenshot_unavailable");
        return new Uint8Array((await webContents.capturePage()).toPNG());
      },
      async download(url:string,signal:AbortSignal,acceptBytes:(bytes:number)=>Promise<void>){
        if(closed||!researchSession.fetch)throw Error("research_download_unavailable");
        let current=url;
        for(let redirects=0;redirects<=5;redirects++){
          signal.throwIfAborted();
          // Every redirect is admitted before session fetch; normal browser requests
          // additionally pass the session's public URL/method firewall.
          if(!await options.authorizeUrl(current,"GET",false,"validate"))throw Error("research_download_not_authorized");
          const response=await researchSession.fetch(current,{method:"GET",redirect:"manual",signal});
          if(response.status>=300&&response.status<400){
            await response.body?.cancel();const location=response.headers.get("location");if(!location)throw Error("research_download_redirect_invalid");current=new URL(location,current).toString();continue;
          }
          if(!response.ok||!response.body){await response.body?.cancel();throw Error("research_download_failed");}
          const content_type=(response.headers.get("content-type")||"").split(";",1)[0]!.trim().toLowerCase();
          if(!["image/png","image/jpeg","image/webp","video/mp4","video/webm","audio/mpeg","audio/wav","audio/ogg","application/pdf","text/plain"].includes(content_type)){await response.body.cancel();throw Error("research_download_type_rejected");}
          const reader=response.body.getReader(),chunks:Uint8Array[]=[];let total=0;
          try{while(true){signal.throwIfAborted();const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>128*1024*1024)throw Error("research_download_size_limit");if(!controlled)await acceptBytes(value.byteLength);chunks.push(value);}}
          catch(error){await reader.cancel().catch(()=>undefined);throw error;}finally{reader.releaseLock();}
          if(total===0)throw Error("research_download_empty");
          const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
          return {bytes,content_type,url:current};
        }
        throw Error("research_download_redirect_limit");
      },
      async observe(){
        if(closed||!webContents.executeJavaScriptInIsolatedWorld)throw Error("research_interactive_page_unavailable");
        return await webContents.executeJavaScriptInIsolatedWorld(1001,[{code:CREATOR_OBSERVE_SCRIPT}],false) as ResearchBrowserRawSnapshot & {elements?:unknown;viewport?:unknown};
      },
      async act(action:CreatorPageAction){
        if(closed||!webContents.executeJavaScriptInIsolatedWorld)throw Error("research_interactive_page_unavailable");
        const code=creatorActionScript(action);if(action.type!=="check"&&action.type!=="target")trustedActionActive=true;
        // Electron discards thrown isolated-world error messages. Carry only
        // fixed host reason codes; never forward page text, stacks or causes.
        const transport=`(()=>{try{return {ok:true,value:${code}};}catch(error){const reasons=${JSON.stringify(creatorPageActionFailureSchema.options)};return {ok:false,reason:reasons.includes(error?.message)?error.message:"research_page_action_failed"};}})()`;
        const envelope=z.discriminatedUnion("ok",[z.object({ok:z.literal(true),value:z.unknown()}).strict(),z.object({ok:z.literal(false),reason:creatorPageActionFailureSchema}).strict()]).parse(await webContents.executeJavaScriptInIsolatedWorld(1001,[{code:transport}],false));
        if(!envelope.ok)throw new CreatorPageActionError(envelope.reason);
        const result=envelope.value;
        if(action.type==="click"&&action.target.kind==="point"&&(result as {status?:unknown})?.status==="coordinate"){
          const target=z.object({status:z.literal("coordinate"),point:z.object({x:z.number().nonnegative().max(16384),y:z.number().nonnegative().max(16384)}).strict(),local_only:z.boolean()}).strict().parse(result);
          if(target.point.x!==Math.round(action.target.x)||target.point.y!==Math.round(action.target.y)||!webContents.sendInputEvent)throw Error("research_coordinate_unavailable");
          // Canvas semantics come from an untrusted page. Permit local visualization
          // interaction, but isolate every network/navigation effect until a new
          // explicitly authorized navigation has destroyed that document.
          if(target.local_only){coordinateNetworkBlocked=true;trustedActionActive=false;}
          const point={x:Math.round(target.point.x),y:Math.round(target.point.y)};
          await webContents.executeJavaScriptInIsolatedWorld(1001,[{code:`(()=>{
            const point=${JSON.stringify(point)};const key="__onePixCoordinateAck";
            globalThis[key]={promise:new Promise(resolve=>{
              let timer;const finish=ok=>{clearTimeout(timer);document.removeEventListener("click",clicked,true);resolve(ok);};
              const clicked=event=>{if(event.isTrusted&&Math.abs(event.clientX-point.x)<1&&Math.abs(event.clientY-point.y)<1)setTimeout(()=>finish(true),0);};
              document.addEventListener("click",clicked,true);timer=setTimeout(()=>finish(false),1000);
            })};
          })()`}],false);
          view.focus?.();
          webContents.sendInputEvent({type:"mouseMove",...point});
          webContents.sendInputEvent({type:"mouseDown",...point,button:"left",clickCount:1});
          webContents.sendInputEvent({type:"mouseUp",...point,button:"left",clickCount:1});
          const acknowledged=await webContents.executeJavaScriptInIsolatedWorld(1001,[{code:"globalThis.__onePixCoordinateAck.promise"}],false);
          if(acknowledged!==true)throw Error("research_coordinate_reply_unavailable");
          return {status:"performed"};
        }
        return result;
      },
      show(){if(closed)throw Error("research_interactive_page_unavailable");setTrustedTitle(webContents.getURL());view.show?.();},
      async awaitUserAction(signal: AbortSignal): Promise<void> {
        if (
          closed ||
          view.show === undefined ||
          view.hide === undefined ||
          view.setTitle === undefined ||
          view.isDestroyed?.() === true
        ) throw new Error("Browser research user action interface is unavailable");
        signal.throwIfAborted();
        userActionActive = true;
        setTrustedTitle(webContents.getURL());
        view.show();
        const deadline = Date.now() + 5 * 60_000;
        try {
          while (Date.now() < deadline) {
            signal.throwIfAborted();
            const required = await webContents.executeJavaScript(
              RESEARCH_USER_ACTION_CHECK_SCRIPT,
              true,
            );
            if (required === false) return;
            if (required !== true) {
              throw new Error("Browser research user action state is invalid");
            }
            await waitForNextCheck(signal);
          }
          throw new Error("Browser research user action timed out");
        } finally {
          userActionActive = false;
          if (view.isDestroyed?.() !== true) view.hide();
        }
      },
      close(): void {
        if (closed) return;
        closed = true;
        uninstallSessionPolicy(researchSession, denyDownload);
        if(controlled)researchSession.protocol?.unhandle("https");
        if (!webContents.isDestroyed()) {
          webContents.removeListener("will-navigate", denyNavigation);
          webContents.removeListener("did-navigate", didNavigate);
          webContents.removeListener("page-title-updated", denyRemoteTitle);
          webContents.close({ waitForBeforeUnload: false });
        }
        void researchSession.clearStorageData().catch(() => undefined);
      },
      async extract(script: string): Promise<ResearchBrowserRawSnapshot> {
        if (closed) throw new Error("Browser research page is closed");
        if (script !== RESEARCH_EXTRACTION_SCRIPT) {
          throw new Error("Browser research requires fixed extraction");
        }
        return await webContents.executeJavaScript(script, true) as ResearchBrowserRawSnapshot;
      },
      async load(url: string, signal: AbortSignal): Promise<void> {
        if (closed) throw new Error("Browser research page is closed");
        signal.throwIfAborted();
        if(coordinateNetworkBlocked){await webContents.loadURL("about:blank");coordinateNetworkBlocked=false;signal.throwIfAborted();}
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (error?: unknown): void => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", abort);
            if (error === undefined) resolve();
            else reject(error);
          };
          const abort = (): void => {
            webContents.stop();
            finish(new DOMException("Browser research operation was cancelled", "AbortError"));
          };
          signal.addEventListener("abort", abort, { once: true });
          void webContents.loadURL(url).then(() => finish(), finish);
        });
      },
    };
  }
}

function trustedLoginTitle(value: string): string {
  let origin = "未知来源";
  try {
    const url = new URL(value);
    if (url.protocol === "https:") origin = url.host;
  } catch { /* retain the explicit unknown-origin label */ }
  return `onePix · 临时登录会话 · ${origin} · 完成后任务自动继续`;
}

function waitForNextCheck(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(finish, 500);
    const abort = (): void => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      reject(new DOMException("Browser research operation was cancelled", "AbortError"));
    };
    function finish(): void {
      signal.removeEventListener("abort", abort);
      resolve();
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

function uninstallSessionPolicy(
  researchSession: ElectronResearchSessionLike,
  denyDownload: DownloadListener,
): void {
  researchSession.webRequest.onBeforeRequest(allRequestFilter, null);
  researchSession.setPermissionCheckHandler(null);
  researchSession.setPermissionRequestHandler(null);
  researchSession.removeListener("will-download", denyDownload);
}
