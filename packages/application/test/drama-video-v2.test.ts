import {expect,it} from "vitest";
import {dramaVideoInputSchema,dramaVideoPreparedInputsSchema,dramaVideoBundleSchema} from "../src/creation/drama-video.js";
import {taskId} from "./dialogue-fixture.js";
import {json} from "./production-snapshot-fixture.js";
it("gates new generation at V2 and requires an explicit none driving variant",()=>{
 const input={schema_version:2,operation_id:"operation",task_id:taskId,snapshot:json({snapshot:true}),shot_id:"S2",route:"native"};
 expect(dramaVideoInputSchema.safeParse(input).success).toBe(true);expect(dramaVideoInputSchema.safeParse({...input,schema_version:1}).success).toBe(false);
 expect(dramaVideoPreparedInputsSchema.shape.driving.safeParse({kind:"none"}).success).toBe(true);
 expect(dramaVideoBundleSchema.shape.screenplay).toBeDefined();
});

import {DramaVideoService,dramaVideoPreparedInputsSchema as preparedSchema} from "../src/creation/drama-video.js";
import {deriveDialogueClock} from "../src/creation/dialogue-clock.js";
import {dramaVideoFixture} from "./drama-video-fixture.js";
import {digest} from "./production-snapshot-fixture.js";
import {binding} from "./dialogue-fixture.js";
const signal=new AbortController().signal;
it("sends the characterized fixed video parameters on silent first-frame generation and receipt replay", async () => {
 const f=await dramaVideoFixture(),node=f.plan.nodes.find(node=>node.requirement.id==="video_S1")!;
 const route=node.descriptor.routes.find(route=>route.id===node.route_id)!;
 Object.assign(route,{duration_parameter:"duration",duration_seconds:[4,5],request_parameters:{ratio:"adaptive",resolution:"1080p",generate_audio:false}});
 f.snapshot.capability_plan=json(f.plan);Object.assign(f.reference,json(f.snapshot));
 const service=new DramaVideoService(f.ports as never),receipt=await service.produce(f.input("S1"),signal);
 expect(f.requests[0]?.request.parameters).toEqual({duration:4,ratio:"adaptive",resolution:"1080p",generate_audio:false});
 expect(receipt.requested_native_duration_seconds).toBe(4);
 expect(receipt.range.duration_frames).toBe(f.clock.shots[0]!.duration_frames);
 expect(await service.produce(f.input("S1"),signal)).toEqual(receipt);
 expect(f.requests).toHaveLength(1);
});
async function dualFixture(listener=false,offscreen=false,samples=1601){
 const f=await dramaVideoFixture(),p=f.snapshot.performances,source=p[0]!,shot=p[1]!,script=f.prepared.screenplay.value,lines=script.scenes[0]!.utterances;
 lines.push({...lines[0]!,utterance_id:"line_A_reply",text:"again"});
 shot.visible_instance_ids=structuredClone(source.visible_instance_ids);shot.views=structuredClone(source.views);shot.start_states=structuredClone(source.start_states);shot.end_states=structuredClone(source.end_states);
 shot.speaker_targets=[{slot:"left",instance_id:"person_A"},{slot:"right",instance_id:"person_B"}];shot.dialogue_cues=[{utterance_id:"line_A",delivery:"on_screen"},{utterance_id:"line_B",delivery:listener?"narration":"on_screen"},{utterance_id:"line_A_reply",delivery:offscreen?"off_screen":"on_screen"}];p[2]!.dialogue_cues=[];p[2]!.speaker_targets=[];
 f.snapshot.dialogue=lines.map((line,index)=>{const actor=f.snapshot.characters.find(row=>row.role_id===line.role_id)!;return{...binding(line.role_id,index===0?samples:1601),utterance_id:line.utterance_id,utterance_digest:digest(line),character_binding_digest:digest(actor),voice:actor.voice!};});
 const clock=deriveDialogueClock({schema_version:1,output:{...f.clock.output,fps:{numerator:30000,denominator:1001}},lead_frames:9,tail_frames:9,shots:[{shot_id:"S1",duration_policy:"explicit",duration_frames:61,utterance_ids:[]},{shot_id:"S2",duration_policy:"auto",utterance_ids:shot.dialogue_cues.map(cue=>cue.utterance_id)},{shot_id:"S3",duration_policy:"explicit",duration_frames:60,utterance_ids:[]}],dialogue:f.snapshot.dialogue});Object.assign(f.clock,clock);
 const node=f.plan.nodes.find(node=>node.requirement.id==="video_S2")!;
 Object.assign(node.requirement,{route_id:"dual",driven_instances:[{slot:"left",instance_id:"person_A",subject:"human"},{slot:"right",instance_id:"person_B",subject:"human"}]});node.route_id="dual";
 node.descriptor={...node.descriptor,routes:[{id:"dual",subjects:["human"],inputs:["first_frame","driving_audio_left","driving_audio_right"].map(role=>({role,min:1,max:1,media_types:[role==="first_frame"?"image/png":"audio/wav"],max_bytes:64*1024*1024,streaming:false})),max_total_bytes:192*1024*1024,reference_derivation:false,lip_sync:"first-frame-dual-driving-audio",dialogue_mapping:{schema_version:1,provider_order:"meanwhile",target:"reference-image-left-right",required_instances:2,max_simultaneous_speakers:1,official_subjects:["human"],native_fps:"unknown",quality:"not-assessed"},duration_parameter:"duration_seconds",duration_seconds:[1,2,3,4,5]}]} as typeof node.descriptor;
 f.snapshot.screenplay=json(script);f.snapshot.clock=json(f.clock);f.snapshot.capability_plan=json(f.plan);Object.assign(f.reference,json(f.snapshot));
 return f;
}
it("dispatches sequential A/B/A with two explicit tracks and retains every canonical identity",async()=>{
 const f=await dualFixture(),service=new DramaVideoService(f.ports as never),receipt=await service.produce(f.input(),signal);
 expect(receipt.driving.kind).toBe("dual");if(receipt.driving.kind!=="dual")throw Error("expected dual");
 expect(receipt.driving.left.value.cues.map(cue=>cue.utterance_id)).toEqual(["line_A","line_A_reply"]);expect(receipt.driving.right.value.cues.map(cue=>cue.utterance_id)).toEqual(["line_B"]);
 expect(receipt.canonical_dialogue.map(cue=>cue.utterance_id)).toEqual(["line_A","line_B","line_A_reply"]);
 expect((f.requests[0]!.request.inputs as {kind:string}[]).map(row=>row.kind)).toEqual(["first_frame","driving_audio_left","driving_audio_right"]);
 expect(await service.produce(f.input(),signal)).toEqual(receipt);expect(f.requests).toHaveLength(1);
});
it("keeps a real listener silent and excludes the same role's off-screen cue",async()=>{
 const f=await dualFixture(true,true),receipt=await new DramaVideoService(f.ports as never).produce(f.input(),signal);
 if(receipt.driving.kind!=="dual")throw Error("expected dual");expect(receipt.driving.left.value.cues.map(row=>row.utterance_id)).toEqual(["line_A"]);expect(receipt.driving.right.value).toMatchObject({algorithm:"dialogue-silent-performance-1",cues:[]});expect(receipt.canonical_dialogue).toHaveLength(3);
});
it.each(["swap","second-canonical","clock","slot","task","voice","offscreen-mix"])("rejects %s before submit or during exact cold reuse",async defect=>{
 const f=await dualFixture(false,defect==="offscreen-mix"),service=new DramaVideoService(f.ports as never),prepare=f.ports.prepareInputs;
 if(defect==="second-canonical"){
  const receipt=await service.produce(f.input(),signal),changed=structuredClone(receipt);changed.canonical_dialogue[1]!.canonical_audio=changed.canonical_dialogue[0]!.canonical_audio;f.retained.set(receipt.id,changed);
  await expect(service.produce(f.input(),signal)).rejects.toThrow("drama_video_cached_receipt_mismatch");expect(f.requests).toHaveLength(1);return;
 }
 f.ports.prepareInputs=async(...args)=>{
  const prepared=preparedSchema.parse(await prepare(...args));if(prepared.driving.kind!=="dual")throw Error("expected dual");const {left,right}=prepared.driving;
  if(defect==="swap"){prepared.driving.left=right;prepared.driving.right=left;}
  if(defect==="clock")right.value.cues[0]!.offset_samples++;
  if(defect==="slot")right.target.slot="left";
  if(defect==="task")right.value.task_id=`task_${"b".repeat(26)}`;
  if(defect==="voice")right.value.character_binding_digest="f".repeat(64);
  if(defect==="offscreen-mix"){if(left.value.algorithm!=="dialogue-performance-audio-2")throw Error("expected voiced track");left.value.cues.push({utterance_id:"line_A_reply",source_digest:f.snapshot.dialogue[2]!.canonical_audio.digest,offset_samples:f.clock.placements[2]!.offset_samples,speech_samples:1601});}
  right.receipt=json(right.value);left.receipt=json(left.value);return prepared;
 };
 await expect(service.produce(f.input(),signal)).rejects.toThrow("drama_video_driving_clock_mismatch");expect(f.requests).toHaveLength(0);
});
it("rejects missing original screenplay and a corrupted second measured canonical binding",async()=>{
 const f=await dualFixture();f.snapshot.dialogue[1]!.canonical_audio={...f.snapshot.dialogue[0]!.canonical_audio};Object.assign(f.reference,json(f.snapshot));
 await expect(new DramaVideoService(f.ports as never).produce(f.input(),signal)).rejects.toThrow();expect(f.requests).toHaveLength(0);
 const g=await dualFixture();g.prepared.screenplay.value.scenes[0]!.utterances[1]!.text="forged";
 await expect(new DramaVideoService(g.ports as never).produce(g.input(),signal)).rejects.toThrow("drama_video_frozen_input_mismatch");expect(g.requests).toHaveLength(0);
});
it("rejects capability target instances that differ from the actual frozen storyboard intent",async()=>{
 const f=await dualFixture(),node=f.plan.nodes.find(row=>row.requirement.id==="video_S2")!;
 Object.assign(node.requirement,{driven_instances:[{slot:"left",instance_id:"stranger",subject:"human"},{slot:"right",instance_id:"person_B",subject:"human"}]});f.snapshot.capability_plan=json(f.plan);Object.assign(f.reference,json(f.snapshot));
 await expect(new DramaVideoService(f.ports as never).produce(f.input(),signal)).rejects.toThrow("drama_video_target_capacity");expect(f.requests).toHaveLength(0);
});
it("rejects overlapping speaker placements before either track or provider submission",async()=>{
 const f=await dualFixture();f.clock.placements[1]!.offset_samples=f.clock.placements[0]!.offset_samples;f.snapshot.clock=json(f.clock);Object.assign(f.reference,json(f.snapshot));
 await expect(new DramaVideoService(f.ports as never).produce(f.input(),signal)).rejects.toThrow("shot_dialogue_measured_clock_mismatch");expect(f.inputs.size).toBe(0);expect(f.requests).toHaveLength(0);
});

import {waveSpeedModels} from "../../provider-adapters/src/wavespeed/catalog.js";
import {waveSpeedProductionCapability} from "../../provider-adapters/src/wavespeed/production-capability.js";
async function fallbackFixture(samples=1601){const f=await dualFixture(false,false,samples),base=f.plan.nodes.find(row=>row.requirement.id==="video_S2")!;const primary=waveSpeedModels()[0]!,backup=waveSpeedModels()[1]!;const selection={provider_id:"wavespeed",profile_id:`provider_profile_${"w".repeat(26)}`,model_id:primary.model_id};const primaryDescriptor=waveSpeedProductionCapability(primary)!;base.descriptor=primaryDescriptor as never;base.route_id=primaryDescriptor.routes[0]!.id;Object.assign(base.requirement,{selection,route_id:base.route_id});const fallback=structuredClone(base);fallback.requirement.id="vf_S2";fallback.requirement.selection={...selection,model_id:backup.model_id};fallback.descriptor=waveSpeedProductionCapability(backup)! as never;f.plan.nodes.push(fallback);f.snapshot.capability_plan=json(f.plan);Object.assign(f.reference,json(f.snapshot));return f;}
it("switches exactly once after settled original405 and authenticates the same decision on cache read",async()=>{const f=await fallbackFixture(),generate=f.ports.generate;let failed=false;const primary={call_id:`provider_${"a".repeat(48)}`,request_digest:"b".repeat(64),result_ref:json({originalFailure:true})};Object.assign(f.ports,{readPrimaryOutcome:async()=>failed?{kind:"eligible-refusal",primary}:{kind:"absent"}});f.ports.generate=async request=>{if(request.request.selection&&((request.request.selection as any).model_id as string).includes("longcat")){f.requests.push(request);failed=true;throw Error("actual refused");}return generate(request);};const service=new DramaVideoService(f.ports as never),receipt=await service.produce(f.input(),signal);expect(f.requests).toHaveLength(2);expect(receipt.fallback).toEqual({schema_version:1,reason:"model-endpoint-post-not-allowed",primary});expect(receipt.requests).toHaveLength(1);expect(receipt.requests[0]!.key).toBe(f.requests[1]!.key);expect(await service.produce(f.input(),signal)).toEqual(receipt);expect(f.requests).toHaveLength(2);});
it.each(["recover-original","failed-unavailable"])("never switches on%s or thrown error classification",async kind=>{const f=await fallbackFixture();Object.assign(f.ports,{readPrimaryOutcome:async()=>({kind})});f.ports.generate=async request=>{f.requests.push(request);throw Error("405 model unavailable");};await expect(new DramaVideoService(f.ports as never).produce(f.input(),signal)).rejects.toThrow();expect(f.requests.length).toBe(kind==="failed-unavailable"?0:1);});

it("selects one actual backup after auto measured speech exceeds64seconds and rejects a forged cache decision",async()=>{const f=await fallbackFixture(64*48000+1);let reads=0;Object.assign(f.ports,{readPrimaryOutcome:async()=>{reads++;return{kind:"absent"};}});f.ports.probe=async()=>({schema_version:1,stream_index:0,time_base:{numerator:1,denominator:30},duration_ticks:"3600",decoded_frames:"3600"});const service=new DramaVideoService(f.ports as never),receipt=await service.produce(f.input(),signal);expect(receipt.fallback).toEqual({schema_version:1,reason:"primary-duration-out-of-range"});expect(f.requests).toHaveLength(1);expect((f.requests[0]!.request.selection as any).model_id).toBe("wavespeed-ai/infinitetalk/multi");expect(reads).toBe(1);expect(await service.produce(f.input(),signal)).toEqual(receipt);const forged=structuredClone(receipt);delete forged.fallback;f.retained.set(receipt.id,forged);await expect(service.produce(f.input(),signal)).rejects.toThrow("drama_video_cached_receipt_mismatch");expect(f.requests).toHaveLength(1);});

it("resumes the deterministic backup after an accepted UNKNOWN without rerunning primary",async()=>{const f=await fallbackFixture(),generate=f.ports.generate,primary={call_id:`provider_${"c".repeat(48)}`,request_digest:"b".repeat(64),result_ref:json({originalFailure:true})};let refused=false,backupUnknown=false;Object.assign(f.ports,{readPrimaryOutcome:async()=>refused?{kind:"eligible-refusal",primary}:{kind:"absent"}});f.ports.generate=async request=>{if(((request.request.selection as any).model_id as string).includes("longcat")){f.requests.push(request);refused=true;throw Error("actual refused");}if(!backupUnknown){f.requests.push(request);backupUnknown=true;throw Error("original backup UNKNOWN");}return generate(request);};await expect(new DramaVideoService(f.ports as never).produce(f.input(),signal)).rejects.toThrow("original backup UNKNOWN");const receipt=await new DramaVideoService(f.ports as never).produce(f.input(),signal);expect(f.requests).toHaveLength(3);expect(f.requests[1]).toEqual(f.requests[2]);expect(receipt.requests[0]!.key).toBe(f.requests[1]!.key);expect(receipt.fallback?.reason).toBe("model-endpoint-post-not-allowed");});

it.each(["400","422","auth","quota","missing-key","disabled","local-unsent"])("preserves %s without deriving fallback from thrown text",async reason=>{const f=await fallbackFixture();let reads=0;Object.assign(f.ports,{readPrimaryOutcome:async()=>{reads++;return{kind:"absent"};}});const error=Error(`${reason}:405 model unavailable`);f.ports.generate=async request=>{f.requests.push(request);throw error;};await expect(new DramaVideoService(f.ports as never).produce(f.input(),signal)).rejects.toBe(error);expect(f.requests).toHaveLength(1);expect(reads).toBe(2);});
it("does not switch after a cancelled primary even when original refusal later settles",async()=>{const f=await fallbackFixture(),abort=new AbortController();let reads=0;Object.assign(f.ports,{readPrimaryOutcome:async()=>{reads++;return{kind:"absent"};}});f.ports.generate=async request=>{f.requests.push(request);abort.abort();throw Error("primary stopped");};await expect(new DramaVideoService(f.ports as never).produce(f.input(),abort.signal)).rejects.toThrow("primary stopped");expect(f.requests).toHaveLength(1);expect(reads).toBe(1);});
it("does not interpret another legal primary as fallback when no backup is configured",async()=>{const f=await dramaVideoFixture();f.snapshot.performances[1]!.shot_id="fallback_S1";f.snapshot.storyboards[1]!.shot_id="fallback_S1";f.clock.shots[1]!.shot_id="fallback_S1";for(const placement of f.clock.placements)if(placement.shot_id==="S2")placement.shot_id="fallback_S1";f.plan.nodes.find(row=>row.requirement.id==="video_S2")!.requirement.id="video_fallback_S1";f.snapshot.clock=json(f.clock);f.snapshot.capability_plan=json(f.plan);Object.assign(f.reference,json(f.snapshot));const input={...f.input("S1"),snapshot:f.reference};const service=new DramaVideoService(f.ports as never),receipt=await service.produce(input,signal);expect(receipt.fallback).toBeUndefined();expect(await service.produce(input,signal)).toEqual(receipt);expect(f.requests).toHaveLength(1);});
