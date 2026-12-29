import { assertCreationContinuityGraph, currentTaskComposition, requireVideoCreationDocument } from "@onepix/domain";
import { createOnePixUserDataLayoutFromRoot, onePixPathFlavorForPlatform } from "../../../../packages/node-engine/src/internal/shared/onepix-user-data-layout.js";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";
import { schemaPlanningSelectionFixture } from "../../../../tests/support/configuration-cleanup-planning-fixtures.js";
import { projectTaskSessionActivity, taskSessionCreateAgentRequestSchema, taskSessionGenerateRequestSchema, type TaskSessionGenerateRequestV1 } from "@onepix/contracts";
import { assetPreparationDocumentSchema, seriesCreationDocumentSchema, videoCreationDocumentSchema, artifactRefSchema, resourceRefSchema, assetPreparationPlanSchema, assetViewRecipeSchema, pipelineRequestSchema, previewRefSchema, templateBundleRefSchema, defaultTaskCreationDraft } from "@onepix/domain";
import { sourcePage } from "../../../../packages/agent-contracts/test/creation-source-fixture.js";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import { creationAdmissionAuthorization, creationAdmissionIdentity, creationAdmissionSchema, creationAppliedResourceProof, creationIntentGrantSchema, creationJournalEventSchema } from "@onepix/agent-contracts";
import { AgentCommandRegistry, CreationRunner, runAgentCli } from "@onepix/agent-execution";
import { canonicalCreationValue, createAssetBasedInput, createStandardInput, CreationModelNotDispatchedError, CreationOperationService } from "@onepix/application";
import { catalogFixture } from "../../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, it as originalIt, vi } from "vitest";
import { deleteAgentRecord, recordFileName } from "../../../../packages/persistence/src/agent-record-file.js";
import {creationArchivedPhaseFixture} from "../../../../packages/persistence/test/creation-archived-phase-fixture.js";
import { FileTaskSessionStore, FileCreationIntentStore, FsHistoryDeletion, FsTaskStore } from "@onepix/persistence";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import * as adapter from "../../src/utility/task-session/creation-service.js";
const roots: string[] = [];
originalIt.each(["approved_plan","stage"] as const)("suppresses the %s automatic completion follow-up after local-only recovery",async source=>{
 const taskId="task_local_delivery",id=`task_session_${"a".repeat(26)}`,operationId="original_drama";
 const admission={task_id:taskId,operation_id:operationId,source:{kind:source,continuation_id:"original-continuation",action_event_id:"original-action"}};
 let locallyRecovered=true;
 const isLocalProductionRecovery=vi.fn(async()=>locallyRecovered),recover=vi.fn(async()=>({status:"succeeded"}));
 const entry={isLocalProductionRecovery,controller:{recover},recoveryAdmission:()=>undefined,admissions:{get:async()=>admission},
  sessions:{get:async()=>({session:{phase:"working"},operations:[{id:operationId}]})},
  journal:{readHead:async()=>({continuation:{status:"active",continuation_id:"original-continuation",active_action:{operation_id:operationId}}}),
   visit:async(_id:string,record:(event:unknown)=>void)=>record({sequence:1,event_id:"original-action",payload:{type:"action.intent"}})}};
 const metadata={list:async()=>({items:[{task_session_id:id,run_task_ids:[taskId]}]})},service=new adapter.CreationTaskSessionService({entry,metadata} as never);
 const native=service as unknown as {continueCurrent():Promise<void>;resumeApprovedContinuityAnalysis():Promise<void>;finishNativeCompletion():Promise<boolean>;publish():Promise<void>};
 const continueCurrent=vi.spyOn(native,"continueCurrent").mockResolvedValue(undefined),resumeAnalysis=vi.spyOn(native,"resumeApprovedContinuityAnalysis").mockResolvedValue(undefined);
 const finish=vi.spyOn(native,"finishNativeCompletion").mockResolvedValue(false);vi.spyOn(native,"publish").mockResolvedValue(undefined);
 await service.observeRunOutcome(taskId,"completed");
 expect(recover).toHaveBeenCalledOnce();
 expect(continueCurrent).not.toHaveBeenCalled();expect(resumeAnalysis).not.toHaveBeenCalled();
 expect(finish).toHaveBeenCalledTimes(source==="stage"?1:0);
 locallyRecovered=false;
 await service.observeRunOutcome(taskId,"completed");
 expect(source==="stage"?continueCurrent:resumeAnalysis).toHaveBeenCalledOnce();
});
let activeFixtureRoot: string;
const it = originalIt.extend<{ ownedEvidence: Awaited<ReturnType<typeof installCleanupNativeEvidence>> }>({
  ownedEvidence: [async ({}, use) => {
    const evidence = await installCleanupNativeEvidence("creation-quality-service", { evidence_root: "test-results/native-evidence" });
    activeFixtureRoot = evidence.path;
    await runCleanupOwnerOperation(evidence, async () => { await use(evidence); }, { deadline_ms: 180_000 });
  }, { auto: true }],
});
afterEach(async () => {
  for (const root of roots.splice(0)) console.log(`Retained creation quality fixture: ${root}`);
});

/** Main-less service fixture: complete neutral input only, not a claim of host attachment authority. */
async function generateInFixture(service: adapter.CreationTaskSessionService, metadata: FileTaskSessionStore, raw: TaskSessionGenerateRequestV1) {
  const generate = taskSessionGenerateRequestSchema.parse(raw);
  const task = await metadata.get(generate.task_session_id);
  if (!task) throw Error("Fixture task missing");
  const workspace = {
    display_title: task.display_title,
    output_policy: task.output_policy,
    ...(task.project_id ? { project_id: task.project_id } : {}),
  };
  const selection = schemaPlanningSelectionFixture({ kind: "task_session_generate", schema_version: 1, workspace, generate });
  return service.generate({ ...generate, host_selection: selection });
}
it("projects create/send from the durable shared journal and preserves exact initialization replay", async () => {
  const root = await mkdtemp(join(activeFixtureRoot, "creation-service-"));
  roots.push(root);
  const metadata = new FileTaskSessionStore(root);
  const clock = {
    now: () => new Date("2026-09-07T00:00:00Z")
  };
  const entry = new DesktopCreationEntry({
    root,
    clock,
    metadata,
    resources: { resolve: async (_task, boundary) => { expect(boundary?.initializing).toBe(true); return { pages: [sourcePage("Initial method")], stylePins:[sourcePage('{"description":"Exact style"}',"style").ref], diagnostics: [] }; } },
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
        throw Error("unexpected media");
      }
    },
    snapshots: {
      async retainForTasks() {
        throw Error("unexpected media pin");
      }
    }
  });
  const service = new adapter.CreationTaskSessionService({
    entry,
    metadata,
    clock,
    planner: {
      async recoverGenerate() { throw Error("Unexpected planning recovery in non-planning fixture"); },
      async approve() {
        throw Error("unexpected approval");
      },
      async cancel() {
        throw Error("unexpected plan cancel");
      },
      async reject() {
        throw Error("unexpected reject");
      },
      async get() {
        return undefined;
      },
      async plan() {
        throw Error("unexpected plan");
      }
    }
  });
  const request = {
    schema_version: 1 as const,
    task_session_id: `task_session_${"a".repeat(26)}`,
    idempotency_key: `task_session_operation_${"b".repeat(26)}`,
    display_title: "Film",
    output_policy: "global" as const,
    initial_message: "Make a film",
    agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[],style:{schema_version:1 as const,preset:{...sourcePage('{"description":"Exact style"}',"style").ref,kind:"style" as const}}}}
  };
  const created = await service.createAgent(request);
  expect((await entry.initializations.get(request.task_session_id))?.resources).toEqual([creationAppliedResourceProof(sourcePage("Initial method"))]);
  expect((await entry.sessions.get(request.task_session_id))?.document.resource_bindings).toEqual([{ref:sourcePage('{"description":"Exact style"}',"style").ref}]);
  expect(created.creation?.task_session_id).toBe(request.task_session_id);
  expect(created.conversation).toHaveLength(2);
  expect(created.conversation[1]?.payload).toEqual({
    type: "system.notice",
    notice: "process_unavailable",
    code: "creator_model_unavailable"
  });
  expect(created.conversation[0]?.payload).toMatchObject({
    type: "user.message",
    message: "Make a film"
  });
  await service.createAgent(request);
  expect((await entry.journal.page(request.task_session_id)).items.filter(event => event.payload.type === "user.message")).toHaveLength(1);
  await expect(service.createAgent({
    ...request,
    initial_message: "changed"
  })).rejects.toThrow("initialization_identity_conflict");
});
async function desktopFixture() {
  const {
    createProviderConfigSnapshot
  } = await import("@onepix/provider-adapters");
  const root = await mkdtemp(join(activeFixtureRoot, "creation-service-fix-"));
  roots.push(root);
  const metadata = new FileTaskSessionStore(root);
  const now = "2026-09-07T00:00:00Z";
  const clock = {
    now: () => new Date(now)
  };
  const snapshot = createProviderConfigSnapshot({
    schema_version: 6,
    revision: 1,
    profiles: [],
    defaults: {},
    agent_defaults: {}
  });
  const runs = new Map<string, import("@onepix/domain").TaskRunV1>();
  const starts: string[] = [];
  const dependencies: import("../../src/utility/task-session/creation-entry.js").DesktopCreationEntryDependencies = {
    root,
    metadata,
    clock,
    workspaces: {
      async load(task_id) {
        return {
          schema_version: 1,
          task_id,
          display_title: task_id,
          output_policy: "global",
          created_at: now,
          updated_at: now
        };
      }
    },
    tasks: {
      async loadRun(id) {
        return runs.get(id);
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
    savedSnapshots: {
      async loadForTask() {
        return snapshot;
      }
    },
    snapshots: {
      async retainForTasks() {
        return {
          snapshot,
          async activate() {},
          async release() {}
        };
      }
    },
    kernel: {
      async cancel() {},
      startWithAcceptance(id) {
        starts.push(id);
        return {
          accepted: Promise.resolve(),
          completion: Promise.resolve()
        };
      }
    }
  };
  const entry = new DesktopCreationEntry(dependencies);
  const planner: import("../../src/utility/task-session/creation-service.js").CreationTaskSessionPlannerPort = {
    async recoverGenerate(trigger, _signal, origin) {
      await origin?.check();
      const original = await entry.planning.getResult(trigger.idempotency_key);
      if (!original) throw Error("creation_plan_result_unknown");
      const result = await planner.get(original.agent_session_id);
      if (!result) throw Error("creation_plan_result_unknown");
      await origin?.check();
      return result;
    },
    async approve() {
      throw Error("unexpected approval");
    },
    async cancel() {
      throw Error("unexpected cancellation");
    },
    async reject() {
      throw Error("unexpected rejection");
    },
    async get() {
      return undefined;
    },
    async plan() {
      throw Error("unexpected planning");
    }
  };
  const service = () => new adapter.CreationTaskSessionService({
    entry: new DesktopCreationEntry(dependencies),
    metadata,
    clock,
    planner
  });
  return {
    root,
    metadata,
    now,
    clock,
    runs,
    starts,
    dependencies,
    entry,
    planner,
    service
  };
}
it("verifies a first-turn history citation before creation and replays the same committed message after restart", async () => {
  const f = await desktopFixture(), service = f.service();
  const request = (letter: string, initial_message: string) => ({
    schema_version: 1 as const, task_session_id: "task_session_" + letter.repeat(26),
    idempotency_key: "task_session_operation_" + letter.repeat(26), initial_message,
    display_title: "Episode " + letter, output_policy: "global" as const,
  });
  const first = request("a", "停顿".repeat(1200) + "窗台边转身。");
  const second = request("b", "沿用这段表演。");
  await service.createAgent(first);
  const lookup = await f.service().list({ schema_version: 1, project_id: null,
    history: { mode: "search", scope: "project", query: "窗台" } });
  const {task_session_id, sequence, sha256, offset} = lookup.history!.items[0]!;
  expect(task_session_id).toBe(first.task_session_id);
  expect(offset).toBeGreaterThan(0);
  const ref = {task_session_id, sequence, sha256, offset};
  await expect(service.createAgent({ ...second, history_references: [{ ...ref, sha256: "a".repeat(64) }] })).rejects.toThrow();
  expect(await f.metadata.get(second.task_session_id)).toBeUndefined();
  const submission = { ...second, history_references: [ref] };
  await service.createAgent(submission);
  await f.service().createAgent(submission);
  await expect(service.createAgent(second)).rejects.toThrow("initialization_identity_conflict");
  const detail = await f.service().get({ schema_version: 1, task_session_id: second.task_session_id, conversation_latest: true });
  expect(detail.conversation.filter(item => item.payload.type === "user.message")).toMatchObject([{
    payload: { message: second.initial_message, history_quotes: [{ ...ref, display_title:first.display_title, turn:1 }] },
  }]);
  expect(JSON.stringify(detail.conversation)).not.toContain("窗台");
  expect(f.starts).toEqual([]);
});
it.each((["agent", "manual"] as const).flatMap(kind => [
  {kind, label:"global task", output_policy:"global" as const, scope:"global" as const, project_id:undefined},
  {kind, label:"project task with project output", output_policy:"project" as const, scope:"project" as const, project_id:`project_${"p".repeat(26)}`},
  {kind, label:"project task with global output", output_policy:"global" as const, scope:"project" as const, project_id:`project_${"p".repeat(26)}`},
]))("creates and reopens a $kind $label with its original project ownership", async ({kind,output_policy,scope,project_id}) => {
  const f=await desktopFixture(),service=f.service(),id=`task_session_${"g".repeat(26)}`;
  const request={schema_version:1 as const,task_session_id:id,idempotency_key:`task_session_operation_${"g".repeat(26)}`,display_title:"Task ownership and output",output_policy,...(project_id?{project_id}:{})};
  const created=kind==="agent"?await service.createAgent(request):await service.createManual({...request,draft:defaultTaskCreationDraft("script")});
  expect(created).toMatchObject({task_session_id:id,kind,output_policy,...(project_id?{project_id}:{})});
  expect((await service.dependencies.entry.sessions.get(id))?.session).toMatchObject({task_session_id:id,scope,...(project_id?{project_id}:{})});
  const reopened=await f.service().get({schema_version:1,task_session_id:id});
  expect(reopened).toMatchObject({task_session_id:id,kind,output_policy,...(project_id?{project_id}:{})});
  const page=await f.service().list({schema_version:1,page_size:10,...(project_id?{project_id}:{project_id:null})});
  expect(page.items).toHaveLength(1);
  expect(page.items[0]).toMatchObject({task_session_id:id,kind,output_policy,...(project_id?{project_id}:{})});
  const revision=(await service.dependencies.entry.sessions.get(id))?.revision;
  const retried=kind==="agent"?await service.createAgent(request):await service.createManual({...request,draft:defaultTaskCreationDraft("script")});
  expect(retried.task_session_id).toBe(id);
  expect((await service.dependencies.entry.sessions.get(id))?.revision).toBe(revision);
  expect(f.starts).toEqual([]);
});

it.each(["script", "assets"] as const)("declares independent manual %s shots before initialization and direct admission are sealed", async kind => {
 const f=await desktopFixture(),service=f.service(),entry=service.dependencies.entry;
 const id=`task_session_${"i".repeat(26)}`,taskId=`task_manual_${kind}`,draft=defaultTaskCreationDraft(kind);
 const request={schema_version:1 as const,task_session_id:id,idempotency_key:`task_session_operation_${"i".repeat(26)}`,display_title:"Independent manual scenes",output_policy:"global" as const,draft};
 const created=await service.createManual(request),initial=(await entry.initializations.get(id))!;
 const declaration={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]};
 expect(initial.document).toMatchObject({continuity:declaration});expect(created.creation_document).toEqual(initial.document);
 const selection={provider_id:"fixture",profile_id:`provider_profile_${"0".repeat(26)}`,model_id:"fixture"};
 const template=templateBundleRefSchema.parse({id:kind==="script"?"onepix.1080x1920.image-default":"onepix.1080x1920.asset-default",version:"1.0.0",digest:"a".repeat(64)});
 const authoring={schema_version:1 as const,narration:false,visual_kind:"image" as const};
 const input=kind==="script"?createStandardInput({schema_version:2,mode:"generate",text:"Five independent scenes",n_scenes:5,text_selection:selection,visual:selection,authoring},{defaultTemplate:template}):createAssetBasedInput({schema_version:2,intent:"Arrange these two original sources",analysis_selection:selection,text_selection:selection,authoring,assets:[{display_name:"portrait.png",kind:"image",resource:{schema_version:1,task_id:taskId,id:`res_${"a".repeat(26)}`,digest:"b".repeat(64)}},{display_name:"original.mp4",kind:"video",resource:{schema_version:1,task_id:taskId,id:`res_${"b".repeat(26)}`,digest:"c".repeat(64)}}]},{defaultTemplate:template});
 const pipeline=pipelineRequestSchema.parse({schema_version:1,pipeline_id:kind==="script"?"standard":"asset-based",pipeline_version:"1.0.0",input});
 await entry.start(taskId,pipeline,id);
 const admission=(await entry.originalAdmission(taskId))!;
 expect(admission.document).toMatchObject({continuity:declaration});expect(admission.request).toEqual(pipeline);
 expect(()=>assertCreationContinuityGraph(admission.document,kind==="script"?["shot_0","shot_1","shot_2","shot_3","shot_4"]:["shot_0","shot_1"])).not.toThrow();
 const before=await entry.sessions.get(id);await service.createManual(request);
 expect(await entry.initializations.get(id)).toEqual(initial);expect(await entry.sessions.get(id)).toEqual(before);expect(f.starts).toEqual([taskId]);
});
it("declares independent manual batch scenes without starting a child or changing the draft",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"b".repeat(26)}`,draft=defaultTaskCreationDraft("batch");
 await service.createManual({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"b".repeat(26)}`,display_title:"Independent batch",output_policy:"global",draft});
 const initial=(await service.dependencies.entry.initializations.get(id))!;
 expect(initial.document).toMatchObject({continuity:{schema_version:1,requirements:[],visual_pins:[],voice_pins:[]}});expect(initial.manual_draft).toEqual(draft);expect(f.starts).toEqual([]);
});
it.each(["avatar","motion","transfer"] as const)("does not infer independent shots for the manual %s workflow",async kind=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"s".repeat(26)}`;
 await service.createManual({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"s".repeat(26)}`,display_title:"Specialized source",output_policy:"global",draft:defaultTaskCreationDraft(kind)});
 const initial=(await service.dependencies.entry.initializations.get(id))!;
 expect(requireVideoCreationDocument(initial.document).continuity).toBeUndefined();expect(f.starts).toEqual([]);
});
it("keeps undeclared Agent multi-shot work fail-closed at the original graph guard",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"g".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"g".repeat(26)}`,display_title:"Agent must declare continuity",output_policy:"global"});
 const initial=(await service.dependencies.entry.initializations.get(id))!;
 expect(requireVideoCreationDocument(initial.document).continuity).toBeUndefined();expect(()=>assertCreationContinuityGraph(initial.document,["shot_0","shot_1"])).toThrow("creation_continuity_not_ready:declaration_required");expect(f.starts).toEqual([]);
});
it("preserves authored manual continuity and exact source pins on initialization replay",async()=>{
 const f=await desktopFixture(),service=f.service(),entry=service.dependencies.entry,id=`task_session_${"p".repeat(26)}`;
 const request={schema_version:1 as const,task_session_id:id,idempotency_key:`task_session_operation_${"p".repeat(26)}`,display_title:"Retained source constraints",output_policy:"global" as const,draft:defaultTaskCreationDraft("script")};
 await service.createManual(request);const initial=(await entry.initializations.get(id))!,current=(await entry.sessions.get(id))!,source=creationFixture();
 const document=videoCreationDocumentSchema.parse({...source,id:current.document.id,revision:current.document.revision+1,continuity:{schema_version:1,requirements:[{id:"original_character",kind:"character",shot_ids:["shot_1","shot_2"],invariants:"The exact original portrait",visual_inputs:[{pin_id:"original_portrait",role:"reference_image"}]}],visual_pins:[{id:"original_portrait",kind:"character",artifact:{id:"image_a",revision:0},locked:true}],voice_pins:[]}});
 await entry.sessions.reviseDocument({task_session_id:id,operation_id:"retain_original_source_constraints",expected_revision:current.revision,document});
 const retained=await entry.sessions.get(id);await service.createManual(request);
 expect(await entry.sessions.get(id)).toEqual(retained);expect(await entry.initializations.get(id)).toEqual(initial);expect(f.starts).toEqual([]);
});
it("compares committed script and subtitle revisions identically in work review and CLI inspect without changing the work", async () => {
  const f = await desktopFixture(), id = `task_session_${"d".repeat(26)}`;
  const project_id = `project_${"p".repeat(26)}`;
  const open = () => new adapter.CreationTaskSessionService({...f.service().dependencies, projectExists:async key => key === project_id});
  const service = open();
  const base = {schema_version: 1 as const, task_session_id: id};
  await service.createAgent({...base, project_id, idempotency_key: `task_session_operation_${"d".repeat(26)}`,
    display_title: "Script revisions", output_policy: "global"});
  for (const [revision, caption] of [[1, "Yesterday"], [2, "Today"], [3, "Tomorrow"]] as const) {
    const current = (await f.entry.sessions.get(id))!;
    const doc = creationFixture();
    doc.shots[0]!.caption = caption;
    doc.shots[0]!.intent = revision === 1 ? "Window" : "Door";
    doc.artifacts.push(...current.document.artifacts.filter(row => row.kind === "text"),
      {kind:"text", id:"draft", revision, dependencies:[], digest:"a".repeat(64), content:"Scene\n" + caption});
    await f.entry.sessions.reviseDocument({task_session_id:id, operation_id:"rewrite_" + revision,
      expected_revision:current.revision, document:{...doc, id:current.document.id, revision}});
  }
  const saved = await f.entry.sessions.get(id);
  const shots = {...base,creation_shots:{project_id}};
  expect(await service.get(shots)).toMatchObject({conversation:[],runs:[], creation_shots:{
    document_revision:3,items:[{shot_id:"shot_1",intent:"Door"},{shot_id:"shot_2",intent:"A scene"},{shot_id:"shot_3",intent:"A scene"}],
  }});
  await expect(service.get({...base,creation_shots:{project_id:null}})).rejects.toThrow();
  const query = {...base, creation_text_comparison:{from_revision:1, to_revision:2}};
  const response = await service.get(query);
  expect(response).toMatchObject({conversation:[], runs:[]});
  expect(response.creation_document).toBeUndefined();
  const comparison = response.creation_text_comparison;
  expect(comparison).toMatchObject({...query.creation_text_comparison, changes:expect.arrayContaining([
    {kind:"script", source_id:"draft", before:"Scene\nYesterday", after:"Scene\nToday"},
    {kind:"intent", source_id:"shot_1", shot_id:"shot_1", before:"Window", after:"Door"},
    {kind:"caption", source_id:"shot_1", shot_id:"shot_1", before:"Yesterday", after:"Today"},
  ])});
  expect(comparison?.changes).toHaveLength(3);
  expect((await service.get(base)).creation_text_comparison).toBeUndefined();
  const lines: string[] = [];
  const cli = (input:unknown) => runAgentCli(["inspect","input.json"], {
    async readText(){return JSON.stringify(input);}, stdout(line){lines.push(line);}, stderr(){},
  }, {async execute(request){
    if (request.command !== "inspect" || !("task_session_id" in request.input)) throw Error("unexpected command");
    return {status:"ready", value:await open().get(request.input)};
  }});
  expect(await cli(query)).toBe(0);
  expect(JSON.parse(lines[0]!).value.creation_text_comparison).toEqual(comparison);
  expect(await cli(shots)).toBe(0);
  expect(JSON.parse(lines[1]!).value.creation_shots).toEqual((await service.get(shots)).creation_shots);
  expect(await cli({...query,creation_shots:shots.creation_shots})).toBe(2);
  expect(await cli({...base,creation_text_comparison:{from_revision:1,to_revision:1}})).toBe(2);
  expect(await cli({...base,creation_text_comparison:{...query.creation_text_comparison,task_session_id:id}})).toBe(2);
  await expect(service.get({...base,creation_text_comparison:{from_revision:0,to_revision:4}})).rejects.toThrow();
  const denied = new adapter.CreationTaskSessionService({...service.dependencies, projectExists: async () => false});
  await expect(denied.get(query)).rejects.toThrow();
  await expect(f.service().get(query)).rejects.toThrow();
  await deleteAgentRecord(f.root, "creation-documents-v2", `${id}:1`);
  await expect(service.get(query)).rejects.toThrow();
  expect(await f.entry.sessions.get(id)).toEqual(saved);
  expect(f.starts).toEqual([]);
});
it("[agent-perf] projects a detail page from one authenticated journal snapshot without replaying it for derived fields", async () => {
 const f=await desktopFixture(),service=f.service(),entry=service.dependencies.entry,id=`task_session_${"j".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"j".repeat(26)}`,display_title:"Saved conversation",output_policy:"global"});
 await entry.controller.send({task_session_id:id,event_id:"workspace-read:message",text:"Saved task message"});
 const before=await entry.journal.readHead(id),visit=vi.spyOn(entry.journal,"visit"),head=vi.spyOn(entry.journal,"readHead"),snapshot=vi.spyOn(entry.journal,"snapshot");
 const current=await service.get({schema_version:1,task_session_id:id,conversation_page_size:1});
 expect(current.conversation.map(row=>row.payload)).toEqual([{type:"user.message",message:"Saved task message"}]);
 expect(current.creation).toMatchObject({aggregate_revision:(await entry.sessions.get(id))!.revision,current_stage:"brief"});
 // A snapshot without an unknown model request needs no separate recovery proof.
 expect(snapshot).toHaveBeenCalledTimes(1);
 expect(visit).not.toHaveBeenCalled();
 expect(head).not.toHaveBeenCalled();
 expect(await entry.journal.readHead(id)).toEqual(before);
 expect(f.starts).toEqual([]);
});

it("revalidates saved journal bytes on each detail read and rejects later corruption", async () => {
 const f=await desktopFixture(),service=f.service(),entry=service.dependencies.entry,id=`task_session_${"k".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"k".repeat(26)}`,display_title:"Original journal",output_policy:"global"});
 await entry.controller.send({task_session_id:id,event_id:"workspace-read:original",text:"Original saved message"});
 expect((await service.get({schema_version:1,task_session_id:id})).conversation[0]?.payload).toEqual({type:"user.message",message:"Original saved message"});
 const path=join(f.root,"creation-journals-v2",recordFileName(`${id}:event:0`));
 const saved=JSON.parse(await readFile(path,"utf8"));
 saved.record.payload.text="Altered without the original digest";
 await writeFile(path,JSON.stringify(saved));
 await expect(service.get({schema_version:1,task_session_id:id})).rejects.toThrow();
 expect(f.starts).toEqual([]);
});

it("reads and paginates the creator conversation after internal application receipts", async () => {
  const f = await desktopFixture(), service = f.service(), entry = service.dependencies.entry;
  const id = `task_session_${"r".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"r".repeat(26)}`,display_title:"Receipt projection",output_policy:"global"});
  const payloads = [
    {type:"user.message",text:"Create a short film"},
    {type:"continuation.start",continuation_id:"run:1",model_call_limit:2,tool_call_limit:1},
    {type:"model.request",continuation_id:"run:1",resource_catalog:catalogFixture(),applied_resources:[]},
    {type:"model.decision",continuation_id:"run:1",request_event_id:"receipt-event:2",decision:{schema_version:2,type:"command",assistant_message:"Update the work",tool:{id:"test.tool",version:"1.0.0"},input:{}}},
    {type:"action.intent",continuation_id:"run:1",decision_event_id:"receipt-event:3",operation_id:"revise:1"},
    {type:"application.receipt",continuation_id:"run:1",action_event_id:"receipt-event:4",operation_id:"revise:1",receipt_revision:1},
    {type:"action.observation",continuation_id:"run:1",action_event_id:"receipt-event:4",operation_id:"revise:1",status:"succeeded",output:null},
    {type:"assistant.response",continuation_id:"run:1",decision_event_id:"receipt-event:3",text:"Brief ready for review",verified_previews:[]},
  ] as const;
  const {creationJournalEventSchema} = await import("@onepix/agent-contracts");
  const rows = payloads.map((payload,sequence)=>creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`receipt-event:${sequence}`,sequence,timestamp:f.now,document_revision:0,stage:"brief",payload}));
  for(const row of rows) await entry.journal.append(row,row.sequence === 0 ? null : row.sequence);
  const complete = await service.get({schema_version:1,task_session_id:id});
  // The model completion closes the matching trace request. The internal receipt at 5 stays hidden.
  expect(complete.conversation.map(event=>event.sequence)).toEqual([0,1,2,3,4,6,7]);
  expect(complete.conversation[3]).toMatchObject({
    creation:{request_event_id:"receipt-event:2"},
    payload:{type:"creation.stage",label:"Model response received",status:"completed"},
  });
  const recent = await service.get({schema_version:1,task_session_id:id,conversation_latest:true,conversation_page_size:3});
  expect(recent.conversation.map(event=>event.sequence)).toEqual([4,6,7]);
  expect(recent.conversation_previous_cursor).toBe(4);
  const older = await service.get({schema_version:1,task_session_id:id,conversation_before_sequence:4,conversation_page_size:100});
  expect(older.conversation_previous_cursor).toBeUndefined();
  expect([...older.conversation,...recent.conversation]).toEqual(complete.conversation);
  expect(complete.conversation.at(-1)?.payload).toMatchObject({type:"assistant.reply",message:"Brief ready for review"});
  const first = await service.get({schema_version:1,task_session_id:id,conversation_page_size:1});
  expect(first.conversation.map(event=>event.sequence)).toEqual([0]);
  expect(first.conversation_next_cursor).toBe(0);
  const next = await service.get({schema_version:1,task_session_id:id,conversation_page_size:100,conversation_after_sequence:first.conversation_next_cursor});
  expect(next.conversation.map(event=>event.sequence)).toEqual([1,2,3,4,6,7]);
  expect(next.conversation_next_cursor).toBeUndefined();
});
it("[agent-perf] projects consecutive background Agent replies without media as distinct sidebar results", async () => {
  const f = await desktopFixture(), service = f.service();
  const id = `task_session_${"r".repeat(26)}`, run = {continuation_id: "run:reply"};
  await service.createAgent({schema_version: 1, task_session_id: id, idempotency_key: `task_session_operation_${"r".repeat(26)}`, display_title: "Reply only", output_policy: "global"});
  let sequence = 0;
  async function append(payload: unknown) {
    const event = creationJournalEventSchema.parse({schema_version: 2, task_session_id: id, event_id: `reply:${sequence}`, sequence, timestamp: f.now, document_revision: 0, stage: "brief", payload});
    await f.entry.journal.append(event, sequence || null);
    sequence++;
    return event.event_id;
  }
  async function expectTurn(status: "active" | "yielded" | "failed" | "cancelled", revision: number, turnId = run.continuation_id) {
    const turn = {id: turnId, status, revision};
    const snapshot = vi.spyOn(service.dependencies.entry.journal,"snapshot");
    const detail = await service.get({schema_version: 1, task_session_id: id, conversation_page_size: 1});
    const calls=snapshot.mock.calls.length;
    snapshot.mockRestore();
    expect(calls).toBe(1);
    expect(detail.runs).toEqual([]);
    expect(detail.last_outcome).toBeUndefined();
    expect(detail.activity_turn).toEqual(turn);
    const activity = projectTaskSessionActivity(detail, f.now);
    expect(activity.activity_turn).toEqual(turn);
    if (status === "yielded") expect(activity.phase).not.toBe("running");
    const journal=service.dependencies.entry.journal;
    const visit = vi.spyOn(journal, "visit"), readHead = vi.spyOn(journal, "readHead"), projection=vi.spyOn(journal,"snapshot");
    try {
      const {items} = await service.list({schema_version: 1});
      expect(items.find(row => row.task_session_id === id)?.activity_turn).toEqual(turn);
      expect(visit).not.toHaveBeenCalled();
      expect(readHead).not.toHaveBeenCalled();
      expect(projection).not.toHaveBeenCalled();
    } finally { visit.mockRestore(); readHead.mockRestore(); projection.mockRestore(); }
  }
  await append({type: "continuation.start", ...run, model_call_limit: 2, tool_call_limit: 1});
  await expectTurn("active", 1);
  const archive = {schema_version: 1 as const, task_session_id:id, archived:true, expected_revision:0,
    idempotency_key: `task_session_operation_${"j".repeat(26)}`};
  await expect(service.update(archive)).rejects.toThrow();
  const request = await append({type: "model.request", ...run, resource_catalog: catalogFixture(0), applied_resources: []});
  const decision = await append({type: "model.decision", ...run, request_event_id: request, decision: {schema_version: 2, type: "reply", assistant_message: "Ready", rolling_summary: "Ready"}});
  await append({type: "assistant.response", ...run, decision_event_id: decision, text: "Ready", verified_previews: []});
  await append({type: "continuation.yield", ...run, reason: "reply"});
  await expectTurn("yielded", 5);
  const reply = await service.get({schema_version:1, task_session_id:id});
  const hidden = await service.update({...archive, expected_revision:reply.revision});
  expect(hidden.archived_at).toBeDefined();
  await expect(service.send({schema_version:1, task_session_id:id, expected_revision:hidden.revision,
    idempotency_key:`task_session_operation_${"z".repeat(26)}`, message:"Do not start hidden work"}))
    .rejects.toMatchObject({code:"REVISION_CONFLICT"});
  const restored = await f.service().update({...archive, archived:false, expected_revision:hidden.revision,
    idempotency_key:`task_session_operation_${"k".repeat(26)}`});
  expect(restored.conversation).toEqual(reply.conversation);
  await append({type: "user.message", text: "Continue"});
  await expectTurn("yielded", 5);
  await append({type: "continuation.resume", ...run, reason: "continue"});
  await append({type: "continuation.yield", ...run, reason: "reply"});
  await expectTurn("yielded", 8);
  await append({type: "continuation.resume", ...run, reason: "retry"});
  await append({type: "continuation.yield", ...run, reason: "model_request_failed"});
  await expectTurn("failed", 10);
  await append({type: "continuation.resume", ...run, reason: "retry"});
  await append({type: "continuation.finish", ...run, reason: "failed"});
  await expectTurn("failed", 12);
  const message = await append({type: "user.message", text: "Explain the last result"});
  const lane = {...run, conversation_id: "followup"}, digest = "a".repeat(64);
  await append({type: "conversation.start", ...lane, binding: {message_event_id: message, message_sequence: 12,
    message_digest: digest, state_revision: 0, work_digest: digest, scope_digest: digest, review_digest: digest,
    policy_digest: digest, model_digest: digest, phase: "working"}});
  const nestedRequest = await append({type: "model.request", ...lane, resource_catalog: catalogFixture(0), applied_resources: []});
  const nestedDecision = await append({type: "model.decision", ...lane, request_event_id: nestedRequest,
    decision: {schema_version: 2, type: "reply", assistant_message: "Here is the result", rolling_summary: "Reply"}});
  await append({type: "assistant.response", ...lane, decision_event_id: nestedDecision, text: "Here is the result", verified_previews: []});
  await append({type: "conversation.finish", ...lane, reason: "reply"});
  await expectTurn("yielded", 18, lane.conversation_id);
  await append({type: "continuation.cancel", ...run, reason: "cancelled"});
  await expectTurn("cancelled", 19);
  await deleteAgentRecord(f.root, "creation-journals-v2", `${id}:event:18`);
  const {items} = await service.list({schema_version: 1});
  expect(items.map(row => row.task_session_id)).toContain(id);
  expect(items.find(row => row.task_session_id === id)?.activity_turn).toBeUndefined();
  await expect(service.get({schema_version: 1, task_session_id: id})).rejects.toThrow("journal_committed_event_missing");
});
it("orders an independently approved media result and Agent replies by the original run time", async () => {
  const f = await desktopFixture(), service = f.service(), id = `task_session_${"q".repeat(26)}`;
  await service.createAgent({schema_version: 1, task_session_id: id, idempotency_key: `task_session_operation_${"q".repeat(26)}`,
    display_title: "Approved plan", output_policy: "global"});
  const run = {continuation_id: "plan:reply"};
  let sequence = 0;
  async function append(payload: unknown, timestamp: string) {
    const event = creationJournalEventSchema.parse({schema_version: 2, task_session_id: id, event_id: `plan:${sequence}`,
      sequence, timestamp, document_revision: 0, stage: "brief", payload});
    await f.entry.journal.append(event, sequence || null);
    sequence++;
  }
  await append({type: "continuation.start", ...run, model_call_limit: 2, tool_call_limit: 1}, f.now);
  await append({type: "continuation.yield", ...run, reason: "reply"}, f.now);
  const owned = await f.entry.prepareApproved({task_id: "task_approved_independent", operation_id: "approved_independent",
    task_session_id: id, request: {schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input: {topic: "Plan"}},
    budget: {max_calls: 3, max_cost_microunits: 0, cost_policy: {kind: "unknown_allowed"}}, estimated_cost: {kind: "unknown"}});
  const workspace = await f.entry.dependencies.workspaces.load(owned.task_id);
  if (!workspace) throw Error("Missing approved run workspace");
  await f.entry.bind(owned.task_id, workspace, id);
  const failedAt = "2026-09-07T00:01:00.000Z", repliedAt = "2026-09-07T00:02:00.000Z";
  f.runs.set(owned.task_id, {schema_version: 1, task_id: owned.task_id, pipeline_id: "standard", pipeline_version: "1.0.0",
    origin: {kind: "creation", task_session_id: id, operation_id: owned.operation_id}, provider_invocation_scope: "agent-interactive",
    status: "failed", created_at: f.now, updated_at: failedAt});
  const metadata = (await f.metadata.get(id))!;
  expect(await f.metadata.save({...metadata, display_title: "Renamed", revision: metadata.revision + 1,
    updated_at: "2026-09-07T00:03:00.000Z"}, metadata.revision)).toBe(true);
  async function expectOrder(revision: number, runIsNewer: boolean) {
    const expected = {id: run.continuation_id, status: "yielded", revision, ...(runIsNewer ? {superseded_by_run: true} : {})};
    const detail = await service.get({schema_version: 1, task_session_id: id});
    const summary = (await service.list({schema_version: 1})).items.find(row => row.task_session_id === id);
    expect(detail.activity_turn).toEqual(expected);
    expect(summary?.activity_turn).toEqual(expected);
    expect(summary?.latest_run?.status).toBe("failed");
    expect(projectTaskSessionActivity(detail, repliedAt).abnormal).toBe(runIsNewer ? true : undefined);
  }
  await expectOrder(2, true);
  await append({type: "continuation.resume", ...run, reason: "followup"}, repliedAt);
  await append({type: "continuation.yield", ...run, reason: "reply"}, repliedAt);
  await expectOrder(4, false);
});
it("streams collaboration progress and replays the same cards after a restart without echoing tool input or output", async () => {
  const f = await desktopFixture(), service = f.service(), id = `task_session_${"q".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"r".repeat(26)}`,display_title:"Review",output_policy:"global"});
  const stream: import("@onepix/domain").TaskConversationEventV1[] = [];
  const stop = service.subscribe(event => { if ("progress" in event) stream.push(event.progress); });
  const lane={continuation_id:"run"};
  const action = {...lane,operation_id:"op",action_event_id:"step:4"};
  const queued={role:"director",round:1,status:"queued",task:"Check pacing",tools:[]};
  const failed={...queued,status:"failed",elapsed_ms:100,tools:["creation.read"]};
  const rows=[
    {type:"user.message",text:"Review"},
    {type:"continuation.start",...lane,model_call_limit:4,tool_call_limit:3},
    {type:"model.request",...lane,resource_catalog:catalogFixture(0),applied_resources:[]},
    {type:"model.decision",...lane,request_event_id:"step:2",decision:{schema_version:2,type:"command",
      tool:{id:"creation.review.delegate",version:"1.0.0"},input:{roles:["director"],question:"PRIVATE_INPUT"},assistant_message:"PRIVATE_PROPOSAL"}},
    {type:"action.intent",...lane,operation_id:"op",decision_event_id:"step:3"},
    {type:"collaboration.progress",...action,progress:queued},
    {type:"collaboration.progress",...action,progress:failed},
    {type:"action.observation",...action,status:"failed",output:{progress:{...queued,advice:"PRIVATE_RESULT"}}},
  ];
  for(const [sequence,payload] of rows.entries()){
    const row=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`step:${sequence}`,sequence,
      timestamp:f.now,document_revision:0,stage:"brief",payload});
    await service.dependencies.entry.journal.append(row,sequence||null);
  }
  stop();
  const live = stream.filter(row=>row.payload.type==="creation.stage" && row.payload.collaboration);
  expect(live).toMatchObject([
    {creation:{action_event_id:"step:4"},payload:{status:"running",collaboration:queued}},
    {creation:{action_event_id:"step:4"},payload:{status:"failed",collaboration:failed}},
  ]);
  expect(JSON.stringify(stream)).not.toContain("PRIVATE_");
  const saved=await f.service().get({schema_version:1,task_session_id:id});
  expect(saved.conversation.filter(row=>row.payload.type==="creation.stage" && row.payload.collaboration)).toEqual(live);
});
it("streams only committed public model and tool steps before a reply, without replaying commands or publishing full snapshots", async () => {
  const f = await desktopFixture(), service = f.service(), id = `task_session_${"q".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"r".repeat(26)}`,display_title:"Steps",output_policy:"global"});
  const stream: import("@onepix/contracts").TaskSessionSubscriptionEventV1[] = [];
  const stop = service.subscribe(event => stream.push(event));
  let sequence = 0;
  async function commit(payload:unknown) {
    const row = creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`step:${sequence}`,sequence,
      timestamp:new Date(Date.parse(f.now)+sequence*350).toISOString(),document_revision:0,stage:"brief",payload});
    await service.dependencies.entry.journal.append(row,sequence||null);
    sequence++;
    return row;
  }
  const lane={continuation_id:"run"};
  await commit({type:"user.message",text:"PRIVATE_PROMPT"});
  await commit({type:"continuation.start",...lane,model_call_limit:4,tool_call_limit:3,
    active_time_policy:{schema_version:1,max_active_ms:60000,max_dispatch_ms:10000}});
  const request=await commit({type:"model.request",...lane,resource_catalog:catalogFixture(0),applied_resources:[]});
  expect(stream.at(-1)).toMatchObject({progress:{sequence:2,payload:{label:"Model request started",status:"running"}}});
  const n=stream.length;
  await service.dependencies.entry.journal.append(request,2);
  expect(stream).toHaveLength(n);
  await commit({type:"model.decision",...lane,request_event_id:request.event_id,decision:{schema_version:2,type:"command",
    tool:{id:"assets.query",version:"1.0.0"},input:{query:"PRIVATE_INPUT"},assistant_message:"PRIVATE_PROPOSAL"}});
  expect(stream.at(-1)).toMatchObject({progress:{creation:{request_event_id:"step:2"},payload:{label:"Model response received",
    status:"completed",summary:{facts:expect.arrayContaining([{kind:"elapsed_ms",value:350}])}}}});
  await commit({type:"action.intent",...lane,operation_id:"op",decision_event_id:"step:3"});
  expect(stream.at(-1)).toMatchObject({progress:{payload:{status:"running",summary:{tool:"assets.query"}}}});
  const beforeTiming=stream.length;
  await commit({type:"execution.time.reserve",...lane,call_event_id:"step:4",kind:"tool",reserved_ms:10000});
  await commit({type:"execution.time.settle",...lane,call_event_id:"step:4",elapsed_ms:195});
  expect(stream).toHaveLength(beforeTiming);
  await commit({type:"action.observation",...lane,operation_id:"op",action_event_id:"step:4",status:"succeeded",output:{items:["PRIVATE_RESULT"]}});
  expect(stream.at(-1)).toMatchObject({progress:{payload:{status:"completed",summary:{tool:"assets.query"}},
    creation:{timing:{kind:"tool",elapsed_ms:1050,execution_ms:195,other_ms:855}}}});
  expect(stream.every((value,index)=>"progress" in value && value.task_session_id===id && value.sequence===stream[0]!.sequence+index)).toBe(true);
  expect(JSON.stringify(stream)).not.toContain("PRIVATE_");
  await commit({type:"assistant.response",...lane,decision_event_id:"step:3",text:"Done",verified_previews:[]});
  expect(stream.at(-1)).toMatchObject({progress:{payload:{type:"assistant.reply",message:"Done",rolling_summary:"Done"}}});
  expect(JSON.stringify(stream)).not.toContain("PRIVATE_");
  const count=stream.length;
  stop();
  await commit({type:"continuation.yield",...lane,reason:"reply"});
  expect(stream).toHaveLength(count);
  const saved=await service.get({schema_version:1,task_session_id:id});
  expect(stream.slice(0,-1).map(row=>"progress" in row && row.progress)).toEqual(saved.conversation.filter(row=>row.sequence>=1 && row.sequence<=7));
});
it.each(["direct", "interactive", "plan_review"] as const)("acknowledges durable creation messages at the workflow boundary (%s)", async mode => {
  const f = await desktopFixture(), service = f.service();
  const id = `task_session_${"w".repeat(26)}`;
  const created = await service.createAgent({ schema_version: 1, task_session_id: id,
    idempotency_key: `task_session_operation_${"x".repeat(26)}`, display_title: "Durable message",
    output_policy: "global", agent_composition: { schema_version:3, source_selections: { knowledge: [], skills: [] } },
    creation_authorization: { schema_version: 1, execution_policy: { mode }, capabilities: ["creation.compose"], budget: { max_calls: 8, cost_policy: { kind: "unknown_allowed" } } } });
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const lifetimes: Promise<unknown>[] = [];
  service.dependencies.ownership = {
    withSession: async (_id, signal, action) => action(signal),
    withSessionControl: async (_id, signal, action) => action(signal),
    withTaskControl: async (_id, signal, action) => action(signal),
    currentSignal: () => undefined,
    joinSession: async () => {},
    untilAccepted: <T>(action: (accept: (value: T) => void) => Promise<unknown>) => {
      const accepted = Promise.withResolvers<T>();
      const lifetime = action(value => accepted.resolve(value));
      lifetimes.push(lifetime);
      void lifetime.catch(error => accepted.reject(error));
      return accepted.promise;
    },
  };
  vi.spyOn(service.dependencies.entry.controller, "continue").mockImplementation(async () => {
    entered.resolve(); await finish.promise; return { status: "yielded", reason: "reply" };
  });
  const changes: import("@onepix/contracts").TaskSessionSubscriptionEventV1[] = [];
  service.subscribe(event => changes.push(event));
  let settled = false;
  const message = "Use my sources and keep refining the current video.";
  const sent = service.send({ schema_version: 1, task_session_id: id, expected_revision: created.revision,
    idempotency_key: `task_session_operation_${"y".repeat(26)}`, message });
  void sent.then(() => { settled = true; }, () => { settled = true; });
  try {
    await entered.promise;
    const result = await Promise.race([sent, new Promise<never>((_, reject) => setTimeout(() => reject(Error("durable_message_ack_waited_for_generation")), 300))]);
    expect(settled).toBe(true);
    expect(result.conversation.some(event => event.payload.type === "user.message" && event.payload.message === message)).toBe(true);
    expect(result.conversation.some(event=>event.payload.type==="assistant.reply"&&event.payload.decision==="plan")).toBe(false);
    expect((await f.metadata.list({ search: message })).items.map(task => task.task_session_id)).toContain(id);
    expect(lifetimes).toHaveLength(1);
    const progress=changes.filter((event):event is Extract<typeof event,{detail:unknown}>=>"detail" in event);
    expect(progress.at(-1)?.detail.phase).toBe("running");
    expect(progress.at(-1)?.detail.conversation.some(event=>event.payload.type==="user.message"&&event.payload.message===message)).toBe(true);
    expect(progress.at(-1)?.detail.conversation.some(event=>event.payload.type==="assistant.reply"&&event.payload.decision==="plan")).toBe(false);
  } finally { finish.resolve(); await sent; await Promise.all(lifetimes); }
  expect(changes.length).toBe(3);
  expect(changes.at(-1)).toMatchObject({detail:{phase:"conversing"}});
});
it("accepts new feedback under the original live native session and serializes its loop", async () => {
  const f = await desktopFixture(), service = f.service(), id = `task_session_${"v".repeat(26)}`;
  const created = await service.createAgent({ schema_version: 1, task_session_id: id,
    idempotency_key: `task_session_operation_${"u".repeat(26)}`, display_title: "Feedback while working",
    output_policy: "global", agent_composition: { schema_version:3, source_selections: { knowledge: [], skills: [] } },
    creation_authorization: { schema_version: 1, execution_policy: { mode: "interactive" }, capabilities: ["creation.compose"], budget: { max_calls: 8, cost_policy: { kind: "unknown_allowed" } } } });
  const { NativeExecutionOwnership } = await import("../../../../packages/node-engine/src/execution-ownership.js");
  const onePixRoot = join(f.root, ".onepix");
  await mkdir(createOnePixUserDataLayoutFromRoot(onePixRoot, onePixPathFlavorForPlatform(process.platform)).dataRoot, { recursive: true });
  const owner = new NativeExecutionOwnership({ onePixRoot, executionMode: "development", nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard", `${process.platform}-${process.arch}`) });
  service.dependencies.ownership = owner;
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  let loops = 0;
  vi.spyOn(service.dependencies.entry.controller, "continue").mockImplementation(async () => {
    if (++loops === 1) { entered.resolve(); await finish.promise; }
    return { status: "yielded", reason: "reply" };
  });
  const first = service.send({ schema_version: 1, task_session_id: id, expected_revision: created.revision,
    idempotency_key: `task_session_operation_${"t".repeat(26)}`, message: "Original feedback" });
  try {
    const accepted = await first; await entered.promise;
    const second = await service.send({ schema_version: 1, task_session_id: id, expected_revision: accepted.revision,
      idempotency_key: `task_session_operation_${"s".repeat(26)}`, message: "New feedback while the first loop is live" });
    expect(second.conversation.filter(event => event.payload.type === "user.message")).toHaveLength(2);
    expect(loops).toBe(1);
  } finally { finish.resolve(); await first; await owner.settle(); }
  expect(loops).toBe(2);
});
function retainFixtureOwnership(service: adapter.CreationTaskSessionService) {
  const lifetimes: Promise<unknown>[] = [];
  service.dependencies.ownership = {
    withSession: async (_id, signal, action) => action(signal),
    withSessionControl: async (_id, signal, action) => action(signal),
    withTaskControl: async (_id, signal, action) => action(signal),
    currentSignal: () => undefined, joinSession: async () => {},
    untilAccepted: <T>(action: (accept: (value: T) => void) => Promise<unknown>) => {
      const accepted = Promise.withResolvers<T>();
      const lifetime = action(value => accepted.resolve(value)); lifetimes.push(lifetime);
      void lifetime.catch(error => accepted.reject(error)); return accepted.promise;
    },
  };
  return lifetimes;
}
function expectDurableAcceptance<T>(pending: Promise<T>) {
  return Promise.race([pending, new Promise<never>((_, reject) =>
    setTimeout(() => reject(Error("durable_command_ack_waited_for_generation")), 300))]);
}
it.each(["direct", "interactive", "plan_review"] as const)("accepts durable initial creation at the workflow boundary (%s)", async mode => {
  const f = await desktopFixture(), service = f.service(), id = `task_session_${"q".repeat(26)}`;
  const lifetimes = retainFixtureOwnership(service);
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  vi.spyOn(service.dependencies.entry.controller, "continue").mockImplementation(async () => {
    entered.resolve(); await finish.promise; return { status: "yielded", reason: "reply" };
  });
  let settled = false;
  const pending = service.createAgent({ schema_version: 1, task_session_id: id,
    idempotency_key: `task_session_operation_${"q".repeat(26)}`, display_title: "Initial creation",
    output_policy: "global", initial_message: "Create using the project sources",
    creation_authorization: { schema_version: 1, execution_policy: { mode }, capabilities: ["creation.compose"],
      budget: { max_calls: 8, cost_policy: { kind: "unknown_allowed" } } } });
  void pending.then(() => { settled = true; }, () => { settled = true; });
  try {
    await Promise.race([entered.promise, pending.then(() => new Promise<never>(() => {}))]);
    const accepted = await expectDurableAcceptance(pending);
    expect(settled).toBe(true);
    expect(accepted.conversation.some(event => event.payload.type === "user.message" && event.payload.message === "Create using the project sources")).toBe(true);
    expect(await f.entry.initializations.get(id)).toBeDefined(); expect(lifetimes).toHaveLength(1);
  } finally { finish.resolve(); await pending; await Promise.all(lifetimes); }
});
it.each(["confirm", "continue", "plan-review continue"] as const)("accepts durable stage progression before the next blocked loop (%s)", async command => {
  const f = await desktopFixture(), service = f.service(), id = `task_session_${"p".repeat(26)}`;
  await service.createAgent({ schema_version: 1, task_session_id: id,
    idempotency_key: `task_session_operation_${"p".repeat(26)}`, display_title: "Stage progression", output_policy: "global",
    creation_authorization: { schema_version: 1, execution_policy: { mode: command==="plan-review continue"?"plan_review":"interactive" }, capabilities: ["creation.compose"],
      budget: { max_calls: 8, cost_policy: { kind: "unknown_allowed" } } } });
  let state = (await f.entry.sessions.get(id))!;
  if (command === "confirm") {
    await f.entry.sessions.submitReview({ task_session_id: id, operation_id: "durable_review", expected_revision: state.revision,
      document_revision: state.document.revision, stage: state.session.current_stage, artifacts: [], summary: "Review stage" });
    state = (await f.entry.sessions.get(id))!;
  }
  const lifetimes = retainFixtureOwnership(service), entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  vi.spyOn(service.dependencies.entry.controller, "continue").mockImplementation(async () => {
    entered.resolve(); await finish.promise; return { status: "yielded", reason: "reply" };
  });
  const request = { schema_version: 1 as const, task_session_id: id, operation_id: `task_session_operation_${"r".repeat(26)}`,
    expected_revision: state.revision, document_revision: state.document.revision };
  const pending = command === "confirm" ? service.creationConfirmReview({ ...request, stage: state.session.current_stage, review_id: state.session.pending_review!.id }) : service.creationContinue(request);
  try {
    await Promise.race([entered.promise, pending.then(() => new Promise<never>(() => {}))]); const accepted = await expectDurableAcceptance(pending);
    if (command === "confirm") expect(accepted.creation?.confirmations.total_count).toBe(1);
    else expect((await f.entry.journal.page(id)).items.some(event => event.payload.type === "control.notice" && event.payload.text.startsWith("Continue creation:"))).toBe(true);
    expect(lifetimes).toHaveLength(1);
  } finally { finish.resolve(); await pending; await Promise.all(lifetimes); }
});

it.each(["settled", "interrupted", "foreign-owner", "in-flight"] as const)("replays only the exact accepted local short-drama Continue (%s)", async disposition => {
  const f=await desktopFixture(),service=f.service(),entry=service.dependencies.entry;
  const id=`task_session_${"k".repeat(26)}`,task=`task_${"k".repeat(26)}`,nativeOperation="original_drama_kernel";
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"k".repeat(26)}`,display_title:"Local short-drama recovery",output_policy:"global"});
  const metadata=(await f.metadata.get(id))!;
  expect(await f.metadata.save({...metadata,revision:metadata.revision+1,run_task_ids:[task]},metadata.revision)).toBe(true);
  const initial=(await entry.sessions.get(id))!;
  const request={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"l".repeat(26)}`,expected_revision:initial.revision,document_revision:initial.document.revision};
  f.runs.set(task,{schema_version:1,task_id:task,pipeline_id:"short-drama",pipeline_version:"1.0.0",provider_invocation_scope:"direct",status:"failed",created_at:f.now,updated_at:f.now,origin:{kind:"creation",task_session_id:id,operation_id:nativeOperation}});
  f.dependencies.checkpoints={load:async()=>({schema_version:1,task_id:task,pipeline_id:"short-drama",pipeline_version:"1.0.0",completed_stage:"produce_assets",next_stage:"post_production",context:{},external_task_refs:{},updated_at:f.now,request_sha256:"b".repeat(64)})};

  let owner=id;
  const setLocalOwner=(target:DesktopCreationEntry)=>vi.spyOn(target.admissions,"get").mockImplementation(async operation=>operation===nativeOperation?{
    task_id:task,task_session_id:owner,operation_id:nativeOperation,identity_digest:"c".repeat(64),source:{kind:"direct"},request:{pipeline_id:"short-drama"},
  } as Awaited<ReturnType<DesktopCreationEntry["originalAdmission"]>>:undefined);
  setLocalOwner(entry);
  let acceptedReceipt:unknown;
  const release=Promise.withResolvers<void>();
  const resume=vi.spyOn(entry,"resumeStoppedDramaLocal").mockImplementationOnce(async (_id,_task,_signal,accept)=>{
    expect(await entry.sessions.store.save({...initial,revision:initial.revision+1},initial.revision)).toBe(true);
    await accept();
    acceptedReceipt=(await entry.journal.page(id)).items.find(event=>event.payload.type==="local.production.resume.accepted");
    if(disposition==="in-flight")await release.promise;
    if(disposition==="interrupted"||disposition==="foreign-owner")throw Error("local_kernel_not_started");
    f.runs.set(task,{...f.runs.get(task)!,status:"completed"});
    return true;
  });
  if(disposition==="in-flight"){
    const lifetimes=retainFixtureOwnership(service);
    const first=service.creationContinue(request);
    try{
      const accepted=await first;
      expect((await entry.journal.page(id)).items).toContainEqual(expect.objectContaining({payload:expect.objectContaining({type:"local.production.resume.accepted",operation_id:request.operation_id})}));
      const replay=await service.creationContinue(request);
      expect(replay.task_session_id).toBe(accepted.task_session_id);
      expect(f.runs.get(task)?.status).toBe("failed");
      expect(resume).toHaveBeenCalledOnce();
    }finally{release.resolve();await first;await Promise.all(lifetimes);}
    return;
  }
  if(disposition==="settled")await service.creationContinue(request);
  else await expect(service.creationContinue(request)).rejects.toThrow("local_kernel_not_started");
  if(disposition==="foreign-owner")owner=`task_session_${"m".repeat(26)}`;

  const restarted=f.service(),next=restarted.dependencies.entry;
  setLocalOwner(next);
  const local=vi.spyOn(next,"resumeStoppedDramaLocal").mockImplementation(async (_id,_task,_signal,accept)=>{
    await accept();
    f.runs.set(task,{...f.runs.get(task)!,status:"completed"});
    return true;
  });
  const unsubmitted=vi.spyOn(next,"resumeUnsubmittedApproved");
  const prepared=vi.spyOn(next,"resumePreparedPipeline");
  const generic=vi.spyOn(next,"resume");
  const model=vi.spyOn(next.controller,"continue");
  const replay=await restarted.creationContinue(request);
  expect(acceptedReceipt).toMatchObject({payload:{type:"local.production.resume.accepted"}});
  expect(JSON.stringify(replay.conversation)).not.toContain("local.production.resume.accepted");
  expect(local).toHaveBeenCalledTimes(disposition==="interrupted"?1:0);
  expect(unsubmitted).not.toHaveBeenCalled();
  expect(prepared).not.toHaveBeenCalled();
  expect(generic).not.toHaveBeenCalled();
  expect(model).not.toHaveBeenCalled();
  await expect(restarted.creationContinue({...request,expected_revision:request.expected_revision+1})).rejects.toThrow("task_session_conflict");
  expect((await next.journal.page(id)).items.filter(event=>event.payload.type==="local.production.resume.accepted")).toHaveLength(1);
  if(disposition==="settled"){
    const message=await restarted.send({schema_version:1,task_session_id:id,expected_revision:replay.revision,
      idempotency_key:`task_session_operation_${"n".repeat(26)}`,message:"Continue",
      recovery_control:{original_operation_id:request.operation_id,after_sequence:-1}});
    expect(message.recovery_messages).toMatchObject([{original_operation_id:request.operation_id,message:"Continue"}]);
    expect(model).not.toHaveBeenCalled();
  }
});

it.each(["original", "adopts output", "abandoned running", "brief abandoned", "brief cancel", "stage mismatch", "live owner", "running foreign checkpoint", "changed work", "newer intent", "other operation", "foreign checkpoint", "cancelled after editing"] as const)("continues only the stopped native composition under its original action (%s)", async variant => {
  const f=await desktopFixture(),service=f.service(),entry=service.dependencies.entry;
  const id=`task_session_${"c".repeat(26)}`,operationId="original_local_composition";
  const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
  const task=`task_${digest({task_session_id:id,operation_id:operationId}).slice(0,26)}`,cancelled=variant==="cancelled after editing";
  const agent_composition={schema_version:3 as const,source_selections:{knowledge:[],skills:[]}};
  const creation_authorization={schema_version:1 as const,execution_policy:{mode:"plan_review" as const},capabilities:["creation.compose" as const],budget:{max_calls:8}};
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"c".repeat(26)}`,display_title:"Stopped soundtrack",output_policy:"global",
    ...(cancelled?{agent_composition}:{})});
  const created=(await entry.sessions.get(id))!;
  const priorFilm={...creationFixture(),id:created.document.id,revision:created.document.revision+1};
  await entry.sessions.reviseDocument({task_session_id:id,operation_id:"compose_authored_work",document:priorFilm,expected_revision:created.revision});
  const soundtrack=artifactRefSchema.parse({schema_version:1,id:`art_${"m".repeat(26)}`,task_id:"task_saved_music",kind:"audio",digest:"e".repeat(64)});
  const document=cancelled?videoCreationDocumentSchema.parse({...priorFilm,revision:priorFilm.revision+1,
    artifacts:[...priorFilm.artifacts,{id:"music",revision:0,kind:"audio",digest:soundtrack.digest,content:soundtrack,dependencies:[]}],
    audio_tracks:[{id:"score",role:"music",locked:false,clips:[{id:"score_clip",artifact:{id:"music",revision:0},start_frame:0,duration_frames:200,source_in_frame:0,gain:0.6}]}],
  }):priorFilm;
  if(cancelled)await entry.sessions.reviseDocument({task_session_id:id,operation_id:"compose_saved_music",document,expected_revision:created.revision+1});
  const execution_policy=cancelled?{schema_version:1,mode:"plan_review",approved_plan_revision:null} as const:
    {schema_version:1,mode:"direct",submitted_input_revision:document.revision} as const;
  const initial=(await entry.sessions.get(id))!;
  const request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input:{schema_version:1,
    intent:{execution_id:`creation_composition_${"a".repeat(64)}`,owner:{kind:"creation",admission_id:`compose_${"a".repeat(40)}`}},expected_owner_digest:"b".repeat(64)}});
  const continuation_id="original_compose_turn",command={purpose:"export"};
  const stage=variant.startsWith("brief")||variant==="stage mismatch"?"brief" as const:"final" as const;
  const append=async(payload:Parameters<typeof entry.journal.append>[0]["payload"],timestamp=f.now)=>{
    const head=await entry.journal.readHead(id),sequence=head?.event_count??0;
    return (await entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`compose_${sequence}`,sequence,timestamp,
      stage,document_revision:document.revision,payload}),head?.revision??null)).event;
  };
  const originalInitialization=(await entry.initializations.get(id))!;
  const originalAuthority={operation_id:originalInitialization.operation_id,identity_digest:originalInitialization.identity_digest};
  let authorization:{kind:"initialization"|"intent";operation_id:string;identity_digest:string;approved_plan_revision:null}=
    {kind:"initialization",...originalAuthority,approved_plan_revision:null};
  const audioBase={document_revision:priorFilm.revision,document_digest:digest(priorFilm)};
  if(cancelled){
    const initial_message="Keep the original picture and add music";
    const user=await append({type:"user.message",text:initial_message});
    const grantInput={
      operation_id:"original_soundtrack_intent",request_digest:"b".repeat(64),user_event_id:user.event_id,
      original_metadata:(await f.metadata.get(id))!,original_owner:{source:"initialization" as const,...originalAuthority},
      task_session_id:id,scope:"global" as const,kind:"agent" as const,display_title:"Stopped soundtrack",output_policy:"global" as const,
      agent_composition,initial_message,document,execution_policy,creation_authorization,resource_catalog_revision:0,resources:[],models:[],
      budget:{max_calls:8,max_cost_microunits:0},retained_final_composition:true as const,retained_final_audio_base:audioBase,
    };
    const grant=await new FileCreationIntentStore(f.root).save(creationIntentGrantSchema.parse({
      ...grantInput,schema_version:2,created_at:f.now,identity_digest:digest(grantInput),
    }));
    await append({type:"control.notice",text:`Creation intent grant: ${grant.operation_id} ${grant.identity_digest}`});
    authorization={kind:"intent",operation_id:grant.operation_id,identity_digest:grant.identity_digest,approved_plan_revision:null};
  }
  await append({type:"continuation.start",continuation_id,model_call_limit:2,tool_call_limit:1});
  const model=await append({type:"model.request",continuation_id,resource_catalog:catalogFixture(),resource_context_issues:[],applied_resources:[]});
  const decision=await append({type:"model.decision",continuation_id,request_event_id:model.event_id,
    decision:{schema_version:2,type:"command",assistant_message:"Compose the soundtrack",tool:{id:"creation.compose",version:"1.0.0"},input:command}});
  const action=await append({type:"action.intent",continuation_id,decision_event_id:decision.event_id,operation_id:operationId});
  const ownerTask="task_original_workspace";
  const source={kind:"stage",continuation_id,action_event_id:action.event_id,action_digest:digest(action),decision_event_id:decision.event_id,decision_digest:digest(decision),
    command_input_digest:digest(command),model_digest:"a".repeat(64),execution_policy,
    authorization} as const;
  const base=creationAdmissionSchema.parse({schema_version:2,task_id:task,task_session_id:id,operation_id:operationId,scope:"global",document,
    input_revision:document.revision,resource_catalog_revision:0,resources:[],models:[],request,budget:{max_calls:8,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0},
    intent_journal_revision:action.sequence+1,input_digest:digest(request),identity_digest:"a".repeat(64),admitted_at:f.now,source,
    ...(cancelled?{workspace_output_owner:{schema_version:1,task_session_id:id,task_id:ownerTask,original_sha256:originalInitialization.identity_digest}}:{})});
  const admission=await entry.admissions.save({...base,identity_digest:digest(creationAdmissionIdentity(base))});
  const wasRunning = ["abandoned running", "brief abandoned", "brief cancel", "stage mismatch", "live owner", "running foreign checkpoint"].includes(variant);
  const originalStatus = wasRunning ? "running" : "unknown";
  const operation={id:operationId,capability:"creation.compose",stage:variant==="stage mismatch"?"final":stage,document_revision:document.revision,input_revision:document.revision,input_digest:admission.input_digest,
    admission_digest:admission.identity_digest,command_input_digest:source.command_input_digest,resource_versions:document.resource_bindings,estimated_cost:admission.estimated_cost,
    authorization:creationAdmissionAuthorization(admission),provider_id:"desktop_pipeline",provider_receipt:task,status:originalStatus,
    outcome:{status:originalStatus,provider_receipt:task},created_at:f.now,updated_at:f.now,dispatched_at:f.now} as const;
  const state={...initial,revision:initial.revision+1,document:variant==="changed work"?{...document,revision:document.revision+1}:document,
    session:{...initial.session,current_stage:stage,execution_policy},operations:[operation,
      ...(variant==="other operation"?[{...operation,id:"other_operation",provider_receipt:"task_other",outcome:{status:"unknown" as const,provider_receipt:"task_other"}}]:[])]};
  expect(await entry.sessions.store.save(state,initial.revision)).toBe(true);
  await append({type:"action.observation",continuation_id,action_event_id:action.event_id,operation_id:operationId,status:"running",output:{provider_receipt:task}});
  if(variant==="newer intent")await append({type:"user.message",text:"Replace the earlier soundtrack"});
  const metadata=(await f.metadata.get(id))!;
  expect(await f.metadata.save({...metadata,revision:metadata.revision+1,run_task_ids:[task]},metadata.revision)).toBe(true);
  const error={code:"WORKFLOW_FAILED",message:"Original post-production stopped",retryable:false} as const;
  f.runs.set(task,{schema_version:1,task_id:task,pipeline_id:"creation.compose",pipeline_version:"1.0.0",...(wasRunning?{status:"running"}:{status:"failed",error}),
    provider_invocation_scope:"agent-interactive",created_at:f.now,updated_at:f.now,origin:{kind:"creation",task_session_id:id,operation_id:operationId}});
  f.dependencies.checkpoints={load:async()=>({schema_version:1,task_id:variant.endsWith("foreign checkpoint")?"task_foreign":task,pipeline_id:"creation.compose",pipeline_version:"1.0.0",
    completed_stage:"setup_environment",next_stage:"post_production",context:{schema_version:1,task_id:task,admitted:true,input:request.input,receipt_ref:null,output:null},
    external_task_refs:{},original_request:request,request_sha256:admission.input_digest,updated_at:f.now})};
  const finalVideo=artifactRefSchema.parse({schema_version:1,id:`art_${"v".repeat(26)}`,task_id:task,kind:"video",digest:"c".repeat(64)});
  const output={schema_version:1 as const,task_id:task,pipeline:{id:"creation.compose" as const,version:"1.0.0" as const},final_video:finalVideo,
    thumbnail:artifactRefSchema.parse({schema_version:1,id:`art_${"i".repeat(26)}`,task_id:task,kind:"image",digest:"d".repeat(64)}),
    receipt_ref:resourceRefSchema.parse({schema_version:1,id:`res_${"r".repeat(26)}`,task_id:task,digest:"e".repeat(64)}),
    work:{id:document.id,revision:document.revision,digest:digest(document)},variant:{id:"authored",revision:0,purpose:"export" as const,policy_version:"composition-v1"},
    probe:{format:{duration:20,format_name:"mp4"},streams:[{codec_type:"video",codec_name:"h264",width:1080,height:1920}]},evidence:{}};
  const {creationCompositionOutputSchema}=await import("@onepix/pipelines/creation-composition");
  const {taskEventRecordSchema}=await import("@onepix/domain");
  const verify=vi.fn(async(_owner:unknown,original:unknown)=>creationCompositionOutputSchema.parse(original));
  f.dependencies.composition={verify};
  f.dependencies.events={read:async taskId=>taskId===task&&f.runs.get(task)?.status==="completed"?[taskEventRecordSchema.parse({schema_version:1,task_id:task,
    journal_sequence:0,kind:"pipeline",event:{schema_version:1,sequence:0,timestamp:f.now,type:"pipeline.completed",output}})]:[]};
  const resume=vi.fn(async(taskId:string)=>{
    const run=f.runs.get(taskId)!;
    f.runs.set(taskId,{...run,updated_at:"2026-09-07T00:00:01Z",...(variant==="adopts output"?{status:"completed",error:undefined}:{})});
  });
  f.dependencies.kernel.resume=resume;
  const interrupt = vi.fn(async (taskId: string, authorize: (run: import("@onepix/domain").TaskRunV1, signal: AbortSignal) => Promise<boolean>, signal: AbortSignal) => {
    if (variant === "live owner") throw Object.assign(Error("execution_busy"), { code: "EXECUTION_BUSY" });
    const run = f.runs.get(taskId)!;
    if (!await authorize(run, signal)) return false;
    f.runs.set(taskId, { ...run, status: "interrupted", updated_at: "2026-09-07T00:00:00.500Z" });
    return true;
  });
  const lifetimes = wasRunning ? retainFixtureOwnership(service) : [];
  if (wasRunning) f.dependencies.kernel.interruptAbandoned = interrupt;
  const continuation=vi.spyOn(entry.controller,"continue").mockResolvedValue({status:"yielded",reason:"reply"});
  if (cancelled) {
    const cancelledAt=new Date(Date.parse(f.now)+1000).toISOString();
    await append({type:"control.notice",text:"The user cancelled future progression."},cancelledAt);
    await append({type:"continuation.cancel",continuation_id,reason:"user_cancelled"},cancelledAt);
    expect(await entry.sessions.store.save({...state,revision:state.revision+1,operations:[{
      ...operation,status:"cancelled",cancel_requested_at:cancelledAt,late_outcome:operation.outcome,
    }]},state.revision)).toBe(true);
    await entry.sessions.reviseDocument({task_session_id:id,operation_id:"undo_composition_work",document:{...document,revision:document.revision+1},expected_revision:state.revision+1});
    const undone=(await entry.sessions.get(id))!;
    const newer={...document,revision:document.revision+2};
    await entry.sessions.reviseDocument({task_session_id:id,operation_id:"redo_composition_work",document:newer,expected_revision:undone.revision});
    const stopped=(await entry.sessions.get(id))!;
    f.dependencies.events={read:async taskId=>taskId===task?[
      {type:"pipeline.started",pipeline_id:"creation.compose",pipeline_version:"1.0.0"},
      {type:"stage.started",stage:"setup_environment"},{type:"stage.completed",stage:"setup_environment"},
      {type:"stage.started",stage:"post_production"},{type:"pipeline.failed",error},
    ].map((event,sequence)=>taskEventRecordSchema.parse({schema_version:1,task_id:task,journal_sequence:sequence,kind:"pipeline",event:{schema_version:1,sequence,timestamp:f.now,...event}})):[]};
    const {FileWorkspaceOwnerStore}=await import("@onepix/persistence");
    const owner=vi.spyOn(FileWorkspaceOwnerStore.prototype,"get").mockResolvedValue({session_id:id,task_id:ownerTask,
      original_sha256:originalInitialization.identity_digest,source:"initialization",source_operation_id:originalInitialization.operation_id,
      scope:{kind:"global"},revoked:false} as never);
    try {
      const detail=await service.get({schema_version:1,task_session_id:id});
      expect(detail.creation_intent_required).toBe(true);
      expect(detail.creation_intent_blocked).toBeUndefined();
      expect((await entry.sessions.get(id))?.revision).toBe(stopped.revision);
      const next={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"d".repeat(26)}`,expected_revision:stopped.revision,
        document_revision:newer.revision,expected_metadata_revision:detail.revision,message:"Continue",agent_composition,
        creation_authorization};
      await service.creationNewIntent(next);
      await service.creationNewIntent(next);
      const current=(await entry.sessions.get(id))!;
      expect(current.document).toEqual(newer);
      expect(await new FileCreationIntentStore(f.root).get(next.operation_id)).toMatchObject({
        document:newer,retained_final_composition:true,retained_final_audio_base:audioBase,
      });
      expect(current.operations).toMatchObject([{id:operationId,status:"cancelled",late_outcome:{status:"failed",provider_receipt:task,error:{code:"WORKFLOW_FAILED"}}}]);
      const reconciliations=(await entry.journal.page(id)).items.filter(event=>event.payload.type==="action.reconciliation");
      expect(reconciliations).toHaveLength(1);
      expect(reconciliations[0]).toMatchObject({document_revision:document.revision,payload:{operation_id:operationId,action_event_id:action.event_id,status:"failed"}});
      expect(await entry.admissions.get(operationId)).toEqual(admission);
      expect(resume).not.toHaveBeenCalled();
      expect(f.starts).toEqual([]);
    } finally { owner.mockRestore(); }
    return;
  }
  const control={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"d".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision};
  const abandoned = variant === "abandoned running" || variant.startsWith("brief");
  const resumable=variant==="original"||variant==="adopts output"||abandoned;
  const detail = await service.get({schema_version:1,task_session_id:id});
  expect(detail.creation_composition_resume_available).toBe(resumable?true:undefined);
  if (wasRunning) {
    expect(f.runs.get(task)?.status).toBe(abandoned ? "interrupted" : "running");
    expect(detail.phase).toBe(abandoned ? "conversing" : "running");
    if (!abandoned) {
      expect(resume).not.toHaveBeenCalled();
      if (variant === "running foreign checkpoint") expect(interrupt).not.toHaveBeenCalled();
      return;
    }
    expect(f.starts).toEqual([]);
    expect(resume).not.toHaveBeenCalled();
    if (variant === "brief cancel") {
      const cancel = vi.fn(async (taskId: string) => {
        const stopped = f.runs.get(taskId)!;
        f.runs.set(taskId, {...stopped,status:"cancelled"});
      });
      f.dependencies.kernel.cancel = cancel;
      const result = await service.cancel({schema_version:1,task_session_id:id,expected_revision:detail.revision,
        idempotency_key:`task_session_operation_${"f".repeat(26)}`});
      expect(cancel).toHaveBeenCalledExactlyOnceWith(task);
      expect(result).toMatchObject({phase:"idle",last_outcome:"cancelled"});
      expect(result.creation_composition_resume_available).toBeUndefined();
      expect(resume).not.toHaveBeenCalled();
      expect((await entry.sessions.get(id))?.document).toEqual(document);
      expect(f.starts).toEqual([]);
      return;
    }
    expect(projectTaskSessionActivity(detail, f.now).phase).toBe("conversing");
    expect((await service.list({schema_version:1})).items[0]?.phase).toBe("conversing");
  }
  await service.creationContinue(control);
  await Promise.all(lifetimes);
  if(resumable){
    expect(resume).toHaveBeenCalledExactlyOnceWith(task);
    expect(continuation).not.toHaveBeenCalled();
    await f.service().creationContinue(control);
    expect(resume).toHaveBeenCalledOnce();
    expect((await entry.journal.page(id)).items.filter(event=>event.payload.type==="local.production.resume.accepted")).toHaveLength(1);
  }else expect(resume).not.toHaveBeenCalled();
  if(variant==="adopts output"){
    expect(verify).toHaveBeenCalledWith(admission,output,expect.any(AbortSignal));
    const completed=(await entry.sessions.get(id))!;
    expect(completed.session.phase).toBe("completed");
    expect(completed.operations).toMatchObject([{id:operationId,status:"succeeded",outcome:{provider_receipt:task,artifacts:[finalVideo]}}]);
    expect(completed.document).toMatchObject({revision:document.revision+1,artifacts:expect.arrayContaining([expect.objectContaining({content:finalVideo})])});
    expect((await entry.journal.readHead(id))?.continuation?.status).toBe("finished");
  }
  expect(f.starts).toEqual([]);
  expect(await entry.admissions.get(operationId)).toEqual(admission);
});

it("resumes the original producer task after its stage confirmation",async()=>{
 const f=await desktopFixture(),service=f.service(),entry=service.dependencies.entry,id=`task_session_${"u".repeat(26)}`,task=`task_${"u".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"u".repeat(26)}`,display_title:"Producer review",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["asset-preparation"],budget:{max_calls:4,cost_policy:{kind:"unknown_allowed"}}}});
 let state=(await entry.sessions.get(id))!;
 await entry.sessions.submitReview({task_session_id:id,operation_id:"producer_review",expected_revision:state.revision,document_revision:state.document.revision,stage:"brief",artifacts:[],summary:"Review the source plan"});
 state=(await entry.sessions.get(id))!;
 const proof={schema_version:1 as const,pipeline_id:"asset-preparation" as const,operation_id:"original_producer",task_id:task,phase_id:state.session.pending_review!.id,stage:"brief" as const,request_digest:"a".repeat(64),checkpoint_digest:"b".repeat(64),work:{id:state.document.id,revision:state.document.revision,digest:createHash("sha256").update(canonicalCreationValue(state.document)).digest("hex")},resources:[],artifacts:[],summary:"Review the source plan"};
 expect(await entry.sessions.store.save({...state,revision:state.revision+1,pipeline_stage_review:proof},state.revision)).toBe(true);
 state=(await entry.sessions.get(id))!;
 vi.spyOn(entry.dependencies.tasks,"loadRun").mockResolvedValue({status:"awaiting_review",task_id:task} as never);
 const resumed:string[]=[];vi.spyOn(entry,"resume").mockImplementation(async taskId=>{expect((await entry.sessions.get(id))!.session.confirmations.some(row=>row.id===proof.phase_id)).toBe(true);resumed.push(taskId);});
 vi.spyOn(entry.controller,"continue").mockResolvedValue({status:"yielded",reason:"reply"});
 await service.creationConfirmReview({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"v".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,stage:"brief",review_id:proof.phase_id});
 expect(resumed).toEqual([task]);
});

it.each(["interactive", "plan_review"] as const)("accepts durable new intent at its workflow boundary (%s)", async mode => {
  const f = await desktopFixture(), service = f.service(), id = `task_session_${"n".repeat(26)}`;
  await service.createAgent({ schema_version: 1, task_session_id: id, idempotency_key: `task_session_operation_${"n".repeat(26)}`,
    display_title: "New intent", output_policy: "global" });
  const state = (await f.entry.sessions.get(id))!;
  const lifetimes = retainFixtureOwnership(service), entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  vi.spyOn(service.dependencies.entry.controller, "continue").mockImplementation(async () => {
    entered.resolve(); await finish.promise; return { status: "yielded", reason: "reply" };
  });
  const operation_id = `task_session_operation_${"o".repeat(26)}`;
  let settled = false;
  const pending = service.creationNewIntent({ schema_version: 1, task_session_id: id, operation_id,
    expected_revision: state.revision, document_revision: state.document.revision, expected_metadata_revision: 0,
    message: "Refine this work", agent_composition: { schema_version:3, source_selections: { knowledge: [], skills: [] } },
    creation_authorization: { schema_version: 1, execution_policy: { mode }, capabilities: ["creation.compose"],
      budget: { max_calls: 3, cost_policy: { kind: "unknown_allowed" } } } });
  void pending.then(() => { settled = true; }, () => { settled = true; });
  try {
    await Promise.race([entered.promise, pending.then(() => new Promise<never>(() => {}))]);
    const accepted = await expectDurableAcceptance(pending);
    expect(settled).toBe(true);
    expect(accepted.creation?.current_mode).toBe(mode);
    expect(await new FileCreationIntentStore(f.root).get(operation_id)).toBeDefined();
    expect(accepted.conversation.some(event => event.payload.type === "user.message" && event.payload.message === "Refine this work")).toBe(true);
    expect(lifetimes).toHaveLength(1);
  } finally { finish.resolve(); await pending; await Promise.all(lifetimes); }
});
it("persists manual conversation ownership before accepting a still-pending new intent",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"m".repeat(26)}`;
 const project_id=`project_${"p".repeat(26)}`,previousRun="task_previous_manual";
 await service.createManual({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"m".repeat(26)}`,display_title:"Manual continuation",project_id,output_policy:"global",draft:{...defaultTaskCreationDraft("script"),text:"Original source"}});
 const original=await f.metadata.get(id);
 expect(await f.metadata.save({...original!,revision:1,run_task_ids:[previousRun]},0)).toBe(true);
 f.runs.set(previousRun,{schema_version:1,task_id:previousRun,status:"completed",pipeline_id:"standard",pipeline_version:"1.0.0",provider_invocation_scope:"direct",created_at:f.now,updated_at:f.now});
 const before=(await f.entry.sessions.get(id))!,metadata=(await f.metadata.get(id))!,initial=await f.entry.initializations.get(id);
 const lifetimes=retainFixtureOwnership(service),entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
 vi.spyOn(service.dependencies.entry.controller,"continue").mockImplementation(async()=>{entered.resolve();await finish.promise;return {status:"yielded",reason:"reply"};});
 const request:import("@onepix/contracts").TaskSessionCreationNewIntentRequestV1={schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"t".repeat(26)}`,expected_revision:before.revision,document_revision:before.document.revision,expected_metadata_revision:metadata.revision,message:"Read and edit the current original work",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["creation.compose"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}};
 const pending=service.creationNewIntent(request);
 try{
  await Promise.race([entered.promise,pending.then(()=>new Promise<never>(()=>{}))]);const accepted=await expectDurableAcceptance(pending);
  expect(accepted.kind).toBe("agent");expect((await f.metadata.get(id))?.kind).toBe("agent");
  expect((await new FileTaskSessionStore(f.root).get(id))?.kind).toBe("agent");
  expect((await f.metadata.get(id))?.manual_draft).toBeUndefined();expect((await new FileCreationIntentStore(f.root).get(`task_session_operation_${"t".repeat(26)}`))?.original_metadata.manual_draft).toEqual(metadata.manual_draft);
  const search={schema_version:1 as const,project_id,search:"current original work"};
  const reopened=new adapter.CreationTaskSessionService({...f.service().dependencies,metadata:new FileTaskSessionStore(f.root)});
  const found=await reopened.list({...search,kind:"agent"});
  expect(found.items).toMatchObject([{task_session_id:id,kind:"agent",project_id,output_policy:"global",run_count:1,latest_run:{task_id:previousRun,status:"completed"}}]);
  await expect(reopened.list({...search,kind:"manual"})).resolves.toMatchObject({items:[]});
  expect(await f.entry.initializations.get(id)).toEqual(initial);expect(f.starts).toEqual([]);
 }finally{finish.resolve();await pending;await Promise.all(lifetimes);}
 expect((await f.service().get({schema_version:1,task_session_id:id})).kind).toBe("agent");
 const grant=await new FileCreationIntentStore(f.root).get(request.operation_id),persisted=(await f.metadata.get(id))!;
 await service.creationNewIntent(request);await Promise.all(lifetimes);expect((await f.metadata.get(id))?.kind).toBe("agent");expect((await f.metadata.get(id))?.manual_draft).toBeUndefined();
 expect(await new FileCreationIntentStore(f.root).get(request.operation_id)).toEqual(grant);expect((await f.metadata.get(id))?.revision).toBe(persisted.revision);expect(await f.entry.initializations.get(id)).toEqual(initial);expect(f.starts).toEqual([]);
});
async function priorGenerationFixture(kind: "manual" | "agent" = "manual") {
 const f=await desktopFixture(),id=`task_session_${"j".repeat(26)}` as const,document=creationFixture();
 document.shots[0]!.locked={visual:true,duration:true,caption:true};document.shots[0]!.caption="Previous caption";
 document.audio_tracks=[{id:"old_narration",role:"narration",locked:true,clips:[{id:"old_sound",artifact:{id:"local_video",revision:0},start_frame:0,duration_frames:100,source_in_frame:0,gain:1}]}];
 await f.entry.sessions.create({task_session_id:id,scope:"global",document,execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0});
 const state=(await f.entry.sessions.get(id))!;
 state.operations.push({id:"old_generation",stage:"brief",document_revision:0,input_revision:0,input_digest:"a".repeat(64),capability:"standard",resource_versions:document.resource_bindings,estimated_cost:{kind:"unknown"},provider_id:"desktop_pipeline",authorization:{input_revision:0,approved_plan_revision:null,max_calls:24,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},status:"failed",created_at:f.now,updated_at:f.now,dispatched_at:f.now,outcome:{status:"failed"}});
 state.operations[0]!.provider_calls=[{id:"old_call",provider_task_id:"task_old_generation",capability:"text",request_digest:"a".repeat(64),provider_snapshot_digest:"b".repeat(64),estimated_cost:{kind:"unknown"},status:"failed",created_at:f.now,updated_at:f.now}];
 state.production_phase={proof:{schema_version:1,pipeline_operation_id:"old_generation",task_id:"task_old_generation",phase_id:"phase_old",request_digest:"a".repeat(64),checkpoint_digest:"a".repeat(64),original_document_revision:0,prepared_document_revision:0,prepared_document_digest:"a".repeat(64),owner_id:"old_owner",owner_digest:"a".repeat(64)},publication_digest:"a".repeat(64),review:{id:"phase_old",stage:"rough_cut",document_revision:0,artifacts:[],summary:"Original phase"}};
 state.current_quality={report_id:`quality_${"a".repeat(64)}`,report_digest:"a".repeat(64),document_revision:0,output:document.artifacts[2]!.content as import("@onepix/domain").ArtifactRef};state.quality_reports=[state.current_quality];
 state.revision++;expect(await f.entry.sessions.store.save(state,0)).toBe(true);
 await f.metadata.save({schema_version:1,task_session_id:id,kind,phase:"idle",revision:0,created_at:f.now,updated_at:f.now,display_title:"Previous version",output_policy:"global",agent_session_ids:[],run_task_ids:["task_old_generation"],...(kind==="manual"?{manual_draft:defaultTaskCreationDraft("script")}:{})},null);
 f.dependencies.kernel.startWithAcceptance=(taskId,request,options)=>{f.starts.push(taskId);f.runs.set(taskId,{schema_version:1,task_id:taskId,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"failed",created_at:f.now,updated_at:f.now,provider_invocation_scope:"direct",origin:options!.origin!,error:{code:"PROVIDER_REJECTED",message:"Controlled terminal observation",retryable:false}});return{accepted:Promise.resolve(),completion:Promise.resolve()};};
 const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"New user submission"}};
 return { f, id, document, request };
}

async function nativeQualityReadFixture() {
 const {f,id}=await priorGenerationFixture();
 const {NativeExecutionOwnership}=await import("../../../../packages/node-engine/src/execution-ownership.js");
 const onePixRoot=join(f.root,".onepix");
 await mkdir(createOnePixUserDataLayoutFromRoot(onePixRoot,onePixPathFlavorForPlatform(process.platform)).dataRoot,{recursive:true});
 const owner=new NativeExecutionOwnership({onePixRoot,executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)});
 f.dependencies.ownership=owner;
 const state=(await f.entry.sessions.get(id))!;
 state.current_quality!.output={...state.current_quality!.output,task_id:`task_${"q".repeat(26)}`};
 state.quality_reports=[state.current_quality!];
 expect(await f.entry.sessions.store.save({...state,revision:state.revision+1},state.revision)).toBe(true);
 // The real publication reader requires the current native lifetime. Keep the
 // expensive media verification below this boundary controlled in this test.
 f.dependencies.quality={completed:async()=>{},current:async(_id,signal)=>{
  signal.throwIfAborted();await owner.admission().verify();
  await owner.verifyTask(state.current_quality!.output.task_id);
  return undefined;
 }};
 const service=f.service();service.dependencies.ownership=owner;
 return {f,id,owner,service};
}

it.each(["pending", "running"] as const)("keeps a manual rerun cancellable before its journal operation is published (%s)", async status => {
  const { f, id } = await priorGenerationFixture();
  const current = (await f.metadata.get(id))!;
  const taskId = `task_${"z".repeat(26)}` as const;
  f.runs.set(taskId, {
    schema_version: 1, task_id: taskId, pipeline_id: "digital-human", pipeline_version: "1.0.0",
    status, created_at: f.now, updated_at: f.now, provider_invocation_scope: "direct",
  });
  expect(await f.metadata.save({ ...current, phase: "running", revision: current.revision + 1,
    run_task_ids: [...current.run_task_ids, taskId] }, current.revision)).toBe(true);
  const service = f.service();
  const detail = await service.get({ schema_version: 1, task_session_id: id });
  expect(detail.runs.at(-1)).toMatchObject({ task_id: taskId, selected: true });
  expect(detail.phase).toBe("running");
  const list = await service.list({ schema_version: 1, page_size: 20 });
  expect(list.items.find(row => row.task_session_id === id)?.phase).toBe("running");
});

it.each(["absent","incomplete","already-deleted"] as const)("task session deletion skips earlier attempts without a saved run (%s)",async mode=>{
 const {f,id}=await priorGenerationFixture(),service=f.service(),tasksRoot=join(f.root,"tasks");
 const earlier=`task_${"e".repeat(26)}` as const,last=`task_${"f".repeat(26)}` as const,store=new FsTaskStore(tasksRoot);
 await mkdir(tasksRoot,{recursive:true});
 const saveRun=(task_id:typeof earlier|typeof last)=>store.saveRun({schema_version:1,task_id,pipeline_id:"standard",pipeline_version:"1.0.0",provider_invocation_scope:"direct",status:"failed",created_at:f.now,updated_at:f.now});
 if(mode==="incomplete"){
  await mkdir(join(tasksRoot,earlier));await writeFile(join(tasksRoot,earlier,"keep.mp4"),"preserve incomplete attempt media");
 }else if(mode==="already-deleted"){
  await saveRun(earlier);await new FsHistoryDeletion(tasksRoot).delete(earlier,new AbortController().signal);
 }
 await saveRun(last);
 const metadata=(await f.metadata.get(id))!;
 expect(await f.metadata.save({...metadata,phase:"running",run_task_ids:[earlier,last],revision:metadata.revision+1},metadata.revision)).toBe(true);
 f.dependencies.tasks.loadRun=task=>store.loadRun(task);
 const deletion=new FsHistoryDeletion(tasksRoot),remove=vi.fn(async(task:import("@onepix/domain").TaskId,signal:AbortSignal)=>{await deletion.delete(task,signal);});
 service.dependencies.histories={delete:remove};
 await expect(service.delete({schema_version:1,task_session_id:id,expected_revision:metadata.revision+1})).resolves.toEqual({removed:true,task_session_id:id});
 expect(remove.mock.calls.map(([task])=>task)).toEqual([last]);
 expect(await f.metadata.get(id)).toBeUndefined();
 await expect(readFile(join(tasksRoot,last,"run.json"))).rejects.toMatchObject({code:"ENOENT"});
 if(mode==="incomplete")expect(await readFile(join(tasksRoot,earlier,"keep.mp4"),"utf8")).toBe("preserve incomplete attempt media");
});

it.each(["running","unknown"] as const)("task session deletion still rejects an active operation (%s)",async status=>{
 const {f,id}=await priorGenerationFixture(),service=f.service(),state=(await f.entry.sessions.get(id))!;
 state.operations[0]!.status=status;state.operations[0]!.outcome={status};
 expect(await f.entry.sessions.store.save({...state,revision:state.revision+1},state.revision)).toBe(true);
 const remove=vi.fn(async()=>{});service.dependencies.histories={delete:remove};
 await expect(service.delete({schema_version:1,task_session_id:id,expected_revision:0})).rejects.toThrow("creation_operation_active");
 expect(remove).not.toHaveBeenCalled();expect(await f.metadata.get(id)).toBeDefined();
});

it("task session deletion keeps a nonterminal persisted run protected after missing attempts",async()=>{
 const {f,id}=await priorGenerationFixture(),service=f.service(),tasksRoot=join(f.root,"tasks"),store=new FsTaskStore(tasksRoot);
 const earlier=`task_${"e".repeat(26)}` as const,last=`task_${"f".repeat(26)}` as const;
 await store.saveRun({schema_version:1,task_id:last,pipeline_id:"standard",pipeline_version:"1.0.0",provider_invocation_scope:"direct",status:"running",created_at:f.now,updated_at:f.now});
 const metadata=(await f.metadata.get(id))!;expect(await f.metadata.save({...metadata,run_task_ids:[earlier,last],revision:1},0)).toBe(true);
 f.dependencies.tasks.loadRun=task=>store.loadRun(task);
 const deletion=new FsHistoryDeletion(tasksRoot),remove=vi.fn(async(task:import("@onepix/domain").TaskId,signal:AbortSignal)=>{await deletion.delete(task,signal);});service.dependencies.histories={delete:remove};
 await expect(service.delete({schema_version:1,task_session_id:id,expected_revision:1})).rejects.toMatchObject({code:"STORAGE_FAILED"});
 expect(remove.mock.calls.map(([task])=>task)).toEqual([last]);
 expect(await f.metadata.get(id)).toBeDefined();expect((await store.loadRun(last))?.status).toBe("running");
});

it.each(["detail","list","delete-and-list"] as const)("reads saved task quality inside its native lifetime (%s)",async mode=>{
 const {f,id,owner,service}=await nativeQualityReadFixture();
 const before=(await f.metadata.get(id))!;
 if(mode==="delete-and-list"){
  const sibling=`task_session_${"z".repeat(26)}` as const;
  const {manual_draft:_draft,...siblingMetadata}=before;
  await f.metadata.save({...siblingMetadata,task_session_id:sibling,kind:"agent",phase:"draft",run_task_ids:[]},null);
  await service.delete({schema_version:1,task_session_id:sibling,expected_revision:0});
  expect(await f.metadata.get(sibling)).toBeUndefined();
 }
 if(mode==="detail")expect((await service.get({schema_version:1,task_session_id:id})).display_title).toBe("Previous version");
 else expect((await service.list({schema_version:1,project_id:null,page_size:100})).items.map(item=>item.task_session_id)).toEqual([id]);
 expect(await f.metadata.get(id)).toEqual(before);
 expect(()=>owner.admission()).toThrow("execution_owner_unavailable");
 await owner.settle();
});

it("reads task quality while the same local session has a live generation owner",async()=>{
 const {id,owner,service}=await nativeQualityReadFixture(),entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
 const live=owner.withSession(id,new AbortController().signal,async()=>{entered.resolve();await finish.promise;});
 await entered.promise;
 try{expect((await service.get({schema_version:1,task_session_id:id})).display_title).toBe("Previous version");}
 finally{finish.resolve();await live;await owner.settle();}
});

it("reads a completed manual task assessment inside its original native output lifetime", async () => {
 const {f,id,owner,service}=await nativeQualityReadFixture();
 const {NativeProductionAssessments}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/assessments.js");
 const {videoCreationQualityReportSchema}=await import("@onepix/domain");
 const {compositionDigest}=await import("../../src/utility/media/creation-composition-authority.js");
 const state=(await f.entry.sessions.get(id))!,publication=state.current_quality!;
 const report=videoCreationQualityReportSchema.parse({schema_version:2,subject:"video",id:publication.report_id,task_session_id:id,
  stage:"final",policy_version:"quality-v2",created_at:f.now,
  work:{id:state.document.id,revision:state.document.revision,digest:compositionDigest(state.document),render_input_digest:"c".repeat(64)},
  origin:{operation_id:"old_generation",admission_digest:"d".repeat(64),receipt:{schema_version:1,id:`res_${"r".repeat(26)}`,task_id:publication.output.task_id,digest:"e".repeat(64)}},
  artifacts:[publication.output],findings:[{id:"visual_unobserved",category:"visual-content",source:"hard-check",status:"not-covered",targets:[{kind:"work",id:state.document.id}],evidence:[],coverage:{kind:"unavailable",reason:"No sampled model observation"},uncertainty:"unknown",explanation:"Visual content has not been assessed",remedies:[]}]});
 state.current_quality={...publication,report_digest:compositionDigest(report)};state.quality_reports=[state.current_quality];
 state.session.phase="completed";state.session.current_stage="final";
 state.operations[0]!.status="succeeded";state.operations[0]!.outcome={status:"succeeded",artifacts:[publication.output]};
 expect(await f.entry.sessions.store.save({...state,revision:state.revision+1},state.revision)).toBe(true);
 const read=f.dependencies.quality!.current;
 f.dependencies.quality!.current=async(task,signal)=>{await read(task,signal);return {status:"current",report,publication:state.current_quality!};};
 f.dependencies.assessments=new NativeProductionAssessments({entry:()=>service.dependencies.entry});
 try {
  const detail=await service.get({schema_version:1,task_session_id:id});
  expect(detail).toMatchObject({kind:"manual",phase:"idle",last_outcome:"completed",creation_assessment:{current:true,assessment:{subject:{kind:"video",output:publication.output},human:{status:"not-assessed"}}}});
  expect(f.starts).toEqual([]);
  expect(()=>owner.admission()).toThrow("execution_owner_unavailable");
 } finally {await owner.settle();}
});

it("keeps task quality reads fail closed when the original publication is unavailable",async()=>{
 const {f,id,owner,service}=await nativeQualityReadFixture();
 f.dependencies.quality!.current=async()=>{throw Error("original_publication_missing");};
 await expect(service.get({schema_version:1,task_session_id:id})).rejects.toThrow("original_publication_missing");
 await owner.settle();
});

it.each(["next-draft","revision-conflict","request-cancelled"] as const)("waits for cancelled execution cleanup before committing the user's next draft (%s)", async mode => {
 const { f, id, request } = await priorGenerationFixture();
 const { NativeExecutionOwnership } = await import("../../../../packages/node-engine/src/execution-ownership.js");
 await mkdir(createOnePixUserDataLayoutFromRoot(join(f.root, ".onepix"), onePixPathFlavorForPlatform(process.platform)).dataRoot, { recursive: true });
 const owner = new NativeExecutionOwnership({onePixRoot:join(f.root,".onepix"),executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)});
 f.dependencies.ownership = owner;
 const completion = Promise.withResolvers<void>(), kernelStarted = Promise.withResolvers<void>(), cleaning = Promise.withResolvers<void>(), finishCleanup = Promise.withResolvers<void>();
 const taskId = `task_${"n".repeat(26)}`;
 const retained = f.dependencies.snapshots.retainForTasks;
 f.dependencies.snapshots.retainForTasks = async (...args) => {
  const pin = await retained(...args);
  return {...pin,release:async (options?:{preserveSnapshots?:boolean}) => { cleaning.resolve();await finishCleanup.promise;await pin.release(options); }};
 };
 f.dependencies.kernel.startWithAcceptance = (task, input, options) => {
  f.starts.push(task);
  f.runs.set(task,{schema_version:1,task_id:task,pipeline_id:input.pipeline_id,pipeline_version:input.pipeline_version,status:"running",created_at:f.now,updated_at:f.now,provider_invocation_scope:"direct",origin:options!.origin!});
  kernelStarted.resolve();
  return {accepted:Promise.resolve(),completion:completion.promise};
 };
 f.dependencies.kernel.cancel = async task => { f.runs.set(task,{...f.runs.get(task)!,status:"cancelled"});completion.resolve(); };
 const entry = new DesktopCreationEntry(f.dependencies);
 const service = new adapter.CreationTaskSessionService({entry,metadata:f.metadata,clock:f.clock,planner:f.planner,ownership:owner});
 const running = owner.untilAccepted<void>(async accept => {
  const started = entry.start(taskId,request,id);
  void started.catch(kernelStarted.reject);
  await kernelStarted.promise;
  accept();await started;
 });
 await running;
 await entry.cancel(taskId);
 await cleaning.promise;
 const before = await service.get({schema_version:1,task_session_id:id});
 expect(before).toMatchObject({phase:"idle",last_outcome:"cancelled"});
 const state = (await entry.sessions.get(id))!, journal = await entry.journal.page(id);
 const draft = {...defaultTaskCreationDraft("script"),text:"Next explicit draft"};
 const editRequest = {schema_version:1 as const,task_session_id:id,expected_revision:before.revision,idempotency_key:`task_session_operation_${"n".repeat(26)}`,draft};
 const editController = new AbortController();
 let result:Awaited<ReturnType<typeof service.update>>|undefined, failure:unknown, settled=false;
 const editing = service.update(editRequest,editController.signal).then(value=>{result=value;settled=true;},error=>{failure=error;settled=true;});
 try {
  // The original snapshot release is deliberately held. An editable projection
  // cannot authorize a second writer before that actual native lifetime ends.
  await new Promise(resolve=>setTimeout(resolve,1000));
  expect({settled,failure}).toEqual({settled:false,failure:undefined});
  expect(await entry.sessions.get(id)).toEqual(state);
  expect(await entry.journal.page(id)).toEqual(journal);
  if(mode==="revision-conflict"){
   await owner.withSessionControl(id,new AbortController().signal,active=>service.update({...editRequest,idempotency_key:`task_session_operation_${"p".repeat(26)}`,draft:{...draft,text:"A different current edit"}},active));
  }else if(mode==="request-cancelled")editController.abort(Error("new edit request cancelled"));
 } finally {finishCleanup.resolve();await owner.settle();await editing;}
 if(mode==="next-draft"){
  expect(failure).toBeUndefined();expect(result?.manual_draft).toEqual(draft);
  expect(result?.revision).toBe(before.revision+1);
  await service.update(editRequest);
 }else if(mode==="revision-conflict"){
  expect(failure).toMatchObject({code:"REVISION_CONFLICT"});expect(result).toBeUndefined();
  expect((await f.metadata.get(id))?.manual_draft).toEqual({...draft,text:"A different current edit"});
 }else{
  expect(failure).toMatchObject({message:"new edit request cancelled"});expect(result).toBeUndefined();
  expect((await f.metadata.get(id))?.manual_draft).toEqual(before.manual_draft);
 }
 expect((await entry.journal.page(id)).items.filter(event=>event.payload.type==="control.notice"&&event.payload.text.includes("task settings change"))).toHaveLength(mode==="request-cancelled"?0:1);
 expect((await entry.sessions.get(id))!.operations.find(operation=>operation.id===state.operations.at(-1)!.id)?.status).toBe("cancelled");
 expect(f.starts).toEqual([taskId]);
});

it.each(["policy","revision-conflict","request-cancelled"] as const)("waits for terminal execution cleanup before changing continuation policy (%s)", async mode => {
 const {f,id,request}=await priorGenerationFixture();
 const {NativeExecutionOwnership}=await import("../../../../packages/node-engine/src/execution-ownership.js");
 await mkdir(createOnePixUserDataLayoutFromRoot(join(f.root,".onepix"),onePixPathFlavorForPlatform(process.platform)).dataRoot,{recursive:true});
 const owner=new NativeExecutionOwnership({onePixRoot:join(f.root,".onepix"),executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)});
 f.dependencies.ownership=owner;
 const completion=Promise.withResolvers<void>(),started=Promise.withResolvers<void>(),cleaning=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
 const taskId=`task_${"n".repeat(26)}`,retain=f.dependencies.snapshots.retainForTasks;
 f.dependencies.snapshots.retainForTasks=async(...args)=>{const pin=await retain(...args);return {...pin,release:async(options?:{preserveSnapshots?:boolean})=>{cleaning.resolve();await finish.promise;await pin.release(options);}};};
 f.dependencies.kernel.startWithAcceptance=(task,input,options)=>{f.starts.push(task);f.runs.set(task,{schema_version:1,task_id:task,pipeline_id:input.pipeline_id,pipeline_version:input.pipeline_version,status:"running",created_at:f.now,updated_at:f.now,provider_invocation_scope:"direct",origin:options!.origin!});started.resolve();return {accepted:Promise.resolve(),completion:completion.promise};};
 f.dependencies.kernel.cancel=async task=>{f.runs.set(task,{...f.runs.get(task)!,status:"cancelled"});completion.resolve();};
 const entry=new DesktopCreationEntry(f.dependencies),service=new adapter.CreationTaskSessionService({entry,metadata:f.metadata,clock:f.clock,planner:f.planner,ownership:owner});
 await owner.untilAccepted<void>(async accept=>{const running=entry.start(taskId,request,id);void running.catch(started.reject);await started.promise;accept();await running;});
 await entry.cancel(taskId);await cleaning.promise;
 const before=(await entry.sessions.get(id))!,journal=await entry.journal.page(id),caller=new AbortController();
 const command={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"p".repeat(26)}`,expected_revision:before.revision,requested_policy:{mode:"interactive" as const}};
 let result:Awaited<ReturnType<typeof service.creationPolicy>>|undefined,failure:unknown,settled=false;
 const changing=service.creationPolicy(command,caller.signal).then(value=>{result=value;settled=true;},error=>{failure=error;settled=true;});
 try{
  await new Promise(resolve=>setTimeout(resolve,1000));
  expect({settled,failure}).toEqual({settled:false,failure:undefined});
  expect(await entry.sessions.get(id)).toEqual(before);expect(await entry.journal.page(id)).toEqual(journal);
  if(mode==="revision-conflict")await owner.withSessionControl(id,new AbortController().signal,active=>service.creationPolicy({...command,operation_id:`task_session_operation_${"q".repeat(26)}`,requested_policy:{mode:"interactive",auto_advance_through:"script"}},active));
  if(mode==="request-cancelled"){caller.abort(Error("policy request cancelled"));await owner.withSessionControl(id,new AbortController().signal,async active=>active.throwIfAborted());}
 }finally{finish.resolve();await owner.settle();await changing;}
 const after=(await entry.sessions.get(id))!;
 expect(after.document).toEqual(before.document);expect(after.session.pending_review).toEqual(before.session.pending_review);
 expect(after.receipts.filter(receipt=>receipt.operation_id===command.operation_id)).toHaveLength(mode==="policy"?1:0);
 if(mode==="policy"){expect(failure).toBeUndefined();expect(result?.creation?.current_mode).toBe("interactive");await service.creationPolicy(command);}
 else if(mode==="revision-conflict"){expect(failure).toMatchObject({code:"REVISION_CONFLICT"});expect(after.session.execution_policy).toMatchObject({mode:"interactive",auto_advance_through:"script"});}
 else{expect(failure).toMatchObject({message:"policy request cancelled"});expect(after.session.execution_policy).toEqual(before.session.execution_policy);}
 expect(f.starts).toEqual([taskId]);
});

it("archives a completed task across restarts and restores its original project, run and journal", async () => {
  const f = await desktopFixture(), service = f.service();
  const id = `task_session_${"j".repeat(26)}` as const, task = "task_original_movie";
  const project_id = `project_${"p".repeat(26)}` as const;
  const row = {schema_version: 1 as const, task_session_id: id};
  const request = {...row, expected_revision: 0, idempotency_key: `task_session_operation_${"x".repeat(26)}`, archived: true};
  await f.metadata.save({...row, kind:"manual", phase:"draft", revision:0, created_at:f.now, updated_at:f.now,
    project_id, display_title:"木木 第一集", output_policy:"project", agent_session_ids:[], run_task_ids:[task],
    manual_draft:defaultTaskCreationDraft("script")},null);
  const run = {schema_version: 1 as const, task_id: task, pipeline_id: "standard", pipeline_version: "1.0.0",
    provider_invocation_scope:"direct" as const, created_at:f.now, updated_at:f.now};
  const list = {schema_version: 1 as const, project_id, search:"木木"};
  for (const status of ["pending", "running", "awaiting_review"] as const) {
    f.runs.set(task, {...run, status});
    expect((await service.list(list)).items[0]?.can_archive).not.toBe(true);
    await expect(service.update(request)).rejects.toMatchObject({code:"EXECUTION_BUSY"});
  }
  f.runs.set(task, {...run, status:"completed"});
  const before = await f.metadata.get(id);
  const record = vi.spyOn(service.dependencies.entry.controller, "recordIntent");
  expect((await service.list(list)).items[0]?.can_archive).toBe(true);
  const result = await service.update(request);
  expect(result).toMatchObject({archived_at:new Date(f.now).toISOString(), revision:1, task_session_id:id});
  expect(record).not.toHaveBeenCalled();
  const reopened = f.service();
  expect((await reopened.list(list)).items).toEqual([]);
  expect((await reopened.list({...list, archived:true})).items).toMatchObject([{task_session_id:id, archived_at:result.archived_at}]);
  expect((await reopened.list({schema_version:1, project_id:null, archived:true})).items).toEqual([]);
  expect((await reopened.update(request)).revision).toBe(1);
  const restore = {...request, archived:false, idempotency_key:`task_session_operation_${"y".repeat(26)}`};
  await expect(reopened.update(restore)).rejects.toMatchObject({code:"REVISION_CONFLICT"});
  expect((await reopened.update({...restore, expected_revision:1})).archived_at).toBeUndefined();
  expect(await f.metadata.get(id)).toEqual({...before, revision:2});
  expect((await f.service().list(list)).items).toMatchObject([{task_session_id:id, latest_run:{task_id:task, status:"completed"}}]);
  expect(f.starts).toEqual([]);
});

it("projects the original live Batch activity into a cancellable session and reads its terminal JSON after restart", async () => {
 const f=await desktopFixture(),id=`task_session_${"z".repeat(26)}` as const,batch="task_original_batch";
 await f.metadata.save({schema_version:1,task_session_id:id,kind:"manual",phase:"draft",revision:0,created_at:f.now,updated_at:f.now,display_title:"Batch",output_policy:"global",agent_session_ids:[],run_task_ids:[batch],manual_draft:defaultTaskCreationDraft("batch")},null);
 let summary: import("@onepix/application").BatchCreateOutputV1|undefined;
 const create=()=>new adapter.CreationTaskSessionService({...f.service().dependencies,batches:{load:async()=>summary}} as adapter.CreationTaskSessionServiceDependencies);
 const service=create(),observe=(service as unknown as {observeBatchActivity:(value:unknown)=>Promise<void>}).observeBatchActivity;
 expect(observe).toBeTypeOf("function");
 const activity={schema_version:1,batch_id:batch,phase:"running",total:1,completed:0,active_index:0,items:[{index:0,status:"running",task_id:"task_original_child"}]};
 await observe.call(service,activity);
 expect(await service.get({schema_version:1,task_session_id:id})).toMatchObject({phase:"running",runs:[{task_id:batch,status:"running",artifact_available:false}]});
 expect((await service.list({schema_version:1,phase:"running"})).items).toMatchObject([{task_session_id:id,phase:"running",run_count:1,latest_run:{status:"running"}}]);
 await observe.call(service,{...activity,batch_id:"task_foreign_batch"});
 expect((await service.get({schema_version:1,task_session_id:id})).runs[0]?.task_id).toBe(batch);
 summary={schema_version:1,batch_id:batch,counts:{total:1,succeeded:0,failed:0,cancelled:1,not_started:0},items:[{index:0,topic:"Original child",status:"cancelled",task_id:"task_original_child",error:{code:"TASK_CANCELLED",message:"Cancelled",retryable:false}}]};
 await observe.call(service,{...activity,phase:"cancelled",completed:1,active_index:null,items:[{index:0,status:"cancelled",task_id:"task_original_child",error:{code:"TASK_CANCELLED",message:"Cancelled",retryable:false}}]});
 expect(await create().get({schema_version:1,task_session_id:id})).toMatchObject({phase:"idle",runs:[{task_id:batch,status:"cancelled",artifact_available:false}]});
 expect((await create().list({schema_version:1,phase:"idle"})).items).toMatchObject([{task_session_id:id,phase:"idle",latest_run:{status:"cancelled"}}]);
 expect((await create().list({schema_version:1,phase:"running"})).items).toEqual([]);
 expect(f.starts).toEqual([]);
});
it("retains the original batch summary after its manual session becomes an Agent task", async () => {
 const f=await desktopFixture(),id=`task_session_${"b".repeat(26)}`,batchId="task_original_batch";
 const batchSummary: import("@onepix/application").BatchCreateOutputV1={schema_version:1,batch_id:batchId,counts:{total:1,succeeded:0,failed:0,cancelled:1,not_started:0},items:[{index:0,topic:"Original child",status:"cancelled",task_id:"task_original_child",error:{code:"TASK_CANCELLED",message:"Cancelled",retryable:false}}]};
 const create=()=>new adapter.CreationTaskSessionService({...f.service().dependencies,batches:{load:async taskId=>taskId===batchId?batchSummary:undefined}});
 const service=create(),project_id=`project_${"p".repeat(26)}`;
 await service.createManual({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"b".repeat(26)}`,display_title:"Original Batch",project_id,output_policy:"global",draft:defaultTaskCreationDraft("batch")});
 const original=(await f.metadata.get(id))!;
 expect(await f.metadata.save({...original,revision:1,run_task_ids:[batchId]},0)).toBe(true);
 const state=(await f.entry.sessions.get(id))!;
 const request={schema_version:1 as const,task_session_id:id};
 const previousRun={task_id:batchId,status:"cancelled",selected:true,artifact_available:false};
 expect(await service.get(request)).toMatchObject({kind:"manual",runs:[previousRun]});
 await service.creationNewIntent({...request,operation_id:`task_session_operation_${"g".repeat(26)}`,expected_metadata_revision:1,expected_revision:state.revision,document_revision:state.document.revision,message:"Discuss the batch results",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["creation.compose"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 const reopened=create();
 expect(await reopened.get(request)).toMatchObject({kind:"agent",project_id,output_policy:"global",runs:[previousRun]});
 expect((await reopened.list({schema_version:1,project_id,kind:"agent"})).items).toMatchObject([{task_session_id:id,run_count:1,latest_run:previousRun}]);
 const published: string[]=[];
 reopened.subscribe(event=>{if("detail" in event)published.push(event.detail.runs[0]!.status);});
 await reopened.observeBatchActivity({schema_version:1,batch_id:batchId,phase:"cancelled",total:1,completed:1,active_index:null,items:[{index:0,status:"cancelled",task_id:"task_original_child",error:{code:"TASK_CANCELLED",message:"Cancelled",retryable:false}}]});
 expect(published).toEqual(["cancelled"]);
 expect(f.starts).toEqual([]);
});
it.each(["manual", "agent"] as const)("begins a fresh manual video version while preserving %s work history and original Agent locks", async kind => {
 const { f, id, document, request } = await priorGenerationFixture(kind);
 await f.entry.start("task_new_manual_version",request,id);
 const admission=(await f.entry.originalAdmission("task_new_manual_version"))!;
 expect(admission.document.id).toBe(document.id);
 if(kind==="manual")expect(admission.document).toMatchObject({revision:1,shots:[],timeline:{clips:[]},audio_tracks:[],artifacts:document.artifacts});
 else expect(admission.document).toEqual(document);
 const current=(await f.entry.sessions.get(id))!;
 expect(current.production_phase).toBeUndefined(); // A new execution detaches the old live phase; Agent locks and history remain above/below.
 expect(current.current_quality).toBeUndefined();
 expect(current.quality_reports).toHaveLength(1);expect(current.operations[0]!.provider_calls).toHaveLength(1);
 expect(await f.entry.sessions.store.getDocument(id,0)).toEqual(document);
 await f.entry.start("task_new_manual_version",request,id);expect(f.starts).toEqual(["task_new_manual_version"]);
 await expect(f.entry.start("task_new_manual_version",{...request,input:{topic:"Changed request"}},id)).rejects.toThrow("admission_identity_conflict");
});
it("never publishes an older Batch running view after its original terminal activity",async()=>{
 const f=await desktopFixture(),id=`task_session_${"y".repeat(26)}` as const,batch="task_batch_race";
 await f.metadata.save({schema_version:1,task_session_id:id,kind:"manual",phase:"draft",revision:0,created_at:f.now,updated_at:f.now,display_title:"Batch",output_policy:"global",agent_session_ids:[],run_task_ids:[batch],manual_draft:defaultTaskCreationDraft("batch")},null);
 const service=f.service(),statuses:string[]=[];
 service.subscribe(event=>{if("detail" in event)statuses.push(event.detail.runs[0]!.status);});
 let release!:()=>void,started!:()=>void;
 const paused=new Promise<void>(resolve=>{release=resolve;}),reading=new Promise<void>(resolve=>{started=resolve;});
 const initializations=service.dependencies.entry.initializations;
 const original=initializations.get.bind(initializations);let first=true;
 initializations.get=async key=>{if(first){first=false;started();await paused;}return original(key);};
 const activity={schema_version:1 as const,batch_id:batch,phase:"running" as const,total:1,completed:0,active_index:0,items:[{index:0,status:"running" as const,task_id:"task_batch_race_child"}]};
 const older=service.observeBatchActivity(activity);await reading;
 await service.observeBatchActivity({...activity,phase:"cancelled",completed:1,active_index:null,items:[{index:0,status:"cancelled",task_id:"task_batch_race_child",error:{code:"TASK_CANCELLED",message:"Cancelled",retryable:false}}]});
 expect(statuses).toEqual(["cancelled"]);release();await older;
 expect(statuses).toEqual(["cancelled"]);expect(f.starts).toEqual([]);
});
it("reuses the fresh manual version after interruption before its original admission and rejects request drift", async () => {
 const { f, id, document, request } = await priorGenerationFixture();
 const retain = f.dependencies.snapshots.retainForTasks;
 f.dependencies.snapshots.retainForTasks = async () => { throw Error("controlled_pre_admission_interruption"); };
 await expect(f.entry.start("task_new_manual_version",request,id)).rejects.toThrow("controlled_pre_admission_interruption");
 const reset=(await f.entry.sessions.get(id))!;expect(reset.document.revision).toBe(1);expect(requireVideoCreationDocument(reset.document).shots).toEqual([]);
 expect(await f.entry.originalAdmission("task_new_manual_version")).toBeUndefined();expect(f.starts).toEqual([]);
 await expect(new DesktopCreationEntry(f.dependencies).start("task_new_manual_version",{...request,input:{topic:"Changed during recovery"}},id)).rejects.toThrow("admission_identity_conflict");
 f.dependencies.snapshots.retainForTasks = retain;
 const restarted = new DesktopCreationEntry(f.dependencies);await restarted.start("task_new_manual_version",request,id);
 expect((await restarted.originalAdmission("task_new_manual_version"))!.document).toEqual(reset.document);
 expect(f.starts).toEqual(["task_new_manual_version"]);expect(await restarted.sessions.store.getDocument(id,0)).toEqual(document);
});
it("does not admit a manual generation using work changed after its original reset", async () => {
 const { f, id, request } = await priorGenerationFixture();
 const retain = f.dependencies.snapshots.retainForTasks;
 f.dependencies.snapshots.retainForTasks = async () => { throw Error("controlled_pre_admission_interruption"); };
 await expect(f.entry.start("task_new_manual_version",request,id)).rejects.toThrow("controlled_pre_admission_interruption");
 const reset=(await f.entry.sessions.get(id))!;
 await f.entry.sessions.reviseDocument({task_session_id:id,expected_revision:reset.revision,operation_id:"later_user_edit",document:videoCreationDocumentSchema.parse({...reset.document,revision:reset.document.revision+1,brief:{...reset.document.brief,title:"Later work"}})});
 f.dependencies.snapshots.retainForTasks = retain;
 await expect(new DesktopCreationEntry(f.dependencies).start("task_new_manual_version",request,id)).rejects.toThrow("creation_generation_work_changed");
 expect(f.starts).toEqual([]);expect(await f.entry.originalAdmission("task_new_manual_version")).toBeUndefined();
 expect((await f.entry.sessions.get(id))!.document.brief.title).toBe("Later work");
});
it.each(["interactive", "plan_review"] as const)("does not override the user's later %s policy when recovering a manual reset without an admission", async mode => {
 const { f, id, request } = await priorGenerationFixture(),retain=f.dependencies.snapshots.retainForTasks;
 f.dependencies.snapshots.retainForTasks=async()=>{throw Error("controlled_pre_admission_interruption");};
 await expect(f.entry.start("task_new_manual_version",request,id)).rejects.toThrow("controlled_pre_admission_interruption");
 const reset=(await f.entry.sessions.get(id))!,policy=mode==="interactive"?{schema_version:1 as const,mode}:{schema_version:1 as const,mode,approved_plan_revision:null};
 await f.entry.sessions.setPolicy({task_session_id:id,expected_revision:reset.revision,operation_id:"later_user_policy",execution_policy:policy});
 f.dependencies.snapshots.retainForTasks=retain;
 await expect(new DesktopCreationEntry(f.dependencies).start("task_new_manual_version",request,id)).rejects.toThrow("creation_generation_policy_changed");
 expect(f.starts).toEqual([]);expect(await f.entry.originalAdmission("task_new_manual_version")).toBeUndefined();expect((await f.entry.sessions.get(id))!.session.execution_policy).toEqual(policy);
});
it("honors cancellation accepted while a fresh manual version is preparing before admission", async () => {
 const { f, id, request }=await priorGenerationFixture(),retain=f.dependencies.snapshots.retainForTasks;
 let entered!:()=>void,release!:()=>void;const preparing=new Promise<void>(resolve=>{entered=resolve;}),blocked=new Promise<void>(resolve=>{release=resolve;});
 f.dependencies.snapshots.retainForTasks=async taskIds=>{entered();await blocked;return retain(taskIds);};
 const pending=f.entry.start("task_new_manual_version",request,id);
 await preparing;
 const metadata=(await f.metadata.get(id))!;
 await f.service().cancel({schema_version:1,task_session_id:id,expected_revision:metadata.revision,idempotency_key:`task_session_operation_${"k".repeat(26)}`});
 release();await expect(pending).rejects.toThrow("creation_cancelled_before_preparation");
 expect(f.starts).toEqual([]);expect((await f.entry.sessions.get(id))!.operations).toHaveLength(1);
});
it("retains a pending manual submission's cancellation boundary across restart and permits a later explicit submission", async () => {
 const { f, id, request }=await priorGenerationFixture(),retain=f.dependencies.snapshots.retainForTasks;
 f.dependencies.snapshots.retainForTasks=async()=>{throw Error("controlled_pre_admission_interruption");};
 await expect(f.entry.start("task_pending_manual_version",request,id)).rejects.toThrow("controlled_pre_admission_interruption");
 const metadata=(await f.metadata.get(id))!;
 await f.service().cancel({schema_version:1,task_session_id:id,expected_revision:metadata.revision,idempotency_key:`task_session_operation_${"l".repeat(26)}`});
 f.dependencies.snapshots.retainForTasks=retain;
 const restarted=new DesktopCreationEntry(f.dependencies);
 await expect(restarted.start("task_pending_manual_version",request,id)).rejects.toThrow("creation_cancelled_before_preparation");
 expect(f.starts).toEqual([]);expect((await restarted.sessions.get(id))!.operations).toHaveLength(1);
 await restarted.start("task_later_manual_version",request,id);
 expect(f.starts).toEqual(["task_later_manual_version"]);
 expect(requireVideoCreationDocument((await restarted.sessions.store.getDocument(id,0))!).shots[0]!.locked).toEqual({visual:true,duration:true,caption:true});
});
it("retains the original submission before preparation can cancel and interrupt without a reset receipt", async () => {
 const { f, id, request }=await priorGenerationFixture();
 await expect(f.entry.start("task_early_manual_version",request,id,{prepare:async()=>{
  const metadata=(await f.metadata.get(id))!;
  await f.service().cancel({schema_version:1,task_session_id:id,expected_revision:metadata.revision,idempotency_key:`task_session_operation_${"m".repeat(26)}`});
  throw Error("controlled_early_preparation_interruption");
 }})).rejects.toThrow("controlled_early_preparation_interruption");
 expect((await f.entry.sessions.get(id))!.document.revision).toBe(0);
 expect(await f.entry.originalAdmission("task_early_manual_version")).toBeUndefined();
 const restarted=new DesktopCreationEntry(f.dependencies);
 await expect(restarted.start("task_early_manual_version",request,id)).rejects.toThrow("creation_cancelled_before_preparation");
 expect(f.starts).toEqual([]);
 expect((await restarted.sessions.get(id))!.document.revision).toBe(0);
 await expect(restarted.start("task_early_manual_version",{...request,input:{topic:"Changed request"}},id)).rejects.toThrow("admission_identity_conflict");
 await restarted.start("task_new_explicit_manual_version",request,id);
 expect(f.starts).toEqual(["task_new_explicit_manual_version"]);
});
it("publishes the original linked running manual task before any terminal event",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"v".repeat(26)}` as const;
 await service.createManual({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Original run",output_policy:"global",draft:{...defaultTaskCreationDraft("script"),text:"Original"}});
 const events:import("@onepix/contracts").TaskSessionSubscriptionEventV1[]=[];const dispose=service.subscribe(event=>events.push(event));
 let release!:()=>void;const completion=new Promise<void>(resolve=>{release=resolve;});
 let accepted!:()=>void;const dispatched=new Promise<void>(resolve=>{accepted=resolve;});
 f.dependencies.kernel.startWithAcceptance=(taskId,request,options)=>{
  f.runs.set(taskId,{schema_version:1,task_id:taskId,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",created_at:f.now,updated_at:f.now,provider_invocation_scope:options?.provider_invocation_scope??"direct",origin:options!.origin!});
  accepted();
  return {accepted:Promise.resolve(),completion};
 };
 const running=f.entry.start("task_publish_manual",{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Original"}},id);
 try{
  await Promise.race([dispatched,running.then(()=>{throw Error("Original dispatch did not start");})]);
  await service.observeRunState("task_publish_manual");
  expect(events).toHaveLength(1);const event=events[0]!;expect("detail" in event&&event.detail).toMatchObject({task_session_id:id,revision:1,phase:"running",runs:[{task_id:"task_publish_manual",status:"running"}]});
  expect(f.runs.get("task_publish_manual")!.status).toBe("running");
  const run=f.runs.get("task_publish_manual")!;f.runs.set(run.task_id,{...run,origin:{kind:"creation",operation_id:"foreign",task_session_id:id}});
  await expect(service.observeRunState(run.task_id)).rejects.toThrow("creation_original_origin_mismatch");expect(events).toHaveLength(1);f.runs.set(run.task_id,run);
 }finally{release();await running;dispose();}
});
it.each(["running","pending"] as const)("routes explicitly requested original %s pipeline recovery through its existing kernel owner",async status=>{
 const f=await desktopFixture(),taskId="task_original_recovery";
 f.dependencies.kernel.startWithAcceptance=(id,request,options)=>{f.starts.push(id);f.runs.set(id,{schema_version:1,task_id:id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status,created_at:f.now,updated_at:f.now,provider_invocation_scope:options?.provider_invocation_scope??"direct",origin:options!.origin!});return {accepted:Promise.resolve(),completion:Promise.resolve()};};
 await f.entry.start(taskId,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Original source"}});
 const admission=(await f.entry.originalAdmission(taskId))!,before=await f.entry.sessions.get(admission.task_session_id),run=f.runs.get(taskId)!;
 const resume=vi.fn(async()=>{});f.dependencies.kernel.resume=resume;
 const restarted=new DesktopCreationEntry(f.dependencies),service=f.service();await service.initialize();
 expect((await service.get({schema_version:1,task_session_id:admission.task_session_id})).creation_capabilities).toEqual(["standard"]);
 expect(f.runs.get(taskId)).toEqual(run);expect(resume).not.toHaveBeenCalled();
 await restarted.resume(taskId,admission.task_session_id);
 expect(resume).toHaveBeenCalledExactlyOnceWith(taskId);expect(f.starts).toEqual([taskId]);expect(await restarted.admissions.get(admission.operation_id)).toEqual(admission);
 const after=await restarted.sessions.get(admission.task_session_id);expect(after?.operations[0]?.provider_calls).toEqual(before?.operations[0]?.provider_calls);
 f.runs.set(taskId,{...run,origin:{kind:"creation",task_session_id:admission.task_session_id,operation_id:"foreign"}});
 await expect(restarted.resume(taskId,admission.task_session_id)).rejects.toThrow("creation_original_origin_mismatch");expect(resume).toHaveBeenCalledTimes(1);
 f.runs.delete(taskId);await restarted.controller.recover(admission.task_session_id,admission.operation_id);
 expect((await restarted.sessions.get(admission.task_session_id))?.operations[0]?.status).toBe("unknown");
 f.runs.set(taskId,run);await restarted.resume(taskId,admission.task_session_id);
 expect(resume).toHaveBeenCalledTimes(1);expect(f.starts).toEqual([taskId]);
});
it.each(["failed", "interrupted"] as const)("resumes the exact stopped %s original pipeline after durable outcome reconciliation", async status => {
 const f=await desktopFixture(),taskId="task_original_retryable_recovery";
 f.dependencies.kernel.startWithAcceptance=(id,request,options)=>{f.starts.push(id);f.runs.set(id,{schema_version:1,task_id:id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",created_at:f.now,updated_at:f.now,provider_invocation_scope:options?.provider_invocation_scope??"direct",origin:options!.origin!});return {accepted:Promise.resolve(),completion:Promise.resolve()};};
 await f.entry.start(taskId,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Original source"}});
 const admission=(await f.entry.originalAdmission(taskId))!,before=(await f.entry.sessions.get(admission.task_session_id))!,run=f.runs.get(taskId)!;
 const stopped={...run,status,error:{code:"PROVIDER_TRANSIENT" as const,message:"Original temporary failure",retryable:true}};
 f.runs.set(taskId,stopped);
 expect(await f.entry.lookup(admission)).toMatchObject({status:"unknown"});
 await f.entry.controller.recover(admission.task_session_id,admission.operation_id);
 expect((await f.entry.sessions.get(admission.task_session_id))?.operations[0]?.status).toBe("unknown");
 expect(f.runs.get(taskId)).toEqual(stopped);
 const service=f.service();
 const resume=vi.fn(async(id:string)=>{
  expect(id).toBe(taskId);f.runs.set(taskId,run);
  // The actual resumed event arrives before any phase or provider guard runs.
  await service.observeRunState(taskId);
  const active=(await f.entry.sessions.get(admission.task_session_id))!.operations[0]!;
  expect(active.status).toBe("running");
  expect(active.authorization).toEqual(before.operations[0]!.authorization);
  expect(active.provider_calls).toEqual(before.operations[0]!.provider_calls);
 });f.dependencies.kernel.resume=resume;
 const restarted=new DesktopCreationEntry(f.dependencies);
 await restarted.resume(taskId,admission.task_session_id);
 expect(resume).toHaveBeenCalledExactlyOnceWith(taskId);expect(f.starts).toEqual([taskId]);
 expect(await restarted.admissions.get(admission.operation_id)).toEqual(admission);
 expect((await restarted.sessions.get(admission.task_session_id))?.operations[0]?.provider_calls).toEqual(before.operations[0]?.provider_calls);
 f.runs.set(taskId,{...stopped,origin:{kind:"creation",task_session_id:admission.task_session_id,operation_id:"foreign"}});
 await expect(restarted.resume(taskId,admission.task_session_id)).rejects.toThrow("creation_original_origin_mismatch");expect(resume).toHaveBeenCalledTimes(1);
});
it.each(["failed","cancelled"] as const)("does not resume a reconciled terminal %s pipeline",async status=>{
 const f=await desktopFixture(),taskId="task_original_terminal_recovery";
 f.dependencies.kernel.startWithAcceptance=(id,request,options)=>{f.runs.set(id,{schema_version:1,task_id:id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",created_at:f.now,updated_at:f.now,provider_invocation_scope:"direct",origin:options!.origin!});return {accepted:Promise.resolve(),completion:Promise.resolve()};};
 await f.entry.start(taskId,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Original"}});
 const admission=(await f.entry.originalAdmission(taskId))!,run=f.runs.get(taskId)!;
 f.runs.set(taskId,{...run,status,error:{code:"CONFIG_MISSING",message:"Original configuration missing",retryable:false}});
 await f.entry.controller.recover(admission.task_session_id,admission.operation_id);
 const resume=vi.fn(async()=>{});f.dependencies.kernel.resume=resume;
 await expect(new DesktopCreationEntry(f.dependencies).resume(taskId,admission.task_session_id)).rejects.toThrow(/not_resumable/);
 expect(resume).not.toHaveBeenCalled();
});
it("preserves only finite confirmed kernel failure evidence across original lookup and restart",async()=>{
 const f=await desktopFixture(),taskId="task_finite_original_failure";
 f.dependencies.kernel.startWithAcceptance=(id,request,options)=>{f.starts.push(id);f.runs.set(id,{schema_version:1,task_id:id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",created_at:f.now,updated_at:f.now,provider_invocation_scope:"direct",origin:options!.origin!});return {accepted:Promise.resolve(),completion:Promise.resolve()};};
 await f.entry.start(taskId,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Original"}});
 const admission=(await f.entry.originalAdmission(taskId))!,run=f.runs.get(taskId)!,error={code:"CONFIG_MISSING" as const,retryable:false};
 f.runs.set(taskId,{...run,status:"failed",error:{...error,message:"Sensitive upstream detail and /private/provider-response.log"}});
 const restarted=new DesktopCreationEntry(f.dependencies),outcome={status:"failed",provider_receipt:taskId,error};
 expect(await restarted.lookup(admission)).toEqual(outcome);
 await restarted.controller.recover(admission.task_session_id,admission.operation_id);
 const saved=(await new DesktopCreationEntry(f.dependencies).sessions.get(admission.task_session_id))!;
 expect(saved.operations[0]).toMatchObject({status:"failed",outcome});
 expect(JSON.stringify(saved.operations[0])).not.toMatch(/Sensitive upstream|provider-response/);
 await restarted.controller.recover(admission.task_session_id,admission.operation_id);
 expect(f.starts).toEqual([taskId]);
 f.runs.set(taskId,{...run,status:"failed",origin:{kind:"creation",operation_id:"foreign",task_session_id:admission.task_session_id},error:{...error,message:"Foreign refusal"}});
 await expect(restarted.lookup(admission)).rejects.toThrow("creation_original_origin_mismatch");
 expect(f.starts).toEqual([taskId]);
});

it.each(["exact", "saved scripts", "interrupted handoff", "foreign correlation", "foreign stage"] as const)("settles only the original terminal series script configuration failure on detail read (%s)", async boundary => {
 const f=await desktopFixture(),id=`task_session_${"s".repeat(26)}`;
 const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
 const {approvedTaskId}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-plan-entry.js");
 const {agentPlanBundleSchema}=await import("@onepix/agent-contracts");
 const {taskEventRecordSchema,taskMetadataSchema,pipelineCheckpointSchema}=await import("@onepix/domain");
 const {createProfileFromTemplate,createProviderConfigSnapshot}=await import("@onepix/provider-adapters");
 const {input}=await (await import("../../../../packages/application/test/series-production-fixture.js")).seriesProductionFixture(["E1"]);
 const project_id=input.manifest.project_id,plan=summary("1"),agentId=`agt_${"1".repeat(32)}`;
 const task=approvedTaskId(plan.bundle_digest),opId=`plan_${digest(task).slice(0,40)}`;
 const profile=createProfileFromTemplate({template_id:"openai",profile_id:`provider_profile_${"a".repeat(26)}`,alias:"Original text provider"});
 const model={...profile.models[0]!,verified:true};
 const selection={model_id:model.model_id,provider_id:profile.provider_id,profile_id:profile.profile_id};
 const snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[{...profile,enabled:true,credential_ref:`credential_${"a".repeat(26)}`,models:[model]}],defaults:{},agent_defaults:{}});
 const provider_snapshot={id:snapshot.snapshot_id,digest:digest(snapshot)};
 const document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"script_failure_series",revision:0,
  brief:{title:"Original series",objective:"Prepare the retained series",language:"en"},resource_bindings:[],artifacts:[],series:{}});
 const request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input:{...input,
  work:{id:document.id,revision:document.revision,digest:digest(document)},script_model:selection}});
 const bundle=agentPlanBundleSchema.parse({schema_version:1,agent_session_id:agentId,plan_id:plan.plan_id,bundle_digest:plan.bundle_digest,context_digest:plan.context_digest,
  model_digest:"d".repeat(64),prompt_digest:"e".repeat(64),registry_digest:"f".repeat(64),skill_set_digest:"a".repeat(64),skill:plan.skill,citations:[],status:"awaiting_approval",
  execution_request:{kind:"series-production",input:request.input},plan:{schema_version:1,pipeline:{id:"series-production",version:"1.0.0"},budget:plan.budget,
   capability_requirements:[],constraints:{},approval_points:[],max_steps:1,estimates:plan.estimates,
   steps:[{id:"scripts",description:"Prepare the series scripts",stage:"prepare_scripts",version:"1.0.0",tools:[]}],target_artifacts:[{kind:"video",path:"agent/series.mp4"}]}});
 const initial=await f.entry.sessions.create({task_session_id:id,scope:"project",project_id,document,resource_catalog_revision:0,execution_policy:{schema_version:1,mode:"plan_review",approved_plan_revision:null}});
 const stage="final",execution_policy={schema_version:1,mode:"plan_review",approved_plan_revision:4} as const;
 expect(await f.entry.sessions.store.save({...initial,revision:initial.revision+1,session:{...initial.session,current_stage:stage}},initial.revision)).toBe(true);
 await f.entry.sessions.setPolicy({task_session_id:id,expected_revision:initial.revision+1,operation_id:`approve_${digest(opId)}`,execution_policy});
 const base=creationAdmissionSchema.parse({schema_version:2,task_id:task,task_session_id:id,operation_id:opId,scope:"project",project_id,document,input_revision:0,
  resource_catalog_revision:0,resources:[],models:[],request,provider_snapshot,budget:{max_calls:8,max_cost_microunits:0},estimated_cost:{kind:"unknown"},
  intent_journal_revision:null,input_digest:digest(request),identity_digest:"0".repeat(64),admitted_at:f.now,
  source:{kind:"approved_plan",plan_revision:4,bundle,approval_id:"approved_series",approved_at:f.now}});
 const admission=await f.entry.admissions.save({...base,identity_digest:digest(creationAdmissionIdentity(base))});
 const correlation_id=`correlation_${"c".repeat(26)}`,capability="text";
 const call={id:`provider_${digest({task_id:task,capability,correlation_id}).slice(0,48)}`,status:"unknown",capability,provider_task_id:task,
  provider_snapshot_digest:provider_snapshot.digest,request_digest:"b".repeat(64),estimated_cost:{kind:"unknown"},created_at:f.now,updated_at:f.now} as const;
 const operation={id:opId,capability:"series-production",provider_id:"desktop_pipeline",provider_receipt:task,stage,document_revision:0,input_revision:0,input_digest:admission.input_digest,
  resource_versions:document.resource_bindings,authorization:creationAdmissionAuthorization(admission),estimated_cost:admission.estimated_cost,
  status:"failed",outcome:{status:"failed",provider_receipt:task,error:{code:"CONFIG_MISSING",retryable:false}},provider_calls:[call],created_at:f.now,updated_at:f.now,dispatched_at:f.now} as const;
 const state=(await f.entry.sessions.get(id))!;
 expect(await f.entry.sessions.store.save({...state,revision:state.revision+1,operations:[{...operation,provider_calls:[call]}]},state.revision)).toBe(true);
 await f.metadata.save({schema_version:1,task_session_id:id,project_id,kind:"agent",phase:"running",revision:0,created_at:f.now,updated_at:f.now,
  display_title:"Original series",output_policy:"project",agent_session_ids:[agentId],current_agent_session_id:agentId,run_task_ids:[task],
  agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}}},null);
 const error={code:"CONFIG_MISSING",message:"Provider operation failed (CONFIG_INVALID)",retryable:false,
  diagnostic:{stage:boundary==="foreign stage"?"prepare_shared_assets":"prepare_scripts",provider:{code:"CONFIG_INVALID",phase:"connect",provider_id:selection.provider_id,
   correlation_id:boundary==="foreign correlation"?`correlation_${"z".repeat(26)}`:correlation_id}}} as const;
 f.runs.set(task,{schema_version:1,task_id:task,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,provider_invocation_scope:"agent-interactive",
  status:"failed",error,created_at:f.now,updated_at:f.now,origin:{kind:"creation",task_session_id:id,operation_id:opId}});
 f.dependencies.tasks.loadMetadata=async task_id=>task_id===task?taskMetadataSchema.parse({task_id,created_at:f.now,status:"running",input:request.input}):undefined;
 f.dependencies.workspaces.load=async task_id=>task_id===task?{schema_version:1,task_id,display_title:"Original series",output_policy:"project",project_id,created_at:f.now,updated_at:f.now}:undefined;
 f.dependencies.savedSnapshots={loadForTask:async task_id=>task_id===task?snapshot:undefined};
 const resolved=resourceRefSchema.parse({schema_version:1,task_id:task,id:`res_${"r".repeat(26)}`,digest:"e".repeat(64)});
 f.dependencies.checkpoints={load:async task_id=>task_id===task?pipelineCheckpointSchema.parse({schema_version:1,task_id:task,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,
  request_sha256:admission.input_digest,original_request:request,updated_at:f.now,external_task_refs:{},completed_stage:"resolve_series",next_stage:"prepare_scripts",
  context:{schema_version:1,task_id:task,input:request.input,provider_snapshot:{provider_snapshot_id:provider_snapshot.id,provider_snapshot_sha256:provider_snapshot.id.slice("provider_snapshot_".length)},
   resolved,scripts:null,shared_assets:null,episodes:null,sealed:null,journal:null,assessment:null,output:null,verified:false}}):undefined};
 const events=[{type:"pipeline.started",pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version},
  {type:"stage.started",stage:"setup_environment"},{type:"stage.completed",stage:"setup_environment"},
  {type:"stage.started",stage:"resolve_series"},{type:"stage.completed",stage:"resolve_series"},{type:"stage.started",stage:"prepare_scripts"},{type:"pipeline.failed",error}];
 f.dependencies.events={read:async task_id=>task_id===task?events.map((event,sequence)=>taskEventRecordSchema.parse({schema_version:1,task_id:task,journal_sequence:sequence,
  kind:"pipeline",event:{schema_version:1,sequence,timestamp:f.now,...event}})):[]};
 const unexpected=async()=>{throw Error("Unexpected fresh execution");};
 const available=boundary==="saved scripts"||boundary==="interrupted handoff";
 const canReusePriorScripts=vi.fn(async()=>available);
 const resumeRoot=vi.fn(async(original:typeof admission)=>{
  expect(original).toEqual(admission);
  const current=(await f.entry.sessions.get(id))!;
  const [failed]=current.operations;
  expect(failed?.provider_calls?.[0]?.status).toBe("failed");
  await f.entry.sessions.store.save({...current,revision:current.revision+1,operations:[{...failed!,status:"running",outcome:{status:"running",provider_receipt:task}}]},current.revision);
 });
 const resume=vi.fn(async(original:typeof admission)=>{
  expect(original).toEqual(admission);
  const {error:_failure,...run}=f.runs.get(task)!;
  f.runs.set(task,{...run,status:"running"});
 });
 const series={prepare:unexpected,verify:unexpected,canReusePriorScripts,resumeRoot};
 f.dependencies.series=series;
 f.dependencies.approved={submit:unexpected,lookup:original=>f.entry.lookup(original),cancel:unexpected,resume,
  verifyResume:async original=>{expect(original).toEqual(admission);}};
 const recoveryChat=vi.fn(async()=>"The original script request failed.");
 const service=new adapter.CreationTaskSessionService({...f.service().dependencies,recoveryChat});
 const get=()=>service.get({schema_version:1,task_session_id:id});
 const detail=await get(),settled=(await f.entry.sessions.get(id))!;
 expect(detail.runs).toMatchObject([{task_id:task,status:"failed",selected:true}]);
 expect(settled.operations[0]?.outcome).toEqual(operation.outcome);
 expect(await f.entry.admissions.get(opId)).toEqual(admission);
 expect(f.starts).toEqual([]);
 if(boundary==="foreign correlation"||boundary==="foreign stage"){
  expect(settled.operations[0]?.provider_calls).toEqual([call]);
  expect(detail.creation?.recoverable_status.code).toBe("execution_result_unknown");
  return;
 }
 const recordedCall={...call,status:"failed",updated_at:new Date(f.now).toISOString()};
 expect(settled.operations[0]?.provider_calls).toEqual([recordedCall]);
 expect(detail.creation?.recoverable_status.code).not.toBe("execution_result_unknown");
 await get();
 expect(await f.entry.sessions.get(id)).toEqual(settled);
 const replied=await service.send({schema_version:1,task_session_id:id,expected_revision:detail.revision,idempotency_key:`task_session_operation_${"t".repeat(26)}`,
  message:"Where did the series stop?",conversation_only:true});
 expect(replied.conversation.at(-1)?.payload).toMatchObject({type:"assistant.reply",message:"The original script request failed."});
 expect(await f.entry.sessions.get(id)).toEqual(settled);
 expect(resume).not.toHaveBeenCalled();
 let expected_revision=settled.revision;
 if(boundary==="interrupted handoff"){
  const [failed]=settled.operations;
  // The outer recovery receipt committed, but the original kernel never started.
  expected_revision++;
  expect(await f.entry.sessions.store.save({...settled,revision:expected_revision,
   operations:[{...failed!,status:"running",outcome:{status:"running",provider_receipt:task}}]},settled.revision)).toBe(true);
 }
 await service.creationContinue({schema_version:1,task_session_id:id,expected_revision,document_revision:document.revision,
  operation_id:`task_session_operation_${"u".repeat(26)}`});
 if(available){
  expect(resumeRoot).toHaveBeenCalledExactlyOnceWith(admission,expect.any(AbortSignal));
  expect(resume).toHaveBeenCalledExactlyOnceWith(admission);
  expect((await f.entry.sessions.get(id))?.operations[0]?.provider_calls).toEqual([recordedCall]);
 }else{
  expect(resumeRoot).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
 }
 expect(f.starts).toEqual([]);
});

it("projects only exact finite Video refusal causes from the authenticated original failed run",async()=>{
 const f=await desktopFixture(),taskId="task_finite_video_refusal";
 f.dependencies.kernel.startWithAcceptance=(id,request,options)=>{f.starts.push(id);f.runs.set(id,{schema_version:1,task_id:id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",created_at:f.now,updated_at:f.now,provider_invocation_scope:"direct",origin:options!.origin!});return{accepted:Promise.resolve(),completion:Promise.resolve()};};
 await f.entry.start(taskId,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Original"}});
 const admission=(await f.entry.originalAdmission(taskId))!,run=f.runs.get(taskId)!,entry=new DesktopCreationEntry(f.dependencies),error={code:"PROVIDER_REJECTED" as const,retryable:false};
 for(const [category,reason]of [["invalid_request","invalid request parameters"],["permission","access permissions"],["quota","quota or account balance"],["content_policy","content policy"],["upstream","upstream processing failure"],["unknown","unknown"]]as const){
  f.runs.set(taskId,{...run,status:"failed",error:{...error,message:`Video provider rejected the request (HTTP 403; reason: ${reason})`}});
  expect(await entry.lookup(admission)).toEqual({status:"failed",provider_receipt:taskId,error:{...error,provider_rejection:{category,http_status:403}}});
 }
 for(const message of ["AccessDenied private provider response","DASHSCOPE_VIDEO_SUBMIT_REJECTION:403:permission","Video provider rejected the request (HTTP 403; reason: private-secret)","Video provider rejected the request (HTTP 200; reason: access permissions)","Video provider rejected the request (HTTP 999; reason: access permissions)","Video provider rejected the request (HTTP 403; reason: access permissions) sk-private-tail"]){
  f.runs.set(taskId,{...run,status:"failed",error:{...error,message}});expect(await entry.lookup(admission)).toEqual({status:"failed",provider_receipt:taskId,error});
 }
 f.runs.set(taskId,{...run,status:"failed",error:{...error,message:"Video provider rejected the task (reason: quota or account balance)"}});
 expect(await entry.lookup(admission)).toEqual({status:"failed",provider_receipt:taskId,error:{...error,provider_rejection:{category:"quota"}}});
 await entry.controller.recover(admission.task_session_id,admission.operation_id);
 const saved=(await new DesktopCreationEntry(f.dependencies).sessions.get(admission.task_session_id))!;
 expect(saved.operations[0]!.outcome).toMatchObject({status:"failed",error:{...error,provider_rejection:{category:"quota"}}});
 expect(JSON.stringify(saved.operations[0])).not.toMatch(/private|message|HTTP/u);expect(f.starts).toEqual([taskId]);
});
it.each(["retryable","local","interrupted","missing"] as const)("keeps %s kernel evidence unknown without another submission",async mode=>{
 const f=await desktopFixture(),taskId="task_still_unknown_failure";
 f.dependencies.kernel.startWithAcceptance=(id,request,options)=>{f.starts.push(id);f.runs.set(id,{schema_version:1,task_id:id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",created_at:f.now,updated_at:f.now,provider_invocation_scope:"direct",origin:options!.origin!});return {accepted:Promise.resolve(),completion:Promise.resolve()};};
 const request:Parameters<DesktopCreationEntry["start"]>[1]=mode==="local"?{schema_version:1 as const,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input:{schema_version:1,intent:{execution_id:"original_execution",owner:{kind:"creation",admission_id:"original_composition"}},expected_owner_digest:"a".repeat(64)}}:{schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Original"}};
 await f.entry.start(taskId,request);
 const admission=(await f.entry.originalAdmission(taskId))!,run=f.runs.get(taskId)!;
 if(mode==="missing")f.runs.delete(taskId);else f.runs.set(taskId,{...run,status:mode==="interrupted"?"interrupted":"failed",error:{code:"CONFIG_MISSING",message:"No terminal refusal may be invented",retryable:mode==="retryable"}});
 const restarted=new DesktopCreationEntry(f.dependencies);
 expect(await restarted.lookup(admission)).toEqual({status:"unknown",provider_receipt:taskId});
 await restarted.controller.recover(admission.task_session_id,admission.operation_id);
 expect((await restarted.sessions.get(admission.task_session_id))?.operations[0]?.outcome).toEqual({status:"unknown",provider_receipt:taskId});
 expect(f.starts).toEqual([taskId]);
});
it("publishes a failed original run even when its prior phase preview is no longer live",async()=>{
 const f=await desktopFixture(),taskId="task_failed_phase_projection";
 f.dependencies.kernel.startWithAcceptance=(id,request,options)=>{f.runs.set(id,{schema_version:1,task_id:id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",created_at:f.now,updated_at:f.now,provider_invocation_scope:"direct",origin:options!.origin!});return {accepted:Promise.resolve(),completion:Promise.resolve()};};
 await f.entry.start(taskId,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Original"}});
 const admission=(await f.entry.originalAdmission(taskId))!,state=(await f.entry.sessions.get(admission.task_session_id))!,preview=artifactRefSchema.parse({schema_version:1,task_id:taskId,id:`art_${"a".repeat(26)}`,kind:"video",digest:"a".repeat(64)});
 state.production_phase={proof:{schema_version:1,pipeline_operation_id:admission.operation_id,task_id:taskId,phase_id:"original_phase",request_digest:admission.input_digest,checkpoint_digest:"b".repeat(64),original_document_revision:state.document.revision,prepared_document_revision:state.document.revision,prepared_document_digest:"c".repeat(64),owner_id:"original_storyboard",owner_digest:"d".repeat(64)},publication_digest:"e".repeat(64),review:{id:"original_phase",stage:"rough_cut",document_revision:state.document.revision,artifacts:[],summary:"Original preview"},preview};
 await f.entry.sessions.store.save({...state,revision:state.revision+1},state.revision);
 const check=vi.fn(async()=>{throw Error("pipeline_storyboard_original_not_live");});f.dependencies.phasePreview=check;
 const quality=vi.fn(async()=>{throw Error("pipeline_quality_original_not_live");});
 state.current_quality={report_id:"original_quality",report_digest:"f".repeat(64),document_revision:state.document.revision,output:preview};
 const saved=(await f.entry.sessions.get(admission.task_session_id))!;await f.entry.sessions.store.save({...saved,current_quality:state.current_quality,revision:saved.revision+1},saved.revision);
 f.dependencies.quality={current:quality,completed:async()=>{throw Error("Unexpected quality publication");}};
 const assessment=vi.fn(async()=>{throw Error("pipeline_quality_original_not_live");});f.dependencies.assessments={current:assessment,record:async()=>{throw Error("Unexpected human assessment");}};
 const service=f.service(),events:unknown[]=[];service.subscribe(event=>events.push(event));
 await expect(service.get({schema_version:1,task_session_id:admission.task_session_id})).rejects.toThrow("pipeline_quality_original_not_live");
 delete f.dependencies.quality;
 await expect(service.get({schema_version:1,task_session_id:admission.task_session_id})).rejects.toThrow("pipeline_storyboard_original_not_live");
 f.runs.set(taskId,{...f.runs.get(taskId)!,status:"failed",error:{code:"WORKFLOW_FAILED",message:"Original media failure",retryable:false}});check.mockClear();quality.mockClear();f.dependencies.quality={current:quality,completed:async()=>{throw Error("Unexpected quality publication");}};
 await service.observeRunOutcome(taskId,"failed");
 expect(events).toHaveLength(1);expect(events[0]).toMatchObject({detail:{runs:[{task_id:taskId,status:"failed"}]}});expect(check).not.toHaveBeenCalled();expect(quality).not.toHaveBeenCalled();expect(events[0]).not.toHaveProperty("detail.creation.quality_report");expect(events[0]).not.toHaveProperty("detail.creation.phase_preview");expect(assessment).not.toHaveBeenCalled();expect(events[0]).not.toHaveProperty("detail.creation_assessment");
 await expect(service.get({schema_version:1,task_session_id:admission.task_session_id,creation_preview:{document_revision:state.document.revision,artifact:preview}})).rejects.toThrow("pipeline_storyboard_original_not_live");
});
it("isolates stale recovery while restoring unpublished work and reconciling unrelated receipts", async () => {
  const f = await desktopFixture();
  const request = {
    schema_version: 1 as const,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    input: {
      topic: "Film"
    }
  };
  const save = f.entry.sessions.store.save.bind(f.entry.sessions.store);
  let crash = true;
  f.entry.sessions.store.save = async (state, revision) => {
    if (crash && state.operations.some(op => op.status === "dispatched")) {
      crash = false;
      throw Error("crash_before_dispatch");
    }
    return save(state, revision);
  };
  await expect(f.entry.start("task_stale", request)).rejects.toThrow("crash_before_dispatch");
  const stale = (await f.metadata.list({
    limit: 10
  })).items[0]!;
  await f.entry.controller.send({
    task_session_id: stale.task_session_id,
    event_id: "newer_feedback",
    text: "Change the direction"
  });
  const before = (await f.entry.sessions.get(stale.task_session_id))!;
  const admissionSave = f.entry.admissions.save.bind(f.entry.admissions);
  f.entry.admissions.save = async value => {
    await admissionSave(value);
    throw Error("crash_after_admission");
  };
  await expect(f.entry.start("task_unpublished", request)).rejects.toThrow("crash_after_admission");
  f.entry.admissions.save = admissionSave;
  await f.entry.start("task_unrelated", request);
  const unrelatedAdmission=(await f.entry.originalAdmission("task_unrelated"))!;
  f.runs.set("task_unrelated", {
    origin:{kind:"creation",operation_id:unrelatedAdmission.operation_id,task_session_id:unrelatedAdmission.task_session_id},
    schema_version: 1,
    task_id: "task_unrelated",
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    status: "failed",
    created_at: f.now,
    updated_at: f.now
  });
  const originalRun=f.runs.get("task_unrelated")!;
  f.runs.set("task_unrelated",{...originalRun,origin:undefined});
  await expect(f.entry.lookup(unrelatedAdmission)).rejects.toThrow("creation_original_origin_mismatch");
  f.runs.set("task_unrelated",originalRun);
  await expect(f.service().initialize()).resolves.toBeUndefined();
  const after = (await f.entry.sessions.get(stale.task_session_id))!;
  expect(after.operations[0]).toEqual(before.operations[0]);
  expect(f.starts.filter(id => id === "task_stale")).toHaveLength(0);
  const all = (await f.metadata.list({
    limit: 10
  })).items;
  const unrelated = all.find(item => item.run_task_ids.includes("task_unrelated"))!;
  expect((await f.entry.sessions.get(unrelated.task_session_id))?.operations[0]?.status).toBe("unknown");
  expect(f.starts.filter(id => id === "task_unrelated")).toHaveLength(1);
  const restored = all.find(item => item.run_task_ids.includes("task_unpublished"))!;
  expect(await f.entry.sessions.get(restored.task_session_id)).toBeUndefined();
  expect(f.starts.filter(id => id === "task_unpublished")).toHaveLength(0);
  const originalUnpublished = (await f.entry.originalAdmission("task_unpublished"))!;
  await f.entry.start("task_unpublished", request);
  await f.entry.start("task_unpublished", request);
  expect(await f.entry.originalAdmission("task_unpublished")).toEqual(originalUnpublished);
  await f.entry.resume("task_unrelated", unrelatedAdmission.task_session_id);
  expect((await f.entry.sessions.get(unrelated.task_session_id))?.operations[0]?.status).toBe("failed");
  expect(f.starts.filter(id => id === "task_unrelated")).toHaveLength(1);
  expect((await f.entry.sessions.get(stale.task_session_id))?.operations[0]).toEqual(before.operations[0]);
  expect((await f.entry.sessions.get(restored.task_session_id))?.operations).toHaveLength(1);
  expect(f.starts.filter(id => id === "task_unpublished")).toHaveLength(1);
});
it.each(["completed", "succeeded", "adopted", "concurrent", "two-gets", "paginated", "retained", "retained-two-gets", "published", "replaced", "edited", "running", "foreign", "proof-refusal", "busy", "cancelled", "owner-expired"] as const)("opens a restarted current run with original completion reconciliation (%s)", async mode => {
  const f = await desktopFixture(), taskId = "task_completed_before_creation_adoption";
  f.dependencies.kernel.startWithAcceptance = (id, request, options) => {
    f.starts.push(id);
    f.runs.set(id, { schema_version: 1, task_id: id, pipeline_id: request.pipeline_id, pipeline_version: request.pipeline_version, status: "running", created_at: f.now, updated_at: f.now, provider_invocation_scope: "direct", origin: options!.origin! });
    return { accepted: Promise.resolve(), completion: Promise.resolve() };
  };
  if (mode === "paginated") {
    // Existing user history precedes this original admission; no newer intent is added.
    const id = `task_session_${createHash("sha256").update(JSON.stringify(taskId)).digest("hex").slice(0, 26)}` as const;
    for (const index of [1, 2]) {
      const head = await f.entry.journal.readHead(id);
      await f.entry.journal.append({ schema_version: 2, task_session_id: id, event_id: `completion_message_${index}`, sequence: head?.event_count ?? 0, timestamp: f.now, document_revision: 0, stage: "brief", payload: { type: "user.message", text: `Original message ${index}` } }, head?.revision ?? null);
    }
  }
  await f.entry.start(taskId, { schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input: { topic: "Original completed film" } });
  const admission = (await f.entry.originalAdmission(taskId))!, before = (await f.entry.sessions.get(admission.task_session_id))!;
  expect(before.operations[0]?.status).toBe("running");
  const run = f.runs.get(taskId)!;
  f.runs.set(taskId, { ...run, status: mode === "running" ? "running" : "completed", ...(mode === "foreign" ? { origin: { kind: "standalone" } } : {}) });
  const service = f.service(), entry = service.dependencies.entry;
  const changes: import("@onepix/contracts").TaskSessionSubscriptionEventV1[] = [];
  service.subscribe(event => changes.push(event));
  const video = artifactRefSchema.parse({ schema_version: 1, task_id: taskId, id: `art_${"a".repeat(26)}`, kind: "video", digest: "b".repeat(64) });
  const controller = new AbortController();
  let expired = false;
  const observing = Promise.withResolvers<void>(), continueLookup = Promise.withResolvers<void>();
  const lookup = vi.fn(async () => {
    if (mode === "proof-refusal") throw Error("original_completion_proof_refused");
    if (mode === "cancelled") controller.abort(Error("completion read cancelled"));
    if (mode === "owner-expired") expired = true;
    if (mode === "two-gets") { observing.resolve(); await continueLookup.promise; }
    return { status: "succeeded", provider_receipt: taskId, artifacts: [video] };
  });
  entry.controller.dependencies.kernel.lookup = lookup;
  const resolveCompleted = vi.fn(async (original: typeof admission) => ({ ...original.document, revision: original.document.revision + 1, artifacts: [{ id: "final_video", revision: 0, kind: "video" as const, digest: video.digest, content: video, dependencies: [] }] }));
  const published = vi.fn(async () => {
    if (mode !== "adopted") return;
    const state = (await entry.sessions.get(admission.task_session_id))!;
    const publication = { report_id: "quality_original_completed", report_digest: "c".repeat(64), document_revision: state.document.revision, output: video };
    expect(await entry.sessions.store.save({ ...state, revision: state.revision + 1, current_quality: publication, quality_reports: [publication] }, state.revision)).toBe(true);
  });
  entry.controller.dependencies.adoption = { resolve: resolveCompleted, published };
  if (mode === "succeeded" || mode === "adopted" || mode === "edited") {
    entry.controller.dependencies.adoption.resolve = async () => undefined;
    await entry.controller.recover(admission.task_session_id, admission.operation_id);
    expect((await entry.sessions.get(admission.task_session_id))!.operations[0]!.status).toBe("succeeded");
    entry.controller.dependencies.adoption.resolve = resolveCompleted;
  }
  if (mode === "adopted" || mode === "edited") {
    entry.dependencies.quality = { completed: async () => {}, current: async () => undefined };
    entry.controller.dependencies.adoption.published = async () => { throw Error("interrupted before quality publication"); };
    await expect(entry.controller.recover(admission.task_session_id, admission.operation_id)).rejects.toThrow("interrupted before quality publication");
    const interrupted = (await entry.sessions.get(admission.task_session_id))!;
    expect(interrupted.receipts.some(receipt => receipt.operation_id === `adopt_${createHash("sha256").update(JSON.stringify(admission.operation_id)).digest("hex")}`)).toBe(true);
    expect(interrupted.current_quality).toBeUndefined();
    entry.controller.dependencies.adoption.published = published;
    if (mode === "edited") await entry.sessions.reviseDocument({ task_session_id: admission.task_session_id, operation_id: "edit_after_interrupted_publication", expected_revision: interrupted.revision, document: videoCreationDocumentSchema.parse({ ...interrupted.document, revision: interrupted.document.revision + 1, brief: { ...interrupted.document.brief, title: "Later user edit" } }) });
  }
  if (mode === "concurrent" || mode === "replaced") {
    const winner: NonNullable<adapter.CreationTaskSessionServiceDependencies["ownership"]>["withSession"] = async (_id, active, operation) => {
      if (mode === "replaced") {
        const latest = (await f.metadata.get(admission.task_session_id))!;
        expect(await f.metadata.save({ ...latest, revision: latest.revision + 1, run_task_ids: ["task_later_submission"] }, latest.revision)).toBe(true);
      } else await entry.controller.recover(admission.task_session_id, admission.operation_id);
      return operation(active);
    };
    service.dependencies.ownership = { withSession: winner, withSessionControl: winner, withTaskControl: winner, currentSignal: () => undefined, joinSession:async()=>{throw Error("unexpected completion join");}, untilAccepted: async () => { throw Error("unexpected execution acceptance"); } };
  }
  if (mode === "retained" || mode === "retained-two-gets") await entry.controller.recover(admission.task_session_id, admission.operation_id);
  if (mode === "published") await service.observeRunOutcome(taskId, "completed");
  if (mode === "owner-expired") vi.spyOn(entry, "recoveryAdmission").mockReturnValue({ signal: controller.signal, verify: async () => { if (expired) throw Error("execution_owner_expired"); }, assertActive: () => { if (expired) throw Error("execution_owner_expired"); } });
  let foreignOwner: Promise<void> | undefined, releaseForeign: (() => void) | undefined;
  if (mode === "busy" || mode === "two-gets") {
    const { NativeExecutionOwnership } = await import("../../../../packages/node-engine/src/execution-ownership.js");
    await mkdir(createOnePixUserDataLayoutFromRoot(join(f.root, ".onepix"), onePixPathFlavorForPlatform(process.platform)).dataRoot, { recursive: true });
    const options = { onePixRoot: join(f.root, ".onepix"), executionMode: "development" as const, nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard", `${process.platform}-${process.arch}`) };
    const current = new NativeExecutionOwnership(options), other = new NativeExecutionOwnership(options), entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    service.dependencies.ownership = current;
    entry.dependencies.ownership = current;
    if (mode === "busy") {
    releaseForeign = finish.resolve;
    foreignOwner = other.withSession(admission.task_session_id, controller.signal, async () => { entered.resolve(); await finish.promise; });
    void foreignOwner.catch(entered.reject);
    await entered.promise;
    }
  }
  const request = { schema_version: 1 as const, task_session_id: admission.task_session_id, ...(mode === "paginated" ? { conversation_page_size: 1 } : {}) };
  try { if (mode === "foreign" || mode === "cancelled" || mode === "owner-expired") {
    await expect(service.get(request, controller.signal)).rejects.toThrow(mode === "foreign" ? "creation_original_origin_mismatch" : mode === "cancelled" ? "completion read cancelled" : "execution_owner_expired");
    expect((await entry.sessions.get(admission.task_session_id))?.operations[0]?.status).toBe("running");
    expect(resolveCompleted).not.toHaveBeenCalled();
    expect(published).not.toHaveBeenCalled();
  } else if (mode === "edited") {
    const edited = (await entry.sessions.get(admission.task_session_id))!;
    await service.get(request);
    expect((await entry.sessions.get(admission.task_session_id))!).toEqual(edited);
    expect(resolveCompleted).toHaveBeenCalledTimes(1);
    expect(published).not.toHaveBeenCalled();
    expect(changes).toHaveLength(0);
    expect(lookup).toHaveBeenCalledTimes(1);
  } else if (mode === "replaced") {
    const detail = await service.get(request);
    expect(detail.runs.map(run => run.task_id)).toEqual(["task_later_submission"]);
    expect((await entry.sessions.get(admission.task_session_id))!.document).toEqual(before.document);
    expect(resolveCompleted).not.toHaveBeenCalled();
    expect(published).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  } else {
    let detail: Awaited<ReturnType<typeof service.get>>;
    if (mode === "retained-two-gets") {
      const details = await Promise.all([service.get(request), service.get(request)]);
      detail = details[0]!;
      expect(details[1]?.phase).toBe("idle");
    } else if (mode === "two-gets") {
      const first = service.get(request); void first.catch(observing.reject); await observing.promise;
      try { expect((await service.get(request)).phase).toBe("running"); }
      finally { continueLookup.resolve(); detail = await first; }
    } else detail = await service.get(request);
    const completed = ["completed", "succeeded", "adopted", "concurrent", "two-gets", "paginated", "retained", "retained-two-gets", "published"].includes(mode);
    expect(detail.phase).toBe(completed ? "idle" : "running");
    expect((await entry.sessions.get(admission.task_session_id))?.operations[0]?.status).toBe(completed ? "succeeded" : mode === "proof-refusal" ? "unknown" : "running");
    if (completed) {
      expect(changes).toHaveLength(1);
      expect(changes[0] && "detail" in changes[0] ? changes[0].detail.creation_document?.artifacts : []).toEqual(expect.arrayContaining([expect.objectContaining({ content: video })]));
      if (mode === "paginated") {
        expect(detail.conversation).toHaveLength(1);
        expect(changes[0] && "detail" in changes[0] ? changes[0].detail.conversation : []).toHaveLength(2);
      }
      const settled = (await entry.sessions.get(admission.task_session_id))!;
      if(mode==="adopted")expect(detail.creation?.aggregate_revision).toBe(settled.revision);
      expect(settled.document.artifacts.some(artifact => artifact.digest === video.digest)).toBe(true);
      expect(settled.document.revision).toBe(admission.document.revision + 1);
      if (mode === "adopted") expect(settled.current_quality?.output).toEqual(video);
      await service.get(request);
      expect((await entry.sessions.get(admission.task_session_id))!.revision).toBe(settled.revision);
      expect(resolveCompleted).toHaveBeenCalledTimes(1);
      expect(published).toHaveBeenCalledTimes(1);
      expect(changes).toHaveLength(1);
    }
    if (mode === "proof-refusal") expect(detail.creation?.recoverable_status.code).toBe("execution_result_unknown");
    else await service.get(request);
    expect(lookup).toHaveBeenCalledTimes(mode === "completed" || mode === "succeeded" || mode === "adopted" || mode === "concurrent" || mode === "two-gets" || mode === "paginated" || mode === "retained" || mode === "retained-two-gets" || mode === "published" || mode === "proof-refusal" ? 1 : 0);
  }
  expect(f.starts).toEqual([taskId]);
  } finally { releaseForeign?.(); await foreignOwner; }
});
it("lists seven sidebar rows without full details, journals, or model and media projections", async () => {
  const f=await desktopFixture(),service=f.service(),id=`task_session_${"a".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Sidebar 0",output_policy:"global"});
  const first=(await f.metadata.get(id))!;
  for(const digit of ["b","c","d","e","f","g"]) await f.metadata.save({...first,task_session_id:`task_session_${digit.repeat(26)}`,display_title:`Sidebar ${digit}`},null);
  const metadataBefore=await f.metadata.list({limit:10});
  const fullDetail=vi.spyOn(service,"get").mockRejectedValue(Error("full_detail_is_not_a_sidebar_summary"));
  const journal=vi.spyOn(service.dependencies.entry.journal,"visit").mockRejectedValue(Error("sidebar_must_not_replay_conversation"));
  const head=vi.spyOn(service.dependencies.entry.journal,"readHead").mockRejectedValue(Error("sidebar_must_not_project_current_work"));
  const initialization=vi.spyOn(service.dependencies.entry.initializations,"get").mockRejectedValue(Error("sidebar_must_not_project_source_authority"));
  const plan=vi.spyOn(f.planner,"get").mockRejectedValue(Error("sidebar_must_not_project_full_plan"));
  const page=await service.list({schema_version:1,project_id:null,page_size:10});
  expect(page.items).toHaveLength(7);
  expect(page.items.map(row=>row.task_session_id)).toEqual(metadataBefore.items.map(row=>row.task_session_id));
  expect(page.items.every(row=>row.phase==="conversing"&&row.run_count===0)).toBe(true);
  expect(page.items[0]).toMatchObject({display_title:"Sidebar 0",kind:"agent",output_policy:"global",revision:first.revision});
  for(const heavy of [fullDetail,journal,head,initialization,plan]) expect(heavy).not.toHaveBeenCalled();
  expect(await f.metadata.list({limit:10})).toEqual(metadataBefore);
  expect(f.starts).toEqual([]);
});
it("reads only the latest linked run for a sidebar summary and omits unverified completed media availability", async () => {
  const f=await desktopFixture(),service=f.service(),id=`task_session_${"s".repeat(26)}`;
  await f.metadata.save({schema_version:1,task_session_id:id,kind:"manual",phase:"draft",revision:0,created_at:f.now,updated_at:f.now,display_title:"Film history",output_policy:"global",agent_session_ids:[],run_task_ids:["task_old_film","task_new_film"]},null);
  const load=vi.spyOn(service.dependencies.entry.dependencies.tasks,"loadRun").mockImplementation(async task_id=>{
    if(task_id!=="task_new_film")throw Error("sidebar_must_not_load_older_runs");
    return {schema_version:1,task_id,pipeline_id:"standard",pipeline_version:"1.0.0",provider_invocation_scope:"direct",status:"completed",created_at:f.now,updated_at:f.now};
  });
  const row=(await service.list({schema_version:1})).items[0]!;
  expect(row).toMatchObject({task_session_id:id,run_count:2});
  expect(row.latest_run).toMatchObject({
    task_id: "task_new_film", ordinal: 2, selected: true, status: "completed", artifact_available: false,
  });
  expect(load).toHaveBeenCalledExactlyOnceWith("task_new_film");
  expect(f.starts).toEqual([]);
});
it.each(["run id","run origin","session id","session scope"] as const)("rejects a sidebar row with a foreign %s", async mismatch=>{
  const f=await desktopFixture(),service=f.service(),id=`task_session_${"v".repeat(26)}`,foreign=`task_session_${"w".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"v".repeat(26)}`,display_title:"Bound sidebar",output_policy:"global"});
  const metadata=(await f.metadata.get(id))!,state=(await service.dependencies.entry.sessions.get(id))!;
  await f.metadata.save({...metadata,revision:metadata.revision+1,run_task_ids:["task_sidebar_original"]},metadata.revision);
  if(mismatch==="run id"||mismatch==="run origin"){
    f.runs.set("task_sidebar_original",{schema_version:1,task_id:mismatch==="run id"?"task_foreign_run":"task_sidebar_original",pipeline_id:"standard",pipeline_version:"1.0.0",provider_invocation_scope:"direct",status:"running",created_at:f.now,updated_at:f.now,...(mismatch==="run origin"?{origin:{kind:"creation",task_session_id:foreign,operation_id:"foreign_operation"}}:{})});
  } else vi.spyOn(service.dependencies.entry.sessions,"get").mockResolvedValue({...state,session:{...state.session,...(mismatch==="session id"?{task_session_id:foreign}:{scope:"project",project_id:`project_${"x".repeat(26)}`})}});
  await expect(service.list({schema_version:1})).rejects.toThrow(mismatch.startsWith("run")?"task_session_original_run_mismatch":"task_session_original_scope_mismatch");
  expect(f.starts).toEqual([]);
});
it.each(["verified", "missing checkpoint", "wrong receipt", "invalid publication", "user cancelled", "cancel during verification", "busy owner",
  "startup interrupted", "interrupted before finalize event", "interrupted during replay", "interrupted missing checkpoint", "interrupted cancelled event", "publish unavailable"] as const)(
  "opens an abandoned finalized composition from its exact original evidence (%s)", async mode => {
    const f = await desktopFixture(), task = `task_${"e".repeat(26)}`;
    const request = pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "creation.compose", pipeline_version: "1.0.0",
      input: { schema_version: 1, intent: { execution_id: "original_execution", owner: { kind: "creation", admission_id: "original_composition" } }, expected_owner_digest: "a".repeat(64) } });
    await f.entry.start(task, request);
    const owner = (await f.entry.originalAdmission(task))!, id = owner.task_session_id;
    const run = { schema_version: 1, task_id: task, pipeline_id: request.pipeline_id, pipeline_version: request.pipeline_version,
      provider_invocation_scope: "direct", created_at: f.now, updated_at: f.now, origin: { kind: "creation", operation_id: owner.operation_id, task_session_id: id } } as const;
    const failure = { code: "WORKFLOW_FAILED", message: "Pipeline execution failed", retryable: false } as const;
    const interrupted = mode.includes("interrupted");
    const canRecover = ["verified", "startup interrupted", "interrupted before finalize event", "interrupted during replay"].includes(mode);
    f.runs.set(task, interrupted ? { ...run, status: "interrupted" } : { ...run, status: "failed", error: failure });
    const ref = artifactRefSchema.parse({ schema_version: 1, task_id: task, id: `art_${"v".repeat(26)}`, kind: "video", digest: "a".repeat(64) });
    const receipt = resourceRefSchema.parse({ schema_version: 1, task_id: task, id: `res_${"r".repeat(26)}`, digest: "b".repeat(64) });
    const { creationCompositionOutputSchema, compositionCompletionOutput } = await import("@onepix/pipelines/creation-composition");
    const output = creationCompositionOutputSchema.parse({ schema_version: 1, task_id: task, pipeline: { id: "creation.compose", version: "1.0.0" },
      final_video: ref, thumbnail: { ...ref, id: `art_${"i".repeat(26)}`, kind: "image" }, receipt_ref: receipt,
      work: { id: owner.document.id, revision: owner.document.revision, digest: createHash("sha256").update(canonicalCreationValue(owner.document)).digest("hex") },
      variant: { id: "original", revision: 0, purpose: "export", policy_version: "composition-v1" },
      probe: { format: { duration: 3, format_name: "mp4" }, streams: [{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920, pixel_format: "yuv420p", r_frame_rate: "30/1" }] }, evidence: {} });
    const { taskMetadataSchema, pipelineCheckpointSchema, artifactRecordSchema } = await import("@onepix/domain");
    const checkpoint = pipelineCheckpointSchema.parse({ schema_version: 1, task_id: task, pipeline_id: request.pipeline_id, pipeline_version: request.pipeline_version,
      request_sha256: owner.input_digest, original_request: request, updated_at: f.now, external_task_refs: {}, completed_stage: "finalize", next_stage: null,
      context: { schema_version: 1, task_id: task, admitted: true, input: request.input, output, receipt_ref: mode === "wrong receipt" ? { ...receipt, digest: "f".repeat(64) } : receipt } });
    const events: import("@onepix/domain").TaskEventRecordV1[] = [];
    const append = (event: import("@onepix/domain").PipelineEventV1) => events.push({ schema_version: 1, task_id: task, journal_sequence: events.length, kind: "pipeline", event });
    const header = { schema_version: 1, timestamp: f.now } as const;
    append({ ...header, sequence: 0, type: "pipeline.started", pipeline_id: request.pipeline_id, pipeline_version: request.pipeline_version });
    append({ ...header, sequence: 1, type: "stage.started", stage: "finalize" });
    if (mode !== "interrupted before finalize event") append({ ...header, sequence: 2, type: "stage.completed", stage: "finalize" });
    if (!interrupted || mode === "interrupted during replay") append({ ...header, sequence: 3, type: "pipeline.failed", error: failure });
    if (mode === "interrupted during replay") append({ ...header, sequence: 0, type: "pipeline.resumed", pipeline_id: request.pipeline_id, pipeline_version: request.pipeline_version });
    if (mode === "interrupted cancelled event") append({ ...header, sequence: 3, type: "pipeline.cancelled", error: { code: "TASK_CANCELLED", message: "Cancelled", retryable: false } });
    f.dependencies.events = { read: async () => events };
    f.dependencies.artifacts.list = async () => [artifactRecordSchema.parse({ schema_version: 1, task_id: task, path: `media/${ref.id}.mp4`, kind: "video", sha256: ref.digest, size: 22, created_at: f.now })];
    f.dependencies.tasks.loadMetadata = async () => taskMetadataSchema.parse({ task_id: task, created_at: f.now, completed_at: f.now, input: request.input, status: "completed", result: output });
    f.dependencies.checkpoints = { load: async () => mode.includes("missing checkpoint") ? undefined : checkpoint };
    const verify = vi.fn(async () => { if (mode === "invalid publication") throw Error("original_receipt_mismatch"); });
    const replay = vi.fn(async () => {
      append({ ...header, sequence: 3, type: "pipeline.completed", output: compositionCompletionOutput(output) });
      f.runs.set(task, { ...run, status: "completed" });
    });
    if (mode === "publish unavailable") replay.mockImplementationOnce(async () => {
      append({ ...header, sequence: 0, type: "pipeline.resumed", pipeline_id: request.pipeline_id, pipeline_version: request.pipeline_version });
      append({ ...header, sequence: 1, type: "pipeline.failed", error: failure });
      throw Error("Export destination unavailable");
    });
    f.dependencies.finalizedComposition = { verify, replay };
    f.dependencies.composition = { verify: async (_owner, original) => creationCompositionOutputSchema.parse(original) };
    await f.entry.controller.recover(id, owner.operation_id);
    expect((await f.entry.sessions.get(id))?.operations.find(op => op.id === owner.operation_id)?.status).toBe("unknown");
    const service = f.service();
    const cancel = async () => {
      const head = await f.entry.journal.readHead(id);
      await f.entry.journal.append({ schema_version: 2, task_session_id: id, event_id: "cancel_after_export", sequence: head?.event_count ?? 0, timestamp: f.now,
        document_revision: owner.document.revision, stage: "brief", payload: { type: "control.notice", text: "The user cancelled future progression." } }, head?.revision ?? null);
    };
    if (mode === "user cancelled") await cancel();
    if (mode === "cancel during verification") verify.mockImplementationOnce(cancel);
    let release: (() => void) | undefined, live: Promise<void> | undefined;
    if (mode === "verified" || mode === "busy owner") {
      const { NativeExecutionOwnership } = await import("../../../../packages/node-engine/src/execution-ownership.js");
      const onePixRoot = join(f.root, ".onepix");
      await mkdir(createOnePixUserDataLayoutFromRoot(onePixRoot, onePixPathFlavorForPlatform(process.platform)).dataRoot, { recursive: true });
      const options = { onePixRoot, executionMode: "development" as const, nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard", `${process.platform}-${process.arch}`) };
      const locks = new NativeExecutionOwnership(options);
      service.dependencies.ownership = locks;
      service.dependencies.entry.dependencies.ownership = locks;
      f.dependencies.finalizedComposition.replay = () => locks.withTask(task, new AbortController().signal, async () => {
        await locks.verifyTask(id);
        await locks.verifyTask(task);
        await replay();
      });
      if (mode === "busy owner") {
        const other = new NativeExecutionOwnership(options), entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
        release = finish.resolve;
        live = other.withSession(id, new AbortController().signal, async () => { entered.resolve(); await finish.promise; });
        void live.catch(entered.reject);
        await entered.promise;
      }
    }
    try {
      await service.list({ schema_version: 1 });
      expect(replay).not.toHaveBeenCalled();
      const views = await Promise.all([0, 1].map(() => service.get({ schema_version: 1, task_session_id: id })));
      const again = await service.get({ schema_version: 1, task_session_id: id });
      for (const view of [...views, again]) {
        expect(view.runs[0]).toMatchObject({ task_id: task, status: canRecover ? "completed" : "failed", artifact_available: canRecover });
        if (canRecover) {
          expect(view.creation?.phase).toBe("completed");
          expect(view.creation_document?.artifacts.map(row => row.content)).toContainEqual(ref);
        }
      }
      expect(verify).toHaveBeenCalledTimes(canRecover || mode === "publish unavailable" || mode === "invalid publication" || mode === "cancel during verification" ? 1 : 0);
      expect(replay).toHaveBeenCalledTimes(canRecover || mode === "publish unavailable" ? 1 : 0);
      if (mode === "publish unavailable") {
        const explicitResume = vi.fn(async () => undefined);
        f.dependencies.kernel.resume = explicitResume;
        await f.entry.resume(task, id);
        expect(explicitResume).toHaveBeenCalledExactlyOnceWith(task);
        vi.spyOn(f.clock, "now").mockReturnValue(new Date(Date.parse(f.now) + 60_000));
        const repaired = await service.get({ schema_version: 1, task_session_id: id });
        expect(repaired.runs[0]).toMatchObject({ task_id: task, status: "completed", artifact_available: true });
        expect(replay).toHaveBeenCalledTimes(2);
      }
      if (interrupted && !canRecover) expect(f.runs.get(task)?.status).toBe("interrupted");
      if (mode === "interrupted missing checkpoint") {
        const resume = vi.fn(async () => undefined);
        f.dependencies.kernel.resume = resume;
        await f.entry.resume(task, id);
        expect(resume).toHaveBeenCalledExactlyOnceWith(task);
      }
      expect(f.starts).toEqual([task]);
    } finally { release?.(); await live; }
  },
);
it("keeps sidebar reads passive while an original completed kernel result awaits canonical reconciliation", async()=>{
  const f=await desktopFixture(),task_id="task_sidebar_abandoned_completion";
  await f.entry.start(task_id,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Completed elsewhere"}});
  const admission=(await f.entry.originalAdmission(task_id))!,id=admission.task_session_id;
  const current=(await f.entry.sessions.get(id))!;
  const unknown={...current,revision:current.revision+1,operations:current.operations.map(op=>op.id===admission.operation_id?{...op,status:"unknown" as const,outcome:{status:"unknown" as const}}:op)};
  expect(await f.entry.sessions.store.save(unknown,current.revision)).toBe(true);
  f.runs.set(task_id,{schema_version:1,task_id,pipeline_id:"standard",pipeline_version:"1.0.0",provider_invocation_scope:"direct",status:"completed",origin:{kind:"creation",operation_id:admission.operation_id,task_session_id:id},created_at:f.now,updated_at:f.now});
  const service=f.service(),lookup=vi.fn(async()=>({status:"succeeded" as const,provider_receipt:task_id,artifacts:[]}));
  service.dependencies.entry.controller.dependencies.kernel.lookup=lookup;
  // This phase fixture has a terminal kernel receipt and no media publication.
  service.dependencies.entry.controller.dependencies.adoption={resolve:async()=>undefined};
  const metadata=(await f.metadata.get(id))!;
  expect((await service.list({schema_version:1,phase:"running"})).items).toMatchObject([{task_session_id:id,phase:"running",run_count:1}]);
  expect(lookup).not.toHaveBeenCalled();
  expect(await f.entry.sessions.get(id)).toEqual(unknown);
  expect(await f.metadata.get(id)).toEqual(metadata);
  expect((await service.get({schema_version:1,task_session_id:id})).phase).toBe("idle");
  expect(lookup).toHaveBeenCalledOnce();
  expect((await service.list({schema_version:1,phase:"idle"})).items.map(row=>row.task_session_id)).toEqual([id]);
  expect((await service.list({schema_version:1,phase:"running"})).items).toEqual([]);
  expect(f.starts).toEqual([task_id]);
});
it.each(["same revision", "revised work", "unknown provider call"] as const)("settles a completed historical series receipt on detail reopen only with settled calls (%s)", async mode => {
  const f = await desktopFixture();
  const id = `task_session_${"s".repeat(26)}`;
  const project_id = `project_${"p".repeat(26)}`;
  const earlier = "task_earlier_series", latest = "task_later_series";
  const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
  const ref = resourceRefSchema.parse({ schema_version: 1, task_id: earlier, id: `res_${"s".repeat(26)}`, digest: "a".repeat(64) });
  const oldDocument = seriesCreationDocumentSchema.parse({
    schema_version: 2, work_kind: "series", id: "series_work", revision: 0,
    brief: { title: "Earlier series", objective: "Make two short films", language: "en" },
    resource_bindings: [], artifacts: [], series: {},
  });
  const currentDocument = mode === "revised work" ? seriesCreationDocumentSchema.parse({
    ...oldDocument, revision: 1, brief: { ...oldDocument.brief, title: "Newer series direction" },
  }) : oldDocument;
  const { seriesProductionFixture } = await import("../../../../packages/application/test/series-production-fixture.js");
  const { input } = await seriesProductionFixture(["E1", "E2"]);
  const request = pipelineRequestSchema.parse({
    schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0",
    input: { ...input, work: { id: oldDocument.id, revision: oldDocument.revision, digest: hash(oldDocument) } },
  });
  const budget = { max_calls: 8, max_cost_microunits: 0, cost_policy: { kind: "unknown_allowed" } } as const;
  const continuation = { continuation_id: "old_continuation" };
  const operation_id = "earlier_series_operation";
  const payloads = [
    { type: "continuation.start", ...continuation, model_call_limit: 2, tool_call_limit: 1 },
    { type: "model.request", ...continuation, resource_catalog: catalogFixture(), applied_resources: [] },
    { type: "model.decision", ...continuation, request_event_id: "series_event_1",
      decision: { schema_version: 2, type: "command", assistant_message: "Make the series",
        tool: { id: "pipeline.execute", version: "1.0.0" }, input: { kind: "series-production", input: request.input } } },
    { type: "action.intent", ...continuation, decision_event_id: "series_event_2", operation_id },
  ] as const;
  const events = payloads.map((payload, sequence) => creationJournalEventSchema.parse({
    schema_version: 2, task_session_id: id, event_id: `series_event_${sequence}`, sequence,
    timestamp: f.now, document_revision: oldDocument.revision, stage: "brief", payload,
  }));
  for (const row of events) await f.entry.journal.append(row, row.sequence === 0 ? null : row.sequence);
  const stage = {
    kind: "stage", ...continuation, action_event_id: events[3]!.event_id, action_digest: hash(events[3]),
    decision_event_id: events[2]!.event_id, decision_digest: hash(events[2]),
    command_input_digest: hash(payloads[2].decision.input), model_digest: "d".repeat(64),
    execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 },
    authorization: { kind: "initialization", operation_id: "initialize_series", identity_digest: "e".repeat(64), approved_plan_revision: null },
  } as const;
  const admissionBase = creationAdmissionSchema.parse({
    schema_version: 2, task_id: earlier, task_session_id: id, operation_id,
    scope: "project", project_id, input_revision: 0, document: oldDocument, resource_catalog_revision: 0,
    resources: [], models: [], request, budget, estimated_cost: { kind: "unknown" },
    intent_journal_revision: events.length, input_digest: hash(request), identity_digest: "0".repeat(64), admitted_at: f.now, source: stage,
  });
  const admission = await f.entry.admissions.save({ ...admissionBase, identity_digest: hash(creationAdmissionIdentity(admissionBase)) });
  await f.entry.sessions.create({
    task_session_id: id, scope: "project", project_id, document: oldDocument, resource_catalog_revision: 0,
    execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 },
  });
  if (mode === "revised work") {
    const beforeEdit = (await f.entry.sessions.get(id))!;
    await f.entry.sessions.reviseDocument({ task_session_id: id, operation_id: "newer_series_edit", expected_revision: beforeEdit.revision, document: currentDocument });
  }
  const state = (await f.entry.sessions.get(id))!;
  const priorOperation = {
    id: admission.operation_id, stage: "brief", capability: "series-production", document_revision: 0,
    input_revision: 0, input_digest: admission.input_digest, admission_digest: admission.identity_digest,
    command_input_digest: stage.command_input_digest, resource_versions: [], estimated_cost: admission.estimated_cost,
    provider_id: "desktop_pipeline", authorization: creationAdmissionAuthorization(admission),
    provider_receipt: earlier, status: "unknown", outcome: { status: "unknown", provider_receipt: earlier },
    created_at: f.now, updated_at: f.now, dispatched_at: f.now,
  } as const;
  const newerOperation = {
    ...priorOperation, id: "later_series_operation", input_revision: currentDocument.revision, document_revision: currentDocument.revision,
    provider_receipt: latest, status: "failed", outcome: { status: "failed", provider_receipt: latest },
  } as const;
  const unknownCall = {
    id: "unknown_original_text_call", provider_task_id: earlier, capability: "text", request_digest: "b".repeat(64),
    provider_snapshot_digest: "c".repeat(64), estimated_cost: admission.estimated_cost, status: "unknown",
    created_at: f.now, updated_at: f.now,
  } as const;
  expect(await f.entry.sessions.store.save({
    ...state, revision: state.revision + 1,
    operations: [
      { ...priorOperation, resource_versions: [], ...(mode === "unknown provider call" ? { provider_calls: [unknownCall] } : {}) },
      { ...newerOperation, resource_versions: [] },
    ],
  }, state.revision)).toBe(true);
  await f.metadata.save({
    schema_version: 1, task_session_id: id, kind: "agent", phase: "idle", revision: 0,
    created_at: f.now, updated_at: f.now, display_title: "Series with two runs", output_policy: "project", project_id,
    agent_session_ids: [], run_task_ids: [earlier, latest],
  }, null);
  const originalRun = {
    schema_version: 1, task_id: earlier, pipeline_id: "series-production", pipeline_version: "1.0.0",
    provider_invocation_scope: "agent-interactive", status: "completed", created_at: f.now, updated_at: f.now,
    origin: { kind: "creation", task_session_id: id, operation_id: admission.operation_id },
  } as const;
  f.runs.set(earlier, originalRun);
  f.runs.set(latest, { ...originalRun, task_id: latest, status: "failed", origin: { ...originalRun.origin, operation_id: newerOperation.id } });
  const service = f.service(), entry = service.dependencies.entry;
  const lookup = vi.fn(async () => ({ status: "succeeded" as const, provider_receipt: earlier, artifacts: [], results: [ref] }));
  const adopt = vi.fn(async () => { throw Error("unexpected_historical_adoption"); });
  entry.controller.dependencies.kernel.lookup = lookup;
  entry.controller.dependencies.adoption = { resolve: adopt };
  const pending = (await entry.sessions.get(id))!;
  const journal = await entry.journal.readHead(id);

  expect((await service.list({ schema_version: 1, project_id })).items).toMatchObject([{ task_session_id: id, phase: "running", run_count: 2 }]);
  expect(lookup).not.toHaveBeenCalled();
  expect(await entry.sessions.get(id)).toEqual(pending);

  const detail = await service.get({ schema_version: 1, task_session_id: id });
  const settled = (await entry.sessions.get(id))!;
  if (mode === "unknown provider call") {
    expect(lookup).not.toHaveBeenCalled();
    expect(settled).toEqual(pending);
  } else {
    expect(lookup).toHaveBeenCalledExactlyOnceWith(admission, { provider_receipt: earlier });
    expect(settled.operations[0]).toMatchObject({ status: "succeeded", outcome: { status: "succeeded", results: [ref] } });
  }
  expect(settled.operations[1]).toEqual(pending.operations[1]);
  expect(settled.document).toEqual(currentDocument);
  expect(await entry.journal.readHead(id)).toEqual(journal);
  expect(detail).toMatchObject({ phase: mode === "unknown provider call" ? "running" : "idle", creation_document: currentDocument, runs: [
    { task_id: earlier, status: "completed", selected: false },
    { task_id: latest, status: "failed", selected: true },
  ] });
  expect(adopt).not.toHaveBeenCalled();
  expect(f.starts).toEqual([]);
});
it.each(["current intent", "newer intent"] as const)("reconciles the latest succeeded JSON-only series on reopen only under its original intent (%s)", async mode => {
  const f = await desktopFixture(), id = `task_session_${"s".repeat(26)}`, project_id = `project_${"p".repeat(26)}`;
  const earlier = `task_${"e".repeat(26)}`, task_id = `task_${"n".repeat(26)}`, operation_id = "latest_series_operation";
  const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
  const ref = (task: string, suffix: string) => resourceRefSchema.parse({ schema_version: 1, task_id: task, id: `res_${suffix.repeat(26)}`, digest: suffix.repeat(64) });
  const document = seriesCreationDocumentSchema.parse({ schema_version: 2, work_kind: "series", id: "series_work", revision: 0,
    brief: { title: "Series", objective: "Publish the latest result", language: "en" },
    resource_bindings: [], artifacts: [], series: { delivery: ref(earlier, "a") } });
  const { seriesProductionFixture } = await import("../../../../packages/application/test/series-production-fixture.js");
  const { input } = await seriesProductionFixture(["E1"]);
  const request = pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0",
    input: { ...input, work: { id: document.id, revision: document.revision, digest: digest(document) } } });
  const execution_policy = { schema_version: 1, mode: "direct", submitted_input_revision: 0 } as const;
  await f.entry.sessions.create({ task_session_id: id, scope: "project", project_id, document, resource_catalog_revision: 0, execution_policy });
  const continuation = { continuation_id: "latest_series_continuation" };
  const append = async (payload: Parameters<typeof f.entry.journal.append>[0]["payload"]) => {
    const head = await f.entry.journal.readHead(id), sequence = head?.event_count ?? 0;
    const event = creationJournalEventSchema.parse({ schema_version: 2, task_session_id: id, event_id: `series_${sequence}`, sequence,
      timestamp: f.now, document_revision: document.revision, stage: "brief", payload });
    return (await f.entry.journal.append(event, head?.revision ?? null)).event;
  };
  await append({ type: "continuation.start", ...continuation, model_call_limit: 2, tool_call_limit: 1 });
  const model = await append({ type: "model.request", ...continuation, resource_catalog: catalogFixture(), resource_context_issues: [], applied_resources: [] });
  const command = { kind: "series-production", input: request.input };
  const decision = await append({ type: "model.decision", ...continuation, request_event_id: model.event_id,
    decision: { schema_version: 2, type: "command", assistant_message: "Produce the next version", tool: { id: "pipeline.execute", version: "1.0.0" }, input: command } });
  const action = await append({ type: "action.intent", ...continuation, decision_event_id: decision.event_id, operation_id });
  const source = { kind: "stage", ...continuation, action_event_id: action.event_id, action_digest: digest(action), decision_event_id: decision.event_id,
    decision_digest: digest(decision), command_input_digest: digest(command), model_digest: "d".repeat(64), execution_policy,
    authorization: { kind: "initialization", operation_id: "initialize_series", identity_digest: "e".repeat(64), approved_plan_revision: null } } as const;
  const base = creationAdmissionSchema.parse({ schema_version: 2, task_id, task_session_id: id, operation_id, scope: "project", project_id,
    input_revision: 0, document, resource_catalog_revision: 0, resources: [], models: [], request,
    budget: { max_calls: 8, max_cost_microunits: 0, cost_policy: { kind: "unknown_allowed" } }, estimated_cost: { kind: "unknown" },
    intent_journal_revision: 4, input_digest: digest(request), identity_digest: "0".repeat(64), admitted_at: f.now, source });
  const admission = await f.entry.admissions.save({ ...base, identity_digest: digest(creationAdmissionIdentity(base)) });
  const delivery_reference = ref(task_id, "b"), evidence = ref(task_id, "c");
  const { deriveSeriesDelivery } = await import("@onepix/application");
  const delivery = await deriveSeriesDelivery({ schema_version: 1, task_id, series_id: input.series_id, requested_episode_ids: ["E1"],
    journal: evidence, manifest: evidence, shared_assets: [], episodes: [{ episode_id: "E1", node_id: "episode_E1", task_id: `task_${"x".repeat(26)}`, status: "blocked" }],
    root_publication: { status: "published", receipt: evidence }, product_acceptance: "unassessed" });
  const terminal = { schema_version: 1, task_id, pipeline: { id: "series-production", version: "1.0.0" }, delivery, delivery_reference };
  const state = (await f.entry.sessions.get(id))!;
  const operation = { id: operation_id, capability: "series-production", provider_id: "desktop_pipeline", provider_receipt: task_id,
    stage: "brief", document_revision: 0, input_revision: 0, input_digest: admission.input_digest, admission_digest: admission.identity_digest,
    command_input_digest: source.command_input_digest, resource_versions: [], authorization: creationAdmissionAuthorization(admission), estimated_cost: admission.estimated_cost,
    status: "succeeded", outcome: { status: "succeeded", provider_receipt: task_id, artifacts: [], results: [delivery_reference] },
    created_at: f.now, updated_at: f.now, dispatched_at: f.now } as const;
  expect(await f.entry.sessions.store.save({ ...state, revision: state.revision + 1, operations: [{ ...operation, resource_versions: [], outcome: { ...operation.outcome, artifacts: [], results: [delivery_reference] } }] }, state.revision)).toBe(true);
  await f.metadata.save({ schema_version: 1, task_session_id: id, kind: "agent", phase: "idle", revision: 0, created_at: f.now, updated_at: f.now,
    display_title: "Latest series", output_policy: "project", project_id, agent_session_ids: [], run_task_ids: [earlier, task_id] }, null);
  f.runs.set(task_id, { schema_version: 1, task_id, pipeline_id: "series-production", pipeline_version: "1.0.0", provider_invocation_scope: "agent-interactive",
    status: "completed", created_at: f.now, updated_at: f.now, origin: { kind: "creation", task_session_id: id, operation_id } });
  if (mode === "newer intent") await append({ type: "user.message", text: "A newer direction" });
  const selected = seriesCreationDocumentSchema.parse({ ...document, revision: 1, series: { delivery: delivery_reference } });
  const verifySeries = vi.fn(async () => selected);
  f.dependencies.production = { verifySeries, verifyAsset: async () => { throw Error("No asset publication"); } };
  f.dependencies.events = { read: async () => [{ kind: "pipeline", task_id, event: { type: "pipeline.completed", output: terminal } }] as never };
  const service = f.service();
  await service.list({ schema_version: 1, project_id });
  expect(verifySeries).not.toHaveBeenCalled();
  const detail = await service.get({ schema_version: 1, task_session_id: id });
  expect(detail.creation_document).toEqual(mode === "current intent" ? selected : document);
  if (mode === "current intent") {
    expect(verifySeries).toHaveBeenCalledExactlyOnceWith(admission, terminal, expect.any(AbortSignal));
    expect((await f.entry.sessions.get(id))?.receipts.map(row => row.operation_id)).toEqual([`adopt_${digest(operation_id)}`]);
    await service.get({ schema_version: 1, task_session_id: id });
    expect(verifySeries).toHaveBeenCalledTimes(1);
  } else expect(verifySeries).not.toHaveBeenCalled();
  expect(await f.entry.sessions.store.getDocument(id, 0)).toEqual(document);
  expect(f.starts).toEqual([]);
});
it("reads a fresh sidebar owner after awaiting dormant approval authority", async()=>{
  const f=await desktopFixture(),service=f.service(),id=`task_session_${"q".repeat(26)}`;
  const result={agent_session_id:`agt_${"1".repeat(32)}`,status:"awaiting_approval",plan:summary("1")};
  f.planner.plan=async()=>result;f.planner.get=async()=>result;
  const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Fresh sidebar owner",output_policy:"global",initial_message:"Prepare the original plan"});
  const planned=await generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
  const bindingEntered=Promise.withResolvers<void>(),bindingGate=Promise.withResolvers<void>(),bodyEntered=Promise.withResolvers<void>(),bodyGate=Promise.withResolvers<void>();
  const store=service.dependencies.entry.planning,getBinding=store.getBinding.bind(store);
  const binding=vi.spyOn(store,"getBinding").mockImplementationOnce(async key=>{bindingEntered.resolve();await bindingGate.promise;return getBinding(key);});
  const continuation=vi.spyOn(service.dependencies.entry.controller,"continue").mockImplementationOnce(async()=>{bodyEntered.resolve();await bodyGate.promise;return {status:"yielded",reason:"reply"};});
  const listing=service.list({schema_version:1});
  await bindingEntered.promise;
  const sending=service.send({schema_version:1,task_session_id:id,expected_revision:planned.revision,idempotency_key:`task_session_operation_${"c".repeat(26)}`,message:"Revise while the sidebar reads the previous plan"});
  await bodyEntered.promise;
  try{bindingGate.resolve();expect((await listing).items).toMatchObject([{task_session_id:id,phase:"running"}]);}
  finally{bindingGate.resolve();bodyGate.resolve();await sending;binding.mockRestore();continuation.mockRestore();}
});
it("filters and paginates authoritative phases for completed failed cancelled and non-video work", async () => {
  const f = await desktopFixture();
  const video = (await import("@onepix/domain")).artifactRefSchema.parse({
    schema_version: 1,
    task_id: "task_video",
    id: `art_${"a".repeat(26)}`,
    kind: "video",
    digest: "b".repeat(64)
  });
  const cases = [{
    id: "task_video",
    status: "completed" as const
  }, {
    id: "task_failed",
    status: "failed" as const
  }, {
    id: "task_cancelled",
    status: "cancelled" as const
  }, {
    id: "task_transcript",
    status: "completed" as const
  }, {
    id: "task_active",
    status: "running" as const
  }];
  f.entry.controller.dependencies.kernel.lookup = async admission => ({
    status: cases.find(item => item.id === admission.task_id)!.status === "completed" ? "succeeded" : cases.find(item => item.id === admission.task_id)!.status,
    provider_receipt: admission.task_id,
    ...(cases.find(item => item.id === admission.task_id)!.status === "completed" ? {
      artifacts: admission.task_id === "task_video" ? [video] : []
    } : {})
  });
  f.entry.controller.dependencies.adoption = {
    async resolve(admission) {
      return admission.task_id === "task_video" ? {
        ...admission.document,
        revision: admission.document.revision + 1,
        artifacts: [{
          id: "final_video",
          revision: 0,
          kind: "video",
          digest: video.digest,
          content: video,
          dependencies: []
        }]
      } : undefined;
    }
  };
  for (const item of cases) {
    await f.entry.start(item.id, {
      schema_version: 1,
      pipeline_id: item.id === "task_transcript" ? "audio-transcription" : "standard",
      pipeline_version: "1.0.0",
      input: {
        topic: item.id
      }
    });
    f.runs.set(item.id, {
      schema_version: 1,
      task_id: item.id,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      provider_invocation_scope: "direct",
      status: item.status,
      created_at: f.now,
      updated_at: f.now
    });
  }
  const service = f.service();
  const owners = (await f.metadata.list({
    limit: 10
  })).items;
  const terminalIds = owners.filter(owner => !owner.run_task_ids.includes("task_active")).map(owner => owner.task_session_id);
  for (const id of terminalIds) expect((await service.get({
    schema_version: 1,
    task_session_id: id
  })).phase).toBe("idle");
  const collected: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await service.list({
      schema_version: 1,
      phase: "idle",
      page_size: 2,
      ...(cursor ? {
        cursor
      } : {})
    });
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every(item => item.phase === "idle")).toBe(true);
    collected.push(...page.items.map(item => item.task_session_id));
    cursor = page.next_cursor;
  } while (cursor);
  expect(collected).toEqual(terminalIds);
  expect(new Set(collected).size).toBe(4);
  const running = await service.list({
    schema_version: 1,
    phase: "running",
    page_size: 2
  });
  expect(running.items).toHaveLength(1);
  expect(running.items[0]?.latest_run?.task_id).toBe("task_active");
  expect(running.next_cursor).toBeUndefined();
});
function summary(digit: string) {
  return {
    approval_points: [],
    budget: {
      max_approval_points: 3,
      max_cost_microunits: 5000000,
      max_time_ms: 300000,
      max_tool_calls: 3
    },
    bundle_digest: digit.repeat(64),
    context_digest: "c".repeat(64),
    plan_id: `pln_${digit.repeat(32)}`,
    capability_selections: [],
    capability_requirements: [],
    citations: [],
    estimates: {
      approval_points: 0,
      cost_microunits: 0,
      time_ms: 1,
      tool_calls: 1
    },
    output_kinds: ["video"],
    pipeline: {
      id: "standard",
      version: "1.0.0"
    },
    skill: {
      id: "script-to-video",
      version: "1.0.0"
    },
    steps: [{
      description: "Create film",
      id: "generate",
      stage: "generate_content" as const,
      tools: [{
        id: "content.generate",
        version: "1.0.0"
      }]
    }],
    warnings: []
  };
}
it("projects a live conversational owner as running without treating an abandoned cursor as live", async () => {
  const f=await desktopFixture(),service=f.service(),id=`task_session_${"l".repeat(26)}`;
  const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Live plan review",output_policy:"global",initial_message:"Prepare the work",creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
  let entered!:()=>void,release!:()=>void;
  const reached=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
  const continuation=vi.spyOn(service.dependencies.entry.controller,"continue").mockImplementationOnce(async()=>{entered();await gate;return {status:"yielded",reason:"reply"};});
  const sending=service.send({schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`,message:"Continue preparing the plan"});
  await reached;
  try{expect((await service.get({schema_version:1,task_session_id:id})).phase).toBe("running");expect((await service.list({schema_version:1,phase:"running"})).items.map(row=>row.task_session_id)).toEqual([id]);}finally{release();await sending;continuation.mockRestore();}
  expect((await service.get({schema_version:1,task_session_id:id})).phase).toBe("conversing");
  const state=(await f.entry.sessions.get(id))!,head=await f.entry.journal.readHead(id);
  await f.entry.journal.append({schema_version:2,task_session_id:id,event_id:"abandoned_cursor",sequence:head?.event_count??0,timestamp:f.now,document_revision:state.document.revision,stage:state.session.current_stage,payload:{type:"continuation.start",continuation_id:"abandoned_owner",model_call_limit:8,tool_call_limit:8}},head?.revision??null);
  expect((await f.service().get({schema_version:1,task_session_id:id})).phase).toBe("conversing");
  expect((await f.service().list({schema_version:1,phase:"conversing"})).items.map(row=>row.task_session_id)).toEqual([id]);
  expect((await f.service().list({schema_version:1,phase:"running"})).items).toEqual([]);
});

it("publishes ready new-intent and budget-control results after real conversational progression has ended",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"m".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Ready planning",output_policy:"global",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 const {creationJournalEventSchema}=await import("@onepix/agent-contracts");
 const append=async(payload:unknown)=>{const state=(await f.entry.sessions.get(id))!,head=await f.entry.journal.readHead(id),sequence=head?.event_count??0;const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`ready:${sequence}`,sequence,timestamp:f.now,stage:state.session.current_stage,document_revision:state.document.revision,payload});await f.entry.journal.append(event,head?.revision??null);return event;};
 const continuation=vi.spyOn(service.dependencies.entry.controller,"continue").mockImplementationOnce(async input=>{
   const run={continuation_id:input.continuation_id};
   await append({type:"continuation.start",...run,model_call_limit:8,tool_call_limit:8});
   const request=await append({type:"model.request",...run,resource_catalog:catalogFixture(0),applied_resources:[]});
   const decision=await append({type:"model.decision",...run,request_event_id:request.event_id,decision:{schema_version:2,type:"reply",assistant_message:"Ready to plan",rolling_summary:"Ready",planning_intent:"ready"}});
   await append({type:"assistant.response",...run,decision_event_id:decision.event_id,text:"Ready to plan",verified_previews:[]});
   await append({type:"continuation.yield",...run,reason:"reply"});
   return {status:"yielded",reason:"reply"};
 });
 const published:import("@onepix/contracts").TaskSessionDetailViewV1[]=[];
 service.subscribe(event=>{if("detail" in event)published.push(event.detail);});
 const lifetimes=retainFixtureOwnership(service);
 const state=(await f.entry.sessions.get(id))!,metadata=(await f.metadata.get(id))!;
 const accepted=await service.creationNewIntent({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"b".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:metadata.revision,message:"Make a fresh plan",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 expect(accepted.conversation.some(event=>event.payload.type==="assistant.reply"&&event.payload.decision==="plan")).toBe(false);
 await Promise.all(lifetimes);
 continuation.mockRestore();
 const result=await service.get({schema_version:1,task_session_id:id});
 expect(result.phase).toBe("conversing");
 const page=await service.get({schema_version:1,task_session_id:id,conversation_page_size:1});
 expect(page.conversation_next_cursor).toBeDefined();
 expect(page.creation_planning_ready).toEqual(result.creation_planning_ready);
 expect(page.creation_planning_ready).toMatchObject({
   reply_sequence: expect.any(Number),
   user_event_id: `task_session_operation_${"b".repeat(26)}`,
   request:{schema_version:1,task_session_id:id,expected_revision:page.revision,idempotency_key:expect.stringMatching(/^task_session_operation_[a-z0-9]{26}$/u)}
 });
 const ready=published.filter(detail=>detail.conversation.some(event=>event.payload.type==="assistant.reply"&&event.payload.decision==="plan"));
 expect(ready.length).toBeGreaterThan(0);expect(ready.every(detail=>detail.phase!=="running")).toBe(true);
 const initial=(await f.entry.initializations.get(id))!,current=(await f.entry.sessions.get(id))!;
 await f.entry.sessions.store.save({...current,revision:current.revision+1,parent_allowance:{schema_version:1,owner_id:initial.identity_digest,version:0,...initial.budget}},current.revision);
 const owner=(await f.entry.sessions.get(id))!;
 const expanded=await service.creationBudgetExpand({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:owner.revision,expected_allowance_version:0,max_calls:9,cost_policy:{kind:"unknown_allowed"}});
 expect(expanded.phase).toBe("conversing");
});

it("creates a new plan for corrected intent and keeps the old bundle as history", async () => {
  const f = await desktopFixture();
  let calls = 0;
  const planned = new Map<string, import("../../src/utility/task-session/service.js").TaskSessionPlanningResult>();
  f.planner.plan = async () => {
    calls++;
    const digit = String(calls);
    const result = {
      agent_session_id: `agt_${digit.repeat(32)}`,
      status: "awaiting_approval",
      plan: summary(digit)
    };
    planned.set(result.agent_session_id, result);
    return result;
  };
  f.planner.get = async id => planned.get(id);
  const service = f.service();
  const id = `task_session_${"q".repeat(26)}`;
  const created = await service.createAgent({
    schema_version: 1,
    task_session_id: id,
    idempotency_key: `task_session_operation_${"a".repeat(26)}`,
    display_title: "Film",
    output_policy: "global",
    initial_message: "Original film"
  });
  const first = await generateInFixture(service, f.metadata, {
    schema_version: 1,
    task_session_id: id,
    expected_revision: created.revision,
    idempotency_key: `task_session_operation_${"b".repeat(26)}`
  });
  expect(first.plan?.bundle_digest).toBe("1".repeat(64));
  expect((await service.list({schema_version:1,phase:"awaiting_approval"})).items.map(row=>row.task_session_id)).toEqual([id]);
  const corrected = await service.send({
    schema_version: 1,
    task_session_id: id,
    expected_revision: first.revision,
    idempotency_key: `task_session_operation_${"c".repeat(26)}`,
    message: "Change to a documentary"
  });
  expect(corrected.plan).toBeUndefined();
  expect((await service.list({schema_version:1,phase:"awaiting_approval"})).items).toEqual([]);
  expect((await service.list({schema_version:1,phase:"conversing"})).items.map(row=>row.task_session_id)).toEqual([id]);
  const second = await generateInFixture(service, f.metadata, {
    schema_version: 1,
    task_session_id: id,
    expected_revision: corrected.revision,
    idempotency_key: `task_session_operation_${"d".repeat(26)}`
  });
  expect(second.plan?.bundle_digest).toBe("2".repeat(64));
  expect(calls).toBe(2);
  expect((await f.metadata.get(id))?.agent_session_ids).toEqual([`agt_${"1".repeat(32)}`, `agt_${"2".repeat(32)}`]);
  await service.send({
    schema_version: 1,
    task_session_id: id,
    expected_revision: first.revision,
    idempotency_key: `task_session_operation_${"c".repeat(26)}`,
    message: "Change to a documentary"
  });
  expect((await service.get({
    schema_version: 1,
    task_session_id: id
  })).plan?.bundle_digest).toBe("2".repeat(64));
});
it.each(["new activation", "already activated", "already activated with failed replacement"] as const)("retires an executed failed plan for a %s while retaining its immutable history", async recovery => {
  const f=await desktopFixture(), service=f.service(), id=`task_session_${"x".repeat(26)}`;
  const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Failed approved work",output_policy:"global",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},initial_message:"Create the original work",creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
  let calls=0;
  const plans=new Map<string,import("../../src/utility/task-session/service.js").TaskSessionPlanningResult>();
  f.planner.plan=async submitted=>{
    const digit=String(++calls),agent_session_id=`agt_${digit.repeat(32)}`;
    if(calls===2&&recovery==="already activated with failed replacement"){
      const original=submitted.host_selection.host_request;
      if(original.kind!=="task_session_generate")throw Error("Missing original Generate");
      const result={agent_session_id,status:"failed",error:{code:"provider_error" as const,retryable:true,diagnostic:{schema_version:1 as const,stage:"model_planning" as const,reason:"provider_request_failed" as const}},original_generate:original.generate};
      plans.set(agent_session_id,result);return result;
    }
    const result={agent_session_id,status:"awaiting_approval",plan:summary(digit)};plans.set(agent_session_id,result);return result;
  };
  f.planner.get=async agent=>plans.get(agent);
  const first=await generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
  const oldId=first.current_agent_attempt_id!, oldBinding=await f.entry.planning.getBinding(oldId);
  const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0" as const,input:{topic:"Original approved work"}};
  const input=await f.entry.prepareApproved({task_id:"task_original_failed_plan",operation_id:"original_failed_plan",task_session_id:id,request,budget:{max_calls:3,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},estimated_cost:{kind:"unknown"}});
  const {agentPlanBundleSchema}=await import("@onepix/agent-contracts");
  const planSummary=summary("1"),bundle=agentPlanBundleSchema.parse({schema_version:1,agent_session_id:oldId,plan_id:planSummary.plan_id,bundle_digest:planSummary.bundle_digest,context_digest:planSummary.context_digest,model_digest:"d".repeat(64),prompt_digest:"e".repeat(64),registry_digest:"f".repeat(64),skill_set_digest:"a".repeat(64),skill:planSummary.skill,citations:[],status:"awaiting_approval",execution_request:{kind:"standard",input:request.input},plan:{schema_version:1,pipeline:planSummary.pipeline,budget:planSummary.budget,capability_requirements:[],constraints:{},approval_points:[],max_steps:1,estimates:planSummary.estimates,steps:planSummary.steps.map(step=>({...step,version:"1.0.0"})),target_artifacts:[{kind:"video",path:"agent/original.mp4"}]}});
  const {intentDigest}=await import("../../src/utility/task-session/creation-intent.js");
  const source={kind:"approved_plan" as const,plan_revision:1,bundle,approval_id:"approval_original",approved_at:f.now};
  const admission=await f.entry.admissions.save({...input,schema_version:2,source,input_digest:intentDigest(request),identity_digest:intentDigest({...input,source}),admitted_at:f.now,intent_journal_revision:(await f.entry.journal.readHead(id))?.revision??null});
  const before=(await f.entry.sessions.get(id))!;
  const operation={id:input.operation_id,stage:"brief" as const,document_revision:before.document.revision,input_revision:before.document.revision,input_digest:admission.input_digest,capability:"standard",resource_versions:[],estimated_cost:{kind:"unknown" as const},provider_id:"desktop_pipeline",authorization:{input_revision:before.document.revision,approved_plan_revision:1,max_calls:3,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed" as const}},status:"failed" as const,created_at:f.now,updated_at:f.now,dispatched_at:f.now,outcome:{status:"failed" as const}};
  await f.entry.sessions.store.save({...before,revision:before.revision+1,operations:[...before.operations,operation]},before.revision);
  f.runs.set(input.task_id,{schema_version:1,task_id:input.task_id,pipeline_id:"standard",pipeline_version:"1.0.0",origin:{kind:"creation",task_session_id:id,operation_id:input.operation_id},provider_invocation_scope:"agent-interactive",status:"failed",created_at:f.now,updated_at:f.now});
  expect((await service.get({schema_version:1,task_session_id:id})).plan?.bundle_digest).toBe(planSummary.bundle_digest);
  const state=(await f.entry.sessions.get(id))!, metadata=(await f.metadata.get(id))!;
  const newIntent={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:metadata.revision,message:"Revise the failed work under a new intent",agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1 as const,execution_policy:{mode:"plan_review" as const},capabilities:["standard" as const],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed" as const}}}};
  const activated=await service.creationNewIntent(newIntent);
  if(recovery==="new activation"){
    expect(activated.plan).toBeUndefined();
    expect((await f.metadata.get(id))!.current_agent_session_id).toBeUndefined();
  }else{
    // Reproduce already persisted activations produced before this repair.
    const current=(await f.metadata.get(id))!;
    await f.metadata.save({...current,revision:current.revision+1,current_agent_session_id:oldId,phase:"awaiting_approval"},current.revision);
    const stale=(await f.metadata.get(id))!, journal=await f.entry.journal.readHead(id);
    expect((await f.service().get({schema_version:1,task_session_id:id})).plan).toBeUndefined();
    expect(await f.metadata.get(id)).toEqual(stale);
    expect(await f.entry.journal.readHead(id)).toEqual(journal);
    if(recovery!=="already activated with failed replacement"){
      await f.service().creationNewIntent(newIntent);
      expect((await f.metadata.get(id))!.current_agent_session_id).toBeUndefined();
    }
  }
  expect(await f.entry.admissions.get(input.operation_id)).toEqual(admission);
  expect(await f.entry.planning.getBinding(oldId)).toEqual(oldBinding);
  expect((await f.entry.sessions.get(id))!.operations).toContainEqual(operation);
  expect(await f.entry.sessions.store.getDocument(id,before.document.revision)).toEqual(before.document);
  const current=(await f.metadata.get(id))!;
  const generate={schema_version:1 as const,task_session_id:id,expected_revision:current.revision,idempotency_key:`task_session_operation_${"d".repeat(26)}`};
  const next=await generateInFixture(f.service(),f.metadata,generate);
  if(recovery==="already activated with failed replacement"){
    expect(next.plan).toBeUndefined();
    expect(next.planning_failure).toMatchObject({agent_session_id:`agt_${"2".repeat(32)}`,original_request:generate});
    expect((await f.entry.planning.getAttempt(generate.idempotency_key))!.metadata_revision).toBe(generate.expected_revision);
    f.planner.recoverGenerate=async(_request,_signal,origin)=>{await origin?.check();return plans.get(`agt_${"2".repeat(32)}`)!;};
    expect((await generateInFixture(f.service(),f.metadata,generate)).planning_failure).toEqual(next.planning_failure);
  }else{
    expect(next.plan?.bundle_digest).toBe("2".repeat(64));
    await generateInFixture(f.service(),f.metadata,generate);
  }
  expect(calls).toBe(2);
  expect((await f.metadata.get(id))!.agent_session_ids).toEqual([oldId,`agt_${"2".repeat(32)}`]);
  expect(f.starts).toEqual([]);
});

it.each([1,3,8])("binds a fresh exact plan request to its original finite %i-call authorization without widening old grants",async calls=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"z".repeat(26)}`;
 const initial=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Authorized pipeline",output_policy:"global",initial_message:"Create one silent scene",creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:calls,cost_policy:{kind:"unknown_allowed"}}}});
 const original=await f.entry.initializations.get(id);let submitted:unknown;
 f.planner.plan=async request=>{submitted=request.request.budget;const planned={agent_session_id:`agt_${"1".repeat(32)}`,status:"awaiting_approval",plan:{...summary("1"),budget:request.request.budget}};f.planner.get=async()=>planned;return planned;};
 const result=await generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:initial.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
 expect(submitted).toMatchObject({max_tool_calls:calls,max_time_ms:1830000});expect(result.plan?.budget.max_tool_calls).toBe(calls);expect(await f.entry.initializations.get(id)).toEqual(original);
});

it.each(["missing","foreign"] as const)("refuses %s original budget evidence before a fresh planning dispatch",async variant=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"y".repeat(26)}`;
 const initial=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Budget owner",output_policy:"global",initial_message:"Create"});
 const original=(await service.dependencies.entry.initializations.get(id))!;
 const read=vi.spyOn(service.dependencies.entry.initializations,"get").mockResolvedValue(variant==="missing"?undefined:{...original,task_session_id:`task_session_${"x".repeat(26)}`});
 const plan=vi.spyOn(f.planner,"plan");try{await expect(generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:initial.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`})).rejects.toThrow(/creation_resource_preparation/);expect(plan).not.toHaveBeenCalled();}finally{read.mockRestore();}
});

it("retains an unknown planning call across feedback without redispatching its generation identity", async () => {
  const f = await desktopFixture();
  let calls = 0;
  f.planner.plan = async () => {
    calls++;
    if (calls === 1) throw Error("accepted_result_unavailable");
    return {
      agent_session_id: `agt_${"2".repeat(32)}`,
      status: "awaiting_approval",
      plan: summary("2")
    };
  };
  f.planner.get = async () => ({
    agent_session_id: `agt_${"2".repeat(32)}`,
    status: "awaiting_approval",
    plan: summary("2")
  });
  const service = f.service();
  const id = `task_session_${"r".repeat(26)}`;
  const created = await service.createAgent({
    schema_version: 1,
    task_session_id: id,
    idempotency_key: `task_session_operation_${"a".repeat(26)}`,
    display_title: "Film",
    output_policy: "global",
    initial_message: "Original film"
  });
  const original = {
    schema_version: 1 as const,
    task_session_id: id,
    expected_revision: created.revision,
    idempotency_key: `task_session_operation_${"b".repeat(26)}`
  };
  await expect(generateInFixture(service, f.metadata, original)).rejects.toThrow("accepted_result_unavailable");
  const current = await service.get({
    schema_version: 1,
    task_session_id: id
  });
  const retainedAttempt = await f.entry.planning.getAttempt(original.idempotency_key);
  expect(retainedAttempt).toBeDefined();
  await expect(generateInFixture(f.service(), f.metadata, {
    ...original,
    expected_revision: current.revision
  })).rejects.toThrow("creation_plan_result_unknown");
  expect(calls).toBe(1);
  expect(await f.entry.planning.getAttempt(original.idempotency_key)).toEqual(retainedAttempt);
  expect(await f.entry.planning.getResult(original.idempotency_key)).toBeUndefined();
  expect((await f.metadata.get(id))?.current_planning_operation_id).toBe(original.idempotency_key);
  const corrected = await service.send({
    schema_version: 1,
    task_session_id: id,
    expected_revision: current.revision,
    idempotency_key: `task_session_operation_${"c".repeat(26)}`,
    message: "Make a corrected film"
  });
  await expect(generateInFixture(f.service(), f.metadata, {
    ...original,
    expected_revision: corrected.revision
  })).rejects.toThrow("creation_plan_intent_changed");
  expect(calls).toBe(1);
  const revised = await generateInFixture(f.service(), f.metadata, {
    ...original,
    expected_revision: corrected.revision,
    idempotency_key: `task_session_operation_${"d".repeat(26)}`
  });
  expect(revised.plan?.bundle_digest).toBe("2".repeat(64));
  expect(calls).toBe(2);
});
it.each(["document", "policy"])("retains pre-call origin when %s changes while the planner awaits", async change => {
  const f = await desktopFixture();
  let enter!: () => void;
  const entered = new Promise<void>(resolve => {
    enter = resolve;
  });
  let finish!: (value: import("../../src/utility/task-session/service.js").TaskSessionPlanningResult) => void;
  const reply = new Promise<import("../../src/utility/task-session/service.js").TaskSessionPlanningResult>(resolve => {
    finish = resolve;
  });
  const result = {
    agent_session_id: `agt_${"3".repeat(32)}`,
    status: "awaiting_approval",
    plan: summary("3")
  };
  f.planner.plan = async () => {
    enter();
    return reply;
  };
  f.planner.get = async () => result;
  const service = f.service();
  const id = `task_session_${"s".repeat(26)}`;
  const created = await service.createAgent({
    schema_version: 1,
    task_session_id: id,
    idempotency_key: `task_session_operation_${"a".repeat(26)}`,
    display_title: "Film",
    output_policy: "global",
    initial_message: "Original film"
  });
  const before = (await f.entry.sessions.get(id))!;
  const running = generateInFixture(service, f.metadata, {
    schema_version: 1,
    task_session_id: id,
    expected_revision: created.revision,
    idempotency_key: `task_session_operation_${"b".repeat(26)}`
  });
  await entered;
  if (change === "document") await f.entry.sessions.reviseDocument({
    task_session_id: id,
    operation_id: "edit_while_planning",
    expected_revision: before.revision,
    document: videoCreationDocumentSchema.parse({
      ...before.document,
      revision: before.document.revision + 1,
      brief: {
        ...before.document.brief,
        objective: "Changed work"
      }
    })
  });else await f.entry.sessions.setPolicy({
    task_session_id: id,
    operation_id: "policy_while_planning",
    expected_revision: before.revision,
    execution_policy: {
      schema_version: 1,
      mode: "interactive"
    }
  });
  finish(result);
  await expect(running).rejects.toThrow("creation_plan_intent_changed");
  expect(await f.entry.planning.getBinding(result.agent_session_id)).toBeUndefined();
  const original = await f.entry.planning.getAttempt(`task_session_operation_${"b".repeat(26)}`);
  expect(original?.document).toEqual(before.document);
  expect(original?.input_revision).toBe(0);
  expect((await f.metadata.get(id))?.current_planning_operation_id).toBe(original?.operation_id);
  expect((await f.entry.sessions.get(id))?.document.revision).toBe(change === "document" ? 1 : 0);
});
it.each(["metadata", "result", "agent"])("repairs %s publication from the original known result without another planner call", async missing => {
  const f = await desktopFixture();
  let calls = 0;
  const result = {
    agent_session_id: `agt_${"4".repeat(32)}`,
    status: "awaiting_approval",
    plan: summary("4")
  };
  f.planner.plan = async () => {
    calls++;
    return result;
  };
  f.planner.get = async () => result;
  const service = f.service();
  const id = `task_session_${"t".repeat(26)}`;
  const created = await service.createAgent({
    schema_version: 1,
    task_session_id: id,
    idempotency_key: `task_session_operation_${"a".repeat(26)}`,
    display_title: "Film",
    output_policy: "global",
    initial_message: "Original film"
  });
  const save = f.metadata.save.bind(f.metadata);
  let crash = true;
  f.metadata.save = async (value, revision) => {
    if (crash && value.current_agent_session_id === result.agent_session_id) {
      crash = false;
      throw Error("crash_before_plan_publication");
    }
    return save(value, revision);
  };
  const request = {
    schema_version: 1 as const,
    task_session_id: id,
    expected_revision: created.revision,
    idempotency_key: `task_session_operation_${"b".repeat(26)}`
  };
  await expect(generateInFixture(service, f.metadata, request)).rejects.toThrow("crash_before_plan_publication");
  const original = await f.entry.planning.getResult(request.idempotency_key);
  if (missing !== "metadata") await deleteAgentRecord(f.root, "creation-planning-v2", `${missing}_${createHash("sha256").update(missing === "result" ? request.idempotency_key : result.agent_session_id).digest("hex")}`);
  const recovered = await generateInFixture(f.service(), f.metadata, request);
  expect(await f.entry.planning.getResult(request.idempotency_key)).toEqual(original);
  expect(await f.entry.planning.getBinding(result.agent_session_id)).toEqual(original);
  expect(recovered.plan?.bundle_digest).toBe("4".repeat(64));
  expect(calls).toBe(1);
  expect(recovered.agent_attempt_ids).toEqual([result.agent_session_id]);
});
it("retains a succeeded receipt with unavailable adoption output without failing startup", async () => {
  const f = await desktopFixture();
  const {
    artifactRefSchema
  } = await import("@onepix/domain");
  const ref = artifactRefSchema.parse({
    schema_version: 1,
    task_id: "task_missing_output",
    id: `art_${"a".repeat(26)}`,
    kind: "video",
    digest: "b".repeat(64)
  });
  f.entry.controller.dependencies.kernel.lookup = async admission => admission.task_id === ref.task_id ? {
    status: "succeeded",
    provider_receipt: ref.task_id,
    artifacts: [ref]
  } : {
    status: "failed",
    provider_receipt: admission.task_id
  };
  const request = {
    schema_version: 1 as const,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    input: {
      topic: "Film"
    }
  };
  await expect(f.entry.start(ref.task_id, request)).rejects.toThrow("creation_final_output_unavailable");
  await f.entry.start("task_other_receipt", request);
  const owners = (await f.metadata.list({
    limit: 10
  })).items;
  const missing = owners.find(item => item.run_task_ids.includes(ref.task_id))!;
  const before = (await f.entry.sessions.get(missing.task_session_id))!;
  await expect(f.service().initialize()).resolves.toBeUndefined();
  expect((await f.entry.sessions.get(missing.task_session_id))?.operations[0]).toEqual(before.operations[0]);
  expect(f.starts).toEqual([ref.task_id, "task_other_receipt"]);
});

it("does not plan or mutate existing unresolved legacy selections",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"x".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Legacy",output_policy:"global",initial_message:"Film"});
 const current=(await f.metadata.get(id))!;
 const selected={...current,revision:current.revision+1,agent_composition:{context_documents:[{document_id:"old.document",display_label:"Old"}],selected_skills:[]}};
 await f.metadata.save(selected,current.revision);
 await expect(generateInFixture(service, f.metadata, {schema_version:1,task_session_id:id,expected_revision:selected.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`})).rejects.toThrow("creation_resource_selection_unresolved");
 expect(await f.metadata.get(id)).toEqual(selected);
});

it("sends current exact guidance and its real task binding to the live planner without legacy Skill adoption",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"z".repeat(26)}`;
 const source_selections={knowledge:[],skills:[{kind:"skill" as const,id:"typed.method",scope:{kind:"global" as const},revision:2,digest:"a".repeat(64)}]};
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Typed",output_policy:"global",initial_message:"Film",agent_composition:{schema_version:2,source_selections}});
 const selected=(await f.metadata.get(id))!;
 let captured:Parameters<typeof f.planner.plan>[0]|undefined;
 const planned={agent_session_id:`agt_${"1".repeat(32)}`,status:"awaiting_approval",plan:summary("1")};
 f.planner.plan=async request=>{captured=request;return planned;};f.planner.get=async()=>planned;
 await generateInFixture(service, f.metadata, {schema_version:1,task_session_id:id,expected_revision:selected.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
 expect(captured).toMatchObject({task_session_id:id,request:{source_guidance:source_selections}});
 expect(captured!.request.selected_skills).toBeUndefined();
 const document=(await f.entry.sessions.get(id))!.document;
 expect(captured!.request.constraints.creation_work).toEqual({schema_version:1,id:document.id,revision:document.revision,digest:createHash("sha256").update(canonicalCreationValue(document)).digest("hex"),output:requireVideoCreationDocument(document).brief.output,shots:[]});
 expect(JSON.stringify(captured!.request.constraints.creation_work)).not.toContain("artifacts");
 expect(captured!.request).toMatchObject({preferred_pipeline:{id:"standard",version:"1.0.0"},capability_requirements:["video-generation"]});
});

it.each([
 {capabilities:["asset-preparation"] as const,work_kind:"asset_preparation"},
 {capabilities:["series-production"] as const,work_kind:"series"},
 {capabilities:["standard","asset-preparation"] as const,work_kind:"video"},
])("initializes an explicitly authorized workflow family without a video placeholder: $work_kind",async({capabilities,work_kind})=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"n".repeat(26)}`;
 const creation_authorization={schema_version:1 as const,execution_policy:{mode:"plan_review" as const},capabilities:[...capabilities],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed" as const}}};
 const request={schema_version:1 as const,task_session_id:id,idempotency_key:`task_session_operation_${"n".repeat(26)}`,display_title:"Explicit native work",output_policy:"global" as const,initial_message:"Prepare the requested native work",creation_authorization,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[]}}};
 await service.createAgent(request);
 const original=(await f.entry.initializations.get(id))!,state=(await f.entry.sessions.get(id))!;
 expect(original.document.work_kind).toBe(work_kind);expect(state.document.work_kind).toBe(work_kind);
 expect(original.creation_authorization).toEqual(creation_authorization);
 if(work_kind!=="video")expect(state.initial_work_kinds).toBeUndefined();
 else expect(state.initial_work_kinds).toEqual(["video","asset_preparation"]);
 await service.createAgent(request);
 expect((await f.entry.initializations.get(id))!.document).toEqual(original.document);expect(f.starts).toEqual([]);
});

it("anchors planning to the latest original request while retaining historical instructions as ordered context",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"q".repeat(26)}`;
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Planning request provenance",output_policy:"global",initial_message:"Create a five-second character film",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}}});
 const old="Download the reference only. Do not generate video in this turn.";
 await service.send({schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`,message:old});
 const latest="Generate the character views first, publish them as global assets, then finish the film.";
 await service.send({schema_version:1,task_session_id:id,expected_revision:(await f.metadata.get(id))!.revision,idempotency_key:`task_session_operation_${"c".repeat(26)}`,message:latest});
 const before=(await f.entry.sessions.get(id))!,events=(await f.entry.journal.page(id,{limit:100})).items;
 let captured:Parameters<typeof f.planner.plan>[0]|undefined;
 const failed={agent_session_id:`agt_${"a".repeat(32)}`,status:"failed",failure_code:"agent_unavailable"};f.planner.plan=async request=>{captured=request;return failed;};f.planner.get=async()=>failed;
 await generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:(await f.metadata.get(id))!.revision,idempotency_key:`task_session_operation_${"d".repeat(26)}`});
 expect(captured!.request.goal).toBe(latest);expect(captured!.request.goal).not.toContain(old);
 const user=events.find(event=>event.event_id===`task_session_operation_${"c".repeat(26)}`)!;
 expect(captured!.request.constraints).toMatchObject({current_user_request:{event_id:user.event_id,sequence:user.sequence},current_work_objective:before.document.brief.objective,conversation_context:{schema_version:1,entries:expect.arrayContaining([expect.objectContaining({role:"user",text:old})])}});
 expect((await f.entry.sessions.get(id))!.document).toEqual(before.document);
 expect((await f.entry.journal.page(id,{limit:100})).items.slice(0,events.length)).toEqual(events);expect(f.starts).toEqual([]);
});

it.each(["asset_preparation","series"] as const)("routes the current %s work to its native pipeline and artifact contract",async work_kind=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"q".repeat(26)}`;
 const model_overrides={schema_version:2 as const,planning:{provider_id:"selected-provider",profile_id:`provider_profile_${"p".repeat(26)}`,model_id:"selected-model"}};
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Native work",output_policy:"global",initial_message:"Prepare the current native work",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]},model_overrides}});
 const initial=(await f.entry.sessions.get(id))!,base={schema_version:2 as const,id:initial.document.id,revision:initial.document.revision+1,brief:{title:"Native work",objective:"Prepare the current native work",language:"en"},artifacts:[],resource_bindings:initial.document.resource_bindings,...(initial.document.style_selection?{style_selection:initial.document.style_selection}:{})};
 const {assetFixture}=await import("../../../../packages/application/test/asset-preparation-fixture.js");
 const preparation=assetPreparationPlanSchema.parse({schema_version:1,id:"exact_preparation",revision:0,assets:[assetFixture("human",["front"],[]).asset],publish:false});
 const series={manifest:resourceRefSchema.parse({schema_version:1,task_id:"task_fixture",id:`res_${"m".repeat(26)}`,digest:"e".repeat(64)})};
 const nativeTemplate=templateBundleRefSchema.parse({id:"onepix.1080x1920.actual-caption",version:"1.0.0",digest:"f".repeat(64)});
 if(work_kind==="series")Object.assign(service.dependencies,{nativeTemplates:async()=>[nativeTemplate]});
 const audio=artifactRefSchema.parse({schema_version:1,id:`art_${"m".repeat(26)}`,task_id:"task_fixture",kind:"audio",digest:"e".repeat(64)});
 const document=work_kind==="asset_preparation"?{...base,work_kind,preparation,packages:[]}:{...base,work_kind,series,artifacts:[
  {id:"approved_music",revision:3,kind:"audio" as const,content:audio,digest:audio.digest,dependencies:[]},
  {id:"notes",revision:0,kind:"text" as const,content:"Music selection notes",digest:"a".repeat(64),dependencies:[]},
 ]};
 await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:"declare-native-work",expected_revision:initial.revision,document});
 const original=await f.entry.initializations.get(id);let captured:Parameters<typeof f.planner.plan>[0]|undefined;
 const failed={agent_session_id:`agt_${"a".repeat(32)}`,status:"failed",failure_code:"agent_unavailable"};f.planner.plan=async request=>{captured=request;return failed;};f.planner.get=async()=>failed;
 await generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
 const pipeline=work_kind==="asset_preparation"?"asset-preparation":"series-production";
 expect(captured!.request).toMatchObject({preferred_pipeline:{id:pipeline,version:"1.0.0"},capability_requirements:[pipeline],desired_artifact_kinds:[work_kind==="asset_preparation"?"image":"video"],model_overrides,constraints:{current_work_ref:{id:document.id,revision:document.revision,digest:createHash("sha256").update(canonicalCreationValue(document)).digest("hex")}}});
 expect(captured!.request.constraints?.creation_work).toBeUndefined();expect(await f.entry.initializations.get(id)).toEqual(original);expect((await f.entry.sessions.get(id))!.document).toEqual(document);expect(f.starts).toEqual([]);
 expect(captured!.request.constraints?.native_work).toEqual(work_kind==="asset_preparation"?{schema_version:1,work_kind,preparation}:{schema_version:1,work_kind,series,native_templates:[nativeTemplate],audio_sources:[{id:"approved_music",revision:3,artifact:audio}]});
});

it("authenticates fresh series planning from the saved generate owner and invalidates changed goal facts",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"n".repeat(26)}`;
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Owned series",output_policy:"global",initial_message:"Create three episodes",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}}});
 const initial=(await f.entry.sessions.get(id))!;
 const document={schema_version:2 as const,work_kind:"series" as const,id:initial.document.id,revision:initial.document.revision+1,brief:{title:"Owned series",objective:"Create three episodes",language:"en"},artifacts:[],resource_bindings:initial.document.resource_bindings,series:{}};
 await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:"declare-series",expected_revision:initial.revision,document});
 const {agentSessionSchema,agentPlanningAdmissionSchema}=await import("@onepix/agent-contracts"),{resolvePlanningSeriesAuthoringOwner}=await import("../../../../packages/node-engine/src/internal/utility/series/authoring-owner.js");
 const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),failed={agent_session_id:`agt_${"a".repeat(32)}`,status:"failed",failure_code:"agent_unavailable"};
 f.planner.plan=async request=>{
  const goal=structuredClone(request.request),admission=agentPlanningAdmissionSchema.parse({schema_version:1,host_selection:request.host_selection,original_request:request.host_selection.host_request,submitted_goal:request.request,submitted_goal_digest:hash(request.request)});
  const session=agentSessionSchema.parse({schema_version:1,agent_session_id:failed.agent_session_id,status:"planning",created_at:f.now,updated_at:f.now,revision:0,goal_request:goal,authoritative_goal_digest:hash(goal),planning_admission:admission});
  const options={entry:f.entry,tasks:f.metadata,agents:{get:async()=>session},signal:new AbortController().signal};
  const proof=await resolvePlanningSeriesAuthoringOwner(options,failed.agent_session_id);
  expect(proof).toMatchObject({fresh:true,work:{id:document.id,revision:document.revision,digest:hash(document)}});await proof!.check();
  const stale=vi.spyOn(f.entry,"planningOriginCurrent").mockResolvedValueOnce(false);
  await expect(proof!.check()).rejects.toThrow("series_planning_owner_changed");stale.mockRestore();
  const old=structuredClone(session),oldOriginal=old.planning_admission!.original_request;
  if(oldOriginal.kind!=="task_session_generate")throw Error("generate");oldOriginal.generate.idempotency_key=`task_session_operation_${"z".repeat(26)}`;old.planning_admission!.host_selection.host_request=structuredClone(oldOriginal);
  await expect(resolvePlanningSeriesAuthoringOwner({...options,agents:{get:async()=>old}},failed.agent_session_id)).rejects.toThrow();
  session.goal_request.constraints.current_work_ref={id:"foreign_work",revision:document.revision,digest:hash(document)};session.authoritative_goal_digest=hash(session.goal_request);
  await expect(proof!.check()).rejects.toThrow("series_planning_work_changed");
  return failed;
 };f.planner.get=async()=>failed;
 await generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
 expect((await f.entry.sessions.get(id))!.document).toEqual(document);expect(f.starts).toEqual([]);
});

it.each(["global","foreign-project"] as const)("retains only accessible verified subject views in series planning (%s)",async sourceScope=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"j".repeat(26)}`;
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Three episodes",output_policy:"global",initial_message:"Create three episodes with this character",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}}});
 const initial=(await f.entry.sessions.get(id))!;
 const {assetFixture}=await import("../../../../packages/application/test/asset-preparation-fixture.js");
 const fixture=assetFixture("human",["front","left"],["front","left"]);
 // Equal pixels can still carry distinct, authoritative view bindings.
 const version={asset_id:"person",scope:sourceScope==="global"?{kind:"global" as const}:{kind:"project" as const,project_id:`project_${"f".repeat(26)}`},revision:1,digest:"d".repeat(64)};
 const imageArtifact=artifactRefSchema.parse(fixture.asset.sources[0]!.source);
 const adoption=resourceRefSchema.parse({schema_version:1,task_id:imageArtifact.task_id,id:`res_${"r".repeat(26)}`,digest:"e".repeat(64)});
 const images=fixture.asset.sources.map((binding,index)=>({entry_id:`view_${index}`,artifact:imageArtifact,binding:{...binding,source:imageArtifact,origin:{kind:"asset-version" as const,version,adoption}}}));
 const asset={definition:{...fixture.asset.definition,scope:version.scope},recipe:assetViewRecipeSchema.parse(fixture.asset.recipe)};
 service.dependencies.adoptedImages=async()=>[...images.map(image=>({...image,version,asset})),{entry_id:"ordinary_image",artifact:imageArtifact,version}];
 const document={schema_version:2 as const,work_kind:"series" as const,id:initial.document.id,revision:initial.document.revision+1,brief:{title:"Three episodes",objective:"Create three episodes with this character",language:"en"},artifacts:images.slice(0,1).map(image=>({id:"character_front",revision:0,kind:"image" as const,digest:image.artifact.digest,dependencies:[],content:image.artifact})),resource_bindings:initial.document.resource_bindings,series:{}};
 await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:"declare-series",expected_revision:initial.revision,document});
 let captured:Parameters<typeof f.planner.plan>[0]|undefined;
 const failed={agent_session_id:`agt_${"a".repeat(32)}`,status:"failed",failure_code:"agent_unavailable"};f.planner.plan=async request=>{captured=request;return failed;};f.planner.get=async()=>failed;
 await generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
 expect(captured!.request.constraints?.native_work).toEqual({schema_version:1,work_kind:"series",series:{},...(sourceScope==="global"?{adopted_images:images.map(image=>({...image,version})),adopted_assets:[{version,...asset,sources:images.map(image=>image.binding)}]}:{})});
 expect((await f.entry.sessions.get(id))!.document).toEqual(document);expect(f.starts).toEqual([]);
});

it.each(["omitted","bounded","selected-material"] as const)("routes prepared continuity to native planning independent of legacy monetary data (%s)",async cost=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"s".repeat(26)}`;
 const references=[{scope:{kind:"project" as const,project_id:`project_${"f".repeat(26)}`},asset_id:"character",revision:1,digest:"f".repeat(64)}];
 const source_selections={knowledge:[],skills:[]};
 const nativeTemplate=templateBundleRefSchema.parse({id:"onepix.1080x1920.actual-caption",version:"1.0.0",digest:"f".repeat(64)});
 service.dependencies.nativeTemplates=async()=>[nativeTemplate];
 const reference=artifactRefSchema.parse({schema_version:1,task_id:`task_${"t".repeat(26)}`,id:`art_${"a".repeat(26)}`,kind:"image",digest:"a".repeat(64)});
 const unverified={...reference,id:`art_${"b".repeat(26)}`,digest:"b".repeat(64)};
 const canConditionImage = vi.fn<NonNullable<adapter.CreationTaskSessionServiceDependencies["canConditionImage"]>>(
  async ({ artifact }) => artifact.id === reference.id,
 );
 service.dependencies.canConditionImage = canConditionImage;
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Winter continuity",output_policy:"global",initial_message:"Create the two-shot winter film",agent_composition:{schema_version:3,source_selections},creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["short-drama"],...(cost==="selected-material"&&{assets:{publish_global:true,references}}),budget:{max_calls:8,...(cost==="bounded"?{cost_policy:{kind:cost,max_cost_microunits:0}}:{})}}});
 let state=(await f.entry.sessions.get(id))!;
 const initialization=await f.entry.initializations.get(id);
 while(state.document.revision<3){
  expect(await f.entry.sessions.store.save({...state,revision:state.revision+1,document:{...state.document,revision:state.document.revision+1}},state.revision)).toBe(true);
  state=(await f.entry.sessions.get(id))!;
 }
 const portraits=[{id:"first_portrait",artifact:reference},{id:"second_portrait",artifact:unverified}];
 const document=videoCreationDocumentSchema.parse({...state.document,revision:4,brief:{...requireVideoCreationDocument(state.document).brief,output:{schema_version:1,width:1080,height:1920,duration_frames:150,duration_tolerance_frames:0,fps:{numerator:30,denominator:1}}},
  artifacts:portraits.map(({id,artifact})=>({id,revision:0,kind:"image",digest:artifact.digest,dependencies:[],content:artifact})),
  shots:[
   {id:"shot_snowball_01",duration_frames:75,intent:"Throw a snowball",locked:{caption:true,duration:true,visual:false},candidates:[],visual_requirement:{description:"Throw then dodge",motion:"required"},continuity:{visuals:[{pin_id:"first_portrait",role:"reference_image"}]}},
   {id:"shot_snowball_02",duration_frames:75,intent:"Return the snowball",locked:{caption:true,duration:true,visual:false},candidates:[],visual_requirement:{description:"Return then laugh",motion:"required"},continuity:{visuals:[{pin_id:"second_portrait",role:"reference_image"}]}},
  ],continuity:{schema_version:1,visual_pins:portraits.map(({id})=>({id,kind:"character",artifact:{id,revision:0},locked:true})),voice_pins:[],requirements:[{id:"snow_field_scene",kind:"scene",shot_ids:["shot_snowball_01","shot_snowball_02"],invariants:"The same winter snow field",visual_inputs:[],preparation:{pipeline:"short-drama",subject_ids:["snow_field_scene"]}}]}});
 expect(await f.entry.sessions.store.save({...state,revision:state.revision+1,document},state.revision)).toBe(true);
 let captured:Parameters<typeof f.planner.plan>[0]|undefined;
 const failed={agent_session_id:`agt_${"2".repeat(32)}`,status:"failed",failure_code:"agent_unavailable"};
 f.planner.plan=async request=>{captured=request;return failed;};f.planner.get=async()=>failed;
 await generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
 expect(captured!.request.constraints?.native_templates).toEqual([nativeTemplate]);
 expect(captured!.request.constraints?.creation_work).toMatchObject({asset_conditioning_references:[reference]});
 expect(canConditionImage.mock.calls.map(([input])=>input)).toEqual([reference,unverified].map(artifact=>({
  task_session_id:id,artifact,document_revision:document.revision,scope:{kind:"global"},read_global_asset:initialization?.local_tool_policy?.asset_access?.read_global===true,
  ...(cost==="selected-material"&&{asset_references:references}),
 })));
 expect(captured!.request).toMatchObject({preferred_pipeline:{id:"short-drama",version:"1.0.0"},capability_requirements:["short-drama"],budget:{max_approval_points:3,max_cost_microunits:0,max_time_ms:1830000,max_tool_calls:8},source_guidance:source_selections,constraints:{creation_work:{id:document.id,revision:4,required_pipeline:"short-drama",output:{width:1080,height:1920,duration_frames:150,fps:{numerator:30,denominator:1}},shots:[{id:"shot_snowball_01",duration_frames:75,locked:{caption:true,duration:true,visual:false},continuity_locked:true},{id:"shot_snowball_02",duration_frames:75,locked:{caption:true,duration:true,visual:false},continuity_locked:true}]}}});
 expect(captured!.host_selection.host_request).toMatchObject({kind:"task_session_generate",generate:{task_session_id:id,idempotency_key:`task_session_operation_${"b".repeat(26)}`}});
 expect(await f.entry.initializations.get(id)).toEqual(initialization);
 expect((await f.entry.sessions.get(id))!.document).toEqual(document);
 expect(f.starts).toEqual([]);
});

it.each([
 {mode:"plan_review",approved_plan_revision:7},
 {mode:"direct",submitted_input_revision:7},
])("rejects renderer-supplied trusted execution evidence: $mode",async execution_policy=>{
 const f=await desktopFixture();
 const input={schema_version:1,task_session_id:`task_session_${"z".repeat(26)}`,idempotency_key:`task_session_operation_${"z".repeat(26)}`,display_title:"Requested policy",output_policy:"global",creation_authorization:{schema_version:1,execution_policy,capabilities:["standard"],budget:{max_calls:2,cost_policy:{kind:"unknown_allowed"}}}};
 await expect(f.service().createAgent(input as Parameters<adapter.CreationTaskSessionService["createAgent"]>[0])).rejects.toThrow();
 expect(await f.entry.initializations.get(input.task_session_id)).toBeUndefined();
 expect(f.starts).toEqual([]);
});
it.each(["direct","plan_review","interactive"] as const)("derives trusted %s policy from one submitted request",async mode=>{
 const f=await desktopFixture();const id=`task_session_${"z".repeat(26)}`;
 await f.service().createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"z".repeat(26)}`,display_title:"Requested policy",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode},capabilities:["standard"],budget:{max_calls:2,cost_policy:{kind:"unknown_allowed"}}}});
 const state=(await f.entry.sessions.get(id))!;
 expect(state.session.execution_policy).toEqual({schema_version:1,mode,...(mode==="direct"?{submitted_input_revision:state.document.revision}:mode==="plan_review"?{approved_plan_revision:null}:{})});
 expect((await f.entry.initializations.get(id))!.budget).toMatchObject({max_calls:2,cost_policy:{kind:"unknown_allowed"}});
 const detail=await f.service().get({schema_version:1,task_session_id:id});
 expect(detail.creation_budget).toEqual({max_calls:2});
 expect(detail.creation_capabilities).toEqual(["standard"]);
 expect(f.starts).toEqual([]);
});

it("routes exact creation policy/review and rejects a stale displayed document", async () => {
  const f = await desktopFixture(); const service = f.service();
  const id = `task_session_${"u".repeat(26)}`;
  await service.createAgent({schema_version:1, task_session_id:id, idempotency_key:`task_session_operation_${"u".repeat(26)}`, display_title:"Stage", output_policy:"global"});
  let state = (await f.entry.sessions.get(id))!;
  const changed = await service.creationPolicy({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"v".repeat(26)}`, expected_revision:state.revision, requested_policy:{mode:"interactive"}});
  expect(changed.creation?.current_mode).toBe("interactive");
  state = (await f.entry.sessions.get(id))!;
  await f.entry.sessions.submitReview({task_session_id:id, operation_id:"review_ui_1", expected_revision:state.revision, document_revision:state.document.revision, stage:state.session.current_stage, artifacts:[], summary:"Inspect current work"});
  state = (await f.entry.sessions.get(id))!;
  const request = {schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"w".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,stage:state.session.current_stage,review_id:state.session.pending_review!.id};
  await expect(service.creationConfirmReview({...request,document_revision:request.document_revision+1})).rejects.toMatchObject({code:"REVISION_CONFLICT"});
  const approved = await service.creationConfirmReview(request);
  expect(approved.creation?.confirmations.total_count).toBe(1);
  await service.creationConfirmReview(request);
  expect((await f.entry.sessions.get(id))?.session.confirmations).toHaveLength(1);
  expect((await f.service().get({schema_version:1,task_session_id:id})).creation?.current_mode).toBe("interactive");
});

it("passes revision-bound artifact and confirmation cursors through the real get request", async () => {
 const f = await desktopFixture(); const service = f.service(); const id = `task_session_${"p".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"p".repeat(26)}`,display_title:"Pages",output_policy:"global"});
 const state=(await f.entry.sessions.get(id))!;
 const cursor={schema_version:2 as const,task_session_id:id,aggregate_revision:state.revision,document_revision:state.document.revision,next_index:0};
 const page=await service.get({schema_version:1,task_session_id:id,artifact_preview_cursor:cursor,confirmation_cursor:cursor});
 expect(page.creation?.artifact_previews.offset).toBe(0);
 await expect(service.get({schema_version:1,task_session_id:id,artifact_preview_cursor:{...cursor,document_revision:99}})).rejects.toThrow("cursor revision mismatch");
});

it("persists a separately scoped explicit continuation grant without rewriting initialization", async () => {
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"n".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"n".repeat(26)}`,display_title:"New intent",output_policy:"global"});
 const original=await f.entry.initializations.get(id),state=(await f.entry.sessions.get(id))!;
 const result=await service.creationNewIntent({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"o".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:0,message:"继续修改",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["creation.compose"],budget:{max_calls:3,cost_policy:{kind:"unknown_allowed"}}}});
 expect(await f.entry.initializations.get(id)).toEqual(original);
 expect(result.creation_budget?.max_calls).toBe(3);
 expect(result.creation_capabilities).toEqual(["creation.compose"]);
 expect(result.creation?.current_mode).toBe("interactive");
 expect((await f.service().get({schema_version:1,task_session_id:id})).creation_budget?.max_calls).toBe(3);
});

it.each([false, true])("projects the first admission's narrow analysis grant with its exact capabilities (initialized=%s)", async initialized => {
  const f = await desktopFixture(), task_id = "task_original_analysis_projection";
  const workspace = (await f.dependencies.workspaces.load(task_id))!;
  const initializedId = `task_session_${"q".repeat(26)}`;
  if (initialized) await f.service().createManual({ schema_version: 1, task_session_id: initializedId,
    idempotency_key: `task_session_operation_${"q".repeat(26)}`, display_title: "Manual original", output_policy: "global", draft: { ...defaultTaskCreationDraft("script"), text: "Original film" } });
  const id = await f.entry.bind(task_id, workspace, initialized ? initializedId : undefined);
  const document = (await f.entry.sessions.get(id))?.document ?? { ...creationFixture(), resource_bindings: [] };
  const analysis_scope: import("@onepix/domain").CreationAnalysisScopeV1 = {
    schema_version: 1, task_session_id: id, work_id: document.id, scope: { kind: "global" },
    source_policy: "current-work-committed-snapshots", modes: ["document"], selections: {},
    limits: { max_source_bytes: 1024, max_frames: 1, max_pages: 2, max_text_bytes: 512, max_duration_ms: 1000, max_provider_calls: 1, max_output_tokens: 32 },
  };
  await f.entry.controller.startDirect({ operation_id: "original_analysis_projection", task_id, task_session_id: id, scope: "global", document,
    analysis_scope, input_revision: 0, resource_catalog_revision: 0, resources: [], models: [],
    request: { schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input: { topic: "Original analysis" } },
    budget: { max_calls: 3, max_cost_microunits: 0, cost_policy: { kind: "unknown_allowed" } }, estimated_cost: { kind: "unknown" },
  });
  expect(!!await f.entry.initializations.get(id)).toBe(initialized);
  const detail = await f.service().get({ schema_version: 1, task_session_id: id });
  expect(detail.creation_capabilities).toEqual(["standard", "asset.analysis"]);
  expect(detail.creation_analysis).toEqual({ schema_version: 1, modes: ["document"], limits: analysis_scope.limits });
});
it("opens a completed work revision under a new explicit intent and replays that grant once",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"k".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"k".repeat(26)}`,display_title:"Completed",output_policy:"global"});
 const old=(await f.entry.sessions.get(id))!;
 await f.entry.sessions.store.save({...old,revision:old.revision+1,session:{...old.session,phase:"completed",current_stage:"final"}},old.revision);
 const state=(await f.entry.sessions.get(id))!;
 const request={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"l".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:0,message:"修改完成作品",agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1 as const,execution_policy:{mode:"interactive" as const},capabilities:["creation.compose" as const],budget:{max_calls:3,cost_policy:{kind:"unknown_allowed" as const}}}};
 const next=await service.creationNewIntent(request);
 expect(next.creation?.phase).toBe("working");
 expect(next.creation_document?.revision).toBe(old.document.revision+1);
 const replay=await service.creationNewIntent(request);
 expect(replay.creation_document).toEqual(next.creation_document);
 expect((await f.entry.journal.page(id)).items.filter(event=>event.payload.type==="user.message")).toHaveLength(1);
});

it.each(["adopted", "missing adoption", "current image", "historical video"] as const)(
  "admits a follow-up only after the historical image is superseded by an adopted film (%s)", async variant => {
    const f = await desktopFixture(), service = f.service(), id = `task_session_${"k".repeat(26)}`;
    await service.createAgent({schema_version:1, task_session_id:id, idempotency_key:`task_session_operation_${"k".repeat(26)}`, display_title:"Completed film", output_policy:"global"});
    const initial = (await f.entry.sessions.get(id))!;
    const authored = videoCreationDocumentSchema.parse({...creationFixture(), id:initial.document.id, revision:initial.document.revision+1});
    await f.entry.sessions.reviseDocument({task_session_id:id, operation_id:"authored_film", expected_revision:initial.revision, document:authored});
    const state = (await f.entry.sessions.get(id))!;
    const earlierTask = "task_earlier_image", completedTask = "task_adopted_film";
    const operationFields = {
      stage:"brief", document_revision:authored.revision, input_revision:authored.revision, input_digest:"a".repeat(64),
      capability:"short-drama", provider_id:"desktop_pipeline", resource_versions:authored.resource_bindings, estimated_cost:{kind:"unknown"},
      authorization:{input_revision:authored.revision, approved_plan_revision:authored.revision, max_calls:8, max_cost_microunits:0},
      created_at:f.now, updated_at:f.now, dispatched_at:f.now,
    } as const;
    const imageCall = {id:"original_image_call", capability:"image", provider_task_id:earlierTask, status:"dispatched",
      request_digest:"b".repeat(64), provider_snapshot_digest:"c".repeat(64), estimated_cost:{kind:"unknown"}, created_at:f.now, updated_at:f.now} as const;
    const previous = {...operationFields, id:"old_short_drama", provider_receipt:earlierTask,
      provider_calls:[{...imageCall, capability:variant === "historical video" ? "video" : "image"}], status:"failed" as const,
      outcome:{status:"failed" as const, provider_receipt:earlierTask, error:{code:"WORKFLOW_FAILED" as const, retryable:false}}};
    const film = artifactRefSchema.parse({schema_version:1, id:`art_${"f".repeat(26)}`, task_id:completedTask, kind:"video", digest:"d".repeat(64)});
    const producer = {...operationFields, id:"completed_short_drama", provider_receipt:completedTask, status:"succeeded" as const,
      outcome:{status:"succeeded" as const, provider_receipt:completedTask, artifacts:[film]},
      ...(variant === "current image" ? {provider_calls:[{...imageCall, id:"current_image_call", provider_task_id:completedTask}]} : {})};
    expect(await f.entry.sessions.store.save({...state, revision:state.revision+1,
      session:{...state.session, execution_policy:{schema_version:1, mode:"plan_review", approved_plan_revision:authored.revision}},
      operations:[previous, producer]}, state.revision)).toBe(true);
    const adoptedDocument = videoCreationDocumentSchema.parse({...authored, revision:authored.revision+1,
      artifacts:[...authored.artifacts, {id:"completed_film", revision:0, kind:"video", digest:film.digest, content:film, dependencies:[]}]});
    const receiptId = `adopt_${createHash("sha256").update(JSON.stringify(producer.id)).digest("hex")}`;
    await f.entry.sessions.adoptCompletedDocument({task_session_id:id, operation_id:receiptId, expected_revision:state.revision+1,
      document:adoptedDocument, pipeline_operation_id:producer.id});
    if (variant === "missing adoption") {
      const adopted = (await f.entry.sessions.get(id))!;
      expect(await f.entry.sessions.store.save({...adopted, revision:adopted.revision+1,
        receipts:adopted.receipts.filter(receipt=>receipt.operation_id!==receiptId)}, adopted.revision)).toBe(true);
    }
    const metadata = (await f.metadata.get(id))!;
    const selection = {schema_version:3 as const, source_selections:{knowledge:[], skills:[]}, model_overrides:{schema_version:2 as const, planning:null}};
    expect(await f.metadata.save({...metadata, revision:metadata.revision+1, agent_composition:selection, run_task_ids:[earlierTask, completedTask]}, metadata.revision)).toBe(true);
    const completed = (await f.entry.sessions.get(id))!;
    const journal = await f.entry.journal.readHead(id);
    const journalOwner = {schema_version:2 as const, task_session_id:id, timestamp:f.now, document_revision:completed.document.revision, stage:"final" as const};
    const originalContinuation = "completed_film_turn";
    const started = await f.entry.journal.append({...journalOwner, event_id:"film_turn_start", sequence:journal?.event_count??0,
      payload:{type:"continuation.start", continuation_id:originalContinuation, model_call_limit:8, tool_call_limit:8}}, journal?.revision??null);
    await f.entry.journal.append({...journalOwner, event_id:"film_turn_finished", sequence:started.head.event_count,
      payload:{type:"continuation.finish", continuation_id:originalContinuation, reason:"completed"}}, started.head.revision);
    const detail = await service.get({schema_version:1, task_session_id:id});
    const idempotency = `task_session_operation_${"m".repeat(26)}`;
    const request = {schema_version:1 as const, task_session_id:id, operation_id:idempotency,
      expected_revision:completed.revision, document_revision:completed.document.revision, expected_metadata_revision:metadata.revision+1,
      message:"Add music to this version", agent_composition:selection,
      creation_authorization:{schema_version:1 as const, execution_policy:{mode:"plan_review" as const}, capabilities:["creation.compose" as const],
        budget:{max_calls:3, cost_policy:{kind:"unknown_allowed" as const}}}};
    expect(detail.creation_intent_required).toBe(true);
    if (variant !== "adopted") {
      expect(detail.creation_intent_blocked).toBe("reconciliation_required");
      expect(detail.creation?.recoverable_status.code).toBe("execution_result_unknown");
      // One unresolved call identifies its owner. Two calls must not point recovery at an arbitrary task.
      const rejected = service.creationNewIntent(request);
      await expect(rejected).rejects.toMatchObject({code:"PROVIDER_RESULT_UNRESOLVED"});
      if (variant === "current image") await expect(rejected).rejects.not.toHaveProperty("blocking_task_id");
      else await expect(rejected).rejects.toHaveProperty("blocking_task_id", earlierTask);
      expect(await f.entry.sessions.get(id)).toEqual(completed);
      return;
    }
    expect(detail.creation_intent_blocked).toBeUndefined();
    expect(detail.creation?.recoverable_status.code).toBe("completed");
    const updated = await service.creationNewIntent(request);
    expect(updated.creation_document).toEqual({...adoptedDocument, revision:adoptedDocument.revision+1});
    expect(updated.creation?.recoverable_status.code).not.toBe("execution_result_unknown");
    expect((await new FileCreationIntentStore(f.root).get(idempotency))?.retained_final_composition).toBe(true);
    expect((await f.entry.journal.readHead(id))?.continuation?.continuation_id).not.toBe(originalContinuation);
    expect((await service.creationNewIntent(request)).creation_document).toEqual(updated.creation_document);
    expect((await f.entry.sessions.get(id))!.operations).toEqual(completed.operations);
    const messages = (await f.entry.journal.page(id)).items.filter(event=>event.event_id===idempotency);
    expect(messages).toEqual([expect.objectContaining({payload:expect.objectContaining({type:"user.message", text:request.message})})]);
    expect(f.starts).toEqual([]);
  },
);

it("rejects metadata drift after grant persistence and on exact request recovery", async () => {
  const f = await desktopFixture(), service = f.service(), id = `task_session_${"j".repeat(26)}`;
  await service.createAgent({ schema_version: 1, task_session_id: id, idempotency_key: `task_session_operation_${"j".repeat(26)}`, display_title: "Original", output_policy: "global" });
  const state = (await f.entry.sessions.get(id))!;
  const request = { schema_version: 1 as const, task_session_id: id, operation_id: `task_session_operation_${"i".repeat(26)}`, expected_revision: state.revision, document_revision: state.document.revision, expected_metadata_revision: 0, message: "Continue", agent_composition: { schema_version:3 as const, source_selections: { knowledge: [], skills: [] } }, creation_authorization: { schema_version: 1 as const, execution_policy: { mode: "interactive" as const }, capabilities: ["creation.compose" as const], budget: { max_calls: 3, cost_policy: { kind: "unknown_allowed" as const } } } };
  const save = FileCreationIntentStore.prototype.save;
  const interception = vi.spyOn(FileCreationIntentStore.prototype, "save").mockImplementationOnce(async function(this: FileCreationIntentStore, grant) {
    const result = await save.call(this, grant);
    const original = (await f.metadata.get(id))!;
    expect(await f.metadata.save({ ...original, display_title: "Concurrent user change", revision: original.revision + 1 }, original.revision)).toBe(true);
    return result;
  });
  try { await expect(service.creationNewIntent(request)).rejects.toThrow(); }
  finally { interception.mockRestore(); }
  await expect(service.creationNewIntent(request)).rejects.toThrow();
  expect((await f.entry.journal.page(id)).items.filter(event => event.payload.type === "user.message")).toHaveLength(0);
});

it("resolves historical preview membership at its immutable producing document revision", async () => {
  const f=await desktopFixture(), service=f.service(), id=`task_session_${"h".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"h".repeat(26)}`,display_title:"History",output_policy:"global"});
  const original=(await f.entry.sessions.get(id))!;
  const ref=artifactRefSchema.parse({schema_version:1,id:`art_${"h".repeat(26)}`,task_id:`task_${"h".repeat(26)}`,kind:"image",digest:"a".repeat(64)});
  const artifact={id:"historical_visual",revision:0,kind:"image",digest:ref.digest,content:ref,dependencies:[]};
  await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:"first_visual",expected_revision:original.revision,document:videoCreationDocumentSchema.parse({...original.document,revision:1,artifacts:[artifact]})});
  const first=(await f.entry.sessions.get(id))!;
  await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:"new_work",expected_revision:first.revision,document:videoCreationDocumentSchema.parse({...first.document,revision:2,brief:{...first.document.brief,title:"New current title"}})});
  service.dependencies.preview=async(_id,_ref,revision)=>{expect(revision).toBe(1);return previewRefSchema.parse({schema_version:1,id:`preview_${"h".repeat(26)}`,task_id:ref.task_id,digest:ref.digest,media_type:"image/png",expires_at:"2099-01-01T00:00:00Z"});};
  const current=await service.get({schema_version:1,task_session_id:id,creation_preview:{document_revision:1,artifact:ref}});
  expect(current.creation_document!.revision).toBe(2);
  expect(current.creation_preview!.digest).toBe(ref.digest);
  await expect(service.get({schema_version:1,task_session_id:id,creation_preview:{document_revision:0,artifact:ref}})).rejects.toThrow();
  await expect(service.get({schema_version:1,task_session_id:id,creation_preview:{document_revision:1,artifact:{...ref,task_id:`task_${"i".repeat(26)}`}}})).rejects.toThrow();
});


async function workingIntentFixture(unchangedComposition = false, project = false) {
  const { creationFixture } = await import("../../../../packages/domain/test/creation-fixture.js");
  const f = await desktopFixture(), service = f.service();
  const id = `task_session_${"x".repeat(26)}`;
  await service.createAgent({ schema_version: 1, task_session_id: id,
    idempotency_key: `task_session_operation_${"x".repeat(26)}`,
    display_title: "Working authored work", output_policy: "global", ...(project?{project_id:`project_${"p".repeat(26)}`} : {}),
    ...(unchangedComposition ? { agent_composition: { schema_version:3 as const,
      source_selections: { knowledge: [], skills: [] }, model_overrides: { schema_version: 2 as const, planning: null } } } : {}),
  });
  const initial = (await f.entry.sessions.get(id))!;
  const authored = videoCreationDocumentSchema.parse({ ...creationFixture(), id: initial.document.id, revision: initial.document.revision + 1 });
  await f.entry.sessions.reviseDocument({ task_session_id: id, operation_id: "authored_work",
    expected_revision: initial.revision, document: authored });
  const state = (await f.entry.sessions.get(id))!;
  expect(state.session.phase).toBe("working");
  const original = await f.entry.initializations.get(id);
  const request = { schema_version: 1 as const, task_session_id: id,
    operation_id: `task_session_operation_${"y".repeat(26)}`,
    expected_revision: state.revision, document_revision: state.document.revision,
    expected_metadata_revision: 0, message: "Continue with explicit settings",
    agent_composition: { schema_version:3 as const, source_selections: { knowledge: [], skills: [] },
      model_overrides: { schema_version: 2 as const, planning: null } },
    creation_authorization: { schema_version: 1 as const, execution_policy: { mode: "interactive" as const },
      capabilities: ["creation.compose" as const], budget: { max_calls: 3, cost_policy: { kind: "unknown_allowed" as const } } } };
  return { f, service, id, authored, original, request };
}

it("lets sibling episode operations progress independently while the same episode versions wait", async () => {
  const { service, id } = await workingIntentFixture();
  retainFixtureOwnership(service);
  const root = `task_session_${"k".repeat(26)}` as const;
  const other = `task_session_${"l".repeat(26)}` as const;
  const nextVersion = `task_session_${"m".repeat(26)}` as const;
  vi.spyOn(service as unknown as { seriesIterationFamily(task: string): Promise<object> }, "seriesIterationFamily").mockImplementation(async task => ({
    id: root, seriesId: "race", child: { pipelineId: "short-drama", proof: { node_id: task === other ? "second" : "first" } },
  }));
  const signal = new AbortController().signal;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const first = service.withSeriesIteration(id, signal, async () => { entered.resolve(); await release.promise; });
  const fork = vi.fn(async () => undefined);
  const parentRegeneration = vi.fn(async () => undefined);
  try {
    await entered.promise;
    const queued = service.withSeriesIteration(nextVersion, signal, fork);
    const rootChild = service.withSeriesEpisodeIteration(root, "race", "first", signal, parentRegeneration);
    await expectDurableAcceptance(service.withSeriesIteration(other, signal, async () => undefined));
    expect(fork).not.toHaveBeenCalled();
    expect(parentRegeneration).not.toHaveBeenCalled();
    release.resolve();
    await Promise.all([queued, rootChild]);
    expect(fork).toHaveBeenCalledOnce();
    expect(parentRegeneration).toHaveBeenCalledOnce();
  } finally {
    release.resolve();
    await first;
  }
});

it("saves an episode message before its active operation finishes and recovers it after restart", async () => {
  const { f, service, id, request } = await workingIntentFixture();
  const seriesId = `task_session_${"k".repeat(26)}` as const;
  const { NativeExecutionOwnership } = await import("../../../../packages/node-engine/src/execution-ownership.js");
  const onePixRoot = join(f.root, ".onepix");
  await mkdir(createOnePixUserDataLayoutFromRoot(onePixRoot, onePixPathFlavorForPlatform(process.platform)).dataRoot, { recursive: true });
  const ownership = () => new NativeExecutionOwnership({ onePixRoot, executionMode: "development", nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard", `${process.platform}-${process.arch}`) });
  const initialOwner = ownership();
  const restartedOwner = ownership();
  service.dependencies.ownership = initialOwner;
  const restarted = new adapter.CreationTaskSessionService({ ...service.dependencies, ownership: restartedOwner });
  for (const instance of [service, restarted]) {
    vi.spyOn(instance as unknown as { seriesIterationFamily(): Promise<{ id: string }> }, "seriesIterationFamily").mockResolvedValue({ id: seriesId });
  }
  const operationActive = Promise.withResolvers<void>();
  const releaseOperation = Promise.withResolvers<void>();
  const active = service.withSeriesIteration(id, new AbortController().signal, async () => {
    operationActive.resolve();
    await releaseOperation.promise;
  });
  const continued = vi.spyOn(restarted.dependencies.entry.controller, "continue").mockResolvedValue({ status: "yielded", reason: "reply" });
  let sent: ReturnType<typeof service.creationNewIntent> | undefined;
  try {
    await operationActive.promise;
    sent = service.creationNewIntent(request);
    const queued = await Promise.race([sent, new Promise<never>((_resolve, reject) =>
      setTimeout(() => reject(Error("message was not saved while the episode was busy")), 5_000))]);
    expect(queued).toMatchObject({ creation_series_queue: [{ operation_id: request.operation_id, message: request.message, status: "queued" }] });
    expect(queued.conversation.some(event => event.creation?.event_id === request.operation_id)).toBe(false);
    expect(continued).not.toHaveBeenCalled();
    expect(await service.creationNewIntent(request)).toMatchObject({ creation_series_queue: [{ operation_id: request.operation_id }] });
    await expect(service.creationNewIntent({ ...request, message: "Different payload" })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });

    service.stopAutomaticRecovery();
    const next = restarted.get({ schema_version: 1, task_session_id: id });
    expect(await next).toMatchObject({ creation_series_queue: [{ operation_id: request.operation_id, status: "queued" }] });
    const persisted = (await f.entry.sessions.get(id))!;
    vi.spyOn(restarted as unknown as { finishNativeCompletion(): Promise<boolean> }, "finishNativeCompletion").mockImplementationOnce(async () => {
      await f.entry.sessions.reviseDocument({ task_session_id: id, operation_id: "new_series_baseline", expected_revision: persisted.revision,
        document: { ...persisted.document, revision: persisted.document.revision + 1 } });
      return true;
    });
    await restarted.initialize();
    releaseOperation.resolve();
    await restartedOwner.settle();
    const completed = await restarted.get({ schema_version: 1, task_session_id: id });
    expect(completed.creation_series_queue).toBeUndefined();
    expect((await new FileCreationIntentStore(f.root).get(request.operation_id))?.document.revision).toBe(persisted.document.revision + 1);
    expect(completed.conversation.filter(event => event.creation?.event_id === request.operation_id)).toHaveLength(1);
    expect(continued).toHaveBeenCalledTimes(1);
    await restarted.creationNewIntent(request);
    expect(continued).toHaveBeenCalledTimes(1);
  } finally {
    service.stopAutomaticRecovery();
    restarted.stopAutomaticRecovery();
    releaseOperation.resolve();
    await active;
    await sent?.catch(() => undefined);
    await Promise.all([initialOwner.settle(), restartedOwner.settle()]);
  }
}, 60_000);

it("cancels the exact saved episode message without cancelling work or dispatching it", async () => {
  const { service, id, request } = await workingIntentFixture(true);
  retainFixtureOwnership(service);
  const seriesId = `task_session_${"k".repeat(26)}` as const;
  vi.spyOn(service as unknown as { seriesIterationFamily(): Promise<{ id: string }> }, "seriesIterationFamily").mockResolvedValue({ id: seriesId });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const active = service.withSeriesIteration(id, new AbortController().signal, async () => { entered.resolve(); await release.promise; });
  const sent = vi.spyOn(service.dependencies.entry.controller, "send");
  const cancel = vi.spyOn(service.dependencies.entry.controller, "cancel");
  try {
    await entered.promise;
    const { operation_id, message } = request;
    const queued = await service.send({ schema_version: 1, task_session_id: id, idempotency_key: operation_id,
      expected_revision: request.expected_metadata_revision, message });
    expect(queued.creation_series_queue).toMatchObject([{ operation_id, status: "queued" }]);
    const stopped = await service.cancel({ schema_version: 1, task_session_id: id, idempotency_key: `task_session_operation_${"c".repeat(26)}`,
      expected_revision: queued.revision, queued_message_id: operation_id });
    expect(stopped.creation_series_queue).toMatchObject([{ operation_id, status: "cancelled" }]);
    release.resolve();
    await active;
    await service.withSeriesIteration(id, new AbortController().signal, async () => undefined);
    expect(sent).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  } finally {
    service.stopAutomaticRecovery();
    release.resolve();
    await active;
  }
});

it("authorizes character introductions only on their verified visible shot", async () => {
  const { f, service, id } = await workingIntentFixture(), state = (await f.entry.sessions.get(id))!;
  const work = requireVideoCreationDocument(state.document);
  work.production = { schema_version: 1, recipe: { id: "short-drama", version: "1.0.0" } };
  const shot = work.shots[0]!, instance = { instance_id: "lin_instance", position: { x: 0, y: 0, z: 0 }, pose: "", held_instance_ids: [] };
  shot.performance = { schema_version: 2, shot_id: shot.id, layout: { id: "room", revision: 0, digest: "a".repeat(64) }, visible_instance_ids: [instance.instance_id], dialogue_cues: [], speaker_targets: [], views: [], start_states: [instance], end_states: [instance], action: "", gaze: "", axis_id: "axis" };
  shot.dialogue_captions = { schema_version: 1, cues: [] };
  work.revision++;
  const updated = await f.entry.sessions.reviseDocument({ task_session_id: id, expected_revision: state.revision, operation_id: "original_drama", document: work });
  const production = { schema_version: 1 as const, assets: [], dialogue: [], boards: [], assessment: "not-assessed" as const,
    roles: [{ id: "lin", name: "林清", instance_id: instance.instance_id }, { id: "an", name: "安然", instance_id: "an_instance" }] };
  f.entry.dependencies.productionView = { read: async () => production, verifyPreview: async () => false };
  const request = { schema_version: 1 as const, task_session_id: id, expected_revision: updated.revision, document_revision: work.revision,
    operation_id: `task_session_operation_${"p".repeat(26)}` };
  const edit = { type: "set_short_drama_overlays" as const, expected_revision: work.revision, shot_id: shot.id };
  const cue = { id: "character", kind: "character" as const, name: "林清", placement: "left" as const, start_frame: 0, duration_frames: 30 };
  await expect(service.creationEdit({ ...request, edit: { ...edit, overlays: [{ ...cue, role_id: "an" }] } })).rejects.toMatchObject({ code: "INVALID_STATE" });
  expect((await f.entry.sessions.get(id))!.revision).toBe(updated.revision);
  const original = { ...request, edit: { ...edit, overlays: [{ ...cue, role_id: "lin" }] } };
  const detail = await service.creationEdit(original);
  expect(requireVideoCreationDocument(detail.creation_document!).shots[0]!.overlays).toEqual(original.edit.overlays);
  await expect(service.creationEdit(original)).resolves.toMatchObject({ creation_document: { revision: work.revision + 1 } });
});

it("rejects a role follow-up as a new intent or a recovery request before changing work or authority",async()=>{
 const {service,id,request,f}=await workingIntentFixture(true);
 const message="@director#prior Reconsider the final scene";
 const before=await f.entry.sessions.get(id),metadata=(await f.metadata.get(id))!,head=await f.entry.journal.readHead(id);
 await expect(service.creationNewIntent({...request,message,expected_metadata_revision:metadata.revision})).rejects.toThrow("collaboration_followup_requires_send");
 await expect(service.send({schema_version:1,task_session_id:id,expected_revision:metadata.revision,
   idempotency_key:request.operation_id,message,conversation_only:true})).rejects.toThrow("collaboration_followup_unavailable");
 expect(await f.entry.sessions.get(id)).toEqual(before);
 expect(await f.entry.journal.readHead(id)).toEqual(head);
 expect(await new FileCreationIntentStore(f.entry.dependencies.root).get(request.operation_id)).toBeUndefined();
});

it.each([
 ["保存当前角色资产到全局素材中","working"],["把当前流程保存为技能","working"],
 ["@director#prior 检查节奏","working"],["@director#prior 检查节奏","completed"],["@director#prior 检查节奏","awaiting_review"],
] as const)("keeps the original yielded continuation for a fresh maintenance request: %s (%s)",async (message,phase)=>{
 const {f,service,id,authored}=await workingIntentFixture(true),entry=service.dependencies.entry;
 const turns:import("@onepix/agent-contracts").CreationTurnV2[]=[];
 const operations=new CreationOperationService({store:entry.sessions.store,clock:f.clock,authorization:{resolve:async()=>undefined},port:{id:"unused",supports_idempotency_lookup:true,submit:async()=>{throw Error("unexpected_media");},lookup:async()=>{throw Error("unexpected_media");}}});
 entry.controller.dependencies.runners={open:async()=>({release(){},runner:new CreationRunner({
  sessions:entry.sessions,journal:entry.journal,operations,clock:f.clock,registry:new AgentCommandRegistry([]),conversationModelDigest:"a".repeat(64),executionTimePolicy:{schema_version:1,max_active_ms:60000,max_dispatch_ms:10000},
  authorization:{resolve:async(_state,signal)=>({signal,task:{id:`agtask_${"a".repeat(32)}`,allowed_commands:[],allocated_write_paths:[],depends_on:[],goal:"Create",max_retries:0,max_turns:8,required_artifact_kinds:[],skill:{id:"test.creator",version:"1.0.0"},worker_role:"text"},approval:{approval_id:"grant",approved_commands:[],bundle_digest:"a".repeat(64),budget:{max_cost_microunits:0,max_tool_calls:8,max_time_ms:60000,max_approval_points:0}} as import("@onepix/agent-execution").AgentCommandRunContext["approval"],autonomy:{allow_safe_local_reads:true,allow_safe_local_writes:true,max_parallel_workers:1}})},
  decisions:{capabilities:{structured_json:true,native_tool_calls:false,vision:false},decide:async turn=>{turns.push(turn);return{schema_version:2,type:"reply",assistant_message:"Current request received",rolling_summary:""};}},
  resources:{resolve:async(_state,after)=>({catalog:catalogFixture(after,after),applied_resources:[]})},context:{fits:()=>true},artifacts:{verify:async()=>undefined},generation:{prepare:async()=>{throw Error("unexpected_media");}}
 })})};
 await service.send({schema_version:1,task_session_id:id,expected_revision:(await f.metadata.get(id))!.revision,idempotency_key:`task_session_operation_${"a".repeat(26)}`,message:"Explain the current work"});
 const original=(await entry.journal.readHead(id))!.continuation!;expect(original.status).toBe("yielded");expect(turns).toHaveLength(1);
 let currentState=(await entry.sessions.get(id))!;
 if(phase==="completed"){
  await entry.sessions.store.save({...currentState,revision:currentState.revision+1,session:{...currentState.session,
   phase:"completed",current_stage:"final"}},currentState.revision);
 }
 if(phase==="awaiting_review"){
  await entry.sessions.setPolicy({task_session_id:id,operation_id:"review_policy",expected_revision:currentState.revision,
   execution_policy:{schema_version:1,mode:"interactive"}});
  currentState=(await entry.sessions.get(id))!;
  await entry.sessions.submitReview({task_session_id:id,operation_id:"review_waiting",expected_revision:currentState.revision,
   stage:currentState.session.current_stage,document_revision:currentState.document.revision,artifacts:[],summary:"Pending review"});
 }
 const beforeQuestion=(await entry.sessions.get(id))!;
 const request={schema_version:1 as const,task_session_id:id,expected_revision:(await f.metadata.get(id))!.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`,message};
 const detail=await service.send(request);
 expect(turns).toHaveLength(2);expect(turns[1]!.current_user_request?.text).toBe(message);
 await service.send(request);expect(turns).toHaveLength(2);
 const current=(await entry.journal.readHead(id))!.continuation!;
 const addressed=message.startsWith("@");
 expect(current).toMatchObject({continuation_id:original.continuation_id,model_calls:original.model_calls+(addressed?0:1),model_call_limit:original.model_call_limit,tool_calls:original.tool_calls,tool_call_limit:original.tool_call_limit});
 expect(current.execution_time!.charged_ms).toBeGreaterThanOrEqual(original.execution_time!.charged_ms);expect(current.conversation).toBeUndefined();
 const events=(await entry.journal.page(id,{limit:100})).items;
 expect(events.filter(event=>event.payload.type==="continuation.start")).toHaveLength(1);expect(events.filter(event=>event.payload.type==="conversation.start")).toHaveLength(1);
 expect(events.filter(event=>event.payload.type==="user.message"&&event.payload.text===message)).toHaveLength(1);
 expect(events.some(event=>event.payload.type==="control.notice"&&event.payload.text.includes("original_conversation_continuation_required"))).toBe(false);
 expect(detail.conversation.findLast(event=>event.payload.type==="assistant.reply")?.payload).toMatchObject({message:"Current request received"});
 if(addressed){
  expect(await entry.sessions.get(id)).toEqual(beforeQuestion);
  expect(detail.conversation.filter(row=>row.payload.type==="creation.stage"&&row.payload.label==="Model request started")).toHaveLength(1);
  expect(events.find(event=>event.payload.type==="conversation.start")?.payload).toMatchObject({binding:{collaboration_followup:true}});
  if(phase==="working"){
   await entry.controller.send({task_session_id:id,event_id:"direct-followup",text:message});
   await entry.controller.continue({task_session_id:id,continuation_id:original.continuation_id,
     model_call_limit:original.model_call_limit,tool_call_limit:original.tool_call_limit,signal:new AbortController().signal});
   expect(turns).toHaveLength(3);
   expect((await entry.journal.readHead(id))?.continuation).toMatchObject({status:"yielded",model_calls:original.model_calls});
  }
 }
 expect((await entry.sessions.get(id))!.document).toEqual(authored);expect(f.starts).toEqual([]);
});

async function unknownIntentFixture(timePolicy = true, recovery: {dispatch_ms?:number; unknown_calls?:number; conversation?:boolean; project?:boolean} = {}) {
  const fixture = await workingIntentFixture(false,recovery.project);
  const { service, f, id, request } = fixture, entry = service.dependencies.entry;
  if(recovery.conversation){let state=(await entry.sessions.get(id))!;await entry.sessions.setPolicy({task_session_id:id,operation_id:"conversation-policy",expected_revision:state.revision,execution_policy:{schema_version:1,mode:"interactive"}});state=(await entry.sessions.get(id))!;await entry.sessions.submitReview({task_session_id:id,operation_id:"conversation-review",expected_revision:state.revision,stage:state.session.current_stage,document_revision:state.document.revision,artifacts:[],summary:"Keep the original review"});}
  const turns: import("@onepix/agent-contracts").CreationTurnV2[] = [];
  const operations = new CreationOperationService({ store: entry.sessions.store, clock: f.clock,
    authorization: { resolve: async () => undefined },
    port: { id: "unused_media", supports_idempotency_lookup: true,
      submit: async () => { throw Error("unexpected_media_dispatch"); },
      lookup: async () => { throw Error("unexpected_media_lookup"); } },
  });
  entry.controller.dependencies.runners = { open: async () => ({ release() {}, runner: new CreationRunner({
    sessions: entry.sessions, journal: entry.journal, operations, clock: f.clock,
    registry: new AgentCommandRegistry([]), conversationModelDigest: "a".repeat(64),
    ...(timePolicy ? { executionTimePolicy: { schema_version: 1 as const, max_active_ms: recovery.dispatch_ms?recovery.dispatch_ms*3:60000, max_dispatch_ms: recovery.dispatch_ms??10000 } } : {}),
    authorization: { resolve: async (_state, signal) => ({
      task: { id: `agtask_${"a".repeat(32)}`, allowed_commands: [], allocated_write_paths: [], depends_on: [], goal: "Create", max_retries: 0, max_turns: 10, required_artifact_kinds: [], skill: { id: "test.creator", version: "1.0.0" }, worker_role: "text" },
      signal, approval: { approval_id: "grant", approved_commands: [], bundle_digest: "a".repeat(64), budget: { max_cost_microunits: 0, max_tool_calls: 8, max_time_ms: 60000, max_approval_points: 0 } } as import("@onepix/agent-execution").AgentCommandRunContext["approval"], autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: true, max_parallel_workers: 1 },
    }) },
    decisions: { capabilities: { structured_json: true, native_tool_calls: false, vision: false }, decide: async turn => {
      turns.push(turn);
      if (turns.length <= (recovery.unknown_calls??1)) throw Error("original_reply_lost");
      return { schema_version: 2, type: "reply", assistant_message: "New intent replied", rolling_summary: "" };
    } },
    resources: { resolve: async (_state, after) => ({ catalog: {...catalogFixture(after, after),scope:recovery.project?{kind:"project" as const,project_id:`project_${"p".repeat(26)}`}:{kind:"global" as const}}, applied_resources: [] }) },
    context: { fits: () => true }, artifacts: { verify: async () => undefined },
    generation: { prepare: async () => { throw Error("unexpected_media_preparation"); } },
  }) }) };
  await service.send({ schema_version: 1, task_session_id: id, expected_revision: 0,
    idempotency_key: `task_session_operation_${"v".repeat(26)}`, message: "Original request" });
  const state = (await entry.sessions.get(id))!;
  request.expected_revision = state.revision;
  request.document_revision = state.document.revision;
  request.expected_metadata_revision = (await f.metadata.get(id))!.revision;
  const oldHead = (await entry.journal.readHead(id))!;
  expect((recovery.conversation?oldHead.continuation?.conversation:oldHead.continuation)?.active_request?.status).toBe("unknown");
  if (timePolicy) expect(oldHead.continuation?.execution_time?.reservations[0]?.retained).toBe(true);
  else expect(oldHead.continuation?.execution_time).toBeUndefined();
  return { ...fixture, turns, oldHead };
}

it.each(["continue","send"] as const)("retries only an explicit %s after a real model unknown and preserves the original time reservation",async trigger=>{
 const {f,service,id,turns,oldHead}=await unknownIntentFixture(true,{dispatch_ms:300000});
 const original=await service.dependencies.entry.initializations.get(id),before=await service.dependencies.entry.sessions.get(id),beforeEvents=await service.dependencies.entry.journal.page(id,{limit:100});
 const restarted=new adapter.CreationTaskSessionService(service.dependencies),operation_id=`task_session_operation_${"c".repeat(26)}`;
 expect(await restarted.canRetryUnknownModel(id)).toBe(true);
 const state=(await f.entry.sessions.get(id))!,metadata=(await f.metadata.get(id))!;
 const execution=vi.spyOn(restarted.dependencies.entry.controller,"continue");
 const invoke=()=>trigger==="continue"?restarted.creationContinue({schema_version:1,task_session_id:id,operation_id,expected_revision:state.revision,document_revision:state.document.revision}):restarted.send({schema_version:1,task_session_id:id,idempotency_key:operation_id,expected_revision:metadata.revision,message:"Continue the same original work"});
 await invoke();await invoke();
 expect(turns).toHaveLength(2);
 const head=(await f.entry.journal.readHead(id))!,events=(await f.entry.journal.page(id,{limit:100})).items;
 if(trigger==="continue")expect(events.find(event=>event.payload.type==="control.notice"&&event.payload.restart_recovery===true)).toBeDefined();
 expect(head.continuation!.continuation_id).toBe(oldHead.continuation!.continuation_id);
 expect(head.continuation!.model_calls).toBe(2);expect(head.continuation!.execution_time!.reservations[0]).toEqual(oldHead.continuation!.execution_time!.reservations[0]);
 expect(head.continuation!.model_call_limit).toBe(oldHead.continuation!.model_call_limit);expect(head.continuation!.tool_call_limit).toBe(oldHead.continuation!.tool_call_limit);
 expect(head.continuation!.execution_time!.policy).toEqual(oldHead.continuation!.execution_time!.policy);expect(head.continuation!.execution_time!.charged_ms).toBeGreaterThanOrEqual(300000);
 expect(oldHead.continuation!.execution_time!.reservations[0]).toMatchObject({reserved_ms:300000,retained:true});
 const contextGrant=execution.mock.calls[0]?.[0].context_retry;
 expect(contextGrant).toBeDefined();expect(events.some(event=>event.event_id===contextGrant!.event_id&&event.payload.type===contextGrant!.type&&"text" in event.payload&&event.payload.text===contextGrant!.text)).toBe(true);
 expect(events.filter(event=>event.payload.type==="model.retry")).toHaveLength(1);
 expect(events.filter(event=>event.payload.type==="model.request")).toHaveLength(2);
 expect(events.filter(event=>event.payload.type==="model.unknown")).toEqual(beforeEvents.items.filter(event=>event.payload.type==="model.unknown"));
 expect(await f.entry.initializations.get(id)).toEqual(original);expect(await f.entry.sessions.get(id)).toEqual(before);expect(f.starts).toEqual([]);
});

it("does not let an old explicit recovery grant consume a later model unknown",async()=>{
 const {f,service,id,turns}=await unknownIntentFixture(true,{dispatch_ms:300000,unknown_calls:2});
 const state=(await f.entry.sessions.get(id))!,operation_id=`task_session_operation_${"c".repeat(26)}`;
 const request={schema_version:1 as const,task_session_id:id,operation_id,expected_revision:state.revision,document_revision:state.document.revision};
 await service.creationContinue(request);expect(turns).toHaveLength(2);
 await service.creationContinue(request);expect(turns).toHaveLength(2);
 await service.creationContinue({...request,operation_id:`task_session_operation_${"d".repeat(26)}`});expect(turns).toHaveLength(3);
 expect((await f.entry.journal.page(id,{limit:100})).items.filter(event=>event.payload.type==="model.retry")).toHaveLength(2);
});

it("keeps startup and repeated reads passive for a recoverable main model unknown",async()=>{
 const {f,service,id,turns}=await unknownIntentFixture();
 const head=await f.entry.journal.readHead(id),metadata=await f.metadata.get(id),state=await f.entry.sessions.get(id);
 const restarted=new adapter.CreationTaskSessionService(service.dependencies);await restarted.initialize();
 expect(await restarted.canRetryUnknownModel(id)).toBe(true);await restarted.get({schema_version:1,task_session_id:id});await restarted.get({schema_version:1,task_session_id:id});
 await expect(restarted.creationContinue({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"s".repeat(26)}`,expected_revision:state!.revision+1,document_revision:state!.document.revision})).rejects.toThrow("task_session_conflict");
 expect(await f.entry.journal.readHead(id)).toEqual(head);expect(await f.metadata.get(id)).toEqual(metadata);expect(await f.entry.sessions.get(id)).toEqual(state);expect(turns).toHaveLength(1);
});

it.each(["document","composition","cancelled","media"] as const)("does not explicitly retry a main model unknown with changed %s authority",async boundary=>{
 const {f,service,id,turns}=await unknownIntentFixture(),entry=service.dependencies.entry;
 let state=(await entry.sessions.get(id))!;
 if(boundary==="document")await entry.sessions.reviseDocument({task_session_id:id,operation_id:"edit_after_unknown",expected_revision:state.revision,document:{...state.document,revision:state.document.revision+1}});
 if(boundary==="cancelled")await entry.controller.cancel({task_session_id:id,operation_id:"cancel_unknown"});
 if(boundary==="composition"){const metadata=(await f.metadata.get(id))!;await f.metadata.save({...metadata,revision:metadata.revision+1,agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}}},metadata.revision);}
 if(boundary==="media"){
  const operation:import("@onepix/application").CreationOperationV1={id:"uncertain_media",stage:state.session.current_stage,document_revision:state.document.revision,input_revision:0,input_digest:"a".repeat(64),capability:"standard",resource_versions:state.document.resource_bindings,estimated_cost:{kind:"unknown"},provider_id:"kernel",status:"unknown",created_at:f.now,updated_at:f.now,dispatched_at:f.now,authorization:{input_revision:0,approved_plan_revision:null,max_calls:3,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},outcome:{status:"unknown"}};
  await entry.sessions.store.save({...state,revision:state.revision+1,operations:[operation]},state.revision);
 }
 state=(await entry.sessions.get(id))!;expect(await service.canRetryUnknownModel(id)).toBe(false);
 expect(await service.unknownModelRecoveryStatus(id)).toEqual(boundary==="document"||boundary==="composition"?{stopped:true}:{});
 const continued=service.creationContinue({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision});
 if(boundary==="composition")await expect(continued).rejects.toThrow("creation_new_intent_required");else await continued;
 expect(turns).toHaveLength(1);expect((await entry.journal.page(id,{limit:100})).items.filter(event=>event.payload.type==="model.retry")).toEqual([]);expect(f.starts).toEqual([]);
});

async function stoppedPlanningFixture(stop: "quota" | "cancelled" | "user_cancelled" | "inflight" | "ambiguous" | "execution_lease_lost", changed=true, notices=true) {
  const fixture = await workingIntentFixture(true);
  const {f, id, service, original} = fixture;
  const entry = service.dependencies.entry, state = (await entry.sessions.get(id))!;
  const run = {continuation_id:"pinned_planner"};
  const append = async (payload:import("@onepix/agent-contracts").CreationJournalEventV2["payload"]) => {
    const head = await entry.journal.readHead(id);
    const sequence = head?.event_count ?? 0;
    const event_id = `planning_event_${sequence}`;
    await entry.journal.append({schema_version:2,task_session_id:id,event_id,sequence,timestamp:f.now,
      document_revision:state.document.revision,stage:state.session.current_stage,payload},head?.revision??null);
    return event_id;
  };
  await append({type:"continuation.start",...run,model_call_limit:4,tool_call_limit:2,
    active_time_policy:{schema_version:1,max_active_ms:60000,max_dispatch_ms:10000}});
  const call = await append({type:"model.request",...run,resource_catalog:catalogFixture(0),resource_context_issues:[],applied_resources:[]});
  await append({type:"execution.time.reserve",...run,kind:"model",call_event_id:call,reserved_ms:10000});
  await append({type:"execution.time.settle",...run,call_event_id:call,elapsed_ms:2345});
  await append({type:"model.failure",...run,request_event_id:call,message:"Model request failed: RATE_LIMITED",
    rate_limit:{schema_version:1,http_status:429,model_id:"old-planner",outcome:"paused",attempt:1,reason:"quota"}});
  await append({type:"continuation.yield",...run,reason:"model_request_failed"});
  if(notices)await append({type:"control.notice",text:"Creation capability unavailable: model_request_failed"});
  if(stop!=="quota") {
    await append({type:"user.message",text:"I changed providers"});
    await append({type:"continuation.resume",...run,reason:"authorized_work_progression"});
    if(stop==="inflight") await append({type:"model.request",...run,resource_catalog:catalogFixture(0),resource_context_issues:[],applied_resources:[]});
    if(stop==="ambiguous") await append({type:"user.message",text:"Another turn arrived while the lease was being lost"});
    if(stop==="execution_lease_lost") await append({type:"continuation.yield",...run,reason:stop,
      interruption:{schema_version:1,reason:stop,request_status:"not_dispatched",model_id:"old-planner",lease_reason:"keepalive",heartbeat_gap_ms:6500}});
    else await append({type:"continuation.cancel",...run,reason:stop==="user_cancelled"?stop:"cancelled"});
    if(notices)await append({type:"control.notice",text:"Continue creation: previous attempt",restart_recovery:true});
  }
  const before = (await entry.journal.readHead(id))!.continuation!;
  const changedModel = vi.fn(async()=>changed);
  service.dependencies.planningModelChanged = changedModel;
  const resume = vi.spyOn(entry.controller,"continue").mockResolvedValue({status:"yielded",reason:"reply"});
  const send = {schema_version:1 as const,task_session_id:id,expected_revision:(await f.metadata.get(id))!.revision,
    idempotency_key:`task_session_operation_${"r".repeat(26)}`,message:"Continue the current work"};
  const play = {schema_version:1 as const,task_session_id:id,expected_revision:state.revision,
    document_revision:state.document.revision,operation_id:`task_session_operation_${"s".repeat(26)}`};
  return {...fixture,entry,before,changedModel,resume,send,play,original};
}

it.each(["quota","cancelled","execution_lease_lost"] as const)("rebinds an explicitly resumed %s planner without resetting work or allowance",async stop=>{
  const {service,id,entry,authored,original,before,changedModel,resume,send,play,f}=await stoppedPlanningFixture(stop);
  if(stop==="quota") await service.send(send);
  else await service.creationContinue(play);
  const current = (await entry.journal.readHead(id))!.continuation!;
  expect(current.continuation_id).not.toBe(before.continuation_id);
  expect(current).toEqual({...before,status:"active",continuation_id:current.continuation_id});
  const successor = (await entry.journal.page(id,{limit:100})).items.find(event =>
    event.payload.type==="continuation.start" && event.payload.continuation_id===current.continuation_id);
  expect(successor?.payload).toMatchObject({
    quota_from_continuation_id:before.continuation_id, active_time_policy:before.execution_time!.policy,
  });
  expect(resume).toHaveBeenCalledWith(expect.objectContaining({continuation_id:current.continuation_id}));
  if(stop!=="cancelled")expect(changedModel).toHaveBeenCalledWith(expect.objectContaining({
    task_session_id:id,continuation_id:before.continuation_id,original_owner_digest:original!.identity_digest,
    model_overrides:{schema_version:2,planning:null},
  }));
  expect((await entry.sessions.get(id))!.document).toEqual(authored);
  expect(f.starts).toEqual([]);
});

it.each(["quota","user_cancelled","inflight","ambiguous","execution_lease_lost"] as const)("does not rotate a %s planner without a safe new selection",async stop=>{
  const unsafe=stop==="user_cancelled"||stop==="inflight"||stop==="ambiguous";
  const {service,id,entry,before,changedModel,play}=await stoppedPlanningFixture(stop,unsafe);
  await service.creationContinue(play);
  expect((await entry.journal.readHead(id))!.continuation).toEqual(before);
  if(unsafe) expect(changedModel).not.toHaveBeenCalled();
  else expect(changedModel).toHaveBeenCalledOnce();
});

it.each(["quota","execution_lease_lost"] as const)("keeps the same planner and allowance after %s even if no notice was written",async stop=>{
  const {service,send,resume,before}=await stoppedPlanningFixture(stop,false,false);
  await service.send(send);
  expect(resume).toHaveBeenCalledWith(expect.objectContaining({continuation_id:before.continuation_id}));
});

it.each(["episode","standalone"] as const)("retries an unsent new %s intent with one grant and the current owner's signal",async scope=>{
  const {service,id,request,f}=await workingIntentFixture();
  const lifetimes = retainFixtureOwnership(service);
  const owner = new AbortController();
  service.dependencies.ownership!.currentSignal = () => owner.signal;
  service.dependencies.ownership!.retain = lifetime => { lifetimes.push(lifetime); };
  if(scope==="episode")vi.spyOn(service as unknown as {seriesIterationFamily():Promise<{id:string}>},"seriesIterationFamily")
    .mockResolvedValue({id:`task_session_${"k".repeat(26)}`});
  const continued = vi.spyOn(service.dependencies.entry.controller,"continue")
    .mockResolvedValueOnce({status:"blocked",reason:"execution_lease_lost",cause:new CreationModelNotDispatchedError()})
    .mockResolvedValue({status:"yielded",reason:"reply"});
  try {
    await service.creationNewIntent(request);
    await Promise.all(lifetimes);
    expect(continued).toHaveBeenCalledTimes(2);
    expect(continued.mock.calls[0]![0].signal).toBe(owner.signal);
    expect(continued.mock.calls[1]![0].continuation_id).toBe(continued.mock.calls[0]![0].continuation_id);
    const events = (await f.entry.journal.page(id,{limit:100})).items;
    expect(events.filter(event=>event.payload.type==="user.message"&&event.event_id===request.operation_id)).toHaveLength(1);
    expect(events.filter(event=>event.payload.type==="control.notice"&&event.payload.text.startsWith("Creation intent grant: "))).toHaveLength(1);
    expect(f.starts).toEqual([]);
  } finally {service.stopAutomaticRecovery();}
});

it("never treats a persisted model request without its actual unknown event as explicit retry authority",async()=>{
 const {f,service,id}=await workingIntentFixture(),entry=service.dependencies.entry,state=(await entry.sessions.get(id))!;
 const append=async(event_id:string,payload:import("@onepix/agent-contracts").CreationJournalEventV2["payload"])=>{const head=await entry.journal.readHead(id);return entry.journal.append({schema_version:2,task_session_id:id,event_id,sequence:head?.event_count??0,timestamp:f.now,document_revision:state.document.revision,stage:state.session.current_stage,payload},head?.revision??null);};
 await append("model_without_response",{type:"continuation.start",continuation_id:"unsettled_read",model_call_limit:8,tool_call_limit:8});
 await append("original_pending_read",{type:"model.request",continuation_id:"unsettled_read",resource_catalog:catalogFixture(0,0),resource_context_issues:[],applied_resources:[]});
 expect(await service.unknownModelRecoveryStatus(id)).toEqual({});
 await service.creationContinue({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision});
 expect((await entry.journal.readHead(id))!.continuation!.active_request!.event_id).toBe("original_pending_read");
 expect((await entry.journal.page(id,{limit:100})).items.filter(event=>event.payload.type==="model.retry")).toEqual([]);expect(f.starts).toEqual([]);
});

it("replays the same explicit grant after interruption following its durable model retry",async()=>{
 const {f,service,id,turns}=await unknownIntentFixture(),state=(await f.entry.sessions.get(id))!;
 const request={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision};
 const interruption=vi.spyOn(service.dependencies.entry.controller,"continue").mockRejectedValueOnce(Error("after_retry_interrupted"));
 await expect(service.creationContinue(request)).rejects.toThrow("after_retry_interrupted");interruption.mockRestore();expect(turns).toHaveLength(1);
 await new adapter.CreationTaskSessionService(service.dependencies).creationContinue(request);
 expect(turns).toHaveLength(2);expect((await f.entry.journal.page(id,{limit:100})).items.filter(event=>event.payload.type==="model.retry")).toHaveLength(1);
});

it.each([false,true])("only retries a queued explicit grant accepted after the real model unknown (after=%s)",async after=>{
 const {f,service,id,turns}=await unknownIntentFixture(true,{dispatch_ms:300000,unknown_calls:2}),entry=service.dependencies.entry,state=(await f.entry.sessions.get(id))!;
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),append=entry.journal.append.bind(entry.journal);
 const blocked=vi.spyOn(entry.journal,"append").mockImplementation(async(event,expected)=>{
  if(event.payload.type!=="model.unknown")return append(event,expected);
  if(after){const result=await append(event,expected);entered.resolve();await release.promise;return result;}
  entered.resolve();await release.promise;return append(event,expected);
 });
 const first=service.creationContinue({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision});
 await entered.promise;expect(await service.canRetryUnknownModel(id)).toBe(false);
 const metadata=(await f.metadata.get(id))!,event_id=`task_session_operation_${"d".repeat(26)}`;
 const sent=Promise.withResolvers<void>(),send=entry.controller.send.bind(entry.controller);
 const observed=vi.spyOn(entry.controller,"send").mockImplementation(async request=>{const result=await send(request);sent.resolve();return result;});
 const second=service.send({schema_version:1,task_session_id:id,idempotency_key:event_id,expected_revision:metadata.revision,message:"Continue after the observed failure"});
 await sent.promise;release.resolve();await Promise.all([first,second]);blocked.mockRestore();observed.mockRestore();
 expect(turns).toHaveLength(after?3:2);expect((await entry.journal.page(id,{limit:100})).items.filter(event=>event.payload.type==="model.retry")).toHaveLength(after?2:1);
});

it.each([false, true])("runs a separately authorized intent after an unknown model reply (cancelled=%s)", async cancelled => {
  const { service, f, id, request, turns, oldHead, authored } = await unknownIntentFixture();
  const entry = service.dependencies.entry;
  if (cancelled) await entry.controller.cancel({ task_session_id: id, operation_id: "user_cancel_old_intent" });
  const result = await service.creationNewIntent(request);
  expect(result.conversation.some(event => event.payload.type === "assistant.reply" && event.payload.message === "New intent replied")).toBe(true);
  expect(turns).toHaveLength(2);
  expect(turns[1]?.messages.some(message => message.text === request.message)).toBe(true);
  expect(result.creation_document).toEqual(authored);
  const events = (await entry.journal.page(id, { limit: 100 })).items;
  expect(events.filter(event => event.payload.type === "model.unknown")).toHaveLength(1);
  expect(events.filter(event => event.payload.type === "model.request")).toHaveLength(2);
  expect((await entry.journal.readHead(id))?.continuation?.continuation_id).not.toBe(oldHead.continuation!.continuation_id);
  await service.creationNewIntent(request);
  expect(turns).toHaveLength(2);
  expect(f.starts).toEqual([]);
});

it("keeps the unknown continuation intact until a new intent activates", async () => {
  const { service, id, request, oldHead, turns } = await unknownIntentFixture();
  const notice = vi.spyOn(service.dependencies.entry.controller, "recordIntent").mockRejectedValueOnce(Error("activation_interrupted"));
  await expect(service.creationNewIntent(request)).rejects.toThrow("activation_interrupted");
  notice.mockRestore();
  expect((await service.dependencies.entry.journal.readHead(id))?.continuation).toEqual(oldHead.continuation);
  expect(turns).toHaveLength(1);
  await service.creationNewIntent(request);
  expect(turns).toHaveLength(2);
});

it("recovers an activated intent after interruption between retiring and replacing its old continuation", async () => {
  const { service, id, request, turns, oldHead } = await unknownIntentFixture();
  const journal = service.dependencies.entry.journal, append = journal.append.bind(journal);
  const interruption = vi.spyOn(journal, "append").mockImplementation(async (event, expected) => {
    if (event.payload.type === "continuation.start") throw Error("successor_commit_interrupted");
    return append(event, expected);
  });
  await expect(service.creationNewIntent(request)).rejects.toThrow("successor_commit_interrupted");
  interruption.mockRestore();
  expect((await journal.readHead(id))?.continuation).toMatchObject({ continuation_id: oldHead.continuation!.continuation_id, status: "cancelled" });
  expect(turns).toHaveLength(1);
  await service.creationNewIntent(request);
  await service.creationNewIntent(request);
  expect(turns).toHaveLength(2);
  expect((await journal.page(id, { limit: 100 })).items.filter(event => event.payload.type === "continuation.start")).toHaveLength(2);
});

it("refuses a stale journal retirement CAS before dispatching the new model", async () => {
  const { service, id, request, turns, oldHead } = await unknownIntentFixture();
  const journal = service.dependencies.entry.journal, append = journal.append.bind(journal);
  let race = true;
  const interception = vi.spyOn(journal, "append").mockImplementation(async (event, expected) => {
    if (race && event.payload.type === "continuation.cancel") {
      race = false;
      await append({ ...event, event_id: "concurrent_host_notice", payload: { type: "control.notice", text: "Concurrent host update" } }, expected);
    }
    return append(event, expected);
  });
  await expect(service.creationNewIntent(request)).rejects.toThrow();
  interception.mockRestore();
  expect((await journal.readHead(id))?.continuation).toEqual(oldHead.continuation);
  expect(turns).toHaveLength(1);
  await service.creationNewIntent(request);
  expect(turns).toHaveLength(2);
});

it.each(["unknown", "cancelled"] as const)("rejects a new intent while a %s media operation still needs reconciliation", async status => {
  const { service, f, id, request, oldHead, turns } = await unknownIntentFixture();
  const state = (await service.dependencies.entry.sessions.get(id))!;
  const operation: import("@onepix/application").CreationOperationV1 = {
    id: "uncertain_media", stage: state.session.current_stage, document_revision: state.document.revision,
    input_revision: 0, input_digest: "a".repeat(64), capability: "standard", resource_versions: state.document.resource_bindings,
    estimated_cost: { kind: "unknown" }, provider_id: "kernel", status, created_at: f.now, updated_at: f.now, dispatched_at: f.now,
    authorization: { input_revision: 0, approved_plan_revision: null, max_calls: 3, max_cost_microunits: 0, cost_policy: { kind: "unknown_allowed" } },
    outcome: { status: "unknown" },
  };
  await service.dependencies.entry.sessions.store.save({ ...state, revision: state.revision + 1, operations: [operation] }, state.revision);
  request.expected_revision++;
  await expect(service.creationNewIntent(request)).rejects.toThrow("task_session_conflict");
  expect((await service.dependencies.entry.journal.readHead(id))?.continuation).toEqual(oldHead.continuation);
  expect(await new FileCreationIntentStore(f.root).get(request.operation_id)).toBeUndefined();
  expect(turns).toHaveLength(1);
});

it("accepts repeated Agent messages after an interrupted task without changing its outstanding media receipt", async () => {
  const {service, f, id, oldHead, turns} = await unknownIntentFixture();
  const entry=service.dependencies.entry;
  const state=(await entry.sessions.get(id))!;
  const operation:import("@onepix/application").CreationOperationV1={
    id:"interrupted_media",stage:state.session.current_stage,document_revision:state.document.revision,input_revision:0,
    input_digest:"a".repeat(64),capability:"standard",resource_versions:[],estimated_cost:{kind:"unknown"},
    provider_id:"desktop_pipeline",provider_receipt:"task_stale_running",status:"unknown",outcome:{status:"unknown",provider_receipt:"task_stale_running"},
    authorization:{input_revision:0,approved_plan_revision:null,max_calls:3,max_cost_microunits:0},created_at:f.now,updated_at:f.now,dispatched_at:f.now,
  };
  expect(await entry.sessions.store.save({...state,revision:state.revision+1,operations:[operation]},state.revision)).toBe(true);
  const native=new AbortController();
  const isTaskActive=vi.fn().mockReturnValue(true);
  const withSession:NonNullable<typeof service.dependencies.ownership>["withSession"]=async(_id,_signal,invoke)=>invoke(native.signal);
  const ownership:NonNullable<typeof service.dependencies.ownership>={
    isTaskActive,currentSignal:()=>undefined,withSession,withSessionControl:withSession,withTaskControl:withSession,
    joinSession:vi.fn(),untilAccepted:operation=>new Promise((resolve,reject)=>{void operation(resolve).catch(reject);}),
  };
  const recoveryChat=vi.fn().mockImplementationOnce(async()=>{throw Error("previous reply timed out");}).mockResolvedValueOnce("The previous video job is unconfirmed. The saved cut is available for review.");
  const restarted=new adapter.CreationTaskSessionService({...service.dependencies,ownership,recoveryChat});
  const get=()=>restarted.get({schema_version:1,task_session_id:id});
  const request={schema_version:1 as const,task_session_id:id,expected_revision:(await get()).revision,
    idempotency_key:`task_session_operation_${"j".repeat(26)}`,message:"Where did it stop?",conversation_only:true as const};
  expect((await get()).creation_conversation_only_available).toBeUndefined();
  await expect(restarted.send(request)).rejects.toThrow("execution_busy");
  expect(recoveryChat).not.toHaveBeenCalled();
  isTaskActive.mockReturnValue(false);
  const batch={schema_version:1 as const,batch_id:"task_stale_running",total:1};
  await restarted.observeBatchActivity({...batch,phase:"running",completed:0,active_index:0,
    items:[{index:0,status:"running",task_id:"task_original_batch_child"}]});
  expect((await get()).creation_conversation_only_available).toBeUndefined();
  await restarted.observeBatchActivity({...batch,phase:"cancelled",completed:1,active_index:null,
    items:[{index:0,status:"cancelled",task_id:"task_original_batch_child",error:{code:"TASK_CANCELLED",message:"Cancelled",retryable:false}}]});
  expect(await get()).toMatchObject({phase:"running",creation_conversation_only_available:true});
  await restarted.send(request);
  await restarted.send(request);
  expect(recoveryChat).toHaveBeenCalledTimes(1);
  const interruptedHead=(await entry.journal.readHead(id))!;
  await entry.journal.append(creationJournalEventSchema.parse({
    schema_version:2,task_session_id:id,event_id:"interrupted_chat_message",sequence:interruptedHead.event_count,timestamp:f.now,
    document_revision:state.document.revision,stage:state.session.current_stage,payload:{type:"recovery.chat.message",text:"Reply lost during shutdown"},
  }),interruptedHead.revision);
  const next={...request,idempotency_key:`task_session_operation_${"k".repeat(26)}`,message:"What can we reuse?"};
  const result=await restarted.send(next);
  expect(result.conversation).toEqual(expect.arrayContaining([
    expect.objectContaining({payload:expect.objectContaining({type:"user.message",message:next.message})}),
    expect.objectContaining({payload:expect.objectContaining({type:"assistant.reply",message:expect.stringContaining("saved cut")})}),
  ]));
  expect(result.creation_planning_ready).toBeNull();
  expect((await entry.journal.readHead(id))?.continuation).toEqual(oldHead.continuation);
  expect(await entry.planningJournalCurrent(id,oldHead.revision)).toBe(true);
  expect(await entry.sessions.get(id)).toEqual({...state,revision:state.revision+1,operations:[operation]});
  const blockedReply=Promise.withResolvers<string>(),started=Promise.withResolvers<void>();
  recoveryChat.mockImplementationOnce(async()=>{started.resolve();return blockedReply.promise;});
  const cancelling=restarted.send({...request,idempotency_key:`task_session_operation_${"l".repeat(26)}`,message:"Another question"});
  await started.promise;
  const stop={schema_version:1 as const,task_session_id:id,expected_revision:result.revision,
    idempotency_key:`task_session_operation_${"l".repeat(26)}`,conversation_only:true as const};
  await expect(restarted.creationContinue({schema_version:1,task_session_id:id,expected_revision:state.revision+1,
    document_revision:state.document.revision,operation_id:`task_session_operation_${"g".repeat(26)}`})).rejects.toThrow("execution_busy");
  await restarted.cancel({...stop,idempotency_key:request.idempotency_key});
  expect((await get()).creation_conversation_only_available).toBeUndefined();
  await restarted.cancel(stop);
  await cancelling;
  blockedReply.resolve("Late reply from stopped chat");
  await restarted.cancel(stop);
  expect((await entry.journal.page(id)).items.some(event=>event.payload.type==="continuation.cancel")).toBe(false);
  expect((await get()).creation_conversation_only_available).toBe(true);
  expect(turns).toHaveLength(1);
  expect(f.starts).toEqual([]);
});

it.each([
  { cancelled: true, savedGrant: false, observed: true, timePolicy: true },
  { cancelled: false, savedGrant: false, observed: true, timePolicy: true },
  { cancelled: false, savedGrant: true, observed: true, timePolicy: true },
  { cancelled: true, savedGrant: false, observed: false, timePolicy: true },
  { cancelled: true, savedGrant: true, observed: false, timePolicy: true },
  { cancelled: true, savedGrant: false, observed: false, timePolicy: false },
  { cancelled: true, savedGrant: true, observed: false, timePolicy: false },
])("refuses new intent activation while the old action needs reconciliation ($cancelled, $savedGrant, $observed, $timePolicy)", async ({cancelled, savedGrant, observed, timePolicy}) => {
  const { service, f, id, request, oldHead, turns, original } = await unknownIntentFixture(timePolicy);
  const entry = service.dependencies.entry, continuation_id = oldHead.continuation!.continuation_id;
  const grants = new FileCreationIntentStore(f.root);
  if (savedGrant) {
    const save = FileCreationIntentStore.prototype.save;
    const interruption = vi.spyOn(FileCreationIntentStore.prototype, "save").mockImplementationOnce(async function(this: FileCreationIntentStore, grant) {
      await save.call(this, grant);
      throw Error("grant_commit_interrupted");
    });
    await expect(service.creationNewIntent(request)).rejects.toThrow("grant_commit_interrupted");
    interruption.mockRestore();
  }
  const state = (await entry.sessions.get(id))!;
  const append = async (event_id: string, payload: import("@onepix/agent-contracts").CreationJournalEventV2["payload"]) => {
    const head = (await entry.journal.readHead(id))!;
    return entry.journal.append({ schema_version: 2, task_session_id: id, event_id, sequence: head.event_count,
      timestamp: state.session.updated_at, stage: state.session.current_stage, document_revision: state.document.revision, payload }, head.revision);
  };
  await append("late_decision", { type: "model.decision", continuation_id, request_event_id: oldHead.continuation!.active_request!.event_id,
    decision: { schema_version: 2, type: "command", assistant_message: "Writing", tool: { id: "workspace.write", version: "1.0.0" }, input: {} } });
  await append("unresolved_action", { type: "action.intent", continuation_id, decision_event_id: "late_decision", operation_id: "local_write" });
  if (timePolicy) await append("action_time", { type: "execution.time.reserve", continuation_id, call_event_id: "unresolved_action", kind: "tool", reserved_ms: 1000 });
  if (observed) await append("uncertain_action", { type: "action.observation", continuation_id, action_event_id: "unresolved_action", operation_id: "local_write", status: "unknown", output: {} });
  if (cancelled) await entry.controller.cancel({ task_session_id: id, operation_id: "cancel_local_write" });
  const before = await entry.journal.readHead(id), metadata = await f.metadata.get(id), grant = await grants.get(request.operation_id);
  await expect(service.creationNewIntent(request)).rejects.toThrow("task_session_conflict");
  expect(await entry.journal.readHead(id)).toEqual(before);
  expect(await f.metadata.get(id)).toEqual(metadata);
  expect(await grants.get(request.operation_id)).toEqual(grant);
  expect(await entry.initializations.get(id)).toEqual(original);
  const {currentCreationIntent} = await import("../../src/utility/task-session/creation-intent.js");
  expect(await currentCreationIntent(entry, id)).toBeUndefined();
  expect(turns).toHaveLength(1);
});

it("projects unresolved prior writes as blocking new selection authorization without replaying them",async()=>{
 const {f,service,id,request,oldHead,turns}=await unknownIntentFixture(false);
 const state=(await f.entry.sessions.get(id))!,metadata=(await f.metadata.get(id))!;
 await f.metadata.save({...metadata,revision:metadata.revision+1,agent_composition:request.agent_composition},metadata.revision);
 await f.entry.journal.append({schema_version:2,task_session_id:id,event_id:"unconfirmed_decision",sequence:oldHead.event_count,timestamp:state.session.updated_at,stage:state.session.current_stage,document_revision:state.document.revision,payload:{type:"model.decision",continuation_id:oldHead.continuation!.continuation_id,request_event_id:oldHead.continuation!.active_request!.event_id,decision:{schema_version:2,type:"command",assistant_message:"Writing",tool:{id:"workspace.write",version:"1.0.0"},input:{}}}},oldHead.revision);
 const decisionHead=(await f.entry.journal.readHead(id))!;
 await f.entry.journal.append({schema_version:2,task_session_id:id,event_id:"pending_write",sequence:decisionHead.event_count,timestamp:state.session.updated_at,stage:state.session.current_stage,document_revision:state.document.revision,payload:{type:"action.intent",continuation_id:oldHead.continuation!.continuation_id,decision_event_id:"unconfirmed_decision",operation_id:"original_write"}},decisionHead.revision);
 const head=await f.entry.journal.readHead(id);
 const result=await service.get({schema_version:1,task_session_id:id});
 expect(result.creation_intent_required).toBe(true);
 expect(result.creation_intent_blocked).toBe("reconciliation_required");
 await expect(service.creationNewIntent({...request,expected_metadata_revision:metadata.revision+1})).rejects.toThrow("task_session_conflict");
 expect(await f.entry.journal.readHead(id)).toEqual(head);expect(turns).toHaveLength(1);
});

it("accepts a compose-only intent in the same session after a timed-out stage without resolving its cloud call",async()=>{
  const {f,service,id,request,authored}=await workingIntentFixture();
  const entry=service.dependencies.entry;
  const {taskAgentFileReferenceSchema,taskRunSchema}=await import("@onepix/domain");
  const {fixture}=await import("./creation-provider-recovery-fixture.js");
  const previous=fixture(true), admission=previous.admission;
  const state=(await entry.sessions.get(id))!;
  const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
  Object.assign(admission,{task_session_id:id,document:authored,source:{kind:"stage",action_event_id:"original_action",
    decision_event_id:"original_decision",continuation_id:"stopped",authorization:{kind:"initialization"}}});
  Object.assign(admission.request,{pipeline_id:"image-to-video"});
  admission.input_digest=hash(admission.request);
  admission.identity_digest=hash(creationAdmissionIdentity(admission));
  const op=previous.state.operations[0]!;
  Object.assign(op,{capability:"image-to-video",status:"unknown",outcome:{status:"unknown",provider_receipt:admission.task_id},
    input_digest:admission.input_digest,admission_digest:admission.identity_digest,document_revision:authored.revision,
    created_at:f.now,updated_at:f.now});
  await entry.sessions.store.save({...state,revision:state.revision+1,operations:[op]},state.revision);
  const clip=taskAgentFileReferenceSchema.parse({schema_version:1,id:"agent_file_"+"c".repeat(32),kind:"video",
    display_name:"take.mp4",scope:{kind:"global"},digest:"1".repeat(64)});
  const task_id="task_"+"m".repeat(26);
  Object.assign(entry.dependencies,{fileReferences:{materialize:async()=>({
    schema_version:1,reference:clip,resource:{schema_version:1,id:"res_"+"a".repeat(26),task_id,digest:clip.digest},
    byte_count:24,media_type:"video/mp4",materialization_digest:"c".repeat(64),
    media:{assessment:"unassessed",artifact:{schema_version:1,id:"art_"+"a".repeat(26),kind:"video",task_id,digest:clip.digest},
      record:{schema_version:1,kind:"video",created_at:f.now,task_id,path:"video.mp4",size:24,sha256:clip.digest}},
  })}});
  vi.spyOn(entry,"originalAdmission").mockResolvedValue(admission);
  f.runs.set(admission.task_id,taskRunSchema.parse({...previous.run,updated_at:f.now,pipeline_id:"image-to-video",
    origin:{...previous.run.origin,task_session_id:id}}));
  const edit={...request,expected_revision:state.revision+1,agent_composition:{...request.agent_composition,file_references:[clip]}};
  await expect(service.creationNewIntent({...edit,expected_revision:state.revision})).rejects.toMatchObject({
    code:"REVISION_CONFLICT",current:{revision:state.revision+1}});
  await expect(service.creationNewIntent({...edit,creation_authorization:{...edit.creation_authorization,
    capabilities:["image-to-video"]}})).rejects.toMatchObject({code:"PROVIDER_RESULT_UNRESOLVED",blocking_task_id:admission.task_id});
  await service.creationNewIntent(edit);
  const grant=await new FileCreationIntentStore(f.root).get(request.operation_id);
  expect(grant?.isolated_cloud_operation).toBe(op.id);
  expect((await entry.sessions.get(id))?.operations[0]).toMatchObject({status:"failed",provider_calls:[{status:"unknown"}]});
  expect((await entry.sessions.get(id))?.document).toEqual(authored);
  expect(f.starts).toEqual([]);
});

it("recovers the original grant after working-work metadata commits before its activation notice", async () => {
  const { f, service, id, authored, original, request } = await workingIntentFixture();
  const interruption = vi.spyOn(service.dependencies.entry.controller, "recordIntent").mockRejectedValueOnce(Error("crash_after_metadata_commit"));
  await expect(service.creationNewIntent(request)).rejects.toThrow("crash_after_metadata_commit");
  interruption.mockRestore();
  expect((await f.metadata.get(id))!.revision).toBe(1);
  const grant = await new FileCreationIntentStore(f.entry.dependencies.root).get(request.operation_id);
  expect((await f.entry.sessions.get(id))!.receipts.some(item => item.operation_id.startsWith("intent_work_"))).toBe(false);
  const result = await f.service().creationNewIntent(request);
  expect(result.creation_document).toEqual(authored);
  await f.service().creationNewIntent(request);
  expect((await f.metadata.get(id))!.revision).toBe(1);
  expect(await new FileCreationIntentStore(f.entry.dependencies.root).get(request.operation_id)).toEqual(grant);
  expect(await f.entry.initializations.get(id)).toEqual(original);
  const events = (await f.entry.journal.page(id)).items;
  expect(events.filter(event => event.payload.type === "user.message")).toHaveLength(1);
  expect(events.filter(event => event.payload.type === "control.notice" && event.payload.text.includes(grant!.identity_digest))).toHaveLength(1);
  await expect(f.service().creationNewIntent({ ...request, message: "Changed payload" })).rejects.toThrow();
});


it("rejects a same-shape foreign metadata CAS without the original grant marker", async () => {
  const { f, service, id, request } = await workingIntentFixture();
  const save = f.metadata.save.bind(f.metadata);
  const interception = vi.spyOn(f.metadata, "save").mockImplementationOnce(async (next, expected) => {
    const { creation_intent_activation: _marker, ...foreign } = next;
    expect(await save(foreign, expected)).toBe(true);
    return false; // Another metadata writer won the original CAS.
  });
  await expect(service.creationNewIntent(request)).rejects.toThrow("task_session_conflict");
  interception.mockRestore();
  expect((await f.metadata.get(id))!.agent_composition).toEqual(request.agent_composition);
  await expect(f.service().creationNewIntent(request)).rejects.toThrow("task_session_conflict");
  const events = (await f.entry.journal.page(id)).items;
  expect(events.filter(event => event.payload.type === "control.notice" && event.payload.text.includes("grant"))).toHaveLength(0);
});

it("does not accept renderer activation proof or reactivate a cancelled original grant", async () => {
  const { f, service, id, request } = await workingIntentFixture();
  await expect(service.creationNewIntent({ ...request,
    creation_intent_activation: { operation_id: request.operation_id, grant_digest: "a".repeat(64) },
  } as typeof request)).rejects.toThrow();
  expect(await new FileCreationIntentStore(f.root).get(request.operation_id)).toBeUndefined();
  await service.creationNewIntent(request);
  const grant = await new FileCreationIntentStore(f.root).get(request.operation_id);
  await service.cancel({ schema_version: 1, task_session_id: id,
    expected_revision: (await f.metadata.get(id))!.revision,
    idempotency_key: `task_session_operation_${"z".repeat(26)}` });
  const state = await f.entry.sessions.get(id), events = await f.entry.journal.page(id);
  await f.service().creationNewIntent(request);
  expect(await f.entry.sessions.get(id)).toEqual(state);
  expect(await f.entry.journal.page(id)).toEqual(events);
  expect(await new FileCreationIntentStore(f.root).get(request.operation_id)).toEqual(grant);
});


it("rejects a foreign revision after the original activation metadata commit", async () => {
  const { f, service, id, request } = await workingIntentFixture();
  const interruption = vi.spyOn(service.dependencies.entry.controller, "recordIntent")
    .mockRejectedValueOnce(Error("crash_after_metadata_commit"));
  await expect(service.creationNewIntent(request)).rejects.toThrow("crash_after_metadata_commit");
  interruption.mockRestore();
  const original = (await f.metadata.get(id))!;
  expect(await f.metadata.save({ ...original, display_title: "Foreign metadata", revision: original.revision + 1 }, original.revision)).toBe(true);
  await expect(f.service().creationNewIntent(request)).rejects.toThrow("task_session_conflict");
  expect((await f.metadata.get(id))!.display_title).toBe("Foreign metadata");
});


it("recovers an unchanged-composition grant without a metadata write or work reopen", async () => {
  const { f, service, id, request, authored } = await workingIntentFixture(true);
  const metadata = await f.metadata.get(id);
  const interruption = vi.spyOn(service.dependencies.entry.controller, "recordIntent")
    .mockRejectedValueOnce(Error("crash_before_activation_notice"));
  await expect(service.creationNewIntent(request)).rejects.toThrow("crash_before_activation_notice");
  interruption.mockRestore();
  const result = await f.service().creationNewIntent(request);
  expect(await f.metadata.get(id)).toEqual(metadata);
  expect(result.creation_document).toEqual(authored);
  expect(f.starts).toEqual([]);
});
it("retains explicit research authority separately from media authorization across service restart", async () => {
  const fixture = await desktopFixture();
  const research_authorization = {
    schema_version: 1 as const,
    allowed_actions: ["browser.open", "browser.read", "browser.find", "browser.follow", "browser.click", "browser.fill", "browser.select", "browser.scroll", "browser.back", "browser.screenshot", "browser.wait", "browser.download", "browser.close"] as import("@onepix/domain").CreationResearchAuthorizationV1["allowed_actions"],
    connectors: [],
    network_policy: "public_only" as const,
    budget: { max_operations: 32, max_network_requests: 128, max_bytes: 16777216, max_time_ms: 300000, cost_policy: { kind: "bounded" as const, max_cost_microunits: 0 } },
  };
  const request = {schema_version:1 as const, task_session_id:`task_session_${"e".repeat(26)}`,idempotency_key:`task_session_operation_${"f".repeat(26)}`,display_title:"Research",output_policy:"global" as const,research_authorization};
  await fixture.service().createAgent(request);
  const original=await fixture.entry.initializations.get(request.task_session_id);
  expect(original).toMatchObject({research_authorization});
  expect(original?.creation_authorization).toBeUndefined();
  await fixture.service().createAgent(request);
  expect(await fixture.entry.initializations.get(request.task_session_id)).toEqual(original);
  await expect(fixture.service().createAgent({...request,research_authorization:{...research_authorization,budget:{...research_authorization.budget,max_operations:64}}})).rejects.toThrow("initialization_identity_conflict");
});
it("gives an old task a current user research grant without filling historical initialization",async()=>{
 const f=await workingIntentFixture();
 const research_authorization:import("@onepix/domain").CreationResearchAuthorizationV1={schema_version:1,allowed_actions:["web.search","browser.open","browser.read"],connectors:["exa"],network_policy:"public_only",budget:{max_operations:16,max_network_requests:64,max_bytes:1048576,max_time_ms:60000,cost_policy:{kind:"unknown_allowed"}}};
 await f.service.creationNewIntent({...f.request,research_authorization});
 expect((await new FileCreationIntentStore(f.f.root).get(f.request.operation_id))?.research_authorization).toEqual(research_authorization);
 expect((await f.f.entry.initializations.get(f.id))?.research_authorization).toBeUndefined();
});
it("publishes original immutable resource intent before demanded readiness and retains it after lost completion",async()=>{
 const f=await desktopFixture(),ref={...sourcePage("Style","style").ref,kind:"style" as const};
 const intent={schema_version:1 as const,choices:[{request:{kind:"exact" as const,ref},observation:{selection:{ref,from:{kind:"exact" as const}},observations:[],automatic_context_suppressed:false}}],rendering_fallback:null};
 let observations=0,preparations=0;let lose=true;
 f.dependencies.resources={observe:async()=>{observations++;return intent;},resolve:async (task:import("@onepix/domain").TaskSessionV1)=>{
  const original=await f.entry.initializations.get(task.task_session_id);
  expect(original?.resource_selection_intent).toEqual(intent);expect(await f.metadata.get(task.task_session_id)).toBeDefined();
  preparations++;if(lose){lose=false;throw Error("original_readiness_reply_lost");}
  return {pages:[],diagnostics:[],stylePins:[ref]};
 }} as any;
 const service=f.service(),request={schema_version:1 as const,task_session_id:`task_session_${"r".repeat(26)}`,idempotency_key:`task_session_operation_${"s".repeat(26)}`,display_title:"Immutable selection",output_policy:"global" as const,initial_message:"Create"};
 await expect(service.createAgent(request)).rejects.toThrow("original_readiness_reply_lost");
 const first=await f.entry.initializations.get(request.task_session_id);
 const head=await f.entry.journal.readHead(request.task_session_id);
 expect((await service.get({schema_version:1,task_session_id:request.task_session_id})).creation_readiness).toMatchObject({status:"resource_preparation_pending"});
 expect(preparations).toBe(1);expect(await f.entry.journal.readHead(request.task_session_id)).toEqual(head);
 await service.createAgent(request);
 expect((await service.get({schema_version:1,task_session_id:request.task_session_id})).creation_readiness).toEqual({schema_version:1,status:"ready",issues:[]});
 expect(await f.entry.initializations.get(request.task_session_id)).toEqual(first);expect(observations).toBe(1);expect(preparations).toBe(2);
 expect((await f.entry.sessions.get(request.task_session_id))?.document.resource_bindings).toEqual([{ref}]);
});

it("keeps resource maintenance sends available after an already prepared style is retired",async()=>{
 const f=await desktopFixture(),ref={...sourcePage("Style","style").ref,kind:"style" as const};
 const intent={schema_version:1 as const,choices:[{request:{kind:"exact" as const,ref},observation:{selection:{ref,from:{kind:"exact" as const}},observations:[],automatic_context_suppressed:false}}],rendering_fallback:null};
 const resolve=vi.fn(async()=>({pages:[],diagnostics:[],stylePins:[ref]}));
 f.dependencies.resources={observe:async()=>intent,resolve} as any;
 const service=f.service(),id=`task_session_${"r".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"s".repeat(26)}`,display_title:"Saved resource preparation",output_policy:"global"});
 const before=(await f.entry.sessions.get(id))!;
 expect(before.receipts.some(receipt=>receipt.operation_id.startsWith("readiness_bind_"))).toBe(true);
 const preparations=resolve.mock.calls.length;
 resolve.mockImplementation(async()=>{throw Error("retired_style_not_preparable");});
 const continuation=vi.spyOn(service.dependencies.entry.controller,"continue").mockResolvedValue({status:"yielded",reason:"reply"});
 await expect(service.send({schema_version:1,task_session_id:id,expected_revision:(await f.metadata.get(id))!.revision,idempotency_key:`task_session_operation_${"t".repeat(26)}`,message:"Save this workflow as project knowledge and skill"})).resolves.toBeDefined();
 expect(continuation).toHaveBeenCalledTimes(1);expect(resolve).toHaveBeenCalledTimes(preparations);
 expect((await f.entry.sessions.get(id))!.document).toEqual(before.document);
 expect((await f.entry.sessions.get(id))!.receipts).toEqual(before.receipts);expect(f.starts).toEqual([]);
});
it.each(["maintenance","creative","selection"] as const)("retains proved style readiness only on unchanged resource maintenance: %s",async mode=>{
 const f=await desktopFixture(),ref={...sourcePage("Retired style","style").ref,kind:"style" as const};
 const selection={schema_version:1 as const,choices:[{request:{kind:"exact" as const,ref},observation:{selection:{ref,from:{kind:"exact" as const}},observations:[],automatic_context_suppressed:false}}],rendering_fallback:null};
 const observe=vi.fn(async()=>selection),resolve=vi.fn(async()=>({pages:[],diagnostics:[],stylePins:[ref]}));f.dependencies.resources={observe,resolve};
 const service=f.service(),id=`task_session_${"r".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"s".repeat(26)}`,display_title:"Retained readiness",output_policy:"global"});
 const original=(await f.entry.sessions.get(id))!,task=(await f.metadata.get(id))!,calls={observe:observe.mock.calls.length,resolve:resolve.mock.calls.length};
 observe.mockRejectedValue(Error("creation_style_exact_source_missing"));resolve.mockRejectedValue(Error("retired_style_not_preparable"));
 const continuation=vi.spyOn(service.dependencies.entry.controller,"continue").mockResolvedValue({status:"yielded",reason:"reply"});
 const request={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"t".repeat(26)}`,expected_revision:original.revision,document_revision:original.document.revision,expected_metadata_revision:task.revision,message:"将本次流程保存到全局知识库和技能库，保持现有作品不变。",agent_composition:currentTaskComposition(task.agent_composition)!,creation_authorization:{schema_version:1 as const,execution_policy:{mode:"interactive" as const},capabilities:["creation.compose" as const],budget:{max_calls:3,cost_policy:{kind:"unknown_allowed" as const}}}};
 if(mode==="creative")request.message="继续生成一个新视频";
 if(mode==="selection")request.agent_composition={...request.agent_composition,source_selections:{...request.agent_composition.source_selections,style:{schema_version:1,preset:{...ref,id:"other-style"}}}};
 if(mode!=="maintenance"){await expect(service.creationNewIntent(request)).rejects.toThrow("creation_style_exact_source_missing");expect((await f.entry.sessions.get(id))!.document).toEqual(original.document);expect(continuation).not.toHaveBeenCalled();return;}
 const result=await service.creationNewIntent(request);
 expect(observe).toHaveBeenCalledTimes(calls.observe);expect(resolve).toHaveBeenCalledTimes(calls.resolve);expect((await f.entry.sessions.get(id))!.document).toEqual(original.document);expect(f.starts).toEqual([]);
 expect(result.creation_readiness?.status).toBe("ready");expect(continuation.mock.calls[0]![0].context_retry).toMatchObject({event_id:request.operation_id,type:"user.message",text:request.message});
 const {authenticateCreationPreparationOwner}=await import("../../src/utility/resources/creation-preparation-owner.js");
 expect((await authenticateCreationPreparationOwner(f.entry,f.metadata,(await f.metadata.get(id))!,new AbortController().signal)).adopted).toBe(true);
 const current=(await f.entry.sessions.get(id))!,grant=(await new FileCreationIntentStore(f.root).get(request.operation_id))!;
 const stateRead=vi.spyOn(f.entry.sessions,"get").mockResolvedValue({...current,receipts:current.receipts.map(receipt=>receipt.operation_id===grant.retained_resource_readiness!.operation_id?{...receipt,command_identity:"f".repeat(64)}:receipt)});
 try{await expect(authenticateCreationPreparationOwner(f.entry,f.metadata,(await f.metadata.get(id))!,new AbortController().signal)).rejects.toThrow("readiness_receipt_mismatch");}finally{stateRead.mockRestore();}
 const latest=(await f.metadata.get(id))!;
 await expect(service.update({schema_version:1,task_session_id:id,expected_revision:latest.revision,idempotency_key:`task_session_operation_${"v".repeat(26)}`,agent_composition:{...request.agent_composition,source_selections:{...request.agent_composition.source_selections,style:{schema_version:1,preset:{...ref,id:"new-style"}}}}})).resolves.toMatchObject({creation_intent_required:true});
});

it("authenticates the actual persisted creator owner before readiness and refuses changed identities",async()=>{
 const {authenticateCreationPreparationOwner}=await import("../../src/utility/resources/creation-preparation-owner.js");
 const f=await desktopFixture();
 const request={schema_version:1 as const,task_session_id:`task_session_${"v".repeat(26)}`,idempotency_key:`task_session_operation_${"u".repeat(26)}`,display_title:"Authentic owner",output_policy:"global" as const,initial_message:"Create"};
 await f.service().createAgent(request);
 const task=(await f.metadata.get(request.task_session_id))!,original=(await f.entry.initializations.get(request.task_session_id))!;
 const admitted=await authenticateCreationPreparationOwner(f.entry,f.metadata,task,new AbortController().signal);
 expect(admitted.owner).toEqual({kind:"initialization",operation_id:original.operation_id,identity_digest:original.identity_digest});
 await admitted.check();
 const get=vi.spyOn(f.entry.initializations,"get").mockResolvedValue({...original,identity_digest:"f".repeat(64)});
 await expect(authenticateCreationPreparationOwner(f.entry,f.metadata,task,new AbortController().signal)).rejects.toThrow("identity");get.mockRestore();
 const getMetadata=vi.spyOn(f.metadata,"get").mockResolvedValue({...task,revision:task.revision+1});
 await expect(admitted.check()).rejects.toThrow("changed");getMetadata.mockRestore();
});

// Mirrors the persisted user task: initialization had automatic neutral Style,
// then the settings surface saved an explicit preset before the follow-up message.
async function editedResourceSelectionFixture(initialStyle:"automatic"|"clear"="automatic") {
 const {authenticateCreationPreparationOwner}=await import("../../src/utility/resources/creation-preparation-owner.js");
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"p".repeat(26)}`;
 const neutral={kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:2,digest:"1b5858514a476c490973a3159a891185dbe3238c880a93671f1ea80cb86136a2"};
 const next={...neutral,id:"onepix.1080x1920.video-default",digest:"8f6dce13f849f46535a1db159fb450840c800c4a64332607820bc3e2be20a248"};
 const observedRoots:(import("@onepix/domain").ResourceRevisionRef|undefined)[]=[];
 f.dependencies.resources={
  observe:async(task,_signal,retained)=>{
   observedRoots.push(retained);
   const selected=currentTaskComposition(task.agent_composition)?.source_selections.style?.preset;
   const root=retained??selected??neutral;
   const defaults=(["style","skill","knowledge"] as const).map(kind=>({request:{kind:"default" as const,resource_kind:kind,purpose:"creation"},observation:{observations:[{slot:{kind,scope:{kind:"global" as const},purpose:"creation"}}],automatic_context_suppressed:false}}));
   const neutralPins=[neutral,{...neutral,id:"onepix-neutral.layout",revision:0,digest:"de178f75daaf6b8601637da8fbf0689b5c027575915ed1af4002217ba32febb8"},{...neutral,id:"onepix-neutral.brand",revision:0,digest:"3f4f664ae1de00532081a742a28eaa267a6c641b64e54685d93c6035dbe0ad0f"}];
   if(!selected&&!retained&&selected!==null)return {schema_version:1,choices:defaults,rendering_fallback:neutral,style_root:neutral,style_pins:neutralPins};
   return {schema_version:1,choices:[{request:{kind:"exact",ref:root},observation:{selection:{ref:root,from:{kind:"exact"}},observations:[],automatic_context_suppressed:false}}],rendering_fallback:null,style_root:root,style_pins:root.id===neutral.id?neutralPins:[root],...(selected===null?{style_selection:{schema_version:1 as const,preset:null}}:{})};
  },
  resolve:async task=>{
   const owner=await authenticateCreationPreparationOwner(f.entry,f.metadata,task,new AbortController().signal);
   await owner.check();
   const root=owner.intent!.style_root!;
   return {pages:[],diagnostics:[],stylePins:owner.intent!.style_pins??[],styleRoot:root,styleSelection:owner.intent!.style_selection??{schema_version:1,preset:{...root,kind:"style"}}};
  },
 };
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"p".repeat(26)}`,display_title:"波西和皮普拍皮球",output_policy:"global",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[],...(initialStyle==="clear"?{style:{schema_version:1 as const,preset:null}}:{})}}});
 const before=(await f.entry.sessions.get(id))!;
 const authored=videoCreationDocumentSchema.parse({...before.document,revision:before.document.revision+1,shots:[{id:"shot-1",duration_frames:48,intent:"波西和皮普拍皮球",candidates:[],locked:{caption:false,duration:false,visual:false}}]});
 await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:"authored_characters",expected_revision:before.revision,document:authored});
 const composition={schema_version:3 as const,source_selections:{knowledge:[],skills:[],style:{schema_version:1 as const,preset:next}}};
 const edited=await service.update({schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"q".repeat(26)}`,agent_composition:composition});
 const original=(await f.entry.initializations.get(id))!;
 return {f,service,id,created,edited,original,composition,next,neutral,observedRoots,authored};
}
it("projects edited resource selections durably while preserving the exact preparation guard",async()=>{
 const {f,id,created,edited,original}=await editedResourceSelectionFixture();
 expect(created.creation_intent_required).toBe(false);
 expect(edited.creation_intent_required).toBe(true);
 const reloaded=await f.service().get({schema_version:1,task_session_id:id});
 expect(reloaded.creation_intent_required).toBe(true);
 const {authenticateCreationPreparationOwner}=await import("../../src/utility/resources/creation-preparation-owner.js");
 await expect(authenticateCreationPreparationOwner(f.entry,f.metadata,(await f.metadata.get(id))!,new AbortController().signal)).rejects.toThrow("creation_resource_preparation_selection_changed");
 expect(await f.entry.initializations.get(id)).toEqual(original);
});
it("reauthorizes a saved preset against the previous authorized composition instead of retaining the old work root",async()=>{
 const {f,service,id,edited,composition,next,original,observedRoots,authored}=await editedResourceSelectionFixture();
 const state=(await f.entry.sessions.get(id))!;
 const operation_id=`task_session_operation_${"r".repeat(26)}`;
 const result=await service.creationNewIntent({schema_version:1,task_session_id:id,operation_id,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:edited.revision,message:"可以不用从官网下载，从搜索引擎或其他图片网站获取波西和皮普的形象，保存为资产，继续以此创作。",agent_composition:composition,creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["creation.compose"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 expect(observedRoots.at(-1)).toBeUndefined();
 expect(result.creation_document!.resource_bindings).toEqual([{ref:next}]);
 expect(result.creation_document!.style_selection?.preset).toEqual(next);
 expect(result.creation_intent_required).toBe(false);
 expect(await f.entry.initializations.get(id)).toEqual(original);
 expect(await f.entry.sessions.store.getDocument(id,authored.revision)).toEqual(authored);
 const grant=(await new FileCreationIntentStore(f.root).get(operation_id))!;
 expect(grant.agent_composition).toEqual(composition);
 expect(grant.resource_selection_intent!.style_root).toEqual(next);
 const {authenticateCreationPreparationOwner}=await import("../../src/utility/resources/creation-preparation-owner.js");
 expect((await authenticateCreationPreparationOwner(f.entry,f.metadata,(await f.metadata.get(id))!,new AbortController().signal)).adopted).toBe(true);
 expect(f.starts).toEqual([]);
});
it.each(["automatic","clear"] as const)("starts a fresh intent with today's %s style after the previous default revision is retired",async mode=>{
 const {f,service,id,edited,neutral,original,authored}=await editedResourceSelectionFixture(mode);
 const state=(await f.entry.sessions.get(id))!;
 const current={...neutral,revision:neutral.revision+1,digest:"f".repeat(64)};
 const observe=vi.fn<NonNullable<NonNullable<typeof f.dependencies.resources>["observe"]>>(async(_task,_signal,retained)=>{
  if(retained)throw Error("creation_style_exact_source_missing");
  return {schema_version:1 as const,choices:[{
   request:{kind:"default" as const,resource_kind:"style" as const,purpose:"creation"},
   observation:{observations:[],automatic_context_suppressed:false},
  }],rendering_fallback:current,style_root:current,style_pins:[current],...(mode==="clear"?{style_selection:{schema_version:1 as const,preset:null}}:{})};
 });
 f.dependencies.resources={...f.dependencies.resources!,observe};
 const operation_id=`task_session_operation_${"u".repeat(26)}`;
 const result=await service.creationNewIntent({
  schema_version:1,task_session_id:id,operation_id,expected_revision:state.revision,
  document_revision:state.document.revision,expected_metadata_revision:edited.revision,message:"开始",
  agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[],...(mode==="clear"?{style:{schema_version:1 as const,preset:null}}:{})}},
  creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["creation.compose"],
   budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}},
 });
 expect(observe).toHaveBeenCalledOnce();
 expect(observe.mock.calls[0]?.[2]).toBeUndefined();
 expect(result.creation_intent_required).toBe(false);
 expect(result.creation_intent_blocked).toBeUndefined();
 expect(result.creation_document?.resource_bindings).toEqual([{ref:current}]);
 expect(result.creation_document?.style_selection?.preset).toEqual(mode==="clear"?null:current);
 expect(await f.entry.initializations.get(id)).toEqual(original);
 expect(await f.entry.sessions.store.getDocument(id,authored.revision)).toEqual(authored);
 expect((await new FileCreationIntentStore(f.root).get(operation_id))?.resource_selection_intent?.style_root).toEqual(current);
 expect(f.starts).toEqual([]);
});
it("refuses ordinary sends and continue before recording work when selections need a new intent",async()=>{
 const {f,service,id,edited}=await editedResourceSelectionFixture();
 const state=(await f.entry.sessions.get(id))!,head=await f.entry.journal.readHead(id);
 await expect(service.send({schema_version:1,task_session_id:id,expected_revision:edited.revision,idempotency_key:`task_session_operation_${"s".repeat(26)}`,message:"继续制作"})).rejects.toThrow("creation_new_intent_required");
 await expect(service.creationContinue({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"t".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision})).rejects.toThrow("creation_new_intent_required");
 expect(await f.entry.journal.readHead(id)).toEqual(head);
 expect((await f.service().get({schema_version:1,task_session_id:id})).creation_intent_required).toBe(true);
});

it("publishes the original new intent before readiness and pins its prepared style without changing the grant",async()=>{
 const {f,service,id,request}=await workingIntentFixture();
 const ref={...sourcePage("Intent Style","style").ref,kind:"style" as const};
 const selected={schema_version:1 as const,choices:[{request:{kind:"exact" as const,ref},observation:{selection:{ref,from:{kind:"exact" as const}},observations:[],automatic_context_suppressed:false}}],rendering_fallback:null};
 const before=(await f.entry.sessions.get(id))!;
 await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:"seed_same_style",expected_revision:before.revision,document:{...before.document,revision:before.document.revision+1,resource_bindings:[{ref}]}});
 const seeded=(await f.entry.sessions.get(id))!;request.expected_revision=seeded.revision;request.document_revision=seeded.document.revision;
 f.dependencies.resources={observe:async()=>selected,resolve:async task=>{
  const grant=await new FileCreationIntentStore(f.root).get(request.operation_id);
  expect(grant?.resource_selection_intent).toEqual(selected);
  const {currentCreationIntent}=await import("../../src/utility/task-session/creation-intent.js");
  expect((await currentCreationIntent(f.entry,id))?.grant.identity_digest).toBe(grant?.identity_digest);
  expect(task.agent_composition).toEqual(request.agent_composition);
  return {pages:[],stylePins:[ref],diagnostics:[]};
 }};
 await service.creationNewIntent(request);
 const grant=await new FileCreationIntentStore(f.root).get(request.operation_id);
 expect((await f.entry.sessions.get(id))!.document.resource_bindings).toContainEqual({ref});
 const {authenticateCreationPreparationOwner}=await import("../../src/utility/resources/creation-preparation-owner.js");
 expect((await authenticateCreationPreparationOwner(f.entry,f.metadata,(await f.metadata.get(id))!,new AbortController().signal)).adopted).toBe(true);
 await f.service().creationNewIntent(request);
 expect(await new FileCreationIntentStore(f.root).get(request.operation_id)).toEqual(grant);
});

// This integration fixture builds the complete packaged knowledge index on disk.
const packagedResourceAccessTestTimeoutMs = 120_000;
it("uses initialized packaged resources through authenticated Access without generating previews",async()=>{
 const {createDesktopCreationResourceAccess}=await import("../../src/utility/resources/creation-access.js");
 const {authenticateCreationPreparationOwner}=await import("../../src/utility/resources/creation-preparation-owner.js");
 const {DesktopSystemStylePreparation}=await import("../../src/utility/resources/system-style-preparation.js");
 const {DesktopSystemKnowledgePreparation}=await import("../../src/utility/resources/system-knowledge-preparation.js");
 const {FsTaskStore,FsTaskWorkspaceStore,FsCheckpointStore,FsArtifactStore,TaskResourceStore,FileSystemStylePreparationStore}=await import("@onepix/persistence");
 const {FfmpegRuntimeResolver}=await import("@onepix/media/node");
 const {renderTextMeasurementsSchema}=await import("@onepix/media");
 const f=await desktopFixture(),tasksRoot=join(f.root,"tasks");
 const signal=new AbortController();const deadline=setTimeout(()=>signal.abort(Error("creator_original_test_deadline")),packagedResourceAccessTestTimeoutMs-5_000);
 let style:InstanceType<typeof DesktopSystemStylePreparation>|undefined,knowledge:InstanceType<typeof DesktopSystemKnowledgePreparation>|undefined;
 let renders=0,previews=0,checks=0;
 const access=createDesktopCreationResourceAccess({root:f.root,resourcesRoot:resolve("resources"),metadata:f.metadata,sessions:f.entry.sessions,now:()=>f.now,preparation:{
  owner:async(task,readSignal)=>{checks++;return authenticateCreationPreparationOwner(f.entry,f.metadata,task,readSignal);},
  verify:async(trigger,context,readSignal,check)=>{if(trigger.ref.kind==="style")await style!.verifyCreator(trigger,context,readSignal,check);else await knowledge!.verifyCreator(trigger,context,readSignal,check);},
  prepare:async(trigger,context,readSignal,check)=>{
    const original=await f.entry.initializations.get(trigger.task_session_id);
    expect(original?.resource_selection_intent).toBeDefined();expect(await f.metadata.get(trigger.task_session_id)).toBeDefined();
    if(trigger.ref.kind==="style")await style!.prepareCreator(trigger,context,readSignal,check);else await knowledge!.prepareCreator(trigger,context,readSignal,check);
  },
 }});
 try{
  const sources=await access.initialize(signal.signal),runtime=await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:resolve(".")});
  const planes=join(f.root,"planes");await mkdir(planes);
  style=new DesktopSystemStylePreparation({root:f.root,tasksRoot,sources,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),projects:{get:async()=>undefined},tasks:new FsTaskStore(tasksRoot),workspaces:new FsTaskWorkspaceStore(tasksRoot),checkpoints:new FsCheckpointStore(tasksRoot),artifacts:new FsArtifactStore(tasksRoot,f.clock),resources:new TaskResourceStore(tasksRoot),runtime,utilityRoot:f.root,clock:f.clock,
   ids:{nextTaskId:()=>`task_${String(++previews).padStart(26,"r")}`,nextRenderRequestId:()=>`render_${String(++renders).padStart(26,"r")}`,nextCorrelationId:()=>`correlation_${String(renders).padStart(26,"r")}`},bridge:{render:async payload=>{
    const fixture=resolve("packages/media/test/fixtures/composition-style"),captures=JSON.parse(await readFile(join(fixture,"representative-captures.json"),"utf8"));
    const capture=captures.captures.find((item:any)=>item.file===`representative-${payload.request.measure_text?.[0]}.png`),png=new Uint8Array(await readFile(join(fixture,capture.file)));
    return {schema_version:1,task_id:payload.request.task_id,correlation_id:payload.request.correlation_id,width:1080,height:1920,has_alpha:true,png:png.buffer,png_sha256:capture.original_capture.host.png_sha256,text_measurements:renderTextMeasurementsSchema.parse(capture.original_capture.text_measurements),diagnostics:[],render_duration_ms:30};
   }}});
  knowledge=new DesktopSystemKnowledgePreparation({root:f.root,sources,clock:f.clock});
  f.dependencies.resources={observe:access.observe,resolve:access.resolve};
  const ref=(await sources.inventory.headers()).find(item=>item.metadata.ref.id==="brief.outcome")!.metadata.ref;
  const request={schema_version:1 as const,task_session_id:`task_session_${"c".repeat(26)}`,idempotency_key:`task_session_operation_${"c".repeat(26)}`,display_title:"Actual Access",output_policy:"global" as const,initial_message:"Create",agent_composition:{schema_version:3 as const,source_selections:{knowledge:[{...ref,kind:"knowledge" as const}],skills:[]}}};
  await f.service().createAgent(request,signal.signal);
  const original=await f.entry.initializations.get(request.task_session_id),state=await f.entry.sessions.get(request.task_session_id);
  expect(original!.document.resource_bindings).toEqual([]);expect(state!.document.resource_bindings[0]!.ref.id).toBe("onepix-neutral");
  expect((await sources.inventory.read(ref))!.state.status.projection.state).toBe("ready");expect(renders).toBe(0);expect(checks).toBeGreaterThan(0);
  const count=renders;
  const {createDesktopStyleResourceOwner}=await import("../../src/utility/resources/host.js"),{unwrapResource}=await import("@onepix/application");
  const defaults=createDesktopStyleResourceOwner({...style.options,resolveStyleExecution:async()=>{throw Error("default_must_not_prepare");}});
  unwrapResource(await defaults.mutate({actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_post_adoption_default",timestamp:f.now},{schema_version:1,action:"set_default",change:{slot:{scope:{kind:"global"},kind:"style",purpose:"creation"},expected_revision:null,target:null},reason:"Close automatic Style context for future work"}));
  const frozen=await access.resolve((await f.metadata.get(request.task_session_id))!,{purpose:"selection",original:state!.session,signal:signal.signal});
  expect(frozen.stylePins).toEqual(state!.document.resource_bindings.flatMap(binding=>[binding.ref,...(binding.dependencies??[])]));expect(renders).toBe(count);
  await f.service().createAgent(request,signal.signal);expect(renders).toBe(count);expect(await f.entry.initializations.get(request.task_session_id)).toEqual(original);
  const {compositionDigest}=await import("../../src/utility/media/creation-composition-authority.js");
  const control=await new FileSystemStylePreparationStore(f.root).get(`resource_operation_${compositionDigest({ref,policy_key:sources.policies.knowledge})}`);
  expect(control).toBeUndefined(); // Package initialization cannot impersonate a creator preparation.
 }finally{clearTimeout(deadline);signal.abort(Error("creator_test_drain"));await style?.close();await knowledge?.close();}
},packagedResourceAccessTestTimeoutMs);

it("projects neutral rendering fallback separately from a present-null automatic Style choice",async()=>{
 const f=await desktopFixture(),ref={...sourcePage("Neutral","style").ref,id:"onepix-neutral",kind:"style" as const};
 const observation={schema_version:1 as const,choices:[{request:{kind:"default" as const,resource_kind:"style" as const,purpose:"creation"},observation:{observations:[],automatic_context_suppressed:true}}],rendering_fallback:ref};
 f.dependencies.resources={observe:async()=>observation,resolve:async()=>({pages:[],stylePins:[ref],diagnostics:[]})};
 const result=await f.service().createAgent({schema_version:1,task_session_id:`task_session_${"n".repeat(26)}`,idempotency_key:`task_session_operation_${"n".repeat(26)}`,display_title:"Neutral fallback",output_policy:"global"});
 expect((result as any).creation_style_provenance).toEqual({ref,source:"product_fallback",automatic_context_suppressed:true});
});


it("recovered known provider refusal clears only its original planning marker and permits an explicit new attempt", async () => {
  const f = await desktopFixture();
  const service = f.service();
  const id = `task_session_${"u".repeat(26)}`;
  const created = await service.createAgent({ schema_version: 1, task_session_id: id,
    idempotency_key: `task_session_operation_${"a".repeat(26)}`, display_title: "Refused film",
    output_policy: "global", initial_message: "Original film" });
  let calls = 0;
  const original = { schema_version: 1 as const, task_session_id: id,
    expected_revision: created.revision, idempotency_key: `task_session_operation_${"b".repeat(26)}` };
  f.planner.plan = async () => { calls++; throw Error("Interrupted after known refusal before marker settlement"); };
  await expect(generateInFixture(service, f.metadata, original)).rejects.toThrow("Interrupted after known refusal");
  const attempt = await f.entry.planning.getAttempt(original.idempotency_key);
  f.planner.recoverGenerate = async (_trigger, _signal, origin) => {
    await origin.check();
    return { agent_session_id: `agt_${"2".repeat(32)}`, status: "failed", failure_code: "agent_unavailable" };
  };
  const recovered = await generateInFixture(f.service(), f.metadata, {
    ...original, expected_revision: (await f.metadata.get(id))!.revision,
  });
  expect(recovered.phase).toBe("conversing");
  expect((await f.metadata.get(id))?.current_planning_operation_id).toBeUndefined();
  expect(await f.entry.planning.getAttempt(original.idempotency_key)).toEqual(attempt);
  expect(calls).toBe(1);
  f.planner.plan = async () => { calls++; return { agent_session_id: `agt_${"3".repeat(32)}`,
    status: "awaiting_approval", plan: summary("3") }; };
  f.planner.get = async () => ({ agent_session_id: `agt_${"3".repeat(32)}`, status: "awaiting_approval", plan: summary("3") });
  expect((await generateInFixture(f.service(), f.metadata, { ...original,
    idempotency_key: `task_session_operation_${"c".repeat(26)}`, expected_revision: recovered.revision,
  })).plan?.bundle_digest).toBe("3".repeat(64));
  expect(calls).toBe(2);
  const latest = (await f.metadata.get(id))!;
  const newer = { ...latest, revision: latest.revision + 1, phase: "planning" as const,
    current_planning_operation_id: `task_session_operation_${"d".repeat(26)}` };
  expect(await f.metadata.save(newer, latest.revision)).toBe(true);
  await generateInFixture(f.service(), f.metadata, { ...original, expected_revision: newer.revision });
  expect(await f.metadata.get(id)).toEqual(newer);
  expect(calls).toBe(2);
});

it.each(["absent","v1"] as const)("preserves original %s local authority through separately authorized new intent",async(kind)=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"b".repeat(26)}`;
 const {CreationController}=await import("@onepix/agent-execution"),originalCreate=CreationController.prototype.create;
 const legacy=kind==="v1"?{schema_version:1 as const,resource_mutations:[],max_tool_calls:3,max_time_ms:10000}:undefined;
 const creation=vi.spyOn(CreationController.prototype,"create").mockImplementation(function(this:InstanceType<typeof CreationController>,input){const {local_tool_policy:_newPolicy,...rest}=input;return originalCreate.call(this,{...rest,...(legacy?{local_tool_policy:legacy}:{})});});
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"b".repeat(26)}`,display_title:"Original authority",output_policy:"global"});creation.mockRestore();
 const original=(await f.entry.initializations.get(id))!,state=(await f.entry.sessions.get(id))!;
 expect(original.local_tool_policy).toEqual(legacy);
 const operation_id=`task_session_operation_${"c".repeat(26)}`;
 await service.creationNewIntent({schema_version:1,task_session_id:id,operation_id,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:0,message:"Update the current work under the separate media grant",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["creation.compose"],budget:{max_calls:3,cost_policy:{kind:"unknown_allowed"}}}});
 expect((await new FileCreationIntentStore(f.root).get(operation_id))!.local_tool_policy).toEqual(legacy);
 expect(await f.entry.initializations.get(id)).toEqual(original);
});


it("publishes the current interactive form after the exact neutral fallback readiness commit",async()=>{
 const f=await desktopFixture(),ref={...sourcePage("Neutral","style").ref,id:"onepix-neutral",kind:"style" as const};
 const observation={schema_version:1 as const,choices:[{request:{kind:"default" as const,resource_kind:"style" as const,purpose:"creation"},observation:{observations:[],automatic_context_suppressed:false}}],rendering_fallback:ref};
 f.dependencies.resources={observe:async()=>observation,resolve:async()=>({pages:[],stylePins:[ref],diagnostics:[]})};
 const request={schema_version:1 as const,task_session_id:`task_session_${"f".repeat(26)}`,idempotency_key:`task_session_operation_${"f".repeat(26)}`,display_title:"新任务",output_policy:"global" as const,
  agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1 as const,execution_policy:{mode:"interactive" as const},capabilities:["standard","asset-based","digital-human","image-to-video","action-transfer","audio-transcription","creation.compose"] as const,budget:{max_calls:8,cost_policy:{kind:"unknown_allowed" as const}}}};
 const result=await f.service().createAgent(taskSessionCreateAgentRequestSchema.parse(request));
 expect(result.creation_readiness).toEqual({schema_version:1,status:"ready",issues:[]});
 expect(result.creation?.current_mode).toBe("interactive");expect(result.creation_document?.resource_bindings).toEqual([{ref}]);expect(f.starts).toEqual([]);
});
it("shows authenticated V1 history read-only without resuming or rewriting its original record",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"h".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"h".repeat(26)}`,display_title:"Archived film",output_policy:"global",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}}});
 const current=(await service.dependencies.entry.sessions.get(id))!;
 const original=JSON.parse(await readFile(new URL("../../../../packages/domain/test/fixtures/creation-v1-original.json",import.meta.url),"utf8"));
 const {writeAgentRecord,readAgentRecord}=await import("../../../../packages/persistence/src/agent-record-file.js");
 const historical={...current,schema_version:1,document:original};
 await writeAgentRecord(f.root,"creation-sessions-v1",id,historical);
 await deleteAgentRecord(f.root,"creation-sessions-v2",id);
 const detail=await service.get({schema_version:1,task_session_id:id});
 expect(detail.creation_history).toMatchObject({status:"read-only",resume_allowed:false,title:original.brief.title});
 expect(detail.creation_document).toBeUndefined();expect(detail.creation).toBeUndefined();
 const fullDetail=vi.spyOn(service,"get").mockRejectedValue(Error("history_sidebar_must_not_use_full_detail"));
 expect((await service.list({schema_version:1,phase:detail.phase})).items.map(row=>row.task_session_id)).toEqual([id]);
 expect(fullDetail).not.toHaveBeenCalled();
 expect(await readAgentRecord(f.root,"creation-sessions-v1",id,v=>v,()=>id)).toEqual(historical);
 await expect(service.dependencies.entry.sessions.get(id)).rejects.toThrow("historical_creation_read_only");
});
it.each([false,true])("opens retired V2 drama through original run history and enforces its original scope (foreign=%s)",async foreign=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"h".repeat(26)}`,task=`task_${"v".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"h".repeat(26)}`,display_title:"Archived drama",output_policy:"global",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["short-drama"],budget:{max_calls:10,cost_policy:{kind:"unknown_allowed"}}}});
 const sealed=await creationArchivedPhaseFixture(service.dependencies.entry.sessions.store,service.dependencies.entry.sessions,id,"2026-11-05T00:00:00.000Z"),current=sealed.active,historical={...sealed.archived,session:{...sealed.archived.session,...(foreign?{scope:"project",project_id:`project_${"p".repeat(26)}`}:{})}};
 const {writeAgentRecord}=await import("../../../../packages/persistence/src/agent-record-file.js");
 await writeAgentRecord(f.root,"creation-sessions-v2",id,historical);
 const path=join(f.root,"creation-sessions-v2",recordFileName(id)),bytes=await readFile(path),media=Buffer.from("original generated drama media"),mediaPath=join(f.root,"original-drama.mp4");await writeFile(mediaPath,media);
 const metadata=(await f.metadata.get(id))!;await f.metadata.save({...metadata,revision:metadata.revision+1,run_task_ids:[task]},metadata.revision);
 f.runs.set(task,{schema_version:1,task_id:task,pipeline_id:"short-drama",pipeline_version:"1.0.0",provider_invocation_scope:"direct",status:"completed",created_at:f.now,updated_at:f.now});
 if(foreign)await expect(service.get({schema_version:1,task_session_id:id})).rejects.toThrow("task_session_original_scope_mismatch");
 else{
  const detail=await service.get({schema_version:1,task_session_id:id});
  expect(detail.creation_history).toMatchObject({status:"read-only",resume_allowed:false,title:"Silent film"});
  expect(detail.creation_document).toBeUndefined();expect(detail.creation).toBeUndefined();expect(detail.creation_resume_available).toBeUndefined();
  expect(detail.runs).toEqual([{task_id:task,ordinal:1,selected:true,status:"completed",artifact_available:true,updated_at:metadata.updated_at}]);
  expect((await service.list({schema_version:1})).items.map(row=>row.task_session_id)).toContain(id);
  await expect(service.dependencies.entry.sessions.get(id)).rejects.toThrow("historical_creation_read_only");
  await expect(service.creationContinue({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"j".repeat(26)}`,expected_revision:current.revision,document_revision:current.document.revision})).rejects.toThrow("historical_creation_read_only");
 }
 expect(await readFile(path)).toEqual(bytes);expect(await readFile(mediaPath)).toEqual(media);expect(f.starts).toEqual([]);
});
it.each([false,true])("binds global asset publication to the original explicit user choice (%s)",async publish_global=>{
 const f=await desktopFixture(),id=`task_session_${"z".repeat(26)}`;await f.service().createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"z".repeat(26)}`,display_title:"Asset authorization",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["asset-preparation"],assets:{publish_global},budget:{max_calls:3,cost_policy:{kind:"unknown_allowed"}}}});
 expect((await f.entry.initializations.get(id))!.local_tool_policy?.asset_access).toEqual({read_global:true,read_projects:[],write_global:false});expect((await f.entry.initializations.get(id))!.local_tool_policy?.asset_publication?.write_global).toBe(publish_global);expect(await f.service().get({schema_version:1,task_session_id:id})).toMatchObject({creation_assets:{publish_global}});expect(f.starts).toEqual([]);
});
it.each([false,true])("retains original initialization while explicitly changing global asset publication on a new intent (%s)",async publish_global=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"n".repeat(26)}`;await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"n".repeat(26)}`,display_title:"Asset intent",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["asset-preparation"],assets:{publish_global:!publish_global},budget:{max_calls:3,cost_policy:{kind:"unknown_allowed"}}}});const original=await f.entry.initializations.get(id),state=(await f.entry.sessions.get(id))!,operation_id=`task_session_operation_${"o".repeat(26)}`;const result=await service.creationNewIntent({schema_version:1,task_session_id:id,operation_id,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:0,message:"Update the selected asset permission",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["asset-preparation"],assets:{publish_global},budget:{max_calls:3,cost_policy:{kind:"unknown_allowed"}}}});expect(await f.entry.initializations.get(id)).toEqual(original);expect(result.creation_assets).toEqual({publish_global});expect((await new FileCreationIntentStore(f.entry.dependencies.root).get(operation_id))!.local_tool_policy?.asset_publication?.write_global).toBe(publish_global);expect(f.starts).toEqual([]);
});


it.each(["working","awaiting_review"] as const)("resumes asset preparation through a new intent from %s without requiring video shots",async phase=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"q".repeat(26)}`;
 const authorization={schema_version:1 as const,execution_policy:{mode:"interactive" as const},capabilities:["asset-preparation" as const],assets:{publish_global:true},budget:{max_calls:3,cost_policy:{kind:"unknown_allowed" as const}}};
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"q".repeat(26)}`,display_title:"Character preparation",output_policy:"global",creation_authorization:authorization});
 const original=await f.entry.initializations.get(id),before=(await f.entry.sessions.get(id))!,content="Retain the original character source notes";
 const document=assetPreparationDocumentSchema.parse({schema_version:2,work_kind:"asset_preparation",id:before.document.id,revision:before.document.revision+1,brief:{title:"Character",objective:"Prepare global character images",language:"en"},artifacts:[{id:"source_notes",revision:0,kind:"text",digest:createHash("sha256").update(content).digest("hex"),dependencies:[],content}],resource_bindings:before.document.resource_bindings,packages:[]});
 await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:"prepare_character_document",expected_revision:before.revision,document});
 let state=(await f.entry.sessions.get(id))!;
 if(phase==="awaiting_review"){await f.entry.sessions.submitReview({task_session_id:id,operation_id:"review_character",expected_revision:state.revision,document_revision:state.document.revision,stage:state.session.current_stage,artifacts:[],summary:"Review the character sources"});state=(await f.entry.sessions.get(id))!;}
 await service.creationNewIntent({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"r".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:(await f.metadata.get(id))!.revision,message:"Continue creating the character images and publish the completed global assets",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:authorization});
 const resumed=(await f.entry.sessions.get(id))!;
 expect(resumed.session.phase).toBe("working");expect(resumed.document.work_kind).toBe("asset_preparation");expect(resumed.document.artifacts).toEqual(document.artifacts);expect(resumed.document).not.toHaveProperty("shots");expect(await f.entry.initializations.get(id)).toEqual(original);expect(f.starts).toEqual([]);
});

it("activates a fresh user grant after unknown compaction retires a nested review conversation", async () => {
 const { f, service, id, request, original } = await workingIntentFixture();
 let state = (await f.entry.sessions.get(id))!;
 await service.creationPolicy({ schema_version: 1, task_session_id: id, operation_id: `task_session_operation_${"p".repeat(26)}`, expected_revision: state.revision, requested_policy: { mode: "interactive" } });
 state = (await f.entry.sessions.get(id))!;
 await f.entry.sessions.submitReview({ task_session_id: id, operation_id: "nested_review", expected_revision: state.revision, document_revision: state.document.revision, stage: state.session.current_stage, artifacts: [], summary: "Inspect the current work" });
 state = (await f.entry.sessions.get(id))!;
 const { creationJournalEventSchema } = await import("@onepix/agent-contracts");
 const append = async (payload: unknown) => {
  const head = await f.entry.journal.readHead(id), sequence = head?.event_count ?? 0;
  const event = creationJournalEventSchema.parse({ schema_version: 2, task_session_id: id, event_id: `nested:${sequence}`, sequence, timestamp: f.now, stage: state.session.current_stage, document_revision: state.document.revision, payload });
  await f.entry.journal.append(event, head?.revision ?? null);
  return event;
 };
 const message = await append({ type: "user.message", text: "Explain the preview" });
 await append({ type: "continuation.start", continuation_id: "old_review", model_call_limit: 10, tool_call_limit: 10 });
 await append({ type: "conversation.start", continuation_id: "old_review", conversation_id: "review_chat", binding: { message_event_id: message.event_id, message_sequence: message.sequence, message_digest: "a".repeat(64), state_revision: state.revision, work_digest: "a".repeat(64), scope_digest: "a".repeat(64), review_digest: "a".repeat(64), policy_digest: "a".repeat(64), model_digest: "a".repeat(64), phase: "awaiting_review" } });
 const compaction = await append({ type: "context.compaction.request", continuation_id: "old_review", conversation_id: "review_chat", through_sequence: message.sequence, history_digest: "b".repeat(64), source_count: 1 });
 await append({ type: "context.compaction.failure", continuation_id: "old_review", conversation_id: "review_chat", request_event_id: compaction.event_id, unknown: true, reason: "request_failed" });
 expect((await service.get({ schema_version: 1, task_session_id: id })).creation!.recoverable_status.code).toBe("model_result_unknown");
 const result = await service.creationNewIntent({ ...request, expected_revision: state.revision, document_revision: state.document.revision, expected_metadata_revision: (await f.metadata.get(id))!.revision });
 expect(result.creation_budget?.max_calls).toBe(3);
 expect(await f.entry.initializations.get(id)).toEqual(original);
 expect((await f.entry.journal.page(id)).items.filter(event => event.payload.type === "context.compaction.request")).toHaveLength(1);
 const grant = (await new FileCreationIntentStore(f.entry.dependencies.root).get(request.operation_id))!;
 expect((await f.entry.journal.page(id)).items.some(event => event.payload.type === "control.notice" && event.payload.text.includes(grant.identity_digest))).toBe(true);
});

it("does not dispatch fresh planning while an original model request is still unknown",async()=>{
 const {f,service,id}=await unknownIntentFixture();
 const before=await f.entry.journal.readHead(id),metadata=(await f.metadata.get(id))!;
 const plan=vi.spyOn(service.dependencies.planner,"plan").mockImplementation(async()=>{throw Error("planning dispatched before reconciliation");});
 await expect(generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:metadata.revision,idempotency_key:`task_session_operation_${"d".repeat(26)}`})).rejects.toThrow("task_session_conflict");
 expect(plan).not.toHaveBeenCalled();expect(await f.entry.journal.readHead(id)).toEqual(before);expect(await f.metadata.get(id)).toEqual(metadata);
});
it("requires current authorized selections before fresh planning changes task state",async()=>{
 const {f,service,id,edited}=await editedResourceSelectionFixture();
 const before=await f.entry.journal.readHead(id),metadata=await f.metadata.get(id);
 const plan=vi.spyOn(service.dependencies.planner,"plan").mockImplementation(async()=>{throw Error("planning dispatched before context authorization");});
 await expect(generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:edited.revision,idempotency_key:`task_session_operation_${"e".repeat(26)}`})).rejects.toThrow("creation_new_intent_required");
 expect(plan).not.toHaveBeenCalled();expect(await f.entry.journal.readHead(id)).toEqual(before);expect(await f.metadata.get(id)).toEqual(metadata);
});
it.each([false,true])("does not dispatch fresh planning during unresolved compaction (unknown=%s)",async unknown=>{
 const {f,service,id}=await workingIntentFixture();const state=(await f.entry.sessions.get(id))!;
 const {creationJournalEventSchema}=await import("@onepix/agent-contracts");
 const append=async(payload:unknown)=>{const head=await f.entry.journal.readHead(id),sequence=head?.event_count??0;const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`planning-compaction:${sequence}`,sequence,timestamp:f.now,stage:state.session.current_stage,document_revision:state.document.revision,payload});await f.entry.journal.append(event,head?.revision??null);return event;};
 const message=await append({type:"user.message",text:"Prepare a short video"});
 await append({type:"continuation.start",continuation_id:"original-compaction",model_call_limit:10,tool_call_limit:10});
 const compaction=await append({type:"context.compaction.request",continuation_id:"original-compaction",through_sequence:message.sequence,history_digest:"a".repeat(64),source_count:1});
 if(unknown)await append({type:"context.compaction.failure",continuation_id:"original-compaction",request_event_id:compaction.event_id,unknown:true,reason:"request_failed"});
 const before=await f.entry.journal.readHead(id),metadata=(await f.metadata.get(id))!;
 const plan=vi.spyOn(service.dependencies.planner,"plan").mockImplementation(async()=>{throw Error("planning dispatched before compaction reconciliation");});
 await expect(generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:metadata.revision,idempotency_key:`task_session_operation_${"j".repeat(26)}`})).rejects.toThrow("task_session_conflict");
 expect(plan).not.toHaveBeenCalled();expect(await f.entry.journal.readHead(id)).toEqual(before);expect(await f.metadata.get(id)).toEqual(metadata);
});

it("projects a session recovery failure without sending it to the Creator or rerunning it on reads",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"p".repeat(26)}`;
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Failed planning",output_policy:"global",initial_message:"Create a film"});
 const error={code:"internal_error" as const,retryable:true,diagnostic:{schema_version:1 as const,stage:"session_recovery" as const,reason:"unexpected_internal_failure" as const}};
 let calls=0;let result:import("../../src/utility/task-session/service.js").TaskSessionPlanningResult|undefined;
 f.planner.plan=async request=>{calls++;const original=request.host_selection.host_request;if(original.kind!=="task_session_generate")throw Error("Missing original generate");result={agent_session_id:`agt_${"1".repeat(32)}`,status:"failed",error,original_generate:original.generate};return result;};
 f.planner.get=async()=>result;
 const original={schema_version:1 as const,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`};
 const failed=await generateInFixture(service,f.metadata,original);
 expect(failed.planning_failure).toEqual({schema_version:1,agent_session_id:`agt_${"1".repeat(32)}`,original_request:original,error});
 expect(failed.conversation.some(event=>event.payload.type==="system.notice"&&event.payload.notice==="planning_failed")).toBe(false);
 expect((await f.service().get({schema_version:1,task_session_id:id})).planning_failure).toEqual(failed.planning_failure);expect(calls).toBe(1);
 let release!:(value:NonNullable<typeof result>)=>void;
 f.planner.plan=async()=>{calls++;return new Promise(resolve=>{release=resolve;});};
 const pending=generateInFixture(service,f.metadata,{...original,expected_revision:failed.revision,idempotency_key:`task_session_operation_${"c".repeat(26)}`});
 while(!release)await new Promise(resolve=>setTimeout(resolve,1));
 expect((await service.get({schema_version:1,task_session_id:id})).planning_failure).toBeUndefined();
 release({agent_session_id:`agt_${"2".repeat(32)}`,status:"awaiting_approval",plan:summary("2")});await pending;expect(calls).toBe(2);
});

it.each(["same work","retained work","new revision","changed policy"] as const)("authorizes one fresh series plan from explicit Continue after a settled validation failure (%s)",async boundary=>{
 const f=await desktopFixture(),service=f.service(),entry=f.entry,id=`task_session_${"j".repeat(26)}`;
 const retained=boundary==="retained work";
 const delivery=retained?{schema_version:1,task_id:`task_${"r".repeat(26)}`,id:`res_${"r".repeat(26)}`,digest:"a".repeat(64)}:undefined;
 if(retained)f.dependencies.series={async authorizeRead(){},async prepare(){throw Error("unexpected preparation");},async verify(){throw Error("unexpected verification");}};
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,
   display_title:"Saved series",output_policy:retained?"project":"global",...(retained?{project_id:`project_${"p".repeat(26)}`}:{}),initial_message:"Continue the two saved episodes"});
 const initial=(await entry.sessions.get(id))!;
 const document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:initial.document.id,revision:initial.document.revision+1,
   brief:{title:"Saved series",objective:"Continue the two saved episodes",language:"en"},artifacts:[],resource_bindings:initial.document.resource_bindings,series:delivery?{delivery}:{}});
 await entry.sessions.reviseDocument({task_session_id:id,operation_id:"saved_series_work",expected_revision:initial.revision,document});
 const append=async(payload:unknown)=>{
   const head=await entry.journal.readHead(id);
   await entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`series_planning_${head?.event_count??0}`,
     sequence:head?.event_count??0,timestamp:f.now,stage:(await entry.sessions.get(id))!.session.current_stage,document_revision:document.revision,payload}),head?.revision??null);
 };
 await append({type:"continuation.start",continuation_id:"prior_series_planning",model_call_limit:4,tool_call_limit:4});
 await append({type:"continuation.yield",continuation_id:"prior_series_planning",reason:"reply"});
 const original={schema_version:1 as const,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`};
 const failed={agent_session_id:`agt_${"1".repeat(32)}`,status:"failed",original_generate:original,error:{
   code:"invalid_model_output" as const,retryable:true,diagnostic:{schema_version:1 as const,stage:"plan_validation" as const,reason:"model_output_schema_mismatch" as const},
 }};
 const ready={agent_session_id:`agt_${"2".repeat(32)}`,status:"awaiting_approval",plan:summary("2")};
 const results=new Map<string,import("../../src/utility/task-session/service.js").TaskSessionPlanningResult>([[failed.agent_session_id,failed],[ready.agent_session_id,ready]]);
 const started=Promise.withResolvers<void>(),settled=Promise.withResolvers<typeof ready>();
 const plan=vi.fn<typeof f.planner.plan>().mockResolvedValueOnce(failed).mockImplementationOnce(async()=>{
   started.resolve();
   return settled.promise;
 });
 f.planner.plan=plan;f.planner.get=async agent=>results.get(agent);
 await generateInFixture(service,f.metadata,original);
 const before=await service.get({schema_version:1,task_session_id:id});
 const state=(await entry.sessions.get(id))!;
 expect(before.creation_planning_retry).toBeUndefined();
 expect(before.planning_failure?.original_request).toEqual(original);
 const continueRequest={schema_version:1 as const,task_session_id:id,expected_revision:state.revision,
   document_revision:document.revision,operation_id:`task_session_operation_${"c".repeat(26)}`};
 const continueAction=vi.spyOn(entry.controller,"continue");
 const continued=await service.creationContinue(continueRequest);
 const retry=continued.creation_planning_retry;
 expect(retry).toMatchObject({request:{task_session_id:id,expected_revision:before.revision}});
 expect(continued.planning_failure).toBeUndefined();
 expect(retry!.request.idempotency_key).not.toBe(original.idempotency_key);
 expect(continueAction).not.toHaveBeenCalled();
 expect((await f.service().get({schema_version:1,task_session_id:id})).creation_planning_retry).toEqual(retry);
 expect((await f.service().creationContinue(continueRequest)).creation_planning_retry).toEqual(retry);
 expect((await f.service().creationContinue({...continueRequest,operation_id:`task_session_operation_${"d".repeat(26)}`})).creation_planning_retry).toEqual(retry);
 if(boundary==="new revision"||boundary==="changed policy"){
   if(boundary==="new revision"){
     const revised=seriesCreationDocumentSchema.parse({...document,revision:document.revision+1,brief:{...document.brief,title:"Changed title"}});
     await entry.sessions.reviseDocument({task_session_id:id,operation_id:"change_series_after_continue",expected_revision:state.revision,document:revised});
   }else{
     await entry.sessions.setPolicy({task_session_id:id,operation_id:"change_policy_after_continue",expected_revision:state.revision,execution_policy:{schema_version:1,mode:"interactive"}});
   }
   await expect(generateInFixture(service,f.metadata,retry!.request)).rejects.toThrow("task_session_conflict");
   expect((await f.service().get({schema_version:1,task_session_id:id})).creation_planning_retry).toBeUndefined();
   expect(plan).toHaveBeenCalledOnce();
   expect(continueAction).not.toHaveBeenCalled();
   return;
 }
 const pending=generateInFixture(service,f.metadata,retry!.request);
 try {
   await Promise.race([started.promise,pending]);
   const planningHead=await entry.journal.readHead(id);
   await service.creationContinue({...continueRequest,operation_id:`task_session_operation_${"e".repeat(26)}`});
   expect(await entry.journal.readHead(id)).toEqual(planningHead);
 } finally {
   settled.resolve(ready);
   await pending;
 }
 expect(plan.mock.calls[0]?.[0].request.constraints.native_work).not.toHaveProperty("retained_retry");
 const retryWork=plan.mock.calls[1]?.[0].request.constraints.native_work;
 if(retained)expect(retryWork).toMatchObject({work_kind:"series",retained_retry:true,series:{delivery}});
 else expect(retryWork).not.toHaveProperty("retained_retry");
 expect((await service.get({schema_version:1,task_session_id:id})).plan).toEqual(ready.plan);
 expect((await service.creationContinue(continueRequest)).creation_planning_retry).toBeUndefined();
 expect(plan).toHaveBeenCalledTimes(2);expect(f.starts).toEqual([]);
 expect((await entry.sessions.get(id))!.document).toEqual(document);
});

it.each(["report","question","restart","retained","preflight","preflight-repair","internal"] as const)("hands a known planning blocker to the creator once for a conversational %s",async answer=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"u".repeat(26)}`,turns:import("@onepix/agent-contracts").CreationTurnV2[]=[];
 const entry=service.dependencies.entry;
 let lastPublished: import("@onepix/contracts").TaskSessionDetailViewV1 | undefined;
 let beforeFeedbackReply: typeof lastPublished;
 service.subscribe(event => { if ("detail" in event) lastPublished = event.detail; });
 const reply=answer==="question"?"你希望配音使用中文还是英文？":answer==="preflight"?"你希望提供这两镜头共用的冬装参考图，还是按现有描述生成？":"已保留角色、冬装、两镜头与五秒时长，当前计划仍未通过校验。";
 const operations=new CreationOperationService({store:entry.sessions.store,clock:f.clock,authorization:{resolve:async()=>undefined},port:{id:"unused",supports_idempotency_lookup:true,submit:async()=>{throw Error("unexpected_media");},lookup:async()=>{throw Error("unexpected_media");}}});
 entry.controller.dependencies.runners={open:async()=>({release(){},runner:new CreationRunner({
  sessions:entry.sessions,journal:entry.journal,operations,clock:f.clock,registry:new AgentCommandRegistry([]),
  authorization:{resolve:async(_state,signal)=>({signal,task:{id:`agtask_${"a".repeat(32)}`,allowed_commands:[],allocated_write_paths:[],depends_on:[],goal:"Create",max_retries:0,max_turns:8,required_artifact_kinds:[],skill:{id:"test.creator",version:"1.0.0"},worker_role:"text"},approval:{approval_id:"grant",approved_commands:[],bundle_digest:"a".repeat(64),budget:{max_cost_microunits:0,max_tool_calls:8,max_time_ms:60000,max_approval_points:0}} as import("@onepix/agent-execution").AgentCommandRunContext["approval"],autonomy:{allow_safe_local_reads:true,allow_safe_local_writes:true,max_parallel_workers:1}})},
  decisions:{capabilities:{structured_json:true,native_tool_calls:false,vision:false},decide:async turn=>{
   turns.push(turn);
   if (turn.planning_feedback) beforeFeedbackReply = lastPublished;
   if(answer==="preflight-repair"&&turn.planning_preflight_feedback){
    const work=requireVideoCreationDocument(turn.document);
    return {schema_version:2,type:"revise_document",assistant_message:"已补齐冬装的共享素材准备",document:videoCreationDocumentSchema.parse({...work,revision:work.revision+1,continuity:{...work.continuity,requirements:work.continuity!.requirements!.map(requirement=>({...requirement,preparation:{pipeline:"short-drama",subject_ids:["winter_wardrobe"]}}))}})};
   }
   return {schema_version:2,type:"reply",assistant_message:turn.planning_feedback||"planning_preflight_feedback" in turn?reply:"准备完成",rolling_summary:"",planning_intent:"ready"};
  }},
  resources:{resolve:async(_state,after)=>({catalog:catalogFixture(after,after),applied_resources:[]})},context:{fits:()=>true},artifacts:{verify:async()=>undefined},generation:{prepare:async()=>{throw Error("unexpected_media");}}
 })})};
 const draft=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Planning feedback",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 const created=await service.send({schema_version:1,task_session_id:id,expected_revision:draft.revision,idempotency_key:`task_session_operation_${"c".repeat(26)}`,message:answer==="question"?"Create a voiced film":answer==="preflight-repair"?"Create a silent five-second portrait film with two shots and generate the same winter costume from the saved description":"Create a silent five-second portrait film with two shots and consistent winter clothing"});
 expect(turns).toHaveLength(1);
 const original={schema_version:1 as const,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`};
 if(answer==="preflight"||answer==="preflight-repair"){
  const prior=(await entry.sessions.get(id))!,work=requireVideoCreationDocument(prior.document);
  const shots=["winter_first","winter_second"].map(shotId=>({id:shotId,duration_frames:75,intent:"Same winter clothing",locked:{caption:true,duration:true,visual:false},candidates:[]}));
  const document=videoCreationDocumentSchema.parse({...work,revision:work.revision+1,shots,brief:{...work.brief,output:{...work.brief.output,duration_frames:150}},continuity:{schema_version:1,visual_pins:[],voice_pins:[],requirements:[{id:"winter_wardrobe",kind:"appearance",shot_ids:shots.map(shot=>shot.id),invariants:"The same winter clothing",visual_inputs:[]}]}});
  expect(await entry.sessions.store.save({...prior,revision:prior.revision+1,document},prior.revision)).toBe(true);
  const plan=vi.fn(async()=>{throw Error("unexpected_plan");});f.planner.plan=plan;
  const blocked=await generateInFixture(service,f.metadata,original);
  const turnCount=answer==="preflight-repair"?3:2;
  expect(turns).toHaveLength(turnCount);
  expect(turns[1]).toMatchObject({document,planning_preflight_feedback:{issues:[{code:"visual_input_required",requirement_id:"winter_wardrobe"}]}});
  if(answer==="preflight-repair"){
   expect(turns[2]?.planning_preflight_feedback).toBeUndefined();
   expect(turns[2]?.document).toMatchObject({shots,continuity:{requirements:[{id:"winter_wardrobe",preparation:{subject_ids:["winter_wardrobe"]}}]}});
   expect(blocked.creation_planning_ready?.user_event_id).toBe(`task_session_operation_${"c".repeat(26)}`);
  }else{
   expect(blocked.conversation.findLast(event=>event.payload.type==="assistant.reply")?.payload).toMatchObject({message:reply,decision:"continue"});
  }
  await generateInFixture(f.service(),f.metadata,original);
  expect(turns).toHaveLength(turnCount);expect(plan).not.toHaveBeenCalled();expect(f.starts).toHaveLength(0);
  return;
 }
 const error=answer==="internal"
  ? {code:"internal_error" as const,retryable:true,diagnostic:{schema_version:1 as const,stage:"context_assembly" as const,reason:"unexpected_internal_failure" as const}}
  : {code:"invalid_model_output" as const,retryable:true,diagnostic:{schema_version:1 as const,stage:"plan_validation" as const,reason:"model_output_schema_mismatch" as const,planning_feedback:{schema_version:1 as const,boundary:"validation" as const,kind:"guard" as const,guard:"candidate_pipeline_mismatch" as const}}};
 const failed={agent_session_id:`agt_${"f".repeat(32)}`,status:"failed",original_generate:original,error};
 const plan=vi.fn(async()=>failed);f.planner.plan=plan;f.planner.get=async()=>failed;
 const before=(await entry.journal.readHead(id))!.continuation!;
 if(answer==="restart"||answer==="retained"){
  const append=entry.journal.append.bind(entry.journal),crash=vi.spyOn(entry.journal,"append").mockImplementation(async(event,revision)=>{
   if(event.payload.type!=="planning.observation")return append(event,revision);
   if(answer==="retained")await append(event,revision);
   throw Error("crash_before_response");
  });
  await expect(generateInFixture(service,f.metadata,original)).rejects.toThrow("crash_before_response");crash.mockRestore();
  await f.service().get({schema_version:1,task_session_id:id});expect(turns).toHaveLength(1);
  f.planner.recoverGenerate=async(_request,_signal,origin)=>{await origin?.check();return failed;};
 }
 const result=await generateInFixture(answer==="restart"||answer==="retained"?new adapter.CreationTaskSessionService(service.dependencies):service,f.metadata,original);
 expect(turns).toHaveLength(2);expect(turns[1]!.planning_feedback).toMatchObject({agent_session_id:failed.agent_session_id,operation_id:original.idempotency_key,diagnostic:failed.error.diagnostic});
 if (answer === "report") {
  expect(beforeFeedbackReply?.phase).toBe("running");
  expect(beforeFeedbackReply?.conversation.at(-1)?.payload).toMatchObject({type:"creation.stage",label:"Creation continued",status:"running"});
 }
 expect(result.conversation.findLast(event=>event.payload.type==="assistant.reply")?.payload).toMatchObject({type:"assistant.reply",message:reply,decision:"continue"});
 expect(result.planning_failure).toBeUndefined();expect(f.starts).toHaveLength(0);
 const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>{events.push(event);});
 expect(events.filter(event=>event.payload.type==="planning.observation")).toHaveLength(1);expect(events.filter(event=>event.payload.type==="user.message")).toHaveLength(1);
 const after=(await entry.journal.readHead(id))!.continuation!;expect(after.continuation_id).toBe(before.continuation_id);expect(after.model_call_limit).toBe(before.model_call_limit);expect(after.model_calls).toBe(before.model_calls+1);
 await f.service().get({schema_version:1,task_session_id:id});await generateInFixture(f.service(),f.metadata,original);
 expect(turns).toHaveLength(2);expect(plan).toHaveBeenCalledOnce();
});

it.each([...(["continue","send","newIntent"] as const).flatMap(trigger=>(["cancelled","unknown","nested","search_unknown"] as const).map(status=>({trigger,status}))),...(["nested_observation_interrupted","nested_cancel_interrupted","nested_search"] as const).map(status=>({trigger:"send" as const,status}))])("reconciles a $status original research action only on explicit $trigger and preserves unknown accounting",async({trigger,status})=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"r".repeat(26)}`;
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Cancelled research",output_policy:"global",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 const state=(await f.entry.sessions.get(id))!,run={continuation_id:"original_browser"};
 const append=async(payload:unknown)=>{const head=await f.entry.journal.readHead(id),sequence=head?.event_count??0;const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`original:${sequence}`,sequence,timestamp:f.now,stage:state.session.current_stage,document_revision:state.document.revision,payload});await f.entry.journal.append(event,head?.revision??null);return event;};
 const {creationJournalEventSchema,reduceCreationJournal}=await import("@onepix/agent-contracts");
 await append({type:"continuation.start",...run,model_call_limit:8,tool_call_limit:8,active_time_policy:{schema_version:1,max_active_ms:60000,max_dispatch_ms:10000}});
 const lane=status.startsWith("nested")?{conversation_id:"nested_download"}:{};
 if(status.startsWith("nested")){
  const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
  await append({type:"continuation.yield",...run,reason:"review"});
  const message=await append({type:"user.message",text:"Download the reference"});
  await append({type:"conversation.start",...run,...lane,binding:{message_event_id:message.event_id,message_sequence:message.sequence,message_digest:hash(message),state_revision:state.revision,work_digest:hash(state.document),scope_digest:hash({scope:"global",project_id:null}),review_digest:hash(null),policy_digest:hash(state.session.execution_policy),model_digest:hash("pinned model"),phase:"working"}});
 }
 const request=await append({type:"model.request",...run,...lane,resource_catalog:catalogFixture(0),applied_resources:[]});
 const search=status==="search_unknown"||status==="nested_search";
 const command={id:search?"web.search" as const:status==="cancelled"?"browser.open" as const:"browser.download" as const,version:"1.0.0" as const};
 const input=search?{schema_version:1,query:"Public source"}:status==="cancelled"?{url:"https://example.org/reference"}:{schema_version:1,observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1},element_id:"element_1"};
 const decision=await append({type:"model.decision",...run,...lane,request_event_id:request.event_id,decision:{schema_version:2,type:"command",assistant_message:"Open",tool:command,input}});
 const action=await append({type:"action.intent",...run,...lane,decision_event_id:decision.event_id,operation_id:"original_browser_operation"});
 await append({type:"execution.time.reserve",...run,...lane,call_event_id:action.event_id,kind:"tool",reserved_ms:10000});
 if(status==="cancelled")await service.cancel({schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
 else await append({type:"action.observation",...run,...lane,action_event_id:action.event_id,operation_id:"original_browser_operation",status:"unknown",output:{reason:"original_research_reply_unavailable"}});
 let known=false;const lookup=vi.fn(async(_request:import("@onepix/contracts").CreatorResearchRequestV1,_signal:AbortSignal)=>known?{status:"failed" as const,output:{reason:search?"research_search_result_unavailable":"research_browser_session_unavailable"}}:{status:"unknown" as const,output:{reason:"original_research_reply_unavailable"}});
 f.dependencies.cancelledResearchLookup=lookup;
 const cancelled=(await f.entry.journal.readHead(id))!;
 await service.get({schema_version:1,task_session_id:id});expect(lookup).not.toHaveBeenCalled();expect(await f.entry.journal.readHead(id)).toEqual(cancelled);
 const continueRequest={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision};
 const invoke=async(operation_id:string)=>{
   if(trigger==="continue")return service.creationContinue({...continueRequest,operation_id});
   const metadata=(await f.metadata.get(id))!;
   if(trigger==="send")return service.send({schema_version:1,task_session_id:id,expected_revision:metadata.revision,idempotency_key:operation_id,message:"Continue the original work"});
   const current=(await f.entry.sessions.get(id))!;
   return service.creationNewIntent({schema_version:1,task_session_id:id,operation_id,expected_revision:current.revision,document_revision:current.document.revision,expected_metadata_revision:metadata.revision,message:"Continue under a fresh explicit intent",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 };
 if(trigger==="newIntent")await expect(invoke(continueRequest.operation_id)).rejects.toThrow("task_session_conflict");
 else await invoke(continueRequest.operation_id);
 expect(lookup).toHaveBeenCalledTimes(1);
 expect(adapter.requiresContinuationReconciliation((await f.entry.journal.readHead(id))?.continuation,(await f.entry.journal.page(id,{limit:100})).items)).toBe(true);
 known=true;
 if(status.endsWith("interrupted")){
  const journal=service.dependencies.entry.journal,original=journal.append.bind(journal),type=status==="nested_observation_interrupted"?"action.observation":"continuation.cancel";
  let interrupted=false;
  const append=vi.spyOn(journal,"append").mockImplementation(async(...args)=>{const result=await original(...args);if(!interrupted&&args[0].payload.type===type){interrupted=true;throw Error("injected_recovery_interruption");}return result;});
  await expect(invoke(`task_session_operation_${"d".repeat(26)}`)).rejects.toThrow("injected_recovery_interruption");
  append.mockRestore();expect(interrupted).toBe(true);
  const partial=(await f.entry.journal.readHead(id))!;
  await service.get({schema_version:1,task_session_id:id});expect(await f.entry.journal.readHead(id)).toEqual(partial);expect(lookup).toHaveBeenCalledTimes(2);
 }
 await invoke(`task_session_operation_${"d".repeat(26)}`);
 expect(lookup).toHaveBeenCalledTimes(2);
 expect(lookup.mock.calls[1]?.[0]).toEqual({schema_version:1,task_session_id:id,action_event_id:action.event_id,command,input});
 const after=(await f.entry.journal.readHead(id))!,events=(await f.entry.journal.page(id,{limit:100})).items;
 let originalHead:import("@onepix/agent-contracts").CreationJournalHeadV2|undefined;
 for(const event of events.filter(event=>event.sequence<cancelled.event_count))originalHead=reduceCreationJournal(originalHead,event);
 expect(originalHead?.continuation).toEqual(cancelled.continuation);
 expect(adapter.requiresContinuationReconciliation(after.continuation,events)).toBe(false);
 expect(events.filter(event=>status==="cancelled"?event.payload.type==="action.reconciliation":event.payload.type==="action.observation"&&event.payload.action_event_id===action.event_id&&event.payload.status==="failed")).toHaveLength(1);
 const recoveredHead=await f.entry.journal.readHead(id);
 await service.get({schema_version:1,task_session_id:id});expect(lookup).toHaveBeenCalledTimes(2);expect(await f.entry.journal.readHead(id)).toEqual(recoveredHead);
 expect(f.starts).toEqual([]);
});

it.each(["ready","failed","cancelled"] as const)("accepts a durable exact Generate claim before its delayed %s planner settles",async terminal=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"g".repeat(26)}`;
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Slow planner",output_policy:"global",initial_message:"Create one short video",creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 const lifetimes=retainFixtureOwnership(service),entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
 let calls=0,recovered=0,cancelled=false,providerSettled=false,current:import("../../src/utility/task-session/service.js").TaskSessionPlanningResult|undefined;
 f.planner.plan=async(submitted,signal)=>{
   calls++;const original=submitted.host_selection.host_request;if(original.kind!=="task_session_generate")throw Error("Missing original Generate");
   current={agent_session_id:`agt_${"1".repeat(32)}`,status:"planning",original_generate:original.generate};
   signal?.addEventListener("abort",()=>{cancelled=true;finish.resolve();},{once:true});entered.resolve();await finish.promise;
   current=cancelled?{...current,status:"cancelled"}:terminal==="ready"?{...current,status:"awaiting_approval",plan:summary("1")}:{...current,status:"failed",error:{code:"provider_error",retryable:true,diagnostic:{schema_version:1,stage:"model_planning",reason:"provider_request_failed"}}};
   providerSettled=true;if(terminal==="cancelled"&&cancelled)throw Error("Original provider aborted during cancellation");return current;
 };
 f.planner.get=async()=>current;
 f.planner.recoverGenerate=async(_request,_signal,origin)=>{recovered++;await origin?.check();return current!;};
 f.planner.cancel=async agent=>{expect(agent).toBe(`agt_${"1".repeat(32)}`);cancelled=true;current={...current!,status:"cancelled"};finish.resolve();await Promise.resolve();return current;};
 const published:import("@onepix/contracts").TaskSessionDetailViewV1[]=[];service.subscribe(event=>{if("detail" in event)published.push(event.detail);});
 const request={schema_version:1 as const,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`};
 const pending=generateInFixture(service,f.metadata,request);
 try{
   await entered.promise;
   const accepted=await expectDurableAcceptance(pending);
   expect(accepted.phase).toBe("planning");expect(accepted.planning_request).toEqual(request);expect(accepted.planning_status).toBe("running");
   expect((await f.entry.planning.getAttempt(request.idempotency_key))!.metadata_revision).toBe(request.expected_revision);
   expect((await f.metadata.get(id))!.current_planning_operation_id).toBe(request.idempotency_key);
   expect((await service.get({schema_version:1,task_session_id:id})).planning_request).toEqual(request);
   const duplicate=await Promise.race([generateInFixture(service,f.metadata,request),new Promise<never>((_,reject)=>setTimeout(()=>reject(Error("exact_claim_recovery_waited_for_provider")),5000))]);
   expect(duplicate.phase).toBe("planning");expect(duplicate.planning_request).toEqual(request);expect(calls).toBe(1);
   if(terminal==="cancelled"){
     await service.cancel({schema_version:1,task_session_id:id,expected_revision:(await f.metadata.get(id))!.revision,idempotency_key:`task_session_operation_${"c".repeat(26)}`});
     expect(providerSettled).toBe(true);
     expect((await f.metadata.get(id))!.agent_session_ids).toContain(`agt_${"1".repeat(32)}`);
   }else finish.resolve();
   await Promise.all(lifetimes);
   const final=await service.get({schema_version:1,task_session_id:id});
   expect(final.planning_request).toBeUndefined();expect(final.phase).not.toBe("planning");
   if(terminal==="ready")expect(final.plan?.bundle_digest).toBe("1".repeat(64));
   if(terminal==="failed"){
     expect(final.planning_failure).toMatchObject({agent_session_id:`agt_${"1".repeat(32)}`,original_request:request});
     expect((await generateInFixture(service,f.metadata,request)).planning_failure).toEqual(final.planning_failure);
   }
   expect(published.some(detail=>detail.phase==="planning"&&detail.planning_request?.idempotency_key===request.idempotency_key)).toBe(true);
   expect(published.at(-1)?.phase).not.toBe("planning");expect(calls).toBe(1);expect(recovered).toBeGreaterThan(0);expect(f.starts).toEqual([]);
 }finally{finish.resolve();await pending;await Promise.allSettled(lifetimes);}
});

it.each(["initial","send","newIntent"] as const)("early-acknowledges pure resource maintenance during plan review (%s)",async command=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"h".repeat(26)}`,message="把这些图片保存为资产";
 const create={schema_version:1 as const,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Resource maintenance",output_policy:"global" as const,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1 as const,execution_policy:{mode:"plan_review" as const},capabilities:["standard" as const],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed" as const}}}};
 if(command!=="initial")await service.createAgent(create);
 const lifetimes=retainFixtureOwnership(service),entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
 vi.spyOn(service.dependencies.entry.controller,"continue").mockImplementation(async()=>{entered.resolve();await finish.promise;return {status:"yielded",reason:"reply"};});
 const metadata=await f.metadata.get(id),state=await f.entry.sessions.get(id);
 const pending=command==="initial"?service.createAgent({...create,initial_message:message}):command==="send"?service.send({schema_version:1,task_session_id:id,expected_revision:metadata!.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`,message}):service.creationNewIntent({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"b".repeat(26)}`,expected_revision:state!.revision,document_revision:state!.document.revision,expected_metadata_revision:metadata!.revision,message,agent_composition:create.agent_composition,creation_authorization:create.creation_authorization});
 try{await entered.promise;const accepted=await expectDurableAcceptance(pending);expect(accepted.conversation.some(event=>event.payload.type==="user.message"&&event.payload.message===message)).toBe(true);expect(f.starts).toEqual([]);}finally{finish.resolve();await pending;await Promise.all(lifetimes);}
});


it("recovers an original ready plan after its post-persist projection failed before binding publication without planning again",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"p".repeat(26)}`;
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Three-shot film",output_policy:"global",initial_message:"Prepare three shots for original approval"});
 const request={schema_version:1 as const,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`};
 const known={agent_session_id:`agt_${"7".repeat(32)}`,status:"awaiting_approval",plan:summary("7")};let calls=0,recovered=0;
 f.planner.plan=async()=>{calls++;throw Error("original result persisted before transition projection failed");};
 await expect(generateInFixture(service,f.metadata,request)).rejects.toThrow("transition projection failed");
 const attempt=await f.entry.planning.getAttempt(request.idempotency_key),before=await f.entry.sessions.get(id);
 expect(await f.entry.planning.getResult(request.idempotency_key)).toBeUndefined();
 const orphanMetadata=await f.metadata.get(id);
 const orphan=await service.get({schema_version:1,task_session_id:id});expect(orphan.planning_request).toEqual(request);expect(orphan.planning_status).toBe("recovery_required");expect(await f.metadata.get(id)).toEqual(orphanMetadata);
 f.planner.get=async()=>known;
 f.planner.recoverGenerate=async(trigger,_signal,origin)=>{expect(trigger.idempotency_key).toBe(request.idempotency_key);expect(trigger.expected_revision).toBe(request.expected_revision);await origin.check();recovered++;return known;};
 const recoveredService=f.service(),result=await generateInFixture(recoveredService,f.metadata,request);
 expect(result.phase).toBe("awaiting_approval");expect(result.plan?.bundle_digest).toBe(known.plan.bundle_digest);expect(result.planning_request).toBeUndefined();expect(result.planning_status).toBeUndefined();
 const binding=await f.entry.planning.getResult(request.idempotency_key);
 expect(binding).toMatchObject({attempt,agent_session_id:known.agent_session_id,bundle_digest:known.plan.bundle_digest,context_digest:known.plan.context_digest,plan_id:known.plan.plan_id});
 expect((await generateInFixture(f.service(),f.metadata,request)).plan).toEqual(result.plan);expect(await f.entry.planning.getResult(request.idempotency_key)).toEqual(binding);
 expect(await f.entry.sessions.get(id)).toEqual(before);expect(await f.entry.planning.getAttempt(request.idempotency_key)).toEqual(attempt);expect(f.starts).toEqual([]);expect(calls).toBe(1);expect(recovered).toBe(2);
});


it.each([false,true])("projects original unknown-model retry proof independently of output destination (project=%s)",async project=>{
 const {f,service,id,turns}=await unknownIntentFixture(true,{dispatch_ms:300000,unknown_calls:2,project});
 const entry=service.dependencies.entry,before=await f.metadata.get(id),head=await entry.journal.readHead(id),restarted=new adapter.CreationTaskSessionService(service.dependencies);
 const eligible=await restarted.get({schema_version:1,task_session_id:id});expect(eligible.creation_model_retry_available).toBe(true);expect(eligible.creation_model_unknown_stopped).toBe(true);
 expect(await f.metadata.get(id)).toEqual(before);expect(await entry.journal.readHead(id)).toEqual(head);
 const details:import("@onepix/contracts").TaskSessionDetailViewV1[]=[];restarted.subscribe(event=>{if("detail" in event)details.push(event.detail);});
 const state=(await entry.sessions.get(id))!;
 await restarted.creationContinue({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision});
 expect(turns).toHaveLength(2);expect(details.some(detail=>detail.phase==="running"&&detail.creation_model_retry_available===undefined&&detail.creation_model_unknown_stopped===undefined)).toBe(true);expect(details.at(-1)?.creation_model_retry_available).toBe(true);expect(details.at(-1)?.creation_model_unknown_stopped).toBe(true);expect(f.starts).toEqual([]);
});

it("keeps confirmed paused recovery passive on reads and resumes only its original run on explicit Continue",async()=>{
 const f=await desktopFixture(),service=f.service(),entry=service.dependencies.entry,id=`task_session_${"v".repeat(26)}`,task=`task_${"w".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Confirmed original",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 const metadata=(await f.metadata.get(id))!;await f.metadata.save({...metadata,revision:metadata.revision+1,run_task_ids:[task]},metadata.revision);
 const proof=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-confirmed-resume.js");let paused=true;
 const read=vi.spyOn(proof,"confirmedCreationResume").mockImplementation(async(_entry,session)=>session===id&&paused?task:undefined);
 const resume=vi.spyOn(entry,"resume").mockImplementation(async original=>{expect(original).toBe(task);paused=false;await service.observeRunOutcome(task,"completed");});
 const model=vi.spyOn(entry.controller,"continue").mockImplementation(async()=>{throw Error("No model is needed to resume the confirmed original");});
 try{
  const before=await entry.journal.readHead(id),detail=await service.get({schema_version:1,task_session_id:id});
  expect(detail.creation_resume_available).toBe(true);expect(resume).not.toHaveBeenCalled();expect(model).not.toHaveBeenCalled();expect(await entry.journal.readHead(id)).toEqual(before);
  const current=(await entry.sessions.get(id))!;
  let finished=false;
  const continuing=service.creationContinue({schema_version:1,task_session_id:id,operation_id:`task_session_operation_${"b".repeat(26)}`,expected_revision:current.revision,document_revision:current.document.revision}).then(()=>{finished=true;});
  await vi.waitFor(()=>expect(finished,"The original kernel terminal observer must not wait on its own resume queue").toBe(true),{timeout:5000});
  await continuing;
  expect(resume).toHaveBeenCalledExactlyOnceWith(task,id);expect(model).not.toHaveBeenCalled();expect(f.starts).toEqual([]);
  expect((await service.get({schema_version:1,task_session_id:id})).creation_resume_available).toBeUndefined();
 }finally{read.mockRestore();resume.mockRestore();model.mockRestore();}
});

it.each(["send","continue","new-intent"] as const)("reconciles an original phase rejection before adding the next explicit %s grant while reads stay passive",async command=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"y".repeat(26)}`,operation=`task_session_operation_${"z".repeat(26)}`;
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"y".repeat(26)}`,display_title:"Explicit feedback recovery",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["creation.compose"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 let reconciled=0;
 f.dependencies.phaseFeedbackReconcile=async actual=>{
  expect(actual).toBe(id);reconciled++;
  const events=(await service.dependencies.entry.journal.page(id,{limit:100})).items;
  expect(events.some(event=>event.event_id===operation||event.payload.type==="control.notice"&&event.payload.text.startsWith("Continue creation:"))).toBe(false);
  expect(await new FileCreationIntentStore(f.root).get(operation)).toBeUndefined();
  return false;
 };
 await service.get({schema_version:1,task_session_id:id});expect(reconciled).toBe(0);
 vi.spyOn(service.dependencies.entry.controller,"continue").mockResolvedValue({status:"yielded",reason:"reply"});
 const state=(await service.dependencies.entry.sessions.get(id))!;
 if(command==="send")await service.send({schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:operation,message:"Preserve preview pins and refine final motion"});
 else if(command==="continue")await service.creationContinue({schema_version:1,task_session_id:id,operation_id:operation,expected_revision:state.revision,document_revision:state.document.revision});
 else await service.creationNewIntent({schema_version:1,task_session_id:id,operation_id:operation,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:created.revision,message:"Preserve preview pins and refine final motion",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["creation.compose"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 expect(reconciled).toBe(1);expect(f.starts).toEqual([]);
});

it.each(["failed","cancelled","interrupted"] as const)("publishes a new pipeline started view when retired quality belongs to an exact %s producer",async status=>{
 const f=await desktopFixture(),oldTask="task_retired_quality_original",newTask="task_started_after_retired_quality";
 f.dependencies.kernel.startWithAcceptance=(id,request,options)=>{f.starts.push(id);f.runs.set(id,{schema_version:1,task_id:id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",created_at:f.now,updated_at:f.now,provider_invocation_scope:"direct",origin:options!.origin!});return{accepted:Promise.resolve(),completion:Promise.resolve()};};
 const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Fresh actual video"}};await f.entry.start(oldTask,request);const admission=(await f.entry.originalAdmission(oldTask))!;
 let state=(await f.entry.sessions.get(admission.task_session_id))!;state.operations[0]!.status="failed";state.operations[0]!.outcome={status:"failed",provider_receipt:oldTask,error:{code:"WORKFLOW_FAILED",retryable:false}};state.revision++;await f.entry.sessions.store.save(state,state.revision-1);f.runs.set(oldTask,{...f.runs.get(oldTask)!,status,error:{code:"WORKFLOW_FAILED",message:"Original producer stopped",retryable:false}});
 await f.entry.start(newTask,request,admission.task_session_id);state=(await f.entry.sessions.get(admission.task_session_id))!;expect(state.production_phase).toBeUndefined();
 const output=artifactRefSchema.parse({schema_version:1,task_id:oldTask,id:`art_${"a".repeat(26)}`,kind:"video",digest:"a".repeat(64)}),publication={report_id:"retired_original_quality",report_digest:"b".repeat(64),document_revision:admission.document.revision,output};state.current_quality=publication;state.quality_reports=[publication];state.revision++;expect(await f.entry.sessions.store.save(state,state.revision-1)).toBe(true);
 const before=await f.entry.sessions.get(admission.task_session_id),quality=vi.fn(async()=>{throw Error("original_retired_quality_is_not_live");}),assessment=vi.fn(async()=>{throw Error("original_retired_assessment_is_not_live");});f.dependencies.quality={current:quality,completed:async()=>{throw Error("No completion allowed");}};f.dependencies.assessments={current:assessment,record:async()=>{throw Error("No assessment write allowed");}};
 const service=f.service(),published:unknown[]=[];service.subscribe(event=>published.push(event));
 const {PipelineRunner}=await import("@onepix/pipelines"),{pipelineStages}=await import("@onepix/domain"),{z}=await import("zod");let stages=0;
 const runner=new PipelineRunner({clock:{now:()=>new Date(f.now)},checkpointStore:{load:async()=>undefined,save:async()=>{},remove:async()=>{}},requestHasher:{hash:async()=>"a".repeat(64)},sleeper:{sleep:async()=>{}},traceSink:{emit:async()=>{}},pipelineEventSink:{emit:async event=>{if(event.type==="pipeline.started")await service.observeRunState(newTask);}}});
 await runner.run({taskId:newTask,signal:new AbortController().signal,services:{},input:{topic:"Fresh actual video"},definition:{id:"standard",version:"1.0.0",inputSchema:z.object({topic:z.string()}),contextSchema:z.object({ready:z.literal(true)}),outputSchema:z.object({ready:z.literal(true)}),createContext:async()=>({ready:true as const}),buildResult:async()=>({ready:true as const}),steps:pipelineStages.map(id=>({id,version:"1.0.0",retryPolicy:{decide:()=>({retry:false})},execute:async context=>{if(id==="setup_environment")stages++;return context;}}))}});
 expect(stages).toBe(1);
 expect(published).toHaveLength(1);expect(published[0]).toMatchObject({detail:{phase:"running",runs:[{task_id:oldTask,status:status==="interrupted"?"failed":status},{task_id:newTask,status:"running"}]}});expect(published[0]).not.toHaveProperty("detail.creation.quality_report");expect(published[0]).not.toHaveProperty("detail.creation_assessment");expect(quality).not.toHaveBeenCalled();expect(assessment).not.toHaveBeenCalled();expect(await f.entry.sessions.get(admission.task_session_id)).toEqual(before);expect(f.starts).toEqual([oldTask,newTask]);
 if(status==="failed"){
  const oldRun=f.runs.get(oldTask)!;
  f.runs.set(oldTask,{...oldRun,status:"running"});await expect(service.observeRunState(newTask)).rejects.toThrow("original_retired_quality_is_not_live");expect(quality).toHaveBeenCalledTimes(1);
  f.runs.delete(oldTask);await expect(service.observeRunState(newTask)).rejects.toThrow("original_retired_quality_is_not_live");expect(quality).toHaveBeenCalledTimes(2);f.runs.set(oldTask,oldRun);
  const observedEntry=service.dependencies.entry,original=observedEntry.originalAdmission.bind(observedEntry);let defect="";
  const read=vi.spyOn(observedEntry,"originalAdmission").mockImplementation(async task=>{const value=await original(task);if(task!==oldTask||!value)return value;return {...value,...(defect==="scope"?{scope:"project",project_id:`project_${"z".repeat(26)}`}:{document:{...value.document,id:"foreign_work"}})} as never;});
  for(defect of ["scope","work"]){quality.mockClear();await expect(service.observeRunState(newTask)).rejects.toThrow("creation_quality_original_owner_mismatch");expect(quality).not.toHaveBeenCalled();}read.mockRestore();
  f.runs.set(oldTask,{...oldRun,origin:{kind:"creation",operation_id:"foreign_operation",task_session_id:admission.task_session_id}});quality.mockClear();await expect(service.observeRunState(newTask)).rejects.toThrow();expect(quality).not.toHaveBeenCalled();
 }
});

it("starts one quota-inheriting model successor for an exact explicit failed Continue and never resumes native work",async()=>{
 const f=await desktopFixture(),service=f.service(),entry=service.dependencies.entry,id=`task_session_${"u".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"i".repeat(26)}`,display_title:"Explicit failure continuation",output_policy:"global",creation_authorization:{schema_version:1,execution_policy:{mode:"interactive"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 const state=(await entry.sessions.get(id))!,{creationJournalEventSchema}=await import("@onepix/agent-contracts"),{catalogFixture}=await import("../../../../packages/agent-contracts/test/creation-catalog-fixture.js");
 const append=async(payload:import("@onepix/agent-contracts").CreationJournalEventV2["payload"])=>{const head=await entry.journal.readHead(id);return entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`routing_${head?.event_count??0}`,sequence:head?.event_count??0,timestamp:f.now,document_revision:state.document.revision,stage:state.session.current_stage,payload}),head?.revision??null);};
 await append({type:"continuation.start",continuation_id:"closed_original",model_call_limit:3,tool_call_limit:2,active_time_policy:{schema_version:1,max_active_ms:20000,max_dispatch_ms:1000}});
 const original=await append({type:"model.request",continuation_id:"closed_original",resource_catalog:catalogFixture(0),resource_context_issues:[],applied_resources:[]});
 await append({type:"execution.time.reserve",continuation_id:"closed_original",call_event_id:original.event.event_id,kind:"model",reserved_ms:1000});
 await append({type:"execution.time.settle",continuation_id:"closed_original",call_event_id:original.event.event_id,elapsed_ms:400});
 await append({type:"model.failure",continuation_id:"closed_original",request_event_id:original.event.event_id,message:"Known local failure"});await append({type:"continuation.finish",continuation_id:"closed_original",reason:"failed"});
 const failed=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-failed-continue.js"),proof=vi.spyOn(failed,"failedCreationContinue").mockImplementation(async()=>{const head=await entry.journal.readHead(id);return head?.continuation?.status==="finished"?{state:(await entry.sessions.get(id))!,head,cursor:head.continuation,admission:{} as never}:undefined;});
 let models=0;const resume=vi.spyOn(entry,"resume").mockImplementation(async()=>{throw Error("Never reexecute native failure");});
 const run=vi.spyOn(entry.controller,"continue").mockImplementation(async input=>{expect(input.continuation_id).not.toBe("closed_original");expect(input.model_call_limit).toBe(3);const head=await entry.journal.readHead(id);if(!head?.continuation?.active_request){models++;const request=await append({type:"model.request",continuation_id:input.continuation_id,resource_catalog:catalogFixture(0),resource_context_issues:[],applied_resources:[]});await append({type:"model.unknown",continuation_id:input.continuation_id,request_event_id:request.event.event_id,message:"Original request unknown"});}return{status:"unknown",reason:"original_model_request_unknown"};});
 try{
  const request={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"j".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision};
  await service.creationContinue(request);await service.creationContinue(request);
  const head=(await entry.journal.readHead(id))!;expect(head.continuation).toMatchObject({model_calls:2,tool_calls:0,model_call_limit:3,tool_call_limit:2,execution_time:{charged_ms:400}});expect(models).toBe(1);expect(resume).not.toHaveBeenCalled();expect(f.starts).toEqual([]);
  const events=(await entry.journal.page(id,{limit:100})).items;expect(events.filter(event=>event.payload.type==="continuation.start")).toHaveLength(2);expect(events.some(event=>event.payload.type==="model.retry")).toBe(false);
 }finally{proof.mockRestore();run.mockRestore();resume.mockRestore();}
});


it.each(["absent","admitted","workspace","run","metadata","operation","dispatch","later-user"] as const)("projects and explicitly closes only a cancelled unadmitted pipeline action (%s)",async defect=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"u".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Cancelled pipeline",output_policy:"global",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 const entry=service.dependencies.entry,state=(await entry.sessions.get(id))!,initial=(await entry.initializations.get(id))!;
 const {creationJournalEventSchema,reduceCreationJournal}=await import("@onepix/agent-contracts"),{FileWorkspaceOwnerStore}=await import("@onepix/persistence");
 const owner=vi.spyOn(FileWorkspaceOwnerStore.prototype,"get").mockResolvedValue({session_id:id,original_sha256:initial.identity_digest,source:"initialization",source_operation_id:initial.operation_id,scope:{kind:"global"},revoked:false} as never);
 const run={continuation_id:"cancelled_pipeline"},append=async(payload:unknown)=>{const head=await entry.journal.readHead(id),sequence=head?.event_count??0;const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`pipeline:${sequence}`,sequence,timestamp:f.now,stage:state.session.current_stage,document_revision:state.document.revision,payload});await entry.journal.append(event,head?.revision??null);return event;};
 await append({type:"continuation.start",...run,model_call_limit:8,tool_call_limit:8,active_time_policy:{schema_version:1,max_active_ms:null,max_dispatch_ms:10000}});
 const request=await append({type:"model.request",...run,resource_catalog:catalogFixture(0),applied_resources:[]});
 const decision=await append({type:"model.decision",...run,request_event_id:request.event_id,decision:{schema_version:2,type:"command",assistant_message:"Execute",tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input:{text:"Original"}}}});
 const action=await append({type:"action.intent",...run,decision_event_id:decision.event_id,operation_id:"never_admitted"});
 if(defect==="dispatch")await append({type:"execution.time.reserve",...run,call_event_id:action.event_id,kind:"tool",reserved_ms:10000});
 const metadata=(await f.metadata.get(id))!;await service.cancel({schema_version:1,task_session_id:id,expected_revision:metadata.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
 if(defect==="later-user")await append({type:"user.message",text:"An intervening grant"});
 const cancelled=(await entry.journal.readHead(id))!,beforeState=await entry.sessions.get(id);
 const workspaces=vi.spyOn(f.dependencies.workspaces,"load").mockResolvedValue(defect==="workspace"?{task_id:"foreign"} as never:undefined);
 const admission=vi.spyOn(entry.admissions,"get").mockImplementation(async op=>op==="never_admitted"&&defect==="admitted"?{} as never:undefined);
 const taskRun=vi.spyOn(f.dependencies.tasks,"loadRun").mockResolvedValue(defect==="run"?{} as never:undefined);
 const taskMetadata=vi.spyOn(f.dependencies.tasks,"loadMetadata").mockResolvedValue(defect==="metadata"?{} as never:undefined);
 if(defect==="operation")vi.spyOn(entry.sessions,"get").mockImplementation(async()=>({...state,operations:[{id:"never_admitted",stage:state.session.current_stage,document_revision:state.document.revision,input_revision:0,input_digest:"a".repeat(64),capability:"standard",resource_versions:state.document.resource_bindings,estimated_cost:{kind:"unknown"},provider_id:"kernel",status:"unknown",created_at:f.now,updated_at:f.now,dispatched_at:f.now,authorization:{input_revision:0,approved_plan_revision:null,max_calls:8,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},outcome:{status:"unknown"}}]} as never));
 try{
  const detail=await service.get({schema_version:1,task_session_id:id});
  expect(detail.creation_intent_required).toBe(true);expect(detail.creation_intent_blocked).toBe(defect==="absent"?undefined:"reconciliation_required");expect(await entry.journal.readHead(id)).toEqual(cancelled);
  const current=(await entry.sessions.get(id))!,task=(await f.metadata.get(id))!;
  const next={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:current.revision,document_revision:current.document.revision,expected_metadata_revision:task.revision,message:"Create the next video",agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1 as const,execution_policy:{mode:"plan_review" as const},capabilities:["standard" as const],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed" as const}}}};
  if(defect!=="absent"){await expect(service.creationNewIntent(next)).rejects.toThrow("task_session_conflict");expect(await entry.journal.readHead(id)).toEqual(cancelled);return;}
  await service.creationNewIntent(next);
  await service.creationNewIntent(next); // Lost ACK replays the exact saved grant and original CAS.
  const events=(await entry.journal.page(id,{limit:100})).items,reconciled=events.filter(event=>event.payload.type==="action.reconciliation");
  expect(reconciled).toHaveLength(1);expect(reconciled[0]?.payload).toMatchObject({status:"failed",operation_id:"never_admitted",output:{reason:"creation_pipeline_not_admitted"}});
  let original:import("@onepix/agent-contracts").CreationJournalHeadV2|undefined;for(const event of events.filter(event=>event.sequence<cancelled.event_count))original=reduceCreationJournal(original,event);expect(original).toEqual(cancelled);
  expect((await entry.sessions.get(id))?.operations).toEqual(beforeState?.operations);expect(f.starts).toEqual([]);
  const reread=await entry.journal.readHead(id);await service.get({schema_version:1,task_session_id:id});expect(await entry.journal.readHead(id)).toEqual(reread);
 }finally{owner.mockRestore();workspaces.mockRestore();admission.mockRestore();taskRun.mockRestore();taskMetadata.mockRestore();vi.restoreAllMocks();}
});

it.each(["absent","reserved","other-tool","later-user","revoked"] as const)("resumes a cancelled pre-effect asset adoption only with exact absent reservation proof (%s)",async defect=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"u".repeat(26)}`;
 await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Cancelled adoption",output_policy:"global",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}});
 const entry=f.entry,state=(await entry.sessions.get(id))!,initial=(await entry.initializations.get(id))!;
 const {creationJournalEventSchema,reduceCreationJournal}=await import("@onepix/agent-contracts"),{FileWorkspaceOwnerStore,FileAssetAdoptionStore}=await import("@onepix/persistence"),{intentDigest}=await import("../../src/utility/task-session/creation-intent.js");
 const identity="nfi1:darwin:0000000000000001:0000000000000002:00000000000000000000000000000003",target=`task_${"a".repeat(26)}`;
 const owners=new FileWorkspaceOwnerStore(f.dependencies.root);
 await owners.create({schema_version:2,session_id:id,original_sha256:initial.identity_digest,source:"initialization",source_operation_id:initial.operation_id,scope:{kind:"global"},revoked:false,task_id:target,root_id:"root_global",root_identity:identity,root_revision:0,created_at:f.now,writable_prefixes:[""],revision:0});
 if(defect==="revoked")await owners.updateGrant(id,0,{writable_prefixes:[],revoked:true});
 const run={continuation_id:"cancelled_adoption"},append=async(payload:unknown)=>{const head=await entry.journal.readHead(id),sequence=head?.event_count??0;const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`adoption:${sequence}`,sequence,timestamp:f.now,stage:state.session.current_stage,document_revision:state.document.revision,payload});await entry.journal.append(event,head?.revision??null);return event;};
 await append({type:"continuation.start",...run,model_call_limit:8,tool_call_limit:8,active_time_policy:{schema_version:1,max_active_ms:null,max_dispatch_ms:10000}});
 const request=await append({type:"model.request",...run,resource_catalog:catalogFixture(0),applied_resources:[]}),version={asset_id:"posy-official-reference",revision:1,digest:"b".repeat(64),scope:{kind:"global" as const}};
 const decision=await append({type:"model.decision",...run,request_event_id:request.event_id,decision:{schema_version:2,type:"command",assistant_message:"Adopt Posy",tool:{id:defect==="other-tool"?"assets.query":"assets.adopt",version:"1.0.0"},input:{schema_version:1,operation:"adopt",version}}});
 const operation_id="cancelled_adoption_operation",action=await append({type:"action.intent",...run,decision_event_id:decision.event_id,operation_id});
 await append({type:"execution.time.reserve",...run,call_event_id:action.event_id,kind:"tool",reserved_ms:10000});
 if(defect==="reserved"){
  const key=intentDigest({task_session_id:id,operation_id}),adoption=`asset_adopt_${intentDigest({task:`agtask_${intentDigest(id).slice(0,32)}`,key}).slice(0,40)}`;
  const original={schema_version:1 as const,id:adoption,version,target_task_id:target,target_work:{id:state.document.id,revision:state.document.revision,digest:intentDigest(state.document)},target_scope:{kind:"global" as const}};
  await new FileAssetAdoptionStore(f.dependencies.root).reserve({schema_version:1,request:original,request_digest:intentDigest(original),source_authorization_digest:"c".repeat(64),target_admission_digest:"d".repeat(64),source_root:{root_id:"root_global",identity,revision:0,scope:{kind:"global"}}});
 }
 await service.cancel({schema_version:1,task_session_id:id,expected_revision:(await f.metadata.get(id))!.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
 if(defect==="later-user")await append({type:"user.message",text:"Intervening request"});
 const cancelled=(await entry.journal.readHead(id))!,before=(await entry.sessions.get(id))!,detail=await service.get({schema_version:1,task_session_id:id});
 expect(detail.creation_intent_required).toBe(true);expect(detail.creation_intent_blocked).toBe(defect==="absent"?undefined:"reconciliation_required");expect(await entry.journal.readHead(id)).toEqual(cancelled);
 const next={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:before.revision,document_revision:before.document.revision,expected_metadata_revision:detail.revision,message:"Continue with the already adopted character references",agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[]}},creation_authorization:{schema_version:1 as const,execution_policy:{mode:"plan_review" as const},capabilities:["standard" as const],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed" as const}}}};
 if(defect!=="absent"){await expect(service.creationNewIntent(next)).rejects.toThrow("task_session_conflict");expect(await entry.journal.readHead(id)).toEqual(cancelled);return;}
 await service.creationNewIntent(next);await service.creationNewIntent(next);
 const events=(await entry.journal.page(id,{limit:100})).items,reconciled=events.filter(event=>event.payload.type==="action.reconciliation");
 expect(reconciled).toHaveLength(1);expect(reconciled[0]?.payload).toMatchObject({status:"failed",operation_id,output:{reason:"creation_asset_adoption_not_admitted"}});
 let original:import("@onepix/agent-contracts").CreationJournalHeadV2|undefined;for(const event of events.filter(event=>event.sequence<cancelled.event_count))original=reduceCreationJournal(original,event);expect(original).toEqual(cancelled);
 expect(cancelled.continuation!.execution_time!.charged_ms).toBe(10000);expect((await entry.sessions.get(id))!.operations).toEqual(before.operations);expect(f.starts).toEqual([]);
 expect((await service.get({schema_version:1,task_session_id:id})).creation_intent_blocked).toBeUndefined();
});

it("accepts a new user grant after an idle cancelled maintenance conversation without changing the work",async()=>{
 const {f,service,id,request,authored}=await workingIntentFixture(),entry=f.entry,state=(await entry.sessions.get(id))!;
 const {creationJournalEventSchema}=await import("@onepix/agent-contracts");
 const append=async(payload:unknown)=>{const head=await entry.journal.readHead(id),sequence=head?.event_count??0;const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`stopped:${sequence}`,sequence,timestamp:f.now,stage:state.session.current_stage,document_revision:state.document.revision,payload});await entry.journal.append(event,head?.revision??null);return event;};
 const message=await append({type:"user.message",text:"Save the completed workflow as a skill"});
 await append({type:"continuation.start",continuation_id:"stopped-maintenance",model_call_limit:10,tool_call_limit:10});
 await append({type:"conversation.start",continuation_id:"stopped-maintenance",conversation_id:"stopped-lane",binding:{message_event_id:message.event_id,message_sequence:message.sequence,message_digest:"a".repeat(64),state_revision:state.revision,work_digest:"a".repeat(64),scope_digest:"a".repeat(64),review_digest:"a".repeat(64),policy_digest:"a".repeat(64),model_digest:"a".repeat(64),phase:"working"}});
 await entry.controller.cancel({task_session_id:id,operation_id:"stop-idle-maintenance"});
 const before=await service.get({schema_version:1,task_session_id:id});expect(before.creation_intent_required).toBe(true);expect(before.creation_intent_blocked).toBeUndefined();
 await service.creationNewIntent({...request,expected_metadata_revision:before.revision,message:"Save the completed workflow as a skill"});
 const events=(await entry.journal.page(id,{limit:100})).items;
 expect(events.some(event=>event.payload.type==="conversation.finish"&&event.payload.conversation_id==="stopped-lane"&&event.payload.reason==="cancelled")).toBe(true);
 expect((await entry.sessions.get(id))!.document).toEqual(authored);expect(f.starts).toEqual([]);
});
it.each(["unchanged","document","cancelled"] as const)("recovers only the exact unknown maintenance conversation after explicit send: %s",async boundary=>{
 const {f,service,id,turns,oldHead}=await unknownIntentFixture(true,{dispatch_ms:300000,conversation:true}),entry=service.dependencies.entry;
 const original=(await entry.sessions.get(id))!,conversation=oldHead.continuation!.conversation!;
 if(boundary==="document")await entry.sessions.reviseDocument({task_session_id:id,operation_id:"changed-conversation-work",expected_revision:original.revision,document:{...original.document,revision:original.document.revision+1}});
 if(boundary==="cancelled")await entry.controller.cancel({task_session_id:id,operation_id:"cancel-conversation"});
 const restarted=new adapter.CreationTaskSessionService(service.dependencies),head=await entry.journal.readHead(id);
 expect(await restarted.canRetryUnknownModel(id)).toBe(boundary==="unchanged");await restarted.get({schema_version:1,task_session_id:id});expect(await entry.journal.readHead(id)).toEqual(head);expect(turns).toHaveLength(1);
 const metadata=(await f.metadata.get(id))!;const request={schema_version:1 as const,task_session_id:id,idempotency_key:`task_session_operation_${"c".repeat(26)}`,expected_revision:metadata.revision,message:"请继续保存指定的知识和技能"};
 await restarted.send(request);await restarted.send(request);
 const events=(await entry.journal.page(id,{limit:100})).items,retries=events.filter(event=>event.payload.type==="model.retry");
 expect(turns).toHaveLength(boundary==="unchanged"?2:1);expect(retries).toHaveLength(boundary==="unchanged"?1:0);
 if(boundary==="unchanged"){expect(retries[0]!.payload).toMatchObject({conversation_id:conversation.conversation_id,request_event_id:conversation.active_request!.event_id});expect((await entry.sessions.get(id))!.session.pending_review).toEqual(original.session.pending_review);expect((await entry.sessions.get(id))!.document).toEqual(original.document);}
 expect(f.starts).toEqual([]);
});

it.each(["unsent","continue_unsent","persistent_loss","unknown","caller_cancelled","shutdown","shutdown_during_retry"] as const)("bounds automatic send recovery to one proven unsent request: %s",async mode=>{
 const {NativeExecutionOwnership}=await import("../../../../packages/node-engine/src/execution-ownership.js");
 const {NativeFsGuardClient,NativeFsGuardClientError}=await import("../../../../packages/node-engine/src/internal/native-fs-guard/client.js");
 const {CreationModelNotDispatchedError}=await import("@onepix/application");
 const {f,service:original,id}=await workingIntentFixture();
 await mkdir(join(f.root,".onepix","data"),{recursive:true});
 const ownership=new NativeExecutionOwnership({onePixRoot:join(f.root,".onepix"),nativeFsGuardResourcesRoot:f.root,executionMode:"development"});
 const native:AbortController[]=[],caller=new AbortController(),shutdown=new AbortController();let closeDuringRetry:(()=>void)|undefined;
 const acquire=vi.spyOn(NativeFsGuardClient.prototype,"acquireExecutionLease").mockImplementation(async()=>{
  const active=new AbortController();native.push(active);
  if(mode==="shutdown_during_retry"&&native.length===2)closeDuringRetry?.();
  return {signal:active.signal,verifyActive:async()=>active.signal.throwIfAborted(),release:async()=>{active.signal.throwIfAborted();}};
 });
 try{
  const entry=new DesktopCreationEntry({...f.dependencies,ownership,resources:{signal:shutdown.signal,resolve:async()=>({pages:[],diagnostics:[]})}});
  const service=new adapter.CreationTaskSessionService({...original.dependencies,entry,ownership});
  closeDuringRetry=()=>service.stopAutomaticRecovery();
  let attempts=0;
  entry.controller.dependencies.runners={open:async()=>({release(){},runner:new CreationRunner({
   sessions:entry.sessions,journal:entry.journal,clock:f.clock,registry:new AgentCommandRegistry([]),conversationModelDigest:"a".repeat(64),
   operations:new CreationOperationService({store:entry.sessions.store,clock:f.clock,authorization:{resolve:async()=>undefined},port:{id:"unused",supports_idempotency_lookup:true,submit:async()=>{throw Error("unexpected_media");},lookup:async()=>({status:"unknown"})}}),
   executionTimePolicy:{schema_version:1,max_active_ms:30000,max_dispatch_ms:10000},
   authorization:{resolve:async(_state,signal)=>({task:{id:`agtask_${"a".repeat(32)}`,allowed_commands:[],allocated_write_paths:[],depends_on:[],goal:"Maintain resources",max_retries:0,max_turns:10,required_artifact_kinds:[],skill:{id:"test.creator",version:"1.0.0"},worker_role:"text"},signal,approval:{approval_id:"grant",approved_commands:[],bundle_digest:"a".repeat(64),budget:{max_cost_microunits:0,max_tool_calls:8,max_time_ms:60000,max_approval_points:0}} as import("@onepix/agent-execution").AgentCommandRunContext["approval"],autonomy:{allow_safe_local_reads:true,allow_safe_local_writes:true,max_parallel_workers:1}})},
   decisions:{capabilities:{structured_json:true,native_tool_calls:false,vision:false},decide:async()=>{
    attempts++;
    if(attempts===1||mode==="persistent_loss"){
     native.at(-1)!.abort(new NativeFsGuardClientError("NATIVE_FS_GUARD_EXECUTION_LOST"));
     if(mode==="caller_cancelled")caller.abort();
     if(mode==="shutdown")service.stopAutomaticRecovery();
     if(mode==="unknown")throw Error("transport_result_unknown");
     throw new CreationModelNotDispatchedError();
    }
    return {schema_version:2,type:"reply",assistant_message:"Resource maintenance can continue",rolling_summary:""};
   }},resources:{resolve:async(_state,after)=>({catalog:catalogFixture(after,after),applied_resources:[]})},context:{fits:()=>true},artifacts:{verify:async()=>undefined},generation:{prepare:async()=>{throw Error("unexpected_media");}}
  })})};
  const operation=`task_session_operation_${"n".repeat(26)}`;
  if(mode==="continue_unsent"){
   const state=(await entry.sessions.get(id))!;
   await service.creationContinue({schema_version:1,task_session_id:id,operation_id:operation,expected_revision:state.revision,document_revision:state.document.revision},caller.signal);
  } else await service.send({schema_version:1,task_session_id:id,expected_revision:(await f.metadata.get(id))!.revision,idempotency_key:operation,message:"Save the knowledge and skill"},caller.signal);
  const recovered=mode==="unsent"||mode==="continue_unsent";
  if(recovered)await expect(ownership.settle()).resolves.toBeUndefined();
  else await expect(ownership.settle()).rejects.toThrow("execution_lifetime_unresolved");
  expect(attempts).toBe(recovered||mode==="persistent_loss"?2:1);
  expect(acquire).toHaveBeenCalledTimes(mode==="shutdown_during_retry"?2:attempts);
  const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await entry.journal.visit(id,event=>{events.push(event);});
  if(mode==="continue_unsent")expect(events.filter(e=>e.payload.type==="control.notice"&&e.payload.text.startsWith("Continue creation:"))).toHaveLength(1);
  else expect(events.filter(event=>event.event_id===operation&&event.payload.type==="user.message")).toHaveLength(1);
  expect(events.filter(event=>event.payload.type==="model.unknown")).toHaveLength(mode==="unknown"?1:0);
  expect(events.some(event=>event.payload.type==="assistant.response"&&event.payload.text==="Resource maintenance can continue")).toBe(recovered);
 }finally{acquire.mockRestore();}
});

async function recoveryControlFixture() {
  const f = await desktopFixture(), service = f.service();
  const id = `task_session_${"q".repeat(26)}`;
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"r".repeat(26)}`,display_title:"Recovery conversation",output_policy:"global"});
  await service.dependencies.entry.controller.send({task_session_id:id,event_id:`task_session_operation_${"r".repeat(26)}`,text:"Create the original work"});
  const state = (await f.entry.sessions.get(id))!;
  const original = `task_session_operation_${"s".repeat(26)}`;
  await service.creationPolicy({schema_version:1,task_session_id:id,operation_id:original,expected_revision:state.revision,requested_policy:{mode:"interactive"}});
  const before = await service.get({schema_version:1,task_session_id:id});
  const request = {schema_version:1 as const,task_session_id:id,expected_revision:before.revision,idempotency_key:`task_session_operation_${"t".repeat(26)}`,message:"重试原操作",recovery_control:{original_operation_id:original,after_sequence:before.conversation.at(-1)?.sequence??-1}};
  return {f,service,id,original,before,request};
}

it("records a recovery control once without changing creator journal, work or planning authority", async () => {
  const {f,service,id,original,before,request}=await recoveryControlFixture();
  const state=await f.entry.sessions.get(id),journal=await f.entry.journal.readHead(id);
  const send=vi.spyOn(service.dependencies.entry.controller,"send"),advance=vi.spyOn(service.dependencies.entry.controller,"continue"),planning=vi.spyOn(f.planner,"plan");
  const saved=await service.send(request);
  expect(saved.recovery_messages).toEqual([{idempotency_key:request.idempotency_key,original_operation_id:original,message:request.message,timestamp:new Date(f.now).toISOString(),recorded_at:new Date(f.now).toISOString(),after_sequence:request.recovery_control.after_sequence}]);
  expect(saved.revision).toBe(before.revision+1);
  const reopened=await f.service().get({schema_version:1,task_session_id:id});
  expect(reopened.recovery_messages).toEqual(saved.recovery_messages);
  const repeated=await f.service().send(request);
  expect(repeated.recovery_messages).toEqual(saved.recovery_messages);expect(repeated.revision).toBe(saved.revision);
  expect(await f.entry.sessions.get(id)).toEqual(state);expect(await f.entry.journal.readHead(id)).toEqual(journal);
  expect(send).not.toHaveBeenCalled();expect(advance).not.toHaveBeenCalled();expect(planning).not.toHaveBeenCalled();expect(f.starts).toEqual([]);
});

it.each(["unknown","foreign-task","future-anchor","changed-replay"] as const)("rejects an invalid %s recovery control without writing metadata or journal",async kind=>{
  const {f,service,id,request}=await recoveryControlFixture();
  if(kind==="changed-replay")await service.send(request);
  const metadata=await f.metadata.get(id),journal=await f.entry.journal.readHead(id);
  let invalid={...request,recovery_control:{...request.recovery_control}};
  if(kind==="unknown")invalid.recovery_control.original_operation_id=`task_session_operation_${"u".repeat(26)}`;
  if(kind==="foreign-task"){
    const other=`task_session_${"v".repeat(26)}`;
    await service.createAgent({schema_version:1,task_session_id:other,idempotency_key:`task_session_operation_${"w".repeat(26)}`,display_title:"Other task",output_policy:"global"});
    const state=(await f.entry.sessions.get(other))!;const target=`task_session_operation_${"x".repeat(26)}`;
    await service.creationPolicy({schema_version:1,task_session_id:other,operation_id:target,expected_revision:state.revision,requested_policy:{mode:"interactive"}});
    invalid.recovery_control.original_operation_id=target;
  }
  if(kind==="future-anchor")invalid.recovery_control.after_sequence=999999;
  if(kind==="changed-replay")invalid.message="继续";
  await expect(service.send(invalid)).rejects.toThrow();
  expect(await f.metadata.get(id)).toEqual(metadata);expect(await f.entry.journal.readHead(id)).toEqual(journal);
});

it("refuses a full recovery control history without silently discarding earlier messages",async()=>{
  const {f,service,id,request}=await recoveryControlFixture();const current=(await f.metadata.get(id))!;
  const recovery_messages=Array.from({length:128},(_,index)=>({idempotency_key:`task_session_operation_${index.toString(36).padStart(26,"0")}`,original_operation_id:request.recovery_control.original_operation_id,message:"重试",timestamp:new Date(f.now).toISOString(),recorded_at:new Date(f.now).toISOString(),after_sequence:request.recovery_control.after_sequence}));
  expect(await f.metadata.save({...current,recovery_messages,revision:current.revision+1},current.revision)).toBe(true);
  const original=await f.metadata.get(id);
  await expect(service.send({...request,expected_revision:original!.revision})).rejects.toThrow("task_recovery_history_full");
  expect(await f.metadata.get(id)).toEqual(original);
});

it("continues to send ordinary clarification to the Agent beside recovery control history",async()=>{
 const {f,service,id,request}=await recoveryControlFixture();
 await service.send(request);
 const send=vi.spyOn(service.dependencies.entry.controller,"send");
 const advance=vi.spyOn(service.dependencies.entry.controller,"continue").mockResolvedValue({status:"yielded",reason:"reply"});
 const current=(await f.metadata.get(id))!;
 await service.send({schema_version:1,task_session_id:id,expected_revision:current.revision,idempotency_key:`task_session_operation_${"z".repeat(26)}`,message:"Keep the winter clothes and change the snowball to red"});
 expect(send).toHaveBeenCalledOnce();expect(send).toHaveBeenCalledWith(expect.objectContaining({task_session_id:id,text:"Keep the winter clothes and change the snowball to red"}));
 expect(advance).toHaveBeenCalledOnce();expect((await f.metadata.get(id))?.recovery_messages).toHaveLength(1);
});


it("retains recovery control send time separately from the later host record time across replay",async()=>{
 const {f,service,id,request}=await recoveryControlFixture();
 const receivedAt="2026-09-07T00:00:11.000Z",sentAt="2026-09-07T00:00:01.000Z";
 vi.spyOn(f.clock,"now").mockReturnValue(new Date(receivedAt));
 const precise={...request,recovery_control:{...request.recovery_control,sent_at:sentAt}};
 const saved=await service.send(precise);
 expect(saved.recovery_messages?.[0]).toMatchObject({timestamp:sentAt,recorded_at:receivedAt});
 expect((await f.service().send(precise)).recovery_messages).toEqual(saved.recovery_messages);
 await expect(service.send({...precise,recovery_control:{...precise.recovery_control,sent_at:"2026-09-07T00:00:02.000Z"}})).rejects.toThrow("task_recovery_control_conflict");
 expect((await f.metadata.get(id))?.recovery_messages).toEqual(saved.recovery_messages);
});

it("records a recovery control for an exact native Continue request without replaying progression",async()=>{
 const {f,service,id,request}=await recoveryControlFixture();
 const state=(await f.entry.sessions.get(id))!,operation_id=`task_session_operation_${"u".repeat(26)}`;
 const advance=vi.spyOn(service.dependencies.entry.controller,"continue").mockResolvedValue({status:"yielded",reason:"reply"});
 await service.creationContinue({schema_version:1,task_session_id:id,operation_id,expected_revision:state.revision,document_revision:state.document.revision});
 expect((await f.entry.sessions.get(id))?.receipts.some(receipt=>receipt.operation_id===operation_id)).toBe(false);
 const current=(await f.metadata.get(id))!,head=await f.entry.journal.readHead(id),calls=advance.mock.calls.length;
 const result=await service.send({...request,expected_revision:current.revision,recovery_control:{...request.recovery_control,original_operation_id:operation_id}});
 expect(result.recovery_messages?.[0]?.original_operation_id).toBe(operation_id);expect(advance).toHaveBeenCalledTimes(calls);expect(await f.entry.journal.readHead(id)).toEqual(head);
});

it("rejects a recovery control for a Continue-shaped notice whose original request belongs to another task",async()=>{
 const {f,service,id,request}=await recoveryControlFixture(),target=`task_session_operation_${"u".repeat(26)}`;
 const state=(await f.entry.sessions.get(id))!;
 const foreign={schema_version:1 as const,task_session_id:`task_session_${"v".repeat(26)}`,operation_id:target,expected_revision:state.revision,document_revision:state.document.revision};
 await service.dependencies.entry.controller.recordIntent({task_session_id:id,operation_id:target,text:`Continue creation: ${canonicalCreationValue(foreign)}`,restart_recovery:true});
 const metadata=await f.metadata.get(id),journal=await f.entry.journal.readHead(id);
 await expect(service.send({...request,recovery_control:{...request.recovery_control,original_operation_id:target}})).rejects.toThrow("task_recovery_original_operation_missing");
 expect(await f.metadata.get(id)).toEqual(metadata);expect(await f.entry.journal.readHead(id)).toEqual(journal);
});

it("reauthorizes a quarantined creation model pin without rewriting the existing work", async () => {
  const { f, service, id, request, authored } = await workingIntentFixture(true);
  const { creationJournalEventSchema } = await import("@onepix/agent-contracts");
  const state = (await f.entry.sessions.get(id))!;
  const continuation = "quarantined-planning-model";
  const append = async (payload: unknown) => {
    const head = await f.entry.journal.readHead(id);
    const sequence = head?.event_count ?? 0;
    await f.entry.journal.append(creationJournalEventSchema.parse({
      schema_version: 2, task_session_id: id, event_id: `quarantined-model-${sequence}`,
      sequence, timestamp: f.now, stage: state.session.current_stage,
      document_revision: state.document.revision, payload,
    }), head?.revision ?? null);
  };
  await append({ type: "continuation.start", continuation_id: continuation, model_call_limit: 8, tool_call_limit: 8 });
  await append({ type: "continuation.yield", continuation_id: continuation, reason: "reply" });
  await append({ type: "control.notice", text: "Creation capability unavailable: record_quarantined" });
  const before = await service.get({ schema_version: 1, task_session_id: id });
  expect(before.creation_intent_required).toBe(false);

  const pinDir = join(f.root, "creation-model-pins-v1");
  await mkdir(pinDir, { recursive: true, mode: 0o700 });
  const quarantine = join(pinDir, `${recordFileName(JSON.stringify([id, continuation]))}.1.0.bad`);
  await writeFile(quarantine, "retained original evidence", { mode: 0o600 });
  const quarantined = await f.service().get({ schema_version: 1, task_session_id: id });
  expect(quarantined.creation_intent_required).toBe(true);
  expect(quarantined.creation_intent_blocked).toBeUndefined();
  expect(quarantined.creation_document).toEqual(authored);

  const next = await service.creationNewIntent({ ...request, expected_metadata_revision: quarantined.revision });
  expect(next.creation_intent_required).toBe(false);
  expect(next.creation_document).toEqual(authored);
  expect((await f.entry.journal.readHead(id))?.continuation?.continuation_id).not.toBe(continuation);
  expect(await readFile(quarantine, "utf8")).toBe("retained original evidence");
  expect(f.starts).toEqual([]);
});

it("lets an incompatible unapproved plan be revised through normal conversation while retaining its original history",async()=>{
 const f=await desktopFixture(),service=f.service(),id=`task_session_${"q".repeat(26)}`,oldId=`agt_${"1".repeat(32)}`;
 let calls=0,incompatible=false,original:TaskSessionGenerateRequestV1|undefined;
 f.planner.plan=async request=>{calls++;const source=request.host_selection.host_request;if(source.kind!=="task_session_generate")throw Error("generate");if(calls===1)original=source.generate;return{agent_session_id:`agt_${String(calls).repeat(32)}`,status:"awaiting_approval",plan:summary(String(calls))};};
 f.planner.get=async agent_session_id=>agent_session_id===oldId&&incompatible?{agent_session_id,status:"failed",failure_code:"model_output_schema_mismatch",error:{code:"invalid_model_output",diagnostic:{schema_version:1,stage:"plan_validation",reason:"model_output_schema_mismatch"},retryable:true},...(original?{original_generate:original}:{})}:{agent_session_id,status:"awaiting_approval",plan:summary(agent_session_id===oldId?"1":"2")};
 const created=await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"a".repeat(26)}`,display_title:"Film",output_policy:"global",initial_message:"Make three films"});
 const first=await generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:created.revision,idempotency_key:`task_session_operation_${"b".repeat(26)}`});
 const history=await f.entry.planning.getBinding(oldId),before=(await f.metadata.get(id))!;incompatible=true;
 const readable=await service.get({schema_version:1,task_session_id:id});expect(readable.phase).toBe("conversing");expect(readable.plan).toBeUndefined();expect(readable.planning_failure?.error.code).toBe("invalid_model_output");
 expect((await service.list({schema_version:1,phase:"awaiting_approval"})).items).toEqual([]);expect((await service.list({schema_version:1,phase:"conversing"})).items.map(row=>row.task_session_id)).toEqual([id]);expect(await f.metadata.get(id)).toEqual(before);
 const corrected=await service.send({schema_version:1,task_session_id:id,expected_revision:first.revision,idempotency_key:`task_session_operation_${"c".repeat(26)}`,message:"Use complete scene assets and create a fresh plan"});
 expect(corrected.phase).toBe("conversing");expect((await f.metadata.get(id))!.current_agent_session_id).toBeUndefined();expect(await f.entry.planning.getBinding(oldId)).toEqual(history);
 const next=await generateInFixture(service,f.metadata,{schema_version:1,task_session_id:id,expected_revision:corrected.revision,idempotency_key:`task_session_operation_${"d".repeat(26)}`});
 expect(next.plan?.bundle_digest).toBe("2".repeat(64));expect((await f.metadata.get(id))!.agent_session_ids).toContain(oldId);expect(calls).toBe(2);expect(f.starts).toEqual([]);
});

it("checks the original conversation source before sending, without turning it into user instructions", async () => {
  const f = await desktopFixture(), service = f.service(), entry = service.dependencies.entry;
  const id = "task_session_" + "h".repeat(26);
  await service.createAgent({schema_version:1,task_session_id:id,idempotency_key:"task_session_operation_"+"h".repeat(26),display_title:"Earlier work",output_policy:"global"});
  const excerpt = "Generate a second film";
  await entry.controller.send({task_session_id:id,event_id:"original:decision",text:excerpt});
  const detail = await service.get({schema_version:1,task_session_id:id, history:{mode:"outline"}});
  const item = detail.history!.items[0]!;
  const ref = {task_session_id:id,sequence:item.sequence,sha256:item.sha256};
  const request = {schema_version:1 as const,task_session_id:id,expected_revision:detail.revision,
    idempotency_key:"task_session_operation_"+"q".repeat(26),message:"Summarize the earlier decision",history_references:[ref]};
  const send = vi.spyOn(entry.controller,"send");
  await expect(service.send({...request,history_references:[{...ref,sha256:"0".repeat(64)}]})).rejects.toMatchObject({code:"REVISION_CONFLICT"});
  await expect(service.send({...request,conversation_only:true})).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  vi.spyOn(entry.controller,"continue").mockResolvedValue({status:"yielded",reason:"reply"});
  const accepted = await service.send(request);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({text:request.message,history_quotes:[expect.objectContaining({...ref,excerpt})]}));
  expect(accepted.conversation.at(-1)?.payload).toMatchObject({type:"user.message",message:request.message,history_quotes:[expect.objectContaining(ref)]});
  expect(accepted.conversation.at(-1)?.payload).not.toHaveProperty("history_quotes.0.excerpt");
  expect(f.starts).toEqual([]);
});
