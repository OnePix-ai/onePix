import {expect,it,vi} from "vitest";
import {AgentCommandRegistry,type AgentCommandExecutionContext} from "@onepix/agent-execution";
import {computeCommand} from "../src/internal/utility/task-session/creation-compute.js";

it("requires a bound compute proposal, refuses paths and never reruns interrupted programs",async()=>{
 const program={language:"javascript",code:"print(60*24)"};
 const command={id:"creation.compute",version:"1.0.0" as const};
 const revalidate=vi.fn(async()=>{});
 const resolve=vi.fn(async()=>({request:{command,input:program},revalidate}));
 const run=vi.fn(async()=>({stdout:"1440",stderr:"",exit_code:0,timed_out:false,truncated:false}));
 const tool=computeCommand({resolve} as never,run);
 const registry=new AgentCommandRegistry([tool]);
 expect(registry.creationDescriptors([command])[0]?.side_effect).toBe("compute");
 expect(()=>registry.validateInput(command,{...program,cwd:"/"})).toThrow();
 const ctx={signal:new AbortController().signal} as AgentCommandExecutionContext;
 expect(await tool.execute({},ctx)).toMatchObject({stdout:"1440"});
 expect(revalidate).toHaveBeenCalledTimes(2);
 expect(await tool.lookup?.({},ctx)).toMatchObject({status:"failed"});
 expect(run).toHaveBeenCalledOnce();
});

it("describes both new tool classes to desktop and CLI callers when inline schemas are deferred",async()=>{
 const {createCreationContextCommandDefinitions}=await import("@onepix/agent-execution");
 const tool=computeCommand({} as never);
 const reviewer={...tool,id:"creation.review.delegate",sideEffect:"auxiliary" as const};
 const registry=new AgentCommandRegistry([tool,reviewer]);
 const {0:describe}=createCreationContextCommandDefinitions({task_session_id:"task",journal:{} as never,registry:()=>registry,verify:async()=>{}});
 const allowed_commands=registry.snapshot().map(({id,version})=>({id,version}));
 for(const command of allowed_commands){
   const value=await describe!.execute({tool:command},{task:{allowed_commands},signal:new AbortController().signal} as AgentCommandExecutionContext);
   expect(describe!.outputSchema.safeParse(value).success).toBe(true);
 }
});
