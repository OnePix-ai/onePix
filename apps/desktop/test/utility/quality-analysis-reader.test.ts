import {expect,it} from "vitest";
import {creationAdmissionIdentity,creationAdmissionAuthorization} from "@onepix/agent-contracts";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
import {createQualityAnalysisReader} from "../../src/utility/composition/quality-analysis-reader.js";
const signal=new AbortController().signal;
it("reads only an original succeeded analysis through the existing completed evidence verifier",async()=>{
 const request={pipeline_id:"asset.analysis",input:{original:true}},admission={operation_id:"analysis",task_id:"task_analysis",task_session_id:"session",source:{kind:"direct"},request,input_revision:0,budget:{max_calls:2,max_cost_microunits:0},input_digest:hash(request),identity_digest:""};admission.identity_digest=hash(creationAdmissionIdentity(admission as never));
 const operation={id:"analysis",status:"succeeded",input_digest:admission.input_digest,authorization:creationAdmissionAuthorization(admission as never)},output={schema_version:2,task_id:admission.task_id,result_ref:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:admission.task_id,digest:"a".repeat(64)},input_digest:hash(request.input)},evidence={verified:true};let reads=0;
 const entry={admissions:{get:async()=>admission},sessions:{get:async()=>({operations:[operation]})},dependencies:{events:{read:async()=>[{kind:"pipeline",event:{type:"pipeline.completed",output}}]}},completedAnalysis:async(actual:unknown)=>{expect(actual).toBe(admission);reads++;return evidence;}};
 const read=createQualityAnalysisReader(entry as never);expect(await read("analysis",signal)).toEqual({admission,evidence,output});expect(reads).toBe(1);
 operation.status="unknown";await expect(read("analysis",signal)).rejects.toThrow(/succeeded/);expect(reads).toBe(1);
 operation.status="succeeded";admission.input_digest="f".repeat(64);await expect(read("analysis",signal)).rejects.toThrow(/original/);expect(reads).toBe(1);
});
