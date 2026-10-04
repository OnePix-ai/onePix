import { mkdir, readdir, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect,it } from "vitest";
import { FsArtifactStore } from "../src/artifact-store.js";

it("rechecks a held owner grant at physical publication and retains pending bytes for original recovery",async()=>{
 const root=resolve(".superpowers/sdd/2026-09-07-creation-resource-integration/asset-understanding/artifact-fixtures",randomUUID());await mkdir(root,{recursive:true});
 const store=new FsArtifactStore(root,{now:()=>new Date("2026-10-01T00:00:00Z")});
 let held=false,revoked=false,release:()=>void=()=>{};
 const boundary=new Promise<void>(r=>{release=r;});let reached:()=>void=()=>{};const waiting=new Promise<void>(r=>{reached=r;});
 const task="task_original",path="adopted/source.png",bytes=new Uint8Array([1,2,3]);
 const admit=async()=>{const names=await readdir(join(root,task,"adopted")).catch(()=>[]);if(names.some(name=>name.endsWith(".tmp"))){held=true;reached();await boundary;if(revoked)throw Error("original_grant_revoked");}};
 const original=store.put({task_id:task,path,kind:"image",bytes,admit}).then(value=>({value}),error=>({error}));
 try{
  await Promise.race([waiting,original]);expect(held,"The owner must be called after staging bytes, before the physical link").toBe(true);
  revoked=true;release();const outcome=await original;expect("error" in outcome).toBe(true);
  expect(await store.list(task)).toEqual([]);
  expect(JSON.parse(await readFile(join(root,task,"artifact-pending.json"),"utf8"))).toHaveProperty("artifact.sha256");
  expect((await readdir(join(root,task,"adopted"))).some(name=>name.endsWith(".tmp"))).toBe(true);
  expect(await readFile(join(root,task,path)).then(()=>true,()=>false)).toBe(false);
 }finally{release();await original;}
});
