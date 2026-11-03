import {expect,it,beforeAll,afterAll} from "vitest";
import {createHash} from "node:crypto";
import {mkdtemp,realpath,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {FfmpegRuntimeResolver,type VerifiedFfmpegRuntime} from "../src/node/index.js";
import {DialogueDrivingAudioProcessor,encodeDialogueWav,inspectDialogueWav} from "../src/node/dialogue-driving-audio.js";
import {binding,taskId,fps} from "../../application/test/dialogue-fixture.js";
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
 const processor=new DialogueDrivingAudioProcessor({resolveRuntime:async()=>runtime,utilityRoot:root});
 const cues=[{id:"A1",offset:1601,value:900},{id:"A2",offset:6403,value:1200}].map(row=>{
  const bytes=encodeDialogueWav(new Int16Array(1601).fill(row.value),48000),audio=binding(row.id,1601);audio.canonical_audio.digest=sha(bytes);
  return{binding:audio,bytes,offset_samples:row.offset};
 });
 const result=await processor.preparePerformance({schema_version:2,shot_id:"S2",role_id:"A",duration_frames:10,start_frame:61,fps:{numerator:30000,denominator:1001},cues,correlation_id},signal);
 const decoded=inspectDialogueWav(result.bytes);
 expect(decoded.samples).toBe(Math.ceil(71*48000*1001/30000)-Math.ceil(61*48000*1001/30000));
 expect(decoded.pcm.slice(1601,3202).every(v=>v===900)).toBe(true);expect(decoded.pcm.slice(6403,8004).every(v=>v===1200)).toBe(true);
 expect(decoded.pcm.slice(3202,6403).every(v=>v===0)).toBe(true);
 expect(result.receipt.cues.map(cue=>cue.offset_samples)).toEqual([1601,6403]);
});
it("refuses overlapping performance cues, duplicate speech and samples outside the shot",async()=>{
 const processor=new DialogueDrivingAudioProcessor({resolveRuntime:async()=>runtime,utilityRoot:root}),bytes=encodeDialogueWav(new Int16Array(1601),48000),audio=binding("A",1601);audio.canonical_audio.digest=sha(bytes);
 const cue={binding:audio,bytes,offset_samples:0},request={schema_version:2,shot_id:"S2",role_id:"A",duration_frames:3,start_frame:0,fps,cues:[cue],correlation_id};
 for(const cues of [[cue,{...cue,offset_samples:2000}],[cue,{...cue,binding:{...audio,utterance_id:"line_B"},offset_samples:1}],[{...cue,offset_samples:4800}]])await expect(processor.preparePerformance({...request,cues},signal)).rejects.toThrow();
});
