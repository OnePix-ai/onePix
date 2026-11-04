import {createHash} from "node:crypto";
import {z} from "zod";
import {taskIdSchema,sha256Schema,framesToSamplesCeil} from "@onepix/domain";
import {canonicalCreationValue,productionValueDigest,performanceDrivingAudioInputSchema,performanceDrivingAudioReceiptSchema,dialogueDrivingAudioInputSchema,dialogueDrivingAudioReceiptSchema,silentPerformanceDrivingInputSchema,silentPerformanceDrivingReceiptSchema,type DialogueDrivingAudioPort} from "@onepix/application";
import {TaskMediaWorkspace} from "./workspace.js";
import {MediaProcessSupervisor} from "./process-supervisor.js";
import {boundedCompositionBytes} from "./composition-inspection.js";
import type {VerifiedFfmpegRuntime} from "./runtime-verifier.js";
const maxBytes=64*1024*1024,maxSamples=48000*120,sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
function own(bytes:Uint8Array){if(!(bytes instanceof Uint8Array)||bytes.buffer instanceof SharedArrayBuffer||bytes.byteLength<1||bytes.byteLength>maxBytes)throw Error("dialogue_audio_byte_limit");return new Uint8Array(bytes);}
/** PCM is measured from actual bounded decoded bytes, never an estimated duration string. */
export function inspectDialogueWav(raw:Uint8Array){
 const bytes=own(raw),data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),tag=(at:number)=>String.fromCharCode(...bytes.subarray(at,at+4));
 if(bytes.length<44||tag(0)!=="RIFF"||tag(8)!=="WAVE"||data.getUint32(4,true)+8!==bytes.length)throw Error("dialogue_audio_wav_invalid");
 let offset=12,rate=0,channels=0,block=0,pcm:Uint8Array|undefined;
 while(offset+8<=bytes.length){const id=tag(offset),size=data.getUint32(offset+4,true),start=offset+8,end=start+size;if(end>bytes.length)throw Error("dialogue_audio_wav_invalid");if(id==="fmt "){if(rate||size<16||data.getUint16(start,true)!==1||data.getUint16(start+14,true)!==16)throw Error("dialogue_audio_wav_format");channels=data.getUint16(start+2,true);rate=data.getUint32(start+4,true);block=data.getUint16(start+12,true);if(channels!==1||rate<8000||rate>192000||block!==2||data.getUint32(start+8,true)!==rate*block)throw Error("dialogue_audio_wav_format");}else if(id==="data"){if(pcm)throw Error("dialogue_audio_wav_invalid");pcm=bytes.slice(start,end);}offset=end+(size%2);}
 if(offset!==bytes.length||!rate||!pcm?.length||pcm.length%block!==0||pcm.length/block>rate*120)throw Error("dialogue_audio_wav_invalid");
 const values=new Int16Array(pcm.length/2),view=new DataView(pcm.buffer,pcm.byteOffset,pcm.byteLength);for(let index=0;index<values.length;index++)values[index]=view.getInt16(index*2,true);
 return{sample_rate:rate,channels:1 as const,samples:values.length,pcm:values};
}
export function encodeDialogueWav(pcm:Int16Array,sampleRate:number):Uint8Array {
 if(!Number.isSafeInteger(sampleRate)||sampleRate<8000||sampleRate>192000||!(pcm instanceof Int16Array)||pcm.buffer instanceof SharedArrayBuffer||!pcm.length||pcm.length>sampleRate*120)throw Error("dialogue_audio_pcm_invalid");
 const bytes=new Uint8Array(44+pcm.length*2),view=new DataView(bytes.buffer),tag=(at:number,value:string)=>bytes.set(new TextEncoder().encode(value),at);tag(0,"RIFF");view.setUint32(4,bytes.length-8,true);tag(8,"WAVE");tag(12,"fmt ");view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);tag(36,"data");view.setUint32(40,pcm.length*2,true);for(let index=0;index<pcm.length;index++)view.setInt16(44+index*2,pcm[index]!,true);return bytes;
}
const canonicalInput=z.object({task_id:taskIdSchema,bytes:z.instanceof(Uint8Array),source_digest:sha256Schema,correlation_id:z.string().regex(/^correlation_[a-z0-9]{26}$/u)}).strict();
export class DialogueDrivingAudioProcessor implements DialogueDrivingAudioPort {
 private readonly options:{resolveRuntime():Promise<VerifiedFfmpegRuntime>;utilityRoot:string};
 constructor(options:{resolveRuntime():Promise<VerifiedFfmpegRuntime>;utilityRoot:string}){this.options=options;}
 async canonicalize(raw:unknown,signal:AbortSignal){
  const input=canonicalInput.parse(raw),bytes=own(input.bytes);signal.throwIfAborted();if(sha(bytes)!==input.source_digest)throw Error("dialogue_audio_digest");const tag=new TextDecoder("ascii").decode(bytes.subarray(0,12)),format=tag.startsWith("RIFF")&&tag.slice(8,12)==="WAVE"?"wav":tag.startsWith("ID3")||bytes[0]===255&&((bytes[1]??0)&224)===224?"mp3":undefined;if(!format)throw Error("dialogue_audio_format_unavailable");const runtime=await this.options.resolveRuntime();signal.throwIfAborted();const workspace=await TaskMediaWorkspace.create(this.options.utilityRoot,input.task_id);
  try{const candidate=await workspace.createCandidate("wav"),runner=new MediaProcessSupervisor({runtime,workspaceRoot:workspace.root}),result=await runner.run({executable:"ffmpeg",argv:["-nostdin","-hide_banner","-loglevel","error","-y","-protocol_whitelist","pipe","-f",format,"-i","pipe:0","-map","0:a:0","-vn","-sn","-dn","-t","121","-map_metadata","-1","-ac","1","-ar","48000","-c:a","pcm_s16le",candidate.path],binaryInput:{bytes,maxBytes},candidatePaths:[candidate.path],candidateRoot:candidate.root,cwd:workspace.work,correlationId:input.correlation_id,signal,timeoutMs:30000,logBudgetBytes:16384});if(!result.ok)throw Error("dialogue_audio_decode_failed");signal.throwIfAborted();const output=new Uint8Array(await boundedCompositionBytes(candidate.path,maxBytes)),measured=inspectDialogueWav(output);if(measured.sample_rate!==48000||measured.samples>maxSamples)throw Error("dialogue_audio_canonical_invalid");return{bytes:output,measurement:{sample_rate:48000 as const,samples:measured.samples,channels:1 as const},receipt:{schema_version:1 as const,algorithm:"dialogue-canonical-audio-1" as const,source_digest:input.source_digest,output_digest:sha(output),sample_rate:48000 as const,samples:measured.samples,channels:1 as const,runtime:{ffmpeg_version:runtime.metadata.ffmpegVersion}}};}finally{await workspace.cleanup();}
 }
 async prepareSilentPerformance(raw:unknown,signal:AbortSignal){
  const input=silentPerformanceDrivingInputSchema.parse(raw);signal.throwIfAborted();
  const total=framesToSamplesCeil(input.start_frame+input.duration_frames,48000,input.fps)-framesToSamplesCeil(input.start_frame,48000,input.fps);
  if(total<1||total>maxSamples)throw Error("dialogue_audio_duration");
  const bytes=encodeDialogueWav(new Int16Array(total),48000),receipt=silentPerformanceDrivingReceiptSchema.parse({schema_version:1,algorithm:"dialogue-silent-performance-1",task_id:input.task_id,shot_id:input.shot_id,role_id:input.character.role_id,instance_id:input.character.instance_id,character_binding_digest:await productionValueDigest(input.character),output_digest:sha(bytes),sample_rate:48000,channels:1,output_samples:total,start_frame:input.start_frame,duration_frames:input.duration_frames,fps:input.fps,cues:[],rounding:"global-rational-frame-boundary"});
  signal.throwIfAborted();return{bytes,receipt};
 }
 async preparePerformance(raw:unknown,signal:AbortSignal){
  const input=performanceDrivingAudioInputSchema.parse(raw);signal.throwIfAborted();
  const tasks=new Set(input.cues.map(cue=>cue.binding.canonical_audio.task_id));
  if(tasks.size!==1)throw Error("dialogue_audio_scope");
  const characterDigest=await productionValueDigest(input.character),voice=input.character.voice;
  if(!voice||input.cues.some(cue=>cue.binding.character_binding_digest!==characterDigest||canonicalCreationValue(cue.binding.voice)!==canonicalCreationValue(voice)||cue.binding.generation_receipt.task_id!==cue.binding.canonical_audio.task_id||cue.binding.voice.reference_audio&&cue.binding.voice.reference_audio.task_id!==cue.binding.canonical_audio.task_id))throw Error("dialogue_audio_character_binding");
  const taskId=input.cues[0]!.binding.canonical_audio.task_id;
  const total=framesToSamplesCeil(input.start_frame+input.duration_frames,48000,input.fps)-framesToSamplesCeil(input.start_frame,48000,input.fps);
  if(total>maxSamples)throw Error("dialogue_audio_duration");
  const pcm=new Int16Array(total),used=new Set<string>();let end=0;
  const cues=input.cues.map(cue=>{
   const bytes=own(cue.bytes),binding=cue.binding;signal.throwIfAborted();
   if(sha(bytes)!==binding.canonical_audio.digest)throw Error("dialogue_audio_digest");
   const measured=inspectDialogueWav(bytes);
   if(measured.sample_rate!==48000||binding.measurement.sample_rate!==48000||binding.measurement.channels!==1||binding.measurement.samples!==measured.samples)throw Error("dialogue_audio_measurement_mismatch");
   if(used.has(binding.utterance_id)||cue.offset_samples<end||cue.offset_samples+measured.samples>total)throw Error("dialogue_audio_cue_conflict");
   used.add(binding.utterance_id);pcm.set(measured.pcm,cue.offset_samples);end=cue.offset_samples+measured.samples;
   return{utterance_id:binding.utterance_id,source_digest:binding.canonical_audio.digest,offset_samples:cue.offset_samples,speech_samples:measured.samples};
  });
  const bytes=encodeDialogueWav(pcm,48000);signal.throwIfAborted();
  return{bytes,receipt:performanceDrivingAudioReceiptSchema.parse({schema_version:2,algorithm:"dialogue-performance-audio-2",shot_id:input.shot_id,role_id:input.character.role_id,instance_id:input.character.instance_id,character_binding_digest:characterDigest,task_id:taskId,output_digest:sha(bytes),sample_rate:48000,channels:1,output_samples:total,start_frame:input.start_frame,duration_frames:input.duration_frames,fps:input.fps,cues,rounding:"global-rational-frame-boundary"})};
 }
 async prepare(raw:unknown,signal:AbortSignal){
  const input=dialogueDrivingAudioInputSchema.parse(raw),bytes=own(input.bytes);signal.throwIfAborted();if(sha(bytes)!==input.binding.canonical_audio.digest)throw Error("dialogue_audio_digest");const measured=inspectDialogueWav(bytes),measurement=input.binding.measurement;if(measured.sample_rate!==48000||measurement.sample_rate!==48000||measurement.channels!==1||measurement.samples!==measured.samples)throw Error("dialogue_audio_measurement_mismatch");
  const leading=framesToSamplesCeil(input.start_frame+input.offset_frames,48000,input.fps)-framesToSamplesCeil(input.start_frame,48000,input.fps),total=framesToSamplesCeil(input.start_frame+input.duration_frames,48000,input.fps)-framesToSamplesCeil(input.start_frame,48000,input.fps),trailing=total-leading-measured.samples;if(trailing<0||total>maxSamples)throw Error("dialogue_audio_duration");const pcm=new Int16Array(total);pcm.set(measured.pcm,leading);const output=encodeDialogueWav(pcm,48000);signal.throwIfAborted();
  return{bytes:output,receipt:dialogueDrivingAudioReceiptSchema.parse({schema_version:1,algorithm:"dialogue-driving-audio-1",shot_id:input.shot_id,utterance_id:input.binding.utterance_id,source_digest:input.binding.canonical_audio.digest,output_digest:sha(output),sample_rate:48000,channels:1,leading_samples:leading,speech_samples:measured.samples,trailing_samples:trailing,output_samples:total,duration_frames:input.duration_frames,offset_frames:input.offset_frames,start_frame:input.start_frame,fps:input.fps,rounding:"ceil-rational-frame-boundary"})};
 }
}
