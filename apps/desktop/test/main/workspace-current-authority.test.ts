import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {mkdir,mkdtemp} from "node:fs/promises";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {canonicalCreationValue,CreationSessionService} from "@onepix/application";
import {creationInitializationSchema,creationIntentGrantSchema,creationJournalEventSchema,defaultCreationLocalToolPolicy,reduceCreationJournal,workspaceGrantAllows,type CreationJournalEventV2,type CreationJournalHeadV2} from "@onepix/agent-contracts";
import {taskSessionSchema} from "@onepix/domain";
import {FileAssetCatalogStore,FileAssetReferenceStore} from "@onepix/persistence";
import {FileAssetPublicationStore,FileCreationAdmissionStore,FileCreationInitializationStore,FileCreationIntentStore,FileCreationJournalStore,FileCreationModelPinStore,FileCreationSessionStore,FileCreationSourceAdoptionStore,FileSkillEvaluationTrialStore,FileTaskSessionStore,FileWorkspaceOperationStore,FileWorkspaceOwnerStore,FsTaskStore,FsTaskWorkspaceStore} from "@onepix/persistence";
import {ProjectFileServiceError} from "../../src/main/project-file-service.js";
import {assetAdoptionFixture} from "../../../../packages/application/test/asset-adoption-fixture.js";
import {WorkspaceAuthority,workspaceActionExpiresAt} from "../../src/main/workspace-authority.js";
import {creationModelIdentitySchema} from "../../src/utility/agent/runtime-factory.js";
import {creationModelFixture} from "../utility/creation-model-fixture.js";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {catalogFixture} from "../../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import {nativeEvidenceRoot} from "../../../../tests/support/configuration-cleanup-native-evidence.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const id=`task_session_${"c".repeat(26)}`,taskId=`task_${"c".repeat(26)}`,initialTime="2026-10-07T00:00:00.000Z";
const copy=JSON.parse(readFileSync(new URL("../../../../tests/fixtures/creator-copy-trial.json",import.meta.url),"utf8"));
afterEach(()=>vi.restoreAllMocks());
async function fixture(phase:"working"|"awaiting_review"|"completed"="working",intent=false,withTrial=false,legacy=false,assetProject?:string, references?: import("@onepix/domain").AssetVersionRefV1[]) {
 await mkdir(nativeEvidenceRoot(),{recursive:true});const root=await mkdtemp(join(nativeEvidenceRoot(),"workspace-current-authority-"));
 const clock={now:()=>new Date(initialTime)};let state:import("@onepix/application").CreationStateV2|undefined;
 const sessions=new CreationSessionService({store:{get:async()=>state,getDocument:async()=>state?.document,save:async value=>{state=value;return true;}},clock});
 await sessions.create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
 if(phase==="awaiting_review")await sessions.submitReview({task_session_id:id,operation_id:"review",expected_revision:0,stage:"brief",document_revision:0,artifacts:[],summary:"Review"});else{state!.session.phase=phase;if(phase==="completed")state!.session.current_stage="final";}
 const metadata=taskSessionSchema.parse({schema_version:1,task_session_id:id,kind:"agent",phase:"conversing",revision:0,created_at:initialTime,updated_at:initialTime,display_title:"Authority control",output_policy:"global",agent_session_ids:[],run_task_ids:[]});
 const {active_time:_active,max_model_calls:_models,...legacyPolicy}=defaultCreationLocalToolPolicy.schema_version===2?defaultCreationLocalToolPolicy:{...defaultCreationLocalToolPolicy,active_time:undefined,max_model_calls:undefined};
 const basePolicy=legacy?{...legacyPolicy,schema_version:1 as const,max_time_ms:300_000,max_tool_calls:64}:defaultCreationLocalToolPolicy;
 const local_tool_policy=references?{...basePolicy,asset_access:{...basePolicy.asset_access,references}}:assetProject?{...basePolicy,asset_access:{...basePolicy.asset_access,read_projects:[assetProject]}}:basePolicy;
 const initialInput={operation_id:"initial_owner",task_session_id:id,kind:"agent",scope:"global",display_title:metadata.display_title,output_policy:"global",document:state!.document,execution_policy:state!.session.execution_policy,resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:32,max_cost_microunits:0},local_tool_policy};
 const original=creationInitializationSchema.parse({...initialInput,schema_version:2,identity_digest:hash(initialInput),created_at:initialTime});
 const owner={...copy.owner,session_id:id,task_id:taskId,original_sha256:original.identity_digest,source_operation_id:original.operation_id};
 const rootDescriptor={root_identity:owner.root_identity,revision:owner.root_revision};
 vi.spyOn(FileCreationSessionStore.prototype,"get").mockImplementation(async()=>state);
 vi.spyOn(FileTaskSessionStore.prototype,"get").mockResolvedValue(metadata);
 vi.spyOn(FileCreationInitializationStore.prototype,"get").mockResolvedValue(original);
 vi.spyOn(FileCreationAdmissionStore.prototype,"get").mockResolvedValue(undefined);
 vi.spyOn(FileWorkspaceOwnerStore.prototype,"get").mockResolvedValue(owner);
 vi.spyOn(FsTaskWorkspaceStore.prototype,"loadSnapshot").mockResolvedValue({schema_version:1,task_id:taskId,created_at:initialTime,updated_at:initialTime,display_title:metadata.display_title,output_policy:"global"});
 vi.spyOn(FsTaskStore.prototype,"loadMetadata").mockResolvedValue({task_id:taskId,created_at:initialTime,status:"pending",input:{schema_version:1,kind:"creation-workspace",task_session_id:id,original_sha256:original.identity_digest}});
 const events:CreationJournalEventV2[]=[];let head:CreationJournalHeadV2|undefined;let now=Date.parse(initialTime);
 const append=(payload:unknown,time=now,eventId=`e${events.length}`)=>{const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:eventId,sequence:events.length,timestamp:new Date(time).toISOString(),stage:state!.session.current_stage,document_revision:state!.document.revision,payload});head=reduceCreationJournal(head,event);events.push(event);return event;};
 vi.spyOn(FileCreationJournalStore.prototype,"snapshot").mockImplementation(async()=>structuredClone({head,events}));
 vi.spyOn(FileCreationJournalStore.prototype,"visit").mockImplementation(async(_id,visit)=>{for(const e of events)visit(structuredClone(e));});
 vi.spyOn(FileCreationJournalStore.prototype,"readHead").mockImplementation(async()=>structuredClone(head));
 let execution=original as typeof original|import("@onepix/agent-contracts").CreationIntentGrantV2;
 if(intent){
  const input={...initialInput,operation_id:"new_authorized_intent",initial_message:"New authorized round",user_event_id:"intent_user",request_digest:hash("new form request"),original_metadata:metadata,original_owner:{source:"initialization",operation_id:original.operation_id,identity_digest:original.identity_digest},creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["creation.compose"],budget:{max_calls:32,cost_policy:{kind:"unknown_allowed"}}}};
  const grant=await new FileCreationIntentStore(root).save(creationIntentGrantSchema.parse({...input,schema_version:2,identity_digest:hash(input),created_at:initialTime}));
  execution=grant;append({type:"user.message",text:grant.initial_message},now,grant.user_event_id);
  append({type:"control.notice",text:`Creation intent grant: ${execution.operation_id} ${execution.identity_digest}`});
 }
 append({type:"continuation.start",continuation_id:"current",model_call_limit:8,tool_call_limit:8,...(local_tool_policy.schema_version===2?{active_time_policy:local_tool_policy.active_time}:{})});
 const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async()=>{throw Error("No model dispatch in authority unit");}}),lease=(await model.runtime.beginCreation())!;
 await new FileCreationModelPinStore({root,modelSchema:creationModelIdentitySchema}).save({schema_version:1,task_session_id:id,continuation_id:"current",original_owner_digest:execution.identity_digest,created_at:initialTime,model:lease.identity});lease.release();
 const commandAction=(tool:string,input:unknown,proofs:unknown[]=[],conversation_id?:string)=>{
  const continuation_id=head!.continuation!.continuation_id;
  const request=append({type:"model.request",continuation_id,...(conversation_id?{conversation_id}:{}),resource_catalog:catalogFixture(),applied_resources:proofs});
  const decision=append({type:"model.decision",continuation_id,...(conversation_id?{conversation_id}:{}),request_event_id:request.event_id,decision:{schema_version:2,type:"command",assistant_message:"Read requested state",tool:{id:tool,version:"1.0.0"},input}});
  return append({type:"action.intent",continuation_id,...(conversation_id?{conversation_id}:{}),decision_event_id:decision.event_id,operation_id:`op_${events.length}`});
 };
 let trial:typeof copy.trial|undefined;
 if(withTrial){
  trial={...copy.trial,admitted_at:initialTime,deadline_at:new Date(Date.parse(initialTime)+300000).toISOString(),task_session_id:id,continuation_id:"current",original_owner_digest:execution.identity_digest,document_revision:state!.document.revision,model_digest:lease.identity.model_digest};
  const action=commandAction("resources.skill.trial",{schema_version:1,ref:trial.candidate_ref});trial.action_event_id=action.event_id;trial.action_operation_id=action.payload.type==="action.intent"?action.payload.operation_id:"";
  append({type:"action.observation",continuation_id:"current",action_event_id:action.event_id,operation_id:trial.action_operation_id,status:"succeeded",output:{trial_id:trial.trial_id}});
  append({type:"assistant.response",continuation_id:"current",decision_event_id:action.payload.type==="action.intent"?action.payload.decision_event_id:"",text:"Trial admitted",verified_previews:[]});
  vi.spyOn(FileSkillEvaluationTrialStore.prototype,"read").mockImplementation(async()=>trial);
 }
 let conversation_id:string|undefined;
 if(phase!=="working"){
  append({type:"continuation.yield",continuation_id:"current",reason:"review"});const message=append({type:"user.message",text:"Read the retained note without changing this work"});conversation_id="feedback";
  append({type:"conversation.start",continuation_id:"current",conversation_id,binding:{message_event_id:message.event_id,message_sequence:message.sequence,message_digest:hash(message),state_revision:state!.revision,work_digest:hash(state!.document),scope_digest:hash({scope:"global",project_id:null}),review_digest:hash(state!.session.pending_review??null),policy_digest:hash(state!.session.execution_policy),model_digest:hash(lease.identity),phase}});
 }
 const files={workspaceRoot:vi.fn(async(_scope:import("@onepix/contracts").WorkspaceFileScopeV1)=>rootDescriptor),sourceStatus:vi.fn(async()=>({status:"present",sha256:"d".repeat(64),byte_count:4,identity:{kind:"native-file-id",identity:owner.root_identity}}))};
 const authority=(assetStorage?:ConstructorParameters<typeof WorkspaceAuthority>[0]["assetStorage"])=>new WorkspaceAuthority({root,tasksRoot:join(root,"tasks"),files:files as never,now:()=>now,...(assetStorage?{assetStorage}:{})});
 return{root,original,execution,owner,metadata,state:state!,events,append,commandAction,authority,files,trial,conversation_id,head:()=>head!,setNow:(value:number)=>{now=value;},now:()=>now};
}
it("refuses a late workspace revocation even when the journal has not changed",async()=>{
 const f=await fixture("working",false,false,true);
 const command={schema_version:1 as const,root_id:f.owner.root_id,operation:"write" as const,path:"onepix-output/task_previous/notes.txt",text:"updated output",expected_sha256:null};
 const action=f.commandAction("workspace.write",command);
 vi.mocked(FileCreationJournalStore.prototype.snapshot).mockImplementationOnce(async()=>{
  vi.mocked(FileWorkspaceOwnerStore.prototype.get).mockResolvedValue({...f.owner,revoked:true,revision:f.owner.revision+1});
  return structuredClone({head:f.head(),events:f.events});
 });
 await expect(f.authority().authenticate({session_id:id,action_id:action.event_id,command},"commit",new AbortController().signal)).rejects.toThrow("workspace_not_authorized");
});
it("[agent-perf] authorizes ordinary output writes while protecting media and enforcing explicit child denials",async()=>{
 const f=await fixture("working",false,false,true),command={schema_version:1 as const,root_id:f.owner.root_id,operation:"write" as const,path:"onepix-output/task_previous/notes.txt",text:"updated output",expected_sha256:null};
 const action=f.commandAction("workspace.write",command),authority=f.authority(),signal=new AbortController().signal;
 const binding=await authority.authenticate({session_id:id,action_id:action.event_id,command},"execute",signal);
 expect(FileCreationJournalStore.prototype.snapshot).toHaveBeenCalledTimes(1);
 expect(FileCreationJournalStore.prototype.visit).not.toHaveBeenCalled();
 expect(FileCreationJournalStore.prototype.readHead).toHaveBeenCalledTimes(1); // Final revocation fence.
 expect(workspaceGrantAllows(binding.grant,command,f.now())).toBe(true);
 expect(workspaceGrantAllows(binding.grant,{...command,path:"onepix-output/task_previous/media/notes.txt"},f.now())).toBe(false);
 expect(workspaceGrantAllows(binding.grant,{...command,path:"source.txt"},f.now())).toBe(false);
 f.owner.path_permissions=[{schema_version:1,path:command.path,write:false}];
 const denied=await authority.authenticate({session_id:id,action_id:action.event_id,command},"commit",signal);
 expect(workspaceGrantAllows(denied.grant,command,f.now())).toBe(false);
});

it.each(["query","adopt","export","impact"] as const)("limits a manually selected foreign material to exact read and adoption (%s)", async operation => {
 const {publication,manifest}=assetAdoptionFixture({kind:"project",project_id:`project_${"p".repeat(26)}`});
 const version=publication.version,signal=new AbortController().signal;
 const f=await fixture("working",false,false,false,undefined,[version]);
 const catalog=new FileAssetCatalogStore(f.root);
 await catalog.select(publication,manifest,0,signal);
 const binding={...publication.root_binding,root_id:"root_managed_assets",revision:0};
 const authority=f.authority({binding:async scope=>({...binding,scope})});
 const lookup=vi.spyOn(FileAssetPublicationStore.prototype,"findPublication").mockResolvedValue(publication);
 const command=operation==="query" ? {schema_version:1 as const,operation,query:{schema_version:1 as const,limit:10,cursor:null,required_views:[]}} :
   {schema_version:1 as const,operation,version};
 const action=f.commandAction(`assets.${operation}`,command);
 f.append({type:"execution.time.reserve",continuation_id:"current",call_event_id:action.event_id,kind:"tool",reserved_ms:60000});
 const admission=(read_version?:typeof version)=>authority.assetAdmission({session_id:id,action_id:action.event_id,command,read_version},signal);
 if(operation==="export"||operation==="impact"){
  await expect(admission()).rejects.toThrow("asset_source_scope_denied");
  expect(lookup).not.toHaveBeenCalled();
  return;
 }
 if(operation==="query"){
  await expect(admission()).resolves.toMatchObject({source_versions:[version],source_scopes:[{kind:"global"}]});
  for(const wrong of [{...version,asset_id:"sibling"},{...version,digest:"b".repeat(64)},{...version,revision:version.revision+1}]){
   await expect(admission(wrong)).rejects.toThrow("asset_source_scope_denied");
  }
  expect(lookup).not.toHaveBeenCalled();
 }
 await expect(admission(version)).resolves.toMatchObject({source_root:binding,source_scopes:[{kind:"global"}]});
 await expect(authority.assetDirectoryAdmission({session_id:id},signal)).resolves.toMatchObject({source_scopes:[{kind:"global"}]});
 if(operation==="query"){
  const changed={...manifest,asset:{...manifest.asset,revision:version.revision+1}};
  await catalog.select({...publication,version:{...changed.asset,digest:hash(changed)}},changed,1,signal);
 }else{
  await new FileAssetReferenceStore(f.root).setArchived(version,0,true,async()=>{});
 }
 await expect(admission(version)).rejects.toThrow("asset_source_scope_denied");
});

it("admits the exact centrally managed project asset without looking up its old workspace",async()=>{
 const project_id=`project_${"p".repeat(26)}`,f=await fixture("working",false,false,false,project_id);
 const sample=assetAdoptionFixture().publication,scope={kind:"project" as const,project_id};
 const version={...sample.version,scope};
 const publication={...sample,version,root_binding:{...sample.root_binding,scope}};
 const binding={...publication.root_binding,root_id:"root_managed_assets",revision:0};
 vi.spyOn(FileAssetPublicationStore.prototype,"findPublication").mockResolvedValue(publication);
 vi.spyOn(FileAssetPublicationStore.prototype,"loadLocation").mockResolvedValue({schema_version:1,version,revision:0,binding:publication.root_binding});
 f.files.workspaceRoot.mockRejectedValue(new ProjectFileServiceError("PROJECT_FILE_UNAVAILABLE"));
 const managedBinding=vi.fn(async()=>binding);
 const authority=f.authority({binding:managedBinding}),signal=new AbortController().signal;
 await expect(authority.assetDirectoryAdmission({session_id:id,read_version:version},signal)).resolves.toMatchObject({source_root:binding,source_scopes:[{kind:"global"},scope]});
 expect(f.files.workspaceRoot).not.toHaveBeenCalled();
 expect(managedBinding).toHaveBeenCalledOnce();
 await expect(authority.assetDirectoryAdmission({session_id:id,read_version:{...version,scope:{kind:"project",project_id:`project_${"x".repeat(26)}`}}},signal)).rejects.toThrow("asset_source_scope_denied");
 expect(managedBinding).toHaveBeenCalledOnce();
 f.owner.source_read_revoked=true;
 await expect(authority.assetDirectoryAdmission({session_id:id,read_version:version},signal)).rejects.toThrow("asset_source_scope_denied");
});

it("never looks up a workspace publication path when managed asset storage is unavailable", async () => {
 const f = await fixture(), publication = assetAdoptionFixture().publication;
 vi.spyOn(FileAssetPublicationStore.prototype, "findPublication").mockResolvedValue(publication);
 vi.spyOn(FileAssetPublicationStore.prototype, "loadLocation").mockResolvedValue({
  schema_version: 1, version: publication.version, revision: 0, binding: publication.root_binding,
 });
 vi.spyOn(FileAssetPublicationStore.prototype, "load").mockResolvedValue({intent:{manifest:{entries:[]}}} as never);
 const signal = new AbortController().signal;
 await expect(f.authority().assetDirectoryAdmission({ session_id: id, read_version: publication.version }, signal))
  .rejects.toThrow("asset_storage_unavailable");
 expect(f.files.workspaceRoot).not.toHaveBeenCalled();
});

it("keeps an authorized unavailable asset root distinct from revoked access and storage failure",async()=>{
 const project_id=`project_${"p".repeat(26)}`,f=await fixture("working",false,false,false,project_id);
 const sample=assetAdoptionFixture().publication,scope={kind:"project" as const,project_id};
 const version={...sample.version,scope},binding={...sample.root_binding,scope};
 vi.spyOn(FileAssetPublicationStore.prototype,"findPublication").mockResolvedValue({...sample,version,root_binding:binding});
 const managedBinding=vi.fn().mockRejectedValueOnce(Error("asset_root_unbound")).mockRejectedValueOnce(Error("original storage failure"));
 const authority=f.authority({binding:managedBinding});
 const read=()=>authority.assetDirectoryAdmission({session_id:id,read_version:version},new AbortController().signal);
 expect(await read()).toMatchObject({source_root_unavailable:true,source_scopes:[{kind:"global"},scope]});
 await expect(read()).rejects.toThrow("original storage failure");
 expect(f.files.workspaceRoot).not.toHaveBeenCalled();
 f.owner.source_read_revoked=true;
 await expect(read()).rejects.toThrow("asset_source_scope_denied");
});
it.each(["identity","revision","unavailable"] as const)("keeps managed asset access independent when the original workspace root becomes %s",async change=>{
 const f=await fixture(),sample=assetAdoptionFixture().publication;
 vi.spyOn(FileAssetPublicationStore.prototype,"findPublication").mockResolvedValue(sample);
 const binding={...sample.root_binding,root_id:"root_managed_assets"};
 f.files.workspaceRoot.mockImplementation(async()=>{
  if(change==="unavailable")throw new ProjectFileServiceError("PROJECT_FILE_UNAVAILABLE");
  return{root_identity:change==="identity"?"f".repeat(64):f.owner.root_identity,revision:f.owner.root_revision+(change==="revision"?1:0)};
 });
 const authority=f.authority({binding:async()=>binding}),signal=new AbortController().signal;
 expect(await authority.assetDirectoryAdmission({session_id:id},signal)).toMatchObject({source_scopes:[{kind:"global"}]});
 expect(await authority.assetDirectoryAdmission({session_id:id,read_version:sample.version},signal)).toMatchObject({source_root:binding,source_scopes:[{kind:"global"}]});
 await expect(authority.assetAdmission({session_id:id,action_id:"unissued",command:{schema_version:1,operation:"query",query:{schema_version:1,limit:1,cursor:null,required_views:[]}}},signal)).rejects.toThrow();
 expect(f.files.workspaceRoot).not.toHaveBeenCalled();
 f.owner.original_sha256="f".repeat(64);
 await expect(authority.assetDirectoryAdmission({session_id:id},signal)).rejects.toThrow("workspace_owner_mismatch");
});
// Independent current contracts and actual intent/model-pin stores; source facts are read-only
// ports. These tests perform no workspace mutation, imported-media copy or provider dispatch.
async function sourceFixture(operation:"adopt"|"refresh",legacy=false,beforeRefresh?:(f:Awaited<ReturnType<typeof fixture>>)=>Promise<void>){
 const f=await fixture("working",false,false,legacy),command={schema_version:1,operation:"import",root_id:f.owner.root_id,path:"candidate.png",expected_sha256:"d".repeat(64)};
 const imported=f.commandAction("workspace.import",command);if(imported.payload.type!=="action.intent")throw Error("Missing import action");
 const importId=hash({task_session_id:id,operation_id:imported.payload.operation_id});
 f.append({type:"action.observation",continuation_id:"current",action_event_id:imported.event_id,operation_id:imported.payload.operation_id,status:"succeeded",output:{}});
 f.append({type:"assistant.response",continuation_id:"current",decision_event_id:imported.payload.decision_event_id,text:"Source imported",verified_previews:[]});
 const resource={schema_version:1 as const,id:`res_${"d".repeat(26)}`,task_id:taskId,digest:command.expected_sha256};
 const originalImport={operation_id:importId,session_id:id,task_id:taskId,root_id:f.owner.root_id,root_identity:f.owner.root_identity,root_revision:0,action_id:imported.event_id,command_sha256:hash(command),binding_sha256:"e".repeat(64)};
 const receipt={schema_version:1 as const,operation_id:importId,binding_sha256:originalImport.binding_sha256,status:"committed" as const,resource,sha256:resource.digest,byte_count:4};
 vi.spyOn(FileWorkspaceOperationStore.prototype,"get").mockResolvedValue(originalImport as never);vi.spyOn(FileWorkspaceOperationStore.prototype,"getImport").mockResolvedValue(receipt as never);
 const adoptionId=`adoption_${"a".repeat(26)}`,source={schema_version:1,task_session_id:id,work_id:f.state.document.id,scope:f.owner.scope,task_id:taskId,original_owner_digest:f.original.identity_digest,root_id:f.owner.root_id,root_identity:f.owner.root_identity,root_revision:0,import_operation_id:importId,import_action_id:imported.event_id,import_command_digest:hash(command),import_binding_digest:originalImport.binding_sha256,relative_path:command.path,resource,byte_count:4,source_identity:{kind:"native-file-id",identity:f.owner.root_identity}};
 vi.spyOn(FileCreationSourceAdoptionStore.prototype,"get").mockResolvedValue({id:adoptionId,source,receipt:{artifact:{schema_version:1,id:`art_${"d".repeat(26)}`,task_id:taskId,kind:"image",digest:resource.digest}}} as never);
 await beforeRefresh?.(f);
 f.setNow(Date.parse(initialTime)+360000);
 const input=operation==="adopt"?{schema_version:1,import_operation_id:importId}:{schema_version:1,adoption_id:adoptionId,expected_revision:0};
 const action=f.commandAction(`creation.source.${operation}`,input);if(!legacy)f.append({type:"execution.time.reserve",continuation_id:"current",call_event_id:action.event_id,kind:"tool",reserved_ms:60000});
 const request={session_id:id,action_id:action.event_id,...input};
 const inspect=()=>operation==="adopt"?f.authority().sourceAdmission(request as never,new AbortController().signal):f.authority().sourceRefresh(request as never,new AbortController().signal);
 return {...f,inspect,action,request};
}
it.each(["adopt","refresh"] as const)("allows %s after review wall time using the authentic current reservation",async operation=>{
 const f=await sourceFixture(operation);
 expect(await f.inspect()).toMatchObject(operation==="adopt"?{original_owner_digest:f.original.identity_digest}:{status:"unchanged",revision:1});
 expect(await f.inspect()).toMatchObject(operation==="adopt"?{original_owner_digest:f.original.identity_digest}:{status:"unchanged"});
 const before=structuredClone(f.head());f.setNow(f.now()+60000);await expect(f.inspect()).rejects.toThrow(/workspace_time_expired|source_.*_stale/);expect(f.head()).toEqual(before);
});
it.each(["adopt", "refresh"] as const)("honors a source file read denial during %s before observing bytes", async operation => {
 const f = await sourceFixture(operation);
 f.owner.path_permissions = [{ schema_version: 1, path: "candidate.png", read: false }];
 if (operation === "adopt") await expect(f.inspect()).rejects.toThrow("source_adoption_not_authorized");
 else expect(await f.inspect()).toMatchObject({ status: "permission-revoked" });
 expect(f.files.sourceStatus).not.toHaveBeenCalled();
});
it.each(["global-revoked", "path-denied", "readable-exception"] as const)("checks effective permission before an unavailable source root: %s", async permission => {
 const f = await sourceFixture("refresh");
 f.owner.source_read_revoked = permission !== "path-denied";
 f.owner.path_permissions = permission === "global-revoked" ? [] : [{ schema_version: 1, path: "candidate.png", read: permission === "readable-exception" }];
 f.files.workspaceRoot.mockRejectedValue(Error("source root is offline"));
 expect(await f.inspect()).toMatchObject({ status: permission === "readable-exception" ? "unresolved" : "permission-revoked", path: "candidate.png", revision: 1 });
 expect(f.files.workspaceRoot).toHaveBeenCalledTimes(permission === "readable-exception" ? 1 : 0);
 expect(f.files.sourceStatus).not.toHaveBeenCalled();
});
it("refreshes an explicitly readable exception under a revoked source-read default", async () => {
 const f = await sourceFixture("refresh");
 f.owner.source_read_revoked = true;
 f.owner.path_permissions = [{ schema_version: 1, path: "candidate.png", read: true }];
 expect(await f.inspect()).toMatchObject({ status: "unchanged", path: "candidate.png", revision: 1 });
 expect(f.files.workspaceRoot).toHaveBeenCalledOnce(); expect(f.files.sourceStatus).toHaveBeenCalledOnce();
});
it("carries path overrides into authenticated and Skill grants while keeping reads and writes independent", async () => {
 const f = await fixture();
 f.owner.source_read_revoked = true;
 f.owner.path_permissions = [{ schema_version: 1, path: "notes.txt", write: true }];
 const input = { schema_version: 1, root_id: f.owner.root_id, operation: "write", path: "notes.txt", text: "note", expected_sha256: null };
 const action = f.commandAction("workspace.write", input);
 f.append({ type: "execution.time.reserve", continuation_id: "current", call_event_id: action.event_id, kind: "tool", reserved_ms: 60000 });
 const binding = await f.authority().authenticate({ session_id: id, action_id: action.event_id, command: input }, "execute", new AbortController().signal);
 expect(binding.grant).toMatchObject({ readable_prefixes: [], path_permissions: f.owner.path_permissions });
 const { workspaceGrantAllows } = await import("@onepix/agent-contracts");
 expect(workspaceGrantAllows(binding.grant, input as never, f.now())).toBe(true);
 expect(workspaceGrantAllows(binding.grant, { schema_version: 1, root_id: f.owner.root_id, operation: "read", path: "notes.txt", offset: 0, length: 4 }, f.now())).toBe(false);
 vi.spyOn(FsTaskWorkspaceStore.prototype, "load").mockResolvedValue({ schema_version: 1, task_id: taskId, created_at: initialTime, updated_at: initialTime, display_title: f.metadata.display_title, output_policy: "global" });
 expect(await f.authority().skillGrant(id)).toMatchObject({ path_permissions: f.owner.path_permissions });
 expect(await f.authority().viewGrant(id)).toMatchObject({ path_permissions: f.owner.path_permissions });
});
it.each(["adopt","refresh"] as const)("retains legacy %s expiry rather than renewing source authority",async operation=>{
 const f=await sourceFixture(operation,true);await expect(f.inspect()).rejects.toThrow(/source_.*_stale/);
});
it.each(["adopt","refresh"] as const)("rejects %s when its original deadline expires during source inspection",async operation=>{
 const f=await sourceFixture(operation);f.files.sourceStatus.mockImplementation(async()=>{f.setNow(f.now()+60000);return {status:"present",sha256:"d".repeat(64),byte_count:4,identity:{kind:"native-file-id",identity:f.owner.root_identity}};});
 await expect(f.inspect()).rejects.toThrow(/workspace_time_expired|source_.*_stale/);
});
it.each(["missing","mismatched","retained","settled","exhausted","message","revoked"] as const)("denies current source authority with %s evidence",async control=>{
 const f=await sourceFixture("adopt"),time=f.head().continuation!.execution_time!,reservation=time.reservations.at(-1)!;
 if(control==="missing")f.events.splice(f.events.findIndex(e=>e.payload.type==="execution.time.reserve"),1);
 if(control==="mismatched")reservation.reserved_at=new Date(f.now()+1).toISOString();
 if(control==="retained")reservation.retained=true;
 if(control==="settled"){reservation.elapsed_ms=0;time.charged_ms-=reservation.reserved_ms;}
 if(control==="exhausted"){time.policy.max_active_ms??=1800000;time.charged_ms=time.policy.max_active_ms+1;}
 if(control==="message")f.append({type:"user.message",text:"Stop now"});
 if(control==="revoked")f.owner.revoked=true;
 await expect(f.inspect()).rejects.toThrow(/workspace_time_|source_adoption_action_stale|source_adoption_not_authorized/);
 expect(f.files.sourceStatus).not.toHaveBeenCalled();
});
it.each(["awaiting_review","completed"] as const)("authenticates the exact activated new intent at %s with its original model pin",async phase=>{
 const f=await fixture(phase,true),input={schema_version:1,root_id:f.owner.root_id,operation:"read",path:"brief.txt",offset:0,length:4};
 const action=f.commandAction("workspace.read",input,[],f.conversation_id);f.append({type:"execution.time.reserve",continuation_id:"current",conversation_id:f.conversation_id,call_event_id:action.event_id,kind:"tool",reserved_ms:60000});
 const ownerBefore=structuredClone(f.owner),headBefore=structuredClone(f.head());
 expect((await f.authority().authenticate({session_id:id,action_id:action.event_id,command:input},"execute",new AbortController().signal)).grant.task_id).toBe(taskId);
 expect(f.owner).toEqual(ownerBefore);expect(f.head()).toEqual(headBefore);
});
it("authenticates a new-intent effect Skill trial without rebinding its immutable workspace owner",async()=>{
 const f=await fixture("awaiting_review",true,true),trial=f.trial!,input={schema_version:1,root_id:f.owner.root_id,operation:"read",path:`onepix-output/${taskId}/skill-trials/${trial.trial_id}/note.txt`,offset:0,length:21};
 const proof={schema_version:1,ref:trial.candidate_ref,page_digest:trial.page_digest,source:{kind:"skill_file",path:"SKILL.md"},offset:0,total_bytes:97,format:"text",completeness:"whole",trial_id:trial.trial_id};
 const action=f.commandAction("workspace.read",input,[proof],f.conversation_id);f.append({type:"execution.time.reserve",continuation_id:"current",conversation_id:f.conversation_id,call_event_id:action.event_id,kind:"tool",reserved_ms:60000});
 const before=structuredClone(f.owner);expect((await f.authority().authenticate({session_id:id,action_id:action.event_id,command:input},"execute",new AbortController().signal)).grant.task_id).toBe(taskId);expect(f.owner).toEqual(before);
});

it.each(["missing","foreign","changed","stale","revoked","work"] as const)("denies a new-intent workspace action with %s authority",async control=>{
 const f=await fixture("completed",true),input={schema_version:1,root_id:f.owner.root_id,operation:"read",path:"brief.txt",offset:0,length:4};
 const action=f.commandAction("workspace.read",input,[],f.conversation_id);f.append({type:"execution.time.reserve",continuation_id:"current",conversation_id:f.conversation_id,call_event_id:action.event_id,kind:"tool",reserved_ms:60000});
 if(control==="missing")vi.spyOn(FileCreationIntentStore.prototype,"get").mockResolvedValue(undefined);
 if(control==="foreign")vi.spyOn(FileCreationIntentStore.prototype,"get").mockResolvedValue({...f.execution,task_session_id:`task_session_${"d".repeat(26)}`} as never);
 if(control==="changed")vi.spyOn(FileCreationIntentStore.prototype,"get").mockResolvedValue({...f.execution,initial_message:"Changed scope"} as never);
 if(control==="stale")f.append({type:"user.message",text:"New message cannot renew this dispatch"});
 if(control==="revoked")f.owner.revoked=true;
 if(control==="work")f.state.document.brief.title="Unrelated work";
 await expect(f.authority().authenticate({session_id:id,action_id:action.event_id,command:input},"execute",new AbortController().signal)).rejects.toThrow();
});
it("keeps UNKNOWN lookup bound to the original activated intent and fixed reservation after later messages",async()=>{
 const f=await fixture("completed",true),input={schema_version:1,root_id:f.owner.root_id,operation:"read",path:"brief.txt",offset:0,length:4};
 const action=f.commandAction("workspace.read",input,[],f.conversation_id);if(action.payload.type!=="action.intent")throw Error("Missing action");
 f.append({type:"execution.time.reserve",continuation_id:"current",conversation_id:f.conversation_id,call_event_id:action.event_id,kind:"tool",reserved_ms:60000});
 f.append({type:"action.observation",continuation_id:"current",conversation_id:f.conversation_id,action_event_id:action.event_id,operation_id:action.payload.operation_id,status:"unknown",output:{reason:"Original outcome unknown"}});
 f.setNow(Date.parse(initialTime)+360000);const request={session_id:id,action_id:action.event_id,command:input},before=structuredClone(f.head());
 expect((await f.authority().authenticate(request,"lookup",new AbortController().signal)).grant.expires_at).toBe("2026-10-07T00:01:00.000Z");
 expect(f.head()).toEqual(before);await expect(f.authority().authenticate(request,"execute",new AbortController().signal)).rejects.toThrow("workspace_time_reservation_unavailable");
 f.append({type:"user.message",text:"An unrelated future round"});f.append({type:"control.notice",text:`Creation intent grant: unrelated ${"e".repeat(64)}`});
 const later=structuredClone(f.head());expect((await f.authority().authenticate(request,"lookup",new AbortController().signal)).grant.expires_at).toBe("2026-10-07T00:01:00.000Z");expect(f.head()).toEqual(later);
});


it.each(["valid","path-denied","path-denied-offline","original-denied","missing-observation","unknown","foreign-operation","foreign-receipt","future-observation","wrong-source-object","wrong-current-trash","history-unavailable","missing-source-identity","unknown-source-identity"] as const)("requires the exact prior successful observation and current native tail with %s evidence",async control=>{
 const transitions:{request:import("../../src/main/workspace-host.js").WorkspaceHostRequest;receipt:import("@onepix/agent-contracts").WorkspaceMutationReceiptV1 & {status:"committed"};operation:import("@onepix/persistence").WorkspaceOperationEvidence;observation:CreationJournalEventV2}[]=[];
 const f=await sourceFixture("refresh",false,async f=>{
   const store=new FileWorkspaceOperationStore(f.root),imported=await store.get("a".repeat(64));if(!imported)throw Error("Original import fixture missing");
   for(const kind of ["move","trash"] as const){
     const command={schema_version:1,root_id:f.owner.root_id,operation:kind,source_kind:"file",path:kind==="move"?"candidate.png":"moved.png",...(kind==="move"?{destination:"moved.png"}:{}),expected_sha256:"d".repeat(64)};
     const action=f.commandAction(`workspace.${kind}`,command);if(action.payload.type!=="action.intent")throw Error("Missing mutation action");
     const operation_id=hash({task_session_id:id,operation_id:action.payload.operation_id}),binding_sha256=hash({kind});
     const receipt={schema_version:1 as const,operation_id,binding_sha256,status:"committed" as const,sha256:"d".repeat(64),byte_count:4,...(kind==="trash"?{trash_operation_id:operation_id}:{})};
     const operation={...imported,operation_id,binding_sha256,action_id:action.event_id,command_sha256:hash(command)};
     const observation=f.append({type:"action.observation",continuation_id:"current",action_event_id:action.event_id,operation_id:action.payload.operation_id,status:"succeeded",output:receipt});
     f.append({type:"assistant.response",continuation_id:"current",decision_event_id:action.payload.decision_event_id,text:"Original transition observed",verified_previews:[]});
     transitions.push({request:{session_id:id,action_id:action.event_id,command},receipt,operation,observation});
   }
   vi.mocked(FileWorkspaceOperationStore.prototype.get).mockImplementation(async operation=>operation===imported.operation_id?imported:transitions.find(t=>t.operation.operation_id===operation)?.operation);
 });
 const first=transitions[0]!,event=f.events.find(e=>e.event_id===first.observation.event_id)!;
 if(control==="missing-observation")f.events.splice(f.events.indexOf(event),1);
 if(event.payload.type!=="action.observation")throw Error("Missing observation");
 if(control==="unknown")event.payload.status="unknown";
 if(control==="foreign-operation")event.payload.operation_id="another_original";
 if(control==="foreign-receipt"){
   const normalized=creationJournalEventSchema.parse({...event,payload:{...event.payload,output:{...first.receipt,binding_sha256:"f".repeat(64)}}});
   if(normalized.payload.type!=="action.observation")throw Error("Missing normalized observation");
   event.payload.output=normalized.payload.output;
   expect(event.payload.output).toEqual({...first.receipt,binding_sha256:"f".repeat(64)});
 }
 if(control==="future-observation")event.sequence=f.action.sequence+1;
 if(control==="missing-source-identity"||control==="unknown-source-identity"){
   expect(transitions.map(t=>t.request.command)).toEqual([expect.objectContaining({operation:"move"}),expect.objectContaining({operation:"trash"})]);
   expect(transitions.map(t=>t.observation.payload)).toEqual(transitions.map(t=>expect.objectContaining({type:"action.observation",status:"succeeded",output:t.receipt})));
   const saved=await new FileCreationSourceAdoptionStore(f.root).get(`adoption_${"a".repeat(26)}`);
   if(!saved)throw Error("Original source adoption fixture missing");
   expect(saved.source.source_identity).toEqual({kind:"native-file-id",identity:f.owner.root_identity});
   vi.mocked(FileCreationSourceAdoptionStore.prototype.get).mockResolvedValue({...saved,source:{...saved.source,source_identity:control==="missing-source-identity"?undefined:{kind:"unknown"}}});
 }
 let calls=0;
 if(control==="path-denied"||control==="path-denied-offline")f.owner.path_permissions=[{schema_version:1,path:"moved.png",read:false}];
 if(control==="path-denied-offline")f.files.workspaceRoot.mockRejectedValue(Error("source root is offline"));
 if(control==="original-denied")f.owner.path_permissions=[{schema_version:1,path:"candidate.png",read:false},{schema_version:1,path:"moved.png",read:true}];
 const authority=new WorkspaceAuthority({root:f.root,tasksRoot:join(f.root,"tasks"),files:f.files as never,now:f.now,observeOriginalMutations:async(requests,trash)=>{
   calls++;expect(requests).toEqual(transitions.map(t=>t.request));expect(trash).toBe(transitions[1]!.operation.operation_id);
   if(control==="history-unavailable")throw Error("No original native custody");
   return transitions.map((t,index)=>({operation_id:t.operation.operation_id,binding_sha256:t.operation.binding_sha256,owner:{session_id:id,task_id:taskId,action_id:t.request.action_id,command_sha256:t.operation.command_sha256},source_identity:control==="wrong-source-object"?"nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff":f.owner.root_identity,target_identity:f.owner.root_identity,operation:index===0?"move" as const:"trash" as const,path:index===0?"candidate.png":"moved.png",destination:index===0?"moved.png":null,trash_operation_id:null,receipt:t.receipt,witness:{schema_version:1 as const,custody_root_identity:f.owner.root_identity,custody_namespace_identity:f.owner.root_identity,record_identity:f.owner.root_identity,record_sha256:"e".repeat(64),operation_id:t.operation.operation_id,binding_sha256:t.operation.binding_sha256},current_trash:control!=="wrong-current-trash"&&index===1}));
 }});
 const result=await authority.sourceRefresh(f.request as never,new AbortController().signal);
 if(control==="valid"||control==="original-denied"){expect(result).toMatchObject({status:"missing",path:"moved.png",transitions:[{operation:"move"},{operation:"trash"}]});expect(calls).toBe(1);}
 else if(control==="path-denied"||control==="path-denied-offline"){expect(result).toMatchObject({status:"permission-revoked",path:"moved.png"});expect(calls).toBe(0);if(control==="path-denied-offline")expect(f.files.workspaceRoot).not.toHaveBeenCalled();}
 else {expect(result.status).toBe("unresolved");expect(result.transitions).toEqual([]);if(["missing-observation","unknown","foreign-operation","foreign-receipt","future-observation"].includes(control))expect(calls).toBe(0);}
 if(control==="missing-source-identity"||control==="unknown-source-identity"){expect(calls).toBe(0);expect(result.path).toBe("candidate.png");}
 expect(f.files.sourceStatus).not.toHaveBeenCalled();
});

// Authority units use the existing journal/trial fixture and explicit proof ports, never a native receipt claim.
it.each(["matching","missing-proof","foreign-owner","foreign-receipt","revoked","cancelled","changed-head","unknown-setup"] as const)("binds one original trial directory guard and rejects %s authority",async control=>{
 const f=await fixture("working",false,true,true),trial=f.trial!,scratch=`onepix-output/${taskId}/skill-trials/${trial.trial_id}`;
 const proof={schema_version:1,ref:trial.candidate_ref,page_digest:trial.page_digest,source:{kind:"skill_file",path:"SKILL.md"},offset:0,total_bytes:97,format:"text",completeness:"whole",trial_id:trial.trial_id};
 const setupCommand={schema_version:1,root_id:f.owner.root_id,operation:"mkdir",path:scratch},setupAction=f.commandAction("workspace.mkdir",setupCommand,[proof]);
 if(setupAction.payload.type!=="action.intent")throw Error("Missing original setup action");
 const setupBinding=await f.authority().authenticate({session_id:id,action_id:setupAction.event_id,command:setupCommand},"execute",new AbortController().signal);
 expect(setupBinding.trial_setup).toMatchObject({kind:"trial-directory-setup",path:scratch,owner:{action_id:setupAction.event_id}});expect(setupBinding.trial_setup_guard).toBeUndefined();
 const receipt={schema_version:1 as const,operation_id:setupBinding.operation_id,binding_sha256:"b".repeat(64),status:"committed" as const,sha256:null,byte_count:0 as const};
 f.append({type:"action.observation",continuation_id:"current",action_event_id:setupAction.event_id,operation_id:setupAction.payload.operation_id,status:control==="unknown-setup"?"unknown":"succeeded",output:receipt});
 if(control==="unknown-setup"){
  // UNKNOWN keeps the original action active. Enter an actual review conversation
  // around that outer action; never manufacture its terminal observation/response.
  const reviewService=new CreationSessionService({store:{get:async()=>f.state,getDocument:async()=>f.state.document,save:async next=>{Object.assign(f.state,next);return true;}},clock:{now:()=>new Date(f.now())}});
  await reviewService.submitReview({task_session_id:id,operation_id:"review_unknown_setup",expected_revision:f.state.revision,stage:f.state.session.current_stage,document_revision:f.state.document.revision,artifacts:[],summary:"Review while original setup is unresolved"});
  expect(f.state.session.phase).toBe("awaiting_review");
  const message=f.append({type:"user.message",text:"Inspect the unresolved trial setup before writing"});
  const pin=await new FileCreationModelPinStore({root:f.root,modelSchema:creationModelIdentitySchema}).get({task_session_id:id,continuation_id:"current",original_owner_digest:f.execution.identity_digest});
  if(!pin)throw Error("Missing original setup model pin");
  const conversation_id="unknown-setup-review";
  f.append({type:"conversation.start",continuation_id:"current",conversation_id,binding:{outer_action:{event_id:setupAction.event_id,operation_id:setupAction.payload.operation_id,digest:hash(setupAction)},message_event_id:message.event_id,message_sequence:message.sequence,message_digest:hash(message),state_revision:f.state.revision,work_digest:hash(f.state.document),scope_digest:hash({scope:"global",project_id:null}),review_digest:hash(f.state.session.pending_review??null),policy_digest:hash(f.state.session.execution_policy),model_digest:hash(pin.model),phase:"awaiting_review"}});
  const write={schema_version:1,root_id:f.owner.root_id,operation:"write",path:`${scratch}/note.txt`,text:"Original method proof",expected_sha256:null},action=f.commandAction("workspace.write",write,[proof],conversation_id);
  expect(f.head().continuation?.active_action?.event_id).toBe(setupAction.event_id);
  expect(f.head().continuation?.conversation?.active_action?.event_id).toBe(action.event_id);
  expect(f.events.filter(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===setupAction.event_id)).toEqual([expect.objectContaining({payload:expect.objectContaining({status:"unknown",output:receipt})})]);
  expect(f.events.reduce<CreationJournalHeadV2|undefined>((head,event)=>reduceCreationJournal(head,event),undefined)).toEqual(f.head());
  const nativeProof=vi.fn(async()=>{throw Error("Unknown setup must not reach native proof");}),savedProof=vi.fn(async()=>{throw Error("Unknown setup must not reach saved proof");}),ordinaryLookup=vi.fn(async()=>{throw Error("Unknown setup must not reach ordinary lookup");});
  const authority=new WorkspaceAuthority({root:f.root,tasksRoot:join(f.root,"tasks"),files:f.files as never,now:f.now,observeOriginalTrialSetup:nativeProof,readOriginalTrialSetup:savedProof,lookupOriginalMutation:ordinaryLookup});
  const before={head:structuredClone(f.head()),events:structuredClone(f.events),state:structuredClone(f.state),owner:structuredClone(f.owner)};
  await expect(authority.authenticate({session_id:id,action_id:action.event_id,command:write},"execute",new AbortController().signal)).rejects.toThrow("skill_trial_workspace_setup_missing");
  expect(nativeProof).not.toHaveBeenCalled();expect(savedProof).not.toHaveBeenCalled();expect(ordinaryLookup).not.toHaveBeenCalled();expect(f.files.sourceStatus).not.toHaveBeenCalled();
  expect({head:f.head(),events:f.events,state:f.state,owner:f.owner}).toEqual(before);
  return;
 }
 f.append({type:"assistant.response",continuation_id:"current",decision_event_id:setupAction.payload.decision_event_id,text:"Original setup completed",verified_previews:[]});
 const write={schema_version:1,root_id:f.owner.root_id,operation:"write",path:`${scratch}/note.txt`,text:"Original method proof",expected_sha256:null},action=f.commandAction("workspace.write",write,[proof]);
 const identity=f.owner.root_identity,witness={schema_version:1 as const,kind:"directory-setup-witness" as const,custody:{schema_version:1 as const,custody_root_identity:identity,custody_namespace_identity:identity,record_identity:identity,record_sha256:"d".repeat(64),operation_id:receipt.operation_id,binding_sha256:receipt.binding_sha256},root_identity:identity,path:scratch,target_identity:identity,parents:[],parent_identity:identity};
 const retained:import("../../src/main/workspace-host.js").NativeWorkspaceSetupProof={schema_version:1,kind:"historical-directory-setup-proof",guard:{schema_version:1,kind:"trial-directory-setup-guard",setup:setupBinding.trial_setup!,witness},receipt};
 let nativeReads=0,savedReads=0;
 const authority=new WorkspaceAuthority({root:f.root,tasksRoot:join(f.root,"tasks"),files:f.files as never,now:f.now,
  observeOriginalTrialSetup:async request=>{nativeReads++;expect(request).toEqual({session_id:id,action_id:setupAction.event_id,command:setupCommand});if(control==="missing-proof")throw Error("workspace_setup_unavailable");if(control==="foreign-owner")return {...retained,guard:{...retained.guard,setup:{...retained.guard.setup,owner:{...retained.guard.setup.owner,action_id:"foreign"}}}};if(control==="foreign-receipt")return {...retained,receipt:{...retained.receipt,binding_sha256:"e".repeat(64)}};if(control==="changed-head")f.append({type:"user.message",text:"Stop this action"});return retained;},
  readOriginalTrialSetup:async()=>{savedReads++;return retained;},lookupOriginalMutation:async()=>{throw Error("Ordinary mkdir lookup cannot prove completed setup after children");},
 });
 if(control==="revoked")f.owner.revoked=true;if(control==="cancelled")f.append({type:"continuation.cancel",continuation_id:"current",reason:"cancelled"});
 const request={session_id:id,action_id:action.event_id,command:write};
 if(control==="matching"){
  const before=structuredClone(f.head());expect((await authority.authenticate(request,"execute",new AbortController().signal)).trial_setup_guard).toEqual(retained.guard);expect(nativeReads).toBe(1);
  expect((await authority.authenticate(request,"commit",new AbortController().signal)).trial_setup_guard).toEqual(retained.guard);expect(nativeReads).toBe(1);expect(savedReads).toBe(1);expect(f.head()).toEqual(before);
  expect((await authority.authenticate(request,"lookup",new AbortController().signal)).trial_setup_guard).toEqual(retained.guard);expect(nativeReads).toBe(2);
 }else await expect(authority.authenticate(request,control==="cancelled"?"lookup":"execute",new AbortController().signal)).rejects.toThrow();
});


// Real authority/reducer, controlled persistence ports: no workspace mutation or invented completion receipt.
async function inheritedTimeFixture(explicitPolicy=false) {
 const f=await fixture("working",true);
 const policy=f.execution.local_tool_policy;
 if(policy?.schema_version!==2)throw Error("Expected a time ledger");
 const first=f.append({type:"model.request",continuation_id:"current",resource_catalog:catalogFixture(),applied_resources:[]});
 f.append({type:"execution.time.reserve",continuation_id:"current",call_event_id:first.event_id,kind:"model",reserved_ms:10000});
 f.append({type:"execution.time.settle",continuation_id:"current",call_event_id:first.event_id,elapsed_ms:2345});
 f.append({type:"model.failure",continuation_id:"current",request_event_id:first.event_id,message:"Planner quota exhausted"});
 f.append({type:"continuation.cancel",continuation_id:"current",reason:"cancelled"});
 const limits={model_call_limit:8,tool_call_limit:8};
 f.append({type:"continuation.start",continuation_id:"switched",quota_from_continuation_id:"current",...limits});
 f.append({type:"continuation.yield",continuation_id:"switched",reason:"execution_interrupted"});
 const continuation_id="resumed";
 const start=f.append({type:"continuation.start",continuation_id,quota_from_continuation_id:"switched",...limits,
   ...(explicitPolicy?{active_time_policy:policy.active_time}:{})});
 const command={schema_version:1,root_id:f.owner.root_id,operation:"read",path:"brief.txt",offset:0,length:4};
 const raw=f.commandAction("workspace.read",command);
 if(raw.payload.type!=="action.intent")throw Error("Missing read");
 const action={...raw,payload:raw.payload};
 f.append({type:"execution.time.reserve",continuation_id,call_event_id:action.event_id,kind:"tool",reserved_ms:60000});
 return {...f,action,start,request:{session_id:id,action_id:action.event_id,command},continuation_id,limits};
}
it.each([false,true])("preserves the read deadline and previous charges across inherited planners (explicit policy %s)",async explicit=>{
 const f=await inheritedTimeFixture(explicit),signal=new AbortController().signal;
 const before=structuredClone(f.head()),history=structuredClone(f.events),authority=f.authority();
 expect(before.continuation).toMatchObject({model_calls:2,tool_calls:1,execution_time:{charged_ms:62345}});
 const binding=await authority.authenticate(f.request,"execute",signal);
 expect(binding.grant.expires_at).toBe("2026-10-07T00:01:00.000Z");
 expect(await authority.authenticate(f.request,"commit",signal)).toEqual(binding);
 f.owner.revoked=true;
 await expect(authority.authenticate(f.request,"execute",signal)).rejects.toThrow("workspace_not_authorized");
 f.owner.revoked=false;
 f.setNow(Date.parse(initialTime)+60000);
 await expect(authority.authenticate(f.request,"execute",signal)).rejects.toThrow("workspace_time_expired");
 expect(f.head()).toEqual(before);
 expect(f.events).toEqual(history);
 const {continuation_id,action}=f;
 f.append({type:"execution.time.settle",continuation_id,call_event_id:action.event_id,elapsed_ms:3000});
 f.append({type:"action.observation",continuation_id,action_event_id:action.event_id,operation_id:action.payload.operation_id,status:"succeeded",output:{text:"read"}});
 f.append({type:"assistant.response",continuation_id,decision_event_id:action.payload.decision_event_id,text:"Read complete",verified_previews:[]});
 f.append({type:"continuation.finish",continuation_id,reason:"done"});
 f.append({type:"continuation.start",continuation_id:"later",...f.limits});
 expect(await authority.authenticate(f.request,"lookup",signal)).toEqual(binding);
 await expect(authority.authenticate(f.request,"execute",signal)).rejects.toThrow("workspace_action_stale");
});
it.each([false,true])("rejects broken inherited planning chains even when a live ledger still has a matching policy (explicit policy %s)",async explicit=>{
 const f=await inheritedTimeFixture(explicit);
 for (const defect of ["unknown","skip","different-policy","different-limits","missing-policy","foreign","forged","reset","intent","detached"] as const) {
  const events=structuredClone(f.events);
  const [original,switched,start]=events.filter(e=>e.payload.type==="continuation.start");
  if(original?.payload.type!=="continuation.start"||switched?.payload.type!=="continuation.start"||
     start?.payload.type!=="continuation.start"||!original.payload.active_time_policy)throw Error("Missing starts");
  if(defect==="unknown")switched.payload.quota_from_continuation_id="stranger";
  if(defect==="skip")start.payload.quota_from_continuation_id="current";
  if(defect==="different-policy")switched.payload.active_time_policy={...original.payload.active_time_policy,max_dispatch_ms:30000};
  if(defect==="different-limits")switched.payload.tool_call_limit=9;
  if(defect==="missing-policy")delete original.payload.active_time_policy;
  if(defect==="foreign")switched.task_session_id=`task_session_${"x".repeat(26)}`;
  if(defect==="reset")delete switched.payload.quota_from_continuation_id;
  if(defect==="intent")events[start.sequence-1]!.payload={type:"control.notice",text:"Creation intent grant: other"};
  const presented=structuredClone(start);
  if(defect==="forged")presented.event_id="other";
  if(defect==="detached" && presented.payload.type==="continuation.start"){
   delete presented.payload.quota_from_continuation_id;
   presented.payload.active_time_policy=original.payload.active_time_policy;
  }
  expect(()=>workspaceActionExpiresAt(f.execution,presented,f.action,events,f.head(),"execute",f.now()),defect).toThrow();
 }
});
async function historicalTimeFixture(outcome:"settled"|"retained"="settled",legacy=false){
 const f=await fixture("working",false,false,legacy);
 const command={schema_version:1,root_id:f.owner.root_id,operation:"read",path:"brief.txt",offset:0,length:4};
 const rawAction=f.commandAction("workspace.read",command);
 if(rawAction.payload.type!=="action.intent")throw Error("Missing original workspace action");
 const action={...rawAction,payload:rawAction.payload};
 const start=f.events.find(event=>event.payload.type==="continuation.start")!;
 const policy=f.execution.local_tool_policy;
 if(policy?.schema_version===2)f.append({type:"execution.time.reserve",continuation_id:"current",call_event_id:action.event_id,kind:"tool",reserved_ms:60000});
 const request={session_id:id,action_id:action.event_id,command};
 const originalBinding=await f.authority().authenticate(request,"execute",new AbortController().signal);
 if(outcome==="settled"){
  if(policy?.schema_version===2)f.append({type:"execution.time.settle",continuation_id:"current",call_event_id:action.event_id,elapsed_ms:200});
  f.append({type:"action.observation",continuation_id:"current",action_event_id:action.event_id,operation_id:action.payload.operation_id,status:"succeeded",output:{text:"Retained original read"}});
  f.append({type:"assistant.response",continuation_id:"current",decision_event_id:action.payload.decision_event_id,text:"Original read completed",verified_previews:[]});
 }else f.append({type:"action.observation",continuation_id:"current",action_event_id:action.event_id,operation_id:action.payload.operation_id,status:"unknown",output:{reason:"Original result unavailable"}});
 const originalHead=structuredClone(f.head());
 f.append(outcome==="settled"?{type:"continuation.finish",continuation_id:"current",reason:"Finished original round"}:{type:"continuation.cancel",continuation_id:"current",reason:"Retain original unknown without replay"});
 f.setNow(Date.parse(initialTime)+360000);
 f.append({type:"continuation.start",continuation_id:"later",model_call_limit:8,tool_call_limit:8,...(policy?.schema_version===2?{active_time_policy:policy.active_time}:{})});
 const laterRequest=f.append({type:"model.request",continuation_id:"later",resource_catalog:catalogFixture(),applied_resources:[]});
 if(policy?.schema_version===2)f.append({type:"execution.time.reserve",continuation_id:"later",call_event_id:laterRequest.event_id,kind:"model",reserved_ms:90000});
 return {...f,action,start,request,originalBinding,originalHead};
}
it.each(["settled","retained"] as const)("historical lookup preserves the original %s deadline across a new continuation without replay",async outcome=>{
 const f=await historicalTimeFixture(outcome),before=structuredClone(f.head()),eventsBefore=structuredClone(f.events);
 expect(before.continuation).toMatchObject({continuation_id:"later",execution_time:{charged_ms:90000,reservations:[{kind:"model",reserved_ms:90000}]}});
 const binding=await f.authority().authenticate(f.request,"lookup",new AbortController().signal);
 expect(binding).toEqual(f.originalBinding);expect(binding.grant.expires_at).toBe("2026-10-07T00:01:00.000Z");
 expect(f.head()).toEqual(before);expect(f.events).toEqual(eventsBefore);
 for(const phase of ["execute","commit"] as const){
  await expect(f.authority().authenticate(f.request,phase,new AbortController().signal)).rejects.toThrow("workspace_action_stale");
  expect(()=>workspaceActionExpiresAt(f.execution,f.start,f.action,f.events,f.originalHead,phase,f.now())).toThrow("workspace_time_reservation_unavailable");
 }
 expect(f.files.sourceStatus).not.toHaveBeenCalled();
});
it("historical lookup retains the explicit v1 deadline across later continuation time",async()=>{
 const f=await historicalTimeFixture("settled",true),before=structuredClone(f.head());
 const binding=await f.authority().authenticate(f.request,"lookup",new AbortController().signal);
 expect(binding).toEqual(f.originalBinding);
 expect(binding.grant.expires_at).toBe("2026-10-07T00:05:00.000Z");
 expect(f.head()).toEqual(before);
});
it.each(["missing-reserve","duplicate-reserve","foreign-action","foreign-continuation","foreign-conversation","foreign-policy","oversettled","head-sum","head-reservation","missing-start","forged-start","forged-action","duplicate-id"] as const)("historical lookup refuses %s original evidence without granting a new budget",async control=>{
 const f=await historicalTimeFixture(),reserve=f.events.find(event=>event.payload.type==="execution.time.reserve"&&event.payload.call_event_id===f.action.event_id)!;
 let start=f.start,action=f.action;
 if(control==="missing-reserve")f.events.splice(f.events.indexOf(reserve),1);
 if(control==="duplicate-reserve")f.events.splice(f.events.indexOf(reserve)+1,0,structuredClone(reserve));
 if(reserve.payload.type!=="execution.time.reserve")throw Error("Missing original reservation");
 if(control==="foreign-action")reserve.payload.call_event_id="foreign_action";
 if(control==="foreign-continuation")reserve.payload.continuation_id="later";
 if(control==="foreign-conversation")reserve.payload.conversation_id="foreign_conversation";
 if(control==="foreign-policy"){
  if(f.start.payload.type!=="continuation.start"||!f.start.payload.active_time_policy)throw Error("Missing original policy");
  f.start.payload.active_time_policy.max_active_ms=(f.start.payload.active_time_policy.max_active_ms??1800000)-1;
 }
 if(control==="oversettled"){
  const settled=f.events.find(event=>event.payload.type==="execution.time.settle"&&event.payload.call_event_id===f.action.event_id)!;
  if(settled.payload.type!=="execution.time.settle")throw Error("Missing original settlement");settled.payload.elapsed_ms=60001;
 }
 if(control==="head-sum")f.head().continuation!.execution_time!.charged_ms++;
 if(control==="head-reservation")f.head().continuation!.execution_time!.reservations[0]!.reserved_at="2026-10-07T00:06:00.001Z";
 if(control==="missing-start")f.events.splice(f.events.indexOf(f.start),1);
 if(control==="forged-start")start={...f.start,timestamp:"2026-10-07T00:00:00.001Z"};
 if(control==="forged-action")action={...f.action,timestamp:"2026-10-07T00:00:00.001Z"};
 if(control==="duplicate-id")f.events.at(-1)!.event_id=f.action.event_id;
 const before=structuredClone(f.head()),eventsBefore=structuredClone(f.events);
 expect(()=>workspaceActionExpiresAt(f.execution,start,action,f.events,f.head(),"lookup",f.now())).toThrow();
 expect(f.head()).toEqual(before);expect(f.events).toEqual(eventsBefore);
 expect(f.files.sourceStatus).not.toHaveBeenCalled();
});
it("historical lookup does not turn an expired current reservation into execute or commit authority",async()=>{
 const f=await fixture(),command={schema_version:1,root_id:f.owner.root_id,operation:"read",path:"brief.txt",offset:0,length:4};
 const action=f.commandAction("workspace.read",command);f.append({type:"execution.time.reserve",continuation_id:"current",call_event_id:action.event_id,kind:"tool",reserved_ms:60000});
 f.setNow(Date.parse(initialTime)+60000);const request={session_id:id,action_id:action.event_id,command},before=structuredClone(f.head());
 expect((await f.authority().authenticate(request,"lookup",new AbortController().signal)).grant.expires_at).toBe("2026-10-07T00:01:00.000Z");
 for(const phase of ["execute","commit"] as const)await expect(f.authority().authenticate(request,phase,new AbortController().signal)).rejects.toThrow("workspace_time_expired");
 expect(f.head()).toEqual(before);
});

it("allows only the original pending import to finish inside its retained time reservation",async()=>{
 const f=await fixture("working",false,false,false),signal=new AbortController().signal;
 const command={schema_version:1,root_id:f.owner.root_id,operation:"import",path:"film.mp4",expected_sha256:"d".repeat(64)};
 const action=f.commandAction("workspace.import",command);
 if(action.payload.type!=="action.intent")throw Error("Missing original action");
 const request={session_id:id,action_id:action.event_id,command};
 f.append({type:"execution.time.reserve",continuation_id:"current",call_event_id:action.event_id,kind:"tool",reserved_ms:60000});
 const initial=await f.authority().authenticate(request,"execute",signal);
 await expect(f.authority().authenticate(request,"resume-import",signal)).rejects.toThrow();
 f.append({type:"action.observation",continuation_id:"current",action_event_id:action.event_id,operation_id:action.payload.operation_id,status:"unknown",output:{reason:"Original local receipt unavailable"}});
 await expect(f.authority().authenticate(request,"execute",signal)).rejects.toThrow("workspace_time_reservation_unavailable");
 await expect(f.authority().authenticate(request,"resume-import",signal)).resolves.toEqual(initial);
 const control={schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"e".repeat(26)}`,expected_revision:0,document_revision:action.document_revision};
 f.append({type:"control.notice",restart_recovery:true,text:`Continue creation: ${canonicalCreationValue(control)}`},f.now(),`control_${hash(control.operation_id)}`);
 await expect(f.authority().authenticate(request,"resume-import",signal)).resolves.toEqual(initial);
 f.setNow(Date.parse(initialTime)+60000);
 await expect(f.authority().authenticate(request,"resume-import",signal)).rejects.toThrow("workspace_time_expired");
 await expect(f.authority().authenticate(request,"lookup",signal)).resolves.toEqual(initial);
 f.setNow(Date.parse(initialTime)+500);
 f.append({type:"control.notice",restart_recovery:true,text:"Continue with a different source"});
 await expect(f.authority().authenticate(request,"resume-import",signal)).rejects.toThrow("workspace_action_stale");
});
