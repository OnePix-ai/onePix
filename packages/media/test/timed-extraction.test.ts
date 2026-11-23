import {coveringFrameIndex} from "../src/node/timed-extraction.js";
import {it,expect} from "vitest";
import {join,resolve} from "node:path";
import {writeFile} from "node:fs/promises";
import {PNG} from "pngjs";
import {resourceRefSchema} from "@onepix/domain";
import {FsArtifactStore} from "@onepix/persistence";
import {FfmpegMediaExecutor} from "../src/node/media-executor.js";
import {inspectDialogueWav} from "../src/node/dialogue-driving-audio.js";
import {MediaProcessSupervisor} from "../src/node/process-supervisor.js";
import type {MediaJob} from "../src/index.js";
import {context,digest,harness,taskId} from "./composition-fixture.js";
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from "../../../tests/support/configuration-cleanup-native-evidence.js";
const packet=resolve(".superpowers/sdd/2026-09-07-creation-resource-integration/asset-understanding/fix1/fixtures");
it("extracts an exact half-open audio interval beyond two minutes from the decoded composition",async()=>{
 const h=await harness();
 try{
  const fixture=await h.run(["-f","lavfi","-i","color=s=16x16:r=1:d=126","-f","lavfi","-i","aevalsrc=if(gte(t\\,124.5)\\,0.25\\,0):s=48000:d=126","-map","0:v:0","-map","1:a:0","-c:v","libx264","-c:a","pcm_s16le"],"mov");
  const source=resourceRefSchema.parse({schema_version:1,task_id:taskId,id:`res_${"r".repeat(26)}`,digest:digest(fixture.bytes)});
  h.values.set(source.digest,fixture.bytes);
  const job={kind:"extractAudioRange",operation:"extract_published_audio_range",video:source,start_sample:124250*48,end_sample:124750*48} as const;
  const result=await h.executor.execute(job as unknown as MediaJob,context);
  expect(result).toMatchObject({kind:"extracted-audio-range",source_digest:source.digest,start_sample:124250*48,end_sample:124750*48,sample_rate:48000});
  if(result.kind!=="extracted-audio-range")throw Error("Expected extracted audio");
  const audio=inspectDialogueWav(result.bytes);
  expect(audio.samples).toBe(24000);
  expect(audio.pcm[11999]).toBe(0);
  expect(audio.pcm[12000]).toBe(8192);
  await expect(h.executor.execute({...job,start_sample:125750*48,end_sample:126250*48} as unknown as MediaJob,context)).rejects.toThrow();
 }finally{await h.workspace.cleanup();}
},30000);
it("samples actual native frames and scene-cut candidates from nonzero source PTS",async()=>{
 const evidence=await installCleanupNativeEvidence("timed-media",{evidence_root:packet});
 await runCleanupOwnerOperation(evidence,async signal=>{
 const h=await harness();await evidence.record({event:"media_fixture",root:h.root});
 const video=await h.run(["-f","lavfi","-i","color=c=red:s=64x48:r=4:d=1","-f","lavfi","-i","color=c=blue:s=64x48:r=4:d=1","-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0,setpts=PTS+5/TB[v]","-map","[v]","-fps_mode","passthrough","-c:v","libx264","-copyts"],"mp4");
 const source=resourceRefSchema.parse({schema_version:1,task_id:taskId,id:`res_${"a".repeat(26)}`,digest:digest(video.bytes)});h.values.set(source.digest,video.bytes);
 const store=new FsArtifactStore(join(evidence.path,"tasks"),{now:()=>new Date("2026-10-01T00:00:00Z")});
 let revokeAtPut=false;let cancelledAfterDecode:AbortController|undefined;const publication={get:store.get.bind(store),list:store.list.bind(store),put:async(request:Parameters<typeof store.put>[0])=>{if(revokeAtPut)live=false;return store.put(request);}};let live=true;
 const executor=new FfmpegMediaExecutor({runtime:h.runtime,utilityRoot:h.root,inputBytes:{resolve:async ref=>h.values.get(ref.digest)},artifactStore:publication,supervisorFactory:root=>{const original=new MediaProcessSupervisor({runtime:h.runtime,workspaceRoot:root});return {run:async request=>{await evidence.record({event:"media_begin",executable:request.executable,argv:request.argv});const result=await original.run(request);if(request.executable==="ffmpeg"&&request.argv.includes("png"))cancelledAfterDecode?.abort(Error("cancel_after_decode"));await evidence.record({event:"media_terminal",result});return result;}};}});
 const outputs=["b","c","9"].map(id=>({schema_version:1 as const,task_id:taskId,id:`art_${id.repeat(26)}`,kind:"image" as const}));
 const job={kind:"sampleFrames",operation:"sample_native_frames",video:source,timestamps_ms:[0,1000,1900],outputs};
 const result=await executor.execute(job as unknown as MediaJob,{...context,signal});
 expect(result.kind).toBe("sampled-frames");if(result.kind!=="sampled-frames")throw Error("Expected actual sampled frames");
 expect(result.source_digest).toBe(source.digest);expect(result.frames.map(frame=>frame.frame_index)).toEqual([0,4,7]);
 expect(Number(result.frames[0]!.pts)*result.time_base.numerator/result.time_base.denominator).toBe(5);
 for(const [index,frame] of result.frames.entries()){const bytes=await store.get(taskId,frame.path);expect(digest(bytes!)).toBe(frame.artifact.digest);const png=PNG.sync.read(Buffer.from(bytes!));expect(png.data[index===0?0:2]).toBeGreaterThan(240);}
 const cuts=await executor.execute({kind:"detectSceneCuts",operation:"detect_native_cut_candidates",video:source,threshold:0.1,max_candidates:12} as unknown as MediaJob,{...context,signal});
 expect(cuts.kind).toBe("scene-cut-candidates");if(cuts.kind!=="scene-cut-candidates")throw Error("Expected actual cut candidates");expect(cuts.candidates).toHaveLength(1);expect(cuts.candidates[0]!.frame_index).toBe(4);expect(cuts.candidates[0]!.pts).toBe(result.frames[1]!.pts);expect(cuts.coverage).toBe("full-decoded-clock");
 const picture=result.frames[0]!,pictureBytes=(await store.get(taskId,picture.path))!;h.values.set(picture.artifact.digest,pictureBytes);
 const preview=await executor.execute({kind:"imagePreview",operation:"decode_bounded_image",image:picture.artifact,output:{...outputs[0]!,id:`art_${"f".repeat(26)}`}} as unknown as MediaJob,{...context,signal});
 expect(preview).toMatchObject({kind:"image-preview",width:64,height:48,source_digest:picture.artifact.digest});
 const guarded={...job,timestamps_ms:[0],outputs:[{...outputs[0]!,id:`art_${"d".repeat(26)}`}]} as unknown as MediaJob;
 const admit=async()=>{if(!live)throw Error("work_revoked_before_publish");};revokeAtPut=true;
 await expect(executor.execute(guarded,{...context,signal,admit})).rejects.toThrow();
 expect((await store.list(taskId)).some(record=>record.path.includes("d".repeat(26)))).toBe(false);
 revokeAtPut=false;live=true;cancelledAfterDecode=new AbortController();
 await expect(executor.execute({...guarded,outputs:[{...outputs[0]!,id:`art_${"e".repeat(26)}`}]} as unknown as MediaJob,{...context,signal:cancelledAfterDecode.signal,admit})).rejects.toThrow();
 expect((await store.list(taskId)).some(record=>record.path.includes("e".repeat(26)))).toBe(false);
 await writeFile(join(evidence.path,"timed-proof.json"),JSON.stringify({source,result,cuts},null,2));
 },{deadline_ms:60000});
},70000);

it("selects half-open faithful variable-duration decoded intervals without inventing gap/overlap coverage",()=>{
 const frames=[{pts:"5000",duration:"1000"},{pts:"6000",duration:"9000"}],base={numerator:1,denominator:1000};
 expect(coveringFrameIndex(frames,base,0)).toBe(0);
 expect(coveringFrameIndex(frames,base,999)).toBe(0);
 expect(coveringFrameIndex(frames,base,1000)).toBe(1);
 expect(coveringFrameIndex(frames,base,5000)).toBe(1);
 expect(coveringFrameIndex(frames,base,9999)).toBe(1);
 expect(()=>coveringFrameIndex(frames,base,10000)).toThrow("No decoded frame covers");
 expect(()=>coveringFrameIndex([{pts:"0",duration:"500"},{pts:"1000",duration:"500"}],base,750)).toThrow("No decoded frame covers");
 expect(()=>coveringFrameIndex([{pts:"0",duration:"1500"},{pts:"1000",duration:"1000"}],base,1200)).toThrow("Overlapping decoded frames");
 expect(coveringFrameIndex([{pts:"0",duration:"1"},{pts:"1",duration:"2"}],{numerator:1,denominator:3},333)).toBe(0);
 expect(coveringFrameIndex([{pts:"0",duration:"1"},{pts:"1",duration:"2"}],{numerator:1,denominator:3},334)).toBe(1);
});
