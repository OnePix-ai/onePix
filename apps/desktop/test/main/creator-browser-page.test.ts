import { expect, it, vi } from "vitest";
import { creatorBrowserInputs } from "@onepix/research";
import { runInNewContext } from "node:vm";
it("returns a safe lost-page reason so a new request can open a fresh browser session",async()=>{
 const {CreatorResearchBrowser}=await import("../../src/main/creator-research-browser.js"),{CreatorPageActionError}=await import("../../src/main/creator-browser-scripts.js");
 const pages={create:vi.fn(async()=>{throw Error("read must not open a page");})};
 const browser=new CreatorResearchBrowser({pages,clock:{now:()=>new Date()},ids:{nextPageId:()=>`page_${"a".repeat(32)}`,nextPartitionId:()=>"onepix-research-unavailable"},resolver:{resolve:async()=>[]},commit:async()=>{throw Error("read must not import");}});
 const markDispatched=vi.fn(),context={owner:{request:{command:{id:"browser.read",version:"1.0.0"},input:{schema_version:1,observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1}}}} as any,grant_id:"grant",signal:new AbortController().signal,deadline:"2099-01-01T00:00:00Z",consume:async()=>{},revalidate:async()=>{},markDispatched};
 await expect(browser.perform(context)).rejects.toBeInstanceOf(CreatorPageActionError);
 await expect(browser.perform(context)).rejects.toThrow("research_page_unavailable");expect(pages.create).not.toHaveBeenCalled();expect(markDispatched).not.toHaveBeenCalled();
});
it.each([false,true])("transports only safe isolated action errors across Electron (unknown=%s)",async unknown=>{
 const {ElectronResearchBrowserPageFactory}=await import("../../src/main/electron-browser-research-page.js");
 const context=unknown?{__onePixResearchObservation:{valid:true,get view(){throw Error("private page error text");}}}:{};
 const contents={executeJavaScript:vi.fn(),executeJavaScriptInIsolatedWorld:async(_world:number,scripts:{code:string}[])=>{try{return runInNewContext(scripts[0]!.code,context);}catch{throw Error("Script failed to execute");}},getURL:()=>"https://example.com/",isDestroyed:()=>false,loadURL:async()=>{},on(){},removeListener(){},setWindowOpenHandler(){},stop(){},close(){}};
 const session={clearStorageData:async()=>{},on(){},removeListener(){},setPermissionCheckHandler(){},setPermissionRequestHandler(){},webRequest:{onBeforeRequest(){}}};
 const page=await new ElectronResearchBrowserPageFactory({createView:()=>({webContents:contents}),sessionFromPartition:()=>session}).create({authorizeUrl:async()=>true,denyDownloads:true,denyPermissions:true,denyPopups:true,partition:"onepix-research-errors",webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
 try{await expect(page.act!({type:"check"})).rejects.toThrow(unknown?"research_page_action_failed":"research_stale_observation");}finally{page.close();}
});
it("requires both original observation epochs and rejects arbitrary page code or upload fields",()=>{
 const observed={page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1};
 expect(creatorBrowserInputs["browser.click"].safeParse({schema_version:1,observed,target:{kind:"point",x:10,y:10}}).success).toBe(true);
 expect(creatorBrowserInputs["browser.click"].safeParse({schema_version:1,observed:{...observed,viewport_epoch:undefined},target:{kind:"point",x:10,y:10}}).success).toBe(false);
 expect(creatorBrowserInputs["browser.fill"].safeParse({schema_version:1,observed,element_id:"element_1",value:"query",files:["private"]}).success).toBe(false);
 expect(creatorBrowserInputs["browser.read"].safeParse({schema_version:1,observed,script:"fetch('/purchase')"}).success).toBe(false);
});
it("actual Electron adapter exposes fixed isolated observation and typed action methods",async()=>{
 const {ElectronResearchBrowserPageFactory}=await import("../../src/main/electron-browser-research-page.js");
 const isolated=vi.fn(async()=>({canonical_url:"https://example.com/",text:"Dynamic",title:"Research",links:[],elements:[],viewport:{width:800,height:600,device_scale_factor:1}}));
 const contents={executeJavaScript:vi.fn(),executeJavaScriptInIsolatedWorld:isolated,getURL:()=>"https://example.com/",isDestroyed:()=>false,loadURL:async()=>{},on(){},removeListener(){},setWindowOpenHandler(){},stop(){},close(){}};
 const session={clearStorageData:async()=>{},on(){},removeListener(){},setPermissionCheckHandler(){},setPermissionRequestHandler(){},webRequest:{onBeforeRequest(){}}};
 const factory=new ElectronResearchBrowserPageFactory({createView:()=>({webContents:contents}),sessionFromPartition:()=>session});
 const page=await factory.create({authorizeUrl:async()=>true,denyDownloads:true,denyPermissions:true,denyPopups:true,partition:"onepix-research-fixture",webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
 expect(page.observe).toBeTypeOf("function");await page.observe!();expect(isolated).toHaveBeenCalledTimes(1);expect(contents.executeJavaScript).not.toHaveBeenCalled();
 page.close();
});

it("binds actual page state to the research grant and invalidates old observation epochs after actions",async()=>{
 const {CreatorResearchBrowser}=await import("../../src/main/creator-research-browser.js");let text="Before",actions=0;
 const raw=()=>({canonical_url:"https://example.com/",text,title:"Research",links:[],elements:[{element_id:"element_1",role:"button",name:"More",research_action:"expand"}],viewport:{width:800,height:600,device_scale_factor:1}});
 const page={awaitUserAction:async()=>{},close(){},extract:async()=>raw(),load:async()=>{},observe:async()=>raw(),act:async()=>{actions++;text="After";return {status:"performed"};},show(){}};
 const browser=new CreatorResearchBrowser({clock:{now:()=>new Date("2026-09-27T00:00:00Z")},ids:{nextPageId:()=>`page_${"b".repeat(32)}`,nextPartitionId:()=>"onepix-research-fixture"},pages:{create:async()=>page},resolver:{resolve:async()=>[{address:"93.184.216.34",family:4}]},commit:async()=>{throw Error("not imported");}});
 const context=(tool:string,input:unknown,grant_id="original-grant")=>({owner:{request:{command:{id:tool,version:"1.0.0"},input},work_id:"work",scope:"global",task_session_id:`task_session_${"a".repeat(26)}`} as any,grant_id,signal:new AbortController().signal,deadline:"2026-09-27T00:05:00Z",consume:async()=>{},revalidate:async()=>{},markDispatched(){}});
 const initial=await browser.perform(context("browser.open",{schema_version:1,url:"https://example.com/"})) as any;
 await expect(browser.perform(context("browser.read",{schema_version:1,observed:initial.observed},"other-grant"))).rejects.toThrow("research_page_owner_mismatch");
 const after=await browser.perform(context("browser.click",{schema_version:1,observed:initial.observed,target:{kind:"element",element_id:"element_1"}})) as any;
 expect(after.page.text).toBe("After");expect(after.observed.snapshot_epoch).toBeGreaterThan(initial.observed.snapshot_epoch);
 await expect(browser.perform(context("browser.click",{schema_version:1,observed:initial.observed,target:{kind:"element",element_id:"element_1"}}))).rejects.toThrow("research_stale_observation");expect(actions).toBe(1);browser.dispose();
});

it("retains committed screenshots after observation loss, rejects the old epoch, and permits fresh same-page read",async()=>{
 const {CreatorResearchBrowser}=await import("../../src/main/creator-research-browser.js"),{CommittedResearchResult}=await import("../../src/main/creator-research-host.js");
 let lost=false,commits=0,actions=0;
 const raw=()=>({canonical_url:"https://example.com/",text:"Retained evidence",title:"Research",links:[],elements:[{element_id:"element_1",role:"button",name:"More",research_action:"expand"}],viewport:{width:800,height:600,device_scale_factor:1}});
 const page={awaitUserAction:async()=>{},close(){},extract:async()=>raw(),load:async()=>{},observe:async()=>{if(lost)throw Error("snapshot_lost");return raw();},capture:async()=>new Uint8Array([1,2,3]),act:async(action:{type:string})=>{if(action.type!=="check")actions++;return {status:"performed"};},show(){}};
 const browser=new CreatorResearchBrowser({clock:{now:()=>new Date("2026-09-27T00:00:00Z")},ids:{nextPageId:()=>`page_${"c".repeat(32)}`,nextPartitionId:()=>"onepix-research-fixture"},pages:{create:async()=>page},resolver:{resolve:async()=>[{address:"93.184.216.34",family:4}]},commit:async()=>{commits++;lost=true;return {immutable_resource:"original"};}});
 const context=(tool:string,input:unknown)=>({owner:{request:{command:{id:tool,version:"1.0.0"},input},work_id:"work",scope:"global",task_session_id:`task_session_${"a".repeat(26)}`} as any,grant_id:"original-grant",signal:new AbortController().signal,deadline:"2026-09-27T00:05:00Z",consume:async()=>{},revalidate:async()=>{},markDispatched(){}});
 const first=await browser.perform(context("browser.open",{schema_version:1,url:"https://example.com/"})) as any;
 const result=await browser.perform(context("browser.screenshot",{schema_version:1,observed:first.observed}));expect(result).toBeInstanceOf(CommittedResearchResult);expect((result as InstanceType<typeof CommittedResearchResult>).output).toMatchObject({imported:{immutable_resource:"original"},observation:null});expect(commits).toBe(1);
 lost=false;
 await expect(browser.perform(context("browser.click",{schema_version:1,observed:first.observed,target:{kind:"element",element_id:"element_1"}}))).rejects.toThrow("stale_observation");expect(actions).toBe(0);
 const refreshed=await browser.perform(context("browser.read",{schema_version:1,observed:first.observed})) as any;expect(refreshed.observed.snapshot_epoch).toBeGreaterThan(first.observed.snapshot_epoch);expect(commits).toBe(1);browser.dispose();
});

it("reports a failed and closed opening as terminal read failure while retaining pending open ownership", async () => {
 const { CreatorResearchBrowser } = await import("../../src/main/creator-research-browser.js");
 let rejectLoad!: (reason: Error) => void;
 const started = new Promise<never>((_resolve, reject) => { rejectLoad = reject; });
 const close = vi.fn();
 const browser = new CreatorResearchBrowser({ clock: { now: () => new Date() }, ids: { nextPageId: () => `page_${"e".repeat(32)}`, nextPartitionId: () => "onepix-research-failed-open" }, resolver: { resolve: async () => [{ address: "93.184.216.34", family: 4 }] }, commit: async () => { throw Error("read must not import"); }, pages: { create: async () => ({ load: async () => started, close, extract: async () => { throw Error("not loaded"); }, awaitUserAction: async () => {} }) } });
 const context = { owner: { request: { command: { id: "browser.open", version: "1.0.0" }, input: { schema_version: 1, url: "https://example.com/" } }, operation_id: "opening" } as any, grant_id: "grant", signal: new AbortController().signal, deadline: "2099-01-01T00:00:00Z", consume: async () => {}, revalidate: async () => {}, markDispatched() {} };
 const result = browser.perform(context);
 await vi.waitFor(() => expect(browser.originalOpenIsClosed?.("grant", "opening")).toBe(false));
 rejectLoad(Error("page observation failed"));
 await expect(result).rejects.toMatchObject({ name: "ClosedResearchOpenError" });
 expect(close).toHaveBeenCalledOnce();
 expect(browser.originalOpenIsClosed?.("grant", "opening")).toBe(true);
 browser.dispose();
});

it("retains an opening with an unacknowledged close as unknown instead of claiming its page is gone", async () => {
 const { CreatorResearchBrowser } = await import("../../src/main/creator-research-browser.js");
 const close = vi.fn().mockImplementationOnce(() => { throw Error("close_not_acknowledged"); });
 const browser = new CreatorResearchBrowser({ clock: { now: () => new Date() }, ids: { nextPageId: () => `page_${"f".repeat(32)}`, nextPartitionId: () => "onepix-research-close-unknown" }, resolver: { resolve: async () => [{ address: "93.184.216.34", family: 4 }] }, commit: async () => { throw Error("read must not import"); }, pages: { create: async () => ({ load: async () => { throw Error("load failed"); }, close, extract: async () => { throw Error("not loaded"); }, awaitUserAction: async () => {} }) } });
 const context = { owner: { request: { command: { id: "browser.open", version: "1.0.0" }, input: { schema_version: 1, url: "https://example.com/" } }, operation_id: "opening" } as any, grant_id: "grant", signal: new AbortController().signal, deadline: "2099-01-01T00:00:00Z", consume: async () => {}, revalidate: async () => {}, markDispatched() {} };
 await expect(browser.perform(context)).rejects.toThrow("close_not_acknowledged");
 expect(browser.originalOpenIsClosed("grant", "opening")).toBe(false);
 browser.dispose();
});
