import {expect,it} from "vitest";
import {authenticateDramaVideoGeneration} from "../../../../packages/node-engine/src/internal/utility/short-drama/video-production.js";
import {artifactRefSchema} from "@onepix/domain";
import {json,digest} from "../../../../packages/application/test/production-snapshot-fixture.js";
import {taskId} from "../../../../packages/application/test/dialogue-fixture.js";
const signal=new AbortController().signal;
const fixture=()=>{
 const request={task_id:taskId,correlation_id:`correlation_${"a".repeat(26)}`,selection:{provider_id:"video",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"model"}},artifact=artifactRefSchema.parse({schema_version:1,task_id:taskId,id:`art_${"a".repeat(26)}`,kind:"video",digest:"a".repeat(64)}),authority={kind:"provider-result" as const,call_id:`provider_${"b".repeat(48)}`,result_ref:json({original:true}),request,request_digest:digest(request),provider_snapshot_digest:"c".repeat(64)},call_id=`drama_${"d".repeat(64)}`,execution={kind:"generated" as const},value={schema_version:1,kind:"drama-video-generation",execution,operation_id:"original_op",call_id,request,request_digest:digest(request),output:artifact,authority,visual_assessment:"not-assessed"};
 return{request,artifact,authority,call_id,execution,value};
};
it.each(["call-id","execution","missing-authority","different-result","missing-independent"])("rejects cold %s generation evidence",async defect=>{
 const f=fixture(),value:Record<string,unknown>=structuredClone(f.value);if(defect==="call-id")value.call_id=`drama_${"e".repeat(64)}`;if(defect==="execution")value.execution={kind:"reused",proof:json("forged")};if(defect==="missing-authority")delete value.authority;
 await expect(authenticateDramaVideoGeneration({operation_id:"original_op",call_id:f.call_id,request:f.request,artifact:f.artifact,execution:f.execution,value,authenticate:async()=>{if(defect==="missing-independent")throw Error("original accounted result missing");return defect==="different-result"?{...f.authority,result_ref:json("different-result")}:f.authority;}},signal)).rejects.toThrow();
});
it("keeps local drama call identity distinct from independent accounted provider call identity",async()=>{
 const f=fixture();expect(f.call_id).not.toBe(f.authority.call_id);
 await expect(authenticateDramaVideoGeneration({operation_id:"original_op",call_id:f.call_id,request:f.request,artifact:f.artifact,execution:f.execution,value:f.value,authenticate:async()=>f.authority},signal)).resolves.toEqual(f.value);
});

import {pipelineWorkflowCollectionSchema} from "@onepix/application";
import {collectionFixture} from "../../../../packages/persistence/test/pipeline-workflow-collection-fixture.js";
import {productionAuthoringFixture} from "../../../../packages/application/test/production-authoring-fixture.js";
it("uses the existing collection owner for an actual short-drama run and rejects frame-operation substitution",()=>{
 const original=collectionFixture().owner,run={...original.run,pipeline_id:"short-drama"},request={...original.request,pipeline_id:"short-drama",input:productionAuthoringFixture()},request_digest=digest(request),checkpoint={...original.checkpoint,pipeline_id:"short-drama",original_request:request,request_sha256:request_digest,context:{...original.checkpoint.context,input:request.input}},checkpoint_digest=digest(checkpoint),plan={...original.plan,effective:{...original.plan.effective,pipeline_id:"short-drama"},request_digest,checkpoint_digest},owner={...original,run,request,request_digest,checkpoint,checkpoint_digest,plan,plan_digest:digest(plan),workflow_key:`drama_${"a".repeat(64)}`,id:`collection_${digest([run,request_digest,original.shot_id,"animation",0])}`};
 expect(pipelineWorkflowCollectionSchema.safeParse(owner).success).toBe(true);expect(pipelineWorkflowCollectionSchema.safeParse({...owner,workflow_key:"frame.0.animation"}).success).toBe(false);
});

import {authenticateDramaWorkflowInputs} from "../../../../packages/node-engine/src/internal/utility/short-drama/video-production.js";
import {resourceRefSchema} from "@onepix/domain";
it.each(["exact","another-base","another-source-resource","another-driving","another-selection","extra-resource"])("authenticates postprocess %s against this shot's actual preceding base and frozen lip node",async defect=>{
 const f=fixture(),base=f.artifact,driving={...f.artifact,id:`art_${"b".repeat(26)}`,kind:"audio" as const,digest:"b".repeat(64)},source=resourceRefSchema.parse({schema_version:1,task_id:taskId,id:`res_${"a".repeat(26)}`,digest:base.digest}),audio=resourceRefSchema.parse({...source,id:`res_${"b".repeat(26)}`,digest:driving.digest}),selection={...f.request.selection,workflow_id:"original-lip"},mapping={workflow_id:"original-lip",workflow_digest:"c".repeat(64),inputs:[{role:"source_video" as const,source:"resource" as const,parameter:"video"},{role:"driving_audio" as const,source:"resource" as const,parameter:"audio"}]},request={task_id:taskId,correlation_id:f.request.correlation_id,selection,resources:[source,audio],artifacts:[],parameters:{}};
 if(defect==="another-base")request.resources[0]={...source,digest:"d".repeat(64)};if(defect==="another-source-resource")request.resources[0]={...source,id:`res_${"d".repeat(26)}`};if(defect==="another-driving")request.resources[1]={...audio,id:`res_${"d".repeat(26)}`};if(defect==="another-selection")request.selection={...selection,workflow_id:"another-original-lip"};if(defect==="extra-resource")request.resources.push(source);
 const call=authenticateDramaWorkflowInputs({base,source:{artifact:base,resource:source},driving:{artifact:driving,resource:audio},request,mapping,selection,verifyResource:async()=>{}},signal);
 if(defect==="exact")await expect(call).resolves.toBeUndefined();else await expect(call).rejects.toThrow("drama_video_original_generation");
});
