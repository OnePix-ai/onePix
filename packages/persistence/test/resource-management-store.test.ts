import {mkdtemp,rm,readdir,link,lstat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {FileResourceManagementStore} from "../src/resource-management-store.js";
import {recordFileName} from "../src/agent-record-file.js";
it("pure receipt lookup never repairs an interrupted create-only link",async()=>{
 const root=await mkdtemp(join(tmpdir(),"management-lookup-"));
 try {
  const store=new FileResourceManagementStore(root),operation="resource_operation_original";
  await store.admit({schema_version:1,operation_id:operation,task_session_id:"task",event_id:"event",event_digest:"a".repeat(64),scope:{kind:"global"},input_digest:"b".repeat(64),timestamp:"2026-10-23T00:00:00Z",input:{kind:"knowledge"},sources:[]},async()=>{});
  const directory=join(root,"resource-management-v1"),name=recordFileName(operation),temporary=`.${name}.create-00.tmp`;
  await link(join(directory,name),join(directory,temporary));
  const before=await readdir(directory);
  await store.get(operation,true).catch(()=>undefined);
  expect(await readdir(directory)).toEqual(before);
  expect((await lstat(join(directory,name))).nlink).toBe(2);
 }finally{await rm(root,{recursive:true,force:true});}
});
