import {createHash} from "node:crypto";
import {mkdtemp,rm,readdir,link,lstat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {FileResourceManagementStore} from "@onepix/persistence";
import {z} from "zod";
import {ResourceOwnerError} from "@onepix/application";
import {wrapCreatorMutationOperation} from "../../../../packages/node-engine/src/internal/utility/resources/creator-mutation-admission.js";
const roots:string[]=[];afterEach(async()=>{vi.restoreAllMocks();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const scope={kind:"project" as const,project_id:`project_${"b".repeat(26)}`},identity=(id:string)=>({kind:"skill",id,scope});
async function setup(message="rename skill A to B"){
 const root=await mkdtemp(join(tmpdir(),"mutation-admission-"));roots.push(root);
 const execution={task_session_id:"task",access:{actor:"agent",task_scope:scope,allow_global:true},management_evidence:{task_session_id:"task",event_id:"event",sequence:1,message,digest:createHash("sha256").update(message).digest("hex"),scope},action:{timestamp:"2026-10-23T00:00:00Z"},phase:"execute",revalidate:async()=>{}} as any;
 let name="A",reads=0,mutations=0;const keys:string[]=[];
 const operation={id:"resources.skill.mutate",description:"test",effect:"mutation" as const,inputSchema:z.any(),outputSchema:z.any(),execute:async(input:any,context:any)=>{mutations++;keys.push(context.mutation.operation_id);name=input.fields?.name??name;return{status:"ok",value:{receipt:{operation_id:context.mutation.operation_id}}};},lookup:async()=>{throw Error("Owner lookup must not run");}};
 const options={root,current:()=>({execution,signal:new AbortController().signal}),resolveTarget:async()=>{reads++;return{name,ambiguous:false};}};
 return {root,execution,operation,options,wrapped:wrapCreatorMutationOperation(options,operation),context:{access:execution.access},keys,reads:()=>reads,mutations:()=>mutations,rename:(next:string)=>{name=next;}};
}
const update=(id="skill.a")=>({schema_version:1,action:"update",identity:identity(id),fields:{name:"B"},body:{},expected_revision:0,reason:"original"});
it("replays a named rename from its original admission before reading mutable names",async()=>{
 const f=await setup(),first=await f.wrapped.execute(update(),f.context);f.rename("Later unrelated name");
 expect(await f.wrapped.lookup!(update(),f.context)).toEqual(first);
 expect(await f.wrapped.execute(update(),f.context)).toEqual(first);expect(f.reads()).toBe(1);expect(f.mutations()).toBe(1);
 await expect(f.wrapped.execute({...update(),body:{changed:true}},f.context)).rejects.toThrow(/conflict/);
});
it("uses distinct target-specific owner slots within one original edit request",async()=>{
 const f=await setup("edit skill A and edit skill B");await f.wrapped.execute(update(),f.context);f.rename("B");await f.wrapped.execute(update("skill.b"),f.context);
 expect(new Set(f.keys).size).toBe(2);
});
it("reports a proven authority denial without owner effects and preserves unknown exceptions after effects",async()=>{
 const f=await setup("make a video");expect(await f.wrapped.execute(update(),f.context)).toMatchObject({status:"error",error:{code:"scope_denied"}});expect(f.mutations()).toBe(0);expect(await readdir(f.root)).toEqual([]);
 const g=await setup(),wrapped=wrapCreatorMutationOperation(g.options,{...g.operation,execute:async()=>{throw Error("effect may have committed");}});
 await expect(wrapped.execute(update(),g.context)).rejects.toThrow("effect may have committed");
});
it("raw mutation lookup never repairs original receipt links or reads mutable owners",async()=>{
 const f=await setup();await f.wrapped.execute(update(),f.context);
 const directory=join(f.root,"resource-management-v1"),names=await readdir(directory);
 for(const name of names)await link(join(directory,name),join(directory,`.${name}.create-00.tmp`));
 const before=await readdir(directory);await f.wrapped.lookup!(update(),f.context).catch(()=>undefined);
 expect(await readdir(directory)).toEqual(before);expect(f.reads()).toBe(1);for(const name of names)expect((await lstat(join(directory,name))).nlink).toBe(2);
});
it("does not freeze a pending owner settlement as a permanent completed result",async()=>{
 const f=await setup();let attempts=0;
 const wrapped=wrapCreatorMutationOperation(f.options,{...f.operation,lookup:async()=>undefined,execute:async()=>({status:"ok",value:{settlement:++attempts===1?"pending":"settled"}})});
 expect(await wrapped.execute(update(),f.context)).toMatchObject({value:{settlement:"pending"}});
 expect(await wrapped.lookup!(update(),f.context)).toBeUndefined();
 expect(await wrapped.execute(update(),f.context)).toMatchObject({value:{settlement:"settled"}});expect(attempts).toBe(2);
});

it("observes an exact committed owner receipt when management completion was interrupted, without publishing or executing",async()=>{
 const f=await setup();let committed:unknown,ownerContext:any,lookups=0;
 const operation={...f.operation,execute:async(input:any,context:any)=>{ownerContext=context;committed=await f.operation.execute(input,context);return committed;},lookup:async(input:any,context:any)=>{lookups++;expect(input).toEqual(update());expect(context).toEqual(ownerContext);return committed;}};
 const complete=vi.spyOn(FileResourceManagementStore.prototype,"complete").mockRejectedValueOnce(Error("Management acknowledgment lost"));
 await expect(wrapCreatorMutationOperation(f.options,operation).execute(update(),f.context)).rejects.toThrow("Management acknowledgment lost");complete.mockRestore();
 const names=await readdir(f.root,{recursive:true});f.execution.action.timestamp="2026-10-24T00:00:00Z";
 const restored=wrapCreatorMutationOperation(f.options,{...operation,execute:async()=>{throw Error("No owner replay");}});
 expect(await restored.lookup!(update(),f.context)).toEqual(committed);expect(lookups).toBe(1);expect(f.mutations()).toBe(1);expect(f.reads()).toBe(1);
 expect(await readdir(f.root,{recursive:true})).toEqual(names);
 await expect(restored.lookup!({...update(),body:{changed:true}},f.context)).rejects.toThrow("resource_management_original_conflict");expect(lookups).toBe(1);
 f.execution.revalidate=async()=>{throw Error("Original authority revoked");};
 await expect(restored.lookup!(update(),f.context)).rejects.toThrow("Original authority revoked");expect(lookups).toBe(1);
});

it("reports a typed target read-scope denial before original mutation admission",async()=>{
 const f=await setup(),wrapped=wrapCreatorMutationOperation({...f.options,resolveTarget:async()=>{throw new ResourceOwnerError("scope_denied","private path must not escape");}},f.operation);
 expect(await wrapped.execute(update(),f.context)).toMatchObject({status:"error",error:{code:"scope_denied",message:"creation_management_target_access_denied"}});expect(f.mutations()).toBe(0);expect(await readdir(f.root)).toEqual([]);
});
it("passes exact clone source scope to authority and persists it for replay",async()=>{
 const f=await setup("copy global skill ID skill.a to this project");
 const input={schema_version:1,action:"clone",identity:identity("skill.copy"),source:{...identity("skill.a"),revision:0,digest:"a".repeat(64)},reason:"original"};
 expect(await f.wrapped.execute(input,f.context)).toMatchObject({status:"error",error:{code:"scope_denied"}});
 expect(f.mutations()).toBe(0);expect(await readdir(f.root)).toEqual([]);
 const globalInput={...input,source:{...input.source,scope:{kind:"global"}}};
 const first=await f.wrapped.execute(globalInput,f.context);expect(first).toMatchObject({status:"ok"});
 expect(await f.wrapped.execute(globalInput,f.context)).toEqual(first);expect(f.mutations()).toBe(1);
});

it("retains a finite original owner failure through restart without repeating a mutation",async()=>{
 const f=await setup(),failure={status:"error",error:{code:"dependency_conflict",message:"Still referenced",conflicts:[identity("other")],default_conflicts:[]}};let attempts=0;
 const wrapped=wrapCreatorMutationOperation(f.options,{...f.operation,execute:async()=>{attempts++;return failure;}});
 expect(await wrapped.execute(update(),f.context)).toEqual(failure);
 const restored=wrapCreatorMutationOperation(f.options,{...f.operation,execute:async()=>{throw Error("No replay after known failure");}});
 expect(await restored.lookup!(update(),f.context)).toEqual(failure);expect(await restored.execute(update(),f.context)).toEqual(failure);expect(attempts).toBe(1);
});

it("preserves an uncertain owner diagnostic without sealing it as a completed management result",async()=>{
 const f=await setup(),failure={status:"error",error:{code:"recovery_required",message:"Pending validation cannot read its original attachment",conflicts:[],default_conflicts:[]}};let op="",attempts=0;
 const operation={...f.operation,execute:async(_input:any,context:any)=>{attempts++;op=context.mutation.operation_id;return failure;},lookup:async()=>undefined};
 const wrapped=wrapCreatorMutationOperation(f.options,operation);
 expect(await wrapped.execute(update(),f.context)).toEqual(failure);
 expect(await new FileResourceManagementStore(f.root).result(op,f.operation.outputSchema,true)).toBeUndefined();
 const before=await readdir(f.root,{recursive:true});
 expect(await wrapCreatorMutationOperation(f.options,operation).lookup!(update(),f.context)).toBeUndefined();
 expect(attempts).toBe(1);expect(await readdir(f.root,{recursive:true})).toEqual(before);
});
