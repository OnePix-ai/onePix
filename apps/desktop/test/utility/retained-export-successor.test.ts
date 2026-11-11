import {rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {artifactRefSchema,pipelineCheckpointSchema,resourceRefSchema} from "@onepix/domain";
import {FsArtifactStore,FsTaskStore,FsTaskWorkspaceStore,TaskResourceStore} from "@onepix/persistence";
import {NativeRetainedExportSuccessor} from "../../../../packages/node-engine/src/internal/utility/short-drama/retained-export-successor.js";
import {productionBytesDigest,productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {NativeProductionStageStore} from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import {StandardArtifactManifestRegistry} from "../../../../packages/node-engine/src/internal/utility/standard/media-service.js";
import {completedCreationArtifacts,completedCreationVideo} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-output.js";
import {createDesktopCompositionHost} from "../../../../packages/node-engine/src/internal/utility/composition/host.js";
import {harness,imageBytes} from "../../../../packages/media/test/composition-fixture.js";
import {dramaProductionHostFixture} from "./drama-production-host-fixture.js";
import {dramaCreationFlowFixture} from "./drama-creation-flow-fixture.js";

it("resolves the native producer owner inside successor task resource and artifact commits",async()=>{
 const f=await dramaCreationFlowFixture(),signal=new AbortController().signal;
 try{
  const host=createDesktopCompositionHost(f.compositionHostOptions),{task_id,operation_id}=f.admission;
  const admit=async()=>{
   let timer:ReturnType<typeof setTimeout>|undefined;
   try{
    const owner=await Promise.race([
     host.sourceAuthority.resolveProducerOwner(operation_id,signal),
     new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(Error("Producer authority reentered its task write lock")),3_000);}),
    ]);
    expect(owner.parent).toEqual(f.admission);
   }finally{clearTimeout(timer);}
  };
  await expect(f.resources.putJson(task_id,{retained_export:true},signal,admit)).resolves.toMatchObject({task_id});
  const bytes=imageBytes([40,50,60]);
  await expect(f.artifacts.put({task_id,path:"media/recovery.png",kind:"image",bytes,admit})).resolves.toMatchObject({sha256:productionBytesDigest(bytes)});
 }finally{await f.close();}
},30000);

it("publishes successor-owned copies of the exact original movie and recovered thumbnail",async()=>{
 const h=await harness(),signal=new AbortController().signal,clock={now:()=>new Date("2026-11-11T00:00:00.000Z")},tasksRoot=join(h.root,"tasks");
 try{
  const f=await dramaProductionHostFixture(),seed=f.f.f.admission;
  const artifacts=new FsArtifactStore(tasksRoot,clock),tasks=new FsTaskStore(tasksRoot),resources=new TaskResourceStore(tasksRoot);
  const manifest=new StandardArtifactManifestRegistry(),project_id=`project_${"r".repeat(26)}`;
  const resource=(task_id:string)=>resourceRefSchema.parse({schema_version:1,task_id,id:`res_${"a".repeat(26)}`,digest:"b".repeat(64)});
  const makeAdmission=(task_id:string,parent:string,input:unknown)=>{
   const value:CreationAdmissionV2={...seed,task_id,task_session_id:`task_session_${task_id}`,operation_id:`operation_${task_id}`,project_id,scope:"project",
    series_parent:{task_id:parent,operation_id:`operation_${parent}`,identity_digest:"c".repeat(64),plan:resource(parent),node_id:"episode_recovery"},
    source:{kind:"series_child",execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:seed.document.revision}},
    request:{schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:JSON.parse(JSON.stringify(input))}};
   value.input_digest=productionDigest(value.request);value.identity_digest=productionDigest(creationAdmissionIdentity(value));return value;
  };
  if(seed.document.work_kind!=="video")throw Error("Expected authored episode");
  const output={...seed.document.brief.output,width:160,height:90},input={...f.input,output};
  const original=makeAdmission("task_old_episode","task_old_series",input);
  const target=makeAdmission("task_new_episode","task_new_series",{...input,retained_export:{schema_version:1,original_task_id:original.task_id}});
  for(const task of [original,target]){
   const at=clock.now().toISOString();
   await tasks.saveMetadata(task.task_id,{task_id:task.task_id,status:"pending",input:{},created_at:at});
   await new FsTaskWorkspaceStore(tasksRoot).create({schema_version:1,task_id:task.task_id,project_id,output_policy:"project",display_title:"Retained export fixture",created_at:at,updated_at:at});
  }
  const frames=output.duration_frames,rate=`${output.fps.numerator}/${output.fps.denominator}`,seconds=frames*output.fps.denominator/output.fps.numerator;
  const movie=(await h.run(["-f","lavfi","-i",`testsrc2=size=160x90:rate=${rate}`,"-frames:v",String(frames),"-c:v","libx264","-preset","ultrafast"],"mp4")).bytes;
  const png=imageBytes([20,60,90]),videoRecord=await artifacts.put({task_id:original.task_id,kind:"video",path:"media/original.mp4",bytes:movie});
  const pngRecord=await artifacts.put({task_id:original.task_id,kind:"image",path:"media/recovered.png",bytes:png});
  const ref=(record:typeof videoRecord,id:string)=>artifactRefSchema.parse({schema_version:1,task_id:record.task_id,id:`art_${id.repeat(26)}`,kind:record.kind,digest:record.sha256});
  const work_ref=await resources.putJson(original.task_id,{...original.document,brief:{...original.document.brief,output}},signal);
  const snapshot=await resources.putJson(original.task_id,{original:true},signal),receipt_ref=await resources.putJson(original.task_id,{verified:true},signal);
  const publication={owner_id:"native_fixture",artifact:ref(videoRecord,"v"),path:videoRecord.path,size:videoRecord.size,work_ref,receipt_ref,
   probe:{format:{duration:seconds,format_name:"mov,mp4"},streams:[{codec_type:"video" as const,codec_name:"h264",width:160,height:90}]},
   thumbnail:{artifact:ref(pngRecord,"t"),path:pngRecord.path,size:pngRecord.size,receipt_ref}};
  const checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id:original.task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",
   request_sha256:original.input_digest,original_request:original.request,completed_stage:"produce_assets",next_stage:"post_production",
   external_task_refs:{},context:{task_id:original.task_id,input,snapshot,production_work:work_ref},updated_at:clock.now().toISOString()});
  const run={schema_version:1 as const,task_id:target.task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",status:"running" as const,provider_invocation_scope:"direct" as const,
   origin:{kind:"creation" as const,operation_id:target.operation_id,task_session_id:target.task_session_id},created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()};
  let authority=true;
  const options:ConstructorParameters<typeof NativeRetainedExportSuccessor>[0]={artifacts,resources,manifest,checkpoints:{load:async()=>checkpoint},
   originalAdmission:async id=>[original,target].find(row=>row.task_id===id),projectPublications:{load:async()=>undefined},
   source:async()=>{if(!authority)throw Error("source authorization changed");return original;},
   composition:()=>({sourceAuthority:{resolveProducerOwner:async()=>({parent:target,run})},fullPipeline:{
    preflightRetainedExport:async request=>request.verifyAuthority(signal),
    recoverRetainedExport:recover,
    verifyRetainedExport:async request=>{expect(request.receipt_ref).toEqual(receipt_ref);await request.verifyAuthority(signal);return publication;},
   }}),
  };
  const recover=vi.fn<ReturnType<typeof options.composition>["fullPipeline"]["recoverRetainedExport"]>(async request=>{
   expect(request.task_id).toBe(original.task_id);await request.verifyAuthority(signal);return{status:"ready",publication};
  });
  const successor=new NativeRetainedExportSuccessor(options);
  await successor.preflight(target,signal);
  expect(recover).not.toHaveBeenCalled();
  const reference=await successor.produce(target,signal),result=await successor.finalize(target,reference,signal);
  expect(await new NativeProductionStageStore({...options,admission:target}).read("final",signal)).toEqual({output:result,composition:reference});
  expect(result.final_video).toMatchObject({task_id:target.task_id,digest:productionBytesDigest(movie)});
  expect(result.thumbnail).toMatchObject({task_id:target.task_id,digest:productionBytesDigest(png)});
  expect(result.inventory.map(row=>row.operation)).toEqual(["final","thumbnail"]);
  expect(completedCreationVideo("short-drama",result)).toEqual({ref:result.final_video,probe:publication.probe});
  expect(completedCreationArtifacts("short-drama",result)).toEqual([result.final_video,result.thumbnail]);
  const moviePath=result.inventory[0]!.path;
  expect(Buffer.from(await artifacts.get(target.task_id,moviePath)??[]).equals(movie)).toBe(true);
  expect(Buffer.from(await artifacts.get(original.task_id,videoRecord.path)??[]).equals(movie)).toBe(true);
  const reopened=new NativeRetainedExportSuccessor({...options,manifest:new StandardArtifactManifestRegistry()});
  expect(await reopened.produce(target,signal)).toEqual(reference);
  expect(await reopened.verify(target,result,signal)).toEqual(result);
  expect(recover).toHaveBeenCalledTimes(1);
  authority=false;
  await expect(reopened.verify(target,result,signal)).rejects.toThrow("source authorization changed");
  authority=true;
  await writeFile(join(tasksRoot,target.task_id,moviePath),new Uint8Array(movie.length));
  await expect(reopened.verify(target,result,signal)).rejects.toThrow();
 }finally{await rm(h.root,{recursive:true,force:true});}
},30000);
