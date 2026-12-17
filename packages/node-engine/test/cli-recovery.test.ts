import { expect, it, vi } from "vitest";
import { checkDirectReplay, directVideoObservation } from "../src/cli-recovery.js";

const task = "task_"+"a".repeat(26);
const session = "task_session_"+"b".repeat(26);
const request = {schema_version:1,pipeline_id:"image-to-video",pipeline_version:"1.0.0",
  input:{width:1920,height:1080,parameters:{duration:3}}};
const admission = {task_id:task,task_session_id:session,source:{kind:"direct"},scope:"global",operation_id:"op",request};

it("only reconnects the identical request to its own original workspace and session",()=>{
  const stored = admission as unknown as Parameters<typeof checkDirectReplay>[0];
  const replay = (input=request, owner=session, policy="global")=>checkDirectReplay(stored,
    input as never,owner,{output_policy:policy as never});
  expect(()=>replay()).not.toThrow();
  expect(()=>replay({...request,input:{...request.input,width:1080}})).toThrow("admission_identity_conflict");
  expect(()=>replay(request,"other")).toThrow("admission_identity_conflict");
  expect(()=>replay(request,session,"project")).toThrow("admission_identity_conflict");
});

function observe({status="running",provider="succeeded",busy=false,available=false,completed=true,stage="generate_video",op="op"}={}) {
  const lease=vi.fn(async (_task:string,_signal:AbortSignal,operation:()=>Promise<string>)=>{
    if(busy)throw Object.assign(Error(),{code:"EXECUTION_BUSY"});
    return operation();
  });
  const host={
    taskStore:{loadRun:async()=>({pipeline_id:request.pipeline_id,status,origin:{kind:"creation",task_session_id:session,operation_id:op}})},
    creationEntry:{
      originalAdmission:async()=>admission,
      dependencies:{ownership:{withTask:lease},checkpoints:{load:async()=>({task_id:task,next_stage:stage||null})}},
      sessions:{get:async()=>({operations:[{
        id:"op",status:"running",dispatched_at:"now",provider_calls:[
          {provider_task_id:task,capability:"video",id:"provider_call",status:provider,...(completed?{result_ref:{}}:{})},
        ],
      }]})},
    },
  };
  const detail={task_session_id:session,runs:[{task_id:task,selected:true,artifact_available:available}]};
  return directVideoObservation(host as never,detail as never,new AbortController().signal);
}

it("rechecks the live owner and requires both the checkpoint and original provider result",async()=>{
  expect(await observe({busy:true})).toMatchObject({next_action:"wait",execution_owner:"busy"});
  expect(await observe()).toMatchObject({next_action:"resume",task_session_id:session,task_id:task});
  expect((await observe({completed:false}))?.next_action).not.toBe("resume");
  expect((await observe({stage:""}))?.next_action).not.toBe("resume");
  expect(await observe({op:"wrong"})).toBeUndefined();
});
it("does not turn an unconfirmed upstream dispatch into a new generation",async()=>{
  expect(await observe({status:"failed",provider:"dispatched",completed:false})).toMatchObject({
    next_action:"reconcile",automatic_retry:false,billing_status:"unknown",failed_stage:"generate_video",
  });
  expect(await observe({status:"completed",available:true})).toMatchObject({next_action:"export",artifact_available:true});
});
