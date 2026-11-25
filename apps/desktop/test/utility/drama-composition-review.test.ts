import {lstat,readFile,realpath,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {artifactRefSchema,pipelineCheckpointSchema,type PipelineCheckpointV1} from "@onepix/domain";
import {productionPlanSchema} from "@onepix/application";
import {shortDramaContextSchema,shortDramaPipelineInputSchema} from "@onepix/pipelines";
import {FileCompositionExecutionStore} from "@onepix/persistence";
import {encodeDialogueWav,FfmpegMediaExecutor,inspectDialogueWav} from "@onepix/media/node";
import {imageBytes,imagePlan} from "../../../../packages/media/test/composition-fixture.js";
import {DesktopPipelineRunCompositionPort} from "../../../../packages/node-engine/src/internal/utility/composition/full-pipeline-port.js";
import * as sealed from "../../../../packages/node-engine/src/internal/utility/composition/production-plan-owner.js";
import {NativeProducerStageReviews} from "../../../../packages/node-engine/src/internal/utility/short-drama/stage-reviews.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {createUtilityShortDramaTaskServiceFactory} from "../../../../packages/node-engine/src/internal/utility/short-drama/services.js";
import type {NativeDramaFinalInputs} from "../../../../packages/node-engine/src/internal/utility/short-drama/final-sources.js";
import {dramaCreationFlowFixture} from "./drama-creation-flow-fixture.js";

const signal=new AbortController().signal;
it("reads the exact sealed native final after a project publication failure without any media effects",async()=>{
 const {f,full,final,output,publication}=await publishedReviewFixture();
 try{
  await f.checkpoints.save(final);
  await f.checkpoints.remove(f.run.task_id);
  const failed={...f.run,status:"failed" as const,error:{code:"WORKFLOW_FAILED" as const,message:"Task execution failed",retryable:false}};
  await f.tasks.saveRun(failed);
  const effects=[vi.spyOn(f.artifacts,"put"),vi.spyOn(f.resources,"putJson"),vi.spyOn(FfmpegMediaExecutor.prototype,"execute")];
  await expect(full.readQualityPublication(publication.owner_id,signal)).rejects.toThrow("quality_original_publication_unavailable");
  const original=await full.readProjectReconciliationPublication(f.admission,failed,publication.owner_id,signal);
  expect(original.publication.video.artifact).toEqual(output.final_video);
  expect(original.publication.thumbnail.artifact).toEqual(output.thumbnail);
  await expect(full.readProjectReconciliationPublication(f.admission,failed,"other_owner",signal)).rejects.toThrow();
  for(const effect of effects)expect(effect).not.toHaveBeenCalled();
 }finally{vi.restoreAllMocks();await f.close();}
},30000);

async function publishedReviewFixture(includeMusic=false,externalTaskRefs:Record<string,string>={}){
 const f=await dramaCreationFlowFixture({schema_version:1,mode:"interactive"});
 try{
  const {admission}=f,task_id=admission.task_id;
  if("kind" in admission.request||admission.document.work_kind!=="video")throw Error("expected original drama");
  const input=shortDramaPipelineInputSchema.parse(admission.request.input),bytes=imageBytes([22,30,40]),document=imagePlan([bytes]).document;
  document.id=admission.document.id;document.revision=admission.document.revision+1;document.resource_bindings=[];
  const source=await f.artifacts.put({task_id,path:"sources/shot.png",bytes,kind:"image"}),item=document.artifacts[0]!;
  const artifact=artifactRefSchema.parse({...artifactRefSchema.parse(item.content),task_id});item.content=artifact;
  const snapshot=await f.resources.putJson(task_id,{source:artifact});
  const inventory:NativeDramaFinalInputs["inventory"]=[{artifact,frame_index:0,operation:"visual",path:source.path,size_bytes:source.size,generation_receipt:snapshot}];
  let authoredAudio:NativeDramaFinalInputs["authoredAudio"];
  if(includeMusic){
   const sound=encodeDialogueWav(Int16Array.from({length:48_000},(_,i)=>Math.round(8_000*Math.sin(2*Math.PI*440*i/48_000))),48_000);
   const copy=await f.artifacts.put({task_id,path:"sources/music.wav",bytes:sound,kind:"audio"});
   const retained=artifactRefSchema.parse({schema_version:1,task_id,id:`art_${"a".repeat(26)}`,kind:"audio",digest:copy.sha256});
   const original=artifactRefSchema.parse({...retained,task_id:"task_authoring",id:`art_${"b".repeat(26)}`}),ref={id:"authored_music",revision:0};
   document.artifacts.push({...ref,kind:"audio",content:original,digest:original.digest,dependencies:[]});
   document.audio_tracks.push({id:"music_track",role:"music",locked:false,clips:[{id:"music_clip",artifact:ref,start_frame:0,duration_frames:30,source_in_frame:0,gain:0.7}]});
   const receipt=await f.resources.putJson(task_id,{artifact:retained,original});
   const row:NativeDramaFinalInputs["inventory"][number]={artifact:retained,frame_index:null,operation:"authored_audio",path:copy.path,size_bytes:copy.size,generation_receipt:receipt};
   inventory.push(row);authoredAudio=[{original:{...ref,digest:original.digest},inventory:row}];
  }
  const production_work=await f.resources.putJson(task_id,document);
  const prepared=admission.document,digest=productionDigest(prepared);
  const plan=productionPlanSchema.parse({schema_version:1,phase_id:"producer_phase",request_digest:admission.input_digest,checkpoint_digest:digest,policy_digest:digest,target_seal_digest:digest,parent_allowance_digest:digest,prepared_document_digest:digest,work:{id:prepared.id,revision:prepared.revision,digest},feedback_event_ids:[],effective:{schema_version:1,task_id,pipeline_id:"short-drama",context:{input:admission.request.input},title:"test",objective:"test",output:prepared.brief.output,narration_requested:false,shots:[{id:"shot_1",text:"shot",visual_prompt:"shot",duration_frames:prepared.brief.output.duration_frames}]},document:prepared,source_overrides:[]});
  const production_preparation={schema_version:1,status:"unavailable",phase_id:plan.phase_id,request_digest:admission.input_digest,
   draft:prepared,draft_ref:snapshot,assessment_ref:snapshot,reason:"Controlled fixture begins with retained original source media"};
  const produced=shortDramaContextSchema.parse({schema_version:2,task_id,input,production_preparation,production_plan:plan,production_work,inventory,provider_snapshot:{provider_snapshot_id:f.lease.snapshot_id,provider_snapshot_sha256:f.lease.snapshot_id.slice("provider_snapshot_".length)},screenplay:snapshot,assets:snapshot,dialogue:snapshot,storyboards:snapshot,snapshot,videos:snapshot,composition:null,output:null,verified:false});
  const checkpoint=(completed_stage:string,next_stage:string|null,context:unknown)=>pipelineCheckpointSchema.parse({schema_version:1,task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",original_request:admission.request,request_sha256:admission.input_digest,completed_stage,next_stage,context,external_task_refs:externalTaskRefs,updated_at:f.clock.now().toISOString()});
  // Control only the preceding source and plan readers. The compositor produces and seals its own movie,
  // thumbnail, capture journals and publication. Restore these seams before exercising any stage review.
  const setupPlan=vi.spyOn(sealed,"readSealedProductionPlan").mockResolvedValue({plan} as Awaited<ReturnType<typeof sealed.readSealedProductionPlan>>);
  const full=new DesktopPipelineRunCompositionPort({...f.full.options,dramaFinal:{read:async()=>({document,inventory,...(authoredAudio?{authoredAudio}:{})})}});
  const options={...f.options,composition:()=>({...f.options.composition(),fullPipeline:full})};
  const services=createUtilityShortDramaTaskServiceFactory(options).create(f.lease).services.drama;
  const post=checkpoint("produce_assets","post_production",produced);await f.checkpoints.save(post);
  let composition;
  try{composition=await services.postProduction(produced,signal,{} as never);}finally{setupPlan.mockRestore();}
  const roughContext={...produced,composition},rough=checkpoint("post_production","finalize",roughContext);await f.checkpoints.save(rough);
  const output=await services.finalize(roughContext,signal,{} as never);await services.verify(roughContext,output,signal,{} as never);
  const final=checkpoint("finalize",null,{...roughContext,output,inventory:output.inventory,verified:true});
  const reviews=new NativeProducerStageReviews({...options,drama:{final:{read:async()=>{throw Error("no regeneration");}}}});
  const publication=JSON.parse(new TextDecoder().decode((await f.resources.resolve(composition)).bytes));
  return {f,full,reviews,post,rough,final,output,publication,plan};
 }catch(error){await f.close();throw error;}
}
it("mixes producer-owned audio selected by the exact native authored proof into the final movie",async()=>{
 const {f,output}=await publishedReviewFixture(true);
 try{
  expect(output.media_summary.streams).toContainEqual(expect.objectContaining({codec_type:"audio",codec_name:"aac"}));
  expect(output.inventory).toContainEqual(expect.objectContaining({operation:"authored_audio",artifact:expect.objectContaining({task_id:f.run.task_id})}));
  const movie=output.inventory.find(item=>item.operation==="final")!;
  const decoded=await f.h.run(["-i",join(f.tasksRoot,f.run.task_id,movie.path),"-vn","-ac","1","-ar","48000","-c:a","pcm_s16le"],"wav");
  const {pcm}=inspectDialogueWav(decoded.bytes);
  expect(pcm.some(sample=>Math.abs(sample)>1_000)).toBe(true);
 }finally{await f.close();}
},150000);
it("proves stopped post-production and finalization against the retained native source and publication",async()=>{
 const workflowKey=`drama_${"a".repeat(64)}`,externalRef="workflow_external_original";
 const {f,full,post,rough,output,plan}=await publishedReviewFixture(false,{[workflowKey]:externalRef});
 try{
  const taskId=f.run.task_id,sessionId=f.admission.task_session_id,state=(await f.entry.sessions.get(sessionId))!;
  const failed={...f.run,status:"failed" as const,error:{code:"WORKFLOW_FAILED" as const,message:"Local delivery stopped",retryable:false}};
  await f.tasks.saveRun(failed);
  const prepared=pipelineCheckpointSchema.parse({...post,completed_stage:"prepare_production",next_stage:"produce_assets",external_task_refs:{},
   context:{...post.context,videos:null,production_plan:null,production_work:null,inventory:[]}});
  const workspace=await full.options.workspaces.load(taskId),path=await realpath(join(f.tasksRoot,taskId)),stat=await lstat(path);
  vi.spyOn(sealed,"readSealedProductionPlan").mockResolvedValue({
   run:failed,plan,checkpoint:prepared,creation:{state},owner:{workspace,workspace_root_digest:productionDigest({path,dev:stat.dev,ino:stat.ino})},
  } as Awaited<ReturnType<typeof sealed.readSealedProductionPlan>>);
  const read=f.full.options.dramaFinal?.read;
  const sourceCheck=vi.fn(async()=>({document:state.document as never,inventory:[],completedWorkflowRefs:new Map([[workflowKey,externalRef]])}));
  expect(read).toBeDefined();
  const proof=new DesktopPipelineRunCompositionPort({...full.options,creationAuthority:{
   resolveProducerOwner:f.authority.resolveProducerOwner.bind(f.authority),verifyProducerPhaseIntent:async()=>{},
  },dramaFinal:{read:sourceCheck}});
  const effects=[vi.spyOn(f.artifacts,"put"),vi.spyOn(f.resources,"putJson"),vi.spyOn(FfmpegMediaExecutor.prototype,"execute")];
  for(const checkpoint of [post,rough]){
   await f.checkpoints.save(checkpoint);
   const evidence=await proof.verifyCompletedProduction(taskId,signal);
   expect(evidence).toMatchObject({task_id:taskId,checkpoint_digest:productionDigest(checkpoint),
    context_digest:productionDigest(checkpoint.context),state_revision:state.revision});
  }
  expect(sourceCheck.mock.calls).toHaveLength(2);
  await f.checkpoints.save(pipelineCheckpointSchema.parse({...post,external_task_refs:{}}));
  await expect(proof.verifyCompletedProduction(taskId,signal)).resolves.toMatchObject({task_id:taskId});
  for(const external_task_refs of [{[workflowKey]:"foreign-ref"},{[`drama_${"b".repeat(64)}`]:externalRef}]){
   await f.checkpoints.save(pipelineCheckpointSchema.parse({...post,external_task_refs}));
   await expect(proof.verifyCompletedProduction(taskId,signal)).rejects.toThrow("drama_local_original_workflow_refs");
  }
  await f.checkpoints.save(pipelineCheckpointSchema.parse({...rough,external_task_refs:{}}));
  await expect(proof.verifyCompletedProduction(taskId,signal)).rejects.toThrow("drama_local_original_workflow_refs");
  for(const context of [{...rough.context,composition:output.publication},{...rough.context,prepared_recipes:[]}]){
   await f.checkpoints.save(pipelineCheckpointSchema.parse({...rough,context}));
   await expect(proof.verifyCompletedProduction(taskId,signal)).rejects.toThrow();
  }
  for(const effect of effects)expect(effect).not.toHaveBeenCalled();
 }finally{vi.restoreAllMocks();await f.close();}
},30000);
it("publishes the original final movie before completion and resumes only its confirmed review",async()=>{
 const reserve=vi.spyOn(FileCompositionExecutionStore.prototype,"reserve");
 let fixture:Awaited<ReturnType<typeof publishedReviewFixture>>;
 let thumbnailReservations:typeof reserve.mock.calls;
 try{
  fixture=await publishedReviewFixture();
  thumbnailReservations=reserve.mock.calls.filter(([,stage])=>stage==="thumbnail");
 }finally{reserve.mockRestore();}
 const {f,full,reviews,final,output,publication}=fixture;
 try{
  expect(thumbnailReservations).toHaveLength(1);
  expect(thumbnailReservations[0]![0].budget.thumbnail).toMatchObject({max_attempts:1,max_duration_ms:600_000});
  await f.checkpoints.save(final);
  const effects=[vi.spyOn(f.artifacts,"put"),vi.spyOn(f.resources,"putJson"),vi.spyOn(FfmpegMediaExecutor.prototype,"execute"),
   ...(["admit","reserve","claimDispatch","capture","complete"] as const).map(method=>vi.spyOn(FileCompositionExecutionStore.prototype,method))];
  const current=()=>f.entry.sessions.get(f.admission.task_session_id);
  await expect(full.readQualityPublication(publication.owner_id,signal)).rejects.toThrow("quality_original_publication_unavailable");
  const review=await reviews.reconcile(final,signal);
  expect(review).toMatchObject({stage:"final",artifacts:[output.final_video]});
  await f.tasks.saveRun({...f.run,status:"awaiting_review",review:review!});
  expect(await reviews.reconcile(final,signal)).toEqual(review);
  const pending=(await current())!;
  await expect(reviews.verifyResume(f.admission.task_session_id,pending,signal)).rejects.toThrow("production_stage_confirmation_required");
  await f.entry.sessions.confirmReview({task_session_id:f.admission.task_session_id,expected_revision:pending.revision,operation_id:"confirm_final",stage:"final",document_revision:pending.document.revision});
  await reviews.verifyResume(f.admission.task_session_id,(await current())!,signal);
  expect(await f.tasks.loadRun(f.admission.task_id)).toMatchObject({status:"awaiting_review"});
  for(const effect of effects)expect(effect).not.toHaveBeenCalled();
  expect([f.calls.image,f.calls.speech,f.calls.video]).toEqual([[],[],[]]);
 }finally{vi.restoreAllMocks();await f.close();}
},30000);
it("authenticates the confirmed rough cut while the original task still awaits resume",async()=>{
 const {f,reviews,rough,output}=await publishedReviewFixture();
 try{
  const review=await reviews.reconcile(rough,signal);
  expect(review).toMatchObject({stage:"rough_cut",artifacts:[output.final_video]});
  await f.tasks.saveRun({...f.run,status:"awaiting_review",review:review!});
  const id=f.admission.task_session_id,pending=(await f.entry.sessions.get(id))!;
  await f.entry.sessions.confirmReview({task_session_id:id,expected_revision:pending.revision,operation_id:"confirm_rough",stage:"rough_cut",document_revision:pending.document.revision});
  await reviews.verifyResume(id,(await f.entry.sessions.get(id))!,signal);
 }finally{vi.restoreAllMocks();await f.close();}
},30000);
it("refuses substituted checkpoints, original owners, changed media and mismatched waiting reviews",async()=>{
 const {f,full,reviews,rough,final,output,publication}=await publishedReviewFixture();
 try{
  const check=(value:PipelineCheckpointV1)=>full.verifyDramaCompositionReview(value,signal);
  await f.checkpoints.save(final);
  await expect(check(rough)).rejects.toThrow("drama_review_original_checkpoint");
  const wrongTask="task_ffffffffffffffffffffffffff";
  await expect(check({...final,task_id:wrongTask})).rejects.toThrow("drama_review_original_checkpoint");
  for(const invalid of [
   {...final,completed_stage:"produce_assets" as const,next_stage:"post_production" as const},
   {...final,context:{...final.context,verified:false}},
   {...final,context:{...final.context,output:{...output,assessment:output.snapshot}}},
   {...final,context:{...final.context,composition:output.publication}},
   {...final,context:{...final.context,production_work:output.snapshot}},
   {...final,context:{...final.context,output:{...output,final_video:{...output.final_video,task_id:wrongTask}}}},
  ]){
   const checkpoint=pipelineCheckpointSchema.parse(invalid);
   await f.checkpoints.save(checkpoint);
   await expect(check(checkpoint)).rejects.toThrow();
  }
  await f.checkpoints.save(final);
  for(const status of ["failed","cancelled","completed"] as const){
   await f.tasks.saveRun({...f.run,status});
   await expect(check(final)).rejects.toThrow("drama_review_original_run");
  }
  await f.tasks.saveRun(f.run);
  const foreignRun={...f.run,origin:{...f.run.origin,operation_id:"different_original"}};
  await expect(f.tasks.saveRun(foreignRun)).rejects.toThrow();
  const foreign=vi.spyOn(f.tasks,"loadRun").mockResolvedValue(foreignRun);
  try{await expect(check(final)).rejects.toThrow();}finally{foreign.mockRestore();}
  const read=f.artifacts.list.bind(f.artifacts);
  const missing=vi.spyOn(f.artifacts,"list").mockImplementation(async id=>(await read(id)).filter(record=>record.path!=="production/stages/final.json"));
  try{await expect(check(final)).rejects.toThrow();}finally{missing.mockRestore();}
  const bytes=await readFile(join(f.tasksRoot,f.run.task_id,publication.path));
  try{
   await writeFile(join(f.tasksRoot,f.run.task_id,publication.path),Buffer.from("changed movie"));
   await expect(check(final)).rejects.toThrow();
  }finally{await writeFile(join(f.tasksRoot,f.run.task_id,publication.path),bytes);}
  const sessionGet=f.entry.sessions.store.get.bind(f.entry.sessions.store);
  for(const mutation of ["caption","revision","clock","direct","auto"] as const){
   const substituted=vi.spyOn(f.entry.sessions.store,"get").mockImplementation(async id=>{
    const state=await sessionGet(id);if(!state)return state;
    if(state.document.work_kind!=="video")throw Error("expected video");
    if(mutation==="caption")state.document.shots[0]!.caption="changed caption";
    else if(mutation==="revision")state.document.revision++;
    else if(mutation==="clock")state.document.brief.output.duration_frames++;
    else state.session.execution_policy=mutation==="direct"?{schema_version:1,mode:"direct",submitted_input_revision:0}:{schema_version:1,mode:"interactive",auto_advance_through:"final"};
    return state;
   });
   try{await expect(check(final)).rejects.toThrow("drama_review_original_work");}finally{substituted.mockRestore();}
  }
  await f.checkpoints.save(rough);
  const review=(await reviews.reconcile(rough,signal))!;
  await f.tasks.saveRun({...f.run,status:"awaiting_review",review:{...review,checkpoint_digest:"e".repeat(64)}});
  await expect(check(rough)).rejects.toThrow("drama_review_original_confirmation");
  await f.tasks.saveRun({...f.run,status:"awaiting_review",review});
  const wrongProof=vi.spyOn(f.entry.sessions.store,"get").mockImplementation(async id=>{
   const state=await sessionGet(id);if(state?.pipeline_stage_review)state.pipeline_stage_review.operation_id="different_original";return state;
  });
  try{await expect(check(rough)).rejects.toThrow("drama_review_original_confirmation");}finally{wrongProof.mockRestore();}
  await expect(full.readCompletedWork(f.run.task_id,signal)).rejects.toThrow("pipeline_completed_work_unavailable");
  await expect(full.readQualityPublication(publication.owner_id,signal)).rejects.toThrow("quality_original_publication_unavailable");
 }finally{vi.restoreAllMocks();await f.close();}
},40000);
