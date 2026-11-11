import {unavailableDramaGenerationAuthority} from "./drama-services-fixture.js";
import {join} from "node:path";
import {FsTaskWorkspaceStore,FilePipelineRunCompositionStore} from "@onepix/persistence";
import {DesktopProductionPhaseService} from "../../../../packages/node-engine/src/internal/utility/composition/production-phase.js";
import {rm} from "node:fs/promises";
import {dialogueAudioBindingSchema,pipelineCheckpointSchema} from "@onepix/domain";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {shortDramaPipelineInputSchema} from "@onepix/application";
import {encodeDialogueWav} from "@onepix/media/node";
import {expect,it} from "vitest";
import {NativeDramaSnapshotOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/snapshot-production.js";
import {NativeDramaPhaseSources} from "../../../../packages/node-engine/src/internal/utility/short-drama/phase-sources.js";
import {NativeDramaEvidenceReaders} from "../../../../packages/node-engine/src/internal/utility/short-drama/evidence-readers.js";
import {NativeDramaDialogueOwner,type NativeDramaDialogueRecovery} from "../../../../packages/node-engine/src/internal/utility/short-drama/dialogue-owner.js";
import {NativeDramaStoryboardOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/storyboard-production.js";
import {NativeProductionStageStore} from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import {NativeProductionFiles,productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {retainDramaEnvironment} from "../../../../packages/node-engine/src/internal/utility/short-drama/environment.js";
import {dramaStoryboardHostFixture} from "./drama-storyboard-host-fixture.js";
import {harness} from "../../../../packages/media/test/composition-fixture.js";
const signal=new AbortController().signal;

it("rechecks retained recording provenance through the cold storyboard phase reader",async()=>{
 const {f,options}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission;
 if("kind" in admission.request)throw Error("pipeline");
 const input=shortDramaPipelineInputSchema.parse(admission.request.input);
 if(input.screenplay.kind!=="inline")throw Error("screenplay");
 input.video.dialogue_route="voiceover";input.video.route_id="first-frame";
 Object.assign(input.shots[2]!,{duration_policy:"explicit",duration_frames:126});
 const original_task_id=`task_${"o".repeat(26)}`;
 input.dialogue_recovery={schema_version:1,original_task_id,decisions:[{utterance_id:"line_A",kind:"reuse"},
  {utterance_id:"line_B",kind:"subtitle_only"}],padding:[]};
 admission.request.input=JSON.parse(JSON.stringify(shortDramaPipelineInputSchema.parse(input)));
 admission.series_parent={task_id:original_task_id,operation_id:"controlled_root",identity_digest:"a".repeat(64),
  plan:await options.resources.putJson(original_task_id,{root:true},signal),node_id:"episode_fixture"};
 admission.input_digest=productionDigest(admission.request);
 admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
 const files=new NativeProductionFiles({...options,task_id:admission.task_id,admit:async()=>{}});
 const verifyCalls:string[]=[];
 const dialogueRecovery:NativeDramaDialogueRecovery={
  assertCurrent:async()=>{},
  reuse:async(_admission,value)=>{
   const canonical_audio=(await files.putArtifact(encodeDialogueWav(new Int16Array(115200),48000),"audio","wav",signal)).artifact;
   const generation_receipt=await files.putJson({kind:"drama-speech-reuse",original_task_id},signal);
   return dialogueAudioBindingSchema.parse({schema_version:1,utterance_id:value.utterance.utterance_id,
    utterance_digest:productionDigest(value.utterance),character_binding_digest:productionDigest(value.character),voice:value.character.voice,
    canonical_audio,generation_receipt,measurement:{sample_rate:48000,channels:1,samples:115200}});
  },
  verify:async(_admission,binding)=>{verifyCalls.push(binding.utterance_id);},
 };
 await retainDramaEnvironment(options,admission,options.lease,input.screenplay.value,signal);
 const dialogue=new NativeDramaDialogueOwner({...f.options,dialogueRecovery});
 const storyboards=new NativeDramaStoryboardOwner({...options,dialogue});
 const prepared=await new NativeDramaSnapshotOwner({...options,storyboards,dialogueRecovery}).prepare(admission,signal);
 const stages=new NativeProductionStageStore({...options,admission}),context={schema_version:2,task_id:admission.task_id,
  input:admission.request.input,screenplay:prepared.snapshot.screenplay,assets:prepared.document.production!.assets_manifest,
  dialogue:await stages.read("dialogue",signal),storyboards:await stages.read("storyboards",signal),snapshot:null,
  provider_snapshot:{provider_snapshot_id:options.lease.snapshot_id,provider_snapshot_sha256:options.lease.snapshot_id.slice("provider_snapshot_".length)}};
 const checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id:admission.task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",
  completed_stage:"plan_storyboards",next_stage:"prepare_production",request_sha256:admission.input_digest,original_request:admission.request,
  context,external_task_refs:{},updated_at:"2026-10-21T00:00:00Z"});
 const h=await harness();
 try{
  const cold=new NativeDramaEvidenceReaders({...f.f.f.hostOptions,dialogueRecovery,authenticateGeneration:unavailableDramaGenerationAuthority,
   composition:()=>({sourceAuthority:options.authority,fullPipeline:{options:{runtime:h.runtime,utilityRoot:h.root}}}) as never,
   standardTaskServices:{create:()=>{throw Error("Readonly evidence must not construct SDK services");}} as never,audio:f.options.audio as never});
  verifyCalls.length=0;
  const result=await cold.preparation.read(checkpoint,signal);
  expect(verifyCalls).toEqual(["line_A"]);
  expect(result.sources.map(row=>row.artifact.kind).sort()).toEqual(["audio","image","image","image"]);
  expect(result.document.shots[2]!.dialogue_captions?.cues[0]).toMatchObject({utterance_id:"line_B",start_frame:0,duration_frames:126});
  expect(f.requests).toHaveLength(0);
 }finally{await rm(h.root,{recursive:true,force:true});}
},60_000);
it("projects real short-drama storyboard sources and both canonical audio tracks into the shared phase kernel without model effects",async()=>{
 const h=await harness();try{const {f,options,owner:storyboards}=await dramaStoryboardHostFixture(),snapshots=new NativeDramaSnapshotOwner({...options,storyboards}),prepared=await snapshots.prepare(f.f.f.f.admission,signal),admission=f.f.f.f.admission,context={schema_version:2,task_id:admission.task_id,input:"kind"in admission.request?{}:admission.request.input,screenplay:prepared.snapshot.screenplay,assets:prepared.document.production!.assets_manifest,dialogue:await options.resources.putJson(admission.task_id,{unused:true},signal),storyboards:undefined,snapshot:null,provider_snapshot:{provider_snapshot_id:options.lease.snapshot_id,provider_snapshot_sha256:options.lease.snapshot_id.slice("provider_snapshot_".length)}};
 const {NativeProductionStageStore}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/records.js"),stages=new NativeProductionStageStore({...options,admission});Object.assign(context,{dialogue:await stages.read("dialogue",signal),storyboards:await stages.read("storyboards",signal)});const checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id:admission.task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",completed_stage:"plan_storyboards",next_stage:"prepare_production",request_sha256:admission.input_digest,original_request:admission.request,context,external_task_refs:{},updated_at:"2026-10-21T00:00:00Z"}),owner=new NativeDramaPhaseSources({...options,snapshots,runtime:h.runtime,utilityRoot:h.root}),result=await owner.read(checkpoint,signal);expect(result.draft.pipeline_id).toBe("short-drama");expect(result.draft.narration_requested).toBe(false);expect(result.draft.output.duration_frames).toBe(276);expect(result.sources.map(row=>row.artifact.kind).sort()).toEqual(["audio","audio","image","image","image"]);expect(result.sources.every(row=>row.record.task_id===admission.task_id)).toBe(true);expect(f.f.f.submits()).toBe(10);expect(f.requests).toHaveLength(2);
 const {retainDramaEnvironment}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/environment.js"),{NativeDramaEvidenceReaders}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/evidence-readers.js");const {NativeDramaScreenplayOwner}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/screenplay-owner.js"),screenplay=await new NativeDramaScreenplayOwner(options).resolve(admission,signal);await retainDramaEnvironment(options,admission,options.lease,screenplay.value,signal);
 const cold=new NativeDramaEvidenceReaders({...f.f.f.hostOptions,authenticateGeneration:unavailableDramaGenerationAuthority,composition:()=>({sourceAuthority:options.authority,fullPipeline:{options:{runtime:h.runtime,utilityRoot:h.root}}}) as never,standardTaskServices:{create:()=>{throw Error("Readonly history must not construct SDK services");}} as never,audio:f.options.audio as never});expect(await cold.preparation.read(checkpoint,signal)).toEqual(result);expect(f.f.f.submits()).toBe(10);expect(f.requests).toHaveLength(2);
 const tasksRoot=join(h.root,"phase-tasks"),root=join(h.root,"phase-owners"),workspaces=new FsTaskWorkspaceStore(tasksRoot),now="2026-10-21T00:00:00Z";await workspaces.create({schema_version:1,task_id:admission.task_id,display_title:"受控短剧",output_policy:"global",created_at:now,updated_at:now});const phase=new DesktopProductionPhaseService({root,tasksRoot,workspaces,checkpoints:{load:async()=>checkpoint},tasks:{loadRun:async()=>({schema_version:1,task_id:admission.task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",origin:{kind:"creation",operation_id:admission.operation_id,task_session_id:admission.task_session_id},provider_invocation_scope:"direct",status:"running",created_at:now,updated_at:now})},creationAuthority:options.authority,resources:options.resources,artifacts:options.artifacts,runtime:h.runtime,utilityRoot:h.root,composition:{compose:async()=>{throw Error("No style preview renderer configured in this focused test");}},dramaPreparation:owner} as never),preparation=await phase.prepare(result.draft,signal);expect(preparation.draft).toEqual(prepared.document);expect(preparation.status).toBe("unavailable");const saved=await new FilePipelineRunCompositionStore(root).get(`pipeline_${(await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js")).productionDigest({task_id:admission.task_id,created_at:now,pipeline_id:"short-drama",pipeline_version:"1.0.0",provider_invocation_scope:"direct",origin:{kind:"creation",operation_id:admission.operation_id,task_session_id:admission.task_session_id}})}_storyboard`);expect(saved?.run.pipeline_id).toBe("short-drama");expect(saved?.phase.kind).toBe("storyboard");expect(saved?.sources).toHaveLength(5);
 await expect(owner.read({...checkpoint,request_sha256:"f".repeat(64)},signal)).rejects.toThrow("drama_phase_original_checkpoint");expect(f.f.f.submits()).toBe(10);
 }finally{await rm(h.root,{recursive:true,force:true});}
});
