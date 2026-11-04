import {expect,it,beforeAll,afterAll} from "vitest";
import {createHash} from "node:crypto";
import {mkdtemp,realpath,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {FfmpegRuntimeResolver,type VerifiedFfmpegRuntime} from "../src/node/index.js";
import {DialogueDrivingAudioProcessor,encodeDialogueWav,inspectDialogueWav} from "../src/node/dialogue-driving-audio.js";
import {binding,character,taskId,fps} from "../../application/test/dialogue-fixture.js";
let root:string,runtime:VerifiedFfmpegRuntime;
const signal=new AbortController().signal,sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex"),correlation_id=`correlation_${"a".repeat(26)}`;
beforeAll(async()=>{root=await realpath(await mkdtemp(join(tmpdir(),"onepix-dialogue-")));runtime=await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:resolve(".")});});
afterAll(async()=>{if(root)await rm(root,{force:true,recursive:true});});
it.each([115200,172800])("pads measured canonical speech exactly once without changing any speech sample (%s)",async samples=>{
 const pcm=new Int16Array(samples).fill(1200),bytes=encodeDialogueWav(pcm,48000),audio=binding(samples===115200?"A":"B",samples);audio.canonical_audio.digest=sha(bytes);
 const result=await new DialogueDrivingAudioProcessor({resolveRuntime:async()=>runtime,utilityRoot:root}).prepare({schema_version:1,binding:audio,bytes,shot_id:"S2",duration_frames:samples===115200?90:126,offset_frames:9,fps,correlation_id},signal);
 const inspected=inspectDialogueWav(result.bytes);expect(inspected.samples).toBe(samples+28800);expect(inspected.pcm.slice(0,14400).every(value=>value===0)).toBe(true);expect(inspected.pcm.slice(14400,14400+samples)).toEqual(pcm);expect(inspected.pcm.slice(14400+samples).every(value=>value===0)).toBe(true);
 expect(result.receipt).toMatchObject({leading_samples:14400,speech_samples:samples,trailing_samples:14400,output_samples:samples+28800,source_digest:sha(bytes),output_digest:sha(result.bytes)});
});
it("normalizes non-48k audio using actual decoded output samples before deriving a driving clock",async()=>{
 const bytes=encodeDialogueWav(new Int16Array(24001).fill(1000),24000),processor=new DialogueDrivingAudioProcessor({resolveRuntime:async()=>runtime,utilityRoot:root});
 const result=await processor.canonicalize({task_id:taskId,bytes,source_digest:sha(bytes),correlation_id},signal);expect(result.measurement).toEqual({sample_rate:48000,samples:48002,channels:1});expect(inspectDialogueWav(result.bytes).samples).toBe(48002);expect(result.receipt.source_digest).toBe(sha(bytes));
});
it("refuses altered sources, unsafe durations, music fields and speech truncation",async()=>{
 const bytes=encodeDialogueWav(new Int16Array(115200),48000),audio=binding("A"),processor=new DialogueDrivingAudioProcessor({resolveRuntime:async()=>runtime,utilityRoot:root}),request={schema_version:1,binding:audio,bytes,shot_id:"S2",duration_frames:90,offset_frames:9,fps,correlation_id};
 await expect(processor.prepare(request,signal)).rejects.toThrow("dialogue_audio_digest");audio.canonical_audio.digest=sha(bytes);
 await expect(processor.prepare({...request,duration_frames:60},signal)).rejects.toThrow("dialogue_audio_duration");await expect(processor.prepare({...request,music:audio.canonical_audio},signal)).rejects.toThrow();
});
it("records exact global frame phase for fractional-rate driving padding",async()=>{
 const bytes=encodeDialogueWav(new Int16Array(115200).fill(1200),48000),audio=binding("A");audio.canonical_audio.digest=sha(bytes);
 const result=await new DialogueDrivingAudioProcessor({resolveRuntime:async()=>runtime,utilityRoot:root}).prepare({schema_version:1,binding:audio,bytes,shot_id:"S2",duration_frames:90,offset_frames:9,start_frame:61,fps:{numerator:30000,denominator:1001},correlation_id},signal);
 expect(result.receipt).toMatchObject({start_frame:61,leading_samples:14414,output_samples:144144});
});
it("rejects non-audio containers before decoding provider or adopted bytes",async()=>{
 const bytes=new TextEncoder().encode("#EXTM3U\nhttps://example.invalid/audio.mp3"),processor=new DialogueDrivingAudioProcessor({resolveRuntime:async()=>{throw Error("must not acquire runtime");},utilityRoot:root});
 await expect(processor.canonicalize({task_id:taskId,bytes,source_digest:sha(bytes),correlation_id},signal)).rejects.toThrow("dialogue_audio_format_unavailable");
});

it("builds one role's full performance with exact A/B/A silence and no sample changes",async()=>{
 const {productionValueDigest}=await import("@onepix/application"),actor=character("A"),actorDigest=await productionValueDigest(actor),processor=new DialogueDrivingAudioProcessor({resolveRuntime:async()=>runtime,utilityRoot:root});
 const cues=[{id:"A1",offset:1601,value:900},{id:"A2",offset:6403,value:1200}].map(row=>{
  const bytes=encodeDialogueWav(new Int16Array(1601).fill(row.value),48000),audio=binding(row.id,1601);audio.canonical_audio.digest=sha(bytes);audio.character_binding_digest=actorDigest;audio.voice=actor.voice!;
  return{binding:audio,bytes,offset_samples:row.offset};
 });
 const result=await processor.preparePerformance({schema_version:2,shot_id:"S2",character:actor,duration_frames:10,start_frame:61,fps:{numerator:30000,denominator:1001},cues,correlation_id},signal);
 const decoded=inspectDialogueWav(result.bytes);
 expect(decoded.samples).toBe(Math.ceil(71*48000*1001/30000)-Math.ceil(61*48000*1001/30000));
 expect(decoded.pcm.slice(1601,3202).every(v=>v===900)).toBe(true);expect(decoded.pcm.slice(6403,8004).every(v=>v===1200)).toBe(true);
 expect(decoded.pcm.slice(3202,6403).every(v=>v===0)).toBe(true);
 expect(result.receipt.cues.map(cue=>cue.offset_samples)).toEqual([1601,6403]);
});
it("refuses overlapping performance cues, duplicate speech and samples outside the shot",async()=>{
 const processor=new DialogueDrivingAudioProcessor({resolveRuntime:async()=>runtime,utilityRoot:root}),bytes=encodeDialogueWav(new Int16Array(1601),48000),audio=binding("A",1601);audio.canonical_audio.digest=sha(bytes);
 const {productionValueDigest}=await import("@onepix/application"),actor=character("A");audio.character_binding_digest=await productionValueDigest(actor);
 const cue={binding:audio,bytes,offset_samples:0},request={schema_version:2,shot_id:"S2",character:actor,duration_frames:3,start_frame:0,fps,cues:[cue],correlation_id};
 for(const cues of [[cue,{...cue,offset_samples:2000}],[cue,{...cue,binding:{...audio,utterance_id:"line_B"},offset_samples:1}],[{...cue,offset_samples:4800}]])await expect(processor.preparePerformance({...request,cues},signal)).rejects.toThrow();
});

it("binds every performance cue to the same authenticated character and task",async()=>{
 const {character}=await import("../../application/test/dialogue-fixture.js"),{productionValueDigest}=await import("@onepix/application"),actor=character("A"),bytes=encodeDialogueWav(new Int16Array(1601),48000),audio=binding("A",1601);audio.canonical_audio.digest=sha(bytes);audio.character_binding_digest=await productionValueDigest(actor);
 const processor=new DialogueDrivingAudioProcessor({resolveRuntime:async()=>runtime,utilityRoot:root}),request={schema_version:2,shot_id:"S2",character:actor,duration_frames:3,start_frame:0,fps,cues:[{binding:audio,bytes,offset_samples:0}],correlation_id};
 const result=await processor.preparePerformance(request,signal);expect(result.receipt).toMatchObject({role_id:"A",instance_id:"person_A",character_binding_digest:audio.character_binding_digest,task_id:taskId});
 for(const bad of [{...audio,character_binding_digest:"f".repeat(64)},{...audio,voice:{...audio.voice,voice_id:"B"}},{...audio,generation_receipt:{...audio.generation_receipt,task_id:`task_${"b".repeat(26)}`}}])await expect(processor.preparePerformance({...request,cues:[{binding:bad,bytes,offset_samples:0}]},signal)).rejects.toThrow();
});

it("creates a real bound listener's fractional-clock whole-shot silence without voice or TTS",async()=>{
 const actor=character("B");delete actor.voice;
 const processor=new DialogueDrivingAudioProcessor({resolveRuntime:async()=>{throw Error("silence must not acquire TTS or FFmpeg");},utilityRoot:root});
 const result=await processor.prepareSilentPerformance({schema_version:1,task_id:taskId,character:actor,shot_id:"S2",duration_frames:10,start_frame:61,fps:{numerator:30000,denominator:1001},correlation_id},signal);
 const decoded=inspectDialogueWav(result.bytes);expect(decoded.samples).toBe(Math.ceil(71*48000*1001/30000)-Math.ceil(61*48000*1001/30000));expect(decoded.pcm.every(sample=>sample===0)).toBe(true);
 expect(result.receipt).toMatchObject({schema_version:1,algorithm:"dialogue-silent-performance-1",task_id:taskId,role_id:"B",instance_id:"person_B",cues:[],output_digest:sha(result.bytes),output_samples:decoded.samples});
 await expect(processor.preparePerformance({schema_version:2,character:actor,shot_id:"S2",duration_frames:10,start_frame:61,fps,cues:[],correlation_id},signal)).rejects.toThrow();
});

it("builds equal A/B/A whole-shot tracks and a listener without mixing another role",async()=>{
 const {productionValueDigest}=await import("@onepix/application"),processor=new DialogueDrivingAudioProcessor({resolveRuntime:async()=>{throw Error("PCM assembly needs no provider");},utilityRoot:root}),actors=[character("A"),character("B")];
 const entries=await Promise.all([{id:"A1",role:0,offset:1601,value:800},{id:"B",role:1,offset:4805,value:1800},{id:"A2",role:0,offset:8009,value:2800}].map(async cue=>{
  const actor=actors[cue.role]!,bytes=encodeDialogueWav(new Int16Array(1601).fill(cue.value),48000),audio=binding(cue.id,1601);audio.canonical_audio.digest=sha(bytes);audio.character_binding_digest=await productionValueDigest(actor);audio.voice=actor.voice!;
  return{role:cue.role,binding:audio,bytes,offset_samples:cue.offset};
 }));
 const common={schema_version:2 as const,shot_id:"S2",start_frame:61,duration_frames:10,fps:{numerator:30000,denominator:1001},correlation_id};
 const [left,right]=await Promise.all(actors.map((actor,index)=>processor.preparePerformance({...common,character:actor,cues:entries.filter(row=>row.role===index).map(({role:_role,...row})=>row)},signal)));
 const a=inspectDialogueWav(left!.bytes),b=inspectDialogueWav(right!.bytes);expect(a.samples).toBe(b.samples);
 const expectedA=new Int16Array(a.samples),expectedB=new Int16Array(b.samples);expectedA.fill(800,1601,3202);expectedB.fill(1800,4805,6406);expectedA.fill(2800,8009,9610);expect(a.pcm).toEqual(expectedA);expect(b.pcm).toEqual(expectedB);
 const listener=await processor.prepareSilentPerformance({schema_version:1,task_id:taskId,character:actors[1]!,shot_id:"S2",start_frame:61,duration_frames:10,fps:common.fps,correlation_id},signal);expect(inspectDialogueWav(listener.bytes).samples).toBe(a.samples);expect(inspectDialogueWav(listener.bytes).pcm.every(value=>value===0)).toBe(true);
});
