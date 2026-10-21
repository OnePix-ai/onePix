import {FileProducerCheckpointStore} from "@onepix/persistence";
import {DesktopProducerCheckpointStore} from "../../../../packages/node-engine/src/internal/utility/composition/producer-checkpoint-store.js";
import {verifyNativeVoiceRevision} from "./native-voice-revision-fixture.js";
import {verifyNativeCaptionRevision} from "./native-caption-revision-fixture.js";
import {appendFile,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import type {ShortDramaPipelineServices} from "@onepix/pipelines";
import {DesktopPipelineTerminalOwner} from "../../../../packages/node-engine/src/internal/utility/composition/pipeline-terminal-owner.js";
import {expect,it} from "vitest";
import {PipelineRunner} from "@onepix/pipelines";
import {FfmpegMediaExecutor} from "@onepix/media/node";
import {dramaCreationFlowFixture} from "./drama-creation-flow-fixture.js";
it.skipIf(!process.env.ONEPIX_STANDARD_CHROMIUM_EXECUTABLE||!process.env.ONEPIX_STANDARD_RENDER_ASSETS_ROOT)("single-episode pilot decodes exact frames and canonical dialogue without provider audio",async()=>{
 const f=await dramaCreationFlowFixture(undefined,{unlockedDialogue:true});try{
  const runner=new PipelineRunner({terminalCapture:new DesktopPipelineTerminalOwner({root:f.root,tasksRoot:f.tasksRoot,tasks:f.tasks,workspaces:f.workspaces,checkpoints:f.checkpoints,artifacts:f.artifacts,creationAuthority:f.authority}),clock:f.clock,checkpointStore:new DesktopProducerCheckpointStore({checkpoints:f.checkpoints,captures:new FileProducerCheckpointStore(f.root),authority:f.authority}),requestHasher:{hash:async(value)=> (await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js")).productionDigest(value)},pipelineEventSink:{emit:async event=>{f.events.push({kind:"pipeline",event});}},traceSink:{emit:async()=>{}},sleeper:{sleep:async()=>{throw Error("No hidden retry");}}});
  const trace=resolve(f.h.root,"task-9-native-flow-boundaries.log"),drama=Object.fromEntries(Object.entries(f.created.services.drama).map(([name,method])=>[name,async(...args:unknown[])=>{await appendFile(trace,`${new Date().toISOString()} ${name} enter\n`);try{return await (method as (...values:unknown[])=>Promise<unknown>)(...args);}finally{await appendFile(trace,`${new Date().toISOString()} ${name} leave\n`);}}])) as unknown as ShortDramaPipelineServices["drama"];
  const result=await runner.run({taskId:f.admission.task_id,input:f.admission.request.input as never,definition:f.created.definition,services:{drama},signal:new AbortController().signal});expect(result.status).toBe("completed");if(result.status!=="completed")throw Error("delivery");
  expect(f.calls.image).toHaveLength(10);expect(f.calls.speech).toHaveLength(2);expect(f.calls.video).toHaveLength(3);expect(result.output.inventory).toHaveLength(10);await f.tasks.saveRun({...f.run,status:"completed"});
  const work=await f.full.readCompletedWork(f.admission.task_id,new AbortController().signal);expect(work.shots.map(row=>row.duration_frames)).toEqual([60,90,126]);expect(work.audio_tracks.flatMap(row=>row.clips).map(row=>row.start_frame)).toEqual([69,159]);expect((await f.entry.lookup(f.admission)).status).toBe("succeeded");
  const film=result.output.final_video,record=(await f.artifacts.list(f.admission.task_id)).find(row=>row.sha256===film.digest&&row.kind==="video")!,probe=await new FfmpegMediaExecutor({artifactStore:f.artifacts,runtime:f.h.runtime,utilityRoot:f.h.root,inputBytes:{resolve:async ref=>ref.digest===film.digest?f.artifacts.getVerified(record):undefined}}).execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:film},{taskId:f.admission.task_id,correlationId:`correlation_${"p".repeat(26)}`,signal:new AbortController().signal});expect(probe.kind).toBe("composition-source");if(probe.kind==="composition-source")expect((probe.evidence as any).frames).toHaveLength(276);
  const source=join(f.h.root,"pilot-final.mp4"),filmBytes=await f.artifacts.getVerified(record);if(!filmBytes)throw Error("pilot_original_film_missing");await writeFile(source,filmBytes);const decoded=await f.h.run(["-i",source,"-vn","-ac","1","-ar","48000","-f","f32le"],"f32"),pcm=decoded.bytes;
  const amplitude=(hz:number,start:number)=>{const count=24000,offset=Math.round(start*48000);let real=0,imag=0;for(let n=0;n<count;n++){const value=pcm.readFloatLE((offset+n)*4),angle=2*Math.PI*hz*n/48000;real+=value*Math.cos(angle);imag+=value*Math.sin(angle);}return 2*Math.hypot(real,imag)/count;};
  expect(pcm.length/4).toBeGreaterThanOrEqual(276*1600);expect(amplitude(220,3)).toBeGreaterThan(0.01);expect(amplitude(330,6)).toBeGreaterThan(0.01);expect(amplitude(880,3)).toBeLessThan(amplitude(220,3)/20);expect(amplitude(880,6)).toBeLessThan(amplitude(330,6)/20);expect(amplitude(880,0.5)).toBeLessThan(0.001);
  const assessment=JSON.parse(new TextDecoder().decode((await f.resources.resolve(result.output.assessment,new AbortController().signal)).bytes));expect(assessment.human.status).toBe("not-assessed");expect(assessment.perceptual.status).toBe("not-assessed");
  await verifyNativeCaptionRevision(f);
  await verifyNativeVoiceRevision(f);
 }catch(error){await writeFile(resolve(f.h.root,"task-10-media-failure.json"),JSON.stringify({name:error instanceof Error?error.name:typeof error,message:error instanceof Error?error.message:String(error),...(error&&typeof error==="object"&&"diagnostic"in error?{diagnostic:error.diagnostic}:{})},(_key,value)=>typeof value==="string"&&value.length>12000?value.slice(-12000):value,2));throw error;}finally{await f.close();}
},1_200_000);
