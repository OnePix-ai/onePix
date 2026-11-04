import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import {expect,it} from "vitest";
import {PipelineRunner} from "@onepix/pipelines";
import {productionSnapshotSchema,type ExecutionPolicyV1} from "@onepix/domain";
import {dialogueClockSchema} from "@onepix/application";
import {inspectDialogueWav} from "@onepix/media/node";
import {DesktopPipelineTerminalOwner} from "../../../../packages/node-engine/src/internal/utility/composition/pipeline-terminal-owner.js";
import {NativeDramaEvidenceReaders} from "../../../../packages/node-engine/src/internal/utility/short-drama/evidence-readers.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {dramaCreationFlowFixture} from "./drama-creation-flow-fixture.js";

const unavailable=!process.env.ONEPIX_STANDARD_CHROMIUM_EXECUTABLE||!process.env.ONEPIX_STANDARD_RENDER_ASSETS_ROOT;
const subjects:[string,{category:"human"|"animal";look?:"cartoon"|"photorealistic"}][]=[
 ["human",{category:"human"}],["cartoon animals",{category:"animal",look:"cartoon"}],["realistic animals",{category:"animal",look:"photorealistic"}],
];
const policies:[string,ExecutionPolicyV1][]=[
 ["direct",{schema_version:1,mode:"direct",submitted_input_revision:0}],["approved plan",{schema_version:1,mode:"plan_review",approved_plan_revision:0}],["interactive",{schema_version:1,mode:"interactive"}],
];
const scenarios=subjects.flatMap(([subject,dialogue])=>policies.map(([mode,policy])=>[`${subject}/${mode}`,dialogue,policy] as [string,typeof dialogue,ExecutionPolicyV1]));

it.skipIf(unavailable).each(scenarios)("composes continuous A/B/A and two reactions using controlled %s",async(_name,dialogue,policy)=>{
 const retention={dialogue,retainOnClose:false},f=await dramaCreationFlowFixture(policy,retention),signal=new AbortController().signal;
 try{
  if("kind"in f.admission.request)throw Error("Original short-drama required");
  const runner=new PipelineRunner({terminalCapture:new DesktopPipelineTerminalOwner({root:f.root,tasksRoot:f.tasksRoot,tasks:f.tasks,workspaces:f.workspaces,checkpoints:f.checkpoints,artifacts:f.artifacts,creationAuthority:f.authority}),clock:f.clock,checkpointStore:f.checkpoints,requestHasher:{hash:async value=>productionDigest(value)},pipelineEventSink:{emit:async event=>{f.events.push({kind:"pipeline",event});}},traceSink:{emit:async()=>{}},sleeper:{sleep:async()=>{throw Error("No hidden retry");}}});
  const params={taskId:f.admission.task_id,definition:f.created.definition,services:f.created.services,signal},reviews:string[]=[];
  let result=await runner.run({...params,input:f.admission.request.input});
  const resumed:(typeof result)[]=[],resumeObservations:{stage:string;kind:"producer"|"phase";run_status:string}[]=[],kernelStatuses:string[]=[];
  const producerResume=f.entry.dependencies.producerStageResume,phaseResume=f.entry.dependencies.phaseResume;
  if(!producerResume||!phaseResume)throw Error("Original native resume authorities required");
  const observeResume=async(stage:string|undefined,kind:"producer"|"phase")=>{if(!stage)throw Error("Original review stage required");const waiting=await f.tasks.loadRun(f.admission.task_id);expect(waiting?.status).toBe("awaiting_review");resumeObservations.push({stage,kind,run_status:waiting!.status});};
  f.entry.dependencies.producerStageResume=async(id,state,active)=>{await observeResume(state.pipeline_stage_review?.stage,"producer");await producerResume(id,state,active);expect((await f.tasks.loadRun(f.admission.task_id))?.status).toBe("awaiting_review");};
  f.entry.dependencies.phaseResume=async(id,state,active)=>{await observeResume(state.production_phase?.review.stage,"phase");await phaseResume(id,state,active);expect((await f.tasks.loadRun(f.admission.task_id))?.status).toBe("awaiting_review");};
  f.setResume(async taskId=>{
   expect(taskId).toBe(f.admission.task_id);const waiting=await f.tasks.loadRun(taskId);expect(waiting?.status).toBe("awaiting_review");kernelStatuses.push(waiting!.status);
   // The public entry has now authenticated the confirmed original review. The owned kernel may resume it.
   await f.tasks.saveRun({...f.run,status:"running"});const next=await runner.resume(params);
   if(next.status!=="completed"&&next.status!=="awaiting_review")throw Error(`Original interactive resume failed: ${JSON.stringify(next)}`);
   await f.tasks.saveRun({...f.run,status:next.status==="completed"?"completed":"awaiting_review",...(next.status==="awaiting_review"?{review:next.review}:{})});resumed.push(next);
  });
  while(result.status==="awaiting_review"){
   expect(policy.mode).toBe("interactive");expect(reviews.length).toBeLessThan(8);reviews.push(result.review.stage);
   await f.tasks.saveRun({...f.run,status:"awaiting_review",review:result.review});
   const state=(await f.entry.sessions.get(f.admission.task_session_id))!;
   expect(state.session.pending_review?.stage).toBe(result.review.stage);
   if(result.review.stage==="brief"||result.review.stage==="script")expect([f.calls.image.length,f.calls.speech.length,f.calls.video.length]).toEqual([0,0,0]);
   await f.entry.sessions.confirmReview({task_session_id:f.admission.task_session_id,expected_revision:state.revision,operation_id:`controlled_dialogue_confirm_${reviews.length}`,stage:result.review.stage,document_revision:state.document.revision});
   await f.entry.resume(f.admission.task_id,f.admission.task_session_id);const next=resumed.pop();if(!next)throw Error("Original kernel resume result missing");result=next;
  }
  expect(result.status,JSON.stringify(result)).toBe("completed");if(result.status!=="completed")throw Error("Controlled dialogue did not complete");
  if(policy.mode==="interactive"){
   expect(reviews).toEqual(["brief","script","storyboard","assets","rough_cut","final"]);expect(resumeObservations.map(row=>row.stage)).toEqual(reviews);expect(resumeObservations.map(row=>row.kind)).toEqual(["producer","producer","phase","producer","producer","producer"]);expect(resumeObservations.map(row=>row.run_status)).toEqual(reviews.map(()=>"awaiting_review"));expect(kernelStatuses).toEqual(reviews.map(()=>"awaiting_review"));console.info("Native review resume boundaries",JSON.stringify(resumeObservations));
  }else{expect(reviews).toEqual([]);expect(resumeObservations).toEqual([]);expect(kernelStatuses).toEqual([]);}
  await f.tasks.saveRun({...f.run,status:"completed"});
  await f.entry.controller.recover(f.admission.task_session_id,f.admission.operation_id);
  expect((await f.entry.sessions.get(f.admission.task_session_id))!.operations.find(row=>row.id===f.admission.operation_id)!.status).toBe("succeeded");
  expect(f.calls.image).toHaveLength(10);expect(f.calls.speech.map(row=>row.voice)).toEqual(["A","B","A"]);expect(f.calls.video).toHaveLength(3);
  expect(f.calls.video.map(row=>row.inputs.map((input:{kind:string})=>input.kind))).toEqual([["first_frame"],["first_frame","driving_audio_left","driving_audio_right"],["first_frame"]]);
  const json=async(ref:Parameters<typeof f.resources.resolve>[0])=>JSON.parse(new TextDecoder().decode((await f.resources.resolve(ref,signal)).bytes));
  const snapshot=productionSnapshotSchema.parse(await json(result.output.snapshot)),clock=dialogueClockSchema.parse(await json(snapshot.clock));
  expect(clock.output).toMatchObject({width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:390});expect(result.output.media_summary.streams.find(stream=>stream.codec_type==="video")).toMatchObject({width:1080,height:1920,r_frame_rate:"30/1"});
  expect(snapshot.performances.map(row=>row.dialogue_cues.map(cue=>cue.utterance_id))).toEqual([[],["line_A","line_B","line_A_reply"],[]]);
  const bundle=await new NativeDramaEvidenceReaders(f.options).readProduction(f.admission.task_id,signal),driving=bundle.receipts[1]!.driving;
  expect(driving.kind).toBe("dual");if(driving.kind!=="dual")throw Error("Dual track required");
  expect(driving.left.target).toMatchObject({width:1080,height:1920});expect(driving.right.target).toMatchObject({width:1080,height:1920});
  for(const track of [driving.left,driving.right]){
   const decoded=inspectDialogueWav((await f.resources.resolve(track.resource,signal)).bytes),expected=new Int16Array(decoded.samples);
   for(const cue of track.value.cues){const binding=bundle.inputs.dialogue.find(row=>row.utterance_id===cue.utterance_id)!,record=f.options.manifest.resolve(binding.canonical_audio)!;expected.set(inspectDialogueWav((await f.artifacts.getVerified(record))!).pcm,cue.offset_samples);}
   expect(decoded.pcm).toEqual(expected);
  }
  expect(driving.left.value.cues.map(cue=>cue.utterance_id)).toEqual(["line_A","line_A_reply"]);expect(driving.right.value.cues.map(cue=>cue.utterance_id)).toEqual(["line_B"]);
  const work=await f.full.readCompletedWork(f.admission.task_id,signal),captions=work.shots[1]!.dialogue_captions!.cues;
  expect(work.shots.map(shot=>shot.dialogue_captions?.cues.length)).toEqual([0,3,0]);expect(captions.map(cue=>cue.utterance_id)).toEqual(["line_A","line_B","line_A_reply"]);
  expect(captions.map(cue=>({start_frame:cue.start_frame,duration_frames:cue.duration_frames}))).toEqual(clock.placements.map(cue=>({start_frame:cue.offset_frames,duration_frames:cue.duration_frames})));
  expect(work.audio_tracks.flatMap(track=>track.clips.map(clip=>clip.dialogue_binding?.utterance_id))).toEqual(["line_A","line_A_reply","line_B"]);
  expect(work.audio_tracks.some(track=>track.role==="source")).toBe(false);expect(work.shots.every(shot=>shot.visual_motion?.kind==="native_video")).toBe(true);
  const counts=[f.calls.image.length,f.calls.speech.length,f.calls.video.length];expect((await f.entry.lookup(f.admission)).status).toBe("succeeded");await f.full.readCompletedWork(f.admission.task_id,signal);expect([f.calls.image.length,f.calls.speech.length,f.calls.video.length]).toEqual(counts);
  const assessment=await json(result.output.assessment);expect(assessment.human.status).toBe("not-assessed");expect(assessment.perceptual.status).toBe("not-assessed");
 }catch(error){retention.retainOnClose=true;await writeFile(join(f.h.root,"controlled-dialogue-failure.json"),JSON.stringify({message:error instanceof Error?error.message:String(error),stack:error instanceof Error?error.stack:undefined},null,2));console.info("Retained controlled dialogue flow:",f.h.root,error instanceof Error?error.message:String(error));throw error;}finally{await f.close();}
},600_000);

// The same nine combinations also check admission and preflight before any media effect.
const contractMatrix=subjects.flatMap(([subject,dialogue])=>policies.map(([mode,policy])=>({name:`${subject}/${mode}`,dialogue,policy})));
it.each(contractMatrix)("retains original policy, all cues and zero paid effects at preflight: $name",async({dialogue,policy})=>{
 const f=await dramaCreationFlowFixture(policy,{dialogue}),signal=new AbortController().signal;
 try{
  if("kind"in f.admission.request)throw Error("Original short-drama required");
  expect(f.entry.dependencies.productionPhase?.verify).toBeTypeOf("function");expect(f.entry.dependencies.completedWork).toBeTypeOf("function");expect(f.entry.dependencies.producerStageResume).toBeTypeOf("function");expect(f.entry.dependencies.phaseResume).toBeTypeOf("function");
  const context=await f.created.definition.createContext(f.admission.request.input as never,{taskId:f.admission.task_id} as never);
  const {pipelineCheckpointSchema}=await import("@onepix/domain");await f.checkpoints.save(pipelineCheckpointSchema.parse({schema_version:1,task_id:f.admission.task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",completed_stage:null,next_stage:"setup_environment",request_sha256:f.admission.input_digest,original_request:f.admission.request,context,external_task_refs:{},updated_at:f.clock.now().toISOString()}));
  await f.created.services.drama.preflight(context,signal,{} as never);
  expect((await f.entry.sessions.get(f.admission.task_session_id))!.session.execution_policy).toEqual(policy);
  expect(context.input.shots.map(shot=>shot.dialogue_cues.map(cue=>cue.utterance_id))).toEqual([[],["line_A","line_B","line_A_reply"],[]]);
  expect(context.input.shots[1]!.speaker_targets).toEqual([{slot:"left",instance_id:"person_A"},{slot:"right",instance_id:"person_B"}]);
  const {canAdvanceCreationStage}=await import("@onepix/domain");expect(canAdvanceCreationStage(policy,"script",0)).toBe(policy.mode!=="interactive");expect(canAdvanceCreationStage({schema_version:1,mode:"plan_review",approved_plan_revision:null},"script",0)).toBe(false);
  expect([f.calls.image.length,f.calls.speech.length,f.calls.video.length]).toEqual([0,0,0]);
 }finally{await f.close();}
},60_000);
