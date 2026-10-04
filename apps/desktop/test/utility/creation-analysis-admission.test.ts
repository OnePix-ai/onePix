import {join,resolve} from "node:path";
import {expect,it} from "vitest";
import {DEFAULT_CREATION_ANALYSIS_LIMITS} from "@onepix/domain";
import {FileTaskSessionStore,FsTaskStore,FsTaskWorkspaceStore,FsArtifactStore} from "@onepix/persistence";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters/snapshot";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {CreationTaskSessionService} from "../../src/utility/task-session/creation-service.js";
import {creationModelFixture} from "./creation-model-fixture.js";
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from "../../../../tests/support/configuration-cleanup-native-evidence.js";
const forbidden=():never=>{throw Error("Unrelated effect");};
it("pins requested analysis to the original initialization snapshot without retry default drift",async()=>{
 const evidence=await installCleanupNativeEvidence("analysis-authority",{evidence_root:resolve(".superpowers/sdd/2026-09-07-creation-resource-integration/asset-understanding/analysis-fixtures")});
 await runCleanupOwnerOperation(evidence,async()=>{
  const root=evidence.path,tasksRoot=join(root,"tasks"),clock={now:()=>new Date("2026-10-01T00:00:00.000Z")},metadata=new FileTaskSessionStore(root),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock);
  const original=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:forbidden}).state.current;
  const {snapshot_id:_id,...body}=original,selection=original.agent_defaults.planning!;
  const snapshot=createProviderConfigSnapshot({...body,profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:["text" as const,"vision" as const],input_modalities:["text" as const,"image" as const]}))})),defaults:{vision:selection}});
  let snapshots=0;
  const entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,metadata,tasks,workspaces,artifacts,analysisSnapshot:async()=>{snapshots++;return snapshot;},kernel:{cancel:async()=>{},startWithAcceptance:forbidden},snapshots:{retainForTasks:forbidden}});
  const service=new CreationTaskSessionService({entry,clock,metadata,planner:{approve:forbidden,cancel:forbidden,get:forbidden,plan:forbidden,recoverGenerate:forbidden,reject:forbidden}});
  const request={schema_version:1 as const,task_session_id:`task_session_${"b".repeat(26)}`,idempotency_key:`task_session_operation_${"b".repeat(26)}`,display_title:"Analyze local source",output_policy:"global" as const,creation_authorization:{schema_version:1 as const,execution_policy:{mode:"direct" as const},capabilities:["asset.analysis" as const,"creation.compose" as const],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed" as const}},analysis:{schema_version:1 as const,modes:["vision" as const],limits:{...DEFAULT_CREATION_ANALYSIS_LIMITS,max_duration_ms:30000}}}};
  await service.createAgent(request);
  const initial=(await entry.initializations.get(request.task_session_id))!;
  expect(initial.analysis_scope).toMatchObject({schema_version:1,task_session_id:request.task_session_id,work_id:initial.document.id,scope:{kind:"global"},modes:["vision"],limits:{...DEFAULT_CREATION_ANALYSIS_LIMITS,max_duration_ms:30000},snapshot:{id:snapshot.snapshot_id,value:snapshot},selections:{vision:selection}});
  expect((await service.get({schema_version:1,task_session_id:request.task_session_id})).creation_analysis?.limits.max_duration_ms).toBe(30000);
  entry.dependencies.analysisSnapshot=async()=>{snapshots++;throw Error("New defaults must not be captured by retry");};
  await service.createAgent(request);expect(snapshots).toBe(1);expect((await entry.initializations.get(request.task_session_id))!.analysis_scope).toEqual(initial.analysis_scope);
 },{deadline_ms:60000});
},80000);
