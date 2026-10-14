import {test,expect} from "@playwright/test";
import {randomUUID,createHash} from "node:crypto";
import {mkdir,readFile,writeFile,stat} from "node:fs/promises";
import {join,resolve} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {FsArtifactStore,FsTaskStore} from "@onepix/persistence";
import {creationCompositionOutputSchema} from "@onepix/pipelines/creation-composition";
import {artifactRefSchema} from "@onepix/domain";
import {PNG} from "pngjs";
import {FfmpegRuntimeResolver} from "@onepix/media/node";
import {listenWholeUpgradeMixedModel} from "./fixtures/whole-upgrade-mixed-model.js";
import {launchWholeUpgradeEntry} from "./support/whole-upgrade-entry.js";
import {readJsonl,appendJsonl} from "./fixtures/product-entry-jsonl.cjs";
import {remainingScenarioObservation} from "../support/scenario-observation.js";
import {matchesFinalPublication,type FinalPublicationObservation} from "../support/final-publication-observation.js";
const exec=promisify(execFile),sha=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");

test("fresh project mixed sources reach an actual one-minute current-form video",async({},info)=>{
 const scenarioStarted=Date.now();test.setTimeout(1290000);const owned=info.outputPath(`fresh-mixed-${randomUUID()}`),project=join(owned,"source-project");await mkdir(project,{recursive:true});
 const runtime=await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:resolve(".")});
 const image=new PNG({width:64,height:64});for(let i=0;i<image.data.length;i+=4){image.data[i]=230;image.data[i+1]=150;image.data[i+2]=20;image.data[i+3]=255;}
 await writeFile(join(project,"brand.png"),PNG.sync.write(image));await writeFile(join(project,"brief.txt"),"Original project text: verify source facts.\nUse the brand image for shots one and three, original red-to-blue motion for shot two, and the original one-minute tone throughout. No provider generation or review is required.\n");
 await exec(runtime.ffmpegPath,["-hide_banner","-nostdin","-f","lavfi","-i","color=c=red:s=64x48:r=30:d=10","-f","lavfi","-i","color=c=blue:s=64x48:r=30:d=10","-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0[v]","-map","[v]","-c:v","libx264","-pix_fmt","yuv420p",join(project,"motion.mp4")],{timeout:30000,maxBuffer:1024*1024});
 await exec(runtime.ffmpegPath,["-hide_banner","-nostdin","-f","lavfi","-i","sine=frequency=440:sample_rate=22050:duration=60","-c:a","pcm_s16le",join(project,"voice.wav")],{timeout:30000,maxBuffer:1024*1024});
 const inputs=Object.fromEntries(await Promise.all(["brief.txt","brand.png","motion.mp4","voice.wav"].map(async name=>[name,await readFile(join(project,name))] as const)));
 const before=await Promise.all(Object.entries(inputs).map(async([path,bytes])=>({path,bytes:bytes.length,sha256:sha(bytes),mode:(await stat(join(project,path))).mode&0o777})));await writeFile(join(owned,"source-before.json"),JSON.stringify(before,null,2));
 const originalObservation={scenario_started_at:scenarioStarted,deadline_at:scenarioStarted+1330000};
 const model=await listenWholeUpgradeMixedModel(join(owned,"model.jsonl"),inputs,originalObservation);let entry:Awaited<ReturnType<typeof launchWholeUpgradeEntry>>|undefined;
 try{
  entry=await launchWholeUpgradeEntry(owned,model.origin,project);const {page}=entry;
  await page.getByRole("button",{name:"Create folder project",exact:true}).click();await page.getByLabel("Project name",{exact:true}).fill("Fresh mixed project");await page.getByRole("button",{name:"Create and open",exact:true}).click();
  const creationDialog=page.getByRole("dialog",{name:"Create folder project",exact:true});
  await expect.poll(async()=>{if(await creationDialog.getByRole("alert").isVisible())throw Error(`Current project creation failed: ${await creationDialog.getByRole("alert").textContent()}`);return await creationDialog.isVisible();},{timeout:300000}).toBe(false);
  const projects=await page.evaluate(()=>window.onePix.project.list());expect(projects).toHaveLength(1);const registered=projects[0]!;model.setRoot(`root_${registered.project_id}`);
  const id=await entry.create("Make exactly one minute at 1080 by 1920 and 30 fps from this project's brief.txt, brand.png, motion.mp4 and voice.wav. Read the complete brief, import and adopt the exact image, video and audio, then use three 20-second shots and the locked original audio. Execute directly with zero plan or stage review; do not call a paid provider.","direct",false);
  let publication:FinalPublicationObservation|undefined,publicationCaptureError:Error|undefined,publicationCount=0;
  await page.exposeFunction("recordMixedFinalPublication",(record:{received_at:number;sequence:number;timestamp:string;observation:FinalPublicationObservation})=>{
   try{if(++publicationCount>128||Buffer.byteLength(JSON.stringify(record))>16384)throw Error("publication_capture_limit");appendJsonl(join(owned,"publication.jsonl"),{event:"task-session:changed-delivered",...record});publication=record.observation;}
   catch{publicationCaptureError=Error("publication_capture_failed");}
  });
  await page.evaluate(id=>{
   const record=(window as unknown as {recordMixedFinalPublication:(record:unknown)=>Promise<void>}).recordMixedFinalPublication;
   window.onePix.taskSession.subscribe(id,event=>{if(!("detail"in event))return;const detail=event.detail;
    // Actual closed-bridge callback delivery, with no document body or reply text.
    void record({received_at:Date.now(),sequence:event.sequence,timestamp:event.timestamp,observation:{task_session_id:detail.task_session_id,document_revision:detail.creation_document?.revision,runs:detail.runs.map(({task_id,status,selected,artifact_available})=>({task_id,status,selected,artifact_available})),artifacts:detail.creation_document?.artifacts.flatMap(artifact=>typeof artifact.content==="object"&&artifact.content!==null?[artifact.content]:[])??[]}}).catch(()=>undefined);
   });
  },id);
  let completed:Awaited<ReturnType<typeof entry.detail>>|undefined;
  await Promise.race([expect.poll(async()=>{
   const d=await entry!.detail(id),selected=d.runs.find(run=>run.selected);
   if(selected?.status==="failed")throw Error(`Original media operation failed:${JSON.stringify(selected)}`);
   if(publicationCaptureError)throw publicationCaptureError;
   const final=d.creation_document?.artifacts.flatMap(artifact=>{const parsed=artifactRefSchema.safeParse(artifact.content);return parsed.success?[parsed.data]:[];}).find(ref=>ref.kind==="video"&&ref.task_id===selected?.task_id);
   // Completion includes original work adoption and subscription delivery. The
   // 90-second media checks start only after the complete creation is published.
   if(selected?.status==="completed"&&final&&matchesFinalPublication(publication,id,final)){completed=d;return "completed";}
   return selected?.status==="completed"?"publishing":selected?.status;
  },{timeout:remainingScenarioObservation(scenarioStarted,Date.now(),info.timeout,90000),intervals:[1000,3000]}).toBe("completed"),model.failure.then(error=>{throw error;})]);
  const postconditionsStarted=Date.now(),postconditionsMs=Math.min(90000,remainingScenarioObservation(scenarioStarted,postconditionsStarted,info.timeout,0));
  const postconditionsRemaining=()=>remainingScenarioObservation(postconditionsStarted,Date.now(),postconditionsMs,0);
  expect(completed?.project_id).toBe(registered.project_id);expect(completed?.creation_document?.brief.output).toMatchObject({width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:1800});expect(completed?.creation_document?.shots).toHaveLength(3);expect(completed?.creation_document?.audio_tracks[0]).toMatchObject({role:"source",locked:true});expect(model.imports.size).toBe(3);expect(model.adopted.size).toBe(3);
  const selected=completed!.runs.find(run=>run.selected);if(!selected)throw Error("Actual selected run missing");const tasksRoot=join(entry.profile,"home/.onepix/runtime-v1/data/tasks"),tasks=new FsTaskStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,{now:()=>new Date()});const actualRun=await tasks.loadRun(selected.task_id),metadata=await tasks.loadMetadata(selected.task_id);expect(actualRun?.status).toBe("completed");const output=creationCompositionOutputSchema.parse(metadata?.result);expect(output.final_video.task_id).toBe(selected.task_id);const record=(await artifacts.list(selected.task_id)).find(record=>record.sha256===output.final_video.digest);if(!record)throw Error("Actual final artifact record missing");const media=await artifacts.get(selected.task_id,record.path);expect(sha(Buffer.from(media!))).toBe(output.final_video.digest);const probe=JSON.parse((await exec(runtime.ffprobePath,["-v","error","-count_frames","-show_streams","-show_format","-of","json",join(tasksRoot,selected.task_id,record.path)],{timeout:Math.min(30000,postconditionsRemaining()),maxBuffer:1024*1024})).stdout);expect(probe.streams.find((stream:{codec_type:string})=>stream.codec_type==="video")).toMatchObject({width:1080,height:1920,r_frame_rate:"30/1",nb_read_frames:"1800"});expect(probe.streams.some((stream:{codec_type:string})=>stream.codec_type==="audio")).toBe(true);
  const rows=readJsonl(entry.ipc).trim().split("\n").filter(Boolean).map(line=>JSON.parse(line));expect(rows.filter(row=>row.event==="request"&&/approve|confirm-review|generate-plan/u.test(row.channel))).toHaveLength(0);const creation=rows.find(row=>row.event==="request"&&row.channel==="task-session:create-agent");expect(creation.request).toMatchObject({project_id:registered.project_id,output_policy:"project",creation_authorization:{execution_policy:{mode:"direct"}}});
  await expect.poll(()=>{if(publicationCaptureError)throw publicationCaptureError;return matchesFinalPublication(publication,id,output.final_video);},{timeout:postconditionsRemaining(),intervals:[100,500]}).toBe(true);
  const video=page.locator('video[aria-label="Completed video"],video[aria-label="Final video"]');await expect(video).toBeVisible({timeout:postconditionsRemaining()});const playback=await video.evaluate(async element=>{const v=element as HTMLVideoElement;v.muted=true;await v.play();const before=v.currentTime;await new Promise(done=>setTimeout(done,500));v.pause();return {before,after:v.currentTime,duration:v.duration,width:v.videoWidth,height:v.videoHeight,error:v.error?.code??null,src:v.currentSrc};});expect(playback).toMatchObject({width:1080,height:1920,error:null});expect(playback.duration).toBeCloseTo(60,1);expect(playback.after).toBeGreaterThan(playback.before);postconditionsRemaining();
  const finalHistory=readJsonl(entry.ipc).trim().split("\n").map(line=>JSON.parse(line)).findLast(row=>row.event==="response"&&row.channel==="history:get"&&row.response?.ok&&row.response.value.summary.task_id===selected.task_id)?.response.value;expect(finalHistory?.summary.status).toBe("completed");expect(finalHistory?.final_media).toMatchObject({task_id:selected.task_id,digest:output.final_video.digest,purpose:"final_playback"});expect(playback.src).toBe(finalHistory.final_media.url);
  for(const [index,time]of [5,25,35,55].entries()){await video.evaluate(async(element,{time,remaining})=>{const v=element as HTMLVideoElement;await new Promise<void>((done,fail)=>{const timer=setTimeout(()=>fail(Error("final_frame_observation_budget_exhausted")),remaining);v.addEventListener("seeked",()=>{clearTimeout(timer);done();},{once:true});v.currentTime=time;});},{time,remaining:postconditionsRemaining()});await video.screenshot({path:join(owned,`frame-${index}-${time}s.png`),timeout:postconditionsRemaining()});}
  const after=await Promise.all(before.map(async record=>{const bytes=await readFile(join(project,record.path));return {...record,bytes:bytes.length,sha256:sha(bytes),mode:(await stat(join(project,record.path))).mode&0o777};}));expect(after).toEqual(before);postconditionsRemaining();
  await writeFile(join(owned,"proof.json"),JSON.stringify({task_session_id:id,registered,source_before:before,source_after:after,completed,actualRun,output,final_media:{record,bytes:media!.byteLength,sha256:output.final_video.digest,probe},actual_imports:[...model.imports],actual_adopted:[...model.adopted],publication,publication_count:publicationCount,final_history:finalHistory,playback,model_calls:model.calls,scope:"Fresh current form and project; exact source import/adoption; actual shared deterministic one-minute media output. Explicit user source selection, no model vision/semantic-content claim, zero paid calls."},null,2));
 }finally{try{if(entry)await entry.close();}finally{await model.close();}}
});
