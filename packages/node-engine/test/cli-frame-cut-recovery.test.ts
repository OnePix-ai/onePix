import { expect,it } from "vitest";
import { localRunObservation } from "../src/cli-recovery.js";

it("offers local finalization recovery for a failed cut with an exact checkpoint, and refuses a replacement request",async()=>{
  const task_id="task_cuts",task_session_id="task_session_"+"a".repeat(26),operation_id="op";
  const pipeline_id="creation.compose",pipeline_version="1.0.0";
  const input={width:854,height:480,fps:{numerator:24,denominator:1},
    clips:[{shot_id:"intro",video:{schema_version:1,id:"res_"+"b".repeat(26),task_id,digest:"a".repeat(64)},
      duration_frames:24,source_start_frame:0}]};
  const request={schema_version:1,pipeline_id,pipeline_version,input};
  const checkpoint={task_id,pipeline_id,pipeline_version,completed_stage:"post_production",next_stage:"finalize",original_request:request,context:{input}};
  const host={taskStore:{loadRun:async()=>({origin:{kind:"creation",task_session_id,operation_id},task_id,pipeline_id,pipeline_version,
    status:"failed",error:{code:"WORKFLOW_FAILED"}})},creationEntry:{
    originalAdmission:async()=>({source:{kind:"direct"},task_id,task_session_id,operation_id,request}),
    dependencies:{checkpoints:{load:async()=>checkpoint},ownership:{withTask:async(_id:string,_signal:AbortSignal,call:()=>Promise<string>)=>call()}},
  }};
  const observe=()=>localRunObservation(host as never,task_id,task_session_id,new AbortController().signal);
  expect(await observe()).toMatchObject({next_action:"resume",checkpoint_stage:"finalize",retry_generation:false,lookup:{task_id,task_session_id}});
  checkpoint.original_request={...request,input:{...input,width:640}};
  expect(await observe()).toBeUndefined();
});
