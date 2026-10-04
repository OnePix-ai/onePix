import {createHash} from "node:crypto";
import {canonicalCreationValue} from "@onepix/application";
import {pipelineProductionFixture} from "./pipeline-production-fixture.js";
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
export function pipelineNativeSourceFixture(){
 const {owner,record}=pipelineProductionFixture(),task=owner.run.task_id,run={...owner.run,pipeline_id:"asset-based"},request={...owner.request,pipeline_id:"asset-based"};
 const checkpoint={...record.checkpoint,pipeline_id:"asset-based",original_request:request,request_sha256:digest(request)};
 const plan={...record.plan,request_digest:digest(request),checkpoint_digest:digest(checkpoint),effective:{...record.plan.effective,pipeline_id:"asset-based"}};
 const artifact={schema_version:1,id:`art_${"c".repeat(26)}`,task_id:task,kind:"video",digest:"c".repeat(64)},output={schema_version:1,id:`art_${"d".repeat(26)}`,task_id:task,kind:"image"};
 const job={kind:"extractFrame",operation:"extract_final_frame",video:artifact,output};
 const value={schema_version:1,id:"native_original_tail",run,request,request_digest:digest(request),checkpoint,checkpoint_digest:digest(checkpoint),plan,plan_digest:digest(plan),storyboard_owner:{id:owner.id,digest:digest(owner)},shot_id:plan.document.shots[0]!.id,frame_index:0,role:"previous_tail",job,job_digest:digest(job),correlation_id:`correlation_${"a".repeat(26)}`,inputs:[{artifact,proof:{kind:"source-publication",owner_id:"source_original",owner_digest:"b".repeat(64),receipt:{schema_version:1,id:`res_${"b".repeat(26)}`,task_id:task,digest:"b".repeat(64)}}}]};
 const result={...output,digest:"d".repeat(64)},terminal={schema_version:1,id:value.id,owner_digest:digest(value),artifact:result,record:{schema_version:1,task_id:task,kind:"image",path:`media/${result.id}.png`,sha256:result.digest,size:123,created_at:"2026-10-02T00:00:00Z"},probe:null};
 return {value,terminal};
}
