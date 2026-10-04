import {expect,it} from "vitest";
import {projectWorkflowReferences} from "../../src/utility/composition/workflow-reference-projection.js";
const task_id="task_original",resource={schema_version:1 as const,id:`res_${"a".repeat(26)}`,task_id,digest:"a".repeat(64)},artifact={schema_version:1 as const,id:`art_${"b".repeat(26)}`,task_id,kind:"image" as const,digest:"a".repeat(64)},audio={...resource,id:`res_${"c".repeat(26)}`,digest:"c".repeat(64)},inputs=[{parameter:"driving_audio",source:"resource" as const,required:true,media_kind:"audio" as const},{parameter:"first_frame",source:"artifact" as const,required:true,media_kind:"image" as const}],binding={workflow_digest:"d".repeat(64),inputs},available=[{parameter:"first_frame",kind:"image" as const,resource,artifact},{parameter:"driving_audio",kind:"audio" as const,resource:audio}];
it("maps only exact retained names into separate original compiled resource and artifact orders",()=>{
 expect(projectWorkflowReferences(binding,available,task_id)).toEqual({resources:[audio],artifacts:[artifact]});
 expect(projectWorkflowReferences({...binding,inputs:inputs.map(slot=>({...slot,source:"resource"}))},available,task_id)).toEqual({resources:[audio,resource],artifacts:[]});
});
it("rejects unsupported, required missing, wrong kind, foreign task and positional gaps before dispatch",()=>{
 for(const [slots,refs] of [[inputs.slice(0,1),available],[inputs,available.slice(0,1)],[inputs,[{...available[0]!,kind:"video"},available[1]]],[inputs,[available[0],{...available[1]!,resource:{...audio,task_id:"task_foreign"}}]],[[{parameter:"optional_first",source:"resource",required:false},...inputs],available]] as const)expect(()=>projectWorkflowReferences({...binding,inputs:slots} as never,refs as never,task_id)).toThrow();
 expect(()=>projectWorkflowReferences(undefined,available,task_id)).toThrow();
 expect(()=>projectWorkflowReferences(binding,[...available,available[0]!],task_id)).toThrow();
});
