import {rename} from "node:fs/promises";
import {join} from "node:path";
import {expect,it} from "vitest";
import {unwrapResource} from "@onepix/application";
import {ResourceSelectionResolver} from "@onepix/library-management";
import {FileSystemResourceAvailabilityStore} from "@onepix/persistence";
import {pipelineCheckpointSchema} from "@onepix/domain";
import {packagedCreationFixture} from "./packaged-creation-fixture.js";
import {CreationTaskSessionService} from "../../src/utility/task-session/creation-service.js";

const original={kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:1,digest:"1e51263cca16bc9bc818d5ce85d3b7c6c5aa831e4fdaa56519f9783cab605ac2"};
// Allow cold inventory/index validation and retain a separate cleanup margin.
const originalDeadlineMs = 220_000;
const historicalTestTimeoutMs = originalDeadlineMs + 40_000;
it("prepares an admitted historical Style under current policy without changing the catalog or replaying unknown media",async()=>{
 const f=await packagedCreationFixture({originalDeadlineMs});let passed=false;
 try{
  const access={actor:"agent" as const,task_scope:{kind:"global" as const},allow_global:true};
  const head=(await f.sources.inventory.headers()).find(value=>value.metadata.ref.id===original.id)!;
  expect(head.metadata.ref.revision).toBe(3);
  expect((await f.sources.inventory.read(original))?.content.metadata.ref).toEqual(original);
  const resolver=new ResourceSelectionResolver({catalog:f.sources.catalog,owners:f.sources.repositories});
  expect(await resolver.resolve(access,{kind:"exact",ref:original})).toMatchObject({status:"error"});
  const task_id=`task_${"h".repeat(26)}`;await f.workspace(task_id);
  const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Explicitly regenerate original work",authoring:{schema_version:1,narration:false,visual_kind:"image",style:original}}};
  const resources=f.entry.dependencies.resources!;
  f.entry.dependencies.resources={...resources,resolve:async()=>{throw Error("held_before_operation");}};
  await expect(f.entry.start(task_id,request)).rejects.toThrow("held_before_operation");f.entry.dependencies.resources=resources;
  const admitted=(await f.entry.originalAdmission(task_id))!;
  const forbidden=async()=>{throw Error("No planning is authorized by this test");};
  const service=new CreationTaskSessionService({entry:f.entry,metadata:f.metadata,clock:f.clock,planner:{get:async()=>undefined,plan:forbidden,recoverGenerate:forbidden,approve:forbidden,reject:forbidden,cancel:forbidden}});
  const waiting=f.stats();await service.initialize();await service.get({schema_version:1,task_session_id:admitted.task_session_id});
  expect(f.stats()).toEqual(waiting);expect(waiting.calls).toBe(0);expect((await f.entry.sessions.get(admitted.task_session_id))!.operations).toEqual([]);
  await f.entry.start(task_id,request);
  const admission=(await f.entry.originalAdmission(task_id))!,state=(await f.entry.sessions.get(admission.task_session_id))!;
  expect(admission).toEqual(admitted);
  expect(admission.document.resource_bindings).toEqual([{ref:original}]);
  expect(state.operations).toHaveLength(1);expect(f.stats().calls).toBe(1);expect(f.stats().renders).toBeGreaterThan(0);
  const store=new FileSystemResourceAvailabilityStore(f.root),receipt=unwrapResource(await store.get({ref:original,policy_key:f.sources.policies.style}));
  expect(receipt?.validation?.validation.state).toBe("passed");expect(receipt?.projection?.state).toBe("ready");
  await f.tasks.saveRun({schema_version:1,task_id,pipeline_id:"standard",pipeline_version:"1.0.0",origin:{kind:"creation",operation_id:admission.operation_id,task_session_id:admission.task_session_id},provider_invocation_scope:"direct",status:"running",created_at:f.clock.now().toISOString(),updated_at:f.clock.now().toISOString()});
  await f.checkpoints.save(pipelineCheckpointSchema.parse({schema_version:1,task_id,pipeline_id:"standard",pipeline_version:"1.0.0",original_request:request,request_sha256:admission.input_digest,completed_stage:null,next_stage:"setup_environment",context:{input:request.input},external_task_refs:{},updated_at:f.clock.now().toISOString()}));
  const choice=await f.stylePreparation.prepare(task_id,f.consumer.signal);expect(choice.style).toEqual(original);
  expect((await f.sources.inventory.headers()).find(value=>value.metadata.ref.id===original.id)).toEqual(head);
  expect(await resolver.resolve(access,{kind:"exact",ref:original})).toMatchObject({status:"error"});
  const counts=f.stats();await f.entry.start(task_id,request);expect(f.stats()).toEqual(counts);
  const metadata=(await f.metadata.get(admission.task_session_id))!;
  expect((await f.access.resolve(metadata,{original:state.session,admissionOperationId:admission.operation_id,signal:f.consumer.signal})).styleRoot).toEqual(original);
  const manifest=receipt!.projection!.manifest_ref!,path=join(f.root,"..","tasks",manifest.task_id,"resources",`j${manifest.digest.slice(0,58)}.json`);
  await rename(path,`${path}.preserved`);
  try{await expect(f.access.resolve(metadata,{original:state.session,admissionOperationId:admission.operation_id,signal:f.consumer.signal})).rejects.toThrow();expect(f.stats()).toEqual(counts);}
  finally{await rename(`${path}.preserved`,path);}
  const wrong=`task_${"w".repeat(26)}`;await f.workspace(wrong);
  await expect(f.entry.start(wrong,{...request,input:{...request.input,authoring:{schema_version:1,style:{...original,digest:"f".repeat(64)}}}})).rejects.toThrow("exact_source_missing");
  expect(f.stats()).toEqual(counts);
  const cancelled=`task_${"c".repeat(26)}`;await f.workspace(cancelled);f.consumer.abort(Error("cancelled_original_request"));
  await expect(f.entry.start(cancelled,request)).rejects.toThrow();expect(f.stats()).toEqual(counts);passed=true;
 }finally{await f.close(passed);}
},historicalTestTimeoutMs);
