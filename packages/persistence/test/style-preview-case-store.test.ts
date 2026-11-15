import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {recordFileName,writeAgentRecord} from "../src/agent-record-file.js";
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

it.each(["pinned", "completed"] as const)("starts a new preview case while preserving an older %s cache record",async state=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-style-case-"));
 try{
  const namespace="style-preview-operations-v1";
  const input={ref,components:[],sample:{schema_version:1 as const,id:"human-short" as const,aspect:"9:16" as const}};
  // This identity was produced for this input before timed cues changed scene evidence.
  const oldId="42abd15ef9962b5d2167db44671becbd33ebc2dcaa04940ea91afa5c2810a352";
  const oldKey=`case-cache:${oldId}`;
  const task={id:"task_case",directory_digest:"c".repeat(64)};
  const manifest_ref={schema_version:1,id:`res_${"a".repeat(26)}`,task_id:task.id,digest:"b".repeat(64)};
  await writeAgentRecord(root,namespace,oldKey,{schema_version:1,id:oldId,input,context,task,...(state==="completed"?{manifest_ref}:{})});
  const oldPath=join(root,namespace,recordFileName(oldKey));
  const oldBytes=await readFile(oldPath);

  const store=new FileStylePreviewCaseStore(root);
  const nextContext={...context,operation_id:"resource_operation_case_current"};
  await expect(store.read(input)).resolves.toBeUndefined();
  const current=await store.admit(input,nextContext);
  expect(current.id).not.toBe(oldId);
  expect(current.context).toEqual(nextContext);
  expect(current.task).toBeUndefined();
  expect(current.manifest_ref).toBeUndefined();
  await expect(store.read(input)).resolves.toEqual(current);
  await expect(readFile(oldPath)).resolves.toEqual(oldBytes);
 }finally{await rm(root,{recursive:true,force:true});}
});
