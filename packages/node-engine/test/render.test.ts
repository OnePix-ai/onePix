import {expect,it} from "vitest";
it("refuses unrelated network origins and ambiguous gateway URLs before routing content",async()=>{
 const {logicalRenderUrl}=await import("../src/render.js");
 expect(logicalRenderUrl("https://onepix-render.invalid/render/manifest.json")).toBe("onepix-render://host/render/manifest.json");
 for(const url of ["https://example.com/render/manifest.json","file:///tmp/source","https://onepix-render.invalid:444/host.js","https://onepix-render.invalid/host.js?x=1","https://user@onepix-render.invalid/host.js"]){expect(()=>logicalRenderUrl(url)).toThrow("render_url_denied");}
});

it("pairs an actual render setup rejection without claiming a page or successful capture", async () => {
 const {randomUUID}=await import("node:crypto");
 const {tmpdir}=await import("node:os");
 const {join}=await import("node:path");
 const {StandaloneRenderHost}=await import("../src/render.js");
 const {renderRequestedPayloadSchema}=await import("@onepix/contracts");
 const missing=join(tmpdir(),`onepix-render-missing-${randomUUID()}`);
 const events:Array<{kind:string;request_id?:string}>=[];
 const host=new StandaloneRenderHost({executablePath:join(missing,"chromium"),assetsRoot:join(missing,"assets"),
  templateLoader:{async load(){throw Error("Unavailable renderer must not read a template");}},
  content:{async read(){throw Error("Unavailable renderer must not read content");}},
  lifecycle:event=>events.push(event)});
 const bundle={id:"onepix.320x180.text",version:"1.0.0",digest:"a".repeat(64)};
 const task_id="task_01j00000000000000000000000",request_id="render_01j00000000000000000000000";
 const payload=renderRequestedPayloadSchema.parse({grant_scope:{bundle,task_id,purpose:"frame",media:[],resources:[]},
  request:{schema_version:1,bundle,task_id,request_id,correlation_id:"correlation_01j00000000000000000000000",
   expected_canvas:{width:320,height:180},max_png_bytes:1024,parameters:{},resource_grants:{},purpose:"frame",timeout_ms:1000}});
 try{
  await expect(host.render(payload,new AbortController().signal)).rejects.toThrow("render_host_unavailable");
 }finally{await host.close();}
 expect(events).toEqual([{kind:"render_started",request_id},{kind:"render_settled",request_id},{kind:"browser_closed"}]);
 // An aborted queued request never reaches the real executor and must not manufacture an execution pair.
 const preAborted=new AbortController();preAborted.abort();
 const deniedEvents:Array<{kind:string;request_id?:string}>=[];
 const denied=new StandaloneRenderHost({executablePath:join(missing,"chromium"),assetsRoot:join(missing,"assets"),
  templateLoader:{async load(){throw Error("must not load");}},content:{async read(){throw Error("must not read");}},
  lifecycle:event=>deniedEvents.push(event)});
 try{await expect(denied.render(payload,preAborted.signal)).rejects.toThrow();}finally{await denied.close();}
 expect(deniedEvents).toEqual([{kind:"browser_closed"}]);
});
