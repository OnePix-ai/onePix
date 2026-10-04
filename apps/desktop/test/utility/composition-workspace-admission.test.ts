import {mkdtemp,rm,mkdir,realpath} from "node:fs/promises";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {expect,it} from "vitest";
import {FsTaskStore,FsTaskWorkspaceStore,FsArtifactStore,FsCheckpointStore,TaskResourceStore,FileTaskSessionStore,FileTaskMetadataInitializer} from "@onepix/persistence";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {createDesktopCompositionHost} from "../../src/utility/composition/host.js";
const clock={now:()=>new Date("2026-10-02T08:00:00Z")};
it.each(["pipeline","creation-authority"])("settles real derived-media admission through the actual host %s workspace reader",async mode=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-admission-read-"))),tasksRoot=join(root,"tasks"),task_id=`task_${"q".repeat(26)}`,at=clock.now().toISOString(),signal=new AbortController().signal,workspaces=new FsTaskWorkspaceStore(tasksRoot),tasks=new FsTaskStore(tasksRoot),resources=new TaskResourceStore(tasksRoot),metadata=new FileTaskSessionStore(root),artifacts=new FsArtifactStore(tasksRoot,clock),checkpoints=new FsCheckpointStore(tasksRoot),reads:Promise<unknown>[]=[],events:string[]=[];
 try{
  await workspaces.create({schema_version:1,task_id,display_title:"Original",output_policy:"global",created_at:at,updated_at:at});await mkdir(join(root,"managed"));
  const entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,tasks,workspaces,metadata,artifacts,snapshots:{retainForTasks:async()=>({activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(taskId,request,options)=>{const accepted=(async()=>{const run={schema_version:1 as const,task_id:taskId,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running" as const,origin:options?.origin,provider_invocation_scope:"direct" as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:"global"}});})();return {accepted,completion:accepted};}}});
  await entry.start(task_id,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{text:"Original"}});const parent=(await entry.originalAdmission(task_id))!;
  const forbidden=async()=>{throw Error("No media/provider effect in workspace admission control");};
  // Only media execution is deliberately unavailable; stores and actual host/source authority below are real.
  const host=createDesktopCompositionHost({root,tasksRoot,utilityRoot:join(root,"media"),tasks,workspaces,checkpoints,artifacts,resources,admissions:entry.admissions,sessions:entry.sessions.store,clock,packagedResourcesRoot:resolve("resources"),managedPlaneRoot:join(root,"managed"),runtime:{} as never,runtimeResolver:forbidden,styles:{readRevision:forbidden,get:forbidden},catalog:{getDefault:forbidden},files:{readRange:forbidden} as never,bridge:{render:forbidden},ids:{nextRenderRequestId:()=>{throw Error("No render");},nextCorrelationId:()=>{throw Error("No render");}}});
  expect(host.fullPipeline.options.workspaces).toBe(host.sourceAuthority.options.workspaces);
  let calls=0;
  const admit=async()=>{
   const index=++calls;events.push(`admit:${index}`);
   const original=(mode==="pipeline"?host.fullPipeline.options.workspaces.load(task_id):host.sourceAuthority.resolveProducerOwner(parent.operation_id,signal)).then(result=>{events.push(`original-read:${index}:fulfilled`);return result;},error=>{events.push(`original-read:${index}:rejected`);throw error;});reads.push(original);
   let timer:ReturnType<typeof setTimeout>|undefined;
   try{await Promise.race([original,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{events.push(`admit:${index}:bounded-control-timeout`);reject(Error("actual_task_queue_read_cycle"));},2000);})]);}finally{if(timer)clearTimeout(timer);}
  };
  const operation=resources.putDerivedMedia(task_id,{bytes:new Uint8Array([1,2,3]),mediaType:"image/png",displayName:"owned.png"},admit,signal);
  const outcome=await operation.then(ref=>({ref}),error=>({error}));await Promise.allSettled(reads);console.log(JSON.stringify({mode,events,original_reads_settled:reads.length,outcome:"error" in outcome?String(outcome.error):"published"}));
  expect(outcome).not.toHaveProperty("error");if(!("ref" in outcome))throw Error("No publication");expect((await resources.resolve(outcome.ref)).bytes).toEqual(new Uint8Array([1,2,3]));expect(calls).toBeGreaterThan(1);
  await expect(host.sourceAuthority.resolveProducerOwner(parent.operation_id,AbortSignal.abort())).rejects.toThrow();
  await workspaces.rename(task_id,"Renamed",at);expect((await host.fullPipeline.options.workspaces.load(task_id))?.display_title).toBe("Renamed");
 }finally{await Promise.allSettled(reads);await rm(root,{recursive:true,force:true});}
},15000);
