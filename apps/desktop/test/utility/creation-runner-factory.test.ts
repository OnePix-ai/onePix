import { creationAppliedResourceProof } from "@onepix/agent-contracts";
import { sourcePage } from "../../../../packages/agent-contracts/test/creation-source-fixture.js";
import { loadCreationResources } from "../../src/utility/task-session/creation-resources.js";
import { creationModelFixture } from "./creation-model-fixture.js";
import { creationModelIdentitySchema } from "../../src/utility/agent/runtime-factory.js";
import { FileCreationModelPinStore } from "@onepix/persistence";
import { writeAgentRecord } from "../../../../packages/persistence/src/agent-record-file.js";
import { StyleFontLoader } from "../../../../packages/resources/src/node/style-font-loader.js";
import { StyleSourceValidator } from "../../../../packages/resources/src/node/style-source-validator.js";
import { defaultCreationLocalToolPolicy } from "@onepix/agent-contracts";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { createHash } from "node:crypto";
import { canonicalCreationValue, unwrapResource } from "@onepix/application";
import { type ResourceIdentity, resourceOperationSchema, styleProfileBodySchema } from "@onepix/domain";
import { FileResourceAttachmentStore, FileResourceCatalog, FileResourceIntentAdmissionStore, FileResourceOwnerRepository, FileKnowledgeProjectionStore } from "@onepix/persistence";
import { describeResource, KnowledgeResourceOwner, MemoryResourceOwner, SkillResourceOwner, StyleResourceOwner, createResourceToolkit, TaskBoundSkillRuntime, knowledgeResourceBodySchema, memoryResourceBodySchema, skillResourceBodySchema } from "@onepix/library-management";
import { createResourceAgentCommands } from "../../src/utility/agent/resource-commands.js";
import { z } from "zod";
import { AgentCommandRegistry, type AgentCommandRunContext, createPipelineCommandDefinition } from "@onepix/agent-execution";
import { skillManifestSchema } from "@onepix/skills";
import { mkdtemp, rm, readFile, readdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { FileTaskSessionStore } from "@onepix/persistence";
import { creationDocumentSchema, taskSessionSchema } from "@onepix/domain";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import * as factory from "../../src/utility/task-session/creation-runner-factory.js";
it("opens the real creator runner with the actual leased decision port and releases once", async () => {
  const root = await mkdtemp(join(tmpdir(), "desktop-creator-"));
  try {
    const clock = {
      now: () => new Date("2026-09-07T00:00:00Z")
    };
    const metadata = new FileTaskSessionStore(root);
    const entry = new DesktopCreationEntry({
      root,
      clock,
      metadata,
      workspaces: {
        async load() {
          return undefined;
        }
      },
      tasks: {
        async loadRun() {
          return undefined;
        },
        async loadMetadata() {
          return undefined;
        }
      },
      artifacts: {
        async list() {
          return [];
        },
        async get() {
          return undefined;
        }
      },
      kernel: {
        async cancel() {},
        startWithAcceptance() {
          throw Error("unexpected paid call");
        }
      },
      snapshots: {
        async retainForTasks() {
          throw Error("unexpected pin");
        }
      }
    });
    const id = `task_session_${"a".repeat(26)}`;
    await entry.sessions.create({
      task_session_id: id,
      scope: "global",
      resource_catalog_revision: 0,
      execution_policy: {
        schema_version: 1,
        mode: "interactive"
      },
      document: creationDocumentSchema.parse({
        schema_version: 1,
        id: "work",
        revision: 0,
        brief: {
          title: "Film",
          objective: "Film",
          language: "zh-CN",
          output: {
            schema_version: 1,
            width: 1080,
            height: 1920,
            fps: {
              numerator: 30,
              denominator: 1
            },
            duration_frames: 1,
            duration_tolerance_frames: 0
          }
        },
        shots: [],
        artifacts: [],
        timeline: {
          clips: []
        },
        audio_tracks: [],
        resource_bindings: []
      })
    });
    const document = (await entry.sessions.get(id))!.document;
    await entry.controller.create({
      operation_id: "initialize",
      task_session_id: id,
      kind: "agent",
      display_title: "Film",
      output_policy: "global",
      scope: "global",
      document,
      execution_policy: {
        schema_version: 1,
        mode: "interactive"
      },
      resource_catalog_revision: 0,
      resources: [],
      models: [],
      budget: {
        max_calls: 1,
        max_cost_microunits: 0
      }
    });
    await metadata.save(taskSessionSchema.parse({
      schema_version: 1,
      task_session_id: id,
      kind: "agent",
      phase: "draft",
      revision: 0,
      created_at: clock.now().toISOString(),
      updated_at: clock.now().toISOString(),
      display_title: "Film",
      output_policy: "global",
      agent_session_ids: [],
      run_task_ids: []
    }), null);
    const skill = skillManifestSchema.parse(JSON.parse(await readFile("resources/skills/script-to-video.v1.json", "utf8")));
    let calls = 0;
    let releases = 0;
    const composed = new factory.DesktopCreationRunnerFactory({catalogChanges:async (scope,after)=>unwrapResource(await new FileResourceCatalog({root,describe:describeResource}).changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),
      entry,
      runtime: creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(){calls++;return {schema_version:1,type:"reply",assistant_message:"What style?",rolling_summary:"Film style is unspecified"};}},()=>{releases++;}).runtime,
      async commands() {
        return [createPipelineCommandDefinition({
          async start() {
            throw Error("unexpected bypass");
          }
        })];
      },
      skills: {
        resolve() {
          return skill;
        }
      },
      async verifyArtifact() {
        throw Error("unexpected artifact");
      }
    });
    entry.controller.dependencies.runners = composed;
    await entry.controller.send({
      task_session_id: id,
      event_id: "message",
      text: "Help create a film"
    });
    const result = await entry.controller.continue({
      task_session_id: id,
      continuation_id: "run",
      model_call_limit: 2,
      tool_call_limit: 2,
      signal: new AbortController().signal
    });
    expect(result.status).toBe("yielded");
    expect(calls).toBe(1);
    expect(releases).toBe(1);
  } finally {
    await rm(root, {
      recursive: true,
      force: true
    });
  }
});

// The only substituted boundary is external model transport; controller, journals,
// command adapter, toolkit and resource mutations below use their real implementations.
async function localFixture(options: { root?: string; parentCalls?: number; resources?:ReturnType<typeof creationAppliedResourceProof>[]; research?: boolean|"search"; policy?: import("@onepix/agent-contracts").CreationLocalToolPolicy; mode?: "interactive" | "direct" | "plan_review"; project_id?: string } = {}) {
 const root=options.root ?? await mkdtemp(join(tmpdir(),"creator-local-policy-")),clock={now:()=>new Date("2026-09-09T04:00:00Z")};
 const metadata=new FileTaskSessionStore(root),id=`task_session_${"b".repeat(26)}`;
 const entry=new DesktopCreationEntry({root,clock,metadata,workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},kernel:{cancel:async()=>{},startWithAcceptance(){throw Error("unexpected paid call");}},snapshots:{retainForTasks:async()=>{throw Error("unexpected provider pin");}}});
 const document=creationDocumentSchema.parse({schema_version:1,id:"local-work",revision:0,brief:{title:"Film",objective:"Film",language:"zh-CN",output:{schema_version:1,width:64,height:64,fps:{numerator:30,denominator:1},duration_frames:1,duration_tolerance_frames:0}},shots:[],artifacts:[],timeline:{clips:[]},audio_tracks:[],resource_bindings:[]});
 await entry.controller.create({operation_id:"original-local-authority",task_session_id:id,kind:"agent",display_title:"Film",output_policy:options.project_id?"project":"global",scope:options.project_id?"project":"global",...(options.project_id?{project_id:options.project_id}:{}),document,execution_policy:options.mode==="direct"?{schema_version:1,mode:"direct",submitted_input_revision:0}:options.mode==="plan_review"?{schema_version:1,mode:"plan_review",approved_plan_revision:null}:{schema_version:1,mode:"interactive"},resource_catalog_revision:0,resources:options.resources??[],models:[],budget:{max_calls:options.parentCalls ?? 1,max_cost_microunits:0},...(options.policy?{local_tool_policy:options.policy}:{}),...(options.research?{research_authorization:{schema_version:1,allowed_actions:options.research==="search"?["web.search"]:["browser.open"],connectors:options.research==="search"?["tavily"]:[],network_policy:"public_only",budget:{max_operations:32,max_network_requests:128,max_bytes:16777216,max_time_ms:300000,cost_policy:options.research==="search"?{kind:"unknown_allowed"}:{kind:"bounded",max_cost_microunits:0}}}}:{})});
 await metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:id,kind:"agent",phase:"draft",revision:0,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),display_title:"Film",output_policy:options.project_id?"project":"global",...(options.project_id?{project_id:options.project_id}:{}),agent_session_ids:[],run_task_ids:[]}),null);
 const skill=skillManifestSchema.parse(JSON.parse(await readFile("resources/skills/script-to-video.v1.json","utf8")));
 const turns: import("@onepix/agent-contracts").CreationTurnV1[]=[];
 const state:{binding?:factory.CreationResourceExecutionBinding;skill:typeof skill;commands:import("@onepix/agent-execution").AgentCommandDefinition<unknown,unknown>[];decide:(turn:import("@onepix/agent-contracts").CreationTurnV1)=>Promise<import("@onepix/agent-contracts").CreationDecisionV1>}={skill,commands:[],decide:async()=>({schema_version:1,type:"reply",assistant_message:"Done",rolling_summary:"Done"})};
 const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async turn=>{turns.push(turn);return state.decide(turn);}});
 const open=()=>new factory.DesktopCreationRunnerFactory({catalogChanges:async (scope,after)=>unwrapResource(await new FileResourceCatalog({root,describe:describeResource}).changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),entry,runtime:model.runtime,commands:async(_state,binding)=>{state.binding=binding;return state.commands;},skills:{resolve:()=>state.skill},verifyArtifact:async()=>{throw Error("unexpected artifact");}});
 entry.controller.dependencies.runners=open();
 const run=async(continuation="local-turn",tools=8,models=8,signal=new AbortController().signal)=>{await entry.controller.send({task_session_id:id,event_id:`message-${continuation}`,text:"Maintain my local resources"});return entry.controller.continue({task_session_id:id,continuation_id:continuation,model_call_limit:models,tool_call_limit:tools,signal});};
 return {root,clock,id,entry,metadata,skill,turns,state,model,open,run,close:()=>rm(root,{recursive:true,force:true})};
}
const localPolicy=()=>({schema_version:1 as const,resource_mutations:[{id:"resources.memory.mutate" as const,version:"1.0.0" as const}],max_tool_calls:8,max_time_ms:300000});
const reply=()=>({schema_version:1 as const,type:"reply" as const,assistant_message:"Done",rolling_summary:"Done"});
const command=(id:string,input:import("@onepix/agent-contracts").JsonValue={})=>({schema_version:1 as const,type:"command" as const,tool:{id,version:"1.0.0" as const},input,assistant_message:"Use the local resource"});
const claimTrialCommand=(decision:ReturnType<typeof command>,trial:{trial_id:string;cases:import("@onepix/persistence").SkillEvaluationTrialAdmission["cases"]},example_id:string,check_id:string)=>{
 const expected=trial.cases.find(item=>item.example_id===example_id&&item.check_id===check_id);if(!expected)throw Error("fixture original controlled case missing");
 return {...decision,skill_trial:{schema_version:1 as const,trial_id:trial.trial_id,example_id,check_id,input_digest:expected.input_digest}};
};
it("discovers and executes a real registered read absent from selected Skill permissions",async()=>{
 const f=await localFixture();try{
  let reads=0;f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read local state",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}).strict(),outputSchema:z.object({value:z.string()}),execute:async()=>{reads++;return{value:"original"};}}];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.local-read");
  expect((await f.run()).status).toBe("yielded");expect(reads).toBe(1);expect(f.turns[0]!.tools.map(x=>x.tool.id)).toEqual(["resources.local-read"]);
 }finally{await f.close();}
});
it("offers a Skill only the research actions registered and allowed by the original creator",async()=>{
 const f=await localFixture({research:true});try{
  f.state.commands=[
   {id:"browser.open",version:"1.0.0",description:"Open",sideEffect:"research",approval:"conditional",idempotency:"keyed",inputSchema:z.object({}).strict(),outputSchema:z.object({}),execute:async()=>({}),lookup:async()=>undefined,reconcile:async()=>({status:"succeeded",output:{}})},
   {id:"resources.check",version:"1.0.0",description:"Check",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}).strict(),outputSchema:z.object({commands:z.array(z.string())}),execute:async(_input,ctx)=>{
    const original=await f.state.binding!.resolve(ctx,"execute");
    const grants=await f.state.binding!.skillGrants(original);
    return {commands:grants.commands.map(ref=>ref.id)};
   }}
  ];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.check");
  expect((await f.run()).status).toBe("yielded");
  expect(f.turns.at(-1)?.observations.at(-1)?.output).toMatchObject({commands:["browser.open","resources.check"]});
 }finally{await f.close();}
});
it("presents an admitted candidate only after its original settled trial action", async () => {
 const { FileSkillEvaluationTrialStore } = await import("@onepix/persistence");
 const f = await localFixture({ policy: defaultCreationLocalToolPolicy });
 try {
  const ref = {kind:"skill" as const,id:"trial.method",scope:{kind:"global" as const},revision:0,digest:"a".repeat(64)};
  const boundaries:unknown[]=[];
  f.entry.dependencies.resources={resolve:async(_metadata,boundary)=>{boundaries.push(boundary?.trial);return {pages:[],diagnostics:[]};}};
  f.state.commands=[{id:"resources.skill.trial",version:"1.0.0",description:"Admit",sideEffect:"local-write",approval:"conditional",idempotency:"keyed",inputSchema:z.object({ref:z.unknown()}),outputSchema:z.object({trial_id:z.string()}),execute:async(_input,ctx)=>{
   const execution=await f.state.binding!.resolve(ctx,"execute");
   const trial_id="trial_original_action";
   await new FileSkillEvaluationTrialStore(f.root).admit({schema_version:1,trial_id,admission_operation_id:execution.resource_operation_id,task_session_id:f.id,original_owner_digest:execution.original.identity_digest,continuation_id:"trial-bound",action_event_id:execution.action.event_id,action_operation_id:execution.action.payload.type==="action.intent"?execution.action.payload.operation_id:"wrong",document_revision:execution.action.document_revision,candidate_state_revision:0,scope:{kind:"global"},candidate_ref:ref,bundle_digest:"b".repeat(64),examples_digest:"c".repeat(64),dependency_digest:"d".repeat(64),policy_digest:"e".repeat(64),model_digest:execution.model.model_digest,availability_digest:"f".repeat(64),page_digest:"1".repeat(64),admitted_at:execution.action.timestamp,deadline_at:new Date(Date.parse(execution.continuation.timestamp)+300000).toISOString()});
   return {trial_id};
  },lookup:async()=>undefined,reconcile:async()=>({status:"unknown" as const,output:null})}];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.skill.trial",{schema_version:1,ref});
  expect((await f.run("trial-bound")).status).toBe("yielded");
  expect(boundaries[0]).toBeUndefined();
  expect(boundaries[1]).toMatchObject({trial_id:"trial_original_action",candidate_ref:ref,state_revision:0,page_digest:"1".repeat(64)});
 }finally{await f.close();}
});
it("bounds local reads by the original continuation cap instead of resetting on replay",async()=>{
 const f=await localFixture({policy:{...localPolicy(),max_tool_calls:1}});try{
  let reads=0;f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read local state",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}).strict(),outputSchema:z.object({value:z.string()}),execute:async()=>{reads++;return{value:"original"};}}];
  f.state.decide=async turn=>turn.observations.length>=2?reply():command("resources.local-read");
  expect((await f.run("bounded",8)).status).toBe("yielded");expect(reads).toBe(1);
  { f.entry.controller.dependencies.runners=f.open();await f.entry.controller.continue({task_session_id:f.id,continuation_id:"bounded",model_call_limit:99,tool_call_limit:99,signal:new AbortController().signal}); }
  expect(reads).toBe(1);
 }finally{await f.close();}
});

async function memoryCommands(f: Awaited<ReturnType<typeof localFixture>>) {
 const isSystemId=()=>false,files=new FileResourceAttachmentStore({root:f.root,isSystemId});
 const common=<T>(kind:ResourceIdentity["kind"],body:z.ZodType<T>)=>({repository:new FileResourceOwnerRepository({root:f.root,kind,body,isSystemId}),admissions:new FileResourceIntentAdmissionStore({root:f.root,kind,body,isSystemId}),isSystemId,digests:{digest:async(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex")}});
 const memory=common("memory",memoryResourceBodySchema),bytesDigest={digest:async(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex")};
 const runtime=new TaskBoundSkillRuntime({bytesDigest,resolveGrants:async()=>undefined,sources:{readEffectiveSource:(context,ref):ReturnType<SkillResourceOwner["readEffectiveSource"]>=>owners.skill.readEffectiveSource(context,ref)}});
 const owners={memory:new MemoryResourceOwner({...memory,evidence:{resolve:async()=>undefined},publications:memory.repository}),knowledge:new KnowledgeResourceOwner({...common("knowledge",knowledgeResourceBodySchema),files,projections:new FileKnowledgeProjectionStore({root:f.root,files})}),skill:new SkillResourceOwner({...common("skill",skillResourceBodySchema),files,bytesDigest,runtime}),style:new StyleResourceOwner({...common("style",styleProfileBodySchema),files,bytesDigest,validation:new StyleSourceValidator({files,fonts:new StyleFontLoader({packagedRoot:resolve("resources"),files})})})};
 const catalog=new FileResourceCatalog({root:f.root,describe:value=>({...value.metadata,state_revision:value.state.state_revision,status:value.state.status,default_bindings:[...value.defaults],system_protected:false,allowed_operations:[...resourceOperationSchema.options],restrictions:[]})});
 const toolkit=createResourceToolkit({owners,catalog,files});
 f.state.commands=[...createResourceAgentCommands({toolkit,access:async context=>{
  expect(context.task.id).toBe(`agtask_${createHash("sha256").update(canonicalCreationValue(f.id)).digest("hex").slice(0,32)}`);
  const session=await f.metadata.get(f.id);if(!session||session.project_id)throw Error("original task scope changed");
  return{task_scope:{kind:"global"},allow_global:true};},now:()=>f.clock.now().toISOString()})];
 const intent={schema_version:1,action:"create",identity:{kind:"memory",id:"creator.saved",scope:{kind:"global"}},fields:{name:"Saved preference",summary:"Concise",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,preference_key:"concise",content:"Concise subtitles",basis:"inferred",evidence:[{kind:"inference",rationale:"Candidate from draft"}],merged_sources:[]},reason:"Save this reusable candidate"};
 return{owners,repository:memory.repository,intent};
}
it.each(["direct","plan_review","interactive"] as const)("allows an originally listed real resource mutation in %s without stage confirmation",async mode=>{
 const f=await localFixture({policy:localPolicy(),mode});try{
  const resources=await memoryCommands(f);f.state.decide=async turn=>turn.observations.length?reply():command("resources.memory.mutate",resources.intent);
  expect((await f.run()).status).toBe("yielded");
  const saved=unwrapResource(await resources.owners.memory.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"memory",id:"creator.saved",scope:{kind:"global"}}));
  expect(saved?.content.metadata.origin).toBe("agent");expect(saved?.state.ref.revision).toBe(0);
  expect(f.turns.at(-1)?.resource_catalog.items).toContainEqual(expect.objectContaining({action:"create",resource_ref:saved!.state.ref}));
  expect(f.turns.at(-1)?.resource_catalog.through_revision).toBeGreaterThan(0);
  expect((await f.entry.initializations.get(f.id))?.local_tool_policy).toEqual(localPolicy());
  f.entry.controller.dependencies.runners=f.open();await f.entry.controller.continue({task_session_id:f.id,continuation_id:"local-turn",model_call_limit:99,tool_call_limit:99,signal:new AbortController().signal});
  expect(unwrapResource(await resources.repository.readPublication({actor:"agent",task_scope:{kind:"global"},allow_global:true},saved!.state.ref))?.actor).toBe("agent");
  expect(unwrapResource(await resources.owners.memory.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"memory",id:"creator.saved",scope:{kind:"global"}}))?.state.ref).toEqual(saved!.state.ref);
 }finally{await f.close();}
});
it.each(["absent","disabled"])("does not grant a resource mutation from Skill permissions when original policy is %s",async variant=>{
 const f=await localFixture(variant==="absent"?{}:{policy:{...localPolicy(),resource_mutations:[]}});try{
  const resources=await memoryCommands(f);f.state.skill=skillManifestSchema.parse({...f.skill,execution:{...f.skill.execution,allowed_commands:[...f.skill.execution.allowed_commands,{id:"resources.memory.mutate",version:"1.0.0"}]}});
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.memory.mutate",resources.intent);
  await f.run();expect(unwrapResource(await resources.owners.memory.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"memory",id:"creator.saved",scope:{kind:"global"}}))).toBeUndefined();
  expect(f.turns.at(-1)?.observations[0]?.status).toBe("failed");
 }finally{await f.close();}
});
it("persists the host policy on a new creator initialization and preserves its exact original replay",async()=>{
 const f=await localFixture();try{
  const service=new CreationTaskSessionService({entry:f.entry,metadata:f.metadata,clock:f.clock,planner:{recoverGenerate:async()=>{throw Error("No planning recovery in this non-planning fixture");},get:async()=>undefined,approve:async()=>{throw Error("unexpected approval");},cancel:async()=>{throw Error("unexpected cancel");},plan:async()=>{throw Error("unexpected planner");},reject:async()=>{throw Error("unexpected rejection");}}});
  const id=`task_session_${"c".repeat(26)}`,request={schema_version:1 as const,task_session_id:id,idempotency_key:`task_session_operation_${"c".repeat(26)}`,display_title:"New creator",output_policy:"global" as const};
  await service.createAgent(request);const original=await f.entry.initializations.get(id);expect(original?.local_tool_policy).toEqual(defaultCreationLocalToolPolicy);
  await service.createAgent(request);expect(await f.entry.initializations.get(id)).toEqual(original);
 }finally{await f.close();}
});
it("pins new direct and planned host requests and preserves absence from an existing initialization",async()=>{
 const f=await localFixture();try{
  f.entry.dependencies.workspaces.load=async task_id=>({schema_version:1,task_id,display_title:"Film",output_policy:"global",created_at:f.clock.now().toISOString(),updated_at:f.clock.now().toISOString()});
  f.entry.dependencies.snapshots.retainForTasks=async()=>({activate:async()=>{},release:async()=>{}});
  let calls=0;f.entry.dependencies.kernel.startWithAcceptance=()=>{calls++;return{accepted:Promise.resolve(),completion:Promise.resolve()};};
  const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0" as const,input:{topic:"film"}};
  await f.entry.start("task_direct_local",request);const op=`direct_${createHash("sha256").update(canonicalCreationValue("task_direct_local")).digest("hex").slice(0,40)}`;
  const original=await f.entry.admissions.get(op);expect(original?.local_tool_policy).toEqual(defaultCreationLocalToolPolicy);
  await f.entry.start("task_direct_local",request);expect(await f.entry.admissions.get(op)).toEqual(original);expect(calls).toBe(1);
  const prepared=await f.entry.prepareApproved({operation_id:"plan-local",task_id:"task_plan_local",request,budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"unknown"}});
  expect(prepared.local_tool_policy).toEqual(defaultCreationLocalToolPolicy);
  const old=await f.entry.prepareApproved({operation_id:"plan-old",task_id:"task_plan_old",task_session_id:f.id,request,budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"unknown"}});
  expect(old.local_tool_policy).toBeUndefined();expect((await f.entry.initializations.get(f.id))?.local_tool_policy).toBeUndefined();
 }finally{await f.close();}
});

it("keeps document edits outside the local command cap and still replies after its first command",async()=>{
 const f=await localFixture({policy:{...localPolicy(),max_tool_calls:1}});try{
  let reads=0;f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read local state",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}).strict(),outputSchema:z.object({value:z.string()}),execute:async()=>{reads++;return{value:"original"};}}];
  f.state.decide=async turn=>turn.observations.length===0?{schema_version:1,type:"revise_document",document:{...turn.document,revision:turn.document.revision+1},assistant_message:"Refine the work"}:turn.observations.length===1?command("resources.local-read"):reply();
  expect((await f.run()).status).toBe("yielded");expect(reads).toBe(1);expect(f.turns.at(-1)?.observations.map(x=>x.status)).toEqual(["succeeded","succeeded"]);
 }finally{await f.close();}
});
it("recovers the original keyed resource result after an actual lost command reply after expiry without duplicate mutation",async()=>{
 const f=await localFixture({policy:{...localPolicy(),max_tool_calls:1,max_time_ms:30000}});try{
  const resources=await memoryCommands(f);let submitted=0,reconciled=0,lookups=0;
  f.state.commands=f.state.commands.map(def=>def.id!=="resources.memory.mutate"?def:{...def,execute:async(input,context)=>{submitted++;await def.execute(input,context);throw Error("lost original reply");},reconcile:async(input,context)=>{reconciled++;return def.reconcile!(input,context);},lookup:async(input,context)=>{lookups++;return def.lookup!(input,context);}});
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.memory.mutate",resources.intent);
  expect((await f.run()).status).toBe("unknown");const before=unwrapResource(await resources.owners.memory.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"memory",id:"creator.saved",scope:{kind:"global"}}));expect(before).toBeDefined();
  f.clock.now=()=>new Date("2026-09-09T04:01:00Z");f.entry.controller.dependencies.runners=f.open();expect((await f.entry.controller.continue({task_session_id:f.id,continuation_id:"local-turn",model_call_limit:99,tool_call_limit:99,signal:new AbortController().signal})).status).toBe("yielded");
  expect(submitted).toBe(1);expect(reconciled).toBe(0);expect(lookups).toBe(1);expect(unwrapResource(await resources.owners.memory.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"memory",id:"creator.saved",scope:{kind:"global"}}))).toEqual(before);
 }finally{await f.close();}
});
it.each(["project","replacement"])("rejects a changed original %s before an already selected local action executes",async fault=>{
 const f=await localFixture({policy:localPolicy()});try{
  const resources=await memoryCommands(f);
  f.state.decide=async turn=>{
   if(turn.observations.length)return reply();
   if(fault==="project"){const metadata=(await f.metadata.get(f.id))!;await f.metadata.save({...metadata,revision:metadata.revision+1,project_id:`project_${"a".repeat(26)}`},metadata.revision);}
   else{const original=(await f.entry.initializations.get(f.id))!;await writeAgentRecord(f.root,"creation-initializations-v1",f.id,{...original,local_tool_policy:{...localPolicy(),max_tool_calls:64}});}
   return command("resources.memory.mutate",resources.intent);
  };
  await f.run();expect(unwrapResource(await resources.owners.memory.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"memory",id:"creator.saved",scope:{kind:"global"}}))).toBeUndefined();
  await expect(f.open().open((await f.entry.sessions.get(f.id))!,new AbortController().signal,{continuation_id:"first",model_call_limit:8,tool_call_limit:8})).rejects.toThrow(/creation_local_tool/);
 }finally{await f.close();}
});
it("Skill command declarations cannot grant generic writes or external-cost dispatch",async()=>{
 const f=await localFixture({policy:localPolicy()});try{
  let writes=0,paid=0;const definition=(id:string,sideEffect:"local-write"|"external-cost")=>({id,version:"1.0.0" as const,description:"Requires original authority",sideEffect,approval:sideEffect==="local-write"?"conditional" as const:"always" as const,idempotency:"keyed" as const,inputSchema:z.object({}).strict(),outputSchema:z.object({}),execute:async()=>{if(sideEffect==="local-write")writes++;else paid++;return{};},reconcile:async()=>({status:"unknown" as const,output:{}})});
  f.state.commands=[definition("files.write","local-write"),definition("provider.generate","external-cost")];
  f.state.skill=skillManifestSchema.parse({...f.skill,execution:{...f.skill.execution,allowed_commands:f.state.commands.map(({id,version})=>({id,version}))}});
  f.state.decide=async turn=>turn.observations.length===0?command("files.write"):turn.observations.length===1?command("provider.generate"):reply();
  expect((await f.run()).status).toBe("yielded");expect(writes).toBe(0);expect(paid).toBe(0);expect(f.turns.at(-1)?.observations.map(x=>x.status)).toEqual(["failed","failed"]);
 }finally{await f.close();}
});
it("does not authorize an unlisted typed resource family even when the Skill declares it",async()=>{
 const f=await localFixture({policy:localPolicy()});try{
  const resources=await memoryCommands(f);f.state.skill=skillManifestSchema.parse({...f.skill,execution:{...f.skill.execution,allowed_commands:[{id:"resources.knowledge.mutate",version:"1.0.0"}]}});
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.knowledge.mutate",{...resources.intent,identity:{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}},body:{schema_version:1,subtype:"collection",description:"Unlisted family"}});
  expect((await f.run()).status).toBe("yielded");expect(unwrapResource(await resources.owners.knowledge.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}}))).toBeUndefined();expect(f.turns.at(-1)?.observations[0]?.status).toBe("failed");
 }finally{await f.close();}
});
it("keeps a runner bound to its first original continuation while a new user continuation can receive the same fixed cap",async()=>{
 const f=await localFixture({policy:{...localPolicy(),max_tool_calls:1}});try{
  let reads=0,requested=false;f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read local state",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}).strict(),outputSchema:z.object({value:z.string()}),execute:async()=>{reads++;return{value:"original"};}}];
  f.state.decide=async()=>{if(requested)return reply();requested=true;return command("resources.local-read");};
  await f.entry.controller.send({task_session_id:f.id,event_id:"first-user",text:"Read"});const opened=await f.open().open((await f.entry.sessions.get(f.id))!,new AbortController().signal,{continuation_id:"first",model_call_limit:8,tool_call_limit:8});
  const run={task_session_id:f.id,continuation_id:"first",model_call_limit:8,tool_call_limit:8,signal:new AbortController().signal};
  expect((await opened.runner.run(run)).status).toBe("yielded");expect(reads).toBe(1);
  requested=false;await f.entry.controller.send({task_session_id:f.id,event_id:"second-user",text:"Read again"});
  expect(await opened.runner.run({...run,continuation_id:"second"})).toMatchObject({status:"blocked",reason:"creation_local_tool_continuation_mismatch"});expect(reads).toBe(1);opened.release();
  expect((await f.entry.controller.continue({...run,continuation_id:"second"})).status).toBe("yielded");expect(reads).toBe(2);
 }finally{await f.close();}
});
it("rejects a new local dispatch after its original elapsed deadline while allowing an explanation",async()=>{
 const f=await localFixture({policy:{...localPolicy(),max_time_ms:10}});try{
  let reads=0;f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read local state",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}).strict(),outputSchema:z.object({}),execute:async()=>{reads++;return{};}}];
  f.state.decide=async turn=>{f.clock.now=()=>new Date("2026-09-09T04:00:01Z");return turn.observations.length?reply():command("resources.local-read");};
  expect((await f.run()).status).toBe("yielded");expect(reads).toBe(0);expect(f.turns.at(-1)?.observations[0]?.output).toMatchObject({reason:"creation_local_tool_budget_exhausted"});
 }finally{await f.close();}
});
it("looks up only the original registered receipt without executing or repairing a missing result",async()=>{
 let executes=0,lookups=0;const ref={id:"resources.memory.mutate",version:"1.0.0" as const};
 const definition={...ref,description:"Original resource result",sideEffect:"local-write" as const,approval:"conditional" as const,idempotency:"keyed" as const,inputSchema:z.object({}).strict(),outputSchema:z.object({value:z.string()}).strict(),execute:async()=>{executes++;return{value:"executed"};},lookup:async()=>{lookups++;return undefined;}};
 const registry=new AgentCommandRegistry([definition]);expect(registry.snapshot()[0]).toMatchObject({has_read_only_lookup:true});
 const context:AgentCommandRunContext={signal:new AbortController().signal,task:{id:`agtask_${"a".repeat(32)}`,goal:"Read original receipt",skill:{id:"script-to-video",version:"1.0.0"},allowed_commands:[ref],allocated_write_paths:[],depends_on:[],max_retries:0,max_turns:1,required_artifact_kinds:[],worker_role:"creator"},autonomy:{allow_safe_local_reads:true,allow_safe_local_writes:true,max_parallel_workers:1},approval:{approval_id:"original",bundle_digest:"a".repeat(64),approved_commands:[ref],budget:{max_approval_points:0,max_cost_microunits:0,max_time_ms:100,max_tool_calls:1}}};
 const request={schema_version:1 as const,command_id:`cmd_${"a".repeat(32)}`,task_id:context.task.id,command:ref,input:{},idempotency_key:"a".repeat(64)};
 expect(await registry.lookupCreation(request,context)).toBeUndefined();expect(executes).toBe(0);expect(lookups).toBe(1);
 await expect(registry.lookupCreation(request,{...context,approval:{...context.approval,approved_commands:[]}})).rejects.toThrow();
 await expect(registry.lookupCreation({...request,task_id:`agtask_${"b".repeat(32)}`},context)).rejects.toThrow();
 await expect(registry.lookupCreation(request,{...context,signal:AbortSignal.abort()})).rejects.toThrow();expect(lookups).toBe(1);
 const completed=new AgentCommandRegistry([{...definition,lookup:async()=>({status:"succeeded" as const,output:{value:"original"}})}]);
 expect(await completed.lookupCreation(request,context)).toEqual({status:"succeeded",output:{value:"original"}});expect(executes).toBe(0);
 const invalid=new AgentCommandRegistry([{...definition,lookup:async()=>({status:"succeeded" as const,output:{wrong:"schema"}})}]);await expect(invalid.lookupCreation(request,context)).rejects.toThrow();
});
it("reuses exact approved admission input without selecting fresh local defaults or resource/provider state",async()=>{
 const f=await localFixture({policy:{...localPolicy(),resource_mutations:[],max_tool_calls:2},mode:"plan_review"});try{
  f.entry.dependencies.workspaces.load=async task_id=>({schema_version:1,task_id,display_title:"Film",output_policy:"global",created_at:f.clock.now().toISOString(),updated_at:f.clock.now().toISOString()});
  f.entry.dependencies.snapshots.retainForTasks=async()=>({activate:async()=>{},release:async()=>{}});
  const input={operation_id:"approved-original",task_id:"task_approved_local",task_session_id:f.id,request:{schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0" as const,input:{topic:"approved"}},budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"unknown" as const}};
  const prepared=await f.entry.prepareApproved(input);
  const bundle={schema_version:1,agent_session_id:`agt_${"a".repeat(32)}`,bundle_digest:"a".repeat(64),context_digest:"b".repeat(64),model_digest:"c".repeat(64),prompt_digest:"d".repeat(64),registry_digest:"e".repeat(64),skill_set_digest:"f".repeat(64),plan_id:`pln_${"a".repeat(32)}`,status:"awaiting_approval",citations:[],execution_request:{kind:"standard",input:{topic:"approved"}},skill:{id:"creator",version:"1.0.0"},plan:{schema_version:1,approval_points:[],budget:{max_approval_points:0,max_cost_microunits:0,max_time_ms:1000,max_tool_calls:1},capability_requirements:[],constraints:{},estimates:{approval_points:0,cost_microunits:0,time_ms:100,tool_calls:1},max_steps:1,pipeline:{id:"standard",version:"1.0.0"},steps:[{description:"Create",id:"generate",stage:"generate_content",tools:[{id:"content.generate",version:"1.0.0"}],version:"1.0.0"}],target_artifacts:[{kind:"video",path:"output.mp4"}]}};
  f.entry.controller.dependencies.plans={resolve:async()=>({plan_revision:3,bundle,input:prepared})};
  f.entry.controller.dependencies.kernel.submit=async()=>({status:"running",provider_receipt:input.task_id});
  await f.entry.controller.approvePlan({task_session_id:f.id,operation_id:input.operation_id,expected_revision:(await f.entry.sessions.get(f.id))!.revision,plan_id:bundle.plan_id,plan_revision:3,approval_id:"approved-user"});
  const admission=await f.entry.admissions.get(input.operation_id);expect(admission?.local_tool_policy).toEqual({...localPolicy(),resource_mutations:[],max_tool_calls:2});
  f.entry.dependencies.workspaces.load=async()=>{throw Error("must not reconstruct original owner");};f.entry.dependencies.snapshots.retainForTasks=async()=>{throw Error("must not mint new snapshot");};
  expect(await f.entry.prepareApproved(input)).toEqual(prepared);expect(await f.entry.admissions.get(input.operation_id)).toEqual(admission);
  await expect(f.entry.prepareApproved({...input,budget:{max_calls:2,max_cost_microunits:0}})).rejects.toThrow("admission_identity_conflict");
 }finally{await f.close();}
});

it("does not create a missing original owner admission when an expired unknown action has no readonly receipt",async()=>{
 const f=await localFixture({policy:{...localPolicy(),max_time_ms:30000}});try{
  const resources=await memoryCommands(f);let submits=0,reconciles=0,lookups=0;
  f.state.commands=f.state.commands.map(def=>def.id!=="resources.memory.mutate"?def:{...def,execute:async()=>{submits++;throw Error("transport ended before owner admission");},lookup:async(input,context)=>{lookups++;return def.lookup!(input,context);},reconcile:async(input,context)=>{reconciles++;return def.reconcile!(input,context);}});
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.memory.mutate",resources.intent);
  expect((await f.run()).status).toBe("unknown");f.clock.now=()=>new Date("2026-09-09T04:01:00Z");
  const recovered=await f.entry.controller.continue({task_session_id:f.id,continuation_id:"local-turn",model_call_limit:8,tool_call_limit:8,signal:new AbortController().signal});
  expect(recovered.status).toBe("unknown");expect(submits).toBe(1);expect(lookups).toBe(1);expect(reconciles).toBe(0);
  expect(unwrapResource(await resources.owners.memory.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"memory",id:"creator.saved",scope:{kind:"global"}}))).toBeUndefined();
 }finally{await f.close();}
});

it("pins the original creator model before its first request and restores it after default changes",async()=>{
 const f=await localFixture();try{
  f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}),outputSchema:z.object({}),execute:async()=>({})}];
  const run={continuation_id:"pinned",model_call_limit:8,tool_call_limit:8};
  const open=async()=>f.open().open((await f.entry.sessions.get(f.id))!,new AbortController().signal,run);
  const first=await open();first.release();
  const original=await f.entry.initializations.get(f.id);
  const pins=new FileCreationModelPinStore({root:f.root,modelSchema:creationModelIdentitySchema});
  const binding={task_session_id:f.id,continuation_id:run.continuation_id,original_owner_digest:original!.identity_digest};
  const pinned=await pins.get(binding);expect(pinned?.model.selection.model_id).toBe("model-b");
  f.model.changeModel();const restarted=await open();restarted.release();
  expect(f.model.state.retains).toBe(1);expect(f.model.state.restored).toHaveLength(1);
  expect(await pins.get(binding)).toEqual(pinned);
  const next=await f.open().open((await f.entry.sessions.get(f.id))!,new AbortController().signal,{...run,continuation_id:"new-round"});next.release();
  expect(f.model.state.retains).toBe(2);expect((await pins.get({...binding,continuation_id:"new-round"}))?.model.selection.model_id).toBe("model-a");
 }finally{await f.close();}
});

it("refuses a missing original model pin after a real creator request without selecting current defaults",async()=>{
 const f=await localFixture();try{
  f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}),outputSchema:z.object({}),execute:async()=>({})}];
  expect((await f.run("used-model")).status).toBe("yielded");
  const directory=join(f.root,"creation-model-pins-v1"),file=(await readdir(directory)).find(name=>name.endsWith(".json"))!;
  await unlink(join(directory,file));f.model.changeModel();
  await expect(f.open().open((await f.entry.sessions.get(f.id))!,new AbortController().signal,{continuation_id:"used-model",model_call_limit:8,tool_call_limit:8})).rejects.toThrow("creation_original_model_pin_missing");
  expect(f.model.state.retains).toBe(1);expect(f.model.state.restored).toHaveLength(0);
 }finally{await f.close();}
});
it("releases the losing first model and restores the committed concurrent continuation pin",async()=>{
 const f=await localFixture();try{
  f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}),outputSchema:z.object({}),execute:async()=>({})}];
  let releaseFirst!:()=>void;const secondStarted=new Promise<void>(resolve=>{releaseFirst=resolve;});let begins=0;
  const begin=f.model.runtime.beginCreation;
  f.model.runtime.beginCreation=async(...args)=>{const lease=await begin(...args);if(++begins===1){f.model.changeModel();await secondStarted;}else releaseFirst();return lease;};
  const run={continuation_id:"competing",model_call_limit:8,tool_call_limit:8},state=(await f.entry.sessions.get(f.id))!;
  const opened=await Promise.all([f.open().open(state,new AbortController().signal,run),f.open().open(state,new AbortController().signal,run)]);
  expect(f.model.state.retains).toBe(2);expect(f.model.state.restored).toHaveLength(1);expect(f.model.state.releases).toBe(1);
  const original=(await f.entry.initializations.get(f.id))!,pins=new FileCreationModelPinStore({root:f.root,modelSchema:creationModelIdentitySchema});
  const pin=await pins.get({task_session_id:f.id,continuation_id:run.continuation_id,original_owner_digest:original.identity_digest});
  expect(f.model.state.restored[0]).toMatchObject({snapshot:pin!.model.provider_snapshot,task_id:undefined});
  opened.forEach(lease=>lease.release());expect(f.model.state.releases).toBe(3);
 }finally{await f.close();}
});

it("binds resource execution to the actual original action and rejects altered command authority",async()=>{
 const f=await localFixture();try{
  let bound:factory.CreationResourceExecution|undefined;
  f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({query:z.string()}).strict(),outputSchema:z.object({value:z.string()}).strict(),execute:async(_input,context)=>{
   bound=await f.state.binding!.resolve(context,"execute");
   expect(bound.task_session_id).toBe(f.id);expect(bound.access).toEqual({actor:"agent",task_scope:{kind:"global"},allow_global:true});
   expect(bound.model.selection.model_id).toBe("model-b");expect(bound.action.payload.type).toBe("action.intent");
   await expect(f.state.binding!.resolve({...context,request:{...context.request,input:{query:"replacement"}}},"execute")).rejects.toThrow(/creation_resource/);
   await expect(f.state.binding!.resolve({...context,request:{...context.request,command_id:`cmd_${"f".repeat(32)}`}},"execute")).rejects.toThrow(/creation_resource/);
   await expect(f.state.binding!.resolve({...context,task:{...context.task,id:`agtask_${"f".repeat(32)}`}},"execute")).rejects.toThrow(/creation_resource/);
   await expect(f.state.binding!.resolve({...context,approval:{...context.approval,bundle_digest:"f".repeat(64)}},"execute")).rejects.toThrow(/creation_resource/);
   await bound.revalidate();
   await f.entry.controller.send({task_session_id:f.id,event_id:"new-intent-during-action",text:"Change the requested work"});
   await expect(bound.revalidate()).rejects.toThrow(/creation_resource.*(intent|changed)/);
   return {value:"original"};
  }}];
  let commandFailure:unknown;const definition=f.state.commands[0]!;
  f.state.commands=[{...definition,execute:async(input,context)=>{try{return await definition.execute(input,context);}catch(error){commandFailure=error;throw error;}}}];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.local-read",{query:"original"});
  expect((await f.run()).status).toBe("yielded");expect(bound).toBeDefined();
  expect(commandFailure).toBeUndefined();
  expect(f.turns.at(-1)?.observations[0]?.status).toBe("succeeded");
  await expect(bound!.revalidate()).rejects.toThrow(/continuation|closed/);
 }finally{await f.close();}
});

it("keeps the original mutation action binding during expired readonly receipt recovery",async()=>{
 const f=await localFixture({policy:{...localPolicy(),max_tool_calls:1,max_time_ms:30000}});try{
  const resources=await memoryCommands(f),frames:factory.CreationResourceExecution[]=[],errors:unknown[]=[];
  let submissions=0,lookups=0,reconciles=0,originalOutput:unknown,recoveredOutput:unknown;
  const lost=Error("reply lost after the real owner committed");
  const initialization=(await f.entry.initializations.get(f.id))!;
  f.state.commands=f.state.commands.map(def=>def.id!=="resources.memory.mutate"?def:{...def,
   execute:async(input,context)=>{
    try{
     submissions++;const frame=await f.state.binding!.resolve(context,"execute");frames.push(frame);
     await Promise.resolve();await frame.revalidate();
     expect(frame.phase).toBe("execute");expect(frame.original).toEqual(initialization);expect(frame.model.selection.model_id).toBe("model-b");
     expect(frame.action.timestamp).toBe(f.clock.now().toISOString());expect(frame.request).toEqual(context.request);
     expect(frame.access).toEqual({actor:"agent",task_scope:{kind:"global"},allow_global:true});
     expect(frame.resource_operation_id).toBe(`resource_operation_${createHash("sha256").update(JSON.stringify(["resource-agent-operation-v1",context.request.task_id,context.request.command,context.request.idempotency_key])).digest("hex")}`);
     originalOutput=await def.execute(input,context);await frame.revalidate();
    }catch(error){errors.push(error);throw error;}
    throw lost;
   },
   lookup:async(input,context)=>{
    try{
     lookups++;const frame=await f.state.binding!.resolve(context,"lookup");frames.push(frame);
     await Promise.resolve();await frame.revalidate();
     const original=frames[0]!;
     expect(frame.phase).toBe("lookup");expect(frame.action).toEqual(original.action);expect(frame.request).toEqual(original.request);
     expect(frame.original).toEqual(original.original);expect(frame.model).toEqual(original.model);expect(frame.model.selection.model_id).toBe("model-b");
     expect(frame.resource_operation_id).toBe(original.resource_operation_id);expect(frame.action.timestamp).not.toBe(f.clock.now().toISOString());
     await expect(f.state.binding!.resolve(context,"execute")).rejects.toThrow();
     await expect(f.state.binding!.resolve(context,"reconcile")).rejects.toThrow();
     const result=await def.lookup!(input,context);recoveredOutput=result?.output;await frame.revalidate();return result;
    }catch(error){errors.push(error);throw error;}
   },
   reconcile:async(input,context)=>{reconciles++;return def.reconcile!(input,context);},
  });
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.memory.mutate",resources.intent);
  const first=await f.run();expect(errors).toEqual([]);expect(first.status).toBe("unknown");expect(frames).toHaveLength(1);
  expect(originalOutput).toMatchObject({status:"ok",value:{receipt:{operation_id:frames[0]!.resource_operation_id,resource_ref:{kind:"memory",id:"creator.saved",revision:0}}}});
  const before=unwrapResource(await resources.owners.memory.get(frames[0]!.access,{kind:"memory",id:"creator.saved",scope:{kind:"global"}}));expect(before).toBeDefined();
  f.clock.now=()=>new Date("2026-09-09T04:01:00Z");f.model.changeModel();f.entry.controller.dependencies.runners=f.open();
  const recovered=await f.entry.controller.continue({task_session_id:f.id,continuation_id:"local-turn",model_call_limit:99,tool_call_limit:99,signal:new AbortController().signal});
  expect(errors).toEqual([]);expect(recovered.status).toBe("yielded");expect(frames).toHaveLength(2);
  expect(submissions).toBe(1);expect(lookups).toBe(1);expect(reconciles).toBe(0);expect(recoveredOutput).toEqual(originalOutput);
  expect(unwrapResource(await resources.owners.memory.get(frames[1]!.access,{kind:"memory",id:"creator.saved",scope:{kind:"global"}}))).toEqual(before);
  expect(f.turns.at(-1)?.observations[0]?.status).toBe("succeeded");expect(f.model.state.retains).toBe(1);expect(f.model.state.restored).toHaveLength(1);
  const actions:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];
  await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="action.intent")actions.push(event);});
  expect(actions).toContainEqual(frames[0]!.action);
  expect(actions.filter(event=>event.event_id===frames[0]!.action.event_id)).toHaveLength(1);
 }finally{await f.close();}
});

it("routes the real creator through the production full resource consumer without eager effects",async()=>{
 const f=await localFixture({policy:localPolicy()});try{
  const {createCreatorResourceCommands}=await import("../../src/utility/resources/creator-commands.js");
  const {createDesktopCreationResourceSources}=await import("../../src/utility/resources/sources.js");
  const {desktopCreationResourcePolicyKeys}=await import("../../src/utility/resources/creation-access.js");
  const {FsArtifactStore,FsProjectRepository,TaskResourceStore}=await import("@onepix/persistence");
  const {FfmpegRuntimeResolver}=await import("@onepix/media/node");
  const {mkdir,realpath}=await import("node:fs/promises");
  const tasksRoot=join(f.root,"tasks"),planes=join(f.root,"planes");await mkdir(planes);
  const sources=await createDesktopCreationResourceSources({root:f.root,resourcesRoot:resolve("resources"),policyKeys:desktopCreationResourcePolicyKeys});
  const preference = new MemoryResourceOwner({ ...sources.ownerDependencies.memory, publications: sources.repositories.memory, evidence: { resolve: async () => undefined } });
  let contextSequence=0;
  const context=()=>({actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:`resource_operation_context_seed_${++contextSequence}`,timestamp:f.clock.now().toISOString()});
  const identity={kind:"memory" as const,id:"creator.context",scope:{kind:"global" as const}};
  unwrapResource(await preference.mutate(context(),{schema_version:1,action:"create",identity,fields:{name:"Context",summary:"Original",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,preference_key:"concise",content:"Exact creator guidance",basis:"explicit",evidence:[{kind:"user_edit"}],merged_sources:[]},reason:"Save context"}));
  unwrapResource(await preference.mutate(context(),{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Validate context"}));
  const contextRef=unwrapResource(await preference.get(context(),identity))!.state.status.effective_ref!;
  unwrapResource(await preference.mutate(context(),{schema_version:1,action:"set_default",change:{slot:{scope:identity.scope,kind:"memory",purpose:"creation"},expected_revision:null,target:contextRef},reason:"Set creator context"}));
  f.entry.dependencies.resources={resolve:(taskSession,boundary)=>loadCreationResources({taskSession,...boundary,sources:async()=>sources,metadata:f.entry.dependencies.metadata})};
  const runtime=await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:resolve(".")});
  let renderCalls=0,id=0;const failures:unknown[]=[];
  const open=()=>new factory.DesktopCreationRunnerFactory({entry:f.entry,runtime:f.model.runtime,skills:{resolve:()=>f.state.skill},
   catalogChanges:async(scope,after)=>unwrapResource(await sources.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),
   commands:async(_state,binding)=>{
    const consumerOptions={binding,sources,entry:f.entry,agentRuntime:f.model.runtime,root:f.root,tasksRoot,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),utilityRoot:f.root,runtime,clock:f.clock,
     artifacts:new FsArtifactStore(tasksRoot,f.clock),resources:new TaskResourceStore(tasksRoot),projects:new FsProjectRepository(join(f.root,"projects")),publicationSignal:new AbortController().signal,
     ids:{nextTaskId:()=>`task_${String(++id).padStart(26,"0")}`,nextRenderRequestId:()=>`render_${String(++id).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++id).padStart(26,"0")}`},
     bridge:{render:async()=>{renderCalls++;throw Error("No eager render");}},
    };
    const commands=await createCreatorResourceCommands(consumerOptions);
    expect(commands.some(def=>def.id==="resources.skill.trial")).toBe(true);
    consumerOptions.binding={validateInput:()=>{throw Error("Caller replaced validator");},resolve:async()=>{throw Error("Caller replaced binding after construction");},skillGrants:async()=>{throw Error("Caller replaced binding after construction");}};
    for(const kind of ["memory","knowledge","skill","style"])expect(commands.some(def=>def.id===`resources.${kind}.mutate`)).toBe(true);
    return commands.map(def=>({...def,execute:async(input,context)=>{try{
     if(def.id==="resources.memory.mutate")await expect(def.execute(input,{...context,request:{...context.request,input:{...intent,reason:"rebound request"}}})).rejects.toThrow(/creation_resource/);
     return await def.execute(input,context);
    }catch(error){failures.push(error);throw error;}}}));
   },verifyArtifact:async()=>{throw Error("No artifact verification");}});
  f.entry.controller.dependencies.runners=open();
  const intent={schema_version:1,action:"create",identity:{kind:"memory",id:"consumer.saved",scope:{kind:"global"}},fields:{name:"Concise",summary:"Candidate",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,preference_key:"concise",content:"Keep captions concise",basis:"inferred",evidence:[{kind:"inference",rationale:"Current creative draft"}],merged_sources:[]},reason:"Save a reusable candidate"};
  f.state.decide=async turn=>{
   if(turn.observations.length===0)return command("resources.memory.mutate",intent);
   if(turn.observations.length===1)return command("resources.get",{identity:intent.identity});
   if(turn.observations.length===2){
    const output=z.object({status:z.literal("ok"),value:z.object({metadata:z.object({ref:z.unknown()})})}).parse(turn.observations[1]!.output);
    return command("resources.read",{ref:output.value.metadata.ref as import("@onepix/agent-contracts").JsonValue,offset:0,limit:65536});
   }
   return reply();
  };
  const result=await f.run("full-consumer");expect(failures).toEqual([]);expect(result.status,JSON.stringify(result)).toBe("yielded");
  expect(f.turns.at(-1)!.observations.map(value=>value.status)).toEqual(["succeeded","succeeded","succeeded"]);
  const saved=unwrapResource(await sources.repositories.memory.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"memory",id:"consumer.saved",scope:{kind:"global"}}));
  expect(saved?.content.body.content).toBe("Keep captions concise");
  const contextProofs:unknown[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="model.request")contextProofs.push(event.payload.applied_resources);});
  expect(contextProofs.length).toBeGreaterThan(0);expect(contextProofs.every(proofs=>Array.isArray(proofs)&&proofs.length===1&&JSON.stringify(proofs[0].ref)===JSON.stringify(contextRef))).toBe(true);
  expect(JSON.stringify(contextProofs)).not.toContain("Exact creator guidance");
  expect(JSON.stringify(f.turns.at(-1)!.observations)).toContain("consumer.saved");
  expect(JSON.stringify(f.turns.at(-1)!.observations[2]!.output)).toContain("Keep captions concise");
  expect(renderCalls).toBe(0);expect(f.model.state.generates).toBe(0);expect(id).toBe(0);
 }finally{await f.close();}
},60000);

it("blocks unresolved legacy selections before retaining a model or mutating task state",async()=>{
 const f=await localFixture({policy:localPolicy()});try{
  const metadata=(await f.entry.dependencies.metadata.get(f.id))!;
  await f.entry.dependencies.metadata.save({...metadata,revision:metadata.revision+1,agent_composition:{context_documents:[],selected_skills:[{id:"missing-legacy",version:"1.0.0"}]}},metadata.revision);
  const before=await f.entry.sessions.get(f.id);
  await expect(f.open().open(before!,new AbortController().signal,{continuation_id:"unresolved",model_call_limit:1,tool_call_limit:1})).rejects.toThrow("creation_resource_selection_unresolved");
  expect(f.model.state.retains).toBe(0);expect(await f.entry.sessions.get(f.id)).toEqual(before);
 }finally{await f.close();}
});

it("admits explicitly enabled workspace commands through actual creator action ownership", async () => {
  const { createHostWorkspaceCommandDefinitions } = await import("@onepix/agent-execution");
  const f = await localFixture({ policy: defaultCreationLocalToolPolicy });
  try {
    let effects = 0;
    const result = { schema_version: 1, operation_id: "a".repeat(64), binding_sha256: "b".repeat(64), status: "committed", sha256: "c".repeat(64), byte_count: 5 };
    f.state.commands = [...createHostWorkspaceCommandDefinitions({
      async execute(_input, context) { const owned = await f.state.binding!.resolve(context, "execute"); await owned.revalidate(); effects++; return result; },
      async lookup(_input, context) { await f.state.binding!.resolve(context, "lookup"); return result; },
    })];
    let turns = 0;
    f.state.decide = async () => turns++ === 0 ? command("workspace.write", { schema_version: 1, root_id: "root_global", operation: "write", path: "onepix-output/task_abc/notes.txt", expected_sha256: null, text: "hello" }) : reply();
    await f.run("workspace-owned");
    expect(effects).toBe(1);
  } finally { await f.close(); }
});

it("executes real creator CRUD through Main authority and the verified native workspace bridge", async () => {
  const { MessageChannel } = await import("node:worker_threads");
  const { mkdir, realpath } = await import("node:fs/promises");
  const { ProjectFileService } = await import("../../src/main/project-file-service.js");
  const { ProjectPreviewProtocol } = await import("../../src/main/project-preview-protocol.js");
  const { WorkspaceAuthority } = await import("../../src/main/workspace-authority.js");
  const { WorkspaceHost } = await import("../../src/main/workspace-host.js");
  const { WorkspaceBridgeHost } = await import("../../src/main/workspace-bridge-host.js");
  const { WorkspaceBridgeClient } = await import("../../src/utility/agent/workspace-client.js");
  const { NativeWorkspaceClient } = await import("../../src/native-fs-guard/workspace-client.js");
  const { NativeFsGuardResolver } = await import("../../src/native-fs-guard/resolver.js");
  const { nativeFsGuardTarget } = await import("../../src/native-fs-guard/startup.js");
  const { FileWorkspaceOperationStore, TaskResourceStore } = await import("@onepix/persistence");
  const { createHostWorkspaceCommandDefinitions } = await import("@onepix/agent-execution");
  const f = await localFixture({ policy: defaultCreationLocalToolPolicy });
  const client = new WorkspaceBridgeClient(); let bridge: InstanceType<typeof WorkspaceBridgeHost> | undefined;
  try {
    const root = await realpath(f.root), globalRoot = join(root, "global"), tasksRoot = join(root, "tasks"), leaseRoot = join(root, "leases");
    await mkdir(globalRoot); await mkdir(leaseRoot);
    const projects = { get: async () => undefined } as never;
    const resources = new TaskResourceStore(tasksRoot);
    const files = new ProjectFileService({ globalWorkspaceRoot: globalRoot, projects, resources,
      previewProtocol: new ProjectPreviewProtocol({ globalWorkspaceRoot: globalRoot, projects }),
      agentDocuments: { ingest: async () => { throw Error("unexpected document import"); }, deleteIfOwned: async () => false }, shell: { openPath: async () => "" } });
    const authority = new WorkspaceAuthority({ root, tasksRoot, files, now: () => f.clock.now().getTime() });
    const target = nativeFsGuardTarget(process.platform, process.arch);
    const native = new NativeWorkspaceClient({ leaseRoot, resolver: new NativeFsGuardResolver({ platform: process.platform, target, executionMode: "development", resourcesRoot: resolve(".cache/native-fs-guard", target) }) });
    const host = new WorkspaceHost({ files, resources, native, evidence: new FileWorkspaceOperationStore(root), authenticate: (request, phase, signal) => authority.authenticate(request, phase, signal), now: () => f.clock.now().getTime() });
    bridge = new WorkspaceBridgeHost({ execute: (request, signal) => host.execute(request, signal), lookup: (request, signal) => host.lookup(request, signal), describe: id => authority.describe(id), skillGrant:id=>authority.skillGrant(id) }, "generation_real_workspace");
    const channel = new MessageChannel(); bridge.attach(channel.port1); client.attach("generation_real_workspace", channel.port2);
    const owner = await client.describe(f.id, new AbortController().signal) as { root_id: string; output_prefix: string };
    let trashOperation = ""; const receipts: unknown[] = [];
    f.state.commands = [...createHostWorkspaceCommandDefinitions({
      async execute(input, context) {
        const owned = await f.state.binding!.resolve(context, "execute"); await owned.revalidate();
        const result = await client.execute({ session_id: owned.task_session_id, action_id: owned.action.event_id, command: input }, context.signal);
        receipts.push(result);
        if ((input as { operation: string }).operation === "trash") trashOperation = (result as { trash_operation_id: string }).trash_operation_id;
        return result;
      },
      async lookup(input, context) { const owned = await f.state.binding!.resolve(context, "lookup"); return client.lookup({ session_id: owned.task_session_id, action_id: owned.action.event_id, command: input }, context.signal); },
    })];
    const path = `${owner.output_prefix}/notes.txt`, copy = `${owner.output_prefix}/copy.txt`, moved = `${owner.output_prefix}/moved.txt`;
    const initial = createHash("sha256").update("hello").digest("hex"), updated = createHash("sha256").update("world").digest("hex");
    const actions: Array<() => Record<string, unknown>> = [
      () => ({ operation: "write", path, text: "hello", expected_sha256: null }),
      () => ({ operation: "stat", path }),
      () => ({ operation: "patch", path, expected_sha256: initial, edits: [{ start: 0, end: 5, text: "world" }] }),
      () => ({ operation: "copy", path, destination: copy, expected_sha256: updated, source_kind: "file" }),
      () => ({ operation: "move", path: copy, destination: moved, expected_sha256: updated, source_kind: "file" }),
      () => ({ operation: "trash", path: moved, expected_sha256: updated, source_kind: "file" }),
      () => ({ operation: "restore", path: moved, trash_operation_id: trashOperation, expected_sha256: updated, source_kind: "file" }),
    ];
    let step = 0;
    f.state.decide = async () => { const next = actions[step++]?.(); return next ? command(`workspace.${String(next.operation)}`, { schema_version: 1, root_id: owner.root_id, ...next } as import("@onepix/agent-contracts").JsonValue) : reply(); };
    await f.run("native-workspace-crud");
    expect(receipts).toHaveLength(7);
    for (const receipt of receipts.filter((_value, index) => index !== 1)) expect(receipt).toMatchObject({ status: "committed" });
    expect(await readFile(join(globalRoot, path), "utf8")).toBe("world");
    expect(await readFile(join(globalRoot, moved), "utf8")).toBe("world");
    await expect(readFile(join(globalRoot, copy))).rejects.toMatchObject({ code: "ENOENT" });
    const panel = await files.statRelative({ scope: { kind: "global" }, relative_path: moved });
    expect(panel.sha256).toBe(updated);
  } finally { client.dispose(); bridge?.dispose(); await f.close(); }
}, 60000);

let nativeWorkspaceFixtureFailed=false;
it.each(["native-read","passed-history","passed-history-explicit","pending-history","failed-revision","unsafe-source","overwrite","protected","missing-setup","oversized","oversized-unknown"] as const)("retains native workspace Skill proof with %s", async scenario => {
  if(nativeWorkspaceFixtureFailed)throw Error("Previous native phase failed; original owner lane remains fenced");
  const { MessageChannel } = await import("node:worker_threads");
  const { mkdir, realpath,writeFile,cp } = await import("node:fs/promises");
  const { ProjectFileService } = await import("../../src/main/project-file-service.js");
  const { ProjectPreviewProtocol } = await import("../../src/main/project-preview-protocol.js");
  const { WorkspaceAuthority } = await import("../../src/main/workspace-authority.js");
  const { WorkspaceHost } = await import("../../src/main/workspace-host.js");
  const { WorkspaceBridgeHost } = await import("../../src/main/workspace-bridge-host.js");
  const { WorkspaceBridgeClient } = await import("../../src/utility/agent/workspace-client.js");
  const { NativeWorkspaceClient } = await import("../../src/native-fs-guard/workspace-client.js");
  const { NativeFsGuardResolver } = await import("../../src/native-fs-guard/resolver.js");
  const { nativeFsGuardTarget } = await import("../../src/native-fs-guard/startup.js");
  const { createCreatorResourceCommands } = await import("../../src/utility/resources/creator-commands.js");
  const { createHostWorkspaceCommandDefinitions } = await import("@onepix/agent-execution");
  const { createDesktopCreationResourceSources } = await import("../../src/utility/resources/sources.js");
  const { desktopCreationResourcePolicyKeys } = await import("../../src/utility/resources/creation-access.js");
  const { FileWorkspaceOperationStore, TaskResourceStore, FsArtifactStore, FsProjectRepository } = await import("@onepix/persistence");
  const f=await localFixture({policy:defaultCreationLocalToolPolicy}),client=new WorkspaceBridgeClient();
  let bridge:InstanceType<typeof WorkspaceBridgeHost>|undefined;
  const cancellation=new AbortController(),pending=new Set<Promise<unknown>>();
  const runTrial=async(continuation:string)=>{
   await f.entry.controller.send({task_session_id:f.id,event_id:`message-${continuation}`,text:"Maintain my local resources"});
   const running=f.entry.controller.continue({task_session_id:f.id,continuation_id:continuation,model_call_limit:8,tool_call_limit:8,signal:cancellation.signal});
   pending.add(running);try{return await running;}finally{pending.delete(running);}
  };
  const ownerTimings:{phase:string;elapsed_ms:number;outcome?:string}[]=[],ownerStarted=performance.now();
  const timed=async<T,>(phase:string,run:()=>Promise<T>):Promise<T>=>{
   ownerTimings.push({phase:`${phase}:begin`,elapsed_ms:Math.round(performance.now()-ownerStarted)});
   try{const result=await run();ownerTimings.push({phase:`${phase}:end`,elapsed_ms:Math.round(performance.now()-ownerStarted)});return result;}
   catch(error){ownerTimings.push({phase:`${phase}:error`,elapsed_ms:Math.round(performance.now()-ownerStarted),outcome:error instanceof Error?error.message:String(error)});throw error;}
  };
  const deadline=setTimeout(()=>{nativeWorkspaceFixtureFailed=true;console.info("workspace-trial-deadline",JSON.stringify({scenario,ownerTimings}));cancellation.abort(Error("Bounded native trial test expired"));},220000);
  try{
   const root=await realpath(f.root),globalRoot=join(root,"global"),tasksRoot=join(root,"tasks"),leaseRoot=join(root,"leases"),planes=join(root,"planes");
   for(const directory of [globalRoot,leaseRoot,planes])await mkdir(directory);
   const projects=new FsProjectRepository(join(root,"projects")),resources=new TaskResourceStore(tasksRoot);
   const files=new ProjectFileService({globalWorkspaceRoot:globalRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:async()=>{throw Error("unexpected import");},deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
   const authority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>f.clock.now().getTime(),lookupOriginalMutation:(request,signal)=>host.lookup(request,signal),readOriginalMutationBinding:(request,signal)=>host.readOriginalMutationBinding(request,signal)});
   const target=nativeFsGuardTarget(process.platform,process.arch);
   const native=new NativeWorkspaceClient({leaseRoot,resolver:new NativeFsGuardResolver({platform:process.platform,target,executionMode:"development",resourcesRoot:resolve(".cache/native-fs-guard",target)})});
   let physicalWrites=0;
   const nativePort:import("../../src/main/workspace-host.js").NativeWorkspacePort={
    mutate:(request,admit,signal)=>{if(request.operation==="write")physicalWrites++;return timed(`native.${request.operation}`,()=>native.mutate(request,()=>timed("native.admit",admit),signal));},
    lookup:(request,signal)=>timed("native.lookup",()=>native.lookup(request,signal)),
    digest:(request,signal)=>timed("native.digest",()=>native.digest(request,signal)),
   };
   const operationStore=new FileWorkspaceOperationStore(root);
   const host:InstanceType<typeof WorkspaceHost>=new WorkspaceHost({files,resources,native:nativePort,evidence:{get:id=>timed("evidence.get",()=>operationStore.get(id)),create:value=>timed("evidence.create",()=>operationStore.create(value))},authenticate:(request,phase,signal)=>timed(`authenticate.${phase}.${(request.command as {operation:string}).operation}`,()=>authority.authenticate(request,phase,signal)),now:()=>f.clock.now().getTime()});
   bridge=new WorkspaceBridgeHost({execute:(request,signal)=>host.execute(request,signal),lookup:(request,signal)=>host.lookup(request,signal),describe:id=>authority.describe(id),skillGrant:id=>authority.skillGrant(id)},"generation_skill_trial");
   const channel=new MessageChannel();bridge.attach(channel.port1);client.attach("generation_skill_trial",channel.port2);
   const workspace=await client.describe(f.id,new AbortController().signal) as {root_id:string;output_prefix:string};
   if(scenario==="unsafe-source"){
    await mkdir(join(globalRoot,"source"));await writeFile(join(globalRoot,"source/brief.txt"),"User source unchanged");await authority.updateGrant(f.id,0,["source"],false);
   }
   if(scenario==="protected"){await mkdir(join(globalRoot,`${workspace.output_prefix}/media`),{recursive:true});await writeFile(join(globalRoot,`${workspace.output_prefix}/media/existing.txt`),"Protected media unchanged");}
   const sources=await createDesktopCreationResourceSources({root,resourcesRoot:resolve("resources"),policyKeys:desktopCreationResourcePolicyKeys});
   const identity={kind:"skill" as const,id:"workspace.trial",scope:{kind:"global" as const}};
   const body={schema_version:1 as const,manifest:{schema_version:2 as const,id:identity.id,version:"1.0.0",description:"Write a task-owned note",capabilities:["text","authoring.workspace"],dependencies:{commands:[{id:"workspace.write",version:"1.0.0"},{id:"workspace.read",version:"1.0.0"}],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},effect_requirements:{schema_version:1 as const,workspace:{read_operations:["read" as const],write_operations:["write" as const],write_scope:"trial-output" as const}},execution:{worker_role:"editor",max_turns:8,max_retries:0,completion_artifact_kinds:["text"]}},markdown:"---\nname: workspace.trial\ndescription: Write a task-owned note\n---\nWrite a note and read it back.",files:[],resource_dependencies:[],examples:[{id:"note",input:"Write the exact note",execution:{kind:"effect" as const,schema_version:1 as const,checks:[{id:"output",kind:"workspace" as const,operation:scenario==="native-read"?"read" as const:"write" as const,path:"note.txt",readback:scenario!=="native-read",controlled_input:{schema_version:1 as const,literals:scenario==="native-read"?{schema_version:1,operation:"read",offset:0,length:262144}:{schema_version:1,operation:"write",text:"Original method proof",expected_sha256:null},references:[{field:"root_id" as const,source:"workspace_root" as const},{field:"path" as const,source:"trial_path" as const,path:"note.txt"}]}}]},criteria:[{id:"output",instruction:"The written note exists with the original exact digest.",assessment:"deterministic" as const}]}]};
   if(scenario==="oversized"||scenario==="oversized-unknown"){
    const example=body.examples[0]!,check=example.execution.checks[0]!;
    example.execution.checks=[{...check,id:"output",controlled_input:{...check.controlled_input,literals:{schema_version:1,operation:"write",text:"x".repeat(60000),expected_sha256:null}}},{...check,id:"second",controlled_input:{...check.controlled_input,literals:{schema_version:1,operation:"write",text:"y".repeat(60000),expected_sha256:null}}}];
    example.criteria=[...example.criteria,{id:"second",instruction:"The second note exists",assessment:"deterministic"}];
   }
   const seed=new SkillResourceOwner({...sources.ownerDependencies.skill,files:sources.files,bytesDigest:sources.bytesDigest,runtime:{snapshot:async()=>{throw Error("seed validation is not allowed");}}});
   const created=unwrapResource(await seed.mutate({actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_seed_effect_skill",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"create",identity,fields:{name:"Workspace trial",summary:"Task note",applicability:{stages:[],tags:[],languages:[],condition:""}},body,reason:"Save candidate"}));
   const ref=created.receipt.resource_ref!;let trialId="",idCounter=0,workspaceWrites=0,trialPreparations=0,preparedInputChecks=0,preparedTrial:Parameters<typeof claimTrialCommand>[1]|undefined;const failures:string[]=[];
   const sourceBefore=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:identity.scope,allow_global:true},identity))!;
   f.entry.dependencies.resources={resolve:(task,boundary)=>loadCreationResources({taskSession:task,...boundary,sources:async()=>sources,metadata:f.metadata})};
   const open=()=>new factory.DesktopCreationRunnerFactory({entry:f.entry,runtime:f.model.runtime,skills:{resolve:()=>f.state.skill},workspaceGrant:async id=>{const {schema_version:_version,...grant}=await client.skillGrant(id,new AbortController().signal) as {schema_version:1}&NonNullable<import("@onepix/library-management").SkillRuntimeGrants["effect_availability"]>["workspace"];return grant;},catalogChanges:async(scope,after)=>unwrapResource(await sources.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:async()=>{throw Error("unexpected preview");},commands:async(_state,binding)=>{
    const resourceCommands=await createCreatorResourceCommands({binding:{...binding,validateInput:(...args)=>{preparedInputChecks++;return binding.validateInput(...args);}},sources,entry:f.entry,agentRuntime:f.model.runtime,root,tasksRoot,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),utilityRoot:root,runtime:async()=>{throw Error("unexpected render");},clock:f.clock,artifacts:new FsArtifactStore(tasksRoot,f.clock),resources,projects,publicationSignal:new AbortController().signal,ids:{nextTaskId:()=>`task_${String(++idCounter).padStart(26,"0")}`,nextRenderRequestId:()=>`render_${String(++idCounter).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++idCounter).padStart(26,"0")}`},bridge:{render:async()=>{throw Error("unexpected render");}},workspaceLookup:(request,signal)=>client.lookup(request,signal)});
    const workspaceCommands=createHostWorkspaceCommandDefinitions({execute:async(input,context)=>{const owner=await binding.resolve(context,"execute");await owner.revalidate();return client.execute({session_id:owner.task_session_id,action_id:owner.action.event_id,command:input},context.signal);},lookup:async(input,context)=>{const owner=await binding.resolve(context,"lookup");return client.lookup({session_id:owner.task_session_id,action_id:owner.action.event_id,command:input},context.signal);}});
    return [...resourceCommands,...workspaceCommands].map(def=>({...def,execute:async(input,context)=>{try{if(def.id==="workspace.write")workspaceWrites++;const output=await def.execute(input,context);if(def.id==="resources.skill.trial"){trialPreparations++;if(scenario==="oversized-unknown")throw Error("Original unavailable trial reply lost before journal observation");}return output;}catch(error){failures.push(error instanceof Error?error.stack??String(error):String(error));throw error;}}}));
   }});
   f.entry.controller.dependencies.runners=open();
   const started=performance.now();
   const commandEvidence=async(continuation:string)=>{
    const events:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];
    await f.entry.journal.visit(f.id,event=>events.push(event));
    const byId=new Map(events.map(event=>[event.event_id,event]));
    const actions=events.filter(event=>event.payload.type==="action.intent"&&event.payload.continuation_id===continuation);
    const observations=actions.map(action=>events.findLast(event=>event.payload.type==="action.observation"&&action.payload.type==="action.intent"&&event.payload.action_event_id===action.event_id&&event.payload.operation_id===action.payload.operation_id));
    console.info("workspace-trial-journal",JSON.stringify({scenario,continuation,elapsed_ms:Math.round(performance.now()-started),raw_observations:events.filter(event=>event.payload.type==="action.observation"&&event.payload.continuation_id===continuation).map(event=>({sequence:event.sequence,...event.payload})),actions:actions.map(action=>({event_id:action.event_id,operation_id:action.payload.type==="action.intent"?action.payload.operation_id:undefined,decision:action.payload.type==="action.intent"?byId.get(action.payload.decision_event_id)?.payload:undefined}))}));
    return observations.map(event=>{if(event?.payload.type!=="action.observation")throw Error("original_command_observation_missing");return event.payload;});
   };
   let pendingTrialId:string|undefined,expectedStateRevision=0;
   if(scenario==="pending-history"){
    let step=0;
    f.state.decide=async turn=>{
     switch(step++){
      case 0:return command("resources.skill.trial",{schema_version:1,ref});
      case 1:pendingTrialId=(turn.observations.at(-1)!.output as {trial_id:string}).trial_id;return command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,trial_id:pendingTrialId,reason:"Retain a pending trial without effects"});
      default:return reply();
     }
    };
    expect((await runTrial("workspace-initial-pending")).status).toBe("yielded");
    const pending=await commandEvidence("workspace-initial-pending");
    expect(pending.map(value=>value.status)).toEqual(Array(2).fill("succeeded"));
    expect(pending[1]?.output).toMatchObject({status:"ok",value:{settlement:"pending",receipt:{result:{validation:"pending"}}}});
    const candidate=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:identity.scope,allow_global:true},identity))!;
    expect(candidate.state.status.validation.state).toBe("pending");expect(candidate.state.status.effective_ref).toBeNull();expectedStateRevision=candidate.state.state_revision;
   }
   let mainStep=0;
   f.state.decide=async turn=>{
    const step=mainStep++;
    if(step===0)return command("resources.skill.trial",{schema_version:1,ref});
    if(scenario==="oversized"||scenario==="oversized-unknown")return reply();
    if(step===1){preparedTrial=turn.observations.at(-1)!.output as Parameters<typeof claimTrialCommand>[1];trialId=preparedTrial.trial_id;}
    if(scenario==="missing-setup")return command("workspace.write",{schema_version:1,root_id:workspace.root_id,operation:"write",path:`${workspace.output_prefix}/skill-trials/${trialId}/note.txt`,text:"No authenticated scratch setup",expected_sha256:null});
    if(scenario==="unsafe-source"||scenario==="protected")return command("workspace.write",{schema_version:1,root_id:workspace.root_id,operation:"write",path:scenario==="unsafe-source"?"source/brief.txt":`${workspace.output_prefix}/media/existing.txt`,text:"Must not overwrite",expected_sha256:createHash("sha256").update(scenario==="unsafe-source"?"User source unchanged":"Protected media unchanged").digest("hex")});
    if(scenario==="overwrite"){
     if(step===1)return command("workspace.mkdir",{schema_version:1,root_id:workspace.root_id,operation:"mkdir",path:`${workspace.output_prefix}/skill-trials`});
     if(step===2)return command("workspace.mkdir",{schema_version:1,root_id:workspace.root_id,operation:"mkdir",path:`${workspace.output_prefix}/skill-trials/${trialId}`});
     await writeFile(join(globalRoot,`${workspace.output_prefix}/skill-trials/${trialId}/note.txt`),"Existing trial output unchanged");
     return command("workspace.write",{schema_version:1,root_id:workspace.root_id,operation:"write",path:`${workspace.output_prefix}/skill-trials/${trialId}/note.txt`,text:"Must not overwrite",expected_sha256:createHash("sha256").update("Existing trial output unchanged").digest("hex")});
    }
    if(scenario==="native-read"){
     switch(step){
      case 1:return command("workspace.mkdir",{schema_version:1,root_id:workspace.root_id,operation:"mkdir",path:`${workspace.output_prefix}/skill-trials`});
      case 2:return command("workspace.mkdir",{schema_version:1,root_id:workspace.root_id,operation:"mkdir",path:`${workspace.output_prefix}/skill-trials/${trialId}`});
      case 3:return command("workspace.write",{schema_version:1,root_id:workspace.root_id,operation:"write",path:`${workspace.output_prefix}/skill-trials/${trialId}/note.txt`,text:"Original method proof",expected_sha256:null});
      case 4:return claimTrialCommand(command("workspace.read",{schema_version:1,root_id:workspace.root_id,operation:"read",path:`${workspace.output_prefix}/skill-trials/${trialId}/note.txt`,offset:0,length:262144}),preparedTrial!,"note","output");
      case 5:return command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:expectedStateRevision,trial_id:trialId,reason:"Validate exact trial"});
      case 6:return command("resources.skill.trial.status",{schema_version:1,trial_id:trialId});
      default:return reply();
     }
    }
    switch(step){
     case 1:return command("workspace.mkdir",{schema_version:1,root_id:workspace.root_id,operation:"mkdir",path:`${workspace.output_prefix}/skill-trials`});
     case 2:return command("workspace.mkdir",{schema_version:1,root_id:workspace.root_id,operation:"mkdir",path:`${workspace.output_prefix}/skill-trials/${trialId}`});
     case 3:return claimTrialCommand(command("workspace.write",{schema_version:1,root_id:workspace.root_id,operation:"write",path:`${workspace.output_prefix}/skill-trials/${trialId}/note.txt`,text:"Original method proof",expected_sha256:null}),preparedTrial!,"note","output");
     case 4:return command("workspace.read",{schema_version:1,root_id:workspace.root_id,operation:"read",path:`${workspace.output_prefix}/skill-trials/${trialId}/note.txt`,offset:0,length:262144});
     case 5:return command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:expectedStateRevision,trial_id:trialId,reason:"Validate exact trial"});
     case 6:return command("resources.skill.trial.status",{schema_version:1,trial_id:trialId});
     default:return reply();
    }
   };
   const result=await runTrial("workspace-skill-trial");
   if(scenario==="oversized"||scenario==="oversized-unknown"){
    expect(physicalWrites).toBe(0);
    if(scenario==="oversized-unknown"){
     expect(result.status).toBe("unknown");expect(trialPreparations).toBe(1);
     const original=await commandEvidence("workspace-skill-trial");expect(original).toHaveLength(1);expect(original[0]?.status).toBe("unknown");
     const headBefore=await f.entry.journal.readHead(f.id),turnsBefore=f.turns.length,inputChecksBefore=preparedInputChecks;expect(inputChecksBefore).toBe(2);
     f.entry.controller.dependencies.runners=open();
     const recovery=f.entry.controller.continue({task_session_id:f.id,continuation_id:"workspace-skill-trial",model_call_limit:99,tool_call_limit:99,signal:cancellation.signal});
     pending.add(recovery);try{expect((await recovery).status).toBe("unknown");}finally{pending.delete(recovery);}
     const headAfter=await f.entry.journal.readHead(f.id);
     expect(trialPreparations).toBe(1);expect(preparedInputChecks).toBe(inputChecksBefore);expect(f.turns.length).toBe(turnsBefore);expect(headAfter?.continuation?.model_calls).toBe(headBefore?.continuation?.model_calls);expect(headAfter?.continuation?.tool_calls).toBe(headBefore?.continuation?.tool_calls);expect(physicalWrites).toBe(0);
     expect(await new (await import("@onepix/persistence")).FileSkillEvaluationTrialStore(root).listForCandidate(ref,identity.scope)).toEqual([]);
     expect(unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:identity.scope,allow_global:true},identity))?.content).toEqual(sourceBefore.content);return;
    }
    expect(result.status).toBe("yielded");
    const events=await commandEvidence("workspace-skill-trial");expect(events).toHaveLength(1);expect(events[0]).toMatchObject({status:"succeeded",output:{schema_version:1,state:"unavailable",ref,issues:["skill_trial_prepared_reply_limit"]}});expect(events[0]?.output).not.toHaveProperty("trial_id");expect(events[0]?.output).not.toHaveProperty("cases");
    expect(await new (await import("@onepix/persistence")).FileSkillEvaluationTrialStore(root).listForCandidate(ref,identity.scope)).toEqual([]);
    expect(unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:identity.scope,allow_global:true},identity))?.content).toEqual(sourceBefore.content);return;
   }
   if(scenario==="unsafe-source"||scenario==="overwrite"||scenario==="protected"||scenario==="missing-setup"){
    expect(result.status,JSON.stringify({result,failures})).toBe("unknown");expect(ownerTimings.some(phase=>phase.outcome===(scenario==="missing-setup"?"skill_trial_workspace_setup_missing":"skill_trial_workspace_scope_denied"))).toBe(true);expect(physicalWrites).toBe(0);
    const path=scenario==="unsafe-source"?"source/brief.txt":scenario==="protected"?`${workspace.output_prefix}/media/existing.txt`:`${workspace.output_prefix}/skill-trials/${trialId}/note.txt`;
    if(scenario==="missing-setup")await expect(readFile(join(globalRoot,path))).rejects.toMatchObject({code:"ENOENT"});
    else expect(await readFile(join(globalRoot,path),"utf8")).toBe(scenario==="unsafe-source"?"User source unchanged":scenario==="protected"?"Protected media unchanged":"Existing trial output unchanged");
    expect(unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:identity.scope,allow_global:true},identity))?.content).toEqual(sourceBefore.content);
    const rejected=await commandEvidence("workspace-skill-trial");expect(rejected.at(-1)?.status).toBe("unknown");return;
   }
   expect(result.status,JSON.stringify({result,failures})).toBe("yielded");
   const completed=await commandEvidence("workspace-skill-trial");
   expect(completed.map(value=>value.status)).toEqual(Array(7).fill("succeeded"));
   if(scenario==="native-read"){
    const sha=createHash("sha256").update("Original method proof").digest("hex");
    expect(completed[3]?.output).toMatchObject({status:"committed",sha256:sha,byte_count:21});
    expect(completed[4]?.output).toMatchObject({offset:0,text:"Original method proof",sha256:sha,byte_length:21,total_bytes:21});
    expect(completed[6]?.output).toMatchObject({schema_version:1,trial_id:trialId,state:"passed"});
   }
   else expect((await sources.skillTrials.read({actor:"agent",task_scope:identity.scope,allow_global:true},ref,f.clock.now)).trials.find(trial=>trial.trial_id===trialId)).toMatchObject({state:"passed",evidence:[{command:"workspace.mkdir",status:"succeeded"},{command:"workspace.mkdir",status:"succeeded"},{command:"workspace.write",status:"succeeded"},{command:"workspace.read",status:"succeeded"}]});
   const nativeStart=ownerTimings.findIndex(phase=>phase.phase==="native.write:begin"),nativeEnd=ownerTimings.findIndex((phase,index)=>index>nativeStart&&phase.phase==="native.write:end");
   expect(nativeStart).toBeGreaterThan(0);expect(nativeEnd).toBeGreaterThan(nativeStart);
   expect(ownerTimings.slice(0,nativeStart).some(phase=>phase.phase==="native.lookup:end")).toBe(true);
   expect(ownerTimings.slice(nativeStart,nativeEnd).some(phase=>phase.phase==="authenticate.lookup.mkdir:end")).toBe(true);
   expect(ownerTimings.slice(nativeStart,nativeEnd).some(phase=>phase.phase.startsWith("native.lookup"))).toBe(false);
   const current=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:identity.scope,allow_global:true},identity))!;
   expect(current.state.status.validation.state).toBe("passed");expect(current.state.status.effective_ref).toEqual(ref);
   expect(await readFile(join(globalRoot,`${workspace.output_prefix}/skill-trials/${trialId}/note.txt`),"utf8")).toBe("Original method proof");
   expect(current.content).toEqual(sourceBefore.content);expect(workspaceWrites).toBe(1);
   if(scenario==="native-read")return;
   f.entry.controller.dependencies.runners=open();
   await f.entry.controller.continue({task_session_id:f.id,continuation_id:"workspace-skill-trial",model_call_limit:99,tool_call_limit:99,signal:cancellation.signal});
   expect(workspaceWrites).toBe(1);
   if(scenario==="pending-history"){
    const historical=(await sources.skillTrials.read({actor:"agent",task_scope:identity.scope,allow_global:true},ref,f.clock.now)).trials;
    expect(historical.find(trial=>trial.trial_id===pendingTrialId)).toMatchObject({state:"closed"});
    expect(historical.find(trial=>trial.trial_id===trialId)).toMatchObject({state:"passed"});expect(workspaceWrites).toBe(1);return;
   }
   const firstTrialId=trialId;
   if(scenario==="passed-history"||scenario==="passed-history-explicit"){
    if(scenario==="passed-history")unwrapResource(await seed.mutate({actor:"user",task_scope:identity.scope,allow_global:true,operation_id:"resource_operation_genuine_method_default",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"set_default",change:{slot:{kind:"skill",scope:identity.scope,purpose:"creation"},expected_revision:null,target:ref},reason:"Use genuinely proved method"}));
    else {const metadata=(await f.metadata.get(f.id))!;await f.metadata.save(taskSessionSchema.parse({...metadata,revision:metadata.revision+1,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[{...ref,kind:"skill"}]}}}),metadata.revision);}
    let step=0;
    f.state.decide=async turn=>{
     switch(step++){
      case 0:return command("resources.skill.trial",{schema_version:1,ref});
      case 1:trialId=(turn.observations.at(-1)!.output as {trial_id:string}).trial_id;return scenario==="passed-history-explicit"?command("resources.skill.trial.status",{schema_version:1,trial_id:trialId}):command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:current.state.state_revision,trial_id:trialId,reason:"Check a second exact trial without effects"});
      case 2:return scenario==="passed-history-explicit"?reply():command("resources.skill.trial.status",{schema_version:1,trial_id:trialId});
      default:return reply();
     }
    };
    expect((await runTrial("workspace-skill-trial-second")).status).toBe("yielded");
    const secondRequests:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="model.request"&&event.payload.continuation_id==="workspace-skill-trial-second")secondRequests.push(event);});
    const applied=secondRequests[1]?.payload.type==="model.request"?secondRequests[1].payload.applied_resources:[];
    expect(applied.filter(page=>page.ref.id===ref.id&&page.source.kind==="skill_file"&&page.source.path==="SKILL.md")).toHaveLength(1);expect(applied).toContainEqual(expect.objectContaining({ref,trial_id:trialId}));
    const pending=await commandEvidence("workspace-skill-trial-second");expect(pending.map(value=>value.status)).toEqual(Array(scenario==="passed-history-explicit"?2:3).fill("succeeded"));expect(trialId).not.toBe(firstTrialId);expect(pending.at(-1)?.output).toMatchObject({trial_id:trialId,state:scenario==="passed-history-explicit"?"admitted":"awaiting_evidence"});expect((await sources.skillTrials.read({actor:"agent",task_scope:identity.scope,allow_global:true},ref,f.clock.now)).trials.find(trial=>trial.trial_id===firstTrialId)).toMatchObject({state:"passed"});
    const pendingCurrent=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:identity.scope,allow_global:true},identity))!;expect(pendingCurrent.state.status.validation.state).toBe(scenario==="passed-history-explicit"?"passed":"pending");expect(pendingCurrent.state.status.effective_ref).toEqual(scenario==="passed-history-explicit"?ref:null);expect(pendingCurrent.content).toEqual(sourceBefore.content);expect(workspaceWrites).toBe(1);expect(physicalWrites).toBe(1);return;
   }
   const changedBody={...body,markdown:"---\nname: workspace.trial\ndescription: Write a task-owned note\n---\nRead an expected note from this new trial.",examples:[{id:"note",input:"Read the expected note",execution:{kind:"effect" as const,schema_version:1 as const,checks:[{id:"output",kind:"workspace" as const,operation:"read" as const,path:"note.txt",readback:false,controlled_input:{schema_version:1 as const,literals:{schema_version:1,operation:"read",offset:0,length:262144},references:[{field:"root_id" as const,source:"workspace_root" as const},{field:"path" as const,source:"trial_path" as const,path:"note.txt"}]}}]},criteria:[{id:"output",instruction:"The expected note exists",assessment:"deterministic" as const}]}]};
   const changed=unwrapResource(await seed.mutate({actor:"user",task_scope:identity.scope,allow_global:true,operation_id:"resource_operation_changed_effect_candidate",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"update",identity,expected_revision:0,fields:{name:"Workspace trial",summary:"Changed candidate",applicability:{stages:[],tags:[],languages:[],condition:""}},body:changedBody,reason:"Test a changed candidate"}));
   const nextRef=changed.receipt.resource_ref!,nextCurrent=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:identity.scope,allow_global:true},identity))!;
   expect(nextRef.revision).toBe(1);expect(nextCurrent.state.status.effective_ref).toEqual(ref);
   let nextTrialId="",step=0;
   f.state.decide=async turn=>{
    switch(step++){
     case 0:return command("resources.skill.trial",{schema_version:1,ref:nextRef});
     case 1:nextTrialId=(turn.observations.at(-1)!.output as {trial_id:string}).trial_id;return claimTrialCommand(command("workspace.read",{schema_version:1,root_id:workspace.root_id,operation:"read",path:`${workspace.output_prefix}/skill-trials/${nextTrialId}/note.txt`,offset:0,length:262144}),turn.observations.at(-1)!.output as Parameters<typeof claimTrialCommand>[1],"note","output");
     case 2:return command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:1,expected_state_revision:nextCurrent.state.state_revision,trial_id:nextTrialId,reason:"Validate changed candidate against original failed read"});
     default:return reply();
    }
   };
   const fourth=await runTrial("workspace-changed-candidate-failed");
   expect(fourth.status,JSON.stringify({fourth,failures,observations:f.turns.at(-1)?.observations})).toBe("yielded");
   const changedCurrent=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:identity.scope,allow_global:true},identity))!;
   expect(changedCurrent.state.status.validation.state).toBe("failed");
   expect(changedCurrent.state.status.effective_ref).toEqual(ref);
   const changedEvents=await commandEvidence("workspace-changed-candidate-failed");
   expect(changedEvents.map(event=>event.status)).toEqual(["succeeded","failed","succeeded"]);
   expect((await sources.skillTrials.read({actor:"agent",task_scope:identity.scope,allow_global:true},nextRef,f.clock.now)).trials.find(trial=>trial.trial_id===nextTrialId)).toMatchObject({state:"failed"});
  }catch(error){
   cancellation.abort();await Promise.allSettled([...pending]);
   nativeWorkspaceFixtureFailed=true;const retained=resolve(`.superpowers/sdd/2026-09-07-creation-resource-integration/effect-skill/fix1/failed-workspace-${scenario}-${Date.now()}`);await cp(f.root,retained,{recursive:true,errorOnExist:true});console.info("workspace-trial-failed-evidence",retained);throw error;
  }finally{const closing=performance.now();clearTimeout(deadline);cancellation.abort();await Promise.allSettled([...pending]);client.dispose();bridge?.dispose();await f.close();console.info("workspace-trial-teardown",JSON.stringify({scenario,elapsed_ms:Math.round(performance.now()-closing),ownerTimings}));}
},240000);

it.each(["grant-drift","expired"] as const)("refuses a saved workspace trial when %s prevents further effects",async variant=>{
 const {mkdir,realpath}=await import("node:fs/promises");
 const {createCreatorResourceCommands}=await import("../../src/utility/resources/creator-commands.js");
 const {createDesktopCreationResourceSources}=await import("../../src/utility/resources/sources.js");
 const {desktopCreationResourcePolicyKeys}=await import("../../src/utility/resources/creation-access.js");
 const {TaskResourceStore,FsArtifactStore,FsProjectRepository}=await import("@onepix/persistence");
 const f=await localFixture({policy:defaultCreationLocalToolPolicy});
 try{
  const root=await realpath(f.root),tasksRoot=join(root,"tasks"),planes=join(root,"planes");await mkdir(planes);
  const sources=await createDesktopCreationResourceSources({root,resourcesRoot:resolve("resources"),policyKeys:desktopCreationResourcePolicyKeys});
  const identity={kind:"skill" as const,id:"workspace.drift",scope:{kind:"global" as const}};
  const body={schema_version:1 as const,manifest:{schema_version:2 as const,id:identity.id,version:"1.0.0",description:"Write a trial note",capabilities:["text","authoring.workspace"],dependencies:{commands:[{id:"workspace.write",version:"1.0.0"}],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},effect_requirements:{schema_version:1 as const,workspace:{read_operations:[],write_operations:["write" as const],write_scope:"trial-output" as const}},execution:{worker_role:"editor",max_turns:2,max_retries:0,completion_artifact_kinds:["text"]}},markdown:"---\nname: workspace.drift\ndescription: Write a trial note\n---\nUse only original task output.",files:[],resource_dependencies:[],examples:[{id:"note",input:"Write a note",execution:{kind:"effect" as const,schema_version:1 as const,checks:[{id:"note",kind:"workspace" as const,operation:"write" as const,path:"note.txt",readback:false,controlled_input:{schema_version:1 as const,literals:{schema_version:1,operation:"write",text:"Original method proof",expected_sha256:null},references:[{field:"root_id" as const,source:"workspace_root" as const},{field:"path" as const,source:"trial_path" as const,path:"note.txt"}]}}]},criteria:[{id:"note",instruction:"Original host receipt exists",assessment:"deterministic" as const}]}]};
  const seed=new SkillResourceOwner({...sources.ownerDependencies.skill,files:sources.files,bytesDigest:sources.bytesDigest,runtime:{snapshot:async()=>{throw Error("No seed validation");}}});
  const created=unwrapResource(await seed.mutate({actor:"user",task_scope:identity.scope,allow_global:true,operation_id:"resource_operation_seed_workspace_drift",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"create",identity,fields:{name:"Workspace drift",summary:"Original grant",applicability:{stages:[],tags:[],languages:[],condition:""}},body,reason:"Save candidate"}));
  const ref=created.receipt.resource_ref!;let grantRevision=0,trialId="",workspaceCalls=0;const failures:string[]=[];
  f.entry.dependencies.resources={resolve:(task,boundary)=>loadCreationResources({taskSession:task,...boundary,sources:async()=>sources,metadata:f.metadata})};
  f.entry.controller.dependencies.runners=new factory.DesktopCreationRunnerFactory({entry:f.entry,runtime:f.model.runtime,skills:{resolve:()=>f.state.skill},workspaceGrant:async()=>({root_id:"global",grant_id:`grant_${grantRevision}`,revision:grantRevision,revoked:false,output_prefix:"onepix-output/original-task",readable_prefixes:[""],writable_prefixes:["onepix-output/original-task"],protected_prefixes:["onepix-output/original-task/media"],operations:["read","write"]}),catalogChanges:async(scope,after)=>unwrapResource(await sources.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:async()=>{throw Error("No preview");},commands:async(_state,binding)=>[
   ...await createCreatorResourceCommands({binding,sources,entry:f.entry,agentRuntime:f.model.runtime,root,tasksRoot,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),utilityRoot:root,runtime:async()=>{throw Error("No render");},clock:f.clock,artifacts:new FsArtifactStore(tasksRoot,f.clock),resources:new TaskResourceStore(tasksRoot),projects:new FsProjectRepository(join(root,"projects")),publicationSignal:new AbortController().signal,ids:{nextTaskId:()=>`task_${"a".repeat(26)}`,nextRenderRequestId:()=>`render_${"a".repeat(26)}`,nextCorrelationId:()=>`correlation_${"a".repeat(26)}`},bridge:{render:async()=>{throw Error("No render");}}}),
   {id:"workspace.write",version:"1.0.0" as const,description:"Original workspace owner command",sideEffect:"local-write" as const,approval:"conditional" as const,idempotency:"keyed" as const,inputSchema:z.unknown(),outputSchema:z.unknown(),execute:async()=>{workspaceCalls++;throw Error("No trial write was requested");},lookup:async()=>undefined,reconcile:async()=>({status:"unknown" as const,output:null})},
   {id:"workspace.read",version:"1.0.0" as const,description:"Original workspace read command",sideEffect:"local-read" as const,approval:"never" as const,idempotency:"safe" as const,inputSchema:z.unknown(),outputSchema:z.unknown(),execute:async()=>{workspaceCalls++;throw Error("No trial read was requested");}}
  ].map(def=>({...def,execute:async(input,context)=>{try{return await def.execute(input,context);}catch(error){failures.push(error instanceof Error?error.stack??String(error):String(error));throw error;}}}))});
  f.state.decide=async turn=>{
   if(turn.observations.length===0)return command("resources.skill.trial",{schema_version:1,ref});
   if(turn.observations.length===1){trialId=(turn.observations[0]!.output as {trial_id:string}).trial_id;if(variant==="expired"){f.clock.now=()=>new Date("2026-09-09T04:06:00Z");return command("workspace.write",{schema_version:1,root_id:"global",operation:"write",path:"onepix-output/original-task/skill-trials/expired/note.txt",text:"Must not execute",expected_sha256:null});}grantRevision=1;return command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,trial_id:trialId,reason:"Check changed grant"});}
   return reply();
  };
  const result=await f.run(`workspace-${variant}`);if(variant==="grant-drift")expect(result.status,JSON.stringify({result,failures,observations:f.turns.at(-1)?.observations,journal:(await f.entry.journal.page(f.id,{limit:100})).items.map(item=>item.payload)})).toBe("yielded");
  expect(workspaceCalls).toBe(0);expect(trialId).toMatch(/^trial_/u);
  if(variant==="expired"){
   const retained=await new (await import("@onepix/persistence")).FileSkillEvaluationTrialStore(root).read(trialId);
   expect(retained).toMatchObject({trial_id:trialId,task_session_id:f.id,candidate_ref:ref});
   const decisions:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="model.decision")decisions.push(event);});
   expect(decisions.some(event=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&event.payload.decision.tool.id==="workspace.write")).toBe(true);
   return;
  }
  const current=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:identity.scope,allow_global:true},identity));
  expect(current?.state.status.validation.issues).toContain("grant_revoked: skill trial availability changed");
  expect(current?.state.status.effective_ref).toBeNull();
 }finally{await f.close();}
},90000);

it.each(["deterministic","semantic","semantic-reuse","semantic-budget","semantic-unknown","unrelated","swapped","wrong-claim","visual","unknown","failed-mixed","failed-semantic"] as const)("validates a prospective research method with %s criteria from the original Main receipt",async assessment=>{
 const {createCreatorResourceCommands}=await import("../../src/utility/resources/creator-commands.js");
 const {createCreatorResearchCommands}=await import("../../src/utility/task-session/creation-research-commands.js");
 const {createDesktopCreationResourceSources}=await import("../../src/utility/resources/sources.js");
 const {desktopCreationResourcePolicyKeys}=await import("../../src/utility/resources/creation-access.js");
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");
 const {CreatorResearchHost}=await import("../../src/main/creator-research-host.js");
 const {FileCreationResearchStore,TaskResourceStore,FsArtifactStore,FsProjectRepository}=await import("@onepix/persistence");
 const {mkdir,realpath,cp}=await import("node:fs/promises");
 const f=await localFixture({policy:defaultCreationLocalToolPolicy,research:true});
 const cancellation=new AbortController(),originals=new Set<Promise<unknown>>(),started=performance.now();let phase="setup";
 const deadline=setTimeout(()=>{console.info("research-fixture-deadline",JSON.stringify({assessment,phase,elapsed_ms:Math.round(performance.now()-started)}));cancellation.abort(Error("Research owner fixture deadline"));},110000);
 const runResearch=async(continuation:string,tools=8,models=8)=>{phase=continuation;const original=f.run(continuation,tools,models,cancellation.signal);originals.add(original);try{return await original;}finally{originals.delete(original);}};
 try{
  const root=await realpath(f.root),tasksRoot=join(root,"tasks"),planes=join(root,"planes");await mkdir(planes);
  const sources=await createDesktopCreationResourceSources({root,resourcesRoot:resolve("resources"),policyKeys:desktopCreationResourcePolicyKeys});
  const identity={kind:"skill" as const,id:"research.trial",scope:{kind:"global" as const}};
  const failedCheck=assessment==="failed-mixed"||assessment==="failed-semantic";
  const body={schema_version:1 as const,manifest:{schema_version:2 as const,id:identity.id,version:"1.0.0",description:"Read a public source",capabilities:["text"],dependencies:{commands:[{id:"browser.open",version:"1.0.0"}],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},effect_requirements:{schema_version:1 as const,research:{network:{kind:"public_only" as const},actions:["browser.open" as const]}},execution:{worker_role:"researcher",max_turns:4,max_retries:0,completion_artifact_kinds:["text"]}},markdown:"---\nname: research.trial\ndescription: Read a public source\n---\nOpen and cite a public page.",files:[],resource_dependencies:[],examples:[{id:"public-page",input:"Read the original page",execution:{kind:"effect" as const,schema_version:1 as const,checks:[...(assessment==="failed-mixed"?[{id:"failure",kind:"research" as const,action:"browser.open" as const,min_sources:1,controlled_input:{schema_version:1 as const,literals:{schema_version:1,url:"https://example.com/"},references:[]}}]:[]),{id:"source",kind:"research" as const,action:"browser.open" as const,min_sources:1,controlled_input:{schema_version:1 as const,literals:{schema_version:1,url:assessment==="failed-mixed"?"https://example.com/evidence":"https://example.com/"},references:[]}},...(assessment==="swapped"?[{id:"second",kind:"research" as const,action:"browser.open" as const,min_sources:1,controlled_input:{schema_version:1 as const,literals:{schema_version:1,url:"https://example.com/swapped"},references:[]}}]:[])]},criteria:[...(assessment==="failed-mixed"?[{id:"failure",instruction:"The first page opens",assessment:"deterministic" as const}]:[]),{id:"source",instruction:assessment==="visual"?"The screenshot visibly shows a blue heading.":"A retained public page provenance is present.",assessment:assessment==="deterministic"||assessment==="unknown"||assessment==="unrelated"||assessment==="swapped"||assessment==="wrong-claim"?"deterministic" as const:"semantic" as const,...(assessment==="deterministic"||assessment==="unknown"||assessment==="unrelated"||assessment==="swapped"||assessment==="wrong-claim"?{}:{evidence_modality:assessment==="visual"?"visual" as const:"text" as const})},...(assessment==="swapped"?[{id:"second",instruction:"The second exact declared page is observed",assessment:"deterministic" as const}]:[])]}]};
  const seed=new SkillResourceOwner({...sources.ownerDependencies.skill,files:sources.files,bytesDigest:sources.bytesDigest,runtime:{snapshot:async()=>{throw Error("seed validation is not allowed");}}});
  const created=unwrapResource(await seed.mutate({actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_seed_research_skill",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"create",identity,fields:{name:"Research trial",summary:"Public page",applicability:{stages:[],tags:[],languages:[],condition:""}},body,reason:"Save candidate"}));
  const ref=created.receipt.resource_ref!,store=new FileCreationResearchStore(root,f.clock),authority=new CreatorResearchAuthority(root);
  const observation={schema_version:1,page:{schema_version:1,canonical_url:"https://example.com/",content_digest:"1".repeat(64),links:[],page_id:`page_${"a".repeat(32)}`,retrieved_at:f.clock.now().toISOString(),text:"Original public evidence",title:"Example"},observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1},viewport:{width:800,height:600,device_scale_factor:1},elements:[]};
  let physical=0;const main=new CreatorResearchHost({authority,store,clock:f.clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{physical++;if(failedCheck&&physical===1)throw Error("Original page unavailable before dispatch");await context.consume({network_requests:1,bytes:128});if(assessment==="unknown"){context.markDispatched();throw Error("Original browser reply lost");}return observation;}}});
  const transport={creator:async(request:Parameters<typeof main.lookup>[0],phase:"lookup"|"dispatch",signal:AbortSignal)=>phase==="lookup"?main.lookup(request):main.execute(request,signal)};
  f.entry.dependencies.resources={resolve:(task,boundary)=>loadCreationResources({taskSession:task,...boundary,sources:async()=>sources,metadata:f.metadata})};
  let idCounter=0,trialId="",semanticCalls=0;
  const agentRuntime={restoreSkillEvaluation:async (...args:Parameters<typeof f.model.runtime.restoreSkillEvaluation>)=>{const lease=await f.model.runtime.restoreSkillEvaluation(...args);return {...lease,text_generation:{generate:async(_request:Parameters<typeof lease.text_generation.generate>[0])=>{semanticCalls++;if(assessment==="semantic-unknown")throw Error("Original semantic call transport interrupted after dispatch");return {response_format:"json" as const,response:{checks:[{id:"source",passed:true,evidence:"The original page identifies its canonical public URL and observed text."}]},adapter:{id:"openai-compatible" as const,version:"1.0.0" as const},diagnostics:[],usage:{input_tokens:50,output_tokens:20,total_tokens:70}};}}};}};
  f.entry.controller.dependencies.runners=new factory.DesktopCreationRunnerFactory({entry:f.entry,runtime:f.model.runtime,skills:{resolve:()=>f.state.skill},catalogChanges:async(scope,after)=>unwrapResource(await sources.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:async()=>{throw Error("unexpected preview");},commands:async(_state,binding)=>[
   ...await createCreatorResourceCommands({binding,sources,entry:f.entry,agentRuntime,root,tasksRoot,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),utilityRoot:root,runtime:async()=>{throw Error("unexpected render");},clock:f.clock,artifacts:new FsArtifactStore(tasksRoot,f.clock),resources:new TaskResourceStore(tasksRoot),projects:new FsProjectRepository(join(root,"projects")),publicationSignal:new AbortController().signal,ids:{nextTaskId:()=>`task_${String(++idCounter).padStart(26,"0")}`,nextRenderRequestId:()=>`render_${String(++idCounter).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++idCounter).padStart(26,"0")}`},bridge:{render:async()=>{throw Error("unexpected render");}},researchLookup:(request,signal)=>transport.creator(request,"lookup",signal)}),
   ...createCreatorResearchCommands(binding,transport as never)]});
  f.state.decide=async turn=>{
   if(turn.observations.length===0)return command("resources.skill.trial",{schema_version:1,ref});
   if(turn.observations.length===1){trialId=(turn.observations[0]!.output as {trial_id:string}).trial_id;const claimed=claimTrialCommand(command("browser.open",{schema_version:1,url:assessment==="swapped"?"https://example.com/swapped":"https://example.com/"}),turn.observations[0]!.output as Parameters<typeof claimTrialCommand>[1],"public-page",assessment==="failed-mixed"?"failure":"source");return assessment==="unrelated"?command("browser.open",{schema_version:1,url:"https://example.com/unrelated"}):assessment==="wrong-claim"?{...claimed,skill_trial:{...claimed.skill_trial,input_digest:"0".repeat(64)}}:claimed;}
   if(assessment==="failed-mixed"&&turn.observations.length===2)return claimTrialCommand(command("browser.open",{schema_version:1,url:"https://example.com/evidence"}),turn.observations[0]!.output as Parameters<typeof claimTrialCommand>[1],"public-page","source");
   if(turn.observations.length===(assessment==="failed-mixed"?3:2))return command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,trial_id:trialId,reason:"Validate original research"});
   return reply();
  };
  if(assessment==="swapped"||assessment==="wrong-claim"){
   expect((await runResearch("research-skill-trial",8,8)).status).toBe("yielded");
   const events:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];await f.entry.journal.visit(f.id,event=>events.push(event));
   const decision=events.find(event=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&event.payload.decision.tool.id==="browser.open"),action=events.find(event=>event.payload.type==="action.intent"&&event.payload.decision_event_id===decision?.event_id);
   expect(action?.payload.type).toBe("action.intent");expect(events.findLast(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===action?.event_id)?.payload).toMatchObject({status:"failed",output:{reason:assessment==="swapped"?"skill_trial_case_input_mismatch":"skill_trial_case_binding_mismatch"}});
   expect(physical).toBe(0);expect(semanticCalls).toBe(0);
   expect(unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},identity))?.state.status.effective_ref).toBeNull();await f.entry.controller.cancel({task_session_id:f.id,operation_id:"cancel_swapped_case"});return;
  }
  const result=await runResearch("research-skill-trial",8,assessment==="semantic-budget"?3:8);
  if(assessment==="unknown"){
   expect(result.status).toBe("unknown");expect(physical).toBe(1);expect(semanticCalls).toBe(0);expect(trialId).toMatch(/^trial_/u);
   const replay=await f.entry.controller.continue({task_session_id:f.id,continuation_id:"research-skill-trial",model_call_limit:8,tool_call_limit:8,signal:new AbortController().signal});
   expect(replay.status).toBe("unknown");expect(physical).toBe(1);
   const retained=await new (await import("@onepix/persistence")).FileSkillEvaluationTrialStore(root).read(trialId);
   expect(retained).toMatchObject({trial_id:trialId,task_session_id:f.id,candidate_ref:ref});
   await f.entry.controller.cancel({task_session_id:f.id,operation_id:"cancel_unknown_effect_trial"});
   expect((await f.entry.journal.readHead(f.id))?.continuation?.status).toBe("cancelled");
   const beforeClosed:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="action.intent")beforeClosed.push(event);});
   await f.entry.controller.continue({task_session_id:f.id,continuation_id:"research-skill-trial",model_call_limit:8,tool_call_limit:8,signal:new AbortController().signal}).catch(()=>undefined);
   const afterClosed:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="action.intent")afterClosed.push(event);});
   expect(afterClosed).toEqual(beforeClosed);expect(physical).toBe(1);expect(semanticCalls).toBe(0);
   return;
  }
  expect(result.status,JSON.stringify(result)).toBe("yielded");expect(physical).toBe(assessment==="failed-mixed"?2:1);expect(semanticCalls).toBe(assessment==="semantic"||assessment==="semantic-reuse"||assessment==="semantic-unknown"?1:0);
  const researchEvents:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];
  await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="action.observation"&&event.payload.continuation_id==="research-skill-trial")researchEvents.push(event);});
  expect(researchEvents.map(value=>value.payload.type==="action.observation"?value.payload.status:"wrong")).toEqual(assessment==="failed-mixed"?["succeeded","failed","succeeded","succeeded"]:failedCheck?["succeeded","failed","succeeded"]:["succeeded","succeeded","succeeded"]);
  const validated=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},identity));
  expect(validated?.state.status.validation.state).toBe(assessment==="visual"||assessment==="semantic-budget"||assessment==="semantic-unknown"||assessment==="unrelated"?"pending":failedCheck?"failed":"passed");
  if(failedCheck){expect((await sources.skillTrials.read({actor:"agent",task_scope:{kind:"global"},allow_global:true},ref,f.clock.now)).trials[0]?.issues).toContain("Example public-page did not pass all declared criteria");expect(validated?.state.status.effective_ref).toBeNull();expect(validated?.state.status.validation.issues).toContain("Example public-page did not pass all declared criteria");expect(researchEvents[1]?.payload.type==="action.observation"?researchEvents[1].payload.output:undefined).toMatchObject({reason:"research_operation_failed"});}
  if(assessment==="unrelated"){
   const decisions:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="model.decision")decisions.push(event);});
   expect(decisions.find(event=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&event.payload.decision.tool.id==="browser.open")?.payload).toMatchObject({decision:{input:{url:"https://example.com/unrelated"}}});
   expect(decisions.some(event=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&event.payload.decision.skill_trial!==undefined)).toBe(false);
   expect(researchEvents[2]?.payload.type==="action.observation"?researchEvents[2].payload.output:undefined).toMatchObject({status:"ok",value:{settlement:"pending",receipt:{result:{validation:"pending"}}}});
   expect((await sources.skillTrials.read({actor:"agent",task_scope:{kind:"global"},allow_global:true},ref,f.clock.now)).trials[0]).toMatchObject({state:"closed",issues:["skill_trial_original_validation_pending","trial_context_closed"]});expect(validated?.state.status.effective_ref).toBeNull();
  }
  if(assessment==="visual"){expect(validated?.state.status.validation.issues).toContain("skill_trial_semantic_modality_unavailable:public-page:source");expect(validated?.state.status.effective_ref).toBeNull();}
  if(assessment==="semantic-budget"){expect(validated?.state.status.validation.issues).toContain("Original creator model allowance cannot cover effect judgment");expect(validated?.state.status.effective_ref).toBeNull();}
  const original=await f.entry.initializations.get(f.id);expect(original).toBeDefined();
  const grantId=`research_grant_${createHash("sha256").update(canonicalCreationValue({task:f.id,owner:{kind:"initialization",operation_id:original!.operation_id,identity_digest:original!.identity_digest}})).digest("hex")}`;
  expect((await store.get(grantId))?.usage.network_requests).toBe(assessment==="failed-semantic"?0:1);
  const auxiliary:unknown[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="auxiliary.model.reserve")auxiliary.push(event);});
  expect(auxiliary).toHaveLength(assessment==="semantic"||assessment==="semantic-reuse"||assessment==="semantic-unknown"?1:0);
  if(assessment==="semantic-reuse"||assessment==="semantic-budget"||assessment==="semantic-unknown"){
   const beforeReserves=[...auxiliary],beforeCalls=semanticCalls;
   let laterStep=0;f.state.decide=async()=>laterStep++===0?command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:validated!.state.state_revision,trial_id:trialId,reason:"Read original semantic proof in a later continuation"}):reply();
   const later=await runResearch("research-skill-proof-read",8,8);expect(later.status).toBe("yielded");
   expect(laterStep).toBe(2);
   const laterEvents:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];await f.entry.journal.visit(f.id,event=>{if("continuation_id" in event.payload&&event.payload.continuation_id==="research-skill-proof-read")laterEvents.push(event);});
   const laterAction=laterEvents.find(event=>event.payload.type==="action.intent"),laterObservation=laterEvents.findLast(event=>event.payload.type==="action.observation");
   expect(laterAction?.payload.type).toBe("action.intent");expect(laterObservation?.payload).toMatchObject({type:"action.observation",action_event_id:laterAction!.event_id,status:"succeeded"});
   const laterSource=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},identity))!;
   expect(laterSource.state.status.validation.state).toBe(assessment==="semantic-reuse"?"passed":"pending");
   expect(semanticCalls).toBe(beforeCalls);expect(physical).toBe(1);
   const afterReserves:unknown[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="auxiliary.model.reserve")afterReserves.push(event);});expect(afterReserves).toEqual(beforeReserves);
  }
 }catch(error){
  cancellation.abort();await Promise.allSettled([...originals]);const retained=resolve(`.superpowers/sdd/2026-09-07-creation-resource-integration/effect-skill/fix1/failed-research-${assessment}-${Date.now()}`);await cp(f.root,retained,{recursive:true,errorOnExist:true});console.info("research-failed-original-evidence",JSON.stringify({assessment,phase,retained,elapsed_ms:Math.round(performance.now()-started)}));throw error;
 }finally{clearTimeout(deadline);cancellation.abort();await Promise.allSettled([...originals]);await f.close();}
},120000);

it.each(["normal","raw-recovery"] as const)("proves the protected web-research method through original creator search with %s and exposes the exact ready source",async mode=>{
 const {createCreatorResourceCommands}=await import("../../src/utility/resources/creator-commands.js");
 const {createCreatorResearchCommands}=await import("../../src/utility/task-session/creation-research-commands.js");
 const {createDesktopCreationResourceSources}=await import("../../src/utility/resources/sources.js");
 const {desktopCreationResourcePolicyKeys}=await import("../../src/utility/resources/creation-access.js");
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");
 const {CreatorResearchHost}=await import("../../src/main/creator-research-host.js");
 const {FileCreationResearchStore,FileSystemResourceAvailabilityStore,TaskResourceStore,FsArtifactStore,FsProjectRepository}=await import("@onepix/persistence");
 const {mkdir,realpath,cp}=await import("node:fs/promises");
 const {webSearchRequestSchema}=await import("@onepix/research");
 const f=await localFixture({policy:defaultCreationLocalToolPolicy,research:"search"});
 const cancellation=new AbortController(),originals=new Set<Promise<unknown>>();
 const deadline=setTimeout(()=>cancellation.abort(Error("Protected research fixture deadline")),110000);
 const track=async<T,>(original:Promise<T>)=>{originals.add(original);try{return await original;}finally{originals.delete(original);}};
 try{
  const root=await realpath(f.root),tasksRoot=join(root,"tasks"),planes=join(root,"planes");await mkdir(planes);
  const sources=await createDesktopCreationResourceSources({root,resourcesRoot:resolve("resources"),policyKeys:desktopCreationResourcePolicyKeys});
  const identity={kind:"skill" as const,id:"web-research",scope:{kind:"global" as const}};
  const before=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},identity))!;
  const ref=before.state.ref,store=new FileCreationResearchStore(root,f.clock),authority=new CreatorResearchAuthority(root);
  let physical=0;
  const resultPage={schema_version:1 as const,provider_id:"tavily",query:"onePix public evidence",fetched_at:f.clock.now().toISOString(),page_digest:"a".repeat(64),results:[{result_id:`source_${"b".repeat(16)}`,canonical_url:"https://example.com/",title:"Example",snippet:"Original public source",published_at:null}]};
  const main=new CreatorResearchHost({authority,store,clock:f.clock,search:{pinConnectors:async ids=>ids.map(id=>({connector_id:id,credential_version:"11111111-1111-4111-8111-111111111111",adapter_version:"1.0.0" as const})),searchPinned:async(pins,_request,_signal,consume)=>{expect(pins.map(pin=>pin.connector_id)).toEqual(["tavily"]);await consume?.({network_requests:1,bytes:128});physical++;return resultPage;}},browser:{perform:async()=>{throw Error("unexpected browser")}}});
  let researchError:unknown,changedDefaults=false,lostReply=mode==="raw-recovery";const rawRequests:unknown[]=[];
  const transport={creator:async(request:Parameters<typeof main.lookup>[0],phase:"lookup"|"dispatch",signal:AbortSignal)=>{try{rawRequests.push(structuredClone(request));const result=phase==="lookup"?await main.lookup(request):await main.execute(request,signal);if(phase==="dispatch"&&lostReply){lostReply=false;return {status:"unknown" as const,output:{reason:"Retained original reply unavailable to Utility"}};}return result;}catch(error){researchError=error instanceof Error?error.stack:error;throw error;}}};
  f.entry.dependencies.resources={resolve:(task,boundary)=>loadCreationResources({taskSession:task,...boundary,sources:async()=>sources,metadata:f.metadata})};
  let idCounter=0,trialId="";
  const open=()=>new factory.DesktopCreationRunnerFactory({entry:f.entry,runtime:f.model.runtime,skills:{resolve:()=>f.state.skill},catalogChanges:async(scope,after)=>unwrapResource(await sources.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:async()=>{throw Error("unexpected preview");},commands:async(_state,binding)=>[
   ...await createCreatorResourceCommands({binding,sources,entry:f.entry,agentRuntime:f.model.runtime,root,tasksRoot,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),utilityRoot:root,runtime:async()=>{throw Error("unexpected render");},clock:f.clock,artifacts:new FsArtifactStore(tasksRoot,f.clock),resources:new TaskResourceStore(tasksRoot),projects:new FsProjectRepository(join(root,"projects")),publicationSignal:new AbortController().signal,ids:{nextTaskId:()=>`task_${String(++idCounter).padStart(26,"0")}`,nextRenderRequestId:()=>`render_${String(++idCounter).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++idCounter).padStart(26,"0")}`},bridge:{render:async()=>{throw Error("unexpected render");}},researchLookup:(request,signal)=>transport.creator(request,"lookup",signal)}),
   ...createCreatorResearchCommands(binding,transport as never).map(def=>({...def,inputSchema:changedDefaults&&def.id==="web.search"?webSearchRequestSchema.extend({max_results:z.number().int().min(1).max(20).default(5)}):def.inputSchema}))]});
  f.entry.controller.dependencies.runners=open();
  f.state.decide=async turn=>{
   if(turn.observations.length===0)return command("resources.skill.trial",{schema_version:1,ref});
   if(turn.observations.length===1){trialId=(turn.observations[0]!.output as {trial_id:string}).trial_id;return claimTrialCommand(command("web.search",{schema_version:1,query:"onePix public evidence"}),turn.observations[0]!.output as Parameters<typeof claimTrialCommand>[1],"baseline","source-and-scope");}
   if(turn.observations.length===2)return command("resources.skill.prove",{schema_version:1,ref,trial_id:trialId});
   return reply();
  };
  let result=await track(f.run("protected-web-research-trial",8,8,cancellation.signal));
  if(mode==="raw-recovery"){
   expect(result.status).toBe("unknown");expect(physical).toBe(1);
   const firstRequest=rawRequests.find(value=>(value as {command:{id:string}}).command.id==="web.search") as {input:unknown};
   expect(firstRequest.input).toEqual({schema_version:1,query:"onePix public evidence"});
   changedDefaults=true;f.entry.controller.dependencies.runners=open();
   result=await track(f.entry.controller.continue({task_session_id:f.id,continuation_id:"protected-web-research-trial",model_call_limit:8,tool_call_limit:8,signal:cancellation.signal}));
   expect(rawRequests.filter(value=>(value as {command:{id:string}}).command.id==="web.search")).toEqual(expect.arrayContaining([firstRequest]));
   expect(rawRequests.filter(value=>(value as {command:{id:string}}).command.id==="web.search").every(value=>canonicalCreationValue(value)===canonicalCreationValue(firstRequest))).toBe(true);
   const admission=await new (await import("@onepix/persistence")).FileSkillEvaluationTrialStore(root).read(trialId);expect(admission?.cases[0]?.input).toEqual(firstRequest.input);expect(admission?.cases[0]?.normalized_input).toMatchObject({max_results:10,safe_search:"strict"});
  }
  expect(result.status,JSON.stringify({result,researchError,observations:f.turns.at(-1)?.observations,journal:(await f.entry.journal.page(f.id,{limit:100})).items})).toBe("yielded");expect(physical).toBe(1);
  const terminal:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];await f.entry.journal.visit(f.id,event=>terminal.push(event));
  const actions=terminal.filter(event=>event.payload.type==="action.intent"&&event.payload.continuation_id==="protected-web-research-trial");expect(actions).toHaveLength(3);
  expect(actions.map(action=>terminal.findLast(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===action.event_id)?.payload).map(value=>value?.type==="action.observation"?value.status:undefined)).toEqual(["succeeded","succeeded","succeeded"]);
  expect(f.turns.at(-1)?.observations[2]?.output,JSON.stringify(f.turns.at(-1)?.observations)).toMatchObject({state:"passed"});
  const after=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},identity))!;
  expect(after.content).toEqual(before.content);expect(after.state.status.effective_ref).toEqual(ref);
  const {executeSettingsResource}=await import("../../src/utility/resources/settings-service.js");
  const settingsContext={actor:"user" as const,task_scope:identity.scope,allow_global:true,operation_id:"resource_operation_read_proved_method",timestamp:f.clock.now().toISOString()};
  const memory=new MemoryResourceOwner({...sources.ownerDependencies.memory,evidence:{resolve:async()=>undefined},publications:sources.repositories.memory});
  const settings=await executeSettingsResource({host:sources,memory,context:settingsContext,check:async()=>{},action:{kind:"get",identity}});
  expect(settings.kind).toBe("get");if(settings.kind==="get"){expect(settings.descriptor).toMatchObject({ref,status:{validation:{state:"passed"},effective_ref:ref},system_protected:true});expect(settings).toMatchObject({skill_trials:[{trial_id:trialId,candidate_ref:ref,state:"passed",evidence:[{command:"web.search",status:"succeeded"}]}]});}
  const receipt=unwrapResource(await new FileSystemResourceAvailabilityStore(root).get({ref,policy_key:desktopCreationResourcePolicyKeys.skill}));
  expect(receipt?.skill_proof).toMatchObject({trial_id:trialId,task_session_id:f.id,candidate_ref:ref});
  const original=await f.entry.initializations.get(f.id);expect(original).toBeDefined();
  const grantId=`research_grant_${createHash("sha256").update(canonicalCreationValue({task:f.id,owner:{kind:"initialization",operation_id:original!.operation_id,identity_digest:original!.identity_digest}})).digest("hex")}`;
  expect((await store.get(grantId))?.usage.network_requests).toBe(1);
  if(mode==="raw-recovery")return;
  const owner=new SkillResourceOwner({...sources.ownerDependencies.skill,files:sources.files,bytesDigest:sources.bytesDigest,runtime:{snapshot:async()=>{throw Error("Default assignment must not evaluate or grant a Skill");}}});
  unwrapResource(await owner.mutate({actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_packaged_method_default",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"set_default",change:{slot:{scope:{kind:"global"},kind:"skill",purpose:"creation"},expected_revision:null,target:ref},reason:"Use the proved method"}));
  let laterDecisions=0;f.state.decide=async()=>laterDecisions++?reply():command("web.search",{schema_version:1,query:"onePix public evidence"});
  const used=await track(f.run("protected-web-research-use",8,8,cancellation.signal));
  expect(used.status,JSON.stringify(used)).toBe("yielded");expect(physical).toBe(2);
  const later:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="model.request"&&event.payload.continuation_id==="protected-web-research-use")later.push(event);});
  expect(later.length).toBeGreaterThan(0);
  expect(later[0]?.payload.type==="model.request"?later[0].payload.applied_resources:[]).toContainEqual(expect.objectContaining({ref,source:{kind:"skill_file",path:"SKILL.md"}}));
  expect(later[0]?.payload.type==="model.request"?later[0].payload.applied_resources.some(page=>page.trial_id!==undefined):true).toBe(false);
  const newId=`task_session_${"n".repeat(26)}`,newDocument={...(await f.entry.sessions.get(f.id))!.document,id:"later-no-research-work"};
  await f.entry.controller.create({operation_id:"new_original_without_research_grant",task_session_id:newId,kind:"agent",display_title:"No research grant",output_policy:"global",scope:"global",document:newDocument,execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},local_tool_policy:defaultCreationLocalToolPolicy});
  await f.metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:newId,kind:"agent",phase:"draft",revision:0,created_at:f.clock.now().toISOString(),updated_at:f.clock.now().toISOString(),display_title:"No research grant",output_policy:"global",agent_session_ids:[],run_task_ids:[]}),null);
  const beforeNoGrant=physical;f.state.decide=async()=>reply();
  const unavailable=await track(f.entry.controller.continue({task_session_id:newId,continuation_id:"later-method-without-grant",model_call_limit:8,tool_call_limit:8,signal:cancellation.signal}));expect(unavailable.status).toBe("yielded");expect(physical).toBe(beforeNoGrant);
  const newRequests:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];await f.entry.journal.visit(newId,event=>{if(event.payload.type==="model.request")newRequests.push(event);});
  expect(newRequests).toHaveLength(1);const requestPayload=newRequests[0]!.payload;if(requestPayload.type!=="model.request")throw Error("Missing new task model context");
  expect(requestPayload.applied_resources.some(page=>page.ref.kind==="skill")).toBe(false);expect(requestPayload.resource_context_issues).toContain("skill:default_capability_unavailable:actual task grants or exact dependencies are unavailable");
  const metadata=await f.metadata.get(newId);expect(metadata).toBeDefined();await f.metadata.save(taskSessionSchema.parse({...metadata!,revision:metadata!.revision+1,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[{...ref,kind:"skill"}]}}}),metadata!.revision);
  const refused=await track(f.entry.controller.continue({task_session_id:newId,continuation_id:"explicit-method-without-grant",model_call_limit:8,tool_call_limit:8,signal:cancellation.signal}));expect(refused).toMatchObject({status:"blocked",reason:expect.stringContaining("creation_resource_skill_unavailable")});expect(physical).toBe(beforeNoGrant);
  const afterRefusal:unknown[]=[];await f.entry.journal.visit(newId,event=>{if(event.payload.type==="model.request")afterRefusal.push(event);});expect(afterRefusal).toHaveLength(1);
  await f.entry.controller.cancel({task_session_id:newId,operation_id:"cancel_explicit_unavailable_method"});

 }catch(error){cancellation.abort();await Promise.allSettled([...originals]);const retained=resolve(`.superpowers/sdd/2026-09-07-creation-resource-integration/effect-skill/fix1/failed-protected-research-${mode}-${Date.now()}`);await cp(f.root,retained,{recursive:true,errorOnExist:true});console.info("protected-research-failed-evidence",retained);throw error;}finally{clearTimeout(deadline);cancellation.abort();await Promise.allSettled([...originals]);await f.close();}
},120000);

async function realProjectWorkspaceFixture() {
  const { MessageChannel } = await import("node:worker_threads");
  const { mkdir, realpath, writeFile } = await import("node:fs/promises");
  const { FsProjectRepository, FileWorkspaceOperationStore, TaskResourceStore } = await import("@onepix/persistence");
  const { ProjectFileService } = await import("../../src/main/project-file-service.js");
  const { ProjectPreviewProtocol } = await import("../../src/main/project-preview-protocol.js");
  const { WorkspaceAuthority } = await import("../../src/main/workspace-authority.js");
  const { WorkspaceHost } = await import("../../src/main/workspace-host.js");
  const { WorkspaceBridgeHost } = await import("../../src/main/workspace-bridge-host.js");
  const { WorkspaceBridgeClient } = await import("../../src/utility/agent/workspace-client.js");
  const { NativeWorkspaceClient } = await import("../../src/native-fs-guard/workspace-client.js");
  const { NativeFsGuardResolver } = await import("../../src/native-fs-guard/resolver.js");
  const { nativeFsGuardTarget } = await import("../../src/native-fs-guard/startup.js");
  const { createHostWorkspaceCommandDefinitions } = await import("@onepix/agent-execution");
  const projectId = `project_${"a".repeat(26)}`, secondProjectId = `project_${"c".repeat(26)}`;
  const f = await localFixture({ policy: defaultCreationLocalToolPolicy, project_id: projectId });
  const client = new WorkspaceBridgeClient(); let bridge: InstanceType<typeof WorkspaceBridgeHost> | undefined;
  try {
    const root = await realpath(f.root), projectRoot = join(root, "project"), secondRoot = join(root, "second"), globalRoot = join(root, "global"), tasksRoot = join(root, "tasks"), leaseRoot = join(root, "leases");
    for (const directory of [projectRoot, secondRoot, globalRoot, leaseRoot]) await mkdir(directory);
    await mkdir(join(projectRoot, "materials"));
    await writeFile(join(projectRoot, "materials/brief.txt"), "Project material");
    const binary = Buffer.alloc(512); Buffer.from("RIFF\u0010\u0000\u0000\u0000WAVEfmt ", "binary").copy(binary); binary[300] = 255;
    await writeFile(join(projectRoot, "materials/voice.wav"), binary);
    for (const directory of [globalRoot, secondRoot]) await writeFile(join(directory, "sentinel.txt"), "untouched");
    const projects = new FsProjectRepository(join(root, "projects"));
    for (const [project_id, root_path, display_name] of [[projectId, projectRoot, "Original project"], [secondProjectId, secondRoot, "Other project"]] as const) {
      await projects.create({ schema_version: 1, project_id, root_path, display_name, created_at: f.clock.now().toISOString(), updated_at: f.clock.now().toISOString() });
    }
    const resources = new TaskResourceStore(tasksRoot);
    const files = new ProjectFileService({ globalWorkspaceRoot: globalRoot, projects, resources,
      previewProtocol: new ProjectPreviewProtocol({ globalWorkspaceRoot: globalRoot, projects }),
      agentDocuments: { ingest: async () => { throw Error("unexpected document import"); }, deleteIfOwned: async () => false }, shell: { openPath: async () => "" } });
    const authority = new WorkspaceAuthority({ root, tasksRoot, files, now: () => f.clock.now().getTime() });
    const target = nativeFsGuardTarget(process.platform, process.arch);
    const native = new NativeWorkspaceClient({ leaseRoot, resolver: new NativeFsGuardResolver({ platform: process.platform, target, executionMode: "development", resourcesRoot: resolve(".cache/native-fs-guard", target) }) });
    const host = new WorkspaceHost({ files, resources, native, evidence: new FileWorkspaceOperationStore(root), authenticate: (request, phase, signal) => authority.authenticate(request, phase, signal), now: () => f.clock.now().getTime() });
    bridge = new WorkspaceBridgeHost({ execute: (request, signal) => host.execute(request, signal), lookup: (request, signal) => host.lookup(request, signal), describe: id => authority.describe(id), skillGrant:id=>authority.skillGrant(id) }, "generation_project_assets");
    const channel = new MessageChannel(); bridge.attach(channel.port1); client.attach("generation_project_assets", channel.port2);
    const owner = await client.describe(f.id, new AbortController().signal) as { root_id: string; task_id: string; output_prefix: string };
    const results: unknown[] = [];
    f.state.commands = [...createHostWorkspaceCommandDefinitions({
      async execute(input, context) {
        const owned = await f.state.binding!.resolve(context, "execute"); await owned.revalidate();
        const result = await client.execute({ session_id: owned.task_session_id, action_id: owned.action.event_id, command: input }, context.signal);
        results.push(result); return result;
      },
      async lookup(input, context) { const owned = await f.state.binding!.resolve(context, "lookup"); return client.lookup({ session_id: owned.task_session_id, action_id: owned.action.event_id, command: input }, context.signal); },
    })];
    return { ...f, owner, results, files, resources, authority, binary, projectRoot, globalRoot, secondRoot,
      async runActions(actions: Array<() => Record<string, unknown>>, continuation: string) {
        let step = 0;
        f.state.decide = async () => { const next = actions[step++]?.(); return next ? command(`workspace.${String(next.operation)}`, { schema_version: 1, root_id: owner.root_id, ...next } as import("@onepix/agent-contracts").JsonValue) : reply(); };
        await f.run(continuation);
        expect(results).toHaveLength(actions.length);
      },
      async assertIsolation() {
        for (const directory of [globalRoot, secondRoot]) { expect(await readdir(directory)).toEqual(["sentinel.txt"]); expect(await readFile(join(directory, "sentinel.txt"), "utf8")).toBe("untouched"); }
        expect(await readFile(join(projectRoot, "materials/brief.txt"), "utf8")).toBe("Project material");
        expect(await readFile(join(projectRoot, "materials/voice.wav"))).toEqual(binary);
      },
      async close() { client.dispose(); bridge?.dispose(); await f.close(); },
    };
  } catch (error) { client.dispose(); bridge?.dispose(); await f.close(); throw error; }
}

it("executes real project creator discovery and directory digest copy trash restore", async () => {
  const f = await realProjectWorkspaceFixture();
  try {
    const destination = `${f.owner.output_prefix}/working-materials`;
    const digest = () => (f.results[2] as { sha256: string }).sha256;
    await f.runActions([
      () => ({ operation: "list", path: "", cursor: null }),
      () => ({ operation: "read", path: "materials/brief.txt", offset: 0, length: 100 }),
      () => ({ operation: "stat", path: "materials" }),
      () => ({ operation: "copy", path: "materials", destination, source_kind: "directory", expected_sha256: digest() }),
      () => ({ operation: "trash", path: destination, source_kind: "directory", expected_sha256: digest() }),
      () => ({ operation: "restore", path: destination, source_kind: "directory", expected_sha256: digest(), trash_operation_id: (f.results[4] as { trash_operation_id: string }).trash_operation_id }),
    ], "project-directory-materials");
    expect(f.results[0]).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ label: "materials", kind: "directory" })]) });
    expect(f.results[1]).toMatchObject({ text: "Project material" });
    expect(f.results[2]).toMatchObject({ sha256: expect.stringMatching(/^[a-f0-9]{64}$/u), byte_count: f.binary.length + Buffer.byteLength("Project material") });
    for (const result of f.results.slice(3)) expect(result).toMatchObject({ status: "committed" });
    expect(await readFile(join(f.projectRoot, destination, "brief.txt"), "utf8")).toBe("Project material");
    expect(await readFile(join(f.projectRoot, destination, "voice.wav"))).toEqual(f.binary);
    await f.assertIsolation();
  } finally { await f.close(); }
}, 60000);

it("executes real project creator binary import and owned export", async () => {
  const f = await realProjectWorkspaceFixture();
  try {
    const destination = `${f.owner.output_prefix}/voice.wav`;
    await f.runActions([
      () => ({ operation: "stat", path: "materials/voice.wav" }),
      () => ({ operation: "import", path: "materials/voice.wav", expected_sha256: (f.results[0] as { sha256: string }).sha256 }),
      () => ({ operation: "export", path: destination, resource: (f.results[1] as { resource: unknown }).resource }),
    ], "project-binary-material");
    const digest = createHash("sha256").update(f.binary).digest("hex");
    expect(f.results[1]).toMatchObject({ status: "committed", sha256: digest, resource: { task_id: f.owner.task_id, digest } });
    expect(f.results[2]).toMatchObject({ status: "committed", sha256: digest, byte_count: f.binary.length });
    expect(await readFile(join(f.projectRoot, destination))).toEqual(f.binary);
    await f.assertIsolation();
  } finally { await f.close(); }
}, 60000);


it("does not repair missing or substituted project workspace during commit or lookup admission", async () => {
  const { rename, writeFile } = await import("node:fs/promises");
  const f = await realProjectWorkspaceFixture();
  const path = join(f.root, "tasks", f.owner.task_id, "workspace.json");
  try {
    const bytes = await readFile(path);
    const request = { session_id: f.id, action_id: "unissued_action", command: { schema_version: 1, root_id: f.owner.root_id, operation: "stat", path: "materials" } };
    await expect(f.authority.authenticate(request, "commit", new AbortController().signal)).rejects.toThrow("workspace_action_mismatch");
    await rename(path, `${path}.saved`);
    for (const phase of ["commit", "lookup"] as const) await expect(f.authority.authenticate(request, phase, new AbortController().signal)).rejects.toThrow("workspace_task_missing");
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
    const substituted = JSON.stringify({ ...JSON.parse(bytes.toString()), project_id: `project_${"c".repeat(26)}` });
    await writeFile(path, substituted);
    for (const phase of ["commit", "lookup"] as const) await expect(f.authority.authenticate(request, phase, new AbortController().signal)).rejects.toThrow("workspace_task_mismatch");
    expect(await readFile(path, "utf8")).toBe(substituted);
    await f.assertIsolation();
  } finally { await f.close(); }
});

it("runs original authorized research through the real creator without local-tool wall-clock expiry or extra review",async()=>{
 const f=await localFixture({research:true});
 try{
  const {createCreatorResearchCommands}=await import("../../src/utility/task-session/creation-research-commands.js");let calls=0,turns=0;
  f.state.commands=createCreatorResearchCommands({validateInput:(...args)=>f.state.binding!.validateInput(...args),resolve:async(...args)=>f.state.binding!.resolve(...args),skillGrants:async(...args)=>f.state.binding!.skillGrants(...args)},{creator:async(request,phase)=>{expect(request.task_session_id).toBe(f.id);expect(request.command.id).toBe("browser.open");expect(phase).toBe("dispatch");calls++;return {status:"succeeded",output:{text:"Original source evidence",source_url:"https://example.com/"}};}}) as typeof f.state.commands;
  f.state.decide=async()=>{turns++;if(turns===1){f.clock.now=()=>new Date("2026-09-09T04:06:00Z");return {schema_version:1,type:"command",assistant_message:"Research",tool:{id:"browser.open",version:"1.0.0"},input:{schema_version:1,url:"https://example.com/"}};}return {schema_version:1,type:"reply",assistant_message:"Used source evidence",rolling_summary:"Researched"};};
  expect((await f.run()).status).toBe("yielded");expect(calls).toBe(1);expect(f.turns.at(-1)?.tools.some(tool=>tool.tool.id==="browser.open")).toBe(true);
 }finally{await f.close();}
});


it("restores research receipts with the original creator model and resource proof after defaults change",async()=>{
 const originalPage=sourcePage("Original source preference","memory"),originalProof=creationAppliedResourceProof(originalPage);
 const f=await localFixture({research:true,resources:[originalProof]});try{
  const {CreatorResearchAuthority,researchDigest}=await import("../../src/main/creator-research-authority.js"),{CreatorResearchHost}=await import("../../src/main/creator-research-host.js"),{FileCreationResearchStore}=await import("@onepix/persistence"),{createCreatorResearchCommands}=await import("../../src/utility/task-session/creation-research-commands.js");
  let currentPage=originalPage;f.entry.dependencies.resources={resolve:async()=>({pages:[currentPage],diagnostics:[]})};
  const authority=new CreatorResearchAuthority(f.root),store=new FileCreationResearchStore(f.root,f.clock);let performed=0;const frames:Awaited<ReturnType<typeof authority.resolve>>[]=[],requests:unknown[]=[];
  const options={authority,store,clock:f.clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async(context:import("../../src/main/creator-research-host.js").CreatorResearchBrowserContext)=>{performed++;context.markDispatched();throw Error("effect reply lost");}}};let main=new CreatorResearchHost(options);
  f.state.commands=createCreatorResearchCommands({validateInput:(...args)=>f.state.binding!.validateInput(...args),resolve:async(...args)=>f.state.binding!.resolve(...args),skillGrants:async(...args)=>f.state.binding!.skillGrants(...args)},{creator:async(request,phase,signal)=>{requests.push(request);frames.push(await authority.resolve(request,phase==="lookup"?"lookup":"dispatch"));return phase==="lookup"?await main.lookup(request)??null:main.execute(request,signal);}}) as typeof f.state.commands;
  f.state.decide=async turn=>turn.observations.length?reply():command("browser.open",{schema_version:1,url:"https://example.com/"});
  expect((await f.run("research-restart")).status).toBe("unknown");expect(performed).toBe(1);
  expect(requests[0]).toMatchObject({input:{schema_version:1,url:"https://example.com/"}});
  expect(Object.keys((requests[0] as {input:Record<string,unknown>}).input).sort()).toEqual(["schema_version","url"]);
  await expect(authority.resolve({...requests[0] as object,input:{schema_version:1,url:"https://example.org/"}},"lookup")).rejects.toThrow("research_command_mismatch");
  const frame=frames[0]!,original=(await f.entry.initializations.get(f.id))!,pin=(await new FileCreationModelPinStore({root:f.root,modelSchema:creationModelIdentitySchema}).get({task_session_id:f.id,continuation_id:"research-restart",original_owner_digest:original.identity_digest}))!;
  expect(frame.resource_digest).toBe(researchDigest([originalProof]));expect(frame.model_digest).toBe(pin.model.model_digest);
  // Simulates a late durable owner receipt, not a new page dispatch.
  await store.finish(frame.grant_id,frame.operation_id,{status:"succeeded",output:{text:"Original completed observation"}});
  f.model.changeModel();currentPage={...sourcePage("Replacement current preference","memory"),ref:{...originalPage.ref,revision:1,digest:"c".repeat(64)}};
  f.clock.now=()=>new Date("2026-09-09T04:06:00Z");main=new CreatorResearchHost({...options,authority:new CreatorResearchAuthority(f.root),store:new FileCreationResearchStore(f.root,f.clock)});f.entry.controller.dependencies.runners=f.open();
  expect((await f.entry.controller.continue({task_session_id:f.id,continuation_id:"research-restart",model_call_limit:8,tool_call_limit:8,signal:new AbortController().signal})).status).toBe("yielded");
  expect(performed).toBe(1);expect(frames.at(-1)).toEqual(frame);expect(requests.at(-1)).toEqual(requests[0]);expect(f.model.state.retains).toBe(1);expect(f.model.state.restored).toHaveLength(1);expect(f.model.state.restored[0]).toMatchObject({snapshot:pin.model.provider_snapshot});
  expect((await store.get(frame.grant_id))!.grant.resource_digest).toBe(researchDigest([originalProof]));expect(f.turns.at(-1)?.observations[0]?.output).toEqual({text:"Original completed observation"});
 }finally{await f.close();}
});

import { resolveSkillTrialCaseInput, assertSkillTrialCaseInput } from "../../src/utility/resources/skill-trial-bindings.js";
it("binds controlled cases with registered defaults while preserving exact raw inputs", () => {
 const registry=new AgentCommandRegistry([{id:"web.search",version:"1.0.0",description:"fixture search",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({schema_version:z.literal(1),query:z.string(),limit:z.number().default(5)}).strict(),outputSchema:z.json(),execute:async()=>null}]);
 const validate=(command:{id:string;version:"1.0.0"},input:unknown)=>registry.validateInput(command,input);
 const input={schema_version:1 as const,literals:{schema_version:1,query:"declared case"},references:[]};
 const prepared=resolveSkillTrialCaseInput({id:"case-one",kind:"research",action:"web.search",min_sources:1,controlled_input:input},undefined,validate);
 expect(prepared.input).toEqual({schema_version:1,query:"declared case"});
 expect(prepared.normalized_input).toEqual({schema_version:1,query:"declared case",limit:5});
 expect(prepared.raw_input_digest).not.toBe(prepared.input_digest);
 expect(()=>assertSkillTrialCaseInput(prepared,{schema_version:1,query:"declared case"},validate)).not.toThrow();
 expect(()=>assertSkillTrialCaseInput(prepared,{schema_version:1,query:"unrelated successful search"},validate)).toThrow("skill_trial_case_input_mismatch");
 expect(()=>resolveSkillTrialCaseInput({...input,id:"bad",kind:"workspace",operation:"write",path:"note.txt",readback:false,controlled_input:{...input,literals:{root_id:"evil"},references:[{field:"root_id",source:"workspace_root"}]}},{root_id:"root_global",scratch:"onepix-output/task_original/skill-trials/trial_original"},validate)).toThrow();
});


it("shows four original creator resource commits through current typed Settings projections", async () => {
  const { installCleanupNativeEvidence, runCleanupOwnerOperation } = await import("../../../../tests/support/configuration-cleanup-native-evidence.js");
  const evidence = await installCleanupNativeEvidence("creator-four-kind-current-settings");
  let fixture: Awaited<ReturnType<typeof localFixture>> | undefined;
  await runCleanupOwnerOperation(evidence, async signal => {
    const kinds = ["memory", "knowledge", "skill", "style"] as const;
    const policy = {
      schema_version: 1 as const,
      resource_mutations: kinds.map(kind => ({ id: `resources.${kind}.mutate` as const, version: "1.0.0" as const })),
      max_tool_calls: 12,
      max_time_ms: 300_000,
    };
    const f = fixture = await localFixture({ root: join(evidence.path, "owner"), parentCalls: 13, policy });
    const { mkdir, realpath, writeFile } = await import("node:fs/promises");
    const { createCreatorResourceCommands } = await import("../../src/utility/resources/creator-commands.js");
    const { createDesktopCreationResourceSources } = await import("../../src/utility/resources/sources.js");
    const { desktopCreationResourcePolicyKeys } = await import("../../src/utility/resources/creation-access.js");
    const { executeSettingsResource } = await import("../../src/utility/resources/settings-service.js");
    const { FsArtifactStore, FsProjectRepository, TaskResourceStore } = await import("@onepix/persistence");
    const { FfmpegRuntimeResolver } = await import("@onepix/media/node");
    const { source } = await import("../../../../packages/resources/test/style-profile-fixture.js");
    const tasksRoot = join(f.root, "tasks"), planes = join(f.root, "planes");
    await mkdir(planes, { recursive: true });
    const sources = await createDesktopCreationResourceSources({ root: f.root, resourcesRoot: resolve("resources"), policyKeys: desktopCreationResourcePolicyKeys });
    const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: resolve(".") });
    let renderCalls = 0;
    f.entry.controller.dependencies.runners = new factory.DesktopCreationRunnerFactory({
      entry: f.entry,
      runtime: f.model.runtime,
      skills: { resolve: () => f.state.skill },
      catalogChanges: async (scope, after) => unwrapResource(await sources.catalog.changes({ actor: "agent", task_scope: scope, allow_global: true }, { scope, after_revision: after, limit: 64 })),
      commands: async (_state, binding) => createCreatorResourceCommands({
        binding, sources, entry: f.entry, agentRuntime: f.model.runtime,
        root: f.root, tasksRoot, resourcesRoot: resolve("resources"), managedPlaneRoot: await realpath(planes),
        utilityRoot: f.root, runtime, clock: f.clock,
        artifacts: new FsArtifactStore(tasksRoot, f.clock), resources: new TaskResourceStore(tasksRoot),
        projects: new FsProjectRepository(join(f.root, "projects")), publicationSignal: signal,
        ids: { nextTaskId: () => { throw Error("No candidate media task"); }, nextRenderRequestId: () => { throw Error("No candidate render"); }, nextCorrelationId: () => { throw Error("No candidate correlation"); } },
        bridge: { render: async () => { renderCalls++; throw Error("No candidate media effect"); } },
      }),
      verifyArtifact: async () => { throw Error("No candidate artifact verification"); },
    });
    const fields = { name: "Creator visible candidate", summary: "Original creator commit", applicability: { stages: [], tags: [], languages: [], condition: "" } };
    const bodies = {
      memory: { schema_version: 1, preference_key: "cleanup.concise", content: "Keep source facts concise", basis: "inferred", evidence: [{ kind: "inference", rationale: "Original controlled creative draft" }], merged_sources: [] },
      knowledge: { schema_version: 1, subtype: "collection", description: "Original creator research collection" },
      skill: { schema_version: 1, manifest: { schema_version: 2, id: "cleanup.creator.skill", version: "1.0.0", description: "Keep source facts concise", capabilities: ["script.edit"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 2, max_retries: 0, completion_artifact_kinds: ["script"] } }, markdown: "---\nname: cleanup.creator.skill\ndescription: Keep source facts concise\n---\nPreserve exact source facts.", files: [], resource_dependencies: [], examples: [{ id: "facts", input: "Shorten one sentence", criteria: [{ id: "preserve", instruction: "Preserve the source facts" }] }] },
      style: source().body,
    };
    const identities = kinds.map(kind => ({ kind, id: `cleanup.creator.${kind}`, scope: { kind: "global" as const } }));
    f.state.decide = async turn => {
      const index = turn.observations.length;
      if (index === 12) return reply();
      const kindIndex = Math.floor(index / 3), kind = kinds[kindIndex]!, identity = identities[kindIndex]!;
      if (index % 3 === 0) return command(`resources.${kind}.mutate`, JSON.parse(JSON.stringify({ schema_version: 1, action: "create", identity, fields, body: bodies[kind], reason: "Save this original creator candidate" })));
      if (index % 3 === 1) return command("resources.get", { identity });
      const output = z.object({ status: z.literal("ok"), value: z.object({ receipt: z.object({ resource_ref: z.unknown() }) }) }).parse(turn.observations[kindIndex * 3]!.output);
      return command("resources.read", { ref: output.value.receipt.resource_ref as import("@onepix/agent-contracts").JsonValue, offset: 0, limit: 65_536 });
    };
    const result = await f.run("four-kind-original-candidates", 12, 13, signal);
    expect(result.status, JSON.stringify(result)).toBe("yielded");
    expect(f.turns).toHaveLength(13);
    const observations = f.turns.at(-1)!.observations;
    expect(observations).toHaveLength(12);
    expect(observations.every(item => item.status === "succeeded")).toBe(true);
    const memory = new MemoryResourceOwner({ ...sources.ownerDependencies.memory, publications: sources.repositories.memory, evidence: { resolve: async () => undefined } });
    const context = { actor: "user" as const, task_scope: { kind: "global" as const }, allow_global: true, operation_id: "resource_operation_settings_projection_read", timestamp: f.clock.now().toISOString() };
    const settings = [];
    for (const [index, kind] of kinds.entries()) {
      signal.throwIfAborted();
      const receipt = z.object({ status: z.literal("ok"), value: z.object({ receipt: z.object({ resource_ref: z.unknown() }) }) }).parse(observations[index * 3]!.output).value.receipt;
      const get = await executeSettingsResource({ host: sources, memory, context, action: { kind: "get", identity: identities[index]! }, check: async () => signal.throwIfAborted() });
      if (get.kind !== "get" || !get.descriptor) throw Error("Original creator Settings descriptor missing");
      expect(get.descriptor.ref).toEqual(receipt.resource_ref);
      expect(get.descriptor.origin).toBe("agent");
      const list = await executeSettingsResource({ host: sources, memory, context, action: { kind: "list", resource_kind: kind, query: fields.name, lifecycle: "live" }, check: async () => signal.throwIfAborted() });
      if (list.kind !== "list") throw Error("Settings list unavailable");
      expect(list.page.items).toEqual(expect.arrayContaining([expect.objectContaining({ ref: receipt.resource_ref, origin: "agent" })]));
      const read = await executeSettingsResource({ host: sources, memory, context, action: { kind: "read", page: { ref: get.descriptor.ref, offset: 0, limit: 65_536 } }, check: async () => signal.throwIfAborted() });
      if (read.kind !== "read") throw Error("Settings source read unavailable");
      expect(JSON.parse(read.page.text)).toEqual(bodies[kind]);
      settings.push({ kind, receipt, get, list, read });
    }
    const events: import("@onepix/agent-contracts").CreationJournalEventV1[] = [];
    await f.entry.journal.visit(f.id, event => events.push(event));
    expect(events.filter(event => event.payload.type === "action.intent")).toHaveLength(12);
    expect(renderCalls).toBe(0);
    expect(f.model.state.generates).toBe(0);
    await writeFile(join(evidence.path, "creator-settings-proof.json"), JSON.stringify({ task_session_id: f.id, original_policy: policy, parent_calls: 13, continuation: { model_calls: 13, tool_calls: 12 }, settings, events }, null, 2) + "\n");
  }, { deadline_ms: 180_000, shutdown: async () => {
    if (fixture) await fixture.entry.controller.cancel({ task_session_id: fixture.id, operation_id: "fixture_original_shutdown" });
    await evidence.record({ event: "producer_quiescence", controller: 0, root: evidence.path });
  } });
}, 240_000);

it.each(["initialization","intent","explicit-without-intent"] as const)("projects repair human authority through actual %s action binding",async scenario=>{
 const source=scenario==="intent"?"intent":"initialization";
 const quality=await import("../../src/utility/task-session/creation-quality-commands.js");
 const {portableJsonSchemaFromZod}=await import("@onepix/agent-contracts");
 expect(()=>portableJsonSchemaFromZod(quality.creationQualityRepairInputSchema)).not.toThrow();
 const f=await localFixture({policy:defaultCreationLocalToolPolicy});try{
  let expectedIntent:string|undefined;
  if(source==="intent"){
   const {creationIntentGrantSchema}=await import("@onepix/agent-contracts"),{FileCreationIntentStore}=await import("@onepix/persistence");
   const {intentDigest,intentNotice}=await import("../../src/utility/task-session/creation-intent.js");
   const original=(await f.entry.initializations.get(f.id))!,{schema_version:_schema,identity_digest:_digest,created_at:_at,...base}=original;
   const metadata=(await f.metadata.get(f.id))!,composition={schema_version:2 as const,source_selections:{knowledge:[],skills:[]}};
   await f.metadata.save({...metadata,revision:metadata.revision+1,agent_composition:composition},metadata.revision);
   expectedIntent="genuine_repair_intent";
   const input={...base,operation_id:expectedIntent,request_digest:intentDigest("request"),user_event_id:expectedIntent,initial_message:"Repair the caption",original_metadata:metadata,agent_composition:composition,original_owner:{source:"initialization" as const,operation_id:original.operation_id,identity_digest:original.identity_digest},creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["creation.compose"],budget:{max_calls:1,cost_policy:{kind:"unknown_allowed"}}}};
   const grant=await new FileCreationIntentStore(f.root).save(creationIntentGrantSchema.parse({...input,schema_version:1,created_at:f.clock.now().toISOString(),identity_digest:intentDigest(input)}));
   await f.entry.controller.send({task_session_id:f.id,event_id:grant.user_event_id,text:grant.initial_message!});
   await f.entry.controller.recordIntent({task_session_id:f.id,operation_id:"activate_repair_intent",text:intentNotice(grant)});
  }
  const input={schema_version:1,report_id:"report",finding_id:"finding",target:{kind:"cue",id:"caption:shot_1"},mode:scenario!=="initialization"?"explicit":"automatic",change:{schema_version:1,kind:"text",text:"Correct"}};
  let executed=0,failure:unknown;
  f.state.commands=[{id:"creation.quality.repair",version:"1.0.0",description:"Bound local repair",sideEffect:"local-write",approval:"conditional",idempotency:"keyed",inputSchema:quality.creationQualityRepairInputSchema,outputSchema:z.json(),lookup:async()=>undefined,reconcile:async()=>({status:"unknown",output:{reason:"fixture_no_effect"}}),execute:async(raw,context)=>{try{
   const resolved=await quality.resolveCreationRepairExecution(f.state.binding!,context,raw);
   expect(resolved.owned.source).toBe(source);expect(resolved.explicit_authorization_id).toBe(expectedIntent);
   expect(quality.creationQualityRepairInputSchema.safeParse({...input,explicit_authorization_id:"forged"}).success).toBe(false);
   if(source==="initialization")await expect(quality.resolveCreationRepairExecution(f.state.binding!,context,{...input,mode:"explicit"})).rejects.toThrow();
   await resolved.owned.revalidate();executed++;return {ok:true};
  }catch(error){failure=error;throw error;}}}];
  f.state.decide=async turn=>turn.observations.length?reply():command("creation.quality.repair",input);
  const result=await f.run("quality-binding");if(!executed)console.info("quality-binding-original",JSON.stringify({source,result,turns:f.turns.map(turn=>({observations:turn.observations}))}));if(scenario==="explicit-without-intent"){expect(failure).toBeInstanceOf(Error);expect((failure as Error).message).toBe("repair_explicit_intent_required");expect(executed).toBe(0);}else{expect(failure).toBeUndefined();expect(executed).toBe(1);}
 }finally{await f.close();}
});
