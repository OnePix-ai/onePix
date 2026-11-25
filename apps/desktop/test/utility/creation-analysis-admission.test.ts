import {join,resolve} from "node:path";
import {expect,it} from "vitest";
import {creationAnalysisScopeSchema,DEFAULT_CREATION_ANALYSIS_LIMITS} from "@onepix/domain";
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
  const entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,metadata,tasks,workspaces,artifacts,analysisSnapshot:async()=>{snapshots++;return {snapshot};},kernel:{cancel:async()=>{},startWithAcceptance:forbidden},snapshots:{retainForTasks:forbidden}});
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

it("pins the current analysis models for a new authorization when the previous catalog contains a retired model", async () => {
  const { captureCreationAnalysisScope } = await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-analysis-authority.js");
  const { intentDigest } = await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-intent.js");
  const baseline = creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:forbidden}).state.current;
  const { snapshot_id: _id, ...body } = baseline;
  const selection = baseline.agent_defaults.planning!;
  const snapshot = createProviderConfigSnapshot({
    ...body, defaults: { vision: selection }, profiles: body.profiles.map(profile => ({
      ...profile, models: profile.models.map(model => ({
        ...model, capabilities: ["text", "vision"], input_modalities: ["text", "image"],
      })),
    })),
  });
  const retired = {
    ...snapshot, profiles: snapshot.profiles.map(profile => ({
      ...profile, models: [...profile.models, {
        ...profile.models[0]!, model_id: "retired-model", capabilities: ["realtime-speech"],
      }],
    })),
  };
  const scope = { kind: "global" as const };
  const task_session_id = `task_session_${"b".repeat(26)}`;
  const original = creationAnalysisScopeSchema.parse({
    schema_version: 1 as const, task_session_id, work_id: "analysis-work", scope,
    source_policy: "current-work-committed-snapshots" as const, modes: ["vision" as const],
    limits: DEFAULT_CREATION_ANALYSIS_LIMITS, selections: {},
    snapshot: { id: retired.snapshot_id, digest: intentDigest(retired), value: retired },
  });
  const authorization = {
    schema_version: 1 as const, execution_policy: { mode: "plan_review" as const },
    capabilities: ["asset.analysis" as const],
    budget: { max_calls: 8, cost_policy: { kind: "unknown_allowed" as const } },
    analysis: { schema_version: 1 as const, modes: ["vision" as const], limits: DEFAULT_CREATION_ANALYSIS_LIMITS },
  };
  const entry = { dependencies: { analysisSnapshot: async () => ({ snapshot }) } };
  const request = { task_session_id, work_id: original.work_id, scope, authorization, original };
  await expect(captureCreationAnalysisScope(entry, request)).resolves.toMatchObject({
    selections: { vision: selection }, snapshot: { id: snapshot.snapshot_id, value: snapshot },
  });
  expect(original.snapshot?.digest).toBe(intentDigest(original.snapshot?.value));
  await expect(captureCreationAnalysisScope(entry, { ...request, work_id: "different-work" })).rejects.toThrow("creation_analysis_original_scope_changed");
});

it("pins an automatically resolved vision model without adding a global default", async () => {
  const { captureCreationAnalysisProviderSnapshot, captureCreationAnalysisScope } = await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-analysis-authority.js");
  const baseline = creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:forbidden}).state.current;
  const { snapshot_id: _id, ...body } = baseline;
  const automaticVision = baseline.agent_defaults.planning!;
  const snapshot = createProviderConfigSnapshot({
    ...body, defaults: {}, profiles: body.profiles.map(profile => ({
      ...profile, models: [
        { ...profile.models[0]!, model_id: "pending", verified: false, capabilities: ["vision"], input_modalities: ["image"] },
        ...profile.models.map(model => ({
          ...model, capabilities: ["text", "vision"] as const, input_modalities: ["text", "image"] as const,
        })),
      ],
    })),
  });
  const authorization = {
    schema_version: 1 as const, execution_policy: { mode: "direct" as const },
    capabilities: ["asset.analysis" as const],
    budget: { max_calls: 8, cost_policy: { kind: "unknown_allowed" as const } },
    analysis: { schema_version: 1 as const, modes: ["vision" as const], limits: DEFAULT_CREATION_ANALYSIS_LIMITS },
  };
  const catalog = snapshot.profiles.flatMap(profile =>
    profile.models.map(model => ({ profile_id: profile.profile_id, alias: profile.alias, model })));
  const attempts: string[] = [];
  const entry = { dependencies: { analysisSnapshot: async (options: { automaticVision: boolean }) =>
    captureCreationAnalysisProviderSnapshot({
      snapshot,
      catalog: ["pending", "model-a", "model-b"].map(id => catalog.find(row => row.model.model_id === id)!),
      resolveVision(selection) {
        attempts.push(selection.model_id);
        if (selection.model_id !== automaticVision.model_id) throw Error("Vision adapter is unavailable");
        return { analyze: forbidden };
      },
    }, options),
  } };
  const scope = await captureCreationAnalysisScope(entry, {
    task_session_id: `task_session_${"c".repeat(26)}`,
    work_id: "analysis-work", scope: { kind: "global" }, authorization,
  });
  expect(scope?.selections.vision).toEqual(automaticVision);
  expect(scope?.snapshot?.value).toEqual(snapshot);
  expect(snapshot.defaults.vision).toBeUndefined();
  expect(attempts).toEqual(["model-a", "model-b"]);
});
