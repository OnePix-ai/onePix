import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import {defaultCreationLocalToolPolicy} from "@onepix/agent-contracts";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, mkdtemp, readFile, rm, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { unwrapResource, type ResourceMutationContext } from "@onepix/application";
import { videoCreationDocumentSchema, taskSessionSchema } from "@onepix/domain";
import { FileTaskSessionStore, TaskResourceStore } from "@onepix/persistence";
import { SkillResourceOwner, resourceMutationInputSchema, skillResourceBodySchema, type SkillEvaluationPort } from "@onepix/library-management";
import { ToolRegistry } from "@onepix/tools";

import { createCreatorSkillEvaluation } from "../../src/utility/resources/creator-skill-evaluation.js";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { DesktopCreationRunnerFactory, type CreationResourceExecution } from "../../src/utility/task-session/creation-runner-factory.js";
import { creationModelFixture } from "./creation-model-fixture.js";

const body = () => skillResourceBodySchema.parse({schema_version:1,manifest:{schema_version:2,id:"writing",version:"1.0.0",description:"Preserve facts",capabilities:["text"],dependencies:{commands:[],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"editor",max_turns:1,max_retries:0,completion_artifact_kinds:["script"]}},markdown:"---\nname: writing\ndescription: Preserve facts\n---\nKeep both facts.",files:[],resource_dependencies:[],examples:[{id:"two-facts",execution:{kind:"text"},input:"A is red. B is blue.",criteria:[{id:"facts",instruction:"Retain both colors."}]}]});
async function fixture(options:{waiting?:boolean;v2?:boolean;replay?:boolean;unknown?:boolean;limit?:number;removeMetadata?:boolean;tamper?:"context"|"source"|"lookup"}={}) {
 await mkdir(resolve("test-results/native-evidence"),{recursive:true});
 const root=await mkdtemp(join(resolve("test-results/native-evidence"),"creator-evaluation-")),tasksRoot=join(root,"tasks"),clock={now:()=>new Date("2026-09-09T04:00:00Z")};
 const metadata=new FileTaskSessionStore(root),id=`task_session_${"b".repeat(26)}`;
 const entry=new DesktopCreationEntry({root,clock,metadata,workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},kernel:{cancel:async()=>{},startWithAcceptance(){throw Error("Unexpected media");}},snapshots:{retainForTasks:async()=>{throw Error("Unexpected model pin");}}});
 const document=videoCreationDocumentSchema.parse({schema_version:2, work_kind: "video",id:"local-work",revision:0,brief:{title:"Film",objective:"Film",language:"en",output:{schema_version:1,width:64,height:64,fps:{numerator:30,denominator:1},duration_frames:1,duration_tolerance_frames:0}},shots:[],artifacts:[],timeline:{clips:[]},audio_tracks:[],resource_bindings:[]});
 // Main command and reply, two auxiliary calls, plus the optional original review.
 // Per-continuation limits below still independently exercise insufficient allowance.
 const serviceCallLimit=2+2+(options.waiting?1:0);
 await entry.controller.create({operation_id:"original-authority",task_session_id:id,kind:"agent",display_title:"Film",output_policy:"global",scope:"global",document,execution_policy:options.waiting?{schema_version:1,mode:"interactive"}:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:serviceCallLimit,max_cost_microunits:0},local_tool_policy:options.v2?defaultCreationLocalToolPolicy:{schema_version:1,resource_mutations:[{id:"resources.skill.mutate",version:"1.0.0"}],max_tool_calls:8,max_time_ms:300000}});
 await metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:id,kind:"agent",phase:"draft",revision:0,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),display_title:"Film",output_policy:"global",agent_session_ids:[],run_task_ids:[]}),null);
 const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"a".repeat(64),style:"b".repeat(64),skill:"c".repeat(64)}});
 const identity={kind:"skill" as const,id:"writing",scope:{kind:"global" as const}},intent={schema_version:1 as const,action:"validate" as const,identity,expected_revision:0,expected_state_revision:0,reason:"Test the exact method"};
 const frames=new AsyncLocalStorage<{execution:CreationResourceExecution;signal:AbortSignal}>(),controller=new AbortController(),signal=controller.signal;
 let generated=0,allocated=0,replays=0,publications=0;const taskResources=new TaskResourceStore(tasksRoot);const outcomes:unknown[]=[];const evaluationTasks:string[]=[];let removedMetadata:string|undefined;
 let reviewing=options.waiting===true;
 const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async turn=>reviewing?{schema_version:2,type:"submit_review",assistant_message:"Review this exact work",stage:"brief",document_revision:0,artifacts:[],summary:"Original pending review"}:turn.observations.some(observation=>observation.tool.id==="resources.skill.mutate")?{schema_version:2,type:"reply",assistant_message:"Done",rolling_summary:"Done"}:{schema_version:2,type:"command",tool:{id:"resources.skill.mutate",version:"1.0.0"},input:intent,assistant_message:"Validate the saved method"}});
 const runtime={restoreSkillEvaluation:async(...args:Parameters<typeof model.runtime.restoreSkillEvaluation>)=>{evaluationTasks.push(args[0].task_id);const lease=await model.runtime.restoreSkillEvaluation(...args);return{...lease,text_generation:{generate:async(request:Parameters<typeof lease.text_generation.generate>[0])=>{generated++;if(options.unknown)throw Error("Lost original provider response");return{response_format:request.response_format,response:request.response_format==="text"?"A is red and B is blue.":{checks:[{id:"facts",passed:true,evidence:"Both colors are preserved."}]},adapter:{id:"openai-compatible",version:"1.0.0"},diagnostics:[],usage:{input_tokens:20,output_tokens:12,total_tokens:32}} as Awaited<ReturnType<typeof lease.text_generation.generate>>;}}};}};
 const evaluationOptions={current:()=>{const frame=frames.getStore();if(!frame)throw Error("No original execution");return frame;},entry,root,tasksRoot,projects:{get:async()=>undefined},ids:{nextTaskId:()=>{allocated++;return `task_${String(allocated).padStart(26,"a")}`;}},resources:{resolve:taskResources.resolve.bind(taskResources),putJson:async(...args:Parameters<TaskResourceStore["putJson"]>)=>{publications++;return taskResources.putJson(...args);}},runtime,clock,publicationSignal:signal,sources,trialAvailabilityDigest:async()=>"a".repeat(64)};
 const evaluation:SkillEvaluationPort={reconcile:async(context,request)=>{
  const port=createCreatorSkillEvaluation(evaluationOptions),ctx=options.tamper==="context"?{...context,timestamp:"2026-09-09T04:00:01.000Z"}:context;
  const req=options.tamper==="source"?{...request,binding:{...request.binding,resource_ref:{...request.binding.resource_ref,revision:99}}}:request;
  const first=await port.reconcile(ctx,req);outcomes.push(first);
  if(!options.tamper&&options.replay!==false){
   const originalPublications=publications,originalGenerated=generated,originalAllocated=allocated;
   if(options.removeMetadata){
    expect(first).toMatchObject({status:"ok",value:{state:"completed"}});
    expect(evaluationTasks[0]).toBeDefined();
    removedMetadata=join(tasksRoot,evaluationTasks[0]!,"metadata.json");
    await unlink(removedMetadata);
   }
   model.changeModel();const original=frames.getStore()!;
   const replay=await frames.run({...original,execution:{...original.execution,phase:"reconcile"}},()=>createCreatorSkillEvaluation(evaluationOptions).reconcile(ctx,req));
   outcomes.push(replay);expect(publications).toBe(originalPublications);
   if(options.removeMetadata){
    expect(replay).toMatchObject({status:"error"});
    await expect(readFile(removedMetadata!)).rejects.toMatchObject({code:"ENOENT"});
    expect(generated).toBe(originalGenerated);expect(allocated).toBe(originalAllocated);
   }else expect(replay).toEqual(first);
   replays++;
  }
  return first;
 }};
 const owner=new SkillResourceOwner({...sources.ownerDependencies.skill,files:sources.files,bytesDigest:sources.bytesDigest,evaluation,runtime:{snapshot:async()=>({tools:new ToolRegistry(),commands:[],skills:[],capabilities:["text"],permissions:body().manifest.permissions})}});
 unwrapResource(await owner.mutate({actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_save_writing",timestamp:clock.now().toISOString()},{schema_version:1,action:"create",identity,fields:{name:"Writing",summary:"Keep facts",applicability:{stages:["script"],tags:[],languages:["en"],condition:"Editing"}},body:body(),reason:"Save the method"}));
 const skill=await loadCurrentScriptToVideoSkill();
 entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,catalogChanges:async(scope,after)=>unwrapResource(await sources.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),skills:{resolve:()=>skill},verifyArtifact:async()=>{throw Error("Unexpected artifact");},commands:async(_state,binding)=>[{id:"resources.skill.mutate",version:"1.0.0",description:"Validate Skill",sideEffect:"local-write",approval:"conditional",idempotency:"keyed",inputSchema:resourceMutationInputSchema("skill",skillResourceBodySchema),outputSchema:z.unknown(),reconcile:async(input,context)=>{const execution=await binding.resolve(context,"reconcile");return frames.run({execution,signal:context.signal},async()=>({status:"succeeded" as const,output:unwrapResource(await owner.mutate({...execution.access,operation_id:execution.resource_operation_id!,timestamp:execution.action.timestamp},input))}));},execute:async(input,context)=>{
  const original=await binding.resolve(context,"execute"),execution=options.tamper==="lookup"?{...original,phase:"lookup" as const}:original;
  const mutation:ResourceMutationContext={...execution.access,operation_id:execution.resource_operation_id!,timestamp:execution.action.timestamp};
  return frames.run({execution,signal:context.signal},async()=>unwrapResource(await owner.mutate(mutation,input)));
 }}]});
 const run=async()=>{
  const timer=setTimeout(()=>controller.abort(Error("Bounded test execution expired")),150_000);
  try{
   if(reviewing){
    await entry.controller.send({task_session_id:id,event_id:"original-review",text:"Review this work first"});
    const review=await entry.controller.continue({task_session_id:id,continuation_id:"one",model_call_limit:8,tool_call_limit:8,signal});
    const diagnostics=review.status==="awaiting_review"?undefined:(await entry.journal.page(id,{limit:100})).items
      .filter(event=>["action.observation","model.failure","continuation.yield"].includes(event.payload.type));
    expect(review.status,JSON.stringify({review,diagnostics})).toBe("awaiting_review");
    reviewing=false;
   }
   await entry.controller.send({task_session_id:id,event_id:"message-one",text:"Test my saved writing skill"});
   return await entry.controller.continue({task_session_id:id,continuation_id:"one",model_call_limit:options.limit??8,tool_call_limit:8,signal});
  }finally{clearTimeout(timer);}
 };
 return {root,entry,id,outcomes,model,counts:()=>({generated,allocated,replays}),run,close:()=>{controller.abort();return rm(root,{recursive:true,force:true});}};
}
it("uses original creator model, actual task and shared claims; reconstruction reads original calls",async()=>{const f=await fixture({limit:3});try{const run=await f.run();expect(run).toMatchObject({status:"yielded"});expect(f.outcomes,JSON.stringify((await f.entry.journal.page(f.id,{limit:100})).items)).not.toHaveLength(0);expect(f.counts(),JSON.stringify({outcomes:f.outcomes,events:(await f.entry.journal.page(f.id,{limit:100})).items.filter(e=>["action.observation","model.failed"].includes(e.payload.type))})).toEqual({generated:2,allocated:1,replays:1});expect(f.outcomes[0]).toMatchObject({status:"ok",value:{state:"completed",cases:[{checks:[{passed:true}]}]}});const events=(await f.entry.journal.page(f.id,{limit:100})).items;expect(events.filter(e=>e.payload.type==="auxiliary.model.reserve")).toHaveLength(2);expect(f.model.state.restored.every(value=>(value as {snapshot:{revision:number}}).snapshot.revision===1)).toBe(true);}finally{await f.close();}},180000);
it("keeps unknown original provider dispatch reserved without restart resubmission",async()=>{const f=await fixture({unknown:true});try{await f.run();expect(f.counts()).toEqual({generated:1,allocated:1,replays:1});expect(f.outcomes[0]).toMatchObject({status:"ok",value:{state:"pending"}});}finally{await f.close();}},180000);
it.each(["context","source","lookup"] as const)("rejects mismatched original %s before model effects",async tamper=>{const f=await fixture({tamper});try{await f.run();expect(f.counts().generated).toBe(0);expect(f.counts().allocated).toBe(0);expect(f.outcomes[0]).toMatchObject({status:"error"});}finally{await f.close();}},180000);
it("does not allocate a new model pool when shared creator allowance cannot cover the cases",async()=>{const f=await fixture({limit:2});try{await f.run();expect(f.counts().generated).toBe(0);expect(f.outcomes[0]).toMatchObject({status:"ok",value:{state:"unavailable"}});expect((await f.entry.journal.page(f.id,{limit:100})).items.filter(e=>e.payload.type==="auxiliary.model.reserve")).toHaveLength(0);}finally{await f.close();}},180000);

it("rejects existing attempt replay without repairing removed auxiliary metadata",async()=>{
 const f=await fixture({limit:3,removeMetadata:true});
 try{
  await f.run();
  expect(f.outcomes[0]).toMatchObject({status:"ok",value:{state:"completed"}});
  expect(f.outcomes[1]).toMatchObject({status:"error"});
  expect(f.counts()).toEqual({generated:2,allocated:1,replays:1});
 }finally{await f.close();}
},180000);

// Both policy versions cold-build the packaged index before the original review and evaluation.
for (const v2 of [false, true]) {
  it(`validates a real Skill in the original waiting conversation with v2=${v2}`, async () => {
    const f = await fixture({ waiting: true, v2, replay: false });
    try {
      await f.run();
      const events = (await f.entry.journal.page(f.id, { limit: 100 })).items
        .filter(event => ["action.observation", "model.failed"].includes(event.payload.type));
      expect(f.counts(), JSON.stringify({ outcomes: f.outcomes, events })).toEqual({ generated: 2, allocated: 1, replays: 0 });
      expect(f.outcomes[0]).toMatchObject({ status: "ok", value: { state: "completed" } });
      expect((await f.entry.sessions.get(f.id))?.session.pending_review).toBeDefined();
    } finally {
      await f.close();
    }
  }, 240_000);
}
