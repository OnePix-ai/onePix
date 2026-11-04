import {expect,it} from "vitest";
import {createCreatorProductionCommands} from "../../../../packages/node-engine/src/internal/utility/short-drama/production-commands.js";
import type {CreationResourceExecutionBinding} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-runner-factory.js";

it("registers caption restoration as a strict conditional keyed local write and binds execute and recovery payloads",async()=>{
 const calls:unknown[]=[],phases:string[]=[],intent={expected_revision:3,shot_id:"S2",utterance_id:"line_B",fields:["timing"]},owned={task_session_id:"original_session",revalidate:async()=>{}},binding={resolve:async(_context:unknown,phase:string)=>{phases.push(phase);return owned;}} as CreationResourceExecutionBinding,result={schema_version:1,shot_id:"S2",utterance_id:"line_B",fields:["timing"] as ("text"|"timing")[],work_revision:4};
 const command=createCreatorProductionCommands({binding,assessments:{discover:async()=>({schema_version:1,items:[]})},captionRestore:{restore:async(execution,input)=>{calls.push([execution,input]);return result;},lookup:async(execution,input)=>{calls.push([execution,input]);return{status:"succeeded",output:result};}}}).find(row=>row.id==="creation.caption.restore");
 expect(command).toMatchObject({sideEffect:"local-write",approval:"conditional",idempotency:"keyed"});expect(command).toBeDefined();
 const context={signal:new AbortController().signal} as never;
 expect(await command!.execute(intent,context)).toEqual(result);expect(await command!.lookup!(intent,context)).toMatchObject({status:"succeeded",output:{work_revision:4}});expect(await command!.reconcile!(intent,context)).toMatchObject({status:"succeeded",output:{work_revision:4}});
 expect(phases).toEqual(["execute","lookup","lookup"]);expect(calls).toEqual([[owned,intent],[owned,intent],[owned,intent]]);
 expect(command!.inputSchema.safeParse({...intent,authority:{clock:"fake"}}).success).toBe(false);expect(command!.inputSchema.safeParse({...intent,text:"fake automatic"}).success).toBe(false);expect(command!.inputSchema.safeParse({...intent,fields:["timing","timing"]}).success).toBe(false);
});

it("returns unknown for unfinished native restore recovery without executing again",async()=>{
 let writes=0;const binding={resolve:async()=>({})} as unknown as CreationResourceExecutionBinding,command=createCreatorProductionCommands({binding,assessments:{discover:async()=>({schema_version:1,items:[]})},captionRestore:{restore:async()=>{writes++;return{schema_version:1,shot_id:"S2",utterance_id:"line_B",fields:["text"],work_revision:2};},lookup:async()=>undefined}}).find(row=>row.id==="creation.caption.restore")!;
 expect(command).toBeDefined();expect(await command.reconcile!({expected_revision:1,shot_id:"S2",utterance_id:"line_B",fields:["text"]},{signal:new AbortController().signal} as never)).toEqual({status:"unknown",output:{reason:"caption_restore_incomplete"}});expect(writes).toBe(0);
});
