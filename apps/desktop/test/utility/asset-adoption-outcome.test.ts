import {afterEach,expect,it} from "vitest";
import {mkdtemp,rm,writeFile,readFile,readdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {AssetAdoptionService,assetAdoptionAdmissionSchema} from "@onepix/application";
import {resourceRefSchema} from "@onepix/domain";
import {FileAssetAdoptionStore} from "@onepix/persistence";
import {assetAdoptionFixture,assetFixtureHash} from "../../../../packages/application/test/asset-adoption-fixture.js";
import {recordFileName} from "../../../../packages/persistence/src/agent-record-file.js";

const roots:string[]=[];afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),"onepix-adoption-outcome-"));roots.push(root);
 const f=assetAdoptionFixture(),store=new FileAssetAdoptionStore(root),signal=new AbortController().signal;
 const admission=assetAdoptionAdmissionSchema.parse({schema_version:1,request:f.request,request_digest:assetFixtureHash(f.request),source_authorization_digest:"e".repeat(64),target_admission_digest:"f".repeat(64),source_root:f.publication.root_binding});
 let writes=0,opens=0,allowed=true,failWrite=false;let sourceError:Error|undefined;
 const service=()=>new AssetAdoptionService({store,authority:{admit:async()=>{if(!allowed)throw Error("asset_source_scope_denied");return admission;},revalidate:async()=>{if(!allowed)throw Error("asset_source_scope_denied");}},source:{open:async()=>{opens++;if(sourceError)throw sourceError;return f;},read:async(_a,entry)=>f.bytes[entry.id as keyof typeof f.bytes]},target:{write:async(_a,entry)=>{writes++;if(failWrite)throw Error("reply lost after writing target");return resourceRefSchema.parse({schema_version:1 as const,task_id:f.request.target_task_id,id:`res_${"r".repeat(26)}`,digest:entry.digest});},verify:async()=>{}}});
 return{...f,root,store,signal,admission,service,counts:()=>({writes,opens}),source:(error?:Error)=>{sourceError=error;},deny:()=>{allowed=false;},loseWrite:()=>{failWrite=true;}};
}
it.each(["asset_root_unbound","asset_package_changed","asset_entry_link_missing","ENOENT"])("durably settles %s before reservation and preserves it after restart",async reason=>{
 const f=await fixture();f.source(reason==="ENOENT"?Object.assign(Error("source missing"),{code:reason}):Error(reason));
 await expect(f.service().adopt(f.request,f.signal)).rejects.toThrow();
 const state=await new FileAssetAdoptionStore(f.root).load(f.request.id);
 expect(state).toMatchObject({entries:[],rejection:{applied:false,phase:"preflight",retryable:true}});
 expect(f.counts().writes).toBe(0);
 f.source();await expect(f.service().adopt(f.request,f.signal)).rejects.toThrow();
 expect(f.counts()).toEqual({writes:0,opens:1});
});
it("reconciles an original pre-reservation failure without ever starting target writes",async()=>{
 const f=await fixture();f.source(Error("asset_root_unbound"));
 expect(await f.service().preflight(f.request,f.signal)).toMatchObject({code:"asset_source_unavailable",applied:false});
 f.source();expect(await f.service().preflight(f.request,f.signal)).toMatchObject({code:"asset_source_unavailable"});
 expect(f.counts()).toEqual({writes:0,opens:1});
});
it("does not turn partial or unreadable originals into unapplied failures",async()=>{
 const partial=await fixture();await partial.store.reserve(partial.admission);partial.source(Error("asset_root_unbound"));
 await expect(partial.service().adopt(partial.request,partial.signal)).rejects.toThrow();
 expect((await partial.store.load(partial.request.id))?.rejection).toBeUndefined();
 expect(await partial.service().preflight(partial.request,partial.signal)).toBeUndefined();
 const corrupt=await fixture();await corrupt.store.reserve(corrupt.admission);
 await writeFile(join(corrupt.root,"asset-adoptions-v1",recordFileName(corrupt.request.id)),"corrupt");
 await expect(corrupt.service().preflight(corrupt.request,corrupt.signal)).rejects.toThrow();
 expect(corrupt.counts()).toEqual({writes:0,opens:0});
});
it("keeps a post-reservation lost target reply uncertain rather than recording a false rejection",async()=>{
 const f=await fixture();f.loseWrite();await expect(f.service().adopt(f.request,f.signal)).rejects.toThrow("reply lost");
 expect((await f.store.load(f.request.id))?.rejection).toBeUndefined();
 expect(await f.service().preflight(f.request,f.signal)).toBeUndefined();expect(f.counts().writes).toBe(1);
});
it("does not settle cancellation or revoked authority as a retryable asset problem",async()=>{
 const f=await fixture();f.source(Error("asset_root_unbound"));f.deny();await expect(f.service().preflight(f.request,f.signal)).rejects.toThrow("scope_denied");expect(await f.store.load(f.request.id)).toBeUndefined();
 const cancel=await fixture(),controller=new AbortController();controller.abort();await expect(cancel.service().preflight(cancel.request,controller.signal)).rejects.toThrow();expect(await cancel.store.load(cancel.request.id)).toBeUndefined();expect(cancel.counts().writes).toBe(0);
});
it("cannot overwrite an existing reservation with a concurrent preflight failure",async()=>{
 const f=await fixture();await f.store.reserve(f.admission);
 await expect(f.store.reject(f.admission,{code:"asset_source_unavailable",message:"Choose an available asset",retryable:true,applied:false,phase:"preflight"})).rejects.toThrow();
 expect((await f.store.load(f.request.id))?.rejection).toBeUndefined();
});
it("original receipt reads never create namespaces or quarantine corrupt evidence",async()=>{
 const f=await fixture();expect(await f.store.load(f.request.id)).toBeUndefined();expect(await readdir(f.root)).toEqual([]);
 await f.store.reserve(f.admission);
 const directory=join(f.root,"asset-adoptions-v1"),file=join(directory,recordFileName(f.request.id));await writeFile(file,"corrupt");const before=await readdir(directory);
 await expect(new FileAssetAdoptionStore(f.root).load(f.request.id)).rejects.toThrow();
 expect(await readFile(file,"utf8")).toBe("corrupt");expect(await readdir(directory)).toEqual(before);
});
