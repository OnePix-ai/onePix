import {createHash} from "node:crypto";
import {canonicalCreationValue,compositionExecutionBindingSchema,pipelineRunCompositionRecordSchema} from "../src/index.js";
import {resourceRefSchema} from "@onepix/domain";
import {pipelineRunCompositionFixture} from "./pipeline-run-composition-fixture.js";
export const repairDigest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
export function localRepairFixture(){
 const raw=pipelineRunCompositionFixture(),sha="a".repeat(64),origin={kind:"creation" as const,operation_id:"original",task_session_id:`task_session_${"a".repeat(26)}`};
 const owner=pipelineRunCompositionRecordSchema.parse({...raw,run:{...raw.run,origin},snapshots:{...raw.snapshots,creation:{operation_id:origin.operation_id,task_session_id:origin.task_session_id,admission_digest:sha,identity_digest:sha,input_digest:sha,source_kind:"direct"}}});
 const ref=resourceRefSchema.parse({schema_version:1,task_id:owner.run.task_id,id:`res_${"r".repeat(26)}`,digest:sha}),output={schema_version:1 as const,task_id:owner.run.task_id,id:`art_${"v".repeat(26)}`,kind:"video" as const};
 const binding=compositionExecutionBindingSchema.parse({schema_version:1,intent:{execution_id:owner.execution_id,owner:{kind:"pipeline-run",admission_id:owner.id,task_id:owner.run.task_id,run_created_at:owner.run.created_at,request_digest:owner.request_digest}},owner_digest:repairDigest(owner),task_id:owner.run.task_id,scope:owner.scope,document:owner.document,document_digest:owner.document_digest,work_ref:ref,variant:owner.variant,sources:[],source_receipts:[ref],scenes:[],scene_receipts:[],styles:[],inputs:[ref],output_path:`media/${output.id}.mp4`,thumbnail_path:`media/art_${"t".repeat(26)}.png`,output,thumbnail:{output:{...output,id:`art_${"t".repeat(26)}`,kind:"image"},frame:0,width:90,height:160,fit:"contain"},job_ref:ref,job_digest:sha,budget:owner.budget});
 const attempt={correlation_id:`correlation_${"c".repeat(26)}`,dispatch:"dispatched" as const,started_at:1,deadline_at:1+binding.budget.composition.max_duration_ms};
 return {owner,binding,attempt};
}
