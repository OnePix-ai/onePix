import {mkdtemp,realpath,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {pipelineRequestSchema,resourceRefSchema,seriesCreationDocumentSchema,seriesRunJournalSchema,taskEventRecordSchema,taskRunSchema} from "@onepix/domain";
import {CreationOperationService,CreationSessionService,deriveSeriesDelivery,seriesChildIdentity} from "@onepix/application";
import {creationAdmissionAuthorization,creationAdmissionIdentity} from "@onepix/agent-contracts";
import {FileCreationSessionStore,FsArtifactStore,FsProjectOutputIntentStore,FsTaskStore,FsTaskWorkspaceStore,TaskResourceStore} from "@onepix/persistence";
import {seriesProductionFixture} from "../../../../packages/application/test/series-production-fixture.js";
import {NativeSeriesHost} from "../../../../packages/node-engine/src/internal/utility/series/host.js";
import {NativeSeriesDeliveryOwner} from "../../../../packages/node-engine/src/internal/utility/series/delivery-owner.js";
import {readCreationNativeOutcome} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-native-outcome.js";
import {NativeSeriesWorkView} from "../../../../packages/node-engine/src/internal/utility/series/work-view.js";
import {NativeProductionStageStore} from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import {NativeProductionFiles,productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {StandardArtifactManifestRegistry} from "../../../../packages/node-engine/src/internal/utility/standard/media-service.js";
import {canonicalNativeManifestSha256} from "../../../../packages/node-engine/src/internal/native-fs-guard/protocol.js";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";

const audioGaps=[{cue_id:"start_signal",role:"effect",reason:"source_required"}] as const;
async function fixture(source:"stage"|"direct",replacement=false,pendingAudio=false,childReason?:string,sharedReason?:string){
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-series-adopted-read-")));
 try{
  const signal=new AbortController().signal,seed=await assetHostFixture(),{input}=await seriesProductionFixture(["E1"]),admission=structuredClone(seed.f.admission);
  const project_id=input.manifest.project_id,clock={now:()=>new Date("2026-10-21T00:00:00Z")},now=clock.now().toISOString();
  admission.scope="project";admission.project_id=project_id;
  const previousDelivery=resourceRefSchema.parse({schema_version:1,task_id:`task_${"e".repeat(26)}`,id:`res_${"e".repeat(26)}`,digest:"e".repeat(64)});
  admission.document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:0,brief:{title:"Test series",objective:"Retained delivery",language:"zh"},resource_bindings:[],artifacts:[],series:replacement?{delivery:previousDelivery}:{}});
  if(source==="stage")admission.source={kind:"stage",continuation_id:"original_continuation",action_event_id:"original_action",action_digest:"a".repeat(64),decision_event_id:"original_decision",decision_digest:"b".repeat(64),command_input_digest:"c".repeat(64),model_digest:"d".repeat(64),execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},authorization:{kind:"initialization",operation_id:"original_initialization",identity_digest:"e".repeat(64),approved_plan_revision:null}};
  input.work={id:admission.document.id,revision:0,digest:productionDigest(admission.document)};
  if(pendingAudio)input.episodes[0]!.audio_cues=[{id:"start_signal",role:"effect",description:"Starting signal",start_frame:12,duration_frames:6}];
  admission.request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input});
  admission.input_digest=productionDigest(admission.request);admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
  const task_id=admission.task_id,tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock),resources=new TaskResourceStore(tasksRoot),intents=new FsProjectOutputIntentStore(tasksRoot,clock);
  await tasks.saveMetadata(task_id,{task_id,status:"completed",input:admission.request.input,created_at:now});
  await new FsTaskWorkspaceStore(tasksRoot).create({schema_version:1,task_id,display_title:"Series",output_policy:"project",project_id,created_at:now,updated_at:now});
  const sessions=new CreationSessionService({store:new FileCreationSessionStore(root),clock});
  await sessions.create({task_session_id:admission.task_session_id,scope:"project",project_id,document:admission.document,resource_catalog_revision:0,execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0}});
  const operations=new CreationOperationService({store:sessions.store,clock,authorization:{resolve:async()=>({scope:"project",project_id,capabilities:["series-production"],...creationAdmissionAuthorization(admission)})},port:{id:"desktop_pipeline",supports_idempotency_lookup:false,submit:async()=>{throw Error("No dispatch in retained reader");},lookup:async()=>undefined}});
  await operations.prepare({task_session_id:admission.task_session_id,operation_id:admission.operation_id,expected_revision:0,stage:"brief",document_revision:0,input_revision:admission.input_revision,input_digest:admission.input_digest,capability:"series-production",resource_versions:[],estimated_cost:{kind:"unknown"}});
  await operations.markDispatched({task_session_id:admission.task_session_id,operation_id:admission.operation_id,expected_revision:1});
  const originalAdmission=async()=>admission,put=(value:unknown)=>resources.putJson(task_id,value,signal),stages=new NativeProductionStageStore({admission,artifacts,originalAdmission});
  const manifest=await put(input.manifest),plan=await put({kind:"original-series-plan"}),shared=await seriesChildIdentity(admission.identity_digest,"shared_assets");
  await stages.retain("series_environment",{schema_version:1,project_id,root_identity:"original_root",revision:0,manifest,provider_snapshot_digest:admission.provider_snapshot!.digest},signal);
  const failedEpisodeId=`episode_${productionDigest("E1").slice(0,40)}`,failedEpisode=childReason?{
   ...await seriesChildIdentity(admission.identity_digest,failedEpisodeId),id:failedEpisodeId,episode_id:"E1",pipeline_id:"short-drama",plan,
   request:plan,document:plan,status:"failed",cancel_requested:false,reason:childReason,
  }:undefined;
  const sharedNode={...shared,id:"shared_assets",pipeline_id:"asset-preparation",plan,request:plan,document:plan,cancel_requested:false,
   ...(failedEpisode?{status:"succeeded",result:{...plan,task_id:shared.task_id}}:{status:"failed",...(sharedReason?{reason:sharedReason}:{})})};
  const journal=await put(seriesRunJournalSchema.parse({schema_version:1,id:"original_series_run",revision:0,series_id:input.series_id,project_id,root:{task_id,operation_id:admission.operation_id,identity_digest:admission.identity_digest,admission_digest:productionDigest(admission),provider_snapshot_digest:admission.provider_snapshot!.digest,allowance_owner_id:creationAdmissionAuthorization(admission).parent_allowance.owner_id},plan,plan_digest:plan.digest,plans:[{reference:plan,digest:plan.digest}],active_media_node:null,cancelled:false,cancelled_episode_ids:[],nodes:[sharedNode,...(failedEpisode?[failedEpisode]:[])]}));
  const files=new NativeProductionFiles({task_id,resources,artifacts,manifest:new StandardArtifactManifestRegistry(),admit:async()=>{}});
  const publisher={complete:async()=>{
   const records=[...await artifacts.list(task_id)].sort((a,b)=>a.path<b.path?-1:1),binding={schema_version:1 as const,protocol_version:"2.0" as const,task_id,output_owner_task_id:task_id,project_id,expected_project_revision:0,expected_root_identity:`nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"3".repeat(32)}`,attempt_id:"original",slot:1,manifest_sha256:canonicalNativeManifestSha256(records.map((row,index)=>({index,relative_path:row.path,sha256:row.sha256,byte_count:row.size}))),artifact_count:records.length,total_bytes:records.reduce((sum,row)=>sum+row.size,0)};
   await intents.prepare(binding);await intents.markCommitted(binding,await intents.beginObservation(binding));
  }};
  const deliveryOwner=new NativeSeriesDeliveryOwner({task_id,files,artifacts,intents,publisher,authorize:async()=>{},scope:async()=>({series_id:input.series_id,requested_episode_ids:["E1"]}),children:{read:async()=>{throw Error("No completed child media");},...(pendingAudio?{missingAudio:()=>[...audioGaps]}:{})}});
  const initial=await deliveryOwner.finalize({series_id:input.series_id,requested_episode_ids:["E1"],journal,shared_assets:[]},signal);
  const episodes=[{episode_id:"E1",selection_digest:productionDigest(["E1",admission.input_digest,null]),current:false,deterministic:"not-assessed",perceptual:"not-assessed"}],report={schema_version:1,series_id:input.series_id,target_digest:productionDigest(episodes),media:"partial",story:"intent-only",deterministic:"not-assessed",perceptual:"not-assessed",human:{status:"not-assessed"},episodes};
  const {status:_status,digest:_digest,...deliveryInput}=initial;
  const assessment=await put({...report,digest:productionDigest(report)}),delivery=await deriveSeriesDelivery({...deliveryInput,assessment}),delivery_reference=await put(delivery);
  const terminal={schema_version:1,task_id,pipeline:{id:"series-production",version:"1.0.0"},delivery,delivery_reference};
  const entry={originalAdmission,sessions,admissions:{get:originalAdmission},dependencies:{tasks:{loadRun:async()=>taskRunSchema.parse({
   schema_version:1,task_id,status:"completed",pipeline_id:"series-production",pipeline_version:"1.0.0",provider_invocation_scope:"direct",
   origin:{kind:"creation",task_session_id:admission.task_session_id,operation_id:admission.operation_id},created_at:now,updated_at:now,
  })},events:{read:async()=>[taskEventRecordSchema.parse({schema_version:1,journal_sequence:0,kind:"pipeline",task_id,
    event:{schema_version:1,sequence:0,timestamp:now,type:"pipeline.completed",output:terminal}})]}}};
  const host=new NativeSeriesHost({root,entry:()=>entry as never,resources,artifacts,intents,publisher,manifest:new StandardArtifactManifestRegistry(),projects:{get:async()=>undefined},packages:{} as never,retained:{} as never,acceptance:{assertCurrent:async()=>{}},publish:async()=>{throw Error("Read cannot publish");}});
  const adopted=await host.verify(admission,terminal,signal),before=(await sessions.get(admission.task_session_id))!;
  await operations.recordOutcome({task_session_id:admission.task_session_id,operation_id:admission.operation_id,expected_revision:before.revision,outcome:{status:"succeeded",provider_receipt:task_id,artifacts:[],results:[delivery_reference]}});
  const state=(await sessions.get(admission.task_session_id))!,command={task_session_id:admission.task_session_id,operation_id:`adopt_${productionDigest(admission.operation_id)}`,expected_revision:state.revision,document:adopted};
  if(source==="stage"&&!replacement)await sessions.reviseDocument(command);else await sessions.adoptCompletedDocument({...command,pipeline_operation_id:admission.operation_id});
  const original=(await sessions.get(admission.task_session_id))!;
  await host.authorize(admission,signal,"read");
  if(!pendingAudio&&!childReason&&!sharedReason)await sessions.reviseDocument({task_session_id:admission.task_session_id,operation_id:"intent_readiness_original",expected_revision:original.revision,document:{...adopted,revision:adopted.revision+1}});
  return{root,host,admission,sessions,signal,entry,original};
 }catch(error){await rm(root,{recursive:true,force:true});throw error;}
}

it.each([["stage",false],["stage",true],["direct",false]] as const)("reads an authenticated adopted %s series delivery after a later work revision (replacement=%s)",async (source,replacement)=>{
 const f=await fixture(source,replacement);
 try{
  const before=await f.sessions.get(f.admission.task_session_id);
  await expect(f.host.authorize(f.admission,f.signal,"read")).resolves.toBeUndefined();
  await expect(f.host.authorize(f.admission,f.signal,"dispatch")).rejects.toThrow("series_original_root_not_live");
  expect(await f.sessions.get(f.admission.task_session_id)).toEqual(before);
 }finally{await rm(f.root,{recursive:true,force:true});}
},120_000);

it.each([false,true])("feeds exact audio gaps into the Agent even when the prior delivery is still complete (%s)",async keepPriorDelivery=>{
 const f=await fixture("direct",false,true);
 try{
  const view=new NativeSeriesWorkView({host:f.host,children:{} as never});
  const owner={
   ...f.entry,dependencies:{...f.entry.dependencies,productionView:{read:async(id:string,signal:AbortSignal)=>{
    const result=await view.read(id,signal);
    if (!keepPriorDelivery || !result?.series) return result;
    return {...result,series:{...result.series,delivery_status:"complete" as const,episodes:result.series.episodes.map(({audio_gaps:_gaps,...episode})=>episode)}};
   },verifyPreview:async()=>false}},
  };
  const {task_session_id,project_id,task_id}=f.admission;
  await expect(readCreationNativeOutcome(owner,f.original,{task_session_id,project_id,run_task_ids:[task_id]},f.signal)).resolves.toMatchObject({
   status:"completed",series_audio_pending:[{episode_id:"E1",playable:false,audio_gaps:audioGaps}],
  });
 }finally{await rm(f.root,{recursive:true,force:true});}
},120_000);

it.each(["CONFIG_INVALID","Untrusted detailed provider reason"])("projects only bounded episode failure codes to the Agent (%s)",async (reason)=>{
 const f=await fixture("direct",false,false,reason);
 try{
  const view=new NativeSeriesWorkView({host:f.host,children:{} as never});
  const owner={...f.entry,dependencies:{...f.entry.dependencies,productionView:{read:(id:string,signal:AbortSignal)=>view.read(id,signal),verifyPreview:async()=>false}}};
  const {task_session_id,project_id,task_id}=f.admission;
  const episode=(await view.read(task_session_id,f.signal))?.series?.episodes[0];
  expect(episode?.status).toBe("failed");
  const outcome=await readCreationNativeOutcome(owner,f.original,{task_session_id,project_id,run_task_ids:[task_id]},f.signal);
  expect(outcome?.status).toBe("completed");
  if(reason==="CONFIG_INVALID"){
   expect(episode?.failure_code).toBe(reason);
   expect(outcome?.series_episode_failures).toMatchObject([{episode_id:"E1",code:reason}]);
  }else{
   expect(episode?.failure_code).toBeUndefined();
   expect(outcome?.series_episode_failures).toBeUndefined();
  }
 }finally{await rm(f.root,{recursive:true,force:true});}
},120_000);

it("reports verified shared preparation failure while preserving blocked episode statuses",async()=>{
 const f=await fixture("direct",false,false,undefined,"RENDER_FAILED");
 try{
  const view=new NativeSeriesWorkView({host:f.host,children:{} as never});
  const owner={...f.entry,dependencies:{...f.entry.dependencies,productionView:{read:(id:string,signal:AbortSignal)=>view.read(id,signal),verifyPreview:async()=>false}}};
  const {task_session_id,project_id,task_id}=f.admission;
  expect((await view.read(task_session_id,f.signal))?.series).toMatchObject({shared_status:"failed",shared_failure_code:"RENDER_FAILED",episodes:[{episode_id:"E1",status:"blocked"}]});
  await expect(readCreationNativeOutcome(owner,f.original,{task_session_id,project_id,run_task_ids:[task_id]},f.signal)).resolves.toMatchObject({status:"completed",series_shared_failure:"RENDER_FAILED"});
 }finally{await rm(f.root,{recursive:true,force:true});}
},120_000);

it("requires the original adoption receipt and historical document before reading a later revision",async()=>{
 const f=await fixture("stage");
 try{
  const state=(await f.sessions.get(f.admission.task_session_id))!,receipt=state.receipts.find(row=>row.operation_id.startsWith("adopt_"))!;
  const read=vi.spyOn(f.sessions,"get");
  for(const receipts of [state.receipts.filter(row=>row!==receipt),state.receipts.map(row=>row===receipt?{...row,command_identity:"0".repeat(64)}:row),state.receipts.map(row=>row===receipt?{...row,document_revision:0}:row)]){
   read.mockResolvedValue({...state,receipts});
   await expect(f.host.authorize(f.admission,f.signal,"read")).rejects.toThrow("series_original_root_changed");
  }
  read.mockRestore();
  const historical=vi.spyOn(f.sessions.store,"getDocument").mockResolvedValue(undefined);
  await expect(f.host.authorize(f.admission,f.signal,"read")).rejects.toThrow("series_original_root_changed");
  historical.mockResolvedValue(seriesCreationDocumentSchema.parse({...f.original.document,brief:{...f.original.document.brief,title:"Different original"}}));
  await expect(f.host.authorize(f.admission,f.signal,"read")).rejects.toThrow("series_original_root_changed");
  historical.mockRestore();
 }finally{vi.restoreAllMocks();await rm(f.root,{recursive:true,force:true});}
},120_000);
