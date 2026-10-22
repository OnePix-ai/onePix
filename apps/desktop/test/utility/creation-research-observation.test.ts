import { expect, it, vi } from "vitest";
import { preflightSafeJsonValue } from "@onepix/agent-contracts";
import { createCreatorResearchCommands } from "../../src/utility/task-session/creation-research-commands.js";
import type { CreationResourceExecutionBinding } from "../../src/utility/task-session/creation-runner-factory.js";

const safe = (value: unknown) => preflightSafeJsonValue(value, { maxSerializedBytes:256*1024,maxStringBytes:256*1024,maxDepth:64,maxNodes:65536,maxObjectKeys:2048,maxArrayItems:4096 });
it.each(["dispatch", "lookup"] as const)("projects sensitive web evidence safely during %s without losing the original outcome", async phase => {
 const output={schema_version:1,page_digest:"a".repeat(64),results:[{title:"A useful tutorial",canonical_url:"https://example.org/tutorial",snippet:"Reference https://example.org/watch?token=synthetic-not-a-real-secret"},{title:"Other evidence",snippet:"Keep this source text"}],password:"synthetic-not-a-real-secret"};
 const original=structuredClone(output), revalidate=vi.fn(async()=>{}),bridge=vi.fn(async(_request:unknown,_phase:"dispatch"|"lookup",_signal:AbortSignal)=>({status:"succeeded" as const,output}));
 const binding={resolve:async()=>({task_session_id:`task_session_${"a".repeat(26)}`,action:{event_id:"action_1"},request:{input:{schema_version:1,query:"tutorial"}},revalidate})} as unknown as CreationResourceExecutionBinding;
 const command=createCreatorResearchCommands(binding,{creator:bridge}).find(command=>command.id==="web.search")!;
 const context={signal:new AbortController().signal} as Parameters<typeof command.execute>[1];
 const observed=phase==="lookup"?await command.lookup!({},context):await command.reconcile!({},context);
 expect(observed).toMatchObject({status:"succeeded",output:{page_digest:output.page_digest,results:[{title:"A useful tutorial",canonical_url:"https://example.org/tutorial",snippet:"[redacted]"},{title:"Other evidence",snippet:"Keep this source text"}]}});
 expect(safe(observed).ok).toBe(true);expect(JSON.stringify(observed)).not.toContain("synthetic-not-a-real-secret");
 expect(output).toEqual(original);expect(bridge).toHaveBeenCalledTimes(1);expect(bridge.mock.calls[0]?.[1]).toBe(phase);
 expect(revalidate).toHaveBeenCalledTimes(phase==="dispatch"?1:0);
});
it("keeps genuine receipt bounds instead of truncating oversized tool results", async()=>{
 const binding={resolve:async()=>({task_session_id:`task_session_${"a".repeat(26)}`,action:{event_id:"action_1"},request:{input:{schema_version:1,query:"tutorial"}},revalidate:async()=>{}})} as unknown as CreationResourceExecutionBinding;
 const command=createCreatorResearchCommands(binding,{creator:async()=>({status:"succeeded",output:{text:"x".repeat(256*1024+1)}})}).find(command=>command.id==="web.search")!;
 const rejected=await command.reconcile!({}, {signal:new AbortController().signal} as Parameters<typeof command.execute>[1]).then(()=>false,()=>true);
 expect(rejected).toBe(true);
});
