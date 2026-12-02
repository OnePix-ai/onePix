import {mkdtemp,rm,cp,unlink,realpath} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {unwrapResource} from "@onepix/application";
import {createDesktopCreationResourceSources} from "../../src/utility/resources/sources.js";
import * as pinnedFiles from "../../../../packages/resources/src/node/blob-store.js";
const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});},60_000);
const access={actor:"agent",task_scope:{kind:"global"},allow_global:true} as const;
const policyKeys={knowledge:"1".repeat(64),style:"2".repeat(64),skill:"3".repeat(64)};
const now=()=>"2026-10-21T00:00:00Z";
async function root(){const value=await mkdtemp(join(tmpdir(),"onepix-builtin-"));roots.push(value);return value;}
const open=(root:string,resourcesRoot=resolve("resources"),signal=new AbortController().signal)=>createDesktopCreationResourceSources({root,resourcesRoot,policyKeys,now,signal});
it("builtin readiness: fresh and restarted sources are enabled and usable",async({signal})=>{
 const directory=await root();
 const opened=vi.spyOn(pinnedFiles,"openPinnedFile");
 try{
 for(let attempt=0;attempt<2;attempt++){
  const host=await open(directory,resolve("resources"),signal);
  const page=unwrapResource(await host.catalog.list(access,{scope:access.task_scope,kinds:[],query:"",lifecycle:"live",defaults_only:false,limit:64}));
  expect(page.items.length).toBeGreaterThan(0);
  for(const header of await host.inventory.headers()){const item={ref:header.metadata.ref,status:header.state.status};expect(item.status.validation.issues).toEqual([]);expect(item.status.requested_enabled).toBe(true);expect(item.status.effective_ref).toEqual(item.ref);expect(item.status.validation.state).toBe("passed");expect(item.status.projection.state).toBe(item.ref.kind==="knowledge"&&(unwrapResource(await host.knowledge.readRevision(access,item.ref))!.body.subtype==="document")?"ready":"not_required");}
  const ref=page.items.find(item=>item.ref.id==="brief.outcome")!.ref;
  const result=unwrapResource(await host.knowledge.search(access,ref,{query:"audience",limit:8}));
  expect(result.indexed).toBe(true);expect(result.items.length).toBeGreaterThan(0);expect(result.items[0]!.citation.resource_ref).toEqual(ref);
  expect(await host.readiness.read({...ref,digest:"f".repeat(64)})).toBeUndefined();
  expect(opened.mock.calls.filter(call=>call[1][0]==="fonts").length).toBe((attempt+1)*2);
 }
 }finally{opened.mockRestore();}
},240_000);
it("builtin readiness: missing font disables dependent styles without fake readiness",async({signal})=>{
 const directory=await root(),resources=join(directory,"resources");await cp(resolve("resources"),resources,{recursive:true});await unlink(join(resources,"fonts/noto-sans-sc-variable.woff2"));
 const host=await open(join(directory,"state"),await realpath(resources),signal);
 const page=unwrapResource(await host.catalog.list(access,{scope:access.task_scope,kinds:["style"],query:"",lifecycle:"live",defaults_only:false,limit:64}));
 const neutral=page.items.find(item=>item.ref.id==="onepix-neutral")!;
 expect(neutral.status.effective_ref).toBeNull();expect(neutral.status.validation.issues.length).toBeGreaterThan(0);
 await expect(host.readiness.assert(neutral.ref)).rejects.toThrow();
},180_000);
it("builtin readiness: altered package bytes are rejected",async({signal})=>{
 const directory=await root(),resources=join(directory,"resources");await cp(resolve("resources"),resources,{recursive:true});
 const {writeFile}=await import("node:fs/promises");await writeFile(join(resources,"compiled-skills/index.v2.json"),"{}");
 await expect(open(join(directory,"state"),await realpath(resources),signal)).rejects.toThrow();
},90_000);
it("builtin readiness: cancelled initialization never returns partial sources",async()=>{
 const signal=AbortSignal.abort(new Error("cancelled"));await expect(open(await root(),resolve("resources"),signal)).rejects.toThrow("cancelled");
});
