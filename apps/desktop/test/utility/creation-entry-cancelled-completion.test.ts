import {mkdtemp,mkdir,realpath,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {expect,it} from "vitest";
import {DefaultTaskCoordinator,type TaskStore} from "@onepix/application";
import {FileTaskSessionStore,FsEventStore,FsTaskStore} from "@onepix/persistence";
import type {UtilityEvent} from "@onepix/contracts";
import {NativeExecutionOwnership} from "../../../../packages/node-engine/src/execution-ownership.js";
import {OwnedTaskCoordinator} from "../../../../packages/node-engine/src/owned-task-coordinator.js";
import {createOnePixUserDataLayoutFromRoot,onePixPathFlavorForPlatform} from "../../../../packages/node-engine/src/internal/shared/onepix-user-data-layout.js";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {createUtilityRuntime,createUtilityTaskEventPublisher,type UtilityPort} from "../../src/utility/runtime.js";

it.each(["cancelled","unrelated_error","lost_owner","foreign_task","foreign_origin","foreign_pipeline"] as const)("reconciles only the exact original cancelled direct worker (%s)",async defect=>{
 const home=await realpath(await mkdtemp(join(tmpdir(),"onepix-direct-cancel-")));
 const onePixRoot=join(home,".onepix"),root=createOnePixUserDataLayoutFromRoot(onePixRoot,onePixPathFlavorForPlatform(process.platform)).dataRoot;
 await mkdir(root,{recursive:true});
 const taskId=`task_${"c".repeat(26)}`,clock={now:()=>new Date("2026-11-03T00:00:00Z")};
 const ownership=new NativeExecutionOwnership({onePixRoot,executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)});
 const tasks=new FsTaskStore(join(root,"tasks")),events=new FsEventStore(join(root,"tasks"));
 const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>(),startFinished=Promise.withResolvers<unknown>(),cancelFinished=Promise.withResolvers<unknown>();
 const posted:UtilityEvent[]=[];let listener:((value:unknown)=>void)|undefined,observeSettled=false;
 const port:UtilityPort={postMessage:event=>{posted.push(event);},onMessage:callback=>{listener=callback;return()=>{listener=undefined;};}};
 const guardedTasks:TaskStore={
  listInterrupted:()=>tasks.listInterrupted(),loadMetadata:id=>tasks.loadMetadata(id),loadRun:id=>tasks.loadRun(id),loadStoryboard:id=>tasks.loadStoryboard(id),
  saveMetadata:async(id,value)=>{await ownership.verifyTask(id);await tasks.saveMetadata(id,value);},
  saveRun:async value=>{await ownership.verifyTask(value.task_id);await tasks.saveRun(value);},
  saveStoryboard:async(id,value)=>{await ownership.verifyTask(id);await tasks.saveStoryboard(id,value);},
  saveConfigSnapshot:async(id,value)=>{await ownership.verifyTask(id);await tasks.saveConfigSnapshot(id,value);},
  markUnfinishedInterrupted:async()=>{throw Error("global recovery must not run");},
 };
 const core=new DefaultTaskCoordinator({clock,taskStore:guardedTasks,eventJournal:{read:id=>events.read(id),append:async(id,payload)=>{await ownership.verifyTask(id);return events.append(id,payload);}},publisher:createUtilityTaskEventPublisher(port,clock),execution:{
  start:async()=>{entered.resolve();await finish.promise;return {status:"failed",error:{code:"WORKFLOW_FAILED",message:"Late worker failure",retryable:false}};},
  cancel:async()=>{},interrupt:async()=>{},resume:async()=>{throw Error("must not resume");},
 }});
 const coordinator=new OwnedTaskCoordinator({ownership,coordinator:core,tasks,clock});
 const entry=new DesktopCreationEntry({root,clock,ownership,metadata:new FileTaskSessionStore(root),
  workspaces:{load:async task_id=>({schema_version:1,task_id,display_title:"Cancellation",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()})},
  snapshots:{retainForTasks:async()=>({activate:async()=>{},release:async()=>{}})},artifacts:{list:async()=>[],get:async()=>undefined},
  tasks:{loadMetadata:id=>tasks.loadMetadata(id),loadRun:async id=>{
   const run=await tasks.loadRun(id);if(!run||!observeSettled)return run;
   if(defect==="foreign_task")return {...run,task_id:`task_${"d".repeat(26)}`};
   if(defect==="foreign_origin")return {...run,origin:{kind:"standalone"}};
   if(defect==="foreign_pipeline")return {...run,pipeline_id:"image-to-video"};
   return run;
  }},
  kernel:{cancel:id=>coordinator.cancel(id),startWithAcceptance:(...args)=>{
   const operation=coordinator.startWithAcceptance(...args);
   return {...operation,completion:operation.completion.catch(error=>{
    if(defect==="unrelated_error")throw Error("unrelated_completion_failure");
    if(defect==="lost_owner")throw Object.assign(Error("execution_owner_expired"),{code:"EXECUTION_OWNER_EXPIRED"});
    throw error;
   })};
  }},
 });
 const runtime=createUtilityRuntime(port,clock,{coordinator,creation:{
  start:async(...args)=>{try{await entry.start(...args);startFinished.resolve(undefined);}catch(error){startFinished.resolve(error);throw error;}},
  cancel:async id=>{try{await entry.cancel(id);cancelFinished.resolve(undefined);}catch(error){cancelFinished.resolve(error);throw error;}},
 }});
 try{
  await new Promise<void>(setImmediate);
  listener!({type:"task.start",request_id:"start_original",schema_version:1,task_id:taskId,timestamp:clock.now().toISOString(),input:{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Original film"}}});
  await entered.promise;
  listener!({type:"task.cancel",request_id:"cancel_original",schema_version:1,task_id:taskId,timestamp:clock.now().toISOString()});
  expect(await cancelFinished.promise).toBeUndefined();
  expect(await tasks.loadRun(taskId)).toMatchObject({status:"cancelled",error:{code:"TASK_CANCELLED"}});
  observeSettled=true;finish.resolve();
  const startError=await startFinished.promise;await new Promise<void>(setImmediate);
  if(defect==="cancelled"){
   expect(startError).toBeUndefined();
   expect(posted.filter(event=>event.type==="task.failed")).toEqual([]);
   const admission=(await entry.originalAdmission(taskId))!;
   expect((await entry.sessions.get(admission.task_session_id))?.operations).toMatchObject([{id:admission.operation_id,status:"cancelled",outcome:{status:"cancelled"}}]);
  }else{
   expect(startError).toBeInstanceOf(Error);
   expect(posted.filter(event=>event.type==="task.failed")).toMatchObject([{request_id:"start_original",task_id:taskId,error:{code:"WORKFLOW_FAILED"}}]);
  }
  expect((await tasks.loadRun(taskId))?.status).toBe("cancelled");
  expect((await events.read(taskId)).filter(event=>event.kind==="pipeline").map(event=>event.event.type)).toEqual(["pipeline.cancelled"]);
 }finally{finish.resolve();await coordinator.settle();runtime.dispose();await rm(home,{recursive:true,force:true});}
},15000);
