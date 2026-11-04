import {expect,it} from "vitest";
import {PipelineRunner} from "@onepix/pipelines";
import {DesktopPipelineTerminalOwner} from "../../../../packages/node-engine/src/internal/utility/composition/pipeline-terminal-owner.js";
import {FfmpegMediaExecutor} from "@onepix/media/node";
import {shortDramaPipelineInputSchema} from "@onepix/application";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {dramaCreationFlowFixture} from "./drama-creation-flow-fixture.js";

it("requires a separately captured controlled provider publication and binds request and actual video bytes",async()=>{
 const f=await dramaCreationFlowFixture(),signal=new AbortController().signal;
 try{
  const request={schema_version:1,task_id:f.admission.task_id,correlation_id:`correlation_${"v".repeat(26)}`,selection:{provider_id:"controlled",profile_id:"controlled",model_id:"controlled"},parameters:{duration:1},inputs:[]};
  const authenticate=f.options.authenticateGeneration;
  expect(authenticate).toBeTypeOf("function");
  const output=await f.options.standardTaskServices.create(f.lease).services.assets.generateVideo(request as never,signal);
  const input={admission:f.admission,request,artifact:output.artifact,call_id:`drama_${productionDigest(request).slice(0,48)}`,execution:{kind:"generated" as const}};
  const proof=await authenticate(input,signal);expect(proof.kind).toBe("provider-result");
  await expect(authenticate({...input,request:{...request,parameters:{duration:2}}},signal)).rejects.toThrow("controlled_original_publication");
  await expect(authenticate({...input,artifact:{...output.artifact,digest:"0".repeat(64)} as typeof output.artifact},signal)).rejects.toThrow("controlled_original_publication");
  const original=(await f.artifacts.list(f.admission.task_id)).find(row=>row.sha256===output.artifact.digest)!;
  await (await import("node:fs/promises")).writeFile((await import("node:path")).join(f.tasksRoot,f.admission.task_id,original.path),new Uint8Array([1,2,3]));
  await expect(authenticate(input,signal)).rejects.toThrow();
 }finally{await f.close();}
},60_000);

it("scopes retained original terminal events separately from caption and voice child tasks",async()=>{
 const f=await dramaCreationFlowFixture();
 try{
  const original={kind:"pipeline" as const,event:{schema_version:1 as const,sequence:0,timestamp:f.clock.now().toISOString(),type:"pipeline.completed" as const,output:{task_id:f.admission.task_id}}},child={kind:"pipeline" as const,task_id:`task_${"c".repeat(26)}`,event:{schema_version:1 as const,sequence:0,timestamp:f.clock.now().toISOString(),type:"pipeline.completed" as const,output:{task_id:`task_${"c".repeat(26)}`}}};
  f.events.push(original,child);
  expect(await f.entry.dependencies.events!.read(f.admission.task_id)).toEqual([original]);
  expect(await f.entry.dependencies.events!.read(child.task_id)).toEqual([child]);
  expect(await f.entry.dependencies.events!.read(`task_${"v".repeat(26)}`)).toEqual([]);
 }finally{await f.close();}
},60_000);


it.each([{dialogue:true,width:480,height:854},{dialogue:false,width:1080,height:1920}])("publishes factual native pixels independently of the HD final canvas (dialogue=$dialogue)",async scenario=>{
 const f=await dramaCreationFlowFixture(undefined,scenario.dialogue?{dialogue:{category:"human"}}:{}),signal=new AbortController().signal;
 try{
  if("kind"in f.admission.request)throw Error("Original pipeline required");
  const input=shortDramaPipelineInputSchema.parse(f.admission.request.input);expect(input.output).toMatchObject({width:1080,height:1920,fps:{numerator:30,denominator:1}});
  const request={schema_version:1,task_id:f.admission.task_id,correlation_id:`correlation_${"g".repeat(26)}`,selection:input.video.selection,width:1080,height:1920,parameters:{duration:1},inputs:[]},output=await f.options.standardTaskServices.create(f.lease).services.assets.generateVideo(request as never,signal),record=f.options.manifest.resolve(output.artifact);
  if(!record)throw Error("Independent published clip record missing");
  const inspected=await new FfmpegMediaExecutor({artifactStore:f.artifacts,runtime:f.h.runtime,utilityRoot:f.h.root,inputBytes:{resolve:async ref=>ref.digest===output.artifact.digest?f.artifacts.getVerified(record):undefined}}).execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:output.artifact},{taskId:f.admission.task_id,correlationId:`correlation_${"q".repeat(26)}`,signal});
  expect(inspected.kind).toBe("composition-source");if(inspected.kind!=="composition-source"||inspected.evidence.kind!=="video")throw Error("Actual decoded video evidence required");
  expect(inspected.evidence).toMatchObject({kind:"video",width:scenario.width,height:scenario.height});expect(inspected.evidence.frames).toHaveLength(30);
  const first=inspected.evidence.frames[0]!,next=inspected.evidence.frames[1]!,tb=inspected.evidence.time_base;expect(Number(BigInt(next.pts)-BigInt(first.pts))*tb.numerator/tb.denominator).toBeCloseTo(1/30,12);
  expect(output.probe.streams.find(stream=>stream.codec_type==="video")).toMatchObject({width:scenario.width,height:scenario.height});
  const proof=await f.options.authenticateGeneration({admission:f.admission,request,artifact:output.artifact,call_id:`drama_${productionDigest(request).slice(0,48)}`,execution:{kind:"generated"}},signal);expect(proof.kind).toBe("provider-result");
  if(proof.kind!=="provider-result")throw Error("Original independent publication required");const captured=JSON.parse(new TextDecoder().decode((await f.resources.resolve(proof.result_ref,signal)).bytes));expect(captured.artifact).toEqual(output.artifact);expect(captured.request).toEqual(request);
 }finally{await f.close();}
},60_000);


it("authenticates the original confirmed review while awaiting review before the real kernel resumes",async()=>{
 const f=await dramaCreationFlowFixture({schema_version:1,mode:"interactive"}),signal=new AbortController().signal;
 try{
  if("kind"in f.admission.request)throw Error("Original pipeline required");
  const runner=new PipelineRunner({terminalCapture:new DesktopPipelineTerminalOwner({root:f.root,tasksRoot:f.tasksRoot,tasks:f.tasks,workspaces:f.workspaces,checkpoints:f.checkpoints,artifacts:f.artifacts,creationAuthority:f.authority}),clock:f.clock,checkpointStore:f.checkpoints,requestHasher:{hash:async value=>productionDigest(value)},pipelineEventSink:{emit:async event=>{f.events.push({kind:"pipeline",event});}},traceSink:{emit:async()=>{}},sleeper:{sleep:async()=>{throw Error("No hidden retry");}}}),params={taskId:f.admission.task_id,definition:f.created.definition,services:f.created.services,signal},first=await runner.run({...params,input:f.admission.request.input});
  expect(first.status).toBe("awaiting_review");if(first.status!=="awaiting_review")throw Error("Original brief review required");expect(first.review.stage).toBe("brief");await f.tasks.saveRun({...f.run,status:"awaiting_review",review:first.review});
  const observed:string[]=[],original=f.entry.dependencies.producerStageResume;if(!original)throw Error("Real producer resume authority missing");
  f.entry.dependencies.producerStageResume=async(...args)=>{const run=await f.tasks.loadRun(f.admission.task_id);observed.push(`verify:${run?.status}`);expect(run?.status).toBe("awaiting_review");await original(...args);};
  let next:Awaited<ReturnType<typeof runner.resume>>|undefined;
  f.setResume(async task=>{const run=await f.tasks.loadRun(task);observed.push(`kernel:${run?.status}`);expect(run?.status).toBe("awaiting_review");await f.tasks.saveRun({...f.run,status:"running"});next=await runner.resume(params);if(next.status!=="awaiting_review")throw Error("Original script review required");await f.tasks.saveRun({...f.run,status:"awaiting_review",review:next.review});});
  await expect(f.entry.resume(f.admission.task_id,f.admission.task_session_id)).rejects.toThrow(/stage_confirmation_required/u);expect(observed).toEqual([]);
  const current=(await f.entry.sessions.get(f.admission.task_session_id))!;await f.entry.sessions.confirmReview({task_session_id:f.admission.task_session_id,expected_revision:current.revision,operation_id:"actual_resume_boundary_confirmation",stage:"brief",document_revision:current.document.revision});
  await f.entry.resume(f.admission.task_id,f.admission.task_session_id);expect(observed).toEqual(["verify:awaiting_review","kernel:awaiting_review"]);expect((await f.tasks.loadRun(f.admission.task_id))?.status).toBe("awaiting_review");expect((await f.entry.sessions.get(f.admission.task_session_id))!.session.pending_review?.stage).toBe("script");expect([f.calls.image.length,f.calls.speech.length,f.calls.video.length]).toEqual([0,0,0]);
 }finally{await f.close();}
},60_000);
