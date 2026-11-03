import {mkdtemp,rm,readFile,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {FileTaskSessionStore} from "@onepix/persistence";
import {NativeExecutionOwnership} from "../../../../packages/node-engine/src/execution-ownership.js";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import type {CreationRuntimeFailureDiagnostic} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-runtime-diagnostic.js";
import {createBoundedDevelopmentDiagnosticWriter} from "../../../../packages/node-engine/src/internal/utility/agent/planning-research-diagnostic.js";

const roots:string[]=[];
const taskId=`task_${"b".repeat(26)}`,sessionId=`task_session_${"a".repeat(26)}`;
const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Private fixture prompt"}};
afterEach(async()=>{vi.restoreAllMocks();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
async function fixture(recordFailure?: (record:CreationRuntimeFailureDiagnostic)=>void) {
 const root=await mkdtemp(join(tmpdir(),"direct-failure-diagnostic-"));roots.push(root);let kernelCalls=0;
 const entry=new DesktopCreationEntry({root,clock:{now:()=>new Date("2026-11-03T00:00:00Z")},metadata:new FileTaskSessionStore(root),
  ...(recordFailure?{recordFailure}:{}),
  workspaces:{load:async task_id=>({schema_version:1,task_id,display_title:"Original",output_policy:"global",created_at:"2026-11-03T00:00:00Z",updated_at:"2026-11-03T00:00:00Z"})},
  tasks:{loadMetadata:async()=>undefined,loadRun:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},
  snapshots:{retainForTasks:async()=>({activate:async()=>{},release:async()=>{}})},
  kernel:{cancel:async()=>{},startWithAcceptance:()=>{kernelCalls++;return {accepted:Promise.resolve(),completion:Promise.resolve()};}},
 });
 return {root,entry,kernelCalls:()=>kernelCalls};
}

it.each(["ownership","submission","cancellation_check","preparation","admission_read","workspace","binding","execution"] as const)("records the exact direct startup failure phase %s without dispatching the kernel",async phase=>{
 const records:CreationRuntimeFailureDiagnostic[]=[],original=Error("record_lease_expired"),f=await fixture(record=>records.push(record));
 if(phase==="ownership") {
  const owner=new NativeExecutionOwnership({onePixRoot:join(f.root,".onepix"),executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)});
  vi.spyOn(owner,"withSession").mockRejectedValue(original);f.entry.dependencies.ownership=owner;
 } else if(phase==="submission")vi.spyOn(f.entry.journal,"append").mockRejectedValue(original);
 else if(phase==="cancellation_check")vi.spyOn(f.entry.journal,"visit").mockResolvedValueOnce(undefined).mockRejectedValueOnce(original);
 else if(phase==="admission_read")vi.spyOn(f.entry.admissions,"get").mockRejectedValue(original);
 else if(phase==="workspace")vi.spyOn(f.entry.dependencies.workspaces,"load").mockRejectedValue(original);
 else if(phase==="binding")vi.spyOn(f.entry.dependencies.metadata,"get").mockRejectedValue(original);
 else if(phase==="execution") {vi.spyOn(f.entry,"bind").mockResolvedValue(sessionId);vi.spyOn(f.entry.sessions,"get").mockResolvedValueOnce(undefined).mockRejectedValueOnce(original);}
 await expect(f.entry.start(taskId,request,sessionId,phase==="preparation"?{prepare:async()=>{throw original;}}:{})).rejects.toBe(original);
 expect(f.kernelCalls()).toBe(0);
 expect(records).toEqual([{schema_version:1,task_session_id:sessionId,stage:"direct",direct:{task_id:taskId,phase},kind:"guard",guard:"record_lease_expired"}]);
});

it.each(["absent","throwing"] as const)("preserves the original direct error with an %s observer",async mode=>{
 const original=Error("private failure");let reads=0;
 Object.defineProperty(original,"message",{get(){reads++;throw Error("private getter");}});
 const f=await fixture(mode==="throwing"?()=>{throw Error("observer failed");}:undefined);
 vi.spyOn(f.entry.dependencies.workspaces,"load").mockRejectedValue(original);
 await expect(f.entry.start(taskId,request,sessionId)).rejects.toBe(original);
 expect(f.kernelCalls()).toBe(0);if(mode==="absent")expect(reads).toBe(0);
});

it("preserves the direct failure when the observer property accessor throws",async()=>{
 const f=await fixture(),original=Error("creation_workspace_missing");let reads=0;
 Object.defineProperty(f.entry.dependencies,"recordFailure",{get(){reads++;throw Error("observer accessor failure");}});
 vi.spyOn(f.entry.dependencies.workspaces,"load").mockRejectedValue(original);
 await expect(f.entry.start(taskId,request,sessionId)).rejects.toBe(original);
 expect(reads).toBe(1);expect(f.kernelCalls()).toBe(0);
});

it("writes finite direct failure facts through the existing private bounded development writer",async()=>{
 const f=await fixture(),path=join(f.root,"creation-runtime-failures.jsonl");
 f.entry.dependencies.recordFailure=createBoundedDevelopmentDiagnosticWriter<CreationRuntimeFailureDiagnostic>(path);
 vi.spyOn(f.entry.dependencies.workspaces,"load").mockRejectedValue(Error("creation_workspace_missing"));
 await expect(f.entry.start(taskId,request,sessionId)).rejects.toThrow("creation_workspace_missing");
 expect(JSON.parse((await readFile(path,"utf8")).trim())).toEqual({schema_version:1,task_session_id:sessionId,stage:"direct",direct:{task_id:taskId,phase:"workspace"},kind:"guard",guard:"creation_workspace_missing"});
 expect((await stat(path)).mode&0o777).toBe(0o600);expect(f.kernelCalls()).toBe(0);
});
