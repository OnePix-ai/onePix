import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import {expect,it} from "vitest";
import {PipelineRunner} from "@onepix/pipelines";
import {shortDramaPipelineInputSchema,dialogueClockSchema} from "@onepix/application";
import {productionSnapshotSchema} from "@onepix/domain";
import {FfmpegMediaExecutor} from "@onepix/media/node";
import {DesktopPipelineTerminalOwner} from "../../../../packages/node-engine/src/internal/utility/composition/pipeline-terminal-owner.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {dramaCreationFlowFixture} from "./drama-creation-flow-fixture.js";

const scenarios=[{name:"two people",category:"human" as const},{name:"cartoon animals",category:"animal" as const,look:"cartoon" as const},{name:"realistic animals",category:"animal" as const,look:"photorealistic" as const}];
const unavailable=!process.env.ONEPIX_STANDARD_CHROMIUM_EXECUTABLE||!process.env.ONEPIX_STANDARD_RENDER_ASSETS_ROOT;

it.skipIf(unavailable).each(scenarios)("completes original co-visible voiceover, captions and canonical audio: $name",async scenario=>{
 const retention={retainOnClose:process.env.ONEPIX_PRESERVE_NATIVE_PILOT==="1",voiceover:{...scenario,requiredMotion:true}},f=await dramaCreationFlowFixture(undefined,retention),signal=new AbortController().signal;
 try{
  if("kind"in f.admission.request)throw Error("Original pipeline required");
  const input=shortDramaPipelineInputSchema.parse(f.admission.request.input);expect(input.video.dialogue_route).toBe("voiceover");expect(input.shots.every(shot=>shot.visible_instance_ids.length===2)).toBe(true);
  const runner=new PipelineRunner({terminalCapture:new DesktopPipelineTerminalOwner({root:f.root,tasksRoot:f.tasksRoot,tasks:f.tasks,workspaces:f.workspaces,checkpoints:f.checkpoints,artifacts:f.artifacts,creationAuthority:f.authority}),clock:f.clock,checkpointStore:f.checkpoints,requestHasher:{hash:async value=>productionDigest(value)},pipelineEventSink:{emit:async event=>{f.events.push({kind:"pipeline",event});}},traceSink:{emit:async()=>{}},sleeper:{sleep:async()=>{throw Error("No hidden retry");}}});
  const result=await runner.run({taskId:f.admission.task_id,input:f.admission.request.input,definition:f.created.definition,services:f.created.services,signal});
  expect(result.status,JSON.stringify(result)).toBe("completed");if(result.status!=="completed")throw Error("Original voiceover did not complete");await f.tasks.saveRun({...f.run,status:"completed"});
  expect(f.calls.image).toHaveLength(10);expect(f.calls.speech.map(row=>row.voice)).toEqual(["A","B","A"]);expect(f.calls.video).toHaveLength(3);
  expect(f.calls.video.map(row=>row.inputs.map((item:{kind:string})=>item.kind))).toEqual([["first_frame"],["first_frame"],["first_frame"]]);
  const readJson=async(ref:Parameters<typeof f.resources.resolve>[0])=>JSON.parse(new TextDecoder().decode((await f.resources.resolve(ref,signal)).bytes));
  const snapshot=productionSnapshotSchema.parse(await readJson(result.output.snapshot));expect(snapshot.dialogue_mode).toBe("voiceover");expect(snapshot.performances.flatMap(row=>row.dialogue_cues.map(cue=>cue.utterance_id))).toEqual(["line_A","line_B","line_A_reply"]);
  const clock=dialogueClockSchema.parse(await readJson(snapshot.clock)),work=await f.full.readCompletedWork(f.admission.task_id,signal);
  expect(work.shots.map(shot=>shot.visual_requirement)).toEqual(f.admission.document.work_kind==="video"?f.admission.document.shots.map(shot=>shot.visual_requirement):[]);expect(work.shots.every(shot=>shot.visual_motion?.kind==="native_video")).toBe(true);
  expect(work.shots.flatMap(shot=>shot.dialogue_captions?.cues.map(cue=>cue.text)??[])).toEqual(input.screenplay.kind==="inline"?input.screenplay.value.scenes[0]!.utterances.map(line=>line.text):[]);
  expect(work.shots.flatMap(shot=>shot.dialogue_captions?.cues.map(cue=>({start_frame:cue.start_frame,duration_frames:cue.duration_frames}))??[])).toEqual(clock.placements.map(row=>({start_frame:row.offset_frames,duration_frames:row.duration_frames})));
  expect(work.audio_tracks.some(track=>track.role==="source")).toBe(false);expect(work.audio_tracks.flatMap(track=>track.clips)).toHaveLength(3);
  expect((await f.entry.lookup(f.admission)).status).toBe("succeeded");
  const film=result.output.final_video,record=(await f.artifacts.list(f.admission.task_id)).find(row=>row.kind==="video"&&row.sha256===film.digest);if(!record)throw Error("Original film missing");
  const probe=await new FfmpegMediaExecutor({artifactStore:f.artifacts,runtime:f.h.runtime,utilityRoot:f.h.root,inputBytes:{resolve:async ref=>ref.digest===film.digest?f.artifacts.getVerified(record):undefined}}).execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:film},{taskId:f.admission.task_id,correlationId:`correlation_${"p".repeat(26)}`,signal});
  expect(probe.kind).toBe("composition-source");if(probe.kind==="composition-source")expect((probe.evidence as {frames:unknown[]}).frames).toHaveLength(clock.output.duration_frames);
  const bytes=await f.artifacts.getVerified(record);if(!bytes)throw Error("Original film bytes missing");const source=join(f.h.root,"voiceover-final.mp4");await writeFile(source,bytes);
  const decoded=await f.h.run(["-i",source,"-vn","-ac","1","-ar","48000","-f","f32le"],"f32"),pcm=decoded.bytes;
  const amplitude=(hz:number,startSample:number)=>{const count=24000;let real=0,imaginary=0;for(let n=0;n<count;n++){const sample=pcm.readFloatLE((startSample+n)*4),angle=2*Math.PI*hz*n/48000;real+=sample*Math.cos(angle);imaginary+=sample*Math.sin(angle);}return 2*Math.hypot(real,imaginary)/count;};
  for(const [index,placement]of clock.placements.entries()){const start=placement.start_sample+12000,hz=index===1?330:220;expect(amplitude(hz,start)).toBeGreaterThan(0.01);expect(amplitude(880,start)).toBeLessThan(amplitude(hz,start)/20);}
  expect(amplitude(880,0)).toBeLessThan(0.001);
  const assessment=await readJson(result.output.assessment);expect(assessment.human.status).toBe("not-assessed");expect(assessment.perceptual.status).toBe("not-assessed");
 }catch(error){retention.retainOnClose=true;console.info("Retained voiceover fixture:",f.h.root);throw error;}finally{await f.close();}
},600_000);
