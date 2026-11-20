import { expect, it } from "vitest";
import { AgentCommandRegistry } from "../src/command-registry.js";
import { createHostWorkspaceCommandDefinitions } from "../src/host-workspace-commands.js";

it("registers keyed real-host writes with durable lookup without exact allocated file paths", async () => {
  let effects = 0;
  const receipt = { schema_version: 1, operation_id: "a".repeat(64), binding_sha256: "b".repeat(64), status: "committed", sha256: "c".repeat(64), byte_count: 5 };
  const definitions = createHostWorkspaceCommandDefinitions({ execute: async () => { effects++; return receipt; }, lookup: async () => receipt });
  const registry = new AgentCommandRegistry(definitions);
  const write = definitions.find(item => item.id === "workspace.write")!;
  expect(registry.snapshot().find(item => item.id === "workspace.write")).toMatchObject({ idempotency: "keyed", side_effect: "local-write", has_read_only_lookup: true });
  const context = { signal: new AbortController().signal, task: { id: `agtask_${"a".repeat(32)}`, allocated_write_paths: [], allowed_commands: [{ id: "workspace.write", version: "1.0.0" as const }], depends_on: [], goal: "write", max_retries: 0, max_turns: 1, required_artifact_kinds: [], skill: { id: "script-to-video", version: "1.0.0" as const }, worker_role: "script-to-video-worker" }, autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: true, max_parallel_workers: 1 }, approval: { approval_id: "original", bundle_digest: "a".repeat(64), approved_commands: [{ id: "workspace.write", version: "1.0.0" as const }], budget: { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 1000, max_tool_calls: 2 } } };
  const input = { schema_version: 1, root_id: "root_global", operation: "write", path: "onepix-output/task_abc/new.txt", expected_sha256: null, text: "hello" };
  const request = registry.authorize({ schema_version: 1, command_id: `cmd_${"b".repeat(32)}`, task_id: context.task.id, command: { id: "workspace.write", version: "1.0.0" }, input, idempotency_key: "d".repeat(64) }, context);
  expect(await write.execute(input, { ...context, request })).toEqual(receipt);
  expect(await write.lookup!(input, { ...context, request })).toEqual({ status: "succeeded", output: receipt });
  expect(effects).toBe(1);
});

it.each([['committed','succeeded'],['denied','failed'],['conflict','failed'],['retained','unknown'],['missing','unknown']] as const)("reports a %s workspace receipt as %s for fresh actions and original lookup",async(status,expected)=>{
 const receipt={schema_version:1 as const,operation_id:"a".repeat(64),binding_sha256:"b".repeat(64),status,sha256:null,byte_count:0};
 const registry=new AgentCommandRegistry(createHostWorkspaceCommandDefinitions({execute:async()=>receipt,lookup:async()=>receipt}));
 const tool={id:"workspace.write",version:"1.0.0" as const},context={signal:new AbortController().signal,task:{id:`agtask_${"a".repeat(32)}`,allocated_write_paths:[],allowed_commands:[tool],depends_on:[],goal:"write",max_retries:0,max_turns:1,required_artifact_kinds:[],skill:{id:"script-to-video",version:"1.0.0" as const},worker_role:"creator"},autonomy:{allow_safe_local_reads:true,allow_safe_local_writes:true,max_parallel_workers:1},approval:{approval_id:"original",bundle_digest:"a".repeat(64),approved_commands:[tool],budget:{max_approval_points:0,max_cost_microunits:0,max_time_ms:1000,max_tool_calls:2}}};
 const request={schema_version:1 as const,command_id:`cmd_${"b".repeat(32)}`,task_id:context.task.id,command:tool,input:{schema_version:1,operation:"write",root_id:"root_global",path:"onepix-output/task_abc/a.txt",expected_sha256:null,text:"hello"},idempotency_key:"c".repeat(64)};
 expect(await registry.executeCreation(request,context,false)).toEqual({status:expected,output:receipt});
 expect(await registry.lookupCreation(request,context)).toEqual({status:expected,output:receipt});
});

it("reconciles the original retained import through its host owner and keeps the lookup observation-only",async()=>{
 const base={schema_version:1,operation_id:"a".repeat(64),binding_sha256:"b".repeat(64),sha256:null,byte_count:0};
 let resumes=0;const commands=createHostWorkspaceCommandDefinitions({execute:async()=>{throw Error("fresh operation forbidden");},lookup:async()=>({...base,status:"retained"}),reconcileImport:async()=>{resumes++;return{...base,status:"committed",sha256:"c".repeat(64),byte_count:42};}});
 const tool=commands.find(tool=>tool.id==="workspace.import")!,input={schema_version:1,root_id:"root_global",operation:"import",path:"clip.mp4",expected_sha256:"c".repeat(64)};
 expect((await tool.lookup!(input,{} as never))?.status).toBe("unknown");expect(resumes).toBe(0);
 expect((await tool.reconcile!(input,{} as never)).status).toBe("succeeded");expect(resumes).toBe(1);
});
