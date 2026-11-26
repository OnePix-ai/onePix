import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {z} from "zod";
import {assetPreparationCapabilityId,buildProductionPlan,canonicalCreationValue,createStandardInput,defaultProductionPhasePolicy,productionPhaseTargets,shortDramaPipelineInputSchema,type ArtifactStore} from "@onepix/application";
import {agentGoalRequestSchema,agentPlanBundleSchema,agentSessionSchema,defaultCreationLocalToolPolicy} from "@onepix/agent-contracts";
import {artifactRecordSchema,artifactRefSchema,pipelineCheckpointSchema,pipelineRequestSchema,resourceRefSchema,storyboardSchema,taskEventRecordSchema,templateBundleRefSchema,videoCreationDocumentSchema,type ArtifactRecord,type PipelineCheckpointV1,type TaskRunV1} from "@onepix/domain";
import {FileAgentSessionStore,FileCreationIntentStore,FilePipelineRunCompositionStore,FileTaskSessionStore} from "@onepix/persistence";
import {DesktopCreationCompositionAuthority} from "../../src/utility/media/creation-composition-authority.js";
import {createProfileFromTemplate,createProviderConfigSnapshot} from "@onepix/provider-adapters";
import {imageGenerationRequestSchema} from "@onepix/model-ports";
import {createShortDramaDefinition,standardContextSchema} from "@onepix/pipelines";
import {DesktopCreationEntry,type DesktopCreationEntryDependencies} from "../../src/utility/task-session/creation-entry.js";
import {CreationTaskSessionService} from "../../src/utility/task-session/creation-service.js";
import {NativeProductionRequestOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/request-owner.js";
import {DesktopCreationPlanEntry,approvedTaskId} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-plan-entry.js";
import {productionFixture} from "../../../../packages/application/test/production-snapshot-fixture.js";
import {productionAuthoringFixture} from "../../../../packages/application/test/production-authoring-fixture.js";

const roots:string[]=[],now="2026-11-08T00:00:00.000Z",clock={now:()=>new Date(now)},signal=()=>new AbortController().signal;
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const legacyAudioSelection={schema_version:3 as const,source_selections:{knowledge:[],skills:[]}};
const legacyAudioAuthorization={schema_version:1 as const,execution_policy:{mode:"plan_review" as const},capabilities:["creation.compose" as const],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed" as const}}};
afterEach(async()=>{vi.restoreAllMocks();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});

const speechSelection={profile_id:"provider_profile_01jv0000000000000000000000",provider_id:"volcengine-ark",model_id:"speech-original"};
const speechAdapter={id:"ark-speech",version:"1.0.0"};
function speechProfile(){return{profile_id:speechSelection.profile_id,provider_id:speechSelection.provider_id,adapter:speechAdapter,alias:"Speech",display_name:"Speech",enabled:true,config:{},credential_kind:"bearer" as const,credential_ref:"credential_01jv0000000000000000000000",endpoint:{kind:"https" as const,origin:"https://speech.example",proxy:null},limits:{concurrency:1,connect_timeout_ms:100,first_byte_timeout_ms:100,idle_timeout_ms:100,max_attempts:1,retry_base_delay_ms:1,retry_max_delay_ms:1,total_timeout_ms:1000},models:[{adapter:speechAdapter,provider_id:speechSelection.provider_id,model_id:speechSelection.model_id,version:"1",verified:true,capabilities:["speech" as const],input_modalities:["text" as const],output_modalities:["audio" as const],parameter_schema:{}}],result_origins:[],template_id:"speech-original",template_version:1};}
const videoSelection = {profile_id:speechSelection.profile_id, provider_id:"volcengine-agent-plan", model_id:"doubao-seedance-2.5"};
const imageSelection = {profile_id:speechSelection.profile_id, provider_id:"openai-image", model_id:"gpt-image-2.6-sunburst"};
const alternateImageSelection = {...imageSelection, provider_id:"aliyun-token-plan", model_id:"wan2.7-image"};
function imageProfile(selection = imageSelection) {
 const profile=createProfileFromTemplate({profile_id:selection.profile_id,template_id:selection.provider_id==="openai-image"?"openai-image":"aliyun-token-plan-personal",alias:"Original image"});
 return {...profile,enabled:true,credential_ref:"credential_01jv0000000000000000000000",models:profile.models.filter(model=>model.model_id===selection.model_id)};
}
function videoProfile() {
 const profile = createProfileFromTemplate({profile_id:videoSelection.profile_id,template_id:"volcengine-agent-plan",alias:"Original video"});
 return {...profile,enabled:true,credential_ref:"credential_01jv0000000000000000000000",models:profile.models.filter(model=>model.model_id===videoSelection.model_id)};
}
function standardInput(visual = speechSelection) {
 const template = templateBundleRefSchema.parse({ id: "onepix.1080x1920.original", version: "1.0.0", digest: "a".repeat(64) });
 return createStandardInput({schema_version:2, mode:"generate", text:"Original film", title:"Original film", n_scenes:1,
  text_selection:speechSelection, visual, speech:null,
  authoring:{schema_version:1,narration:false,visual_kind:"video",shots:[{id:"first",visual_kind:"video",duration_frames:150}]},
 }, {defaultTemplate:template});
}
function retainedStandardStoryboard(taskId:string, providerSnapshotId:string, visual = speechSelection) {
 const input = standardInput(visual), title = input.title!, prompt = "Original shot";
 return standardContextSchema.parse({schema_version:1,task_id:taskId,input,final_probe:null,final_video:null,inventory:[],
  narrations:[""],visual_prompts:[prompt],progress:{completed_work:0,total_work:1},warnings:[],workspace_path:`workspaces/${taskId}`,
  provider_snapshot:{provider_snapshot_id:providerSnapshotId,provider_snapshot_sha256:providerSnapshotId.slice("provider_snapshot_".length)},
  template:{bundle:input.template,canvas:{width:1080,height:1920},category:"video",compatible_resource_fields:[],default_parameters:{},frame_template:input.template.id,
    media_workflow:"workflow.video.original",visual_prompt_prefix:""},template_category:"video",title,
  storyboard:storyboardSchema.parse({title,config:{media_width:1080,media_height:1920,media_workflow:null,task_id:taskId},frames:[{index:0,narration:"",image_prompt:prompt,media_type:"video"}]}),
 });
}
function failedPreparationEvents(taskId:string) {
 const events:unknown[] = [{type:"pipeline.started",pipeline_id:"standard",pipeline_version:"1.0.0"}];
 for (const stage of ["setup_environment","generate_content","determine_title","plan_visuals","initialize_storyboard"] as const) {
  events.push({type:"stage.started",stage},{type:"stage.completed",stage});
 }
 events.push({type:"stage.started",stage:"prepare_production"},{type:"pipeline.failed",error:{code:"WORKFLOW_FAILED",message:"Local setup rejected",retryable:false}});
 return events.map((event,sequence)=>taskEventRecordSchema.parse({schema_version:1,kind:"pipeline",task_id:taskId,journal_sequence:sequence,
  event:{...(event as object),schema_version:1,sequence,timestamp:now}}));
}
async function fixture(withSpeech:boolean|"video"|"image"|"alternate-image"=false,pipeline:"short-drama"|"standard"="short-drama",legacyAudio=false){
 const root=await mkdtemp(join(tmpdir(),"onepix-setup-recovery-"));roots.push(root);
 const useImage=withSpeech==="image"||withSpeech==="alternate-image",selectedImage=withSpeech==="alternate-image"?alternateImageSelection:imageSelection;
 const sessions=new FileAgentSessionStore(root),metadata=new FileTaskSessionStore(root),runs=new Map<string,TaskRunV1>(),snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:withSpeech==="video"?[videoProfile()]:useImage?[imageProfile(selectedImage)]:withSpeech?[speechProfile()]:[],defaults:{},agent_defaults:{}}),pins:unknown[]=[],resume=vi.fn(async(task:string)=>{runs.set(task,{...runs.get(task)!,status:"running"});}),accepted=vi.fn(async()=>{}),verifyInput=vi.fn(async()=>{throw Error("No produced media to verify at setup");});let starts=0;
 const film=artifactRefSchema.parse({schema_version:1,id:`art_${"v".repeat(26)}`,task_id:"task_completed_film",kind:"video",digest:hash("prior film")});
 const music=artifactRefSchema.parse({schema_version:1,id:`art_${"m".repeat(26)}`,task_id:"task_music_source",kind:"audio",digest:hash("music")});
 const initialDocument=videoCreationDocumentSchema.parse({...productionFixture().document,revision:0});
 const priorFilm=videoCreationDocumentSchema.parse({...initialDocument,revision:1,artifacts:[...initialDocument.artifacts,{id:"final_video",revision:0,kind:"video",digest:film.digest,content:film,dependencies:[]}]});
 const document=videoCreationDocumentSchema.parse({...legacyAudio?priorFilm:initialDocument,revision:2,...(legacyAudio?{
  artifacts:[...priorFilm.artifacts,{id:"background_music",revision:0,kind:"audio",digest:music.digest,content:music,dependencies:[]}],
  audio_tracks:[...priorFilm.audio_tracks,{id:"soundtrack",role:"music",locked:false,clips:[{id:"music_clip",artifact:{id:"background_music",revision:0},start_frame:0,duration_frames:30,source_in_frame:0,gain:0.5}]}],
 }:{})});
 const dramaInput=shortDramaPipelineInputSchema.parse(productionAuthoringFixture());dramaInput.work={id:document.id,revision:document.revision,digest:hash(document)};
 if(useImage){
  dramaInput.asset_preparation.image={route_id:"reference-image",selection:selectedImage};
  dramaInput.storyboard={route_id:"reference-image",selection:selectedImage};
 }
 const visual=withSpeech==="video"?videoSelection:speechSelection;
 const input=pipeline==="standard"?standardInput(visual):dramaInput;
 const budget={max_approval_points:0,max_cost_microunits:0,max_time_ms:300000,max_tool_calls:8},bundle=agentPlanBundleSchema.parse({schema_version:1,agent_session_id:`agt_${"a".repeat(32)}`,bundle_digest:"b".repeat(64),context_digest:"c".repeat(64),model_digest:"d".repeat(64),prompt_digest:"e".repeat(64),registry_digest:"f".repeat(64),skill_set_digest:"a".repeat(64),plan_id:`pln_${"a".repeat(32)}`,status:"awaiting_approval",citations:[],skill:{id:pipeline,version:"1.0.0"},execution_request:{kind:pipeline,input},plan:{schema_version:1,pipeline:{id:pipeline,version:"1.0.0"},budget,capability_requirements:[pipeline],constraints:{},approval_points:[],max_steps:1,estimates:{approval_points:0,cost_microunits:0,time_ms:1,tool_calls:pipeline==="standard"?1:0},steps:[{id:"produce",version:"1.0.0",stage:pipeline==="standard"?"produce_assets":"setup_environment",description:"Produce the approved film",tools:pipeline==="standard"?[{id:"media.process",version:"1.0.0"}]:[]}],target_artifacts:[{kind:"video",path:"agent/film.mp4"}]}}),taskId=approvedTaskId(bundle.bundle_digest);
 let checkpoint:PipelineCheckpointV1|undefined;
 const dependencies:DesktopCreationEntryDependencies={root,clock,metadata,
  workspaces:{load:async task_id=>({schema_version:1,task_id,display_title:"Approved film",output_policy:"global",created_at:now,updated_at:now})},
  tasks:{loadRun:async task=>runs.get(task),loadMetadata:async()=>undefined},checkpoints:{load:async()=>checkpoint},inputs:{verify:verifyInput},
  artifacts:{list:async()=>[],get:async()=>undefined},savedSnapshots:{loadForTask:async()=>snapshot},
  snapshots:{retainForTasks:async(ids,scope,options)=>{pins.push({ids,scope,options});return{snapshot,activate:async()=>{},release:async()=>{}};}},
  kernel:{cancel:async()=>{},resume,startWithAcceptance:(task_id,request,options)=>{starts++;runs.set(task_id,{schema_version:1,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",created_at:now,updated_at:now,provider_invocation_scope:options!.provider_invocation_scope!,origin:options!.origin!});return{accepted:Promise.resolve(),completion:Promise.resolve()};}},
 };
 const entry=new DesktopCreationEntry(dependencies),workspace=(await dependencies.workspaces.load(taskId))!,id=await entry.bind(taskId,workspace);
 await entry.controller.create({operation_id:"initialize",task_session_id:id,kind:"agent",display_title:"Approved film",output_policy:"global",scope:"global",document:initialDocument,execution_policy:{schema_version:1,mode:"plan_review",approved_plan_revision:legacyAudio?0:null},resource_catalog_revision:0,resources:[],models:[],local_tool_policy:defaultCreationLocalToolPolicy,budget:{max_calls:8,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},
  ...(legacyAudio?{agent_composition:legacyAudioSelection,creation_authorization:legacyAudioAuthorization}:{})});
 if(legacyAudio){
  const state=(await entry.sessions.get(id))!,priorOperation="prior_film";
  state.operations.push({id:priorOperation,stage:"brief",document_revision:0,input_revision:0,input_digest:"a".repeat(64),capability:"short-drama",
   provider_id:"desktop_pipeline",provider_receipt:film.task_id,resource_versions:[],estimated_cost:{kind:"unknown"},
   authorization:{input_revision:0,approved_plan_revision:0,max_calls:8,max_cost_microunits:0},status:"succeeded",
   outcome:{status:"succeeded",provider_receipt:film.task_id,artifacts:[film]},created_at:now,updated_at:now,dispatched_at:now});
  await entry.sessions.store.save({...state,revision:state.revision+1},state.revision);
  const receipt=createHash("sha256").update(JSON.stringify(priorOperation)).digest("hex");
  await entry.sessions.adoptCompletedDocument({task_session_id:id,operation_id:`adopt_${receipt}`,expected_revision:state.revision+1,document:priorFilm,pipeline_operation_id:priorOperation});
  runs.set(film.task_id,{schema_version:1,task_id:film.task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",status:"completed",created_at:now,updated_at:now,provider_invocation_scope:"agent-interactive",origin:{kind:"creation",task_session_id:id,operation_id:priorOperation}});
 }else{
  await entry.sessions.reviseDocument({task_session_id:id,expected_revision:(await entry.sessions.get(id))!.revision,operation_id:"author_revision_1",document:{...document,revision:1}});
 }
 await entry.sessions.reviseDocument({task_session_id:id,expected_revision:(await entry.sessions.get(id))!.revision,operation_id:"author_revision_2",document});
 if(legacyAudio){
  const state=(await entry.sessions.get(id))!,current=(await metadata.get(id))!;
  const attempt=await entry.planning.saveAttempt({schema_version:2,operation_id:"soundtrack_planning",task_session_id:id,scope:"global",document,
   input_revision:document.revision,aggregate_revision:state.revision,metadata_revision:current.revision,resource_catalog_revision:state.session.resource_catalog_revision,
   journal_revision:(await entry.journal.readHead(id))?.revision??null,request_digest:hash(bundle.execution_request),created_at:now});
  await entry.planning.saveBinding({schema_version:2,attempt,agent_session_id:bundle.agent_session_id,plan_id:bundle.plan_id,
   bundle_digest:bundle.bundle_digest,context_digest:bundle.context_digest,created_at:now});
 }
 const goal=agentGoalRequestSchema.parse({schema_version:1,goal:"Create the approved film",budget,desired_artifact_kinds:["video"],preferred_pipeline:{id:pipeline,version:"1.0.0"},capability_requirements:[pipeline],constraints:{},context_scopes:[],prompt_version:"1.0.0",skill_set_version:"1.0.0"}),reviewed=agentSessionSchema.parse({schema_version:1,agent_session_id:bundle.agent_session_id,goal_request:goal,bundle,revision:0,status:"awaiting_approval",created_at:now,updated_at:now});await sessions.save(reviewed,null);
 const owner=new DesktopCreationPlanEntry({entry,sessions,revalidate:async current=>current.bundle!,workspace:{bindBeforeStart:async()=>{}},delegate:{start:async(request,options)=>{const task=approvedTaskId(options.idempotency_key),started=entry.startApprovedKernel(task,pipelineRequestSchema.parse({schema_version:1,pipeline_id:request.kind,pipeline_version:"1.0.0",input:request.input}),{provider_invocation_scope:"agent-interactive"});await started.accepted;await started.completion;return{pipeline_task_id:task};}},batch:{lookup:async()=>undefined,cancel:async()=>undefined}});
 await owner.approve({schema_version:1,decision:"approved",agent_session_id:bundle.agent_session_id,approval_id:"original_approval",budget,bundle_digest:bundle.bundle_digest,context_digest:bundle.context_digest,plan_id:bundle.plan_id});
 const admission=(await entry.originalAdmission(taskId))!;
 const context=pipeline==="standard"?retainedStandardStoryboard(taskId,snapshot.snapshot_id,visual):await createShortDramaDefinition({provider_snapshot:{provider_snapshot_id:snapshot.snapshot_id,provider_snapshot_sha256:snapshot.snapshot_id.slice("provider_snapshot_".length)}}).createContext(dramaInput,{taskId} as never);
 checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id:taskId,pipeline_id:pipeline,pipeline_version:"1.0.0",completed_stage:pipeline==="standard"?"initialize_storyboard":null,next_stage:pipeline==="standard"?"prepare_production":"setup_environment",context:z.record(z.string(),z.json()).parse(context),external_task_refs:{},original_request:admission.request,request_sha256:admission.input_digest,updated_at:now});
 if(pipeline==="standard")dependencies.events={read:async()=>failedPreparationEvents(taskId)};
 runs.set(taskId,{...runs.get(taskId)!,status:"failed",error:{code:"WORKFLOW_FAILED",message:"Local setup rejected",retryable:false}});await entry.controller.recover(id,admission.operation_id);
 if(legacyAudio){const current=(await metadata.get(id))!;await metadata.save({...current,revision:current.revision+1,run_task_ids:[film.task_id,taskId]},current.revision);}
 expect((await entry.sessions.get(id))!.operations.at(-1)).toMatchObject({status:"failed",provider_receipt:taskId});
 return{root,entry,id,taskId,admission,sessions,snapshot,pins,resume,accepted,verifyInput,dependencies,runs,priorFilm,starts:()=>starts,checkpoint:()=>checkpoint!,setCheckpoint:(value:PipelineCheckpointV1)=>{checkpoint=value;}};
}

it.each(["terminal","unknown","other stage","external receipt","provider call","approval mismatch","new planning owner","changed editorial work"] as const)(
 "proves only the original side-effect-free soundtrack setup failure (%s)",async scenario=>{
  const f=await fixture(false,"short-drama",true),state=(await f.entry.sessions.get(f.id))!;
  const run=f.runs.get(f.taskId)!;
  f.dependencies.events={read:async()=>[
   {type:"pipeline.started",pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version},
   {type:"stage.started",stage:scenario==="other stage"?"resolve_screenplay":"setup_environment"},
   {type:"pipeline.failed",error:run.error!},
   {type:"pipeline.resumed",pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version},
   {type:"stage.started",stage:"setup_environment"},
   {type:"pipeline.failed",error:run.error!},
  ].map((event,sequence)=>taskEventRecordSchema.parse({schema_version:1,kind:"pipeline",task_id:f.taskId,journal_sequence:sequence,event:{...event,schema_version:1,sequence,timestamp:now}}))};
  if(scenario==="unknown"){
   const operation=state.operations.at(-1)!;
   operation.status="unknown";
   operation.outcome={status:"unknown",provider_receipt:f.taskId};
   await f.entry.sessions.store.save({...state,revision:state.revision+1},state.revision);
  }
  if(scenario==="provider call"){
   state.operations.at(-1)!.provider_calls=[{id:"accepted_provider",capability:"video",provider_task_id:f.taskId,provider_snapshot_digest:f.admission.provider_snapshot!.digest,
    request_digest:hash("provider request"),status:"dispatched",estimated_cost:{kind:"unknown"},created_at:now,updated_at:now}];
   await f.entry.sessions.store.save({...state,revision:state.revision+1},state.revision);
  }
  if(scenario==="external receipt")f.setCheckpoint({...f.checkpoint(),external_task_refs:{video:"accepted"}});
  if(scenario==="approval mismatch")vi.spyOn(f.dependencies.approved!,"verifyResume").mockRejectedValue(Error("creation_approved_recovery_binding_mismatch"));
  if(scenario==="new planning owner"){
   const metadata=(await f.dependencies.metadata.get(f.id))!;
   await f.dependencies.metadata.save({...metadata,current_planning_operation_id:`task_session_operation_${"p".repeat(26)}`,revision:metadata.revision+1},metadata.revision);
  }
  if(scenario==="changed editorial work")await f.entry.sessions.reviseDocument({task_session_id:f.id,operation_id:"change_picture",expected_revision:state.revision,
   document:videoCreationDocumentSchema.parse({...state.document,revision:state.document.revision+1,brief:{...state.document.brief,title:"Other title"}})});
  const before=(await f.entry.sessions.get(f.id))!;
  const proof=await f.entry.retainedAudioSetupFailure(before,f.taskId,signal());
  if(scenario==="terminal"||scenario==="unknown")expect(proof).toEqual({document_revision:f.priorFilm.revision,document_digest:hash(f.priorFilm),operation_id:f.admission.operation_id});
  else expect(proof).toBeUndefined();
  expect(await f.entry.sessions.get(f.id)).toEqual(before);
  expect(f.resume).not.toHaveBeenCalled();
  expect(f.starts()).toBe(1);
 });

it.each(["terminal","unknown"] as const)("offers a fresh soundtrack intent with the adopted final baseline (%s)",async status=>{
 const f=await fixture(false,"short-drama",true);
 const metadata=(await f.dependencies.metadata.get(f.id))!;
 await f.dependencies.metadata.save({...metadata,kind:"agent",agent_composition:legacyAudioSelection,revision:metadata.revision+1},metadata.revision);
 const initial=(await f.entry.sessions.get(f.id))!;
 if(status==="unknown"){
  const operation=initial.operations.at(-1)!;
  operation.status="unknown";operation.outcome={status:"unknown",provider_receipt:f.taskId};
  await f.entry.sessions.store.save({...initial,revision:initial.revision+1},initial.revision);
 }
 const run=f.runs.get(f.taskId)!;
 f.dependencies.events={read:async task=>task!==f.taskId?[]:[
  {type:"pipeline.started",pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version},
  {type:"stage.started",stage:"setup_environment"},{type:"pipeline.failed",error:run.error!},
 ].map((event,sequence)=>taskEventRecordSchema.parse({schema_version:1,kind:"pipeline",task_id:f.taskId,journal_sequence:sequence,event:{...event,schema_version:1,sequence,timestamp:now}}))};
 const forbidden=async():Promise<never>=>{throw Error("Unexpected planning dispatch");};
 const service=new CreationTaskSessionService({entry:f.entry,metadata:f.dependencies.metadata,clock,planner:{plan:forbidden,recoverGenerate:forbidden,approve:forbidden,reject:forbidden,cancel:forbidden,get:async()=>undefined}});
 const projected=await service.get({schema_version:1,task_session_id:f.id});
 expect(projected).toMatchObject({creation_intent_required:true,phase:"idle",last_outcome:"failed"});
 expect(projected.creation_intent_blocked).toBeUndefined();
 const before=(await f.entry.sessions.get(f.id))!;
 expect(before.operations.at(-1)?.status).toBe("failed");
 const command={schema_version:1 as const,task_session_id:f.id,expected_revision:before.revision,document_revision:before.document.revision};
 expect(await service.creationContinue({...command,operation_id:`task_session_operation_${"c".repeat(26)}`})).toMatchObject({creation_intent_required:true});
 const request={...command,expected_metadata_revision:metadata.revision+1,operation_id:`task_session_operation_${"n".repeat(26)}`,message:"Compose the soundtrack on the existing film",agent_composition:legacyAudioSelection,creation_authorization:legacyAudioAuthorization};
 await service.creationNewIntent(request);
 expect((await new FileCreationIntentStore(f.root).get(request.operation_id))).toMatchObject({retained_final_composition:true,document:before.document,
  retained_final_audio_base:{document_revision:f.priorFilm.revision,document_digest:hash(f.priorFilm)}});
 expect((await f.entry.sessions.get(f.id))!.operations.at(-1)).toMatchObject({id:f.admission.operation_id,status:"failed",outcome:{status:"failed",provider_receipt:f.taskId}});
 expect(await f.entry.originalAdmission(f.taskId)).toEqual(f.admission);
 expect(f.resume).not.toHaveBeenCalled();expect(f.starts()).toBe(1);
});

it("shows the original unresolved image and never dispatches replacement work on Continue", async () => {
 const f = await fixture("image"), signalValue = signal();
 const assets = shortDramaPipelineInputSchema.parse((f.admission.request as {input:unknown}).input).asset_preparation.plan.assets;
 const {definition,nodes} = assets[0]!, node = nodes.find(value=> value.kind === "generate")!;
 const nodeId = assetPreparationCapabilityId(definition,node,hash);
 const stored = new Map<string,{record:ArtifactRecord;bytes:Uint8Array}>();
 const artifacts: ArtifactStore = {
  list: async task => [...stored.values()].flatMap(item => item.record.task_id === task ? [item.record] : []),
  get: async (_task,path) => stored.get(path)?.bytes,
  async put({bytes,task_id,kind,path,admit}) {
   await admit?.();
   const record = artifactRecordSchema.parse({schema_version:1,task_id,kind,path,created_at:now,size:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});
   stored.set(path,{record,bytes});
   return record;
  },
 };
 const requests = new NativeProductionRequestOwner({artifacts,originalAdmission: task => f.entry.originalAdmission(task)});
 f.dependencies.productionRequests = requests;
 const request = imageGenerationRequestSchema.parse({task_id:f.taskId,correlation_id:`correlation_${"r".repeat(26)}`,selection:imageSelection,prompt:"Original asset view",width:1280,height:720,inputs:[],parameters:{}});
 await requests.retain(f.admission,{kind:"asset-view",node_id:nodeId,input_digest:"b".repeat(64)},{capability:"image",snapshot:f.snapshot,request},signalValue);
 const prior = resourceRefSchema.parse({schema_version:1,task_id:f.taskId,id:`res_${"p".repeat(26)}`,digest:"c".repeat(64)});
 const state = (await f.entry.sessions.get(f.id))!, revision = state.revision, operation = state.operations.at(-1)!;
 const identity = {capability:"image" as const,provider_task_id:f.taskId,provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown" as const},created_at:now,updated_at:now};
 const callId = `provider_${hash({task_id:f.taskId,capability:"image",correlation_id:request.correlation_id}).slice(0,48)}`;
 operation.provider_calls = [
  {...identity,id:"original_asset_result",request_digest:"a".repeat(64),status:"succeeded",result_ref:prior},
  {...identity,id:callId,request_digest:hash(request),status:"dispatched"},
 ];
 state.revision++;
 await f.entry.sessions.store.save(state,revision);
 f.setCheckpoint({...f.checkpoint(),completed_stage:"resolve_screenplay",next_stage:"prepare_assets",context:{...f.checkpoint().context,screenplay:prior}});
 f.dependencies.events = {read: async () => [
  {type:"pipeline.started",pipeline_id:"short-drama",pipeline_version:"1.0.0"},
  {type:"stage.started",stage:"prepare_assets"},
  {type:"pipeline.failed",error:f.runs.get(f.taskId)!.error!},
 ].map((event,sequence)=>taskEventRecordSchema.parse({schema_version:1,kind:"pipeline",task_id:f.taskId,journal_sequence:sequence,event:{...event,schema_version:1,sequence,timestamp:now}}))};
 const forbidden = async (): Promise<never> => { throw Error("Unexpected new planning request"); };
 const service = new CreationTaskSessionService({entry:f.entry,metadata:f.dependencies.metadata,clock,planner:{plan:forbidden,recoverGenerate:forbidden,approve:forbidden,reject:forbidden,cancel:forbidden,get:async()=>undefined}});
 const status = {schema_version:1,code:"IMAGE_RESULT_UNCONFIRMED",task_id:f.taskId,asset:{name:definition.name,angle:node.angle}};
 expect(await service.get({schema_version:1,task_session_id:f.id})).toMatchObject({creation_image_outcome:status});
 const before = await f.entry.journal.readHead(f.id);
 const continued = await service.creationContinue({schema_version:1,task_session_id:f.id,operation_id:`task_session_operation_${"u".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision},signalValue);
 expect(continued).toMatchObject({creation_image_outcome:status});
 expect(await f.entry.journal.readHead(f.id)).toEqual(before);
 expect(await f.entry.sessions.get(f.id)).toEqual(state);
 expect(f.starts()).toBe(1);
 expect(f.resume).not.toHaveBeenCalled();
 // A stale digest must never identify an unrelated asset.
 const retained = stored.values().next().value!;
 retained.bytes = new TextEncoder().encode("{}");
 const withoutAsset = await service.get({schema_version:1,task_session_id:f.id});
 expect(withoutAsset).toMatchObject({creation_image_outcome:{code:"IMAGE_RESULT_UNCONFIRMED",task_id:f.taskId}});
 expect(withoutAsset.creation_image_outcome).not.toHaveProperty("asset");
 vi.spyOn(f.dependencies.checkpoints!, "load").mockRejectedValue(new Error("Unreadable optional image evidence"));
 const withoutEvidence = await service.get({schema_version:1,task_session_id:f.id});
 expect(withoutEvidence.runs).toEqual([expect.objectContaining({task_id:f.taskId,status:"failed"})]);
 expect(withoutEvidence.creation_image_outcome).toBeUndefined();
 const checked = await service.creationContinue({schema_version:1,task_session_id:f.id,operation_id:`task_session_operation_${"v".repeat(26)}`,
  expected_revision:state.revision,document_revision:state.document.revision,check_image_task_id:f.taskId},signalValue);
 expect(checked.creation_image_outcome).toBeUndefined();
 expect(await f.entry.journal.readHead(f.id)).toEqual(before);
 expect(f.resume).not.toHaveBeenCalled();
});

it.each(["multiline","single-line","changed-terminal","resumed-window","storyboard-overflow","repeated-storyboard"] as const)("resumes only a proved legacy OpenAI multipart refusal (%s)",async mode=>{
 const f=await fixture("image"),records=new Map<string,Uint8Array>();
 const storyboard=mode==="storyboard-overflow"||mode==="repeated-storyboard",stage=storyboard?"plan_storyboards":"prepare_assets";
 const retain=async(task_id:string,value:unknown)=>{const digest=hash(value),id=`res_${digest.slice(0,26)}`;records.set(id,new TextEncoder().encode(canonicalCreationValue(value)));return resourceRefSchema.parse({schema_version:1,task_id,id,digest});};
 const resolve=async(ref:import("@onepix/domain").ResourceRef)=>{const bytes=records.get(ref.id);if(!bytes)throw Error("missing fixture resource");return{bytes};};
 const resource=await retain(f.taskId,{original:"reference"}),screenplay=await retain(f.taskId,{original:"screenplay"});
 const request=imageGenerationRequestSchema.parse({task_id:f.taskId,correlation_id:`correlation_${"a".repeat(26)}`,selection:imageSelection,
  prompt:storyboard?`${"Original shot ".repeat(330)}\nKeep the reference`:mode==="single-line"?"Original shot with locked reference":"Original shot\nKeep the locked reference",width:1280,height:720,inputs:[{kind:"reference_image",resource}],parameters:{}});
 const request_digest=hash(request),id=`provider_${hash({task_id:f.taskId,capability:"image",correlation_id:request.correlation_id}).slice(0,48)}`;
 const error={code:"CONFIG_MISSING" as const,message:"Vision provider configuration or request is invalid (phase: connect)",retryable:false};
 f.dependencies.inputs={verify:async ref=>{await resolve(ref);},resolve,retain};
 f.dependencies.productionRequests={legacyImageEditRequest:async()=>request};
 const started={pipeline_id:"short-drama",pipeline_version:"1.0.0"};
 f.dependencies.events={read:async()=>[{type:"pipeline.started",...started},
  ...(mode==="resumed-window"||storyboard?[{type:"pipeline.resumed",...started}]:[]),...(mode==="repeated-storyboard"?[{type:"stage.started",stage}]:[]),
  {type:"stage.started",stage},{type:"pipeline.failed",error:mode==="changed-terminal"?{...error,message:"Different failure"}:error}].map((event,sequence)=>taskEventRecordSchema.parse({schema_version:1,kind:"pipeline",task_id:f.taskId,journal_sequence:sequence,event:{...event,schema_version:1,sequence,timestamp:now}}))};
 const state=(await f.entry.sessions.get(f.id))!,revision=state.revision,operation=state.operations.at(-1)!;
 const failedImage={id,capability:"image" as const,request_digest,provider_task_id:f.taskId,provider_snapshot_digest:f.admission.provider_snapshot!.digest,
  estimated_cost:{kind:"unknown" as const},status:"unknown" as const,created_at:now,updated_at:now};
 const savedImage={...failedImage,id:"original_asset_image",request_digest:"a".repeat(64),status:"succeeded" as const,result_ref:resource};
 operation.provider_calls=storyboard?[savedImage,failedImage]:[failedImage];
 operation.outcome={status:"failed",error:{code:error.code,retryable:false}};state.revision++;await f.entry.sessions.store.save(state,revision);
 f.runs.set(f.taskId,{...f.runs.get(f.taskId)!,error});
 f.setCheckpoint({...f.checkpoint(),completed_stage:storyboard?"synthesize_dialogue":"resolve_screenplay",next_stage:stage,
  context:{...f.checkpoint().context,screenplay,...(storyboard?{assets:resource,dialogue:resource}:{})}});
 const result=await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted).catch((problem:unknown)=>problem);
 const after=(await f.entry.sessions.get(f.id))!;
 if(mode!=="multiline"&&mode!=="storyboard-overflow"){
  expect(result).not.toBe(true);expect(after).toEqual(state);expect(f.resume).not.toHaveBeenCalled();return;
 }
 expect(result).toBe(true);expect(f.resume).toHaveBeenCalledExactlyOnceWith(f.taskId);expect(f.starts()).toBe(1);
 expect(after.document).toEqual(state.document);expect(after.parent_allowance).toEqual(state.parent_allowance);
 const recovered=after.operations.at(-1)!.provider_calls!.at(-1)!;
 expect(recovered).toMatchObject({id,request_digest,status:"failed"});
 if(storyboard)expect(after.operations.at(-1)!.provider_calls![0]).toEqual(savedImage);
 expect(JSON.parse(new TextDecoder().decode((await resolve(recovered.result_ref!)).bytes))).toMatchObject({
  kind:"creation-provider-local-failure",call_id:id,rejection:{reason:storyboard?"legacy-openai-image-multipart-overflow":"legacy-openai-image-multipart-line-feed",disposition:"local-unsent"},
 });
});

it.each(["exact","unknown","forged","drift"] as const)("resumes prepared assets only with proven local-unsent speech (%s)",async mode=>{
 const f=await fixture(true),records=new Map<string,Uint8Array>(),resources={putJson:async(task_id:string,value:unknown)=>{const digest=hash(value),id=`res_${digest.slice(0,26)}`;records.set(id,new TextEncoder().encode(canonicalCreationValue(value)));return resourceRefSchema.parse({schema_version:1,task_id,id,digest});},resolve:async(ref:import("@onepix/domain").ResourceRef,_active:AbortSignal)=>{const bytes=records.get(ref.id);if(!bytes)throw Error("missing fixture receipt");return{bytes};}},correlation_id=`correlation_${"s".repeat(26)}`;
 const result=await resources.putJson(f.taskId,{original:"image-result"}),request_digest="d".repeat(64),call_id=`provider_${hash({task_id:f.taskId,capability:"speech",correlation_id}).slice(0,48)}`;
 const refusal=await resources.putJson(f.taskId,{schema_version:1,kind:"creation-provider-local-failure",call_id,request_digest,provider_task_id:f.taskId,provider_snapshot_digest:f.admission.provider_snapshot!.digest,
  rejection:{schema_version:1,kind:mode==="forged"?"remote-rejection":"native-provider-preflight-rejection",disposition:"local-unsent",capability:"speech",adapter:speechAdapter,...speechSelection,correlation_id,phase:"configure",code:"CONFIG_INVALID",retryable:false,reason:"http-target-policy",request_digest:mode==="drift"?"e".repeat(64):request_digest,task_id:f.taskId}});
 f.dependencies.inputs={verify:async ref=>{await resources.resolve(ref,signal());},resolve:async(ref,active)=>resources.resolve(ref,active)};
 const state=(await f.entry.sessions.get(f.id))!,revision=state.revision,operation=state.operations.at(-1)!;
 operation.provider_calls=[{id:"original_image",provider_task_id:f.taskId,capability:"image",request_digest:"c".repeat(64),provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status:"succeeded",result_ref:result,created_at:now,updated_at:now},
  {id:call_id,provider_task_id:f.taskId,capability:"speech",request_digest,provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status:mode==="unknown"?"unknown":"failed",result_ref:refusal,created_at:now,updated_at:now}];
 operation.outcome={status:"failed",error:{code:"PROVIDER_REJECTED",retryable:false}};state.revision++;await f.entry.sessions.store.save(state,revision);
 f.runs.set(f.taskId,{...f.runs.get(f.taskId)!,error:{code:"PROVIDER_REJECTED",message:"Local preflight",retryable:false}});
 f.setCheckpoint({...f.checkpoint(),completed_stage:"prepare_assets",next_stage:"synthesize_dialogue",context:{...f.checkpoint().context,screenplay:result,assets:result}});
 const before=(await f.entry.sessions.get(f.id))!,checkpoint=structuredClone(f.checkpoint()),resumed=await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
 if(mode==="exact"){expect(resumed).toBe(true);expect(f.resume).toHaveBeenCalledExactlyOnceWith(f.taskId);const after=(await f.entry.sessions.get(f.id))!;expect(after.operations.at(-1)!.provider_calls).toEqual(before.operations.at(-1)!.provider_calls);expect(after.parent_allowance).toEqual(before.parent_allowance);expect(after.document).toEqual(before.document);expect(f.checkpoint()).toEqual(checkpoint);expect(f.starts()).toBe(1);}
 else{expect(resumed).not.toBe(true);expect(f.resume).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id)).toEqual(before);}
});

it.each(["asset", "storyboard", "unknown", "changed-proof", "interrupted-handoff", "other-provider"] as const)("resumes the original image stage only with a modern local refusal (%s)", async mode => {
 const selectedImage = mode === "other-provider" ? alternateImageSelection : imageSelection;
 const f = await fixture(mode === "other-provider" ? "alternate-image" : "image"), resources = new Map<string, Uint8Array>();
 const retain = (value: unknown) => {
  const digest = hash(value), id = `res_${digest.slice(0, 26)}`;
  resources.set(id, new TextEncoder().encode(canonicalCreationValue(value)));
  return resourceRefSchema.parse({ schema_version: 1, id, digest, task_id: f.taskId });
 };
 const resolve = async (ref: import("@onepix/domain").ResourceRef) => {
  const bytes = resources.get(ref.id);
  if (!bytes) throw Error("No original image resource");
  return { bytes };
 };
 f.dependencies.inputs = { resolve, verify: async ref => { await resolve(ref); } };
 const prior = retain({ asset: "original" });
 const request = imageGenerationRequestSchema.parse({
  task_id: f.taskId, correlation_id: `correlation_${"x".repeat(26)}`, selection: selectedImage,
  prompt: "Original opening view", width: 1280, height: 720, inputs: [{ kind: "reference_image", resource: prior }], parameters: {},
 });
 const request_digest = hash(request), provider_snapshot_digest = f.admission.provider_snapshot!.digest;
 const id = `provider_${hash({ task_id: f.taskId, capability: "image", correlation_id: request.correlation_id }).slice(0, 48)}`;
 const refusal = retain({
  schema_version: 1, kind: "creation-provider-local-failure", call_id: id, request_digest, provider_task_id: f.taskId, provider_snapshot_digest,
  rejection: { schema_version: 1, kind: "native-provider-preflight-rejection", disposition: "local-unsent", capability: "image",
   adapter: { id: "openai-image", version: "1.0.0" }, ...selectedImage, correlation_id: request.correlation_id,
   phase: "configure", code: "CONFIG_INVALID", retryable: false, reason: "provider_credential_unavailable",
   request_digest: mode === "changed-proof" ? "d".repeat(64) : request_digest, task_id: f.taskId },
 });
 const error = { code: "CONFIG_MISSING" as const, message: "Vision provider configuration or request is invalid (phase: configure)", retryable: false };
 const storyboard = mode === "storyboard", stage = storyboard ? "plan_storyboards" : "prepare_assets";
 const imageRequestForRecovery = vi.fn(async () => request);
 f.dependencies.productionRequests = { legacyImageEditRequest: async () => { throw Error("Legacy request path"); }, imageRequestForRecovery };
 const started = { pipeline_id: "short-drama", pipeline_version: "1.0.0" };
 f.dependencies.events = { read: async () => [
  { type: "pipeline.started", ...started }, { type: "stage.started", stage }, { type: "pipeline.failed", error },
 ].map((event, sequence) => taskEventRecordSchema.parse({ schema_version: 1, kind: "pipeline", task_id: f.taskId,
  journal_sequence: sequence, event: { ...event, schema_version: 1, sequence, timestamp: now },
 })) };
 const state = (await f.entry.sessions.get(f.id))!, revision = state.revision, operation = state.operations.at(-1)!;
 const identity = { capability: "image" as const, provider_task_id: f.taskId, provider_snapshot_digest, estimated_cost: { kind: "unknown" as const }, created_at: now, updated_at: now };
 operation.provider_calls = [
  { ...identity, id: "previous_asset", request_digest: "a".repeat(64), status: "succeeded", result_ref: prior },
  { ...identity, id, request_digest, ...(mode === "unknown" ? { status: "unknown" } : { status: "failed", result_ref: refusal }) },
 ];
 operation.outcome = { status: "failed", error: { code: error.code, retryable: false } };
 state.revision++;
 await f.entry.sessions.store.save(state, revision);
 f.runs.set(f.taskId, { ...f.runs.get(f.taskId)!, error });
 f.setCheckpoint({ ...f.checkpoint(), completed_stage: storyboard ? "synthesize_dialogue" : "resolve_screenplay", next_stage: stage,
  context: { ...f.checkpoint().context, screenplay: prior, ...(storyboard ? { assets: prior, dialogue: prior } : {}) },
 });
 if (mode === "interrupted-handoff") {
  await expect(f.entry.resumePreparedPipeline(f.id, f.taskId, signal(), async () => { throw Error("Interrupted before the kernel resumed"); })).rejects.toThrow("Interrupted before the kernel resumed");
  expect(f.runs.get(f.taskId)?.status).toBe("failed");
  expect((await f.entry.sessions.get(f.id))?.operations.at(-1)?.status).toBe("running");
 }
 const result = await f.entry.resumePreparedPipeline(f.id, f.taskId, signal(), f.accepted).catch((cause: unknown) => cause);
 if (mode === "asset" || mode === "storyboard" || mode === "interrupted-handoff") {
  expect(result).toBe(true);
  expect(f.resume).toHaveBeenCalledExactlyOnceWith(f.taskId);
  expect(imageRequestForRecovery.mock.calls.length).toBeGreaterThan(0);
  expect((await f.entry.sessions.get(f.id))?.operations.at(-1)?.provider_calls).toEqual(operation.provider_calls);
 } else {
  expect(result).not.toBe(true);
  if (mode === "other-provider") expect(imageRequestForRecovery).not.toHaveBeenCalled();
  expect(f.resume).not.toHaveBeenCalled();
  expect(await f.entry.sessions.get(f.id)).toEqual(state);
 }
});

it("resumes the same approved native setup checkpoint without provider effects or replacement authority",async()=>{
 const f=await fixture(),before=(await f.entry.sessions.get(f.id))!,originalCheckpoint=structuredClone(f.checkpoint());
 expect(await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted)).toBe(true);
 expect(f.resume).toHaveBeenCalledExactlyOnceWith(f.taskId);expect(f.accepted).toHaveBeenCalledOnce();expect(f.starts()).toBe(1);expect(f.verifyInput).not.toHaveBeenCalled();
 const after=(await f.entry.sessions.get(f.id))!;
 expect(after.document).toEqual(before.document);expect(after.session.execution_policy).toEqual(before.session.execution_policy);expect(after.parent_allowance).toEqual(before.parent_allowance);
 expect(after.operations.at(-1)?.authorization).toEqual(before.operations.at(-1)?.authorization);expect(after.operations.at(-1)?.provider_calls).toBeUndefined();expect(f.checkpoint()).toEqual(originalCheckpoint);expect(await f.entry.originalAdmission(f.taskId)).toEqual(f.admission);
 expect(f.pins.at(-1)).toEqual({ids:[f.taskId],scope:"agent-interactive",options:{recoverySnapshot:f.snapshot}});
});

it.each(["cancel","provider-call","context","approval","missing-verifier"] as const)("leaves the original failed setup untouched across %s",async defect=>{
 const f=await fixture();
 if(defect==="cancel")await f.entry.cancel(f.taskId);
 if(defect==="context")f.setCheckpoint({...f.checkpoint(),context:{...f.checkpoint().context,verified:true}});
 if(defect==="approval"){const current=(await f.sessions.get(f.admission.source.kind==="approved_plan"?f.admission.source.bundle.agent_session_id:""))!;await f.sessions.save({...current,revision:current.revision+1,approval_id:"different_approval"},current.revision);}
 if(defect==="missing-verifier")delete f.dependencies.approved!.verifyResume;
 if(defect==="provider-call"){
  const state=(await f.entry.sessions.get(f.id))!,revision=state.revision;state.operations.at(-1)!.provider_calls=[{id:"uncertain_image",provider_task_id:f.taskId,capability:"image",request_digest:"c".repeat(64),provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status:"unknown",created_at:now,updated_at:now}];state.revision++;await f.entry.sessions.store.save(state,revision);
 }
 const before=(await f.entry.sessions.get(f.id))!,result=await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
 expect(result).not.toBe(true);expect(f.resume).not.toHaveBeenCalled();expect(f.accepted).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id)).toEqual(before);
});

it("rejects every recorded provider outcome at the original setup checkpoint",async()=>{
 const f=await fixture();
 for(const status of ["dispatched","failed","unknown","succeeded"] as const){
  const state=(await f.entry.sessions.get(f.id))!,revision=state.revision;
  state.operations.at(-1)!.provider_calls=[{id:"original_image",provider_task_id:f.taskId,capability:"image",request_digest:"c".repeat(64),provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status,created_at:now,updated_at:now,...(status==="succeeded"?{result_ref:resourceRefSchema.parse({schema_version:1,task_id:f.taskId,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)})}:{})}];state.revision++;await f.entry.sessions.store.save(state,revision);
  const before=(await f.entry.sessions.get(f.id))!,result=await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
  expect(result,status).not.toBe(true);expect(f.resume,status).not.toHaveBeenCalled();expect(f.accepted,status).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id),status).toEqual(before);
 }
});

it("rejects a same-task provider receipt retained under another stopped operation",async()=>{
 const f=await fixture(),state=(await f.entry.sessions.get(f.id))!,revision=state.revision;
 state.operations.unshift({...structuredClone(state.operations.at(-1)!),id:"another_stopped_operation",provider_calls:[{id:"other_owner_image",provider_task_id:f.taskId,capability:"image",request_digest:"c".repeat(64),provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status:"unknown",created_at:now,updated_at:now}]});state.revision++;await f.entry.sessions.store.save(state,revision);
 const before=(await f.entry.sessions.get(f.id))!,result=await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
 expect(result).not.toBe(true);expect(f.resume).not.toHaveBeenCalled();expect(f.accepted).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id)).toEqual(before);
});

it.each(["missing","changed"] as const)("rejects a %s original snapshot before reopening setup",async defect=>{
 const f=await fixture(),before=(await f.entry.sessions.get(f.id))!;
 f.dependencies.savedSnapshots!.loadForTask=async()=>defect==="missing"?undefined:{...f.snapshot,revision:f.snapshot.revision+1};
 const result=await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
 expect(result).not.toBe(true);expect(f.resume).not.toHaveBeenCalled();expect(f.accepted).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id)).toEqual(before);
});

it("requires the exact original run and pristine native checkpoint rather than a setup label",async()=>{
 const f=await fixture(),before=(await f.entry.sessions.get(f.id))!,baseRun=structuredClone(f.runs.get(f.taskId)!),baseCheckpoint=structuredClone(f.checkpoint());
 for(const defect of ["task","origin-session","origin-operation","run-version","checkpoint-task","checkpoint-pipeline","checkpoint-version","request-digest","original-request","stage","external-reference","context-task","context-input","context-snapshot","produced-result","prepared-style","unknown-context-field"]){
  const run=structuredClone(baseRun),checkpoint=structuredClone(baseCheckpoint);
  if(defect==="task")run.task_id="task_foreign";
  if(defect==="origin-session"&&run.origin?.kind==="creation")run.origin.task_session_id=`task_session_${"b".repeat(26)}`;
  if(defect==="origin-operation"&&run.origin?.kind==="creation")run.origin.operation_id="foreign_operation";
  if(defect==="run-version")run.pipeline_version="9.0.0";
  if(defect==="checkpoint-task")checkpoint.task_id="task_foreign";
  if(defect==="checkpoint-pipeline")checkpoint.pipeline_id="standard";
  if(defect==="checkpoint-version")checkpoint.pipeline_version="9.0.0";
  if(defect==="request-digest")checkpoint.request_sha256="e".repeat(64);
  if(defect==="original-request")checkpoint.original_request={...checkpoint.original_request!,input:{different:true}};
  if(defect==="stage"){checkpoint.completed_stage="setup_environment";checkpoint.next_stage="plan_storyboards";}
  if(defect==="external-reference")checkpoint.external_task_refs={image:"accepted_external"};
  if(defect==="context-task")checkpoint.context.task_id="task_foreign";
  if(defect==="context-input"){const input=shortDramaPipelineInputSchema.parse(checkpoint.context.input);input.work.id="foreign_work";checkpoint.context.input=z.record(z.string(),z.json()).parse(input);}
  if(defect==="context-snapshot")checkpoint.context.provider_snapshot={provider_snapshot_id:f.snapshot.snapshot_id,provider_snapshot_sha256:"e".repeat(64)};
  if(defect==="produced-result")checkpoint.context.screenplay={schema_version:1,task_id:f.taskId,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)};
  if(defect==="prepared-style")checkpoint.context.prepared_style={};
  if(defect==="unknown-context-field")checkpoint.context.unrecognized_result=true;
  f.runs.set(f.taskId,run);f.setCheckpoint(checkpoint);
  const result=await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
  expect(result,defect).not.toBe(true);expect(f.resume,defect).not.toHaveBeenCalled();expect(f.accepted,defect).not.toHaveBeenCalled();expect(await f.entry.sessions.get(f.id),defect).toEqual(before);
 }
});

it.each(["checkpoint","run","revision","provider-call","approval","snapshot","cancel","signal"] as const)("rechecks %s after setup recovery preflight before committing",async defect=>{
 const f=await fixture(),active=new AbortController(),approved=f.dependencies.approved!,verify=approved.verifyResume!;let checks=0;
 vi.spyOn(approved,"verifyResume").mockImplementation(async original=>{
  await verify(original);
  if(++checks!==1)return;
  if(defect==="checkpoint")f.setCheckpoint({...f.checkpoint(),updated_at:"2026-11-08T00:00:01.000Z"});
  if(defect==="run")f.runs.set(f.taskId,{...f.runs.get(f.taskId)!,updated_at:"2026-11-08T00:00:01.000Z"});
  if(defect==="revision"||defect==="provider-call"){
   const state=(await f.entry.sessions.get(f.id))!,revision=state.revision;
   if(defect==="provider-call")state.operations.at(-1)!.provider_calls=[{id:"concurrent_image",provider_task_id:f.taskId,capability:"image",request_digest:"c".repeat(64),provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status:"unknown",created_at:now,updated_at:now}];
   state.revision++;await f.entry.sessions.store.save(state,revision);
  }
  if(defect==="approval"){if(f.admission.source.kind!=="approved_plan")throw Error("approval");const current=(await f.sessions.get(f.admission.source.bundle.agent_session_id))!;await f.sessions.save({...current,revision:current.revision+1,approval_id:"concurrent_approval"},current.revision);}
  if(defect==="snapshot")f.dependencies.savedSnapshots!.loadForTask=async()=>undefined;
  if(defect==="cancel")await f.entry.cancel(f.taskId);
  if(defect==="signal")active.abort(Error("explicit stop"));
 });
 const result=await f.entry.resumePreparedPipeline(f.id,f.taskId,active.signal,f.accepted).catch((error:unknown)=>error);
 expect(result).not.toBe(true);expect(f.resume).not.toHaveBeenCalled();expect(f.accepted).not.toHaveBeenCalled();expect((await f.entry.sessions.get(f.id))!.operations.at(-1)?.status).not.toBe("running");
});


async function sealedProductionFixture(scenario: "refused"|"rate-limited"|"unknown"|"different receipt"|"changed checkpoint"|"unverified phase"|"before-video", projection=false){
  const f = await fixture("video", "standard");
  const state = (await f.entry.sessions.get(f.id))!, op = state.operations.at(-1)!;
  const snapshotDigest = f.admission.provider_snapshot!.digest;
  const document = videoCreationDocumentSchema.parse({...state.document, revision:state.document.revision+1});
  const phaseId = "original_production", requestDigest = f.admission.input_digest;
  const correlation = "correlation_" + "v".repeat(26), callId = "provider_" + hash({task_id:f.taskId,capability:"video",correlation_id:correlation}).slice(0,48);
  const mediaRequest = hash("approved video request");
  const refusal = {schema_version:1,kind:"creation-provider-submit-failure",call_id:callId,request_digest:mediaRequest,
   provider_task_id:f.taskId,provider_snapshot_digest:snapshotDigest,rejection:{schema_version:1,kind:"ark-video-submit-rejection",http_status:429,
    failure_class:"quota",phase:"submit",code:"RATE_LIMITED",retryable:true,...(projection?{retry_after_ms:86_400_000}:{}),...videoSelection,adapter:f.snapshot.profiles[0]!.adapter,correlation_id:correlation,
    request_digest:scenario==="different receipt"?hash("another shot"):mediaRequest,task_id:f.taskId}};
  const ref = resourceRefSchema.parse({schema_version:1,task_id:f.taskId,id:"res_"+"a".repeat(26),digest:hash(refusal)});
  const proxy = {schema_version:1,task_id:f.taskId,id:"art_"+"v".repeat(26),kind:"video",digest:hash("preview")};
  const preparation = {schema_version:1,status:"ready",phase_id:phaseId,request_digest:requestDigest,draft:document,draft_ref:ref,assessment_ref:ref,receipt_ref:ref,owner_id:"phase_owner",proxy};
  const checkpoint = pipelineCheckpointSchema.parse({...f.checkpoint(),completed_stage:"prepare_production",next_stage:"produce_assets",context:{...f.checkpoint().context,production_preparation:preparation}});
  const policy = defaultProductionPhasePolicy();
  const proof = {schema_version:1 as const,task_id:f.taskId,pipeline_operation_id:op.id,phase_id:phaseId,request_digest:requestDigest,checkpoint_digest:hash(checkpoint),
   owner_id:"phase_owner",owner_digest:hash("phase owner"),original_document_revision:state.document.revision,prepared_document_revision:document.revision,prepared_document_digest:hash(document)};
  const plan = buildProductionPlan({phase_id:phaseId,request_digest:requestDigest,checkpoint_digest:proof.checkpoint_digest,
   canonical:{schema_version:1,task_id:f.taskId,pipeline_id:"standard",context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,narration_requested:false,
    shots:document.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames,...(scenario==="before-video"?{visual_motion:{kind:"native_video" as const}}:{})}))},prepared:document,current:document,policy,
   target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:requestDigest,policy_digest:hash(policy),draft_digest:hash(document),targets:productionPhaseTargets(document)},
   parent_allowance_digest:hash(state.parent_allowance),feedback_event_ids:[]},hash);
  state.document=document;
  state.production_phase={proof,production:plan,checkpoint,publication_digest:hash("publication"),review:{id:phaseId,stage:"rough_cut",document_revision:document.revision,artifacts:[],summary:"Preview ready"}};
  op.provider_calls=[{id:callId,capability:"video",provider_task_id:f.taskId,provider_snapshot_digest:snapshotDigest,request_digest:mediaRequest,result_ref:ref,
   estimated_cost:{kind:"unknown"},status:scenario==="unknown"?"unknown":"failed",created_at:now,updated_at:now}];
  if(scenario==="before-video")op.provider_calls=[{...op.provider_calls[0]!,id:"text_plan",capability:"text",status:"succeeded"}];
  const error={...f.runs.get(f.taskId)!.error!,...(projection||scenario==="rate-limited"?{code:"PROVIDER_RATE_LIMITED" as const,retryable:true}:{})};
  op.outcome={status:"failed",error:{code:error.code,retryable:error.retryable}};
  f.runs.set(f.taskId,{...f.runs.get(f.taskId)!,error});
  await f.entry.sessions.store.save({...state,revision:state.revision+1},state.revision);
  f.setCheckpoint(scenario==="changed checkpoint"?{...checkpoint,context:{...checkpoint.context,title:"Edited"}}:checkpoint);
  const records=failedPreparationEvents(f.taskId);
  const stage=records.at(-2)!, end=records.at(-1)!;
  f.dependencies.events={read:async()=>[...records.slice(0,-2),taskEventRecordSchema.parse({...stage,event:{...stage.event,stage:"produce_assets"}}),taskEventRecordSchema.parse({...end,event:{...end.event,error}})]};
  f.dependencies.inputs={verify:async value=>{expect(value).toEqual(ref);},resolve:async value=>{expect(value).toEqual(ref);return{bytes:new TextEncoder().encode(JSON.stringify(refusal))};}};
  const verify=vi.fn(async()=>{if(scenario==="unverified phase")throw Error("Phase was not authenticated");return plan;});
  f.dependencies.productionPhase={verify};
  return {f,verify};
}

it.each(["refused", "rate-limited", "unknown", "different receipt", "changed checkpoint", "unverified phase", "before-video"] as const)(
 "continues sealed Standard production only with proven unaccepted calls (%s)", async scenario => {
  const {f,verify}=await sealedProductionFixture(scenario);
  const before=(await f.entry.sessions.get(f.id))!;
  let result:unknown;
  try { result=await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted); } catch(error) { result=error; }
  if(scenario==="refused"||scenario==="rate-limited"||scenario==="before-video"){
   if(result instanceof Error)throw result;
   expect(result).toBe(true);expect(verify).toHaveBeenCalled();expect(f.resume).toHaveBeenCalledExactlyOnceWith(f.taskId);
   expect((await f.entry.sessions.get(f.id))!.operations.at(-1)!.provider_calls).toEqual(before.operations.at(-1)!.provider_calls);
  }else{
   expect(result).not.toBe(true);expect(f.accepted).not.toHaveBeenCalled();expect(f.resume).not.toHaveBeenCalled();
   expect(await f.entry.sessions.get(f.id)).toEqual(before);
  }
 });

it.each(["media receipt","unsettled text","missing target","missing text receipt"] as const)(
 "keeps a Standard video preflight stopped with %s",async defect=>{
  const {f}=await sealedProductionFixture("before-video");
  const state=(await f.entry.sessions.get(f.id))!,op=state.operations.at(-1)!,call=op.provider_calls![0]!;
  if(defect==="media receipt")call.capability="video";
  if(defect==="unsettled text")call.status="unknown";
  if(defect==="missing target")for(const shot of state.production_phase!.production!.effective.shots)delete shot.visual_motion;
  if(defect==="missing text receipt")f.dependencies.inputs!.verify=async()=>{throw Error("resource_missing");};
  await f.entry.sessions.store.save({...state,revision:state.revision+1},state.revision);
  const before=await f.entry.sessions.get(f.id);
  const resumed=await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted).catch(()=>false);
  expect(resumed).toBe(false);expect(f.resume).not.toHaveBeenCalled();expect(f.accepted).not.toHaveBeenCalled();
  expect(await f.entry.sessions.get(f.id)).toEqual(before);
 });

it.each(["refused","unknown","different receipt","changed checkpoint","unverified phase"] as const)(
 "projects an original terminal rate limit from its receipt without dispatch or backoff (%s)", async scenario=>{
  const {f}=await sealedProductionFixture(scenario,true);
  const state=(await f.entry.sessions.get(f.id))!, op=state.operations.at(-1)!;
  op.status="unknown";
  op.outcome={status:"unknown",provider_receipt:f.taskId};
  await f.entry.sessions.store.save({...state,revision:state.revision+1},state.revision);
  const before=(await f.entry.sessions.get(f.id))!;
  const expected=scenario==="refused"?"failed":"unknown";
  expect(await f.entry.lookup(f.admission)).toMatchObject({status:expected,provider_receipt:f.taskId,...(expected==="failed"?{error:{code:"PROVIDER_RATE_LIMITED",retryable:true}}:{})});
  expect(await f.entry.reconcileTerminalProviderFailure(f.id,f.taskId,signal())).toBe(expected==="failed");
  const after=(await f.entry.sessions.get(f.id))!;
  expect(after.operations.at(-1)!).toMatchObject({status:expected,provider_calls:op.provider_calls,outcome:{status:expected,provider_receipt:f.taskId}});
  expect(after.revision).toBe(before.revision+(expected==="failed"?1:0));
  expect(await f.entry.reconcileTerminalProviderFailure(f.id,f.taskId,signal())).toBe(false);
  expect((await f.entry.sessions.get(f.id))!.revision).toBe(after.revision);
  if(expected==="failed"){
   const reads=vi.spyOn(f.dependencies.inputs!,"resolve");
   expect(await f.entry.lookup(f.admission)).toMatchObject({status:"failed",provider_receipt:f.taskId,error:{code:"PROVIDER_RATE_LIMITED",retryable:true}});
   expect(reads).not.toHaveBeenCalled();
  }
  expect(f.resume).not.toHaveBeenCalled();expect(f.starts()).toBe(1);
 });

it.each(["settled","new prepared plan","new dispatched plan","shared task","missing seal","different receipt","missing snapshot","accepted job","unsettled","wrong receipt","other live call"] as const)(
 "reads a retained storyboard after a settled Standard 429 only with original evidence (%s)", async scenario=>{
  const {f}=await sealedProductionFixture(scenario==="different receipt"?scenario:"rate-limited");
  const state=(await f.entry.sessions.get(f.id))!, operation=state.operations.at(-1)!;
  operation.outcome={status:"failed",provider_receipt:scenario==="wrong receipt"?"other":f.taskId,error:{code:"PROVIDER_RATE_LIMITED",retryable:true}};
  if(scenario==="unsettled")operation.status="unknown";
  if(scenario==="other live call")operation.provider_calls!.push({...operation.provider_calls![0]!,id:"another_submission",status:"dispatched"});
  const originalPhase=structuredClone(state.production_phase!);
  vi.spyOn(FilePipelineRunCompositionStore.prototype,"getProduction").mockResolvedValue(scenario==="missing seal"?undefined:{
   checkpoint:originalPhase.checkpoint,creation_seal:{phase:originalPhase}} as never);
  if(scenario==="new prepared plan"||scenario==="new dispatched plan"||scenario==="shared task"){
    const newer=structuredClone(operation);newer.id="new_plan";newer.status=scenario==="new prepared plan"?"prepared":"dispatched";
    delete newer.outcome;delete newer.provider_calls;delete newer.provider_receipt;delete state.production_phase;
    if(scenario==="shared task")newer.provider_receipt=f.taskId;
    state.operations.push(newer);
  }
  if(scenario==="missing snapshot")f.dependencies.savedSnapshots!.loadForTask=async()=>undefined;
  if(scenario==="accepted job")f.setCheckpoint({...f.checkpoint(),external_task_refs:{video:"accepted_job"}});
  const base={operation_id:"retained_intent",task_session_id:f.id,scope:"global",document:state.document,initial_message:"Revise the existing storyboard only",user_event_id:"director",
    original_owner:{source:"admission",operation_id:operation.id,identity_digest:f.admission.identity_digest}};
  const grant={...base,schema_version:2,created_at:now,identity_digest:hash(base)};
  vi.spyOn(FileCreationIntentStore.prototype,"get").mockResolvedValue(grant as never);
  const events=[{sequence:0,event_id:"cancel",document_revision:state.document.revision,payload:{type:"control.notice",text:"The user cancelled future progression."}},
   {sequence:1,event_id:"director",document_revision:state.document.revision,payload:{type:"user.message",text:base.initial_message}},
   {sequence:2,event_id:"intent",document_revision:state.document.revision,payload:{type:"control.notice",text:`Creation intent grant: ${grant.operation_id} ${grant.identity_digest}`}}];
  const authority=new DesktopCreationCompositionAuthority({admissions:f.entry.admissions,sessions:{get:async()=>state,getDocument:f.entry.sessions.store.getDocument.bind(f.entry.sessions.store)},
   checkpoints:f.dependencies.checkpoints,retainedRateLimit:f.dependencies,retainedIntent:{root:f.root,initializations:f.entry.initializations},
   journal:{readHead:async()=>({revision:3}),visit:async(_id:string,visit:(event:unknown)=>void)=>events.forEach(visit)},tasks:f.dependencies.tasks,workspaces:f.dependencies.workspaces} as never);
  const original=structuredClone(state);
  const observed=authority.resolveRetainedStoryboardOwner(operation.id,signal());
  if(scenario==="settled"||scenario==="new prepared plan"||scenario==="new dispatched plan")await expect(observed).resolves.toMatchObject({parent:{identity_digest:f.admission.identity_digest}});
  else await expect(observed).rejects.toThrow();
  expect(state).toEqual(original);expect(f.resume).not.toHaveBeenCalled();expect(f.accepted).not.toHaveBeenCalled();expect(f.starts()).toBe(1);
 });

it.each(["complete","foreign receipt","pending submission"] as const)("checks prior accepted results before projecting a refusal (%s)",async scenario=>{
 const {f}=await sealedProductionFixture("rate-limited",true);
 const state=(await f.entry.sessions.get(f.id))!,op=state.operations.at(-1)!;
 op.status="unknown";
 op.outcome={status:"unknown",provider_receipt:f.taskId};
 const call={...op.provider_calls![0]!,id:"prior_video",status:"succeeded" as const,request_digest:hash("prior request")};
 const output={adapter:f.snapshot.profiles[0]!.adapter,artifact:{schema_version:1,id:"art_"+"v".repeat(26),task_id:f.taskId,kind:"video",digest:hash("original video")},
  diagnostics:[],duration_seconds:5,height:1080,mime_type:"video/mp4",task_id:f.taskId,width:1920};
 const result={schema_version:1,kind:"creation-provider-result",call_id:scenario==="foreign receipt"?"different_call":call.id,request_digest:call.request_digest,
  provider_task_id:f.taskId,provider_snapshot_digest:call.provider_snapshot_digest,output:scenario==="pending submission"?{external_task_ref:"not-complete"}:output};
 call.result_ref=resourceRefSchema.parse({schema_version:1,task_id:f.taskId,id:"res_"+"b".repeat(26),digest:hash(result)});
 const previousResolve=f.dependencies.inputs!.resolve!;
 f.dependencies.inputs!.resolve=async(ref,active)=>ref.id===call.result_ref!.id?{bytes:new TextEncoder().encode(JSON.stringify(result))}:previousResolve(ref,active);
 op.provider_calls!.unshift(call);
 await f.entry.sessions.store.save({...state,revision:state.revision+1},state.revision);
 expect((await f.entry.lookup(f.admission)).status).toBe(scenario==="complete"?"failed":"unknown");
 expect(f.resume).not.toHaveBeenCalled();
});

it("continues the approved Standard storyboard under its original task before any provider dispatch",async()=>{
 const f=await fixture(false,"standard"),before=(await f.entry.sessions.get(f.id))!;
 const resumed=await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted);
 expect(resumed).toBe(true);
 expect(f.starts()).toBe(1);
 expect(f.accepted).toHaveBeenCalledOnce();
 expect(f.resume.mock.calls).toEqual([[f.taskId]]);
 const after=(await f.entry.sessions.get(f.id))!;
 expect(after.document).toEqual(before.document);
 expect(after.operations.map(row=>row.id)).toEqual(before.operations.map(row=>row.id));
});

it.each(["provider-call","external-reference","cancel","production-started","missing-events","foreign-events","checkpoint","context-snapshot","snapshot","approval","changed-work"] as const)("keeps an approved Standard run stopped on %s",async defect=>{
 const f=await fixture(false,"standard");
 if(defect==="provider-call"||defect==="cancel"){
  const state=(await f.entry.sessions.get(f.id))!,revision=state.revision,operation=state.operations.at(-1)!;
  if(defect==="provider-call")operation.provider_calls=[{id:"registered_video",provider_task_id:f.taskId,capability:"video",request_digest:"c".repeat(64),
   provider_snapshot_digest:f.admission.provider_snapshot!.digest,estimated_cost:{kind:"unknown"},status:"unknown",created_at:now,updated_at:now}];
  if(defect==="cancel")operation.cancel_requested_at=now;
  state.revision++;await f.entry.sessions.store.save(state,revision);
 }
 if(defect==="changed-work"){
  const state=(await f.entry.sessions.get(f.id))!,document=videoCreationDocumentSchema.parse(state.document);
  await f.entry.sessions.reviseDocument({task_session_id:f.id,expected_revision:state.revision,operation_id:"edit_after_failed_run",
   document:{...document,revision:document.revision+1,brief:{...document.brief,objective:"A changed work"}}});
 }
 if(defect==="external-reference")f.setCheckpoint({...f.checkpoint(),external_task_refs:{video:"upstream_job"}});
 if(defect==="checkpoint")f.setCheckpoint({...f.checkpoint(),request_sha256:"e".repeat(64)});
 if(defect==="snapshot")f.dependencies.savedSnapshots!.loadForTask=async()=>undefined;
 if(defect==="context-snapshot")f.setCheckpoint({...f.checkpoint(),context:{...f.checkpoint().context,
  provider_snapshot:{provider_snapshot_id:f.snapshot.snapshot_id,provider_snapshot_sha256:"e".repeat(64)}}});
 if(defect==="missing-events")delete f.dependencies.events;
 if(defect==="foreign-events")f.dependencies.events={read:async()=>failedPreparationEvents("task_another_run")};
 if(defect==="production-started"){
  const events=failedPreparationEvents(f.taskId),started=events.at(-2)!;
  events[events.length-2]=taskEventRecordSchema.parse({...started,event:{...started.event,stage:"produce_assets"}});
  f.dependencies.events={read:async()=>events};
 }
 if(defect==="approval"&&f.admission.source.kind==="approved_plan"){
  const reviewed=(await f.sessions.get(f.admission.source.bundle.agent_session_id))!;
  await f.sessions.save({...reviewed,revision:reviewed.revision+1,approval_id:"another_approval"},reviewed.revision);
 }
 const before=(await f.entry.sessions.get(f.id))!;
 const result=await f.entry.resumePreparedPipeline(f.id,f.taskId,signal(),f.accepted).catch((error:unknown)=>error);
 expect(result).not.toBe(true);expect(f.resume).not.toHaveBeenCalled();expect(f.accepted).not.toHaveBeenCalled();
 expect(await f.entry.sessions.get(f.id)).toEqual(before);
});
