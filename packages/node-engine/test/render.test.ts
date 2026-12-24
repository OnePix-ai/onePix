import {expect,it} from "vitest";
import {standaloneInstallationSchema} from "../src/standalone.js";
import {join,resolve} from "node:path";
import {standaloneRenderAvailable} from "../src/render.js";

it("rejects executable overrides and unavailable native runtimes", async () => {
  const root=resolve("apps/desktop/out/document-runtime");
  const installation={schema_version:1,onePixRoot:join(root,".onepix"),resourcesRoot:root,repositoryRoot:root,
    documentRuntimeRoot:root,nativeFsGuardResourcesRoot:root,executionMode:"development"};
  expect(standaloneInstallationSchema.safeParse({...installation,render:{executablePath:process.execPath,assetsRoot:root}}).success).toBe(false);
  expect(await standaloneRenderAvailable(join(root,"missing"))).toBe(false);
});

it("pairs an actual render setup rejection without claiming a page or successful capture", async () => {
 const {randomUUID}=await import("node:crypto");
 const {tmpdir}=await import("node:os");
 const {join}=await import("node:path");
 const {StandaloneRenderHost}=await import("../src/render.js");
 const {renderRequestedPayloadSchema}=await import("@onepix/contracts");
 const missing=join(tmpdir(),`onepix-render-missing-${randomUUID()}`);
 const events:Array<{kind:string;request_id?:string}>=[];
 const host=new StandaloneRenderHost({documentRuntimeRoot:missing,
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
 expect(events).toEqual([{kind:"render_started",request_id},{kind:"render_settled",request_id},{kind:"renderer_closed"}]);
 // An aborted queued request never reaches the real executor and must not manufacture an execution pair.
 const preAborted=new AbortController();preAborted.abort();
 const deniedEvents:Array<{kind:string;request_id?:string}>=[];
 const denied=new StandaloneRenderHost({documentRuntimeRoot:missing,
  templateLoader:{async load(){throw Error("must not load");}},content:{async read(){throw Error("must not read");}},
  lifecycle:event=>deniedEvents.push(event)});
 const target = "art_" + "c".repeat(26), digest = "b".repeat(64);
 const oversized = renderRequestedPayloadSchema.parse({
   request: {...payload.request, resource_grants: {visual:{schema_version:1,task_id,kind:"image",id:target,digest}}},
   grant_scope: {...payload.grant_scope, media:[{target,digest,media_type:"image/png",size:33*1024*1024}]},
 });
 try {
   await expect(denied.render(payload,preAborted.signal)).rejects.toThrow();
   await expect(denied.render(oversized, new AbortController().signal)).rejects.toThrow("render_asset_size_limit");
 } finally {await denied.close();}
 expect(deniedEvents).toEqual([{kind:"renderer_closed"}]);
});
