import {createProductEntryBrowserForward} from "../../src/main/product-entry-research-transport-fixture.js";
import { describe, expect, it, vi } from "vitest";

import {
  ElectronResearchBrowserPageFactory,
  RESEARCH_USER_ACTION_CHECK_SCRIPT,
  type ElectronResearchSessionLike,
  type ElectronResearchWebContentsLike,
} from "../../src/main/electron-browser-research-page.js";
import { RESEARCH_EXTRACTION_SCRIPT } from "../../src/main/browser-research-host.js";

type Listener = (...args: any[]) => void;

class FakeSession implements ElectronResearchSessionLike {
  beforeRequest: Listener | undefined;
  download: Listener | undefined;
  readonly clearStorageData = vi.fn(async () => undefined);
  readonly setPermissionCheckHandler = vi.fn();
  readonly setPermissionRequestHandler = vi.fn();
  readonly webRequest = {
    onBeforeRequest: vi.fn((_filter: unknown, listener: Listener | null) => {
      this.beforeRequest = listener ?? undefined;
    }),
  };
  on(_event: "will-download", listener: Listener): void { this.download = listener; }
  removeListener(_event: "will-download", listener: Listener): void {
    if (this.download === listener) this.download = undefined;
  }
}

class FakeWebContents implements ElectronResearchWebContentsLike {
  listeners = new Map<string, Listener>();
  popupHandler: (() => { action: "deny" }) | undefined;
  readonly close = vi.fn();
  readonly executeJavaScript = vi.fn<
    (script: string, userGesture: boolean) => Promise<unknown>
  >(async () => ({
    canonical_url: "https://example.com/",
    links: [],
    text: "Evidence",
    title: "Example",
  }));
  readonly getURL = vi.fn(() => "https://accounts.example.com/login");
  readonly isDestroyed = vi.fn(() => false);
  readonly loadURL = vi.fn<(url: string) => Promise<void>>(async () => undefined);
  readonly stop = vi.fn();
  on(event: "will-navigate" | "did-navigate" | "page-title-updated", listener: Listener): void {
    this.listeners.set(event, listener);
  }
  removeListener(event: "will-navigate" | "did-navigate" | "page-title-updated", listener: Listener): void {
    if (this.listeners.get(event) === listener) this.listeners.delete(event);
  }
  setWindowOpenHandler(handler: () => { action: "deny" }): void { this.popupHandler = handler; }
}

function fixture() {
  const session = new FakeSession();
  const webContents = new FakeWebContents();
  const view = {
    hide: vi.fn(),
    isDestroyed: vi.fn(() => false),
    setTitle: vi.fn(),
    show: vi.fn(),
    webContents,
  };
  const createView = vi.fn(() => view);
  const sessionFromPartition = vi.fn(() => session);
  const factory = new ElectronResearchBrowserPageFactory({
    createView,
    sessionFromPartition,
  });
  return { createView, factory, session, sessionFromPartition, view, webContents };
}

const secureOptions = {
  authorizeUrl: async (url: string) => url === "https://example.com/allowed",
  denyDownloads: true as const,
  denyPermissions: true as const,
  denyPopups: true as const,
  partition: "onepix-research-fixture",
  webPreferences: {
    contextIsolation: true as const,
    nodeIntegration: false as const,
    sandbox: true as const,
    webSecurity: true as const,
  },
};

describe("ElectronResearchBrowserPageFactory", () => {
  it("recognizes password and staged identity login pages without reading field values", () => {
    expect(RESEARCH_USER_ACTION_CHECK_SCRIPT).toContain("autocomplete=\"username\"");
    expect(RESEARCH_USER_ACTION_CHECK_SCRIPT).toContain("location.pathname");
    expect(RESEARCH_USER_ACTION_CHECK_SCRIPT).not.toMatch(/\.value|FormData|document\.cookie/u);
  });

  it("ignores a hidden SPA login form that remains mounted after authentication", () => {
    const hidden = {
      closest: () => hidden,
      disabled: false,
      getAttribute: () => null,
      getClientRects: () => [],
    };
    const visible = {
      closest: () => visible,
      disabled: false,
      getAttribute: () => null,
      getClientRects: () => [{}],
    };
    const evaluate = (element: typeof hidden | typeof visible): unknown => new Function(
      "document",
      "location",
      "getComputedStyle",
      `return ${RESEARCH_USER_ACTION_CHECK_SCRIPT}`,
    )(
      { querySelectorAll: () => [element] },
      { pathname: "/login" },
      () => ({ display: "block", opacity: "1", visibility: "visible" }),
    );

    expect(evaluate(hidden)).toBe(false);
    expect(evaluate(visible)).toBe(true);
  });

  it("creates a memory-only page with deny-by-default Electron policies", async () => {
    const f = fixture();
    const page = await f.factory.create(secureOptions);

    expect(f.sessionFromPartition).toHaveBeenCalledWith(
      "onepix-research-fixture",
      { cache: false },
    );
    expect(f.createView).toHaveBeenCalledWith({
      webPreferences: {
        ...secureOptions.webPreferences,
        session: f.session,
      },
    });
    expect(f.session.setPermissionCheckHandler.mock.calls[0]?.[0]()).toBe(false);
    const permissionCallback = vi.fn();
    f.session.setPermissionRequestHandler.mock.calls[0]?.[0](undefined, "camera", permissionCallback);
    expect(permissionCallback).toHaveBeenCalledWith(false);
    expect(f.webContents.popupHandler?.()).toEqual({ action: "deny" });

    const preventDownload = vi.fn();
    f.session.download?.({ preventDefault: preventDownload });
    expect(preventDownload).toHaveBeenCalledOnce();

    const navigationEvent = { preventDefault: vi.fn() };
    f.webContents.listeners.get("will-navigate")?.(navigationEvent);
    expect(navigationEvent.preventDefault).toHaveBeenCalledOnce();

    const allowed = vi.fn();
    f.session.beforeRequest?.(
      { url: "https://example.com/allowed" },
      allowed,
    );
    await Promise.resolve();
    expect(allowed).toHaveBeenCalledWith({ cancel: false });

    const denied = vi.fn();
    f.session.beforeRequest?.({ url: "http://127.0.0.1/" }, denied);
    await Promise.resolve();
    expect(denied).toHaveBeenCalledWith({ cancel: true });

    await expect(page.extract("document.cookie")).rejects.toThrow("fixed extraction");
    await page.extract(RESEARCH_EXTRACTION_SCRIPT);
    expect(f.webContents.executeJavaScript).toHaveBeenCalledWith(
      RESEARCH_EXTRACTION_SCRIPT,
      true,
    );
  });

  it("stops an aborted load and releases the ephemeral session", async () => {
    const f = fixture();
    let settleLoad: (() => void) | undefined;
    f.webContents.loadURL.mockImplementation(() => new Promise<void>((resolve) => {
      settleLoad = resolve;
    }));
    const page = await f.factory.create(secureOptions);
    const controller = new AbortController();
    const loading = page.load("https://example.com/allowed", controller.signal);
    controller.abort();

    await expect(loading).rejects.toMatchObject({ name: "AbortError" });
    expect(f.webContents.stop).toHaveBeenCalledOnce();
    settleLoad?.();

    page.close();
    expect(f.webContents.close).toHaveBeenCalledWith({ waitForBeforeUnload: false });
    expect(f.session.clearStorageData).toHaveBeenCalledOnce();
    expect(f.session.beforeRequest).toBeUndefined();
  });

  it("shows a visible login handoff and hides it after authentication", async () => {
    const f = fixture();
    f.webContents.executeJavaScript.mockImplementation(async (script) => {
      if (script === RESEARCH_USER_ACTION_CHECK_SCRIPT) return false;
      return {
        canonical_url: "https://example.com/",
        links: [],
        requires_user_action: false,
        text: "Evidence",
        title: "Example",
      };
    });
    const page = await f.factory.create(secureOptions);

    await page.awaitUserAction(new AbortController().signal);

    f.webContents.listeners.get("did-navigate")?.({}, "https://accounts.example.com/login");
    const titleEvent = { preventDefault: vi.fn() };
    f.webContents.listeners.get("page-title-updated")?.(titleEvent);

    expect(f.view.setTitle).toHaveBeenCalledWith(
      "onePix · 临时登录会话 · accounts.example.com · 完成后任务自动继续",
    );
    expect(titleEvent.preventDefault).toHaveBeenCalledOnce();
    expect(f.view.show).toHaveBeenCalledOnce();
    expect(f.view.hide).toHaveBeenCalledOnce();
  });
});

it("routes the real controlled browser handler through the bounded fixture forwarder and keeps accounting",async()=>{
 const original=fixture();let handler:((request:Request)=>Promise<Response>)|undefined;
 const bypass=vi.fn(async()=>{throw Error("Unsubstituted network forbidden");});
 const session=Object.assign(original.session,{fetch:bypass,protocol:{handle:vi.fn((_scheme:string,next:(request:Request)=>Promise<Response>)=>{handler=next;}),unhandle:vi.fn()}});
 const received:{url:string;method:string|undefined;redirect:RequestRedirect|undefined;signal:boolean}[]=[],consumed:number[]=[];
 const fetcher:typeof fetch=async(target,init)=>{received.push({url:String(target),method:init?.method,redirect:init?.redirect,signal:init?.signal instanceof AbortSignal});return new Response("Original dated record",{headers:{"content-type":"text/html"}});};
 // The old session-level protocol substitute cannot intercept the production bypass call.
 const unsubstituted=new ElectronResearchBrowserPageFactory({createView:()=>original.view,sessionFromPartition:()=>session});
 const baseline=await unsubstituted.create({...secureOptions,authorizeUrl:async()=>true,acceptResponseBytes:async()=>{}});
 await expect(handler!(new Request("https://entry-source.onepix.test/entry"))).rejects.toThrow("Unsubstituted network forbidden");
 expect(bypass).toHaveBeenCalledWith(expect.any(Request),{redirect:"manual",bypassCustomProtocolHandlers:true});await baseline.close();
 bypass.mockClear();session.protocol.handle.mockClear();
 const forward=createProductEntryBrowserForward({isPackaged:false,e2eTest:"1",origin:"http://127.0.0.1:23456",record:()=>{}},fetcher)!;
 const factory=new ElectronResearchBrowserPageFactory({createView:()=>original.view,sessionFromPartition:()=>session,forwardRequest:forward});
 const authorize=vi.fn(async(url:string)=>url==="https://entry-source.onepix.test/entry");
 const page=await factory.create({...secureOptions,authorizeUrl:authorize,acceptResponseBytes:async bytes=>{consumed.push(bytes);}});
 expect(session.protocol.handle).toHaveBeenCalledTimes(1);
 const response=await handler!(new Request("https://entry-source.onepix.test/entry"));expect(await response.text()).toBe("Original dated record");
 expect(consumed.reduce((a,b)=>a+b,0)).toBe(Buffer.byteLength("Original dated record"));
 expect(authorize).toHaveBeenCalledWith("https://entry-source.onepix.test/entry","GET",false,"request");
 expect(received).toEqual([{url:"http://127.0.0.1:23456/entry",method:"GET",redirect:"error",signal:true}]);expect(bypass).not.toHaveBeenCalled();
 await expect(handler!(new Request("https://127.0.0.1/entry"))).rejects.toThrow("research_network_not_authorized");expect(received).toHaveLength(1);
 await page.close();expect(session.protocol.unhandle).toHaveBeenCalledWith("https");
});

function controlledFixture(forward: (request: Request) => Promise<Response>, consume: (bytes: number) => Promise<void> = async () => {}) {
 const f=fixture();let handler!: (request: Request) => Promise<Response>;
 const isolated=Object.assign(f.session,{fetch:vi.fn(),protocol:{handle:(_scheme:string,next:typeof handler)=>{handler=next;},unhandle:vi.fn()}});
 const factory=new ElectronResearchBrowserPageFactory({createView:()=>f.view,sessionFromPartition:()=>isolated,forwardRequest:(_session,request)=>forward(request)});
 return {...f,handler:(request:Request)=>handler(request),create:()=>factory.create({...secureOptions,authorizeUrl:async()=>true,acceptResponseBytes:consume})};
}

it("keeps a loaded public page observable when an optional login subresource redirect fails",async()=>{
 const f=controlledFixture(async request=>{if(new URL(request.url).pathname==="/optional-login")throw Error("Redirect was cancelled");return new Response("Public reference");});
 const page=await f.create();await page.load("https://example.com/reference",new AbortController().signal);
 expect(await (await f.handler(new Request("https://example.com/reference"))).text()).toBe("Public reference");
 await expect(f.handler(new Request("https://example.com/optional-login"))).rejects.toThrow("Redirect was cancelled");
 await expect(page.settle!(new AbortController().signal)).resolves.toBeUndefined();
 await page.close();
});

it("retains byte-accounting failures even after an unrelated transport failure",async()=>{
 const f=controlledFixture(async request=>{if(new URL(request.url).pathname==="/optional-login")throw Error("Redirect was cancelled");return new Response("Public reference");},async()=>{throw Error("research_byte_budget_exhausted");});
 const page=await f.create();const response=await f.handler(new Request("https://example.com/reference"));
 await expect(response.text()).rejects.toThrow("research_byte_budget_exhausted");
 await expect(f.handler(new Request("https://example.com/optional-login"))).rejects.toThrow("Redirect was cancelled");
 await expect(page.settle!(new AbortController().signal)).rejects.toThrow("research_byte_budget_exhausted");
 await page.close();
});

it("still rejects a failed main document load",async()=>{
 const f=controlledFixture(async()=>new Response(""));f.webContents.loadURL.mockRejectedValue(Error("main_document_unavailable"));
 const page=await f.create();await expect(page.load("https://example.com/reference",new AbortController().signal)).rejects.toThrow("main_document_unavailable");await page.close();
});
