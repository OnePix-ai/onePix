import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {afterEach,expect,it} from "vitest";
import {z} from "zod";
import {CreationRunner,AgentCommandRegistry,type AgentCommandRunContext} from "@onepix/agent-execution";
import {CreationSessionService,CreationOperationService,unwrapResource,buildResolvedStylePlan,applyResolvedStylePlan} from "@onepix/application";
import {FileCreationSessionStore,FileCreationJournalStore,FileTaskSessionStore} from "@onepix/persistence";
import {taskSessionSchema,requireVideoCreationDocument,type CreationDocumentV2,type ResourceRevisionRef} from "@onepix/domain";
import {currentCreationResourceChoices,type CreationDecisionV2,type CreationAppliedResourceV1,type CreationTurnV2} from "@onepix/agent-contracts";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {createDesktopCreationResourceAccess} from "../../src/utility/resources/creation-access.js";
import {rebindCreationStyles} from "../../src/utility/task-session/creation-resources.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});},60_000);
const id=`task_session_${"a".repeat(26)}`,clock={now:()=>new Date("2026-10-22T00:00:00Z")},scope={kind:"global" as const};
const reply=():CreationDecisionV2=>({schema_version:2,type:"reply",assistant_message:"Ready",rolling_summary:"Read exact sources"});
async function setup(selected:boolean,signal:AbortSignal){
 const root=await mkdtemp(join(tmpdir(),"onepix-builtin-flow-"));roots.push(root);
 const metadata=new FileTaskSessionStore(root),store=new FileCreationSessionStore(root),sessions=new CreationSessionService({store,clock}),journal=new FileCreationJournalStore(root);
 const options={root,resourcesRoot:resolve("resources"),metadata,sessions,now:()=>clock.now().toISOString()},access=createDesktopCreationResourceAccess(options),host=await access.initialize(signal);
 const headers=await host.inventory.headers(),knowledge=headers.find(item=>item.metadata.ref.id==="brief.outcome")!,skill=headers.find(item=>item.metadata.ref.id==="script-to-video")!,style=headers.find(item=>item.metadata.ref.kind==="style"&&item.metadata.style_type==="preset"&&item.metadata.ref.id!=="onepix-neutral")!;
 const bindings=[knowledge,skill].map(item=>({ref:item.metadata.ref,dependencies:item.metadata.dependencies}));
 const task=taskSessionSchema.parse({schema_version:1,task_session_id:id,kind:"agent",phase:"draft",revision:0,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),display_title:"Builtin flow",output_policy:"global",agent_session_ids:[],run_task_ids:[],...(selected?{agent_composition:{schema_version:3,source_selections:{knowledge:[knowledge.metadata.ref],skills:[skill.metadata.ref],style:{schema_version:1,preset:style.metadata.ref}}}}:{})});
 await metadata.save(task,null);
 let document={...creationFixture(),resource_bindings:[] as CreationDocumentV2["resource_bindings"]};
 if(selected){const resources=await access.resolve(task,{purpose:"selection",stage:"brief"});document=requireVideoCreationDocument(rebindCreationStyles({...document,resource_bindings:bindings},resources));}
 await sessions.create({task_session_id:id,scope:"global",document,execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
 let writes=0;const captured:{turn:CreationTurnV2;pages:readonly CreationAppliedResourceV1[]}[]=[];
 // Tool accounting is independent from media or command execution authority.
 const operations=new CreationOperationService({store,clock,authorization:{resolve:async task=>task===id?{scope:"global",capabilities:[],input_revision:(await sessions.get(id))!.document.revision,approved_plan_revision:null,max_calls:0,max_tool_calls:8,max_cost_microunits:0}:undefined},port:{id:"local-test-kernel",supports_idempotency_lookup:true,submit:async()=>{throw Error("External generation is outside this focused check");},lookup:async()=>({status:"unknown"})}});
 const open=async(currentAccess=access)=>{
  const state=(await sessions.get(id))!,commands=await currentAccess.commands(state.session);
  const forbidden={id:"workspace.write-text",version:"1.0.0",approval:"conditional" as const,description:"Write",idempotency:"safe" as const,sideEffect:"local-write" as const,inputSchema:z.object({text:z.string()}),outputSchema:z.object({ok:z.boolean()}),execute:async()=>{writes++;return {ok:true};}};
  return (decide:(turn:CreationTurnV2)=>Promise<CreationDecisionV2>)=>new CreationRunner({sessions,operations,journal,clock,registry:new AgentCommandRegistry([...commands,forbidden]),conversationModelDigest:"a".repeat(64),
   decisions:{capabilities:{structured_json:true,native_tool_calls:false,vision:false},decide:async(turn,input)=>{captured.push({turn,pages:input?.applied_resources??[]});return decide(turn);}},
   authorization:{resolve:async()=>({signal:new AbortController().signal,task:{id:`agtask_${compositionDigest(id).slice(0,32)}`,goal:"Create",allowed_commands:commands.map(c=>({id:c.id,version:c.version})),allocated_write_paths:[],depends_on:[],max_retries:0,max_turns:8,required_artifact_kinds:[],skill:{id:"creator",version:"1.0.0"},worker_role:"creator"},autonomy:{allow_safe_local_reads:true,allow_safe_local_writes:false,max_parallel_workers:1},approval:{approval_id:"original",approved_commands:[],bundle_digest:"a".repeat(64),budget:{max_tool_calls:0,max_time_ms:0,max_cost_microunits:0,max_approval_points:0}}} as AgentCommandRunContext)},
   resources:{validateDocument:(current,proposed,signal)=>currentAccess.validateBindings(task,current.document,proposed,signal),resolve:async(current,after)=>{const resolved=await currentAccess.resolve(task,{purpose:"context",stage:current.session.current_stage,original:current.session,boundResources:current.document.resource_bindings,...(current.document.style_selection?{boundStyleSelection:current.document.style_selection}:{})});return {catalog:unwrapResource(await host.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),applied_resources:resolved.pages,diagnostics:resolved.diagnostics};}},
   context:{fits:()=>true},artifacts:{verify:async(_id,ref)=>ref},generation:{prepare:async()=>{throw Error("No external generation");}}});
 };
 const run=async(runner:CreationRunner,continuation:string)=>{signal.throwIfAborted();await runner.message({task_session_id:id,event_id:`message-${continuation}`,text:"Use the available guidance"});return runner.run({task_session_id:id,continuation_id:continuation,model_call_limit:8,tool_call_limit:8,signal});};
 return {root,access,host,options,task,sessions,bindings,knowledge,skill,style,open,run,captured,writes:()=>writes};
}
it("builtin flow: selected resources reach model and deterministic pipeline inputs without granting actions",async()=>{
 const f=await setup(true,AbortSignal.timeout(180_000)),runner=(await f.open())(async()=>reply());expect(await f.run(runner,"selected")).toMatchObject({status:"yielded"});
 const pages=f.captured[0]!.pages;
 for(const item of [f.knowledge,f.skill,f.style])expect(pages.some(page=>page.ref.digest===item.metadata.ref.digest&&page.text.length>0)).toBe(true);
 expect(pages.some(page=>page.ref.id===f.knowledge.metadata.ref.id&&page.source.kind==="knowledge_section")).toBe(true);
 const document=requireVideoCreationDocument((await f.sessions.get(id))!.document),style=document.resource_bindings.find(binding=>binding.ref.kind==="style")!;
 const refs=[style.ref,...(style.dependencies??[])],access={actor:"agent" as const,task_scope:scope,allow_global:true};
 const sources=await Promise.all(refs.map(async ref=>unwrapResource(await f.host.repositories.style.readRevision(access,ref))!));
 const neutral=(await f.host.inventory.headers()).find(item=>item.metadata.ref.id==="onepix-neutral.layout")!.metadata.ref;
 const plan=buildResolvedStylePlan({task_id:"local-style-input",request_digest:compositionDigest(document),scope,root:style.ref,selection:document.style_selection!,sources,neutral,shots:document.shots.map(shot=>({id:shot.id,kind:"image",existing:false,locked:shot.locked.visual}))},compositionDigest);
 const pipeline=applyResolvedStylePlan(document,plan);expect(pipeline.resource_bindings).toEqual(expect.arrayContaining(f.bindings));
 expect(plan.root).toEqual(f.style.metadata.ref);expect(plan.task_slots.layout.ref).toBeTruthy();expect(plan.task_slots.brand.ref).toBeTruthy();expect(plan.sources.some(source=>JSON.stringify(source.body).includes("noto-sans-sc"))).toBe(true);
 expect(pipeline.resource_bindings.find(binding=>binding.ref.kind==="style")?.dependencies?.length).toBeGreaterThan(0);
 const denied=(await f.open())(async turn=>turn.observations.length?reply():{schema_version:2,type:"command",assistant_message:"Try write",tool:{id:"workspace.write-text",version:"1.0.0"},input:{text:"No grant"}});
 expect(await f.run(denied,"denied")).toMatchObject({status:"yielded"});expect(f.writes()).toBe(0);
 expect(f.captured.at(-1)!.turn.observations.at(-1)).toMatchObject({status:"failed",output:{reason:expect.stringContaining("not allowed")}});
 const deniedState=(await f.sessions.get(id))!;expect(deniedState.tool_calls).toHaveLength(1);expect(deniedState.operations).toEqual([]);
 expect(deniedState.parent_allowance).toMatchObject({max_calls:0,max_tool_calls:8,max_cost_microunits:0});
},210_000);
it("builtin flow: autonomous adoption survives restart and later style rebinding",async()=>{
 const signal=AbortSignal.timeout(270_000),f=await setup(false,signal);let step=0;let discovered:ResourceRevisionRef|undefined;
 const runner=(await f.open())(async turn=>{
  if(step++===0){expect(f.captured.at(-1)!.pages.filter(page=>["knowledge","skill"].includes(page.ref.kind))).toEqual([]);return {schema_version:2,type:"command",assistant_message:"Discover",tool:{id:"resources.list",version:"1.0.0"},input:{scope,kinds:["knowledge"],query:f.knowledge.metadata.name,lifecycle:"live",defaults_only:false,limit:16}};}
  if(step===2){expect(turn.observations.at(-1)?.status).toBe("succeeded");const output=turn.observations.at(-1)!.output as {status:"ok";value:import("@onepix/domain").ResourceCatalogPage};discovered=output.value.items.find(item=>item.ref.id===f.knowledge.metadata.ref.id)!.ref;return {schema_version:2,type:"command",assistant_message:"Read discovered source",tool:{id:"resources.read",version:"1.0.0"},input:{ref:discovered,offset:0,limit:32768}};}
  if(step===3)return {schema_version:2,type:"command",assistant_message:"Read method",tool:{id:"resources.skill.read-file",version:"1.0.0"},input:{ref:f.skill.metadata.ref,path:"SKILL.md",offset:0,limit:32768}};
  if(step===4)return {schema_version:2,type:"revise_document",assistant_message:"Adopt",document:{...turn.document,revision:turn.document.revision+1,resource_bindings:f.bindings}};
  return reply();
 });
 expect(await f.run(runner,"adopt")).toMatchObject({status:"yielded"});expect(f.captured.at(-1)!.pages.some(page=>page.ref.digest===f.skill.metadata.ref.digest)).toBe(true);
 expect((await f.sessions.get(id))!.tool_calls).toHaveLength(3);expect((await f.sessions.get(id))!.operations).toEqual([]);
 const adopted=(await f.sessions.get(id))!.document,reopened=createDesktopCreationResourceAccess(f.options);await reopened.initialize(signal);
 expect(await f.run((await f.open(reopened))(async()=>reply()),"restart")).toMatchObject({status:"yielded"});
 expect((await f.sessions.get(id))!.document.resource_bindings).toEqual(adopted.resource_bindings);
 expect(f.captured.at(-1)!.pages.some(page=>page.ref.digest===f.knowledge.metadata.ref.digest&&page.source.kind==="knowledge_section")).toBe(true);
 const selectedTask=taskSessionSchema.parse({...f.task,agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[],style:{schema_version:1,preset:f.style.metadata.ref}}}});
 const ready=await reopened.resolve(selectedTask,{original_metadata:f.task,initializing:true,purpose:"selection",stage:"brief"});
 expect(rebindCreationStyles(adopted,ready).resource_bindings).toEqual(expect.arrayContaining(adopted.resource_bindings));
},300_000);
it("builtin flow: adopted component overrides survive actual entry and controller execution preparation",async()=>{
 const {packagedCreationFixture}=await import("./packaged-creation-fixture.js"),f=await packagedCreationFixture({originalDeadlineMs:210_000});let passed=false;
 try{
  const task_id=`task_${"c".repeat(26)}`;await f.workspace(task_id);
  const headers=await f.sources.inventory.headers(),root=headers.find(item=>item.metadata.ref.id==="onepix-neutral")!.metadata.ref;
  const layout=headers.find(item=>item.metadata.style_type==="layout"&&item.metadata.ref.id!=="onepix-neutral.layout")!.metadata.ref;
  const knowledge=headers.find(item=>item.metadata.ref.id==="brief.outcome")!.metadata.ref;
  const {resolveCreationStylePins}=await import("../../src/utility/task-session/creation-resources.js");
  const pins=await resolveCreationStylePins(f.sources,{actor:"agent",task_scope:scope,allow_global:true},root,{schema_version:1,preset:{...root,kind:"style"},components:{layout:{...layout,kind:"style"}}});
  const document={...creationFixture(),style_selection:pins.styleSelection,resource_bindings:[{ref:knowledge},{ref:root,dependencies:pins.stylePins.filter(pin=>pin.digest!==root.digest)}]};
  await f.entry.sessions.create({task_session_id:id,scope:"global",document,execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
  await f.metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:id,kind:"agent",phase:"draft",revision:0,created_at:f.clock.now().toISOString(),updated_at:f.clock.now().toISOString(),display_title:"Adopted style",output_policy:"global",agent_session_ids:[],run_task_ids:[]}),null);
  await f.entry.start(task_id,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Adopted source rules"}},id);
  const admission=(await f.entry.originalAdmission(task_id))!;
  expect(admission.resource_selection_intent?.style_selection?.components?.layout).toEqual(layout);
  expect(admission.resource_selection_intent?.style_pins).toEqual(expect.arrayContaining([layout]));
  expect((await f.entry.sessions.get(id))!.operations[0]?.resource_versions).toEqual(document.resource_bindings);
  expect(currentCreationResourceChoices(admission.resource_selection_intent).some(choice=>choice.observation.selection?.ref.digest===knowledge.digest)).toBe(true);
  expect(f.stats()).toMatchObject({calls:1,renders:0});passed=true;
 }finally{await f.close(passed);}
},240_000);
