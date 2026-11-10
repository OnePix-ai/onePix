import {taskEventRecordSchema,taskMetadataSchema,taskRunSchema} from "@onepix/domain";
import type {HistoryStoredBundle} from "@onepix/persistence";
import {seriesProductionFixture} from "../../../packages/application/test/series-production-fixture.js";

export async function failedSeriesHistoryFixture():Promise<HistoryStoredBundle>{
 const {input}=await seriesProductionFixture(),task_id=`task_${"r".repeat(26)}`,created_at="2026-11-11T00:00:00.000Z";
 const error={code:"WORKFLOW_FAILED",message:"Pipeline execution failed",retryable:false} as const;
 const run=taskRunSchema.parse({schema_version:1,task_id,pipeline_id:"series-production",pipeline_version:"1.0.0",status:"failed",provider_invocation_scope:"direct",created_at,updated_at:"2026-11-11T00:00:16.000Z",origin:{kind:"creation",task_session_id:`task_session_${"r".repeat(26)}`,operation_id:"series_original"},error});
 const metadata=taskMetadataSchema.parse({task_id,input,status:"failed",created_at});
 const events=[
  {type:"pipeline.started",pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version},
  {type:"stage.started",stage:"resolve_series"},
  {type:"stage.completed",stage:"resolve_series"},
  {type:"stage.started",stage:"prepare_scripts"},
  {type:"pipeline.failed",error},
 ].map((event,index)=>taskEventRecordSchema.parse({schema_version:1,task_id,journal_sequence:index,kind:"pipeline",event:{schema_version:1,sequence:index,timestamp:created_at,...event}}));
 return{run,metadata,events,artifacts:[],storyboard:undefined};
}
