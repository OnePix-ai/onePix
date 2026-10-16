import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {FileStylePreviewCaseStore} from "../src/style-preview-case-store.js";
const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_case_first",timestamp:"2026-10-16T00:00:00Z"};
const ref={kind:"style" as const,id:"preset",scope:context.task_scope,revision:1,digest:"a".repeat(64)};
it("retains the first case owner and finite budget identity across retries and never writes primary availability",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-style-case-"));
 try{
  const store=new FileStylePreviewCaseStore(root),input={ref,components:[],sample:{schema_version:1 as const,id:"human-short" as const,aspect:"9:16" as const}};
  expect(await store.read(input)).toBeUndefined();
  const first=await store.admit(input,context);
  const reopened=await new FileStylePreviewCaseStore(root).admit(input,{...context,operation_id:"resource_operation_case_reopen",timestamp:"2026-10-17T00:00:00Z"});
  expect(reopened).toEqual(first);expect(first.context.operation_id).toBe(context.operation_id);
  const changed=await store.admit({...input,sample:{...input.sample,aspect:"16:9"}},{...context,operation_id:"resource_operation_case_landscape"});
  expect(changed.id).not.toBe(first.id);
  await store.pinTask(first,"task_case","c".repeat(64));
  await expect(store.complete(first,{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_case",digest:"b".repeat(64)},"c".repeat(64))).resolves.toBeDefined();
  expect((await store.read(input))?.manifest_ref?.digest).toBe("b".repeat(64));
  const {FileSystemResourceAvailabilityStore}=await import("../src/system-resource-availability-store.js");
  expect(await new FileSystemResourceAvailabilityStore(root).get({ref,policy_key:"d".repeat(64)})).toEqual({status:"ok",value:undefined});
 }finally{await rm(root,{recursive:true,force:true});}
});
