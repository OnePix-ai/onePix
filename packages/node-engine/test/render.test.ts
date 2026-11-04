import {expect,it} from "vitest";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createStandaloneFileRenderHost} from "../src/internal/main/render-window/standalone-host-assets.js";

it("builds a standalone shell accepted by the actual isolated file host",async()=>{
 const {execFile}=await import("node:child_process"),{promisify}=await import("node:util");
 await promisify(execFile)(process.execPath,[new URL("../../../scripts/build-node-render-host.mjs",import.meta.url).pathname]);
 const root=new URL("../dist/render-host/",import.meta.url).pathname.replace(/\/$/u,"");
 const original=await readFile(join(root,"index.html"));
 const rendered=await createStandaloneFileRenderHost(root).read("index.html");
 expect(new TextDecoder().decode(rendered.bytes)).toContain("script-src https://onepix-render.invalid/host.js;");
 expect(new TextDecoder().decode(rendered.bytes)).toContain('src="./host.js"');
 expect((await createStandaloneFileRenderHost(root).read("host.js")).bytes.byteLength).toBeGreaterThan(0);
 expect((await createStandaloneFileRenderHost(root).read("host.css")).bytes.byteLength).toBeGreaterThan(0);
 expect(await readFile(join(root,"index.html"))).toEqual(original);
});

it("adapts only the trusted shell's exact script CSP and base to the isolated HTTPS gateway",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-standalone-shell-"));
 try{
  const original=await readFile(new URL("../../../apps/desktop/src/render-window/index.html",import.meta.url));
  await writeFile(join(root,"index.html"),original);await writeFile(join(root,"host.js"),"trusted host script");
  const host=createStandaloneFileRenderHost(root),rendered=await host.read("index.html"),text=new TextDecoder().decode(rendered.bytes);
  expect(text).toContain("script-src https://onepix-render.invalid/host.js;");
  expect(text).toContain('<base href="https://onepix-render.invalid/" />');
  expect(text).toContain("default-src 'none'");expect(text).toContain("base-uri 'self'");
  expect(text).not.toContain("onepix-render://");expect(text).not.toContain("script-src 'self'");
  expect(new TextDecoder().decode((await host.read("host.js")).bytes)).toBe("trusted host script");
  expect(await readFile(join(root,"index.html"))).toEqual(original);
 }finally{await rm(root,{recursive:true,force:true});}
});
it.each(["missing-csp","duplicate-csp","missing-base","duplicate-base","additional-protocol-url"])("refuses unexpected standalone shell structure: %s",async kind=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-standalone-shell-"));
 try{
  let html=await readFile(new URL("../../../apps/desktop/src/render-window/index.html",import.meta.url),"utf8");
  const csp="script-src onepix-render://host/host.js;",base='<base href="onepix-render://host/"';
  if(kind==="missing-csp")html=html.replace(csp,"script-src 'self';");
  if(kind==="duplicate-csp")html+=csp;
  if(kind==="missing-base")html=html.replace(base,'<base href="https://other.invalid/"');
  if(kind==="duplicate-base")html+=base+" />";
  if(kind==="additional-protocol-url")html+="<!-- onepix-render://host/extra -->";
  await writeFile(join(root,"index.html"),html);
  await expect(createStandaloneFileRenderHost(root).read("index.html")).rejects.toThrow("render_standalone_shell_mismatch");
 }finally{await rm(root,{recursive:true,force:true});}
});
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
