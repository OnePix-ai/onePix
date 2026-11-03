import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { defaultCreationLocalToolPolicy, type CreationTurnV2, type CreationDecisionV2,type CreationJournalEventV2 } from "@onepix/agent-contracts";
import { unwrapResource } from "@onepix/application";
import { videoCreationDocumentSchema, taskSessionSchema } from "@onepix/domain";
import { FileTaskSessionStore, FsArtifactStore, FsProjectRepository, TaskResourceStore } from "@onepix/persistence";
import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { DesktopCreationRunnerFactory } from "../../src/utility/task-session/creation-runner-factory.js";
import { createDesktopCreationResourceAccess } from "../../src/utility/resources/creation-access.js";
import { createCreatorResourceCommands } from "../../src/utility/resources/creator-commands.js";
import {ResourceLoopJournal} from "./resource-loop-journal.js";
import {catalogFixture} from "../../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import { creationModelFixture } from "./creation-model-fixture.js";

export async function resourceLoopFixture(mode:"direct"|"interactive"|"plan_review"="interactive",options:{automaticContext?:boolean}={}) {
 const root=await mkdtemp(join(tmpdir(),"onepix-resource-loop-")),clock={now:()=>new Date("2026-10-23T00:00:00Z")};
 const id=`task_session_${"r".repeat(26)}`,project=`project_${"p".repeat(26)}`,scope={kind:"project" as const,project_id:project};
 const metadata=new FileTaskSessionStore(root),tasksRoot=join(root,"tasks"),planes=join(root,"planes");await mkdir(planes,{recursive:true});
 const artifacts=new FsArtifactStore(tasksRoot,clock),resources=new TaskResourceStore(tasksRoot);
 const entry=new DesktopCreationEntry({root,clock,metadata,artifacts,workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},kernel:{cancel:async()=>{},startWithAcceptance(){throw Error("Resource maintenance cannot generate paid video");}},snapshots:{retainForTasks:async()=>{throw Error("Resource maintenance cannot pin a provider");}}});
 const document=videoCreationDocumentSchema.parse({schema_version:2,work_kind:"video",id:"two-characters-one-scene",revision:0,brief:{title:"Two characters, one scene",objective:"Alice and Bob meet at a cafe in three shots",language:"zh-CN",output:{schema_version:1,width:64,height:64,fps:{numerator:30,denominator:1},duration_frames:90,duration_tolerance_frames:0}},shots:[1,2,3].map(index=>({id:`shot_${index}`,intent:index===1?"Alice enters the cafe":index===2?"Bob greets Alice":"Both leave the cafe",duration_frames:30,candidates:[],locked:{visual:false,duration:false,caption:false}})),artifacts:[],timeline:{clips:[]},audio_tracks:[],resource_bindings:[]});
 await entry.controller.create({operation_id:"resource-loop-original",task_session_id:id,kind:"agent",display_title:document.brief.title,output_policy:"project",scope:"project",project_id:project,document,execution_policy:mode==="plan_review"?{schema_version:1,mode,approved_plan_revision:null}:mode==="direct"?{schema_version:1,mode,submitted_input_revision:0}:{schema_version:1,mode},resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:null,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},local_tool_policy:defaultCreationLocalToolPolicy});
 await metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:id,kind:"agent",phase:"conversing",revision:0,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),display_title:document.brief.title,output_policy:"project",project_id:project,agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},agent_session_ids:[],run_task_ids:[]}),null);
 const access=createDesktopCreationResourceAccess({root,resourcesRoot:resolve("resources"),metadata,sessions:entry.sessions,now:()=>clock.now().toISOString()}),sources=await access.initialize();// CRUD keeps the real host/owners; discovery and auto-application have separate tests.
 const automaticContext=options.automaticContext!==false;
 if(!automaticContext){const events:CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>events.push(event));const journal=new ResourceLoopJournal(root,events);Object.assign(entry.journal,{readHead:journal.readHead.bind(journal),visit:journal.visit.bind(journal),page:journal.page.bind(journal),append:journal.append.bind(journal)});}
 entry.dependencies.resources=automaticContext?access:{resolve:async()=>({pages:[],diagnostics:[]})};
 const skill=await loadCurrentScriptToVideoSkill(),turns:CreationTurnV2[]=[];
 const state:{decide:(turn:CreationTurnV2)=>Promise<CreationDecisionV2>}={decide:async()=>({schema_version:2,type:"reply",assistant_message:"Ready",rolling_summary:"Ready"})};
 const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async turn=>{turns.push(turn);return state.decide(turn);}});
 const open=()=>new DesktopCreationRunnerFactory({entry,runtime:model.runtime,skills:{resolve:()=>skill},catalogChanges:async(value,after)=>automaticContext?unwrapResource(await sources.catalog.changes({actor:"agent",task_scope:value,allow_global:true},{scope:value,after_revision:after,limit:64})):{...catalogFixture(after,after),scope:value},verifyArtifact:async()=>{throw Error("No media verification in resource maintenance");},commands:async(_current,binding)=>createCreatorResourceCommands({binding,sources,entry,agentRuntime:model.runtime,root,tasksRoot,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),utilityRoot:root,runtime:async()=>{throw Error("No rendering in source save");},clock,artifacts,resources,projects:new FsProjectRepository(join(root,"projects")),publicationSignal:new AbortController().signal,ids:{nextTaskId:()=>{throw Error("No media task");},nextRenderRequestId:()=>{throw Error("No render");},nextCorrelationId:()=>{throw Error("No render correlation");}},bridge:{render:async()=>{throw Error("No render");}}})});
 entry.controller.dependencies.runners=open();let count=0;
 async function message(text:string,decide:typeof state.decide,originalContinuation?:string,limits={model_call_limit:12,tool_call_limit:10}){state.decide=decide;count++;const continuation=originalContinuation??`resource-loop-${count}`;await entry.controller.send({task_session_id:id,event_id:`user-${count}`,text});return entry.controller.continue({task_session_id:id,continuation_id:continuation,...limits,signal:new AbortController().signal});}
 return {root,clock,id,project,scope,metadata,entry,access,sources,turns,model,state,open,message,close:()=>rm(root,{recursive:true,force:true})};
}
