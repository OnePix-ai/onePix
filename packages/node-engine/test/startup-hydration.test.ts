import {expect,it} from "vitest";
import {createUtilityRuntime,type UtilityRuntimeOptions} from "../src/internal/utility/runtime.js";
it("boots and closes without global interruption, media cleanup, history reconciliation or batch restart",async()=>{
 const calls:string[]=[],events:unknown[]=[];
 const runtime=createUtilityRuntime({onMessage:()=>()=>{},postMessage:event=>events.push(event)}, {now:()=>new Date()}, {
  mediaRecovery:{recover:async()=>{calls.push("media-cleanup");return{interrupted_task_ids:[],recovered_workspace_count:0,removed_checkpoint_task_ids:[],schema_version:1};}},
  coordinator:{interruptAll:async()=>{calls.push("interrupt-all");return[];},cancel:async()=>{},interrupt:async()=>{throw Error("Unexpected targeted interruption");},start:async()=>{},resume:async()=>{}},
  historyService:{get:async()=>{throw Error("unexpected history read");},list:async()=>{throw Error("unexpected history list");},reconcile:async()=>{calls.push("history-reconcile");}},
  agentBatches:{initialize:async()=>{calls.push("batch-restart");return[];},cancel:()=>false},
 } as UtilityRuntimeOptions);
 await new Promise(resolve=>setTimeout(resolve,0));runtime.dispose();
 expect(calls).toEqual([]);expect(events).toContainEqual(expect.objectContaining({type:"health.ready"}));
});
