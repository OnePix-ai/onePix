import {createHash} from "node:crypto";
import {canonicalCreationValue} from "@onepix/application";
import {pipelineNativeSourceFixture} from "./pipeline-native-source-fixture.js";
const hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex");
export function collectionFixture(){
 const {value,terminal}=pipelineNativeSourceFixture();
 const {job:_j,job_digest:_jd,correlation_id:_c,inputs:_i,role:_r,id:_id,...original}=value;
 const run={...value.run,origin:{kind:"creation",task_session_id:"task_session_original",operation_id:"operation_original"}},selection={provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"video",workflow_id:"original-workflow"};
 const request={task_id:run.task_id,correlation_id:`correlation_${"0".repeat(24)}av`,selection,resources:[],artifacts:[],parameters:{operation:"video"}},descriptor={execution:"workflow",selection,adapter:{id:"fixture",version:"1.0.0"},reference_inputs:{workflow_digest:"a".repeat(64),inputs:[]}};
 const submit={call_id:"provider_original",result_ref:{schema_version:1,id:`res_${"b".repeat(26)}`,task_id:run.task_id,digest:"b".repeat(64)},request_digest:hash(request),provider_snapshot_digest:"c".repeat(64),external_task_ref:"external_original",adapter:descriptor.adapter};
 const owner={...original,run,id:`collection_${hash([run,value.request_digest,value.shot_id,"animation",0])}`,role:"animation",part_index:0,workflow_key:"frame.0.animation",provider_request:request,provider_request_digest:hash(request),descriptor,descriptor_digest:hash(descriptor),submit};
 const artifact={...terminal.artifact,kind:"video"},result={...terminal,id:owner.id,owner_digest:hash(owner),artifact,record:{...terminal.record,kind:"video",path:"provider/original.mp4"}};
 return {owner,result};
}
