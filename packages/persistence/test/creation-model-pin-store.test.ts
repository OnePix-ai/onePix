import { mkdtemp, realpath, rm, writeFile, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { FileCreationModelPinStore } from "../src/creation-model-pin-store.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, {recursive:true,force:true}))); });
// Structural test model only; production injects the actual verified runtime identity schema.
const modelSchema=z.object({selection:z.string().min(1),snapshot:z.object({revision:z.number().int()}).strict()}).strict();
const binding={task_session_id:`task_session_${"a".repeat(26)}`,continuation_id:"continue_original",original_owner_digest:"b".repeat(64)};
const pin=()=>({schema_version:1 as const,...binding,created_at:"2026-09-10T00:00:00Z",model:{selection:"original",snapshot:{revision:1}}});
async function fixture(){const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-model-pin-")));roots.push(root);return {root,store:new FileCreationModelPinStore({root,modelSchema})};}

it("persists original model across reconstruction and rejects retargeting without changing the pin",async()=>{
 const f=await fixture(),original=pin(); expect(await f.store.get(binding)).toBeUndefined();
 expect(await f.store.save(original)).toEqual(original);
 const restarted=new FileCreationModelPinStore({root:f.root,modelSchema});
 expect(await restarted.get(binding)).toEqual(original);expect(await restarted.save(original)).toEqual(original);
 for(const change of [{model:{selection:"replacement",snapshot:{revision:2}}},{original_owner_digest:"c".repeat(64)},{created_at:"2026-09-11T00:00:00Z"}]) await expect(restarted.save({...original,...change})).rejects.toThrow(/conflict/);
 await expect(restarted.get({...binding,original_owner_digest:"c".repeat(64)})).rejects.toThrow(/owner/);
 expect(await restarted.get(binding)).toEqual(original);
});
it("isolates sessions and continuations and serializes competing first pins",async()=>{
 const f=await fixture(),second=new FileCreationModelPinStore({root:f.root,modelSchema});
 const outcomes=await Promise.allSettled([f.store.save(pin()),second.save({...pin(),model:{selection:"other",snapshot:{revision:2}}})]);
 expect(outcomes.filter(result=>result.status==="fulfilled")).toHaveLength(1);
 expect(outcomes.filter(result=>result.status==="rejected")).toHaveLength(1);
 const original=await f.store.get(binding);expect(original).toEqual((outcomes.find(result=>result.status==="fulfilled") as PromiseFulfilledResult<unknown>).value);
 const another={...pin(),continuation_id:"continue_next"};await f.store.save(another);expect(await f.store.get({...binding,continuation_id:another.continuation_id})).toEqual(another);
 expect(await f.store.get({...binding,task_session_id:`task_session_${"d".repeat(26)}`})).toBeUndefined();
});
it("detaches caller data before persistence awaits and rejects accessors and oversized models",async()=>{
 const f=await fixture(),raw=pin(),saving=f.store.save(raw);raw.model.snapshot.revision=999;raw.model.selection="mutated";
 expect((await saving).model).toEqual(pin().model);
 let reads=0;const unsafe={...pin(),continuation_id:"unsafe",get model(){reads++;return pin().model;}};
 await expect(f.store.save(unsafe)).rejects.toThrow();expect(reads).toBe(0);
 await expect(f.store.save({...pin(),continuation_id:"oversized",model:{selection:"x".repeat(600_000),snapshot:{revision:1}}})).rejects.toThrow();
 expect(await f.store.get({...binding,continuation_id:"oversized"})).toBeUndefined();
});

it("preserves quarantined original evidence and refuses replacement pins after restart",async()=>{
 const f=await fixture();await f.store.save(pin());
 const directory=join(f.root,"creation-model-pins-v1");
 const name=(await readdir(directory)).find(name=>name.endsWith(".json"))!;
 await writeFile(join(directory,name),"{broken original");
 await expect(f.store.get(binding)).rejects.toThrow(/quarantined/);
 const restarted=new FileCreationModelPinStore({root:f.root,modelSchema});
 await expect(restarted.get(binding)).rejects.toThrow(/quarantined/);
 await expect(restarted.save(pin())).rejects.toThrow(/quarantined/);
 await expect(restarted.save({...pin(),model:{selection:"replacement",snapshot:{revision:2}}})).rejects.toThrow(/quarantined/);
 const files=await readdir(directory);expect(files.some(file=>file===name)).toBe(false);
 const bad=files.find(file=>file.startsWith(name+".")&&file.endsWith(".bad"))!;
 expect(await readFile(join(directory,bad),"utf8")).toBe("{broken original");
 await expect(restarted.save({...pin(),continuation_id:"unrelated"})).resolves.toMatchObject({continuation_id:"unrelated"});
});
