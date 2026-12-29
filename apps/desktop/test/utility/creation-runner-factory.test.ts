import { skillManifestSchema } from "@onepix/skills";
import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import { nativeEvidenceRoot } from "../../../../tests/support/configuration-cleanup-native-evidence.js";
import type { ImmutableTemplateCatalog, ImmutableTemplateCatalogEntry } from "@onepix/resources/node";
import { productEntryNativeFixture } from "../../../../tests/support/product-entry-native-fixture.js";
import { creationAdmissionAuthorization, creationAdmissionIdentity, creationAdmissionSchema, creationAppliedResourceProof } from "@onepix/agent-contracts";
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
import { AsyncLocalStorage } from "node:async_hooks";
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, realpathSync, writeSync } from "node:fs";
import { canonicalCreationValue, createStandardInput, unwrapResource } from "@onepix/application";
import { type ResourceIdentity, resourceOperationSchema, styleProfileBodySchema } from "@onepix/domain";
import { FileResourceAttachmentStore, FileResourceCatalog, FileResourceIntentAdmissionStore, FileResourceOwnerRepository, FileKnowledgeProjectionStore } from "@onepix/persistence";
import { describeResource, KnowledgeResourceOwner, SkillResourceOwner, StyleResourceOwner, createResourceToolkit, TaskBoundSkillRuntime, knowledgeResourceBodySchema, skillResourceBodySchema } from "@onepix/library-management";
import { createResourceAgentCommands } from "../../src/utility/agent/resource-commands.js";
import { z } from "zod";
import { AgentCommandRegistry, type AgentCommandRunContext, createPipelineCommandDefinition } from "@onepix/agent-execution";

import { mkdtemp, rm, readFile, readdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { FileTaskSessionStore } from "@onepix/persistence";
import { videoCreationDocumentSchema, taskRunSchema, taskSessionSchema, templateBundleRefSchema } from "@onepix/domain";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import * as factory from "../../src/utility/task-session/creation-runner-factory.js";
import {createCreationComposeCommand,DesktopCreationLiveStage} from "../../src/utility/task-session/creation-live-stage.js";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
it.each(["ready","missing","storage","digest","later_metadata","stage_recipes","stage_missing"] as const)("opens the real creator runner with the actual leased decision port and releases once: %s", async availability => {
  const root = await mkdtemp(join(tmpdir(), "desktop-creator-"));
  const stageInputs:import("@onepix/agent-contracts").CreationExecutionInputsV1[]=[],original=DesktopCreationLiveStage.prototype.approvedExecutionRequest;
  const checkStage = availability === "stage_recipes" || availability === "stage_missing";
  const inspect=checkStage?vi.spyOn(DesktopCreationLiveStage.prototype,"approvedExecutionRequest").mockImplementation(async function(this:DesktopCreationLiveStage,state){stageInputs.push(await this.requireExecutionInputs());return original.call(this,state);}):undefined;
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
      document: videoCreationDocumentSchema.parse({
        schema_version: 2, work_kind: "video",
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
        max_cost_microunits: 0,
        cost_policy:{kind:"unknown_allowed"}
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
      ...(availability==="later_metadata"?{agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]},model_overrides:{schema_version:2,planning:{model_id:"model-a",profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible"},execution:{text:{model_id:"model-a",profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible"}}}}}:{}),
      run_task_ids: []
    }), null);
    const skill = await loadCurrentScriptToVideoSkill();
    const executionTurns: import("@onepix/agent-contracts").CreationTurnV2[]=[];
    const template=templateBundleRefSchema.parse({id:"onepix.1080x1920.image-default",version:"1.0.0",digest:"d".repeat(64)});
    const signal = new AbortController().signal;
    const reads: (AbortSignal | undefined)[] = [];
    const recipes: AbortSignal[] = [];
    const list = async (active?: AbortSignal): Promise<readonly ImmutableTemplateCatalogEntry[]> => {
      reads.push(active);
      if (availability === "storage") throw Error("original_storage_failure");
      if (availability === "missing" || (availability === "stage_missing" && reads.length > 1)) return [];
      return [{
        ...template, category: "image", displayName: "Image", hidden: false, parameters: {},
        canvas: { dpr: 1, width: 1080, height: 1920 },
        agentMetadata: { compatibleInputs: ["image"], summary: "Image", tags: [], visualTraits: [] },
        ...(availability === "digest" ? { digest: "invalid" } : {}),
      }];
    };
    let calls = 0;
    let releases = 0;
    const composed = new factory.DesktopCreationRunnerFactory({catalogChanges:async (scope,after)=>unwrapResource(await new FileResourceCatalog({root,describe:describeResource}).changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),
      entry,
      templates: {
        catalog: { list },
        recipes: { async describe(catalog: Pick<ImmutableTemplateCatalog, "list">, active: AbortSignal) {
          recipes.push(active);
          const rows = await catalog.list(active);
          expect(rows.map(row => row.id)).toEqual(availability === "missing" ? [] : [template.id]);
          return [{ schema_version: 1, policy: "caption-recipe-v1", bundle: { ...template, id: "onepix.1080x1920.video-default" },
            layout: "video-caption", parameters: { title: { type: "string", default: "Title" }, text: { type: "string", default: "Caption" } } }];
        } },
      },
      runtime: creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,async decide(turn){executionTurns.push(turn);calls++;return {schema_version:2,type:"reply",assistant_message:"What style?",rolling_summary:"Film style is unspecified"};}},()=>{releases++;}).runtime,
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
      signal
    });
    expect(releases).toBe(1);
    expect(reads).toHaveLength(checkStage ? 2 : 1);
    expect(recipes).toHaveLength(availability === "storage" || availability === "digest" ? 0 : availability === "stage_recipes" ? 2 : 1);
    for (const active of [...reads, ...recipes]) expect(active).toBe(signal);
    if(availability==="storage"||availability==="digest"||availability==="stage_missing"){expect(result.status).toBe("blocked");expect(calls).toBe(0);return;}
    expect(result.status).toBe("yielded");
    expect(calls).toBe(1);
    expect(executionTurns[0]?.execution_inputs).toMatchObject({schema_version:1,...(["ready","later_metadata","stage_recipes"].includes(availability)?{standard_template:template}:{standard_template_issue:"kernel_template_unavailable"}),capability_defaults:{}});
    if(availability==="stage_recipes")expect(stageInputs[0]?.authoring_recipes).toEqual(executionTurns[0]?.execution_inputs?.authoring_recipes);
    if(availability==="later_metadata"){
      expect(executionTurns[0]?.execution_inputs?.capability_defaults).toEqual({});
      expect(executionTurns[0]?.execution_inputs?.resolved_model_policy?.planning.model_id).toBe("model-b");
    }
    expect(executionTurns[0]?.execution_inputs?.authoring_recipes).toMatchObject([{policy:"caption-recipe-v1",layout:"video-caption",parameters:{title:{type:"string"},text:{type:"string"}}}]);
    expect(executionTurns[0]?.execution_inputs?.capability_catalog.map(row=>row.model_id)).toEqual(["model-a","model-b"]);
    expect(releases).toBe(1);
  } finally {
    inspect?.mockRestore();
    await rm(root, {
      recursive: true,
      force: true
    });
  }
});

// The only substituted boundary is external model transport; controller, journals,
// command adapter, toolkit and resource mutations below use their real implementations.
async function localFixture(options: { permission?:import("@onepix/domain").SessionPermission; researchScope?:"off"|"search"; delegated?:boolean; context?: Pick<import("@onepix/agent-contracts").CreationDecisionPort,"measureContext"|"summarizeContext">; root?: string; media?: boolean; parentCalls?: number|null; resources?:ReturnType<typeof creationAppliedResourceProof>[]; research?: boolean|"search"; researchUnrestricted?:boolean; policy?: import("@onepix/agent-contracts").CreationLocalToolPolicy; mode?: "interactive" | "direct" | "plan_review"; project_id?: string } = {}) {
 const root=options.root ?? await mkdtemp(join(tmpdir(),"creator-local-policy-")),clock={now:()=>new Date("2026-09-09T04:00:00Z")};
 const metadata=new FileTaskSessionStore(root),id=`task_session_${"b".repeat(26)}`;
 const entry=new DesktopCreationEntry({root,clock,metadata,workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},kernel:{cancel:async()=>{},startWithAcceptance(){throw Error("unexpected paid call");}},snapshots:{retainForTasks:async()=>{throw Error("unexpected provider pin");}}});
 const document=videoCreationDocumentSchema.parse({schema_version:2, work_kind: "video",id:"local-work",revision:0,brief:{title:"Film",objective:"Film",language:"zh-CN",output:{schema_version:1,width:64,height:64,fps:{numerator:30,denominator:1},duration_frames:1,duration_tolerance_frames:0}},shots:[],artifacts:[],timeline:{clips:[]},audio_tracks:[],resource_bindings:[]});
 const selection = options.permission ? {agent_composition:{schema_version:3 as const,permission_mode:options.permission,source_selections:{knowledge:[],skills:[]}}} : options.delegated ? {agent_composition:{schema_version:3 as const,execution_selection:"agent" as const,source_selections:{knowledge:[],skills:[]}}} : {};
 await entry.controller.create({operation_id:"original-local-authority",task_session_id:id,kind:"agent",...selection,display_title:"Film",output_policy:options.project_id?"project":"global",scope:options.project_id?"project":"global",...(options.project_id?{project_id:options.project_id}:{}),document,execution_policy:options.mode==="direct"?{schema_version:1,mode:"direct",submitted_input_revision:0}:options.mode==="plan_review"?{schema_version:1,mode:"plan_review",approved_plan_revision:null}:{schema_version:1,mode:"interactive"},resource_catalog_revision:0,resources:options.resources??[],models:[],budget:{max_calls:options.parentCalls===undefined?null:options.parentCalls,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},...(options.policy?{local_tool_policy:options.policy}:{}),...(options.media||options.delegated?{creation_authorization:{schema_version:1,execution_policy:{mode:options.delegated?"direct":"interactive"},capabilities:["standard"],budget:{max_calls:1,cost_policy:{kind:"bounded",max_cost_microunits:0}}}}:{}),...(options.research?{research_authorization:{schema_version:1,allowed_actions:options.research==="search"?["web.search"]:["browser.open"],connectors:options.research==="search"?["tavily"]:[],network_policy:"public_only",budget:{max_operations:options.researchUnrestricted?null:32,max_network_requests:options.researchUnrestricted?null:128,max_bytes:options.researchUnrestricted?null:16777216,max_time_ms:options.researchUnrestricted?null:300000,cost_policy:options.research==="search"?{kind:"unknown_allowed"}:{kind:"bounded",max_cost_microunits:0}}}}:{})});
 await metadata.save(taskSessionSchema.parse({...selection,schema_version:1,task_session_id:id,kind:"agent",phase:"draft",revision:0,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),display_title:"Film",output_policy:options.project_id?"project":"global",...(options.project_id?{project_id:options.project_id}:{}),agent_session_ids:[],run_task_ids:[]}),null);
 const skill=await loadCurrentScriptToVideoSkill();
 const turns: import("@onepix/agent-contracts").CreationTurnV2[]=[];
 const state:{binding?:factory.CreationResourceExecutionBinding;skill:typeof skill;commands:import("@onepix/agent-execution").AgentCommandDefinition<unknown,unknown>[];decide:(turn:import("@onepix/agent-contracts").CreationTurnV2)=>Promise<import("@onepix/agent-contracts").CreationDecisionV2>}={skill,commands:[],decide:async()=>({schema_version:2,type:"reply",assistant_message:"Done",rolling_summary:"Done"})};
 const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,...options.context,decide:async turn=>{turns.push(turn);return state.decide(turn);}});
 const open=()=>new factory.DesktopCreationRunnerFactory({...(options.researchScope?{researchSettings:async()=>({research:{scope:options.researchScope}})}:{}),catalogChanges:async (scope,after)=>unwrapResource(await new FileResourceCatalog({root,describe:describeResource}).changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),entry,runtime:model.runtime,commands:async(_state,binding)=>{state.binding=binding;return state.commands;},skills:{resolve:()=>state.skill},verifyArtifact:async()=>{throw Error("unexpected artifact");}});
 entry.controller.dependencies.runners=open();
 const run=async(continuation="local-turn",tools=8,models=8,signal=new AbortController().signal,originalText="Maintain my local resources")=>{await entry.controller.send({task_session_id:id,event_id:`message-${continuation}`,text:originalText});return entry.controller.continue({task_session_id:id,continuation_id:continuation,model_call_limit:models,tool_call_limit:tools,signal});};
 return {root,clock,id,entry,metadata,skill,turns,state,model,open,run,close:()=>rm(root,{recursive:true,force:true})};
}
const localPolicy=()=>({schema_version:1 as const,resource_mutations:[{id:"resources.knowledge.mutate" as const,version:"1.0.0" as const}],max_tool_calls:8,max_time_ms:300000});
const reply=()=>({schema_version:2 as const,type:"reply" as const,assistant_message:"Done",rolling_summary:"Done"});
const command=(id:string,input:import("@onepix/agent-contracts").JsonValue={})=>({schema_version:2 as const,type:"command" as const,tool:{id,version:"1.0.0" as const},input,assistant_message:"Use the local resource"});
it.each(["ready", "question", "recover saved audio", "new edit after failure"] as const)("routes a saved soundtrack through local composition within the current request (%s)", async scenario => {
  const {creationIntentGrantSchema} = await import("@onepix/agent-contracts");
  const {FileCreationIntentStore, FileWorkspaceOwnerStore} = await import("@onepix/persistence");
  const {intentDigest, intentNotice} = await import("../../src/utility/task-session/creation-intent.js");
  const f = await localFixture({mode:"plan_review"});
  try {
    const initial = (await f.entry.initializations.get(f.id))!;
    const state = (await f.entry.sessions.get(f.id))!;
    const base = videoCreationDocumentSchema.parse({...creationFixture(), id:state.document.id, revision:1, resource_bindings:[]});
    await f.entry.sessions.reviseDocument({task_session_id:f.id, operation_id:"retained_video", expected_revision:state.revision, document:base});
    const retained = (await f.entry.sessions.get(f.id))!;
    expect(await f.entry.sessions.store.save({...retained, revision:retained.revision+1, session:{...retained.session, current_stage:"final"}},retained.revision)).toBe(true);
    const audio = {id:"saved_music",revision:0};
    const document = videoCreationDocumentSchema.parse({...base, revision:base.revision+1,
      artifacts:[...base.artifacts,{...audio,kind:"audio",digest:"b".repeat(64),dependencies:[],content:{schema_version:1,id:`art_${"b".repeat(26)}`,task_id:"task_music",kind:"audio",digest:"b".repeat(64)}}],
      audio_tracks:[{id:"background", role:"music", locked:false, clips:[{id:"soundtrack", artifact:audio, start_frame:0, duration_frames:600, source_in_frame:0, gain:0.25}]}]});
    const saveSoundtrack = async () => f.entry.sessions.reviseDocument({task_session_id:f.id, operation_id:"save_soundtrack", expected_revision:(await f.entry.sessions.get(f.id))!.revision, document});
    const recoverSavedAudio = scenario === "recover saved audio" || scenario === "new edit after failure";
    if(recoverSavedAudio) await saveSoundtrack();
    const {schema_version:_schema, identity_digest:_identity, created_at:_created, ...original} = initial;
    const metadata = (await f.metadata.get(f.id))!;
    const agent_composition = {schema_version:3 as const, source_selections:{knowledge:[],skills:[]}};
    await f.metadata.save({...metadata, revision:metadata.revision+1, agent_composition},metadata.revision);
    const messages = {
      "ready":"Add background music to the completed video", "question":"Add background music to the completed video",
      "recover saved audio":"Continue creation", "new edit after failure":"Replace the ending with a new scene",
    };
    const proof = {...original, document:recoverSavedAudio?document:base,
      ...(recoverSavedAudio?{retained_final_audio_base:{document_revision:base.revision,document_digest:intentDigest(base)}}:{}),
      operation_id:"soundtrack_intent", user_event_id:"soundtrack_intent", request_digest:intentDigest("soundtrack"),
      initial_message:messages[scenario], original_metadata:metadata, agent_composition, retained_final_composition:true,
      original_owner:{source:"initialization", operation_id:initial.operation_id, identity_digest:initial.identity_digest},
      creation_authorization:{schema_version:1, execution_policy:{mode:"plan_review"}, capabilities:["creation.compose","standard"], budget:{max_calls:2,cost_policy:{kind:"unknown_allowed"}}}};
    const grant = await new FileCreationIntentStore(f.root).save(creationIntentGrantSchema.parse({...proof, schema_version:2, created_at:f.clock.now().toISOString(), identity_digest:intentDigest(proof)}));
    const workspace = vi.spyOn(FileWorkspaceOwnerStore.prototype,"get").mockResolvedValue({original_sha256:initial.identity_digest, scope:{kind:"global"}} as never);
    try {
      await f.entry.controller.send({task_session_id:f.id,event_id:grant.user_event_id,text:grant.initial_message!});
      await f.entry.controller.recordIntent({task_session_id:f.id,operation_id:"activate_soundtrack_intent",text:intentNotice(grant)});
      if(!recoverSavedAudio) await saveSoundtrack();
      f.state.commands = [createCreationComposeCommand()];
      f.state.decide = async () => ({...reply(),planning_intent:scenario === "question" ? "none" : "ready"});
      const result = await f.entry.controller.continue({task_session_id:f.id,continuation_id:"soundtrack_export",model_call_limit:6,tool_call_limit:6,signal:AbortSignal.timeout(80_000)});
      const events = (await f.entry.journal.page(f.id)).items;
      expect(result, JSON.stringify(events.map(event => event.payload))).toMatchObject({status:"yielded",reason:"reply"});
      const compose = events.filter(event => event.payload.type === "model.decision" && event.payload.decision.type === "command" && event.payload.decision.tool.id === "creation.compose");
      const shouldCompose = scenario === "ready" || scenario === "recover saved audio";
      expect(compose).toHaveLength(shouldCompose ? 1 : 0);
      if(shouldCompose) {
        expect(compose[0]?.payload).toMatchObject({decision:{input:{purpose:"export"}}});
        expect(f.turns.at(-1)?.observations).toContainEqual(expect.objectContaining({
          tool:{id:"creation.compose",version:"1.0.0"},status:"failed",output:{reason:"creation_composition_host_unavailable"},
        }));
        expect(events.at(-3)?.payload).toMatchObject({type:"model.decision",decision:{type:"reply",planning_intent:"none"}});
      } else if (scenario === "new edit after failure") {
        expect(events.at(-3)?.payload).toMatchObject({type:"model.decision",decision:{type:"reply",planning_intent:"ready"}});
      }
    } finally { workspace.mockRestore(); }
  } finally { await f.close(); }
},90_000);
it.each(["exact failure", "foreign run", "stale work", "unverified completion"] as const)(
  "projects only the current native outcome into an authorized turn: %s", async condition => {
    const f = await localFixture({mode:"direct"});
    const start = vi.spyOn(f.entry.dependencies.kernel, "startWithAcceptance");
    try {
      const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
      const state = (await f.entry.sessions.get(f.id))!;
      const taskId = `task_${"c".repeat(26)}`, operationId = "native_outcome_operation", now = f.clock.now().toISOString();
      const request = {schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{}};
      const base = creationAdmissionSchema.parse({
        schema_version:2,task_session_id:f.id,task_id:taskId,operation_id:operationId,scope:"global",
        input_revision:state.document.revision,document:state.document,resource_catalog_revision:0,
        request,resources:[],models:[],budget:{max_calls:null,max_cost_microunits:0},estimated_cost:{kind:"unknown"},
        identity_digest:"0".repeat(64),input_digest:hash(request),intent_journal_revision:null,admitted_at:now,
        source:{kind:"direct"},
      });
      const admission = await f.entry.admissions.save({...base,identity_digest:hash(creationAdmissionIdentity(base))});
      if (condition === "stale work") {
        if (state.document.work_kind !== "video") throw Error("Expected a video fixture");
        await f.entry.sessions.reviseDocument({task_session_id:f.id,operation_id:"newer_work",expected_revision:state.revision,
          document:{...state.document,revision:state.document.revision+1,brief:{...state.document.brief,title:"New title"}}});
      }
      const current = (await f.entry.sessions.get(f.id))!;
      expect(await f.entry.sessions.store.save({...current,revision:current.revision+1,operations:[{
        id:operationId,provider_id:"desktop_pipeline",stage:"brief",capability:"standard",
        document_revision:admission.document.revision,input_revision:admission.input_revision,input_digest:admission.input_digest,
        resource_versions:admission.document.resource_bindings,estimated_cost:admission.estimated_cost,authorization:creationAdmissionAuthorization(admission),
        status:"unknown",provider_receipt:taskId,outcome:{status:"unknown",provider_receipt:taskId},
        created_at:now,updated_at:now,dispatched_at:now,
      }]},current.revision)).toBe(true);
      const metadata = (await f.metadata.get(f.id))!;
      await f.metadata.save({...metadata,revision:metadata.revision+1,run_task_ids:[taskId]},metadata.revision);
      const diagnostic = { stage: "prepare_assets", provider: {
        code: "TIMEOUT", correlation_id: `correlation_${"z".repeat(26)}`, phase: "submit", provider_id: "openai-image",
      } };
      const run = taskRunSchema.parse({
        schema_version:1,task_id:taskId,pipeline_id:"standard",pipeline_version:"1.0.0",provider_invocation_scope:"direct",
        created_at:now,updated_at:now,origin:{kind:"creation",task_session_id:condition==="foreign run"?`task_session_${"d".repeat(26)}`:f.id,operation_id:operationId},
        ...(condition==="unverified completion"?{status:"completed"}:
          {status:"failed",error:{code:"PROVIDER_TRANSIENT",retryable:false,diagnostic,message:"Internal message must stay private"}}),
      });
      vi.spyOn(f.entry.dependencies.tasks, "loadRun").mockImplementation(async id => id === taskId ? run : undefined);
      expect((await f.run("native-context",8,8,new AbortController().signal,"What happened with the video?")).status).toBe("yielded");
      expect(f.turns).toHaveLength(1);
      expect(f.turns[0]?.native_outcome).toEqual(condition==="exact failure"?
        {status:"failed",error:{code:"PROVIDER_TRANSIENT",retryable:false,diagnostic}}:condition==="unverified completion"?
          {status:"unknown"}:undefined);
      expect(JSON.stringify(f.turns[0])).not.toContain("Internal message must stay private");
      expect(start).not.toHaveBeenCalled();
      expect((await f.entry.sessions.get(f.id))?.operations).toMatchObject([{id:operationId,status:"unknown"}]);
    } finally { await f.close(); }
  }, 90_000,
);
it("continues an existing task with unused retired resource evidence and preserves its original bytes", async () => {
 const f=await localFixture({policy:localPolicy()});
 try {
  const { recordFileName, writeAgentRecord } = await import("../../../../packages/persistence/src/agent-record-file.js");
  const { readFile } = await import("node:fs/promises");
  const original=(await f.entry.initializations.get(f.id))!;
  const {identity_digest:_digest,created_at,schema_version,...input}=original;
  const scope={kind:"global" as const}, purpose="creation";
  const retainedInput={
   ...input,
   local_tool_policy:{...localPolicy(),resource_mutations:[...localPolicy().resource_mutations,{id:"resources.memory.mutate",version:"1.0.0"}]},
   resource_selection_intent:{schema_version:1,choices:[{
    request:{kind:"default",resource_kind:"memory",purpose},
    observation:{observations:[{slot:{scope,kind:"memory",purpose}}],automatic_context_suppressed:false},
   }],rendering_fallback:null},
  };
  const retained={...retainedInput,created_at,schema_version,identity_digest:createHash("sha256").update(canonicalCreationValue(retainedInput)).digest("hex")};
  const namespace="creation-initializations-v2";
  await writeAgentRecord(f.root,namespace,f.id,retained);
  const path=join(f.root,namespace,recordFileName(f.id));
  const bytes=await readFile(path);
  f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read local state",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}),outputSchema:z.object({}),execute:async()=>({})}];
  expect((await f.run()).status).toBe("yielded");
  expect(f.turns[0]?.tools.map(tool=>tool.tool.id)).toContain("resources.local-read");
  expect(f.turns[0]?.tools.map(tool=>tool.tool.id)).not.toContain("resources.memory.mutate");
  expect(await readFile(path)).toEqual(bytes);
 } finally { await f.close(); }
}, 90_000);
const claimTrialCommand=(decision:ReturnType<typeof command>,trial:{trial_id:string;cases:import("@onepix/persistence").SkillEvaluationTrialAdmission["cases"]},example_id:string,check_id:string)=>{
 const expected=trial.cases.find(item=>item.example_id===example_id&&item.check_id===check_id);if(!expected)throw Error("fixture original controlled case missing");
 return {...decision,skill_trial:{schema_version:1 as const,trial_id:trial.trial_id,example_id,check_id,input_digest:expected.input_digest}};
};
it.each([
 {scope:"off" as const,text:"Find references",pipeline:true},
 {scope:"search" as const,text:"这次不要联网",pipeline:true},
 {scope:"search" as const,text:"只用现有素材重新剪辑",pipeline:false},
])("restricts the model catalog using current research preferences and user instructions ($text)",async({scope,text,pipeline})=>{
 const f=await localFixture({media:true,research:"search",researchScope:scope});
 try{
  const {createCreatorResearchCommands}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-research-commands.js");
  f.state.commands=[...createCreatorResearchCommands({} as factory.CreationResourceExecutionBinding,{creator:async()=>{throw Error("Unexpected research");}}),
    ...["creation.compose","pipeline.execute","creation.asset.analyze"].map(id=>({id,version:"1.0.0",description:id,sideEffect:"local-read" as const,approval:"never" as const,idempotency:"safe" as const,inputSchema:z.object({}),outputSchema:z.object({}),execute:async()=>{throw Error("Unexpected media");}}))];
  expect((await f.run("filtered",8,8,new AbortController().signal,text)).status).toBe("yielded");
  const ids=f.turns[0]!.tools.map(x=>x.tool.id);
  expect(ids).not.toContain("web.search");
  expect(ids).toContain("creation.compose");
  expect(ids.includes("pipeline.execute")).toBe(pipeline);
  expect(ids.includes("creation.asset.analyze")).toBe(pipeline);
 }finally{await f.close();}
});
it("settles the pinned model's quota failure through the DSH conversation once without dispatching a tool",async()=>{
 const f=await localFixture();
 try{
  const {ProviderOperationError}=await import("@onepix/model-ports");
  f.state.decide=async()=>{throw new ProviderOperationError({
    adapter:{id:"onepix.llm",version:"1.0.0"},provider_id:"openai",correlation_id:`correlation_${"a".repeat(26)}`,
    phase:"submit",code:"RATE_LIMITED",detail:"untrusted response",retryable:false,
    rate_limit_diagnostic:{schema_version:1,http_status:429,reason:"quota"},
  });};
  await f.run();
  const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];
  await f.entry.journal.visit(f.id,event=>{events.push(event);});
  expect(f.turns).toHaveLength(1);
  expect(events.filter(row=>row.payload.type==="model.failure").map(row=>row.payload)).toEqual([
    expect.objectContaining({message:"Model request failed: RATE_LIMITED",
      rate_limit:expect.objectContaining({model_id:"model-b",reason:"quota",outcome:"paused",attempt:1})})]);
  expect(events.some(row=>row.payload.type==="model.retry" || row.payload.type==="action.intent")).toBe(false);
  expect(JSON.stringify(events)).not.toContain("untrusted response");
 }finally{await f.close();}
});
it("starts the first model request with admitted host and research commands plus scoped context discovery",async()=>{
 const f=await localFixture({research:"search"});try{
  const {createCreatorResearchCommands}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-research-commands.js");
  const research=createCreatorResearchCommands({} as factory.CreationResourceExecutionBinding,{creator:async()=>{throw Error("No research dispatch in catalog regression");}}).filter(command=>command.id==="web.search");
  f.state.commands=[...Array.from({length:68},(_,index)=>({id:`resources.read-${index}`,version:"1.0.0" as const,description:"Read authorized resource metadata",sideEffect:"local-read" as const,approval:"never" as const,idempotency:"safe" as const,inputSchema:z.object({}).strict(),outputSchema:z.object({}),execute:async()=>({})})),...research];
  expect((await f.run()).status).toBe("yielded");
  expect(f.turns).toHaveLength(1);
  expect(f.turns[0]!.tools).toHaveLength(71);
  expect(f.turns[0]!.tools.filter(tool=>tool.tool.id.startsWith("creation.")).map(tool=>tool.tool.id)).toEqual(expect.arrayContaining(["creation.tools.describe","creation.history.read"]));
  expect(f.turns[0]!.tools.some(tool=>tool.tool.id==="web.search")).toBe(true);
 }finally{await f.close();}
});
it("discovers and executes a real registered read absent from selected Skill permissions",async()=>{
 const f=await localFixture();try{
  let reads=0;f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read local state",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}).strict(),outputSchema:z.object({value:z.string()}),execute:async()=>{reads++;return{value:"original"};}}];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.local-read");
  expect((await f.run()).status).toBe("yielded");expect(reads).toBe(1);expect(f.turns[0]!.tools.map(x=>x.tool.id)).toEqual(["resources.local-read","creation.tools.describe","creation.history.read"]);
 }finally{await f.close();}
});
it("projects the actual three creator media commands into the strict two-command Skill media contract",async()=>{
 const f=await localFixture({media:true});try{
  let originalCommands:string[]=[];
  f.state.commands=[...["creation.compose","pipeline.execute","creation.asset.analyze"].map(id=>({id,version:"1.0.0",description:id,sideEffect:"local-read" as const,approval:"never" as const,idempotency:"safe" as const,inputSchema:z.object({}),outputSchema:z.object({}),execute:async()=>{throw Error("No media dispatch in metadata control");}})),
   {id:"resources.check",version:"1.0.0",description:"Read original Skill grants",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}).strict(),outputSchema:z.object({commands:z.array(z.string())}),execute:async(_input,ctx)=>{
    const original=await f.state.binding!.resolve(ctx,"execute");
    const grants=await f.state.binding!.skillGrants(original);originalCommands=grants.commands.map(ref=>ref.id);
    const runtime=new TaskBoundSkillRuntime({bytesDigest:{digest:async bytes=>createHash("sha256").update(bytes).digest("hex")},resolveGrants:async()=>grants,sources:{readEffectiveSource:async()=>{throw Error("No dependency");}}});
    const snapshot=await runtime.snapshot(original.access,[]);return {commands:snapshot.effect_availability?.media?.commands.map(ref=>ref.id)??[]};
   }}];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.check");
  expect((await f.run()).status).toBe("yielded");
  expect(f.turns.at(-1)?.observations.at(-1)).toMatchObject({status:"succeeded",output:{commands:["creation.compose","pipeline.execute"]}});
  expect(originalCommands).toContain("creation.asset.analyze");
 }finally{await f.close();}
});
it.each([0,300001])("starts unrestricted research after six idle minutes and enforces its original action deadline after %i ms",async elapsed=>{
 const f=await localFixture({research:true,researchUnrestricted:true,policy:defaultCreationLocalToolPolicy});try{
  let dispatched=0,started=false;
  f.state.commands=[{id:"browser.open",version:"1.0.0",description:"Open",sideEffect:"research",approval:"conditional",idempotency:"keyed",inputSchema:z.object({}).strict(),outputSchema:z.object({}),
   execute:async()=>{throw Error("research must use durable reconciliation");},lookup:async()=>undefined,reconcile:async(_input,ctx)=>{try{f.clock.now=()=>new Date(Date.parse("2026-09-09T04:06:00Z")+elapsed);await f.state.binding!.resolve(ctx,"execute");dispatched++;return{status:"succeeded",output:{}};}catch(error){return{status:"failed",output:{reason:error instanceof Error?error.message:"failed"}};}}}];
  f.state.decide=async()=>{if(started)return reply();started=true;f.clock.now=()=>new Date("2026-09-09T04:06:00Z");return command("browser.open");};
  expect((await f.run()).status).toBe("yielded");
  expect(dispatched).toBe(elapsed===0?1:0);
  expect(f.turns.at(-1)?.observations.at(-1)?.status).toBe(elapsed===0?"succeeded":"failed");
 }finally{await f.close();}
});
it.each(["initial","prepared","intent","metadata only","later"] as const)("takes execution selection only from the original grant (%s)",async source=>{
 const f = await localFixture({mode:"direct",delegated:source!=="intent"&&source!=="metadata only"});
 try {
  const {creationIntentGrantSchema} = await import("@onepix/agent-contracts");
  const {FileCreationIntentStore} = await import("@onepix/persistence");
  const {intentDigest,intentNotice} = await import("../../src/utility/task-session/creation-intent.js");
  const initial=(await f.entry.initializations.get(f.id))!;
  const metadata=(await f.metadata.get(f.id))!;
  const agent_composition={schema_version:3 as const,execution_selection:"agent" as const,source_selections:{knowledge:[],skills:[]}};
  // An explicit plan request would pin plan review before the model can choose.
  const message="Prepare the video";
  if(source==="intent"||source==="metadata only")await f.metadata.save({...metadata,revision:metadata.revision+1,agent_composition},metadata.revision);
  if(source==="prepared"||source==="later"){
   const state=(await f.entry.sessions.get(f.id))!;
   const document=videoCreationDocumentSchema.parse({...creationFixture(),id:state.document.id,revision:1,resource_bindings:[]});
   const operation_id=source==="prepared"?"readiness_bind_"+intentDigest(f.id).slice(0,40):"editor_revision";
   await f.entry.sessions.reviseDocument({task_session_id:f.id,operation_id,expected_revision:state.revision,document});
  }
  if(source==="intent"){
   const {schema_version:_schema,identity_digest:_identity,created_at:_created,...original}=initial;
   const state=(await f.entry.sessions.get(f.id))!;
   const document=videoCreationDocumentSchema.parse({...creationFixture(),id:state.document.id,revision:1,resource_bindings:[]});
   await f.entry.sessions.reviseDocument({task_session_id:f.id,operation_id:"existing_draft",expected_revision:state.revision,document});
   const execution_policy={schema_version:1 as const,mode:"direct" as const,submitted_input_revision:1};
   await f.entry.sessions.reviseDocument({task_session_id:f.id,operation_id:"intent_work_"+intentDigest("select_intent").slice(0,40),
     expected_revision:(await f.entry.sessions.get(f.id))!.revision,document:{...document,revision:2}});
   await f.entry.sessions.setPolicy({task_session_id:f.id,operation_id:"new_input",expected_revision:(await f.entry.sessions.get(f.id))!.revision,execution_policy});
   const proof={...original,document,execution_policy,agent_composition,
     operation_id:"select_intent",user_event_id:"select_intent",request_digest:intentDigest("select"),initial_message:message,original_metadata:metadata,
     original_owner:{source:"initialization",operation_id:initial.operation_id,identity_digest:initial.identity_digest},
     creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["standard"],budget:{max_calls:1,cost_policy:{kind:"unknown_allowed"}}}};
   const grant=await new FileCreationIntentStore(f.root).save(creationIntentGrantSchema.parse({...proof,schema_version:2,created_at:f.clock.now().toISOString(),identity_digest:intentDigest(proof)}));
   await f.entry.controller.send({task_session_id:f.id,event_id:grant.user_event_id,text:message});
   await f.entry.controller.recordIntent({task_session_id:f.id,operation_id:"activate_select_intent",text:intentNotice(grant)});
  }else await f.entry.controller.send({task_session_id:f.id,event_id:"initial_message",text:message});
  f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read local state",sideEffect:"local-read",approval:"never",
    idempotency:"safe",inputSchema:z.object({}),outputSchema:z.object({}),execute:async()=>{throw Error("unexpected tool");}}];
  f.state.decide=async()=>({...reply(),planning_intent:"ready"});
  const result=await f.entry.controller.continue({task_session_id:f.id,continuation_id:"select_workflow",model_call_limit:1,tool_call_limit:2,signal:AbortSignal.timeout(80_000)});
  expect(result).toMatchObject({status:"yielded",reason:"reply"});
  expect(f.turns).toHaveLength(1);
  const delegated=source!=="metadata only"&&source!=="later";
  expect(f.turns[0]!.execution_selection).toBe(delegated?"agent":undefined);
  expect((await f.entry.sessions.get(f.id))!.session.execution_policy.mode).toBe(delegated?"plan_review":"direct");
 } finally {await f.close();}
},90_000);

it.each(["allow","deny","disabled","budget"] as const)("gates a scoped tool through the pinned automatic reviewer (%s)",async mode=>{
 const f=await localFixture({parentCalls:mode==="budget"?1:4});
 try {
  const metadata=(await f.metadata.get(f.id))!;
  expect(await f.metadata.save({...metadata,revision:metadata.revision+1,
   agent_composition:{schema_version:3,permission_mode:"auto",source_selections:{skills:[],knowledge:[]}},
  },metadata.revision)).toBe(true);
  const trace:string[]=[];
  const factory=f.open();
  const reviewer:import("@onepix/model-ports").TextGenerationPort={async generate(request) {
    expect(request.prompt).toContain("REVIEW_POLICY");
    expect(request.prompt).toContain("alternate-take");
    trace.push("review");
    return {response_format:"text",response:JSON.stringify({decision:mode,risk:"medium"})} as never;
  }};
  const runtime=f.model.runtime;
  const begin=runtime.beginCreation.bind(runtime), restore=runtime.restoreCreation.bind(runtime);
  vi.spyOn(runtime,"beginCreation").mockImplementation(async (...args)=>{
    const lease=await begin(...args);
    return lease?{...lease,reviewText:reviewer}:undefined;
  });
  vi.spyOn(runtime,"restoreCreation").mockImplementation(async (...args)=>({...await restore(...args),reviewText:reviewer}));
  factory.dependencies.autoReviewEnabled=async()=>mode!=="disabled";
  f.entry.controller.dependencies.runners=factory;
  f.state.commands=[{id:"resources.local-read",version:"1.0.0",description:"Read local state",sideEffect:"local-read",approval:"never",
    idempotency:"safe",inputSchema:z.object({take:z.string()}).strict(),outputSchema:z.object({}),execute:async()=>{trace.push("read");return{};}}];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.local-read",{take:"alternate-take"});
  const result=await f.run();
  expect(trace).toEqual(mode==="allow"?["review","read"]:mode==="deny"?["review"]:[]);
  expect(result).toMatchObject(mode==="allow"?{status:"yielded"}:{status:"blocked",reason:mode==="budget"?"model_budget":"model_authorization_denied"});
  const state=await f.entry.sessions.get(f.id);
  expect(state?.model_calls?.filter(row=>row.kind==="auxiliary")).toHaveLength(trace.length?1:0);
 } finally {await f.close();}
},90_000);

it("shares a two-call task ceiling between the main model and an auxiliary service call",async()=>{
 const f=await localFixture({parentCalls:2});try{
  let mainCalls=0;
  f.state.commands=[{id:"resources.model-check",version:"1.0.0",description:"Evaluate",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}),outputSchema:z.object({}),execute:async()=>{
   const original=(await f.entry.initializations.get(f.id))!;
   await f.entry.reserveModelCall({task_session_id:f.id,call_id:"aux_owned_original",kind:"auxiliary",request_digest:"a".repeat(64),model_digest:"b".repeat(64),estimated_cost:{kind:"unknown"}},original);return{};
  }}];
  f.state.decide=async()=>{mainCalls++;return mainCalls===1?command("resources.model-check"):reply();};
  expect(await f.run()).toMatchObject({status:"blocked",reason:"model_budget"});
  expect(mainCalls).toBe(1);expect((await f.entry.sessions.get(f.id))?.model_calls).toHaveLength(2);
 }finally{await f.close();}
});
it("keeps waiting-review authority current across only its own model accounting revisions",async()=>{
 const f=await localFixture({parentCalls:2});try{
  await f.entry.sessions.submitReview({task_session_id:f.id,operation_id:"review_before_chat",expected_revision:0,stage:"brief",document_revision:0,artifacts:[],summary:"Review"});
  let reads=0;
  f.state.commands=[{id:"resources.read-review",version:"1.0.0",description:"Read",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}),outputSchema:z.object({}),execute:async()=>{reads++;return{};}}];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.read-review");
  expect((await f.run()).status).toBe("yielded");expect(reads).toBe(1);
  expect((await f.entry.sessions.get(f.id))?.model_calls).toHaveLength(2);
  expect((await f.entry.sessions.get(f.id))?.session.phase).toBe("awaiting_review");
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
  expect(f.turns.at(-1)?.observations.at(-1)?.output).toMatchObject({commands:["browser.open","creation.history.read","creation.tools.describe","resources.check"]});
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

async function knowledgeCommands(f: Awaited<ReturnType<typeof localFixture>>, operationId?: Parameters<typeof createResourceAgentCommands>[0]["operationId"]) {
 const isSystemId=()=>false,files=new FileResourceAttachmentStore({root:f.root,isSystemId});
 const common=<T>(kind:ResourceIdentity["kind"],body:z.ZodType<T>)=>({repository:new FileResourceOwnerRepository({root:f.root,kind,body,isSystemId}),admissions:new FileResourceIntentAdmissionStore({root:f.root,kind,body,isSystemId}),isSystemId,digests:{digest:async(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex")}});
 const knowledge=common("knowledge",knowledgeResourceBodySchema),bytesDigest={digest:async(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex")};
 const runtime=new TaskBoundSkillRuntime({bytesDigest,resolveGrants:async()=>undefined,sources:{readEffectiveSource:(context,ref):ReturnType<SkillResourceOwner["readEffectiveSource"]>=>owners.skill.readEffectiveSource(context,ref)}});
 const owners={knowledge:new KnowledgeResourceOwner({...knowledge,files,projections:new FileKnowledgeProjectionStore({root:f.root,files})}),skill:new SkillResourceOwner({...common("skill",skillResourceBodySchema),files,bytesDigest,runtime}),style:new StyleResourceOwner({...common("style",styleProfileBodySchema),files,bytesDigest,validation:new StyleSourceValidator({files,fonts:new StyleFontLoader({packagedRoot:resolve("resources"),files})})})};
 const catalog=new FileResourceCatalog({root:f.root,describe:value=>({...value.metadata,state_revision:value.state.state_revision,status:value.state.status,default_bindings:[...value.defaults],system_protected:false,allowed_operations:[...resourceOperationSchema.options],restrictions:[]})});
 const toolkit=createResourceToolkit({owners,catalog,files});
 f.state.commands=[...createResourceAgentCommands({toolkit,...(operationId?{operationId}:{}),access:async context=>{
  expect(context.task.id).toBe(`agtask_${createHash("sha256").update(canonicalCreationValue(f.id)).digest("hex").slice(0,32)}`);
  const session=await f.metadata.get(f.id);if(!session||session.project_id)throw Error("original task scope changed");
  return{task_scope:{kind:"global"},allow_global:true,allow_global_write:true};},now:()=>f.clock.now().toISOString()})];
 const intent={schema_version:1,action:"create",identity:{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}},fields:{name:"Saved preference",summary:"Concise",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,subtype:"collection",description:"Concise subtitles"},reason:"Save this reusable candidate"};
 return{owners,repository:knowledge.repository,intent};
}
it.each(["direct","plan_review","interactive"] as const)("allows an originally listed real resource mutation in %s without stage confirmation",async mode=>{
 const f=await localFixture({policy:localPolicy(),mode});try{
  const resources=await knowledgeCommands(f);f.state.decide=async turn=>turn.observations.length?reply():command("resources.knowledge.mutate",resources.intent);
  expect((await f.run()).status).toBe("yielded");
  const saved=unwrapResource(await resources.owners.knowledge.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}}));
  expect(saved?.content.metadata.origin).toBe("agent");expect(saved?.state.ref.revision).toBe(0);
  expect(f.turns.at(-1)?.resource_catalog.items).toContainEqual(expect.objectContaining({action:"create",resource_ref:saved!.state.ref}));
  expect(f.turns.at(-1)?.resource_catalog.through_revision).toBeGreaterThan(0);
  expect((await f.entry.initializations.get(f.id))?.local_tool_policy).toEqual(localPolicy());
  f.entry.controller.dependencies.runners=f.open();await f.entry.controller.continue({task_session_id:f.id,continuation_id:"local-turn",model_call_limit:99,tool_call_limit:99,signal:new AbortController().signal});
  expect(unwrapResource(await resources.repository.readPublication({actor:"agent",task_scope:{kind:"global"},allow_global:true},saved!.state.ref))?.actor).toBe("agent");
  expect(unwrapResource(await resources.owners.knowledge.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}}))?.state.ref).toEqual(saved!.state.ref);
 }finally{await f.close();}
});
it.each(["absent","disabled"])("does not grant a resource mutation from Skill permissions when original policy is %s",async variant=>{
 const f=await localFixture(variant==="absent"?{}:{policy:{...localPolicy(),resource_mutations:[]}});try{
  const resources=await knowledgeCommands(f);f.state.skill=skillManifestSchema.parse({...f.skill,execution:{...f.skill.execution,allowed_commands:[...f.skill.execution.allowed_commands,{id:"resources.knowledge.mutate",version:"1.0.0"}]}});
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.knowledge.mutate",resources.intent);
  await f.run();expect(unwrapResource(await resources.owners.knowledge.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}}))).toBeUndefined();
  expect(f.turns.at(-1)?.observations[0]?.status).toBe("failed");
 }finally{await f.close();}
});
it("persists the host policy on a new creator initialization and preserves its exact original replay",async()=>{
 const f=await localFixture();try{
  const service=new CreationTaskSessionService({entry:f.entry,metadata:f.metadata,clock:f.clock,planner:{recoverGenerate:async()=>{throw Error("No planning recovery in this non-planning fixture");},get:async()=>undefined,approve:async()=>{throw Error("unexpected approval");},cancel:async()=>{throw Error("unexpected cancel");},plan:async()=>{throw Error("unexpected planner");},reject:async()=>{throw Error("unexpected rejection");}}});
  const id=`task_session_${"c".repeat(26)}`,request={schema_version:1 as const,task_session_id:id,idempotency_key:`task_session_operation_${"c".repeat(26)}`,display_title:"New creator",output_policy:"global" as const};
  await service.createAgent(request);const original=await f.entry.initializations.get(id);expect(original?.local_tool_policy).toEqual(defaultCreationLocalToolPolicy);
  await service.createAgent(request);expect(await f.entry.initializations.get(id)).toEqual(original);
  const manualId=`task_session_${"m".repeat(26)}`;
  await service.createManual({...request,task_session_id:manualId,idempotency_key:`task_session_operation_${"m".repeat(26)}`,draft:{kind:"motion",prompt:"Animate"},creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["image-to-video"],budget:{max_calls:2,cost_policy:{kind:"bounded",max_cost_microunits:5}}}});
  expect((await f.entry.initializations.get(manualId))?.budget).toEqual({max_calls:2,max_cost_microunits:5,cost_policy:{kind:"bounded",max_cost_microunits:5}});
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
  f.state.decide=async turn=>turn.observations.length===0?{schema_version:2,type:"revise_document",document:{...turn.document,revision:turn.document.revision+1},assistant_message:"Refine the work"}:turn.observations.length===1?command("resources.local-read"):reply();
  expect((await f.run()).status).toBe("yielded");expect(reads).toBe(1);expect(f.turns.at(-1)?.observations.map(x=>x.status)).toEqual(["succeeded","succeeded"]);
 }finally{await f.close();}
});
it("recovers the original keyed resource result after an actual lost command reply after expiry without duplicate mutation",async()=>{
 const f=await localFixture({policy:{...localPolicy(),max_tool_calls:1,max_time_ms:30000}});try{
  const resources=await knowledgeCommands(f);let submitted=0,reconciled=0,lookups=0;
  // Both the execute reply and its immediate readonly receipt lookup are unavailable.
  f.state.commands=f.state.commands.map(def=>def.id!=="resources.knowledge.mutate"?def:{...def,execute:async(input,context)=>{submitted++;await def.execute(input,context);throw Error("lost original reply");},reconcile:async(input,context)=>{reconciled++;return def.reconcile!(input,context);},lookup:async(input,context)=>{lookups++;if(lookups===1)return undefined;return def.lookup!(input,context);}});
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.knowledge.mutate",resources.intent);
  expect((await f.run()).status).toBe("unknown");const before=unwrapResource(await resources.owners.knowledge.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}}));expect(before).toBeDefined();
  f.clock.now=()=>new Date("2026-09-09T04:01:00Z");f.entry.controller.dependencies.runners=f.open();expect((await f.entry.controller.continue({task_session_id:f.id,continuation_id:"local-turn",model_call_limit:99,tool_call_limit:99,signal:new AbortController().signal})).status).toBe("yielded");
  expect(submitted).toBe(1);expect(reconciled).toBe(0);expect(lookups).toBe(2);expect(unwrapResource(await resources.owners.knowledge.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}}))).toEqual(before);
 }finally{await f.close();}
});
it.each(["project","replacement"])("rejects a changed original %s before an already selected local action executes",async fault=>{
 const f=await localFixture({policy:localPolicy()});try{
  const resources=await knowledgeCommands(f);
  f.state.decide=async turn=>{
   if(turn.observations.length)return reply();
   if(fault==="project"){const metadata=(await f.metadata.get(f.id))!;await f.metadata.save({...metadata,revision:metadata.revision+1,project_id:`project_${"a".repeat(26)}`},metadata.revision);}
   else{const original=(await f.entry.initializations.get(f.id))!;await writeAgentRecord(f.root,"creation-initializations-v2",f.id,{...original,local_tool_policy:{...localPolicy(),max_tool_calls:64}});}
   return command("resources.knowledge.mutate",resources.intent);
  };
  await f.run();expect(unwrapResource(await resources.owners.knowledge.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}}))).toBeUndefined();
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
 const f=await localFixture({policy:{...localPolicy(),resource_mutations:[{id:"resources.style.mutate",version:"1.0.0"}]}});try{
  const resources=await knowledgeCommands(f);f.state.skill=skillManifestSchema.parse({...f.skill,execution:{...f.skill.execution,allowed_commands:[{id:"resources.knowledge.mutate",version:"1.0.0"}]}});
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
it.each([
 ["new host",300_001,true],
 ["new host",1_830_000,false],
 ["retained five-minute cap",300_001,false],
 ["shorter original reservation",120_001,false],
] as const)("revalidates a %s local mutation after %i ms against its original deadline",async(kind,elapsed,allowed)=>{
 const host=defaultCreationLocalToolPolicy;
 if(host.schema_version!==2)throw Error("Expected an active-time host policy");
 const policy=kind==="retained five-minute cap"?{...host,max_time_ms:300_000}:
  kind==="shorter original reservation"?{...host,active_time:{...host.active_time,max_dispatch_ms:120_000}}:host;
 const f=await localFixture({policy});try{
  const resources=await knowledgeCommands(f);
  let rejection:unknown;
  f.state.commands=f.state.commands.map(def=>def.id!=="resources.knowledge.mutate"?def:{...def,execute:async(input,context)=>{
   const started=f.clock.now().getTime();
   f.clock.now=()=>new Date(started+elapsed);
   try{await f.state.binding!.resolve(context,"execute");}catch(error){rejection=error;throw error;}
   return def.execute(input,context);
  }});
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.knowledge.mutate",resources.intent);
  const result=await f.run();
  const saved=unwrapResource(await resources.owners.knowledge.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}}));
  if(allowed){expect(saved?.content.body.subtype==="collection"&&saved.content.body.description).toBe("Concise subtitles");expect(result.status).toBe("yielded");}
  else{expect(saved).toBeUndefined();expect(rejection).toMatchObject({message:"creation_local_tool_budget_exhausted"});}
 }finally{await f.close();}
});
it("looks up only the original registered receipt without executing or repairing a missing result",async()=>{
 let executes=0,lookups=0;const ref={id:"resources.knowledge.mutate",version:"1.0.0" as const};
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
  const resources=await knowledgeCommands(f);let submits=0,reconciles=0,lookups=0;
  f.state.commands=f.state.commands.map(def=>def.id!=="resources.knowledge.mutate"?def:{...def,execute:async()=>{submits++;throw Error("transport ended before owner admission");},lookup:async(input,context)=>{lookups++;return def.lookup!(input,context);},reconcile:async(input,context)=>{reconciles++;return def.reconcile!(input,context);}});
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.knowledge.mutate",resources.intent);
  expect((await f.run()).status).toBe("unknown");f.clock.now=()=>new Date("2026-09-09T04:01:00Z");
  const recovered=await f.entry.controller.continue({task_session_id:f.id,continuation_id:"local-turn",model_call_limit:8,tool_call_limit:8,signal:new AbortController().signal});
  expect(recovered.status).toBe("unknown");expect(submits).toBe(1);expect(lookups).toBe(2);expect(reconciles).toBe(0);
  expect(unwrapResource(await resources.owners.knowledge.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}}))).toBeUndefined();
 }finally{await f.close();}
});

it("detects a switched planning profile without replacing the old pin or generating", async () => {
  const {creationModelChangeCheck} = await import("../../src/utility/task-session/creation-runner-factory.js");
  const f=await localFixture();
  try {
    const run={continuation_id:"pinned",model_call_limit:8,tool_call_limit:8};
    const first=await f.open().open((await f.entry.sessions.get(f.id))!,new AbortController().signal,run);
    first.release();
    const original=(await f.entry.initializations.get(f.id))!;
    const binding={task_session_id:f.id,continuation_id:run.continuation_id,original_owner_digest:original.identity_digest};
    const changed=creationModelChangeCheck(f.root,f.model.runtime.selection);
    expect(await changed(binding)).toBe(false);
    const planning=f.model.state.current.agent_defaults.planning!;
    f.model.changeModel();
    expect(await changed(binding)).toBe(true);
    expect(await changed({...binding,model_overrides:{schema_version:2,planning}})).toBe(false);
    const otherProfile=creationModelChangeCheck(f.root,async()=>({...planning,profile_id:"another_profile"}));
    expect(await otherProfile(binding)).toBe(true);
    expect(await creationModelChangeCheck(f.root,async()=>undefined)(binding)).toBe(true);
    expect(f.model.state.generates).toBe(0);
    expect(f.model.state.retains).toBe(f.model.state.releases);
  } finally {await f.close();}
});

it("reduces execution ownership loss to safe retry evidence and excludes caller cancellation", async () => {
  const {executionInterruption}=await import("../../src/utility/task-session/creation-runner-factory.js");
  const {NativeFsGuardClientError}=await import("../../src/native-fs-guard/client.js");
  const loss=new NativeFsGuardClientError("NATIVE_FS_GUARD_EXECUTION_LOST", {
    reason:"helper_exit",heartbeat_gap_ms:6003,next_input_sequence:4,next_output_sequence:3,
  });
  expect(executionInterruption(new Error("cancel"),"model-a")).toBeUndefined();
  expect(executionInterruption(loss,"model-a")).toEqual({schema_version:1,reason:"execution_lease_lost",
    request_status:"not_dispatched",model_id:"model-a",lease_reason:"process_exit",heartbeat_gap_ms:6003});
  expect(executionInterruption(loss,"https://sensitive.invalid")).not.toHaveProperty("model_id");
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
   expect(bound.task_session_id).toBe(f.id);expect(bound.access).toEqual({actor:"agent",task_scope:{kind:"global"},allow_global:true,allow_global_write:false});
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
  const frames:factory.CreationResourceExecution[]=[],errors:unknown[]=[];
  const resources=await knowledgeCommands(f,()=>{const operation=frames.at(-1)?.resource_operation_id;if(!operation)throw Error("Original host mutation operation missing");return operation;});
  let submissions=0,lookups=0,reconciles=0,originalOutput:unknown,recoveredOutput:unknown;
  const lost=Error("reply lost after the real owner committed");
  const initialization=(await f.entry.initializations.get(f.id))!;
  f.state.commands=f.state.commands.map(def=>def.id!=="resources.knowledge.mutate"?def:{...def,
   execute:async(input,context)=>{
    try{
     submissions++;const frame=await f.state.binding!.resolve(context,"execute");frames.push(frame);
     await Promise.resolve();await frame.revalidate();
     expect(frame.phase).toBe("execute");expect(frame.original).toEqual(initialization);expect(frame.model.selection.model_id).toBe("model-b");
     expect(frame.action.timestamp).toBe(f.clock.now().toISOString());expect(frame.request).toEqual(context.request);
     expect(frame.access).toEqual({actor:"agent",task_scope:{kind:"global"},allow_global:true,allow_global_write:false});
     expect(frame.management_evidence).toMatchObject({task_session_id:f.id,message:"Maintain my local resources",digest:createHash("sha256").update("Maintain my local resources").digest("hex")});
     expect(frame.resource_operation_id).toBe(`resource_operation_${createHash("sha256").update(JSON.stringify(["creation-management-v1",f.id,frame.management_evidence!.event_id,frame.management_evidence!.digest,["author","knowledge"]])).digest("hex")}`);
     originalOutput=await def.execute(input,context);await frame.revalidate();
    }catch(error){errors.push(error);throw error;}
    throw lost;
   },
   lookup:async(input,context)=>{
    try{
     lookups++;if(lookups===1)return undefined;const frame=await f.state.binding!.resolve(context,"lookup");frames.push(frame);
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
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.knowledge.mutate",resources.intent);
  const first=await f.run();expect(errors).toEqual([]);expect(first.status).toBe("unknown");expect(frames).toHaveLength(1);
  expect(originalOutput).toMatchObject({status:"ok",value:{receipt:{operation_id:frames[0]!.resource_operation_id,resource_ref:{kind:"knowledge",id:"creator.saved",revision:0}}}});
  const before=unwrapResource(await resources.owners.knowledge.get(frames[0]!.access,{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}}));expect(before).toBeDefined();
  f.clock.now=()=>new Date("2026-09-09T04:01:00Z");f.model.changeModel();f.entry.controller.dependencies.runners=f.open();
  const recovered=await f.entry.controller.continue({task_session_id:f.id,continuation_id:"local-turn",model_call_limit:99,tool_call_limit:99,signal:new AbortController().signal});
  expect(errors).toEqual([]);expect(recovered.status).toBe("yielded");expect(frames).toHaveLength(2);
  expect(submissions).toBe(1);expect(lookups).toBe(2);expect(reconciles).toBe(0);expect(recoveredOutput).toEqual(originalOutput);
  expect(unwrapResource(await resources.owners.knowledge.get(frames[1]!.access,{kind:"knowledge",id:"creator.saved",scope:{kind:"global"}}))).toEqual(before);
  expect(f.turns.at(-1)?.observations[0]?.status).toBe("succeeded");expect(f.model.state.retains).toBe(1);expect(f.model.state.restored).toHaveLength(1);
  const actions:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];
  await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="action.intent")actions.push(event);});
  expect(actions).toContainEqual(frames[0]!.action);
  expect(actions.filter(event=>event.event_id===frames[0]!.action.event_id)).toHaveLength(1);
 }finally{await f.close();}
});

// Real native owners and the packaged knowledge index exercise filesystem I/O.
const nativeResourceFixtureTimeoutMs = 120_000;
const nativeResearchFixtureTimeoutMs = 180_000;

it("routes the real creator through the production full resource consumer without eager effects",async()=>{
 const f=await localFixture({policy:localPolicy()});try{
  const {createCreatorResourceCommands}=await import("../../src/utility/resources/creator-commands.js");
  const {createDesktopCreationResourceSources}=await import("../../src/utility/resources/sources.js");
  const {desktopCreationResourcePolicyKeys}=await import("../../src/utility/resources/creation-access.js");
  const {FsArtifactStore,FsProjectRepository,TaskResourceStore}=await import("@onepix/persistence");
  const {FfmpegRuntimeResolver}=await import("@onepix/media/node");
  const {mkdir,realpath}=await import("node:fs/promises");
  const tasksRoot=join(f.root,"tasks"),planes=join(f.root,"planes");await mkdir(planes);
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root:f.root,resourcesRoot:resolve("resources"),policyKeys:desktopCreationResourcePolicyKeys});
  const contextOwner = sources.knowledge;
  let contextSequence=0;
  const context=()=>({actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:`resource_operation_context_seed_${++contextSequence}`,timestamp:f.clock.now().toISOString()});
  const identity={kind:"knowledge" as const,id:"creator.context",scope:{kind:"global" as const}};
  unwrapResource(await contextOwner.mutate(context(),{schema_version:1,action:"create",identity,fields:{name:"Context",summary:"Original",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,subtype:"collection",description:"Exact creator guidance"},reason:"Save context"}));
  unwrapResource(await contextOwner.mutate(context(),{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Validate context"}));
  const contextRef=unwrapResource(await contextOwner.get(context(),identity))!.state.status.effective_ref!;
  unwrapResource(await contextOwner.mutate(context(),{schema_version:1,action:"set_default",change:{slot:{scope:identity.scope,kind:"knowledge",purpose:"creation"},expected_revision:null,target:contextRef},reason:"Set creator context"}));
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
    for(const kind of ["knowledge","skill","style"])expect(commands.some(def=>def.id===`resources.${kind}.mutate`)).toBe(true);
    return commands.map(def=>({...def,execute:async(input,context)=>{try{
     if(def.id==="resources.knowledge.mutate")await expect(def.execute(input,{...context,request:{...context.request,input:{...intent,reason:"rebound request"}}})).rejects.toThrow(/creation_resource/);
     return await def.execute(input,context);
    }catch(error){failures.push(error);throw error;}}}));
   },verifyArtifact:async()=>{throw Error("No artifact verification");}});
  f.entry.controller.dependencies.runners=open();
  const intent={schema_version:1,action:"create",identity:{kind:"knowledge",id:"consumer.saved",scope:{kind:"global"}},fields:{name:"Concise",summary:"Candidate",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,subtype:"collection",description:"Keep captions concise"},reason:"Save a reusable candidate"};
  f.state.decide=async turn=>{
   if(turn.observations.length===0)return command("resources.knowledge.mutate",intent);
   if(turn.observations.length===1)return command("resources.get",{identity:intent.identity});
   if(turn.observations.length===2){
    const output=z.object({status:z.literal("ok"),value:z.object({metadata:z.object({ref:z.unknown()})})}).parse(turn.observations[1]!.output);
    return command("resources.read",{ref:output.value.metadata.ref as import("@onepix/agent-contracts").JsonValue,offset:0,limit:65536});
   }
   return reply();
  };
  const result=await f.run("full-consumer",8,8,new AbortController().signal,"Save knowledge consumer.saved in my global resource library.");expect(failures).toEqual([]);expect(result.status,JSON.stringify(result)).toBe("yielded");
  expect(f.turns.at(-1)!.observations.map(value=>value.status)).toEqual(["succeeded","succeeded","succeeded"]);
  const saved=unwrapResource(await sources.repositories.knowledge.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},{kind:"knowledge",id:"consumer.saved",scope:{kind:"global"}}));
  expect(saved?.content.body.subtype==="collection"&&saved.content.body.description).toBe("Keep captions concise");
  const contextProofs:unknown[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="model.request")contextProofs.push(event.payload.applied_resources);});
  expect(contextProofs.length).toBeGreaterThan(0);expect(contextProofs.every(proofs=>Array.isArray(proofs)&&proofs.length===1&&JSON.stringify(proofs[0].ref)===JSON.stringify(contextRef))).toBe(true);
  expect(JSON.stringify(contextProofs)).not.toContain("Exact creator guidance");
  expect(JSON.stringify(f.turns.at(-1)!.observations)).toContain("consumer.saved");
  expect(JSON.stringify(f.turns.at(-1)!.observations[2]!.output)).toContain("Keep captions concise");
  expect(renderCalls).toBe(0);expect(f.model.state.generates).toBe(0);expect(id).toBe(0);
 }finally{await f.close();}
},nativeResourceFixtureTimeoutMs);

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
    const files = new ProjectFileService({ ...await productEntryNativeFixture(globalRoot), globalWorkspaceRoot: globalRoot, projects, resources,
      previewProtocol: new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot), globalWorkspaceRoot: globalRoot, projects }),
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
// Seven native operations plus eight durable model decisions take about 58s
// alone; retain headroom for the normal two-worker suite without changing grants.
}, 120000);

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
   await f.entry.controller.send({task_session_id:f.id,event_id:`message-${continuation}`,text:"Validate global skill workspace.trial."});
   const running=f.entry.controller.continue({task_session_id:f.id,continuation_id:continuation,model_call_limit:8,tool_call_limit:8,signal:cancellation.signal});
   pending.add(running);try{return await running;}finally{pending.delete(running);}
  };
  const ownerTimings:{phase:string;elapsed_ms:number;outcome?:string}[]=[],ownerStarted=performance.now();
  const timed=async<T,>(phase:string,run:()=>Promise<T>):Promise<T>=>{
   ownerTimings.push({phase:`${phase}:begin`,elapsed_ms:Math.round(performance.now()-ownerStarted)});
   try{const result=await run();ownerTimings.push({phase:`${phase}:end`,elapsed_ms:Math.round(performance.now()-ownerStarted)});return result;}
   catch(error){ownerTimings.push({phase:`${phase}:error`,elapsed_ms:Math.round(performance.now()-ownerStarted),outcome:error instanceof Error?error.message:String(error)});throw error;}
  };
  const assemblyDiagnostic:import("../../../../packages/node-engine/src/internal/utility/product-entry-assembly-diagnostic.js").ProductEntryAssemblyDiagnostic={
   run:async(stage,operation)=>timed(`assembly.${stage}`,async()=>operation()),
  };
  if(scenario==="passed-history"){
   const readHead=f.entry.journal.readHead.bind(f.entry.journal),visit=f.entry.journal.visit.bind(f.entry.journal),append=f.entry.journal.append.bind(f.entry.journal);
   f.entry.journal.readHead=task=>timed("journal.readHead",()=>readHead(task));
   f.entry.journal.visit=(task,visitor)=>timed("journal.visit",()=>visit(task,visitor));
   f.entry.journal.append=(event,revision)=>timed("journal.append",()=>append(event,revision));
  }
  const deadline=setTimeout(()=>{nativeWorkspaceFixtureFailed=true;console.info("workspace-trial-deadline",JSON.stringify({scenario,ownerTimings}));cancellation.abort(Error("Bounded native trial test expired"));},220000);
  try{
   const root=await realpath(f.root),globalRoot=join(root,"global"),tasksRoot=join(root,"tasks"),leaseRoot=join(root,"leases"),planes=join(root,"planes");
   for(const directory of [globalRoot,leaseRoot,planes])await mkdir(directory);
   const projects=new FsProjectRepository(join(root,"projects")),resources=new TaskResourceStore(tasksRoot);
   const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects}),agentDocuments:{ingest:async()=>{throw Error("unexpected import");},deleteIfOwned:async()=>false},shell:{openPath:async()=>""}});
   const authority=new WorkspaceAuthority({root,tasksRoot,files,now:()=>f.clock.now().getTime(),observeOriginalTrialSetup:(request,signal)=>host.observeOriginalTrialSetup(request,signal),readOriginalTrialSetup:(request,signal)=>host.readOriginalTrialSetup(request,signal),lookupOriginalMutation:(request,signal)=>host.lookup(request,signal),readOriginalMutationBinding:(request,signal)=>host.readOriginalMutationBinding(request,signal)});
   const target=nativeFsGuardTarget(process.platform,process.arch);
   const native=new NativeWorkspaceClient({leaseRoot,resolver:new NativeFsGuardResolver({platform:process.platform,target,executionMode:"development",resourcesRoot:resolve(".cache/native-fs-guard",target)})});
   let physicalWrites=0;
   const nativePort:import("../../src/main/workspace-host.js").NativeWorkspacePort={
    mutate:(request,admit,signal)=>{if(request.operation==="write")physicalWrites++;return timed(`native.${request.operation}`,()=>native.mutate(request,()=>timed("native.admit",admit),signal));},
    lookup:(request,signal)=>timed("native.lookup",()=>native.lookup(request,signal)),
    digest:(request,signal)=>timed("native.digest",()=>native.digest(request,signal)),
    trialSetup:(request,signal)=>timed("native.trialSetup",()=>native.trialSetup(request,signal)),
    reconcile:(request,admit,signal)=>timed("native.reconcile",()=>native.reconcile(request,admit,signal)),
   };
   const operationStore=new FileWorkspaceOperationStore(root);
   const host:InstanceType<typeof WorkspaceHost>=new WorkspaceHost({files,resources,native:nativePort,evidence:{getCompletion:id=>operationStore.getCompletion(id),finishCompletion:(id,receipt,history,setup)=>operationStore.finishCompletion(id,receipt,history,setup),getCompletionRecord:id=>operationStore.getCompletionRecord(id),get:id=>timed("evidence.get",()=>operationStore.get(id)),create:value=>timed("evidence.create",()=>operationStore.create(value))},authenticate:(request,phase,signal)=>timed(`authenticate.${phase}.${(request.command as {operation:string}).operation}`,()=>authority.authenticate(request,phase,signal)),now:()=>f.clock.now().getTime()});
   bridge=new WorkspaceBridgeHost({execute:(request,signal)=>host.execute(request,signal),lookup:(request,signal)=>host.lookup(request,signal),describe:id=>authority.describe(id),skillGrant:id=>authority.skillGrant(id)},"generation_skill_trial");
   const channel=new MessageChannel();bridge.attach(channel.port1);client.attach("generation_skill_trial",channel.port2);
   const workspace=await client.describe(f.id,new AbortController().signal) as {root_id:string;output_prefix:string};
   if(scenario==="unsafe-source"){
    await mkdir(join(globalRoot,"source"));await writeFile(join(globalRoot,"source/brief.txt"),"User source unchanged");await authority.updateGrant(f.id,0,["source"],false);
   }
   if(scenario==="protected"){await mkdir(join(globalRoot,`${workspace.output_prefix}/media`),{recursive:true});await writeFile(join(globalRoot,`${workspace.output_prefix}/media/existing.txt`),"Protected media unchanged");}
   const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:desktopCreationResourcePolicyKeys});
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
   const open=()=>new factory.DesktopCreationRunnerFactory({entry:f.entry,runtime:f.model.runtime,...(scenario==="passed-history"?{assemblyDiagnostic}:{}),skills:{resolve:()=>f.state.skill},workspaceGrant:async id=>{const {schema_version:_version,...grant}=await client.skillGrant(id,new AbortController().signal) as {schema_version:1}&NonNullable<import("@onepix/library-management").SkillRuntimeGrants["effect_availability"]>["workspace"];return grant;},catalogChanges:async(scope,after)=>unwrapResource(await sources.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:async()=>{throw Error("unexpected preview");},commands:async(_state,binding)=>{
    const resourceCommands=await createCreatorResourceCommands({binding:{...binding,validateInput:(...args)=>{preparedInputChecks++;return binding.validateInput(...args);}},sources,entry:f.entry,agentRuntime:f.model.runtime,root,tasksRoot,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),utilityRoot:root,runtime:async()=>{throw Error("unexpected render");},clock:f.clock,artifacts:new FsArtifactStore(tasksRoot,f.clock),resources,projects,publicationSignal:new AbortController().signal,ids:{nextTaskId:()=>`task_${String(++idCounter).padStart(26,"0")}`,nextRenderRequestId:()=>`render_${String(++idCounter).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++idCounter).padStart(26,"0")}`},bridge:{render:async()=>{throw Error("unexpected render");}},workspaceLookup:(request,signal)=>client.lookup(request,signal)});
    const workspaceCommands=createHostWorkspaceCommandDefinitions({execute:async(input,context)=>{const owner=await binding.resolve(context,"execute");await owner.revalidate();return client.execute({session_id:owner.task_session_id,action_id:owner.action.event_id,command:input},context.signal);},lookup:async(input,context)=>{const owner=await binding.resolve(context,"lookup");return client.lookup({session_id:owner.task_session_id,action_id:owner.action.event_id,command:input},context.signal);}});
    return [...resourceCommands,...workspaceCommands].map(def=>({...def,execute:async(input,context)=>{try{if(def.id==="workspace.write")workspaceWrites++;const output=await def.execute(input,context);if(def.id==="resources.skill.trial"){trialPreparations++;if(scenario==="oversized-unknown")throw Error("Original unavailable trial reply lost before journal observation");}return output;}catch(error){failures.push(error instanceof Error?error.stack??String(error):String(error));throw error;}}}));
   }});
   f.entry.controller.dependencies.runners=open();
   const started=performance.now();
   const commandEvidence=async(continuation:string)=>{
    const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];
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
    expect((await runTrial("workspace-initial-pending")).status).toBe("running");
    const pending=await commandEvidence("workspace-initial-pending");
    expect(pending.map(value=>value.status)).toEqual(["succeeded","running"]);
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
   const proofContinuation=scenario==="pending-history"?"workspace-initial-pending":"workspace-skill-trial";
   let result:Awaited<ReturnType<typeof runTrial>>;
   if(scenario==="pending-history"){
    const evidence={type:"user.message" as const,event_id:"workspace-new-proof-after-pending",text:"Validate global skill workspace.trial."};
    await f.entry.controller.send({task_session_id:f.id,event_id:evidence.event_id,text:evidence.text});
    const running=f.entry.controller.continue({task_session_id:f.id,continuation_id:proofContinuation,model_call_limit:8,tool_call_limit:8,signal:cancellation.signal,context_retry:evidence});
    pending.add(running);try{result=await running;}finally{pending.delete(running);}
    expect(result).toMatchObject({status:"yielded",reason:"model_budget"});
    const cursor=(await f.entry.journal.readHead(f.id))!.continuation!;expect(cursor.model_calls).toBe(8);expect(cursor.tool_calls).toBe(8);
   }else result=await runTrial(proofContinuation);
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
    const events=await commandEvidence("workspace-skill-trial");expect(events).toHaveLength(1);expect(events[0]).toMatchObject({status:"failed",output:{schema_version:1,state:"unavailable",ref,issues:["skill_trial_prepared_reply_limit"]}});expect(events[0]?.output).not.toHaveProperty("trial_id");expect(events[0]?.output).not.toHaveProperty("cases");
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
   const allCompleted=await commandEvidence(proofContinuation),completed=scenario==="pending-history"?allCompleted.slice(2):allCompleted;
   if(scenario==="pending-history")expect(allCompleted.slice(0,2).map(value=>value.status)).toEqual(["succeeded","running"]);
   expect(completed.map(value=>value.status)).toEqual(Array(scenario==="pending-history"?6:7).fill("succeeded"));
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
   await f.entry.controller.continue({task_session_id:f.id,continuation_id:proofContinuation,model_call_limit:99,tool_call_limit:99,signal:cancellation.signal});
   expect(workspaceWrites).toBe(1);
   if(scenario==="pending-history"){
    await f.entry.controller.cancel({task_session_id:f.id,operation_id:"close_original_pending_after_new_proof"});
    const historical=(await sources.skillTrials.read({actor:"agent",task_scope:identity.scope,allow_global:true},ref,f.clock.now)).trials;
    expect(historical.find(trial=>trial.trial_id===pendingTrialId)).toMatchObject({state:"closed"});
    expect(historical.find(trial=>trial.trial_id===trialId)).toMatchObject({state:"passed"});expect(workspaceWrites).toBe(1);return;
   }
   const firstTrialId=trialId;
   if(scenario==="passed-history"||scenario==="passed-history-explicit"){
    if(scenario==="passed-history")unwrapResource(await seed.mutate({actor:"user",task_scope:identity.scope,allow_global:true,operation_id:"resource_operation_genuine_method_default",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"set_default",change:{slot:{kind:"skill",scope:identity.scope,purpose:"creation"},expected_revision:null,target:ref},reason:"Use genuinely proved method"}));
    else {const metadata=(await f.metadata.get(f.id))!;await f.metadata.save(taskSessionSchema.parse({...metadata,revision:metadata.revision+1,agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[{...ref,kind:"skill"}]}}}),metadata.revision);}
    let step=0;
    f.state.decide=async turn=>{
     switch(step++){
      case 0:return command("resources.skill.trial",{schema_version:1,ref});
      case 1:trialId=(turn.observations.at(-1)!.output as {trial_id:string}).trial_id;return scenario==="passed-history-explicit"?command("resources.skill.trial.status",{schema_version:1,trial_id:trialId}):command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:current.state.state_revision,trial_id:trialId,reason:"Check a second exact trial without effects"});
      case 2:return scenario==="passed-history-explicit"?reply():command("resources.skill.trial.status",{schema_version:1,trial_id:trialId});
      default:return reply();
     }
    };
    expect((await runTrial("workspace-skill-trial-second")).status).toBe(scenario==="passed-history"?"running":"yielded");
    const secondRequests:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="model.request"&&event.payload.continuation_id==="workspace-skill-trial-second")secondRequests.push(event);});
    const applied=secondRequests[1]?.payload.type==="model.request"?secondRequests[1].payload.applied_resources:[];
    expect(applied.filter(page=>page.ref.id===ref.id&&page.source.kind==="skill_file"&&page.source.path==="SKILL.md")).toHaveLength(1);expect(applied).toContainEqual(expect.objectContaining({ref,trial_id:trialId}));
    const pending=await commandEvidence("workspace-skill-trial-second");expect(pending.map(value=>value.status)).toEqual(scenario==="passed-history-explicit"?["succeeded","succeeded"]:["succeeded","running"]);expect(trialId).not.toBe(firstTrialId);
    if(scenario==="passed-history-explicit")expect(pending.at(-1)?.output).toMatchObject({trial_id:trialId,state:"admitted"});
    else expect(pending.at(-1)?.output).toMatchObject({status:"ok",value:{settlement:"pending",receipt:{result:{validation:"pending"}}}});
    const retainedTrials=(await sources.skillTrials.read({actor:"agent",task_scope:identity.scope,allow_global:true},ref,f.clock.now)).trials;
    expect(retainedTrials.find(trial=>trial.trial_id===trialId)).toMatchObject(scenario==="passed-history-explicit"?{state:"closed",issues:["trial_context_closed"]}:{state:"awaiting_evidence"});expect(retainedTrials.find(trial=>trial.trial_id===firstTrialId)).toMatchObject({state:"passed"});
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
   nativeWorkspaceFixtureFailed=true;await (await import("node:fs/promises")).mkdir(nativeEvidenceRoot(),{recursive:true});const retained=await mkdtemp(join(nativeEvidenceRoot(),`failed-workspace-${scenario}-`));await cp(f.root,retained,{recursive:true,errorOnExist:true});console.info("workspace-trial-failed-evidence",retained);throw error;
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
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:desktopCreationResourcePolicyKeys});
  const identity={kind:"skill" as const,id:"workspace.drift",scope:{kind:"global" as const}};
  const body={schema_version:1 as const,manifest:{schema_version:2 as const,id:identity.id,version:"1.0.0",description:"Write a trial note",capabilities:["text","authoring.workspace"],dependencies:{commands:[{id:"workspace.write",version:"1.0.0"}],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},effect_requirements:{schema_version:1 as const,workspace:{read_operations:[],write_operations:["write" as const],write_scope:"trial-output" as const}},execution:{worker_role:"editor",max_turns:2,max_retries:0,completion_artifact_kinds:["text"]}},markdown:"---\nname: workspace.drift\ndescription: Write a trial note\n---\nUse only original task output.",files:[],resource_dependencies:[],examples:[{id:"note",input:"Write a note",execution:{kind:"effect" as const,schema_version:1 as const,checks:[{id:"note",kind:"workspace" as const,operation:"write" as const,path:"note.txt",readback:false,controlled_input:{schema_version:1 as const,literals:{schema_version:1,operation:"write",text:"Original method proof",expected_sha256:null},references:[{field:"root_id" as const,source:"workspace_root" as const},{field:"path" as const,source:"trial_path" as const,path:"note.txt"}]}}]},criteria:[{id:"note",instruction:"Original host receipt exists",assessment:"deterministic" as const}]}]};
  const seed=new SkillResourceOwner({...sources.ownerDependencies.skill,files:sources.files,bytesDigest:sources.bytesDigest,runtime:{snapshot:async()=>{throw Error("No seed validation");}}});
  const created=unwrapResource(await seed.mutate({actor:"user",task_scope:identity.scope,allow_global:true,operation_id:"resource_operation_seed_workspace_drift",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"create",identity,fields:{name:"Workspace drift",summary:"Original grant",applicability:{stages:[],tags:[],languages:[],condition:""}},body,reason:"Save candidate"}));
  const ref=created.receipt.resource_ref!;let grantRevision=0,trialId="",workspaceCalls=0;const failures:string[]=[];
  let expiredAdmission:import("@onepix/persistence").SkillEvaluationTrialAdmission|undefined;
  f.entry.dependencies.resources={resolve:(task,boundary)=>loadCreationResources({taskSession:task,...boundary,sources:async()=>sources,metadata:f.metadata})};
  f.entry.controller.dependencies.runners=new factory.DesktopCreationRunnerFactory({entry:f.entry,runtime:f.model.runtime,skills:{resolve:()=>f.state.skill},workspaceGrant:async()=>({root_id:"global",grant_id:`grant_${grantRevision}`,revision:grantRevision,revoked:false,output_prefix:"onepix-output/original-task",readable_prefixes:[""],writable_prefixes:["onepix-output/original-task"],protected_prefixes:["onepix-output/original-task/media"],operations:["read","write"]}),catalogChanges:async(scope,after)=>unwrapResource(await sources.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:async()=>{throw Error("No preview");},commands:async(_state,binding)=>[
   ...await createCreatorResourceCommands({binding,sources,entry:f.entry,agentRuntime:f.model.runtime,root,tasksRoot,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),utilityRoot:root,runtime:async()=>{throw Error("No render");},clock:f.clock,artifacts:new FsArtifactStore(tasksRoot,f.clock),resources:new TaskResourceStore(tasksRoot),projects:new FsProjectRepository(join(root,"projects")),publicationSignal:new AbortController().signal,ids:{nextTaskId:()=>`task_${"a".repeat(26)}`,nextRenderRequestId:()=>`render_${"a".repeat(26)}`,nextCorrelationId:()=>`correlation_${"a".repeat(26)}`},bridge:{render:async()=>{throw Error("No render");}}}),
   {id:"workspace.write",version:"1.0.0" as const,description:"Original workspace owner command",sideEffect:"local-write" as const,approval:"conditional" as const,idempotency:"keyed" as const,inputSchema:z.unknown(),outputSchema:z.unknown(),execute:async()=>{workspaceCalls++;throw Error("No trial write was requested");},lookup:async()=>undefined,reconcile:async()=>({status:"unknown" as const,output:null})},
   {id:"workspace.read",version:"1.0.0" as const,description:"Original workspace read command",sideEffect:"local-read" as const,approval:"never" as const,idempotency:"safe" as const,inputSchema:z.unknown(),outputSchema:z.unknown(),execute:async()=>{workspaceCalls++;throw Error("No trial read was requested");}}
  ].map(def=>({...def,execute:async(input,context)=>{try{if(variant==="expired"&&def.id==="resources.skill.trial"){const output=await def.execute(input,context);expiredAdmission=await new (await import("@onepix/persistence")).FileSkillEvaluationTrialStore(root).read((output as Parameters<typeof claimTrialCommand>[1]).trial_id);
   if(!expiredAdmission)throw Error("fixture original trial missing");
   const deadline=expiredAdmission.deadline_at;
   f.clock.now=()=>new Date(deadline);
   return output;}return await def.execute(input,context);}catch(error){failures.push(error instanceof Error?error.stack??String(error):String(error));throw error;}}}))});
  f.state.decide=async turn=>{
   if(turn.observations.length===0)return command("resources.skill.trial",{schema_version:1,ref});
   if(turn.observations.length===1){trialId=(turn.observations[0]!.output as {trial_id:string}).trial_id;if(variant==="expired"){const prepared=turn.observations[0]!.output as Parameters<typeof claimTrialCommand>[1],expected=prepared.cases.find(item=>item.example_id==="note"&&item.check_id==="note");if(!expected)throw Error("fixture original controlled case missing");return claimTrialCommand(command("workspace.write",expected.input),prepared,"note","note");}grantRevision=1;return command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,trial_id:trialId,reason:"Check changed grant"});}
   return reply();
  };
  const result=await f.run(`workspace-${variant}`,8,8,new AbortController().signal,"Validate global skill workspace.drift.");if(variant==="grant-drift")expect(result.status,JSON.stringify({result,failures,observations:f.turns.at(-1)?.observations,journal:(await f.entry.journal.page(f.id,{limit:100})).items.map(item=>item.payload)})).toBe("yielded");
  expect(workspaceCalls).toBe(0);expect(trialId).toMatch(/^trial_/u);
  if(variant==="expired"){
   const retained=await new (await import("@onepix/persistence")).FileSkillEvaluationTrialStore(root).read(trialId);
   expect(retained).toMatchObject({trial_id:trialId,task_session_id:f.id,candidate_ref:ref});
   const decisions:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="model.decision")decisions.push(event);});
   expect(decisions.some(event=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&event.payload.decision.tool.id==="workspace.write")).toBe(true);
   expect(expiredAdmission).toBeDefined();expect(retained).toEqual(expiredAdmission);
   if(!retained)throw Error("fixture original trial missing");
   expect(Date.parse(retained.deadline_at)).toBeLessThanOrEqual(f.clock.now().getTime());
   const expected=retained.cases.find(item=>item.example_id==="note"&&item.check_id==="note");
   if(!expected)throw Error("fixture original controlled case missing");
   expect(expected.input).toEqual({schema_version:1,root_id:"global",operation:"write",path:`onepix-output/original-task/skill-trials/${trialId}/note.txt`,text:"Original method proof",expected_sha256:null});
   const claimed=decisions.find(event=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&event.payload.decision.tool.id==="workspace.write");
   if(claimed?.payload.type!=="model.decision"||claimed.payload.decision.type!=="command")throw Error("fixture original claimed decision missing");
   expect(claimed.payload.decision.tool).toEqual(expected.command);expect(claimed.payload.decision.input).toEqual(expected.input);
   expect(claimed.payload.decision.skill_trial).toEqual({schema_version:1,trial_id:retained.trial_id,example_id:expected.example_id,check_id:expected.check_id,input_digest:expected.input_digest});
   const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>events.push(event));
   const requestId=claimed.payload.request_event_id,request=events.find(event=>event.event_id===requestId);
   if(request?.payload.type!=="model.request")throw Error("fixture original request missing");
   expect(Date.parse(request.timestamp)).toBeGreaterThanOrEqual(Date.parse(retained.deadline_at));
   expect(request.payload.applied_resources.some(page=>page.trial_id===retained.trial_id)).toBe(false);
   const action=events.find(event=>event.payload.type==="action.intent"&&event.payload.decision_event_id===claimed.event_id);
   if(action?.payload.type!=="action.intent")throw Error("fixture original claimed action missing");
   const observed=events.findLast(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===action.event_id);
   expect(observed?.payload).toMatchObject({type:"action.observation",action_event_id:action.event_id,operation_id:action.payload.operation_id,status:"failed",output:{reason:"skill_trial_case_binding_mismatch"}});
   expect(failures).toEqual([]);
   expect((await sources.skillTrials.read({actor:"agent",task_scope:identity.scope,allow_global:true},ref,f.clock.now)).trials.find(trial=>trial.trial_id===trialId)).toMatchObject({state:"closed",issues:["trial_context_closed"]});
   return;
  }
  const current=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:identity.scope,allow_global:true},identity));
  expect(current?.state.status.validation.issues).toContain("grant_revoked: skill trial availability changed");
  expect(current?.state.status.effective_ref).toBeNull();
 }finally{await f.close();}
},90000);

// Opt-in, test-only research2 observation. No authority, extra business read, retry or timer.
type ResearchBoundaryScalar = string | number | boolean | null;
type ResearchBoundarySink = {
  path: string; statusPath: string; identity: { dev: number; ino: number }; statusIdentity: { dev: number; ino: number };
  traceBytes: number; statusBytes: number; records: number; bytes: number; sequence: number; seen: Set<string>;
  captureFailure: string | undefined;
};
let runnerFactoryResearchBoundarySink: ResearchBoundarySink | undefined;
type ResearchBoundaryScope = {
  assessment: "semantic-reuse" | "semantic-budget";
  originalCleanupComplete: boolean; hooksRestored: boolean; captureFinished: boolean;
};
let runnerFactoryResearchBoundaryActiveScope: ResearchBoundaryScope | undefined;
function admitRunnerFactoryResearchBoundaryScope(assessment: string): ResearchBoundaryScope | undefined {
  if (process.env.ONEPIX_RUNNER_FACTORY_BOUNDARY_TRACE !== "1" || (assessment !== "semantic-reuse" && assessment !== "semantic-budget")) return undefined;
  const prior = runnerFactoryResearchBoundaryActiveScope, sink = runnerFactoryResearchBoundarySink;
  if (sink?.captureFailure || (prior && (!prior.originalCleanupComplete || !prior.hooksRestored || !prior.captureFinished))) {
    if (sink && !sink.captureFailure) sink.captureFailure = "scope_admission_blocked";
    try { console.error("runner-factory-boundary-capture-failure", JSON.stringify({ schema_version: 1, assessment, status: "CAPTURE_FAILURE_STOP", reason: "scope_admission_blocked", previous_assessment: prior?.assessment ?? null, original_cleanup_complete: prior?.originalCleanupComplete ?? false, hooks_restored: prior?.hooksRestored ?? false, capture_finished: prior?.captureFinished ?? false })); } catch { /* Admission still fails before any fixture effect. */ }
    throw Error("runner_factory_boundary_scope_admission_failed");
  }
  const scope: ResearchBoundaryScope = { assessment, originalCleanupComplete: false, hooksRestored: false, captureFinished: false };
  runnerFactoryResearchBoundaryActiveScope = scope;
  return scope;
}
function runnerFactoryBoundaryData(value: unknown, path: string): unknown {
  let current = value;
  for (const part of path.split(".")) {
    if (typeof current !== "object" || current === null) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(current, part);
    if (!descriptor || !("value" in descriptor)) return undefined;
    current = descriptor.value;
  }
  return current;
}
function runnerFactoryBoundaryHeaders(values: readonly unknown[]) {
  const headers: Record<string, ResearchBoundaryScalar> = {};
  const ids = /^(?:[a-f0-9]{64}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|(?:task_|agtask_|task_session_|resource_operation_|trial_|semantic_trial_|research_grant_|cmd_|case_|correlation_|continuation_|aux_model_|provider_snapshot_)[a-zA-Z0-9_.:-]{1,128})$/u;
  const status = new Set(["execute", "lookup", "reconcile", "active", "closed", "admitted", "reserved", "dispatched", "completed", "pending", "passed", "failed", "unknown", "succeeded", "unavailable", "committed", "missing", "cancelled", "yielded", "validate", "trial", "ok", "error", "operation_conflict", "revision_conflict", "not_found", "recovery_required", "validation_failed"]);
  const paths = ["task_session_id", "operation_id", "action_event_id", "continuation_id", "trial_id", "grant_id", "task_id", "command_id", "idempotency_key", "input_digest", "intent_digest", "command_digest", "model_digest", "admission_digest", "authorization_digest", "binding_sha256", "request_digest", "digest", "status", "state", "phase", "action", "request.command_id", "request.task_id", "request.idempotency_key", "request.command.id", "command.id", "resource_operation_id", "action.event_id", "action.payload.operation_id", "decision.event_id", "continuation.payload.continuation_id", "binding.operation_id", "binding.task_id", "call.id", "call.request.digest", "error.code", "output.reason"];
  for (const [index, value] of values.slice(0, 4).entries()) {
    if (Object.keys(headers).length >= 10) break;
    if (typeof value === "string" && (ids.test(value) || status.has(value))) headers[`a${index}`] = value;
    if (value instanceof AbortSignal) headers[`a${index}.aborted`] = value.aborted;
    for (const path of paths) {
      if (Object.keys(headers).length >= 10) break;
      const field = runnerFactoryBoundaryData(value, path);
      if (typeof field === "string" && field.length <= 160 && (ids.test(field) || status.has(field) || (path.endsWith("command.id") && /^(?:resources\.|browser\.|web\.)[a-zA-Z0-9_.-]{1,72}$/u.test(field)) || (path === "output.reason" && ["durable_command_reply_unknown", "durable_reconciliation_unknown", "original_research_reply_unavailable"].includes(field)))) headers[`a${index}.${path}`] = field;
    }
  }
  return headers;
}
function runnerFactoryBoundaryError(error: unknown) {
  const name = runnerFactoryBoundaryData(error, "name"), message = runnerFactoryBoundaryData(error, "message"), code = runnerFactoryBoundaryData(error, "code"), stack = runnerFactoryBoundaryData(error, "stack");
  const knownMessages = new Set([
    "Skill evaluation source operation differs", "Skill evaluation original resource admission is missing or changed", "Skill evaluation original resource commit is missing", "Skill evaluation exact source/examples differ", "Skill evaluation original compiled method differs", "Skill evaluation source bytes differ", "Skill evaluation binding conflict", "Skill trial has quarantined evidence", "Skill semantic reference has quarantined evidence", "Original historical evaluation verifier required", "Original semantic task owner differs", "Original semantic parent differs", "Original semantic demand differs", "Original semantic shared reservation differs", "Original semantic shared reservation missing", "Evaluation original response binding differs", "Creator evaluation execution changed", "Research owner fixture deadline"
  ]);
  const knownCodes = new Set(["operation_conflict", "revision_conflict", "not_found", "recovery_required", "validation_failed", "cancelled", "UNAVAILABLE", "INVALID_REQUEST", "ABORT_ERR", "ENOENT", "EACCES", "EPERM"]);
  const known = typeof message === "string" && (knownMessages.has(message) || new Set(["creation_resource_action_changed", "creation_resource_action_mismatch", "creation_resource_authority_mismatch", "creation_resource_command_mismatch", "creation_resource_continuation_mismatch", "creation_resource_deadline_exhausted", "creation_resource_execution_closed", "creation_resource_execution_not_ready", "creation_resource_lookup_unavailable", "creation_resource_original_intent_changed", "creation_resource_original_work_changed", "creation_resource_owner_missing", "creation_resource_reconcile_unavailable", "durable_reconciliation_required", "research_action_inactive", "research_action_missing", "research_action_not_authorized", "research_authority_changed", "research_authorization_required", "research_budget_exhausted", "research_clock_invalid", "research_command_mismatch", "research_cost_not_authorized", "research_deadline_exhausted", "research_decision_missing", "research_import_conflict", "research_import_not_owned", "research_import_receipt_conflict", "research_intent_invalid", "research_intent_missing", "research_intent_owner_changed", "research_intent_user_boundary_invalid", "research_operation_conflict", "research_operation_unavailable", "research_original_grant_conflict", "research_original_identity_conflict", "research_original_intent_changed", "research_original_model_pin_missing", "research_original_work_changed", "research_owner_missing", "research_receipt_conflict", "research_request_missing", "research_running_limit", "research_scope_mismatch", "skill_trial_case_binding_mismatch"]).has(message)) ? message : undefined;
  const frames: string[] = [];
  if (typeof stack === "string") {
    const prefix = `${process.cwd()}/`;
    for (const line of stack.split("\n").slice(1, 24)) {
      const offset = line.indexOf(prefix); if (offset < 0) continue;
      const match = /^(?:packages|apps|tests)\/[a-zA-Z0-9_./-]+\.(?:[cm]?[jt]sx?):\d{1,7}:\d{1,7}/u.exec(line.slice(offset + prefix.length));
      if (match && match[0].length <= 240) frames.push(match[0]);
      if (frames.length === 4) break;
    }
  }
  return { error_type: typeof name === "string" && /^(?:Error|TypeError|RangeError|AggregateError|AbortError|ResourceOwnerError|ResourceStoreFailure|CreationJournalError|AgentTerminalCommandError)$/u.test(name) ? name : error instanceof Error ? "Error" : "non_error_throw", ...(known ? { known_guard: known } : {}), ...(typeof code === "string" && knownCodes.has(code) ? { known_code: code } : {}), repo_frames: frames };
}
function createRunnerFactoryResearchBoundaryTrace(assessment: string, phase: () => string, scope?: ResearchBoundaryScope) {
  const noop = {
    enabled: false, install(_target: object, _key: string, _label: string) {}, checkpoint(_label: string, _error?: unknown) {}, finish(_businessFailed: boolean) {},
    binding(value: factory.CreationResourceExecutionBinding) { return value; }
  };
  if (process.env.ONEPIX_RUNNER_FACTORY_BOUNDARY_TRACE !== "1" || !["semantic-reuse", "semantic-budget"].includes(assessment)) return noop;
  if (scope === undefined || runnerFactoryResearchBoundaryActiveScope !== scope || scope.assessment !== assessment || scope.originalCleanupComplete || scope.captureFinished) {
    const sink = runnerFactoryResearchBoundarySink;
    if (sink && !sink.captureFailure) sink.captureFailure = "scope_identity_invalid";
    try { console.error("runner-factory-boundary-capture-failure", JSON.stringify({ schema_version: 1, assessment, status: "CAPTURE_FAILURE_STOP", reason: "scope_identity_invalid" })); } catch { /* Preserve the explicit admission failure. */ }
    throw Error("runner_factory_boundary_scope_admission_failed");
  }
  const physical = resolve(tmpdir()), path = join(physical, "runner-factory-research-boundary.jsonl"), statusPath = join(physical, "runner-factory-research-boundary.status.jsonl");
  let fd: number | undefined, statusFd: number | undefined;
  try {
    if (realpathSync(physical) !== physical || !lstatSync(physical).isDirectory() || process.env.ONEPIX_RUNNER_FACTORY_BOUNDARY_TRACE_PATH !== path) throw Error("runner_factory_boundary_path_invalid");
    const prior = runnerFactoryResearchBoundarySink;
    if (prior) {
      if (prior.path !== path || prior.captureFailure || prior.seen.has(assessment)) throw Error("runner_factory_boundary_scope_invalid");
      const traceStat = lstatSync(path), statusStat = lstatSync(statusPath);
      if (!traceStat.isFile() || !statusStat.isFile() || traceStat.nlink !== 1 || statusStat.nlink !== 1 || traceStat.dev !== prior.identity.dev || traceStat.ino !== prior.identity.ino || statusStat.dev !== prior.statusIdentity.dev || statusStat.ino !== prior.statusIdentity.ino || traceStat.size !== prior.traceBytes || statusStat.size !== prior.statusBytes) throw Error("runner_factory_boundary_sink_changed");
      fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_NOFOLLOW);
      statusFd = openSync(statusPath, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_NOFOLLOW);
      const openedTrace = fstatSync(fd), openedStatus = fstatSync(statusFd);
      if (openedTrace.dev !== prior.identity.dev || openedTrace.ino !== prior.identity.ino || openedStatus.dev !== prior.statusIdentity.dev || openedStatus.ino !== prior.statusIdentity.ino || openedTrace.size !== prior.traceBytes || openedStatus.size !== prior.statusBytes) throw Error("runner_factory_boundary_sink_changed");
    } else {
      fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
      statusFd = openSync(statusPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
      const traceStat = fstatSync(fd), statusStat = fstatSync(statusFd);
      runnerFactoryResearchBoundarySink = { path, statusPath, identity: { dev: traceStat.dev, ino: traceStat.ino }, statusIdentity: { dev: statusStat.dev, ino: statusStat.ino }, traceBytes: 0, statusBytes: 0, records: 0, bytes: 0, sequence: 0, seen: new Set(), captureFailure: undefined };
    }
  } catch (error) {
    for (const handle of [fd, statusFd]) if (handle !== undefined) try { closeSync(handle); } catch { /* The explicit capture-failure receipt remains authoritative. */ }
    console.error("runner-factory-boundary-capture-failure", JSON.stringify({ schema_version: 1, assessment, status: "CAPTURE_FAILURE_STOP", reason: "sink_initialization", ...runnerFactoryBoundaryError(error) }));
    throw Error("runner_factory_boundary_capture_failed");
  }
  const sink = runnerFactoryResearchBoundarySink!; sink.seen.add(assessment);
  const traceFd = fd!, summaryFd = statusFd!, start = performance.now(), parents = new AsyncLocalStorage<number>();
  const restorations: { target: object; key: string; own: PropertyDescriptor | undefined; wrapper: Function; label: string }[] = [];
  const installed = new WeakMap<object, Set<string>>(), bindings = new WeakMap<factory.CreationResourceExecutionBinding, factory.CreationResourceExecutionBinding>();
  const pending = new Map<number, string>(); let serial = 0, finished = false;
  const fail = (reason: string) => {
    if (sink.captureFailure) return;
    sink.captureFailure = reason;
    try { console.error("runner-factory-boundary-capture-failure", JSON.stringify({ schema_version: 1, assessment, status: "CAPTURE_FAILURE_STOP", reason, records: sink.records, bytes: sink.bytes })); } catch { /* No observation failure may replace a business error. */ }
  };
  const write = (record: Record<string, unknown>, terminal = false) => {
    if (finished || (!terminal && sink.captureFailure)) return;
    try {
      const bytes = Buffer.from(`${JSON.stringify({ schema_version: 1, sequence: sink.sequence + 1, assessment, phase: phase(), elapsed_ms: Math.round(performance.now() - start), ...record })}\n`, "utf8");
      if (bytes.byteLength > 2048 || sink.records >= (terminal ? 8192 : 8190) || sink.bytes + bytes.byteLength > 4 * 1024 * 1024 - (terminal ? 0 : 4096)) { fail("observation_limit"); return; }
      const count = writeSync(terminal ? summaryFd : traceFd, bytes);
      if (count !== bytes.byteLength) { fail("partial_write"); return; }
      sink.sequence++; sink.records++; sink.bytes += count; if (terminal) sink.statusBytes += count; else sink.traceBytes += count;
    } catch { fail("sink_write"); }
  };
  const invoke = <T,>(label: string, original: () => T, args: readonly unknown[]): T => {
    if (finished) return original();
    const call = ++serial, parent_call = parents.getStore();
    try { write({ event: "enter", call, ...(parent_call === undefined ? {} : { parent_call }), boundary: label, headers: runnerFactoryBoundaryHeaders(args) }); } catch { fail("projection"); }
    let result: T;
    try { result = parents.run(call, original); }
    catch (error) { try { write({ event: "sync_throw", call, boundary: label, ...runnerFactoryBoundaryError(error) }); } catch { fail("projection"); } throw error; }
    if (result instanceof Promise) {
      pending.set(call, label);
      // Both synchronous terminal handlers return normally; their observer promise cannot orphan a rejection.
      try { void Promise.prototype.then.call(result,
        (value: unknown) => { try { pending.delete(call); write({ event: "fulfilled", call, boundary: label, headers: runnerFactoryBoundaryHeaders([value]), value_present: value !== undefined }); } catch { fail("projection"); } },
        (error: unknown) => { try { pending.delete(call); write({ event: "rejected", call, boundary: label, ...runnerFactoryBoundaryError(error) }); } catch { fail("projection"); } }); }
      catch { fail("promise_observer"); }
    } else { try { write({ event: "returned", call, boundary: label, headers: runnerFactoryBoundaryHeaders([result]), value_present: result !== undefined }); } catch { fail("projection"); } }
    return result;
  };
  const install = (target: object, key: string, label: string) => {
    if (finished || sink.captureFailure) return;
    if (installed.get(target)?.has(key)) { write({ event: "coverage_shared_target", boundary: label }); return; }
    try {
      const own = Object.getOwnPropertyDescriptor(target, key); let descriptor = own, owner: object | null = target;
      while (!descriptor && (owner = Object.getPrototypeOf(owner)) !== null) descriptor = Object.getOwnPropertyDescriptor(owner, key);
      if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "function" || (own && own.configurable !== true) || (!own && !Object.isExtensible(target))) { fail("hook_not_installable"); return; }
      const original = descriptor.value;
      const wrapper = function(this: unknown, ...args: unknown[]) { return invoke(label, () => Reflect.apply(original, this, args), args); };
      Object.defineProperty(target, key, { ...(own ?? { configurable: true, enumerable: false, writable: true }), value: wrapper });
      const keys = installed.get(target) ?? new Set<string>(); keys.add(key); installed.set(target, keys); restorations.push({ target, key, own, wrapper, label });
      write({ event: "coverage_installed", boundary: label, own_descriptor: own !== undefined });
    } catch { fail("hook_install"); }
  };
  const checkpoint = (label: string, error?: unknown) => { try { write({ event: "checkpoint", boundary: label, pending_calls: pending.size, ...(error === undefined ? {} : runnerFactoryBoundaryError(error)) }); } catch { fail("projection"); } };
  const binding = (value: factory.CreationResourceExecutionBinding): factory.CreationResourceExecutionBinding => {
    const previous = bindings.get(value); if (previous) return previous;
    // Only the registration binding is delegated. Its ORIGINAL frozen execution result/revalidate function remain untouched.
    const observed = Object.freeze<factory.CreationResourceExecutionBinding>({
      validateInput(command, input) { return invoke("binding.validateInput", () => value.validateInput(command, input), [command, input]); },
      resolve(context, phase) { return invoke("binding.resolve", () => value.resolve(context, phase), [context, phase]); },
      skillGrants(execution) { return invoke("binding.skillGrants", () => value.skillGrants(execution), [execution]); }
    });
    bindings.set(value, observed); write({ event: "coverage_binding_delegate", boundary: "binding.resolve/skillGrants/validateInput", frozen_execution_unchanged: true }); return observed;
  };
  const finish = (businessFailed: boolean) => {
    if (finished) return;
    let hooksRestored = true;
    for (const entry of restorations.slice().reverse()) {
      try {
        if (Object.getOwnPropertyDescriptor(entry.target, entry.key)?.value !== entry.wrapper) { hooksRestored = false; fail("hook_restore_conflict"); continue; }
        if (entry.own) Object.defineProperty(entry.target, entry.key, entry.own); else if (!Reflect.deleteProperty(entry.target, entry.key)) { hooksRestored = false; fail("hook_restore_delete"); continue; }
        write({ event: "coverage_restored", boundary: entry.label });
      } catch { hooksRestored = false; fail("hook_restore"); }
    }
    scope.hooksRestored = hooksRestored;
    if (!scope.originalCleanupComplete) fail("original_cleanup_incomplete");
    write({ event: "scope_closed", status: sink.captureFailure ? "CAPTURE_FAILURE_STOP" : "OBSERVATION_CLOSED", capture_failure: sink.captureFailure ?? null, business_failed: businessFailed, original_cleanup_complete: scope.originalCleanupComplete, hooks_restored: scope.hooksRestored, installed_hooks: restorations.length, pending_calls: pending.size, pending_terminals: pending.size ? "UNKNOWN_AFTER_SCOPE_CUTOFF" : "ALL_OBSERVED", pending_first_eight: [...pending].slice(0, 8), pending_list_complete: pending.size <= 8, total_records_before_status: sink.records, total_bytes_before_status: sink.bytes }, true);
    finished = true;
    let handlesClosed = true;
    for (const handle of [traceFd, summaryFd]) try { closeSync(handle); } catch { handlesClosed = false; fail("sink_close"); }
    scope.captureFinished = handlesClosed;
    if (sink.captureFailure && !businessFailed) throw Error("runner_factory_boundary_capture_failed");
  };
  write({ event: "scope_opened", observation_only: true, record_limit: 8192, per_record_utf8_limit: 2048, aggregate_byte_limit: 4 * 1024 * 1024, record_summary_reserve: 4096 });
  return { enabled: true, install, checkpoint, binding, finish };
}

it.each(["deterministic","semantic","semantic-reuse","semantic-budget","semantic-unknown","unrelated","swapped","wrong-claim","visual","unknown","failed-mixed","failed-semantic"] as const)("validates a prospective research method with %s criteria from the original Main receipt",async assessment=>{
 const researchBoundaryScope=admitRunnerFactoryResearchBoundaryScope(assessment);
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
 let researchTrace=createRunnerFactoryResearchBoundaryTrace("off",()=>phase),traceBusinessFailed=false;
 const deadline=setTimeout(()=>{researchTrace.checkpoint("owner_deadline_before_abort");console.info("research-fixture-deadline",JSON.stringify({assessment,phase,elapsed_ms:Math.round(performance.now()-started)}));cancellation.abort(Error("Research owner fixture deadline"));},nativeResearchFixtureTimeoutMs-10_000);
 const runResearch=async(continuation:string,tools=8,models=8)=>{phase=continuation;const original=f.run(continuation,tools,models,cancellation.signal,"Validate global skill research.trial.");originals.add(original);try{return await original;}finally{originals.delete(original);}};
 try{
  researchTrace=createRunnerFactoryResearchBoundaryTrace(assessment,()=>phase,researchBoundaryScope);
  if(researchTrace.enabled){
   const {FileSkillEvaluationAttemptStore,FileSkillEvaluationTrialStore,FileSkillEvaluationTaskOwner}=await import("@onepix/persistence");
   const {DesktopSkillEvaluationCalls}=await import("../../../../packages/node-engine/src/internal/utility/resources/skill-evaluation-calls.js");
   const {CreationAuxiliaryModelCalls}=await import("../../../../packages/agent-execution/src/creation-auxiliary-model-calls.js");
   researchTrace.install(f,"run","fixture.run");
   researchTrace.install(AgentCommandRegistry.prototype,"execute","registry.execute.before_unknown");
   researchTrace.install(AgentCommandRegistry.prototype,"executeCreation","registry.executeCreation");
   researchTrace.install(AgentCommandRegistry.prototype,"lookupCreation","registry.lookupCreation");
   researchTrace.install(SkillResourceOwner.prototype,"mutate","skillOwner.mutate");
   researchTrace.install(f.entry.sessions,"get","entry.sessions.get");
   researchTrace.install(f.entry.journal,"readHead","entry.journal.readHead");
   researchTrace.install(f.entry.journal,"visit","entry.journal.visit");
   researchTrace.install(FileSkillEvaluationAttemptStore.prototype,"findAdmission","attempt.findAdmission");
   researchTrace.install(FileSkillEvaluationAttemptStore.prototype,"read","attempt.read");
   researchTrace.install(FileSkillEvaluationAttemptStore.prototype,"findCall","attempt.findCall");
   researchTrace.install(FileSkillEvaluationTrialStore.prototype,"read","trial.read");
   researchTrace.install(FileSkillEvaluationTrialStore.prototype,"readSemanticReference","trial.readSemanticReference");
   researchTrace.install(FileSkillEvaluationTaskOwner.prototype,"verify","historicalTask.verify");
   researchTrace.install(DesktopSkillEvaluationCalls.prototype,"readOriginalCompleted","calls.readOriginalCompleted");
   researchTrace.install(TaskResourceStore.prototype,"resolve","taskResource.resolve");
   researchTrace.install(CreationAuxiliaryModelCalls.prototype,"lookup","auxiliary.lookup");
  }
  const root=await realpath(f.root),tasksRoot=join(root,"tasks"),planes=join(root,"planes");await mkdir(planes);
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:desktopCreationResourcePolicyKeys});
  if(researchTrace.enabled){
   researchTrace.install(sources.ownerDependencies.skill.admissions,"readOriginal","source.admissions.readOriginal");
   researchTrace.install(sources.ownerDependencies.skill.repository,"lookupOperation","source.repository.lookupOperation");
   researchTrace.install(sources.ownerDependencies.skill.repository,"readRevision","source.repository.readRevision");
   researchTrace.install(sources.repositories.skill,"get","source.repository.get");
  }
  const identity={kind:"skill" as const,id:"research.trial",scope:{kind:"global" as const}};
  const failedCheck=assessment==="failed-mixed"||assessment==="failed-semantic";
  const body={schema_version:1 as const,manifest:{schema_version:2 as const,id:identity.id,version:"1.0.0",description:"Read a public source",capabilities:["text"],dependencies:{commands:[{id:"browser.open",version:"1.0.0"}],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},effect_requirements:{schema_version:1 as const,research:{network:{kind:"public_only" as const},actions:["browser.open" as const]}},execution:{worker_role:"researcher",max_turns:4,max_retries:0,completion_artifact_kinds:["text"]}},markdown:"---\nname: research.trial\ndescription: Read a public source\n---\nOpen and cite a public page.",files:[],resource_dependencies:[],examples:[{id:"public-page",input:"Read the original page",execution:{kind:"effect" as const,schema_version:1 as const,checks:[...(assessment==="failed-mixed"?[{id:"failure",kind:"research" as const,action:"browser.open" as const,min_sources:1,controlled_input:{schema_version:1 as const,literals:{schema_version:1,url:"https://example.com/"},references:[]}}]:[]),{id:"source",kind:"research" as const,action:"browser.open" as const,min_sources:1,controlled_input:{schema_version:1 as const,literals:{schema_version:1,url:assessment==="failed-mixed"?"https://example.com/evidence":"https://example.com/"},references:[]}},...(assessment==="swapped"?[{id:"second",kind:"research" as const,action:"browser.open" as const,min_sources:1,controlled_input:{schema_version:1 as const,literals:{schema_version:1,url:"https://example.com/swapped"},references:[]}}]:[])]},criteria:[...(assessment==="failed-mixed"?[{id:"failure",instruction:"The first page opens",assessment:"deterministic" as const}]:[]),{id:"source",instruction:assessment==="visual"?"The screenshot visibly shows a blue heading.":"A retained public page provenance is present.",assessment:assessment==="deterministic"||assessment==="unknown"||assessment==="unrelated"||assessment==="swapped"||assessment==="wrong-claim"?"deterministic" as const:"semantic" as const,...(assessment==="deterministic"||assessment==="unknown"||assessment==="unrelated"||assessment==="swapped"||assessment==="wrong-claim"?{}:{evidence_modality:assessment==="visual"?"visual" as const:"text" as const})},...(assessment==="swapped"?[{id:"second",instruction:"The second exact declared page is observed",assessment:"deterministic" as const}]:[])]}]};
  const seed=new SkillResourceOwner({...sources.ownerDependencies.skill,files:sources.files,bytesDigest:sources.bytesDigest,runtime:{snapshot:async()=>{throw Error("seed validation is not allowed");}}});
  const created=unwrapResource(await seed.mutate({actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_seed_research_skill",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"create",identity,fields:{name:"Research trial",summary:"Public page",applicability:{stages:[],tags:[],languages:[],condition:""}},body,reason:"Save candidate"}));
  const ref=created.receipt.resource_ref!,store=new FileCreationResearchStore(root,f.clock),authority=new CreatorResearchAuthority(root);
  const observation={schema_version:1,page:{schema_version:1,canonical_url:"https://example.com/",content_digest:"1".repeat(64),links:[],page_id:`page_${"a".repeat(32)}`,retrieved_at:f.clock.now().toISOString(),text:"Original public evidence",title:"Example"},observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1},viewport:{width:800,height:600,device_scale_factor:1},elements:[]};
  let physical=0;const main=new CreatorResearchHost({authority,store,clock:f.clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{physical++;if(failedCheck&&physical===1)throw Error("Original page unavailable before dispatch");await context.consume({network_requests:1,bytes:128});if(assessment==="unknown"){context.markDispatched();throw Error("Original browser reply lost");}return observation;}}});
  if(researchTrace.enabled){researchTrace.install(main,"lookup","main.research.lookup");researchTrace.install(authority,"resolve","main.research.authority.resolve");researchTrace.install(store,"lookup","main.research.store.lookup");researchTrace.install(store,"get","main.research.store.get");}
  const transport={creator:async(request:Parameters<typeof main.lookup>[0],phase:"lookup"|"dispatch",signal:AbortSignal)=>phase==="lookup"?main.lookup(request):main.execute(request,signal)};
  f.entry.dependencies.resources={resolve:(task,boundary)=>loadCreationResources({taskSession:task,...boundary,sources:async()=>sources,metadata:f.metadata})};
  let idCounter=0,trialId="",semanticCalls=0;
  const agentRuntime={restoreSkillEvaluation:async (...args:Parameters<typeof f.model.runtime.restoreSkillEvaluation>)=>{const lease=await f.model.runtime.restoreSkillEvaluation(...args);return {...lease,text_generation:{generate:async(_request:Parameters<typeof lease.text_generation.generate>[0])=>{semanticCalls++;if(assessment==="semantic-unknown")throw Error("Original semantic call transport interrupted after dispatch");return {response_format:"json" as const,response:{checks:[{id:"source",passed:true,evidence:"The original page identifies its canonical public URL and observed text."}]},adapter:{id:"openai-compatible" as const,version:"1.0.0" as const},diagnostics:[],usage:{input_tokens:50,output_tokens:20,total_tokens:70}};}}};}};
  f.entry.controller.dependencies.runners=new factory.DesktopCreationRunnerFactory({entry:f.entry,runtime:f.model.runtime,skills:{resolve:()=>f.state.skill},catalogChanges:async(scope,after)=>unwrapResource(await sources.catalog.changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:async()=>{throw Error("unexpected preview");},commands:async(_state,binding)=>[
   ...await createCreatorResourceCommands({binding:researchTrace.binding(binding),sources,entry:f.entry,agentRuntime,root,tasksRoot,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(planes),utilityRoot:root,runtime:async()=>{throw Error("unexpected render");},clock:f.clock,artifacts:new FsArtifactStore(tasksRoot,f.clock),resources:new TaskResourceStore(tasksRoot),projects:new FsProjectRepository(join(root,"projects")),publicationSignal:new AbortController().signal,ids:{nextTaskId:()=>`task_${String(++idCounter).padStart(26,"0")}`,nextRenderRequestId:()=>`render_${String(++idCounter).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(++idCounter).padStart(26,"0")}`},bridge:{render:async()=>{throw Error("unexpected render");}},researchLookup:(request,signal)=>transport.creator(request,"lookup",signal)}),
   ...createCreatorResearchCommands(researchTrace.binding(binding),transport as never)]});
  f.state.decide=async turn=>{
   if(turn.observations.length===0)return command("resources.skill.trial",{schema_version:1,ref});
   if(turn.observations.length===1){trialId=(turn.observations[0]!.output as {trial_id:string}).trial_id;const claimed=claimTrialCommand(command("browser.open",{schema_version:1,url:assessment==="swapped"?"https://example.com/swapped":"https://example.com/"}),turn.observations[0]!.output as Parameters<typeof claimTrialCommand>[1],"public-page",assessment==="failed-mixed"?"failure":"source");return assessment==="unrelated"?command("browser.open",{schema_version:1,url:"https://example.com/unrelated"}):assessment==="wrong-claim"?{...claimed,skill_trial:{...claimed.skill_trial,input_digest:"0".repeat(64)}}:claimed;}
   if(assessment==="failed-mixed"&&turn.observations.length===2)return claimTrialCommand(command("browser.open",{schema_version:1,url:"https://example.com/evidence"}),turn.observations[0]!.output as Parameters<typeof claimTrialCommand>[1],"public-page","source");
   if(turn.observations.length===(assessment==="failed-mixed"?3:2))return command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,trial_id:trialId,reason:"Validate original research"});
   return reply();
  };
  if(assessment==="swapped"||assessment==="wrong-claim"){
   expect((await runResearch("research-skill-trial",8,8)).status).toBe("running");
   const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>events.push(event));
   const decision=events.find(event=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&event.payload.decision.tool.id==="browser.open"),action=events.find(event=>event.payload.type==="action.intent"&&event.payload.decision_event_id===decision?.event_id);
   expect(action?.payload.type).toBe("action.intent");expect(events.findLast(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===action?.event_id)?.payload).toMatchObject({status:"failed",output:{reason:assessment==="swapped"?"skill_trial_case_input_mismatch":"skill_trial_case_binding_mismatch"}});
   expect(events.findLast(event=>event.payload.type==="action.observation")?.payload).toMatchObject({status:"running",output:{status:"ok",value:{settlement:"pending",receipt:{result:{validation:"pending"}}}}});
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
   const beforeClosed:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="action.intent")beforeClosed.push(event);});
   await f.entry.controller.continue({task_session_id:f.id,continuation_id:"research-skill-trial",model_call_limit:8,tool_call_limit:8,signal:new AbortController().signal}).catch(()=>undefined);
   const afterClosed:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="action.intent")afterClosed.push(event);});
   expect(afterClosed).toEqual(beforeClosed);expect(physical).toBe(1);expect(semanticCalls).toBe(0);
   return;
  }
  expect(result.status,JSON.stringify(result)).toBe(assessment==="semantic-unknown"||assessment==="unrelated"?"running":"yielded");expect(physical).toBe(assessment==="failed-mixed"?2:1);expect(semanticCalls).toBe(assessment==="semantic"||assessment==="semantic-reuse"||assessment==="semantic-unknown"?1:0);
  const researchEvents:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];
  await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="action.observation"&&event.payload.continuation_id==="research-skill-trial")researchEvents.push(event);});
  expect(researchEvents.map(value=>value.payload.type==="action.observation"?value.payload.status:"wrong")).toEqual(assessment==="failed-mixed"?["succeeded","failed","succeeded","succeeded"]:failedCheck?["succeeded","failed","succeeded"]:assessment==="semantic-unknown"||assessment==="unrelated"?["succeeded","succeeded","running"]:["succeeded","succeeded","succeeded"]);
  const validated=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},identity));
  expect(validated?.state.status.validation.state).toBe(assessment==="visual"||assessment==="semantic-budget"||assessment==="semantic-unknown"||assessment==="unrelated"?"pending":failedCheck?"failed":"passed");
  if(failedCheck){expect((await sources.skillTrials.read({actor:"agent",task_scope:{kind:"global"},allow_global:true},ref,f.clock.now)).trials[0]?.issues).toContain("Example public-page did not pass all declared criteria");expect(validated?.state.status.effective_ref).toBeNull();expect(validated?.state.status.validation.issues).toContain("Example public-page did not pass all declared criteria");expect(researchEvents[1]?.payload.type==="action.observation"?researchEvents[1].payload.output:undefined).toMatchObject({reason:"research_operation_failed"});}
  if(assessment==="unrelated"){
   const decisions:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="model.decision")decisions.push(event);});
   expect(decisions.find(event=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&event.payload.decision.tool.id==="browser.open")?.payload).toMatchObject({decision:{input:{url:"https://example.com/unrelated"}}});
   expect(decisions.some(event=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&event.payload.decision.skill_trial!==undefined)).toBe(false);
   expect(researchEvents[2]?.payload.type==="action.observation"?researchEvents[2].payload.output:undefined).toMatchObject({status:"ok",value:{settlement:"pending",receipt:{result:{validation:"pending"}}}});
   expect((await sources.skillTrials.read({actor:"agent",task_scope:{kind:"global"},allow_global:true},ref,f.clock.now)).trials[0]).toMatchObject({state:"awaiting_evidence",issues:["skill_trial_original_validation_unavailable"]});expect(validated?.state.status.effective_ref).toBeNull();
   await f.entry.controller.cancel({task_session_id:f.id,operation_id:"cancel_unrelated_effect_trial"});
   expect((await sources.skillTrials.read({actor:"agent",task_scope:{kind:"global"},allow_global:true},ref,f.clock.now)).trials[0]).toMatchObject({state:"closed",issues:["skill_trial_original_validation_unavailable","trial_context_closed"]});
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
   if(assessment==="semantic-unknown"){
    expect(validated?.state.status.effective_ref).toBeNull();
    const beforeTools=(await f.entry.sessions.get(f.id))!.tool_calls;
    const replay=await f.entry.controller.continue({task_session_id:f.id,continuation_id:"research-skill-trial",model_call_limit:8,tool_call_limit:8,signal:cancellation.signal});
    expect(replay.status).toBe("unknown");expect(semanticCalls).toBe(beforeCalls);expect(physical).toBe(1);expect((await f.entry.sessions.get(f.id))!.tool_calls).toEqual(beforeTools);
    const afterReserves:unknown[]=[];let replayObservation:import("@onepix/agent-contracts").CreationJournalEventV2|undefined;
    await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="auxiliary.model.reserve")afterReserves.push(event);if(event.payload.type==="action.observation")replayObservation=event;});expect(afterReserves).toEqual(beforeReserves);
    expect(replayObservation?.payload).toMatchObject({type:"action.observation",status:"unknown",output:{reason:"creation_active_time_reservation_missing"}});
    await f.entry.controller.cancel({task_session_id:f.id,operation_id:"cancel_unknown_semantic_trial"});expect((await f.entry.journal.readHead(f.id))?.continuation?.status).toBe("cancelled");return;
   }
   let laterStep=0;f.state.decide=async()=>laterStep++===0?command("resources.skill.mutate",{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:validated!.state.state_revision,trial_id:trialId,reason:"Read original semantic proof in a later continuation"}):reply();
   const later=await runResearch("research-skill-proof-read",8,8);expect(later.status).toBe("yielded");
   expect(laterStep).toBe(2);
   const laterEvents:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{if("continuation_id" in event.payload&&event.payload.continuation_id==="research-skill-proof-read")laterEvents.push(event);});
   const laterAction=laterEvents.find(event=>event.payload.type==="action.intent"),laterObservation=laterEvents.findLast(event=>event.payload.type==="action.observation");
   expect(laterAction?.payload.type).toBe("action.intent");expect(laterObservation?.payload).toMatchObject({type:"action.observation",action_event_id:laterAction!.event_id,status:"succeeded"});
   const laterSource=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},identity))!;
   expect(laterSource.state.status.validation.state).toBe(assessment==="semantic-reuse"?"passed":"pending");
   expect(semanticCalls).toBe(beforeCalls);expect(physical).toBe(1);
   const afterReserves:unknown[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="auxiliary.model.reserve")afterReserves.push(event);});expect(afterReserves).toEqual(beforeReserves);
  }
 }catch(error){
  traceBusinessFailed=true;researchTrace.checkpoint("body_throw_before_abort",error);
  cancellation.abort();await Promise.allSettled([...originals]);await (await import("node:fs/promises")).mkdir(nativeEvidenceRoot(),{recursive:true});const retained=await mkdtemp(join(nativeEvidenceRoot(),`failed-research-${assessment}-`));await cp(f.root,retained,{recursive:true,errorOnExist:true});console.info("research-failed-original-evidence",JSON.stringify({assessment,phase,retained,elapsed_ms:Math.round(performance.now()-started)}));throw error;
 }finally{try{clearTimeout(deadline);cancellation.abort();await Promise.allSettled([...originals]);await f.close();if(researchBoundaryScope)researchBoundaryScope.originalCleanupComplete=true;}catch(error){traceBusinessFailed=true;researchTrace.checkpoint("cleanup_throw",error);throw error;}finally{researchTrace.finish(traceBusinessFailed);}}
},nativeResearchFixtureTimeoutMs);

it.each(["normal","raw-recovery","redacted","redacted-recovery"] as const)("proves the protected web-research method through original creator search with %s and exposes the exact ready source",async mode=>{
 const recovering=mode.endsWith("recovery"),redacted=mode.startsWith("redacted");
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
 const deadline=setTimeout(()=>cancellation.abort(Error("Protected research fixture deadline")),nativeResearchFixtureTimeoutMs-10_000);
 const track=async<T,>(original:Promise<T>)=>{originals.add(original);try{return await original;}finally{originals.delete(original);}};
 try{
  const root=await realpath(f.root),tasksRoot=join(root,"tasks"),planes=join(root,"planes");await mkdir(planes);
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:desktopCreationResourcePolicyKeys});
  const identity={kind:"skill" as const,id:"web-research",scope:{kind:"global" as const}};
  const before=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},identity))!;
  const ref=before.state.ref,store=new FileCreationResearchStore(root,f.clock),authority=new CreatorResearchAuthority(root);
  let physical=0;
  const resultPage={schema_version:1 as const,provider_id:"tavily",query:"onePix public evidence",fetched_at:f.clock.now().toISOString(),page_digest:"a".repeat(64),results:[{result_id:`source_${"b".repeat(16)}`,canonical_url:"https://example.com/",title:"Example",snippet:redacted?"Original source https://example.com/media?token=synthetic-sensitive-snippet":"Original public source",published_at:null}]};
  const main=new CreatorResearchHost({authority,store,clock:f.clock,search:{pinConnectors:async ids=>ids.map(id=>({connector_id:id,credential_version:"11111111-1111-4111-8111-111111111111",adapter_version:"1.0.0" as const})),searchPinned:async(pins,_request,_signal,consume)=>{expect(pins.map(pin=>pin.connector_id)).toEqual(["tavily"]);await consume?.({network_requests:1,bytes:128});physical++;return resultPage;}},browser:{perform:async()=>{throw Error("unexpected browser")}}});
  let researchError:unknown,changedDefaults=false,lostReply=recovering;const rawRequests:unknown[]=[];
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
  if(recovering){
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
  const terminal:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>terminal.push(event));
  const actions=terminal.filter(event=>event.payload.type==="action.intent"&&event.payload.continuation_id==="protected-web-research-trial");expect(actions).toHaveLength(3);
  expect(actions.map(action=>terminal.findLast(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===action.event_id)?.payload).map(value=>value?.type==="action.observation"?value.status:undefined)).toEqual(["succeeded","succeeded","succeeded"]);
  expect(f.turns.at(-1)?.observations[2]?.output,JSON.stringify(f.turns.at(-1)?.observations)).toMatchObject({state:"passed"});
  const after=unwrapResource(await sources.repositories.skill.get({actor:"agent",task_scope:{kind:"global"},allow_global:true},identity))!;
  expect(after.content).toEqual(before.content);expect(after.state.status.effective_ref).toEqual(ref);
  const {executeSettingsResource}=await import("../../src/utility/resources/settings-service.js");
  const settingsContext={actor:"user" as const,task_scope:identity.scope,allow_global:true,operation_id:"resource_operation_read_proved_method",timestamp:f.clock.now().toISOString()};
  const settings=await executeSettingsResource({host:sources,context:settingsContext,check:async()=>{},action:{kind:"get",identity}});
  expect(settings.kind).toBe("get");if(settings.kind==="get"){expect(settings.descriptor).toMatchObject({ref,status:{validation:{state:"passed"},effective_ref:ref},system_protected:true});expect(settings).toMatchObject({skill_trials:[{trial_id:trialId,candidate_ref:ref,state:"passed",evidence:[{command:"web.search",status:"succeeded"}]}]});}
  const receipt=unwrapResource(await new FileSystemResourceAvailabilityStore(root).get({ref,policy_key:desktopCreationResourcePolicyKeys.skill}));
  expect(receipt?.skill_proof).toMatchObject({trial_id:trialId,task_session_id:f.id,candidate_ref:ref});
  const original=await f.entry.initializations.get(f.id);expect(original).toBeDefined();
  const grantId=`research_grant_${createHash("sha256").update(canonicalCreationValue({task:f.id,owner:{kind:"initialization",operation_id:original!.operation_id,identity_digest:original!.identity_digest}})).digest("hex")}`;
  expect((await store.get(grantId))?.usage.network_requests).toBe(1);
  if(redacted){
   const events=(await f.entry.journal.page(f.id,{limit:100})).items;
   expect(JSON.stringify(events)).not.toContain("synthetic-sensitive-snippet");
   expect(resultPage.results[0]!.snippet).toContain("synthetic-sensitive-snippet");
  }
  if(recovering)return;
  const owner=new SkillResourceOwner({...sources.ownerDependencies.skill,files:sources.files,bytesDigest:sources.bytesDigest,runtime:{snapshot:async()=>{throw Error("Default assignment must not evaluate or grant a Skill");}}});
  unwrapResource(await owner.mutate({actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_packaged_method_default",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"set_default",change:{slot:{scope:{kind:"global"},kind:"skill",purpose:"creation"},expected_revision:null,target:ref},reason:"Use the proved method"}));
  let laterDecisions=0;f.state.decide=async()=>laterDecisions++?reply():command("web.search",{schema_version:1,query:"onePix public evidence"});
  const used=await track(f.run("protected-web-research-use",8,8,cancellation.signal));
  expect(used.status,JSON.stringify(used)).toBe("yielded");expect(physical).toBe(2);
  const later:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="model.request"&&event.payload.continuation_id==="protected-web-research-use")later.push(event);});
  expect(later.length).toBeGreaterThan(0);
  expect(later[0]?.payload.type==="model.request"?later[0].payload.applied_resources:[]).toContainEqual(expect.objectContaining({ref,source:{kind:"skill_file",path:"SKILL.md"}}));
  expect(later[0]?.payload.type==="model.request"?later[0].payload.applied_resources.some(page=>page.trial_id!==undefined):true).toBe(false);
  const newId=`task_session_${"n".repeat(26)}`,newDocument={...(await f.entry.sessions.get(f.id))!.document,id:"later-no-research-work"};
  await f.entry.controller.create({operation_id:"new_original_without_research_grant",task_session_id:newId,kind:"agent",display_title:"No research grant",output_policy:"global",scope:"global",document:newDocument,execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:2,max_cost_microunits:0},local_tool_policy:defaultCreationLocalToolPolicy});
  await f.metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:newId,kind:"agent",phase:"draft",revision:0,created_at:f.clock.now().toISOString(),updated_at:f.clock.now().toISOString(),display_title:"No research grant",output_policy:"global",agent_session_ids:[],run_task_ids:[]}),null);
  const beforeNoGrant=physical;f.state.decide=async()=>reply();
  const unavailable=await track(f.entry.controller.continue({task_session_id:newId,continuation_id:"later-method-without-grant",model_call_limit:8,tool_call_limit:8,signal:cancellation.signal}));expect(unavailable.status).toBe("yielded");expect(physical).toBe(beforeNoGrant);
  const newRequests:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(newId,event=>{if(event.payload.type==="model.request")newRequests.push(event);});
  expect(newRequests).toHaveLength(1);const requestPayload=newRequests[0]!.payload;if(requestPayload.type!=="model.request")throw Error("Missing new task model context");
  expect(requestPayload.applied_resources.some(page=>page.ref.kind==="skill")).toBe(true);expect(requestPayload.resource_context_issues).toContain("skill:execution_unavailable:method guidance is readable; actual actions require current task grants");
  const metadata=await f.metadata.get(newId);expect(metadata).toBeDefined();await f.metadata.save(taskSessionSchema.parse({...metadata!,revision:metadata!.revision+1,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[{...ref,kind:"skill"}]}}}),metadata!.revision);
  const refused=await track(f.entry.controller.continue({task_session_id:newId,continuation_id:"explicit-method-without-grant",model_call_limit:8,tool_call_limit:8,signal:cancellation.signal}));expect(refused).toMatchObject({status:"yielded"});expect(physical).toBe(beforeNoGrant);
  const afterRefusal:unknown[]=[];await f.entry.journal.visit(newId,event=>{if(event.payload.type==="model.request")afterRefusal.push(event);});expect(afterRefusal).toHaveLength(2);
  await f.entry.controller.cancel({task_session_id:newId,operation_id:"cancel_explicit_unavailable_method"});

 }catch(error){cancellation.abort();await Promise.allSettled([...originals]);await (await import("node:fs/promises")).mkdir(nativeEvidenceRoot(),{recursive:true});const retained=await mkdtemp(join(nativeEvidenceRoot(),`failed-protected-research-${mode}-`));await cp(f.root,retained,{recursive:true,errorOnExist:true});console.info("protected-research-failed-evidence",retained);throw error;}finally{clearTimeout(deadline);cancellation.abort();await Promise.allSettled([...originals]);await f.close();}
},nativeResearchFixtureTimeoutMs);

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
      await projects.create({ schema_version: 1, project_id, root_path, root_identity: await (await productEntryNativeFixture(globalRoot)).nativeSource.root(root_path), display_name, created_at: f.clock.now().toISOString(), updated_at: f.clock.now().toISOString() });
    }
    const resources = new TaskResourceStore(tasksRoot);
    const files = new ProjectFileService({ ...await productEntryNativeFixture(globalRoot), globalWorkspaceRoot: globalRoot, projects, resources,
      previewProtocol: new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot), globalWorkspaceRoot: globalRoot, projects }),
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
}, nativeResourceFixtureTimeoutMs);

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
  f.state.decide=async()=>{turns++;if(turns===1){f.clock.now=()=>new Date("2026-09-09T04:06:00Z");return {schema_version:2,type:"command",assistant_message:"Research",tool:{id:"browser.open",version:"1.0.0"},input:{schema_version:1,url:"https://example.com/"}};}return {schema_version:2,type:"reply",assistant_message:"Used source evidence",rolling_summary:"Researched"};};
  expect((await f.run()).status).toBe("yielded");expect(calls).toBe(1);expect(f.turns.at(-1)?.tools.some(tool=>tool.tool.id==="browser.open")).toBe(true);
 }finally{await f.close();}
});


it("restores research receipts with the original creator model and resource proof after defaults change",async()=>{
 const originalPage=sourcePage("Original source preference","knowledge"),originalProof=creationAppliedResourceProof(originalPage);
 const source:{research:true;resources:typeof originalProof[];researchScope?:"off"}={research:true,resources:[originalProof]};
 const f=await localFixture(source);try{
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
  source.researchScope="off";
  f.model.changeModel();currentPage={...sourcePage("Replacement current preference","knowledge"),ref:{...originalPage.ref,revision:1,digest:"c".repeat(64)}};
  f.clock.now=()=>new Date("2026-09-09T04:06:00Z");main=new CreatorResearchHost({...options,authority:new CreatorResearchAuthority(f.root),store:new FileCreationResearchStore(f.root,f.clock)});f.entry.controller.dependencies.runners=f.open();
  expect((await f.entry.controller.continue({task_session_id:f.id,continuation_id:"research-restart",model_call_limit:8,tool_call_limit:8,signal:new AbortController().signal})).status).toBe("yielded");
  expect(f.turns.at(-1)?.tools.map(tool=>tool.tool.id)).not.toContain("browser.open");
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


it("shows original creator resource commits through current typed Settings projections", async () => {
  const { installCleanupNativeEvidence, runCleanupOwnerOperation } = await import("../../../../tests/support/configuration-cleanup-native-evidence.js");
  const evidence = await installCleanupNativeEvidence("creator-current-settings");
  let fixture: Awaited<ReturnType<typeof localFixture>> | undefined;
  await runCleanupOwnerOperation(evidence, async signal => {
    const kinds = ["knowledge", "skill", "style"] as const;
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
    const sources = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal, root: f.root, resourcesRoot: resolve("resources"), policyKeys: desktopCreationResourcePolicyKeys });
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
      knowledge: { schema_version: 1, subtype: "collection", description: "Original creator research collection" },
      skill: { schema_version: 1, manifest: { schema_version: 2, id: "cleanup.creator.skill", version: "1.0.0", description: "Keep source facts concise", capabilities: ["script.edit"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 2, max_retries: 0, completion_artifact_kinds: ["script"] } }, markdown: "---\nname: cleanup.creator.skill\ndescription: Keep source facts concise\n---\nPreserve exact source facts.", files: [], resource_dependencies: [], examples: [{ id: "facts", input: "Shorten one sentence", criteria: [{ id: "preserve", instruction: "Preserve the source facts" }] }] },
      style: source().body,
    };
    const identities = kinds.map(kind => ({ kind, id: `cleanup.creator.${kind}`, scope: { kind: "global" as const } }));
    f.state.decide = async turn => {
      const index = turn.observations.length;
      if (index === kinds.length * 3) return reply();
      const kindIndex = Math.floor(index / 3), kind = kinds[kindIndex]!, identity = identities[kindIndex]!;
      if (index % 3 === 0) return command(`resources.${kind}.mutate`, JSON.parse(JSON.stringify({ schema_version: 1, action: "create", identity, fields, body: bodies[kind], reason: "Save this original creator candidate" })));
      if (index % 3 === 1) return command("resources.get", { identity });
      const output = z.object({ status: z.literal("ok"), value: z.object({ receipt: z.object({ resource_ref: z.unknown() }) }) }).parse(turn.observations[kindIndex * 3]!.output);
      return command("resources.read", { ref: output.value.receipt.resource_ref as import("@onepix/agent-contracts").JsonValue, offset: 0, limit: 65_536 });
    };
    const result = await f.run("supported-original-candidates", 9, 10, signal, "Save a knowledge collection, skill and style to my resource library.");
    expect(result.status, JSON.stringify(result)).toBe("yielded");
    expect(f.turns).toHaveLength(10);
    const observations = f.turns.at(-1)!.observations;
    expect(observations).toHaveLength(9);
    expect(observations.every(item => item.status === "succeeded")).toBe(true);
    const context = { actor: "user" as const, task_scope: { kind: "global" as const }, allow_global: true, operation_id: "resource_operation_settings_projection_read", timestamp: f.clock.now().toISOString() };
    const settings = [];
    for (const [index, kind] of kinds.entries()) {
      signal.throwIfAborted();
      const receipt = z.object({ status: z.literal("ok"), value: z.object({ receipt: z.object({ resource_ref: z.unknown() }) }) }).parse(observations[index * 3]!.output).value.receipt;
      const get = await executeSettingsResource({ host: sources, context, action: { kind: "get", identity: identities[index]! }, check: async () => signal.throwIfAborted() });
      if (get.kind !== "get" || !get.descriptor) throw Error("Original creator Settings descriptor missing");
      expect(get.descriptor.ref).toEqual(receipt.resource_ref);
      expect(get.descriptor.origin).toBe("agent");
      const list = await executeSettingsResource({ host: sources, context, action: { kind: "list", resource_kind: kind, query: fields.name, lifecycle: "live" }, check: async () => signal.throwIfAborted() });
      if (list.kind !== "list") throw Error("Settings list unavailable");
      expect(list.page.items).toEqual(expect.arrayContaining([expect.objectContaining({ ref: receipt.resource_ref, origin: "agent" })]));
      const read = await executeSettingsResource({ host: sources, context, action: { kind: "read", page: { ref: get.descriptor.ref, offset: 0, limit: 65_536 } }, check: async () => signal.throwIfAborted() });
      if (read.kind !== "read") throw Error("Settings source read unavailable");
      expect(JSON.parse(read.page.text)).toEqual(bodies[kind]);
      settings.push({ kind, receipt, get, list, read });
    }
    const events: import("@onepix/agent-contracts").CreationJournalEventV2[] = [];
    await f.entry.journal.visit(f.id, event => events.push(event));
    expect(events.filter(event => event.payload.type === "action.intent")).toHaveLength(9);
    expect(renderCalls).toBe(0);
    expect(f.model.state.generates).toBe(0);
    await writeFile(join(evidence.path, "creator-settings-proof.json"), JSON.stringify({ task_session_id: f.id, original_policy: policy, parent_calls: 13, continuation: { model_calls: 10, tool_calls: 9 }, settings, events }, null, 2) + "\n");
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
   const grant=await new FileCreationIntentStore(f.root).save(creationIntentGrantSchema.parse({...input,schema_version:2,created_at:f.clock.now().toISOString(),identity_digest:intentDigest(input)}));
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

it("admits waiting-review maintenance against its own durable conversation and original model pin", async () => {
 const f=await localFixture({policy:localPolicy()});try {
  const resources=await knowledgeCommands(f);let requests=0;
  f.state.commands=f.state.commands.map(def=>({...def,execute:async(input,context)=>{const original=await f.state.binding!.resolve(context,"execute");await original.revalidate();expect(original.action.payload).toMatchObject({type:"action.intent",conversation_id:expect.any(String)});requests++;return def.execute(input,context);}}));
  f.state.decide=async()=>({schema_version:2,type:"submit_review",assistant_message:"Review script",stage:"brief",document_revision:0,artifacts:[],summary:"Pending script"});
  expect((await f.run()).status).toBe("awaiting_review");
  const before=await f.entry.sessions.get(f.id), pin=await new FileCreationModelPinStore({root:f.root,modelSchema:creationModelIdentitySchema}).get({task_session_id:f.id,continuation_id:"local-turn",original_owner_digest:(await f.entry.initializations.get(f.id))!.identity_digest});
  f.state.decide=async turn=>turn.observations.some(row=>row.tool.id==="resources.knowledge.mutate")?reply():command("resources.knowledge.mutate",resources.intent);
  await f.entry.controller.send({task_session_id:f.id,event_id:"waiting-maintenance",text:"Save caption guidance as knowledge without changing the pending script."});
  f.entry.controller.dependencies.runners=f.open();
  const result=await f.entry.controller.continue({task_session_id:f.id,continuation_id:"local-turn",model_call_limit:8,tool_call_limit:8,signal:new AbortController().signal});
  expect(result).toMatchObject({status:"yielded",reason:"reply"});expect(requests).toBe(1);
  const originalCalls=before!.model_calls??[];expect(originalCalls).toHaveLength(1);
  const mainCall=expect.objectContaining({kind:"main",model_digest:originalCalls[0]!.model_digest,estimated_cost:{kind:"unknown"},created_at:f.clock.now().toISOString()});
  const actions:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="action.intent"&&event.payload.conversation_id)actions.push(event);});expect(actions).toHaveLength(1);
  const toolCall={call_id:`tool_${actions[0]!.event_id}`,request_digest:createHash("sha256").update(canonicalCreationValue(command("resources.knowledge.mutate",resources.intent))).digest("hex"),created_at:f.clock.now().toISOString()};
  expect(await f.entry.sessions.get(f.id)).toEqual({...before,revision:before!.revision+3,model_calls:[...originalCalls,mainCall,mainCall],tool_calls:[...(before!.tool_calls??[]),toolCall]});
  expect(f.turns.at(-1)!.observations).toContainEqual(expect.objectContaining({tool:{id:"resources.knowledge.mutate",version:"1.0.0"},status:"succeeded"}));
  expect(await new FileCreationModelPinStore({root:f.root,modelSchema:creationModelIdentitySchema}).get({task_session_id:f.id,continuation_id:"local-turn",original_owner_digest:(await f.entry.initializations.get(f.id))!.identity_digest})).toEqual(pin);
 }finally{await f.close();}
});

it("performs Main-owned research at a pending review with the same original journal and research ledger",async()=>{
 const f=await localFixture({research:true});try{
  const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js"),{CreatorResearchHost}=await import("../../src/main/creator-research-host.js"),{FileCreationResearchStore}=await import("@onepix/persistence"),{createCreatorResearchCommands}=await import("../../src/utility/task-session/creation-research-commands.js");
  const authority=new CreatorResearchAuthority(f.root),store=new FileCreationResearchStore(f.root,f.clock);let performed=0;
  const main=new CreatorResearchHost({authority,store,clock:f.clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{await context.consume({network_requests:1,bytes:24});context.markDispatched();performed++;return {text:"Original researched content",source_url:"https://example.com/"};}}});
  f.state.commands=[...createCreatorResearchCommands({validateInput:(...args)=>f.state.binding!.validateInput(...args),resolve:(...args)=>f.state.binding!.resolve(...args),skillGrants:(...args)=>f.state.binding!.skillGrants(...args)},{creator:(request,phase,signal)=>phase==="lookup"?main.lookup(request).then(value=>value??null):main.execute(request,signal)})];
  f.state.decide=async()=>({schema_version:2,type:"submit_review",stage:"brief",document_revision:0,artifacts:[],summary:"Pending",assistant_message:"Review script"});
  expect((await f.run()).status).toBe("awaiting_review");const before=await f.entry.sessions.get(f.id);
  f.state.decide=async turn=>turn.observations.some(row=>row.tool.id==="browser.open")?reply():command("browser.open",{schema_version:1,url:"https://example.com/"});
  await f.entry.controller.send({task_session_id:f.id,event_id:"research-waiting",text:"Read the source page without changing the pending script."});
  const result=await f.entry.controller.continue({task_session_id:f.id,continuation_id:"local-turn",model_call_limit:8,tool_call_limit:8,signal:new AbortController().signal});
  expect(result,JSON.stringify(result)).toMatchObject({status:"yielded"});expect(performed).toBe(1);
  const originalCalls=before!.model_calls??[];expect(originalCalls).toHaveLength(1);
  const mainCall=expect.objectContaining({kind:"main",model_digest:originalCalls[0]!.model_digest,estimated_cost:{kind:"unknown"},created_at:f.clock.now().toISOString()});
  const actions:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{if(event.payload.type==="action.intent"&&event.payload.conversation_id)actions.push(event);});expect(actions).toHaveLength(1);
  const toolCall={call_id:`tool_${actions[0]!.event_id}`,request_digest:createHash("sha256").update(canonicalCreationValue(command("browser.open",{schema_version:1,url:"https://example.com/"}))).digest("hex"),created_at:f.clock.now().toISOString()};
  expect(await f.entry.sessions.get(f.id)).toEqual({...before,revision:before!.revision+3,model_calls:[...originalCalls,mainCall,mainCall],tool_calls:[...(before!.tool_calls??[]),toolCall]});
  expect(f.turns.at(-1)!.observations).toContainEqual(expect.objectContaining({status:"succeeded",output:{text:"Original researched content",source_url:"https://example.com/"}}));
 }finally{await f.close();}
});


it("routes v2 media to its original media allowance without charging a local dispatch reservation", async()=>{
 const f=await localFixture({policy:defaultCreationLocalToolPolicy,media:true});try{
  const original=(await f.entry.initializations.get(f.id))!;
  const {parseCreationDecision}=await import("@onepix/agent-contracts");
  const selection={profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible",model_id:"controlled"};
  const input=createStandardInput({schema_version:2,mode:"fixed",text:"Original input",title:"Original title",split_mode:"line",speech:{mode:"direct",selection},text_selection:selection,visual:{mode:"none"}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)})});
  f.state.commands=[createPipelineCommandDefinition({start:async()=>{throw Error("registry media bypass");}})];
  const decision=parseCreationDecision({schema_version:2,type:"command",tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input},assistant_message:"Use the authorized original media scope"});
  f.state.decide=async turn=>turn.observations.length?reply():decision;
  await f.run("original-media-time");
  // This fixture has no workspace owner. The unchanged media owner must still
  // reject it after local-time admission, before any media effect.
  expect(f.turns.at(-1)?.observations.at(-1)).toMatchObject({status:"failed",output:{reason:"creation_stage_workspace_owner_unavailable"}});
  const cursor=(await f.entry.journal.readHead(f.id))!.continuation!;
  expect(cursor.tool_calls).toBe(1);expect(cursor.execution_time!.reservations.every(row=>row.kind==="model")).toBe(true);
  expect((await f.entry.sessions.get(f.id))!.operations).toHaveLength(0);
  expect(await f.entry.initializations.get(f.id)).toEqual(original);
  expect(original.budget).toEqual({max_calls:null,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}});
  expect(original.creation_authorization!.budget).toEqual({max_calls:1,cost_policy:{kind:"bounded",max_cost_microunits:0}});
 }finally{await f.close();}
});

it("keeps the original user request anchored in following creator turns after internal notices",async()=>{
 const f=await localFixture();try{
  f.state.commands=[createPipelineCommandDefinition({async start(){throw Error("unexpected effect");}})];
  await f.entry.controller.send({task_session_id:f.id,event_id:"original-request",text:"Use short sentences in this draft."});
  await f.entry.controller.recordIntent({task_session_id:f.id,operation_id:"internal-notice",text:"Internal notice."});
  expect((await f.entry.controller.continue({
   task_session_id:f.id,continuation_id:"local-turn",model_call_limit:8,tool_call_limit:8,signal:new AbortController().signal,
  })).status).toBe("yielded");
  const turn=f.turns.at(-1)!;
  expect(turn.messages).toContainEqual({role:"user",text:"Use short sentences in this draft.",previews:[]});
  expect(turn.current_user_request?.text).toBe("Use short sentences in this draft.");
 }finally{await f.close();}
});


// Same-execution projection controls. Original 77-case source above is unchanged.
import { vi as projectionVi } from "vitest";
function projectionReadCommand(execute: import("@onepix/agent-execution").AgentCommandDefinition<unknown, unknown>["execute"]): import("@onepix/agent-execution").AgentCommandDefinition<unknown, unknown> {
 return {id:"resources.projection-read",version:"1.0.0",description:"Read under original resource authority",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}).strict(),outputSchema:z.object({value:z.string()}).strict(),execute,lookup:async()=>undefined};
}
it("[agent-perf] uses one immutable journal projection per resource resolution without caching revalidation",async()=>{
 const f=await localFixture();const samples:{phase:string;heads:number;snapshots:number;visits:number;sessions:number;frozen:boolean}[]=[];let failure:unknown;
 try{
  f.state.commands=[projectionReadCommand(async(_input,context)=>{
   const originalHead=f.entry.journal.readHead,originalSnapshot=f.entry.journal.snapshot,originalState=f.entry.sessions.get;
   let heads=0,snapshots=0,visits=0,sessions=0,frozen=true;
   const headSpy=projectionVi.spyOn(f.entry.journal,"readHead").mockImplementation((...args)=>{heads++;return originalHead.call(f.entry.journal,...args);});
   const visitSpy=projectionVi.spyOn(f.entry.journal,"visit");
   const snapshotSpy=projectionVi.spyOn(f.entry.journal,"snapshot").mockImplementation(async id=>{
    snapshots++;
    const value=await originalSnapshot.call(f.entry.journal,id);
    frozen&&=Object.isFrozen(value.events)&&value.events.every(event=>Object.isFrozen(event)&&Object.isFrozen(event.payload));
    return value;
   });
   const stateSpy=projectionVi.spyOn(f.entry.sessions,"get").mockImplementation((...args)=>{sessions++;return originalState.call(f.entry.sessions,...args);});
   const record=(phase:string)=>{visits=visitSpy.mock.calls.length;visitSpy.mockClear();samples.push({phase,heads,snapshots,visits,sessions,frozen});heads=0;snapshots=0;visits=0;sessions=0;frozen=true;};
   try{
    const frame=await f.state.binding!.resolve(context,"execute");record("resolve");
    await frame.revalidate();record("revalidate");
    const grants=await f.state.binding!.skillGrants(frame);record("skill-grants-two-revalidations");
    expect(grants.commands).toContainEqual({id:"resources.projection-read",version:"1.0.0"});
    return {value:"read"};
   }catch(error){failure=error;throw error;}
   finally{stateSpy.mockRestore();snapshotSpy.mockRestore();visitSpy.mockRestore();headSpy.mockRestore();}
  })];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.projection-read");
  expect((await f.run("projection-counts")).status).toBe("yielded");expect(failure).toBeUndefined();
  expect(samples).toEqual([
   {phase:"resolve",heads:1,snapshots:1,visits:0,sessions:2,frozen:true},
   {phase:"revalidate",heads:1,snapshots:1,visits:0,sessions:2,frozen:true},
   {phase:"skill-grants-two-revalidations",heads:2,snapshots:3,visits:0,sessions:6,frozen:true},
  ]);
 }finally{await f.close();}
});
it.each(["execute","lookup"] as const)("keeps fresh final head admission after the single projection for %s",async phase=>{
 const f=await localFixture();let changed=false,failure:unknown,resolved:factory.CreationResourceExecution|undefined,effects=0;let beforeRevision:number|undefined,afterRevision:number|undefined;
 try{
  f.state.commands=[projectionReadCommand(async(_input,context)=>{
   beforeRevision=(await f.entry.journal.readHead(f.id))?.revision;
   const originalSnapshot=f.entry.journal.snapshot;
   const spy=projectionVi.spyOn(f.entry.journal,"snapshot").mockImplementation(async(...args)=>{
    const snapshot=await originalSnapshot.call(f.entry.journal,...args);spy.mockRestore();
    await f.entry.controller.send({task_session_id:f.id,event_id:"projection-new-user-intent",text:"New intent after the completed projection"});changed=true;return snapshot;
   });
   try{resolved=await f.state.binding!.resolve(context,phase);if(phase==="execute")effects++;}
   catch(error){failure=error;}
   finally{spy.mockRestore();}
   afterRevision=(await f.entry.journal.readHead(f.id))?.revision;
   return {value:"admission inspected"};
  })];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.projection-read");
  expect((await f.run(`projection-final-head-${phase}`)).status).toBe("yielded");expect(changed).toBe(true);if(beforeRevision===undefined||afterRevision===undefined)throw Error("fixture original head missing");expect(afterRevision).toBeGreaterThan(beforeRevision);expect(effects).toBe(0);
  if(phase==="execute"){expect(failure).toBeInstanceOf(Error);if(!(failure instanceof Error))throw Error("fixture expected an actual admission refusal");expect(failure.message).toBe("creation_resource_action_changed");expect(resolved).toBeUndefined();}
  else{expect(failure).toBeUndefined();expect(resolved?.phase).toBe("lookup");expect(resolved?.action.payload.type).toBe("action.intent");}
 }finally{await f.close();}
});
it("rejects new intent arriving during the last resource state read",async()=>{
 const f=await localFixture();
 let changed=false,failure:unknown,effects=0;
 try {
  f.state.commands=[projectionReadCommand(async(_input,context)=>{
   const read=f.entry.sessions.get.bind(f.entry.sessions);
   let reads=0;
   const spy=projectionVi.spyOn(f.entry.sessions,"get").mockImplementation(async(...args)=>{
    const state=await read(...args);
    if(++reads===2){
     spy.mockRestore();
     await f.entry.controller.send({task_session_id:f.id,event_id:"late-intent",text:"Do not proceed"});
     changed=true;
    }
    return state;
   });
   try{await f.state.binding!.resolve(context,"execute");effects++;}catch(error){failure=error;}finally{spy.mockRestore();}
   return {value:"admission inspected"};
  })];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.projection-read");
  await f.run("late-change");
  expect(changed).toBe(true);
  expect(effects).toBe(0);
  expect(failure).toMatchObject({message:"creation_resource_action_changed"});
 }finally{await f.close();}
});
it("rejects a canonical state revision change after the single journal projection",async()=>{
 const f=await localFixture();let changed=false,failure:unknown,effects=0;let beforeRevision:number|undefined,afterRevision:number|undefined;
 try{
  f.state.commands=[projectionReadCommand(async(_input,context)=>{
   const current=await f.entry.sessions.get(f.id);if(!current)throw Error("fixture state missing");beforeRevision=current.revision;
   const originalSnapshot=f.entry.journal.snapshot;
   const spy=projectionVi.spyOn(f.entry.journal,"snapshot").mockImplementation(async(...args)=>{
    const snapshot=await originalSnapshot.call(f.entry.journal,...args);spy.mockRestore();
    await f.entry.controller.switchPolicy({task_session_id:f.id,operation_id:"projection-policy-change",expected_revision:current.revision,mode:"plan_review"});changed=true;return snapshot;
   });
   try{await f.state.binding!.resolve(context,"execute");effects++;}catch(error){failure=error;}finally{spy.mockRestore();}
   afterRevision=(await f.entry.sessions.get(f.id))?.revision;return {value:"admission inspected"};
  })];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.projection-read");
  expect((await f.run("projection-final-state")).status).toBe("yielded");expect(changed).toBe(true);if(beforeRevision===undefined)throw Error("fixture original state missing");expect(afterRevision).toBe(beforeRevision+1);expect(effects).toBe(0);
  expect(failure).toBeInstanceOf(Error);if(!(failure instanceof Error))throw Error("fixture expected an actual admission refusal");expect(failure.message).toBe("creation_resource_action_changed");
 }finally{await f.close();}
});
it("freshly rejects original journal corruption after a completed execution projection",async()=>{
 const {writeFile}=await import("node:fs/promises"),{recordFileName}=await import("../../../../packages/persistence/src/agent-record-file.js"),{creationJournalEventSchema}=await import("@onepix/agent-contracts");
 const f=await localFixture();let corrupted=false,failure:unknown,effects=0;
 try{
  f.state.commands=[projectionReadCommand(async(_input,context)=>{
   const originalSnapshot=f.entry.journal.snapshot;
   const spy=projectionVi.spyOn(f.entry.journal,"snapshot").mockImplementation(async(...args)=>{
    const snapshot=await originalSnapshot.call(f.entry.journal,...args);spy.mockRestore();
    const originalPath=join(f.root,"creation-journals-v2",recordFileName(`${f.id}:event:0`));
    const original=z.object({record:creationJournalEventSchema}).passthrough().parse(JSON.parse(await readFile(originalPath,"utf8")));expect(original.record.sequence).toBe(0);expect(original.record.task_session_id).toBe(f.id);
    await writeFile(originalPath,"{corrupt original committed proof");corrupted=true;return snapshot;
   });
   try{await f.state.binding!.resolve(context,"execute");effects++;return {value:"must not publish"};}catch(error){failure=error;throw error;}finally{spy.mockRestore();}
  })];
  f.state.decide=async turn=>turn.observations.length?reply():command("resources.projection-read");
  const result=await f.run("projection-corrupt-proof");expect(corrupted).toBe(true);expect(effects).toBe(0);expect(failure).toMatchObject({code:"record_quarantined"});expect(result.status).toBe("blocked");
  const records=await readdir(join(f.root,"creation-journals-v2"));expect(records.some(name=>name.startsWith(recordFileName(`${f.id}:event:0`)+".")&&name.endsWith(".bad"))).toBe(true);
 }finally{await f.close();}
});
it.each(["creation.production.samples","creation.series.impact"])("reaches the actual original creator binding for native read %s without media authority",async tool=>{
 const f=await localFixture();try{const {createCreatorProductionCommands}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/production-commands.js");let reads=0;
 const binding:factory.CreationResourceExecutionBinding={resolve:(context,phase)=>f.state.binding!.resolve(context,phase),validateInput:(...args)=>f.state.binding!.validateInput(...args),skillGrants:original=>f.state.binding!.skillGrants(original)};
 f.state.commands=[...createCreatorProductionCommands({binding,assessments:{discover:async id=>{expect(id).toBe(f.id);reads++;return{schema_version:1,items:[]};}},impact:{report:async(id,changes)=>{expect(id).toBe(f.id);expect(changes).toEqual([{kind:"title",episode_id:"E2",title:"New title"}]);reads++;return{schema_version:1,mode:"impact-only",episodes:[]};}}})];
 f.state.decide=async turn=>turn.observations.length?reply():command(tool,tool==="creation.series.impact"?{changes:[{kind:"title",episode_id:"E2",title:"New title"}]}:{});const outcome=await f.run();if(outcome.status!=="yielded")console.info("native-read-entry-diagnostic",JSON.stringify({outcome,reads,turns:f.turns.map(turn=>({tools:turn.tools.map(row=>row.tool.id),observations:turn.observations}))}));expect(outcome.status).toBe("yielded");expect(reads).toBe(1);expect(f.turns.at(-1)!.observations[0]!.status).toBe("succeeded");expect((await f.entry.sessions.get(f.id))!.operations).toEqual([]);
 }finally{await f.close();}
});
it("binds inspection to the original local-tool budget before any media read",async()=>{
 const f=await localFixture({policy:defaultCreationLocalToolPolicy});try{
  const {createCreationMediaInspectCommand}=await import("../../../../packages/node-engine/src/internal/utility/task-session/creation-media-inspect.js");
  const artifact={schema_version:1,id:`art_${"a".repeat(26)}`,task_id:`task_${"a".repeat(26)}`,kind:"video",digest:"b".repeat(64)};
  const readCurrentAnalysisSource=vi.fn(async()=>{throw Error("quality_analysis_current_report_required");});
  const executeAnalysisSource=vi.fn(async()=>{throw Error("unexpected_ffmpeg");});
  f.state.commands=[createCreationMediaInspectCommand({
   binding:{resolve:(context,phase)=>f.state.binding!.resolve(context,phase)},
   quality:{readCurrentAnalysisSource,assertCurrentAnalysisSource:async()=>{}},
   media:{executeAnalysisSource},
  })];
  f.state.decide=async turn=>turn.observations.length?reply():command("creation.media.inspect",{schema_version:1,artifact,mode:"video-properties"});
  expect((await f.run()).status).toBe("yielded");
  expect(readCurrentAnalysisSource).toHaveBeenCalledOnce();
  expect(readCurrentAnalysisSource).toHaveBeenCalledWith(f.id,artifact,expect.any(AbortSignal),128*1024*1024);
  expect(executeAnalysisSource).not.toHaveBeenCalled();
  const continuation=(await f.entry.journal.readHead(f.id))!.continuation!;
  expect(continuation.execution_time?.reservations.filter(row=>row.kind==="tool")).toHaveLength(1);
  expect((await f.entry.sessions.get(f.id))!.operations).toHaveLength(0);
 }finally{await f.close();}
});
it("admits the authenticated caption restore local write through the original creator binding",async()=>{
 const f=await localFixture({policy:defaultCreationLocalToolPolicy});try{
  const {createCreatorProductionCommands}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/production-commands.js");let writes=0;
  const intent={expected_revision:0,shot_id:"S2",utterance_id:"line_B",fields:["text"]};
  const binding:factory.CreationResourceExecutionBinding={resolve:(context,phase)=>f.state.binding!.resolve(context,phase),validateInput:(...args)=>f.state.binding!.validateInput(...args),skillGrants:original=>f.state.binding!.skillGrants(original)};
  f.state.commands=[...createCreatorProductionCommands({binding,assessments:{discover:async()=>({schema_version:1,items:[]})},captionRestore:{restore:async(owned,input)=>{await owned.revalidate();expect(owned.task_session_id).toBe(f.id);expect(input).toEqual(intent);writes++;return{schema_version:1,shot_id:input.shot_id,utterance_id:input.utterance_id,fields:input.fields,work_revision:1};},lookup:async()=>undefined}})];
  f.state.decide=async turn=>turn.observations.length?reply():command("creation.caption.restore",intent);
  expect((await f.run()).status).toBe("yielded");expect(writes).toBe(1);expect(f.turns.at(-1)!.observations[0]!.status).toBe("succeeded");expect((await f.entry.sessions.get(f.id))!.operations).toEqual([]);
 }finally{await f.close();}
});

it("saves a task-owned font and delivery rate through the original Agent and restores them on continuation", async () => {
  const { CreationFonts, createCreationFontCommands } = await import("../../../../packages/node-engine/src/internal/utility/fonts/creation-fonts.js");
  const { TaskResourceStore } = await import("@onepix/persistence");
  const { taskFontPinSchema } = await import("@onepix/domain");
  const f = await localFixture({ media: true, policy: defaultCreationLocalToolPolicy });
  try {
    const face = { id: `system-font-${"a".repeat(64)}`, family: "Songti SC", aliases: ["宋体"], style: "Regular", weight: 400 };
    const bytes = Buffer.from("wOFF fixture font");
    let installed = true;
    const catalog = {
      async list(input?: { query?: string }) { return input?.query === "宋体" ? [face] : []; },
      async load() {
        if (!installed) throw Error("font uninstalled");
        return { face, bytes, digest: createHash("sha256").update(bytes).digest("hex"), media_type: "font/woff" as const };
      },
    };
    const resources = new TaskResourceStore(join(f.root, "tasks"));
    const fonts = new CreationFonts(resources, { load: async () => { throw Error("unexpected bundled load"); } }, catalog);
    const binding: factory.CreationResourceExecutionBinding = {
      resolve: (...args) => f.state.binding!.resolve(...args),
      validateInput: (...args) => f.state.binding!.validateInput(...args),
      skillGrants: original => f.state.binding!.skillGrants(original),
    };
    f.state.commands = [...createCreationFontCommands(fonts, binding)];
    f.entry.dependencies.resources = {
      resolve: async () => ({ pages: [], diagnostics: [] }),
      validateBindings: (task, from, proposed, signal) => fonts.verifyChanged(task.task_session_id, from.style_selection, proposed.style_selection, signal),
    };
    f.state.decide = async turn => {
      const search = turn.observations.find(row => row.tool.id === "creation.fonts.search");
      if (!search) return command("creation.fonts.search", { schema_version: 1, query: "宋体" });
      expect(search).toMatchObject({ status: "succeeded", output: { matches: [ { id: face.id, source: "system", match: "exact" }, expect.objectContaining({ source: "packaged", match: "related" }), ...Array.from({ length: 6 }, () => expect.anything()) ] } });
      const pinned = turn.observations.find(row => row.tool.id === "creation.fonts.pin");
      if (!pinned) return command("creation.fonts.pin", { schema_version: 1, id: face.id });
      expect(pinned.status).toBe("succeeded");
      const pin = z.object({ pin: taskFontPinSchema }).parse(pinned.output).pin;
      if (turn.document.style_selection?.title_font_pin) return reply();
      return {
        schema_version: 2, type: "revise_document", assistant_message: "更新字体",
        document: { ...turn.document, revision: turn.document.revision + 1, delivery_fps: { numerator: 60000, denominator: 1001 }, style_selection: { schema_version: 1, title_font_pin: pin, title_typography: { size_px: 64, color: "#F5E8CE" }, subtitle_typography: { weight: 600, italic: true } } },
      };
    };
    const first = await f.run("choose-font", 8, 8, undefined, "片头用宋体，64 像素，米白色。字幕用半粗斜体。成片用 59.94 fps。");
    expect(first, JSON.stringify(f.turns.map(turn => ({ observations: turn.observations, output_feedback: turn.output_feedback })))).toMatchObject({ status: "yielded" });
    const adopted = videoCreationDocumentSchema.parse((await f.entry.sessions.get(f.id))!.document);
    expect(adopted.delivery_fps).toEqual({ numerator: 60000, denominator: 1001 });
    expect(adopted.brief.output.fps).toEqual({ numerator: 30, denominator: 1 });
    const saved = adopted.style_selection!;
    const pin = saved.title_font_pin!;
    expect(pin).toMatchObject({ kind: "system", name: "Songti SC" });
    expect(saved).toMatchObject({ title_typography: { size_px: 64, color: "#F5E8CE" }, subtitle_typography: { weight: 600, italic: true } });
    await expect(fonts.verify("another-session", pin, new AbortController().signal)).rejects.toThrow("creation_font_not_pinned");
    installed = false;
    const restarted = new CreationFonts(resources, { load: async () => { throw Error("unexpected bundled load"); } }, catalog);
    const localAccess = { actor: "agent", task_scope: { kind: "global" }, allow_global: true } as const;
    await expect(restarted.lookup(f.id, face.id, localAccess, new AbortController().signal)).resolves.toEqual(pin);
    f.entry.controller.dependencies.runners = f.open();
    f.state.decide = async turn => { expect(turn.document).toEqual(adopted); return reply(); };
    expect((await f.run("keep-font", 8, 8, undefined, "继续")).status).toBe("yielded");
    expect((await f.entry.sessions.get(f.id))!.document).toEqual(adopted);
  } finally { await f.close(); }
}, 120_000);
it("builtin autonomy: empty catalog delta exposes directory and real read bind reuse after restart",async()=>{
 const f=await localFixture();try{
 const {createDesktopCreationResourceAccess}=await import("../../src/utility/resources/creation-access.js");
 const access=createDesktopCreationResourceAccess({root:f.root,resourcesRoot:resolve("resources"),metadata:f.metadata,sessions:f.entry.sessions,now:()=>f.clock.now().toISOString()});
 const host=await access.initialize();f.entry.dependencies.resources=access;
 const item=(await host.inventory.headers()).find(item=>item.metadata.ref.id==="brief.outcome")!,ref=item.metadata.ref,dependencies=item.metadata.dependencies;
 const {createCreatorManagedDiscoveryCommands}=await import("../../../../packages/node-engine/src/internal/utility/resources/managed-discovery-commands.js");
 const binding:factory.CreationResourceExecutionBinding={resolve:(context,phase)=>f.state.binding!.resolve(context,phase),validateInput:(...args)=>f.state.binding!.validateInput(...args),skillGrants:original=>f.state.binding!.skillGrants(original)};
 f.state.commands=[...createCreatorManagedDiscoveryCommands({binding,discover:async(id,request,signal,stage)=>{const task=(await f.metadata.get(id))!;return access.managedDirectory(task,signal,{query:request.query,limit:request.limit,stage,...(request.kind?{kinds:[request.kind]}:{}),...(request.cursor?{cursor:request.cursor}:{})});}}),...await access.commands((await f.entry.sessions.get(f.id))!.session)];
 let step=0,discovered=false;
 f.state.decide=async turn=>{
  expect(turn.execution_inputs?.managed_resource_directory?.items.length).toBeGreaterThan(0);
  expect(turn.execution_inputs?.managed_resource_directory?.items.length).toBeLessThanOrEqual(16);
  expect(turn.execution_inputs?.managed_resource_directory?.items.every(item=>item.status==="discovered")).toBe(true);
  expect(turn.execution_inputs?.resource_directory).toBeUndefined();
  const directory=turn.execution_inputs!.managed_resource_directory!;
  const {parseCreationTurn}=await import("@onepix/agent-contracts");
  expect(()=>parseCreationTurn({...turn,execution_inputs:{...turn.execution_inputs,managed_resource_directory:{...directory,items:Array(17).fill(directory.items[0])}}})).toThrow();
  if(!discovered){discovered=true;return command("resources.discover",{schema_version:1,kind:"knowledge",query:"",limit:2});}
  if(step===0)expect(turn.observations.at(-1)).toMatchObject({status:"succeeded",output:{continuation_tool:"resources.discover",items:expect.any(Array)}});
  if(step++===0){expect(turn.resource_catalog.items).toEqual([]);return command("resources.read",{ref,offset:0,limit:32768});}
  if(step===2){expect(turn.observations.at(-1)).toMatchObject({status:"succeeded",output:{status:"ok",value:{ref}}});return {schema_version:2,type:"revise_document",assistant_message:"Adopt",document:{...turn.document,revision:turn.document.revision+1,resource_bindings:[...turn.document.resource_bindings,{ref,dependencies}]}};}
  return reply();
 };
 expect(await f.run()).toMatchObject({status:"yielded"});
 const adopted=(await f.entry.sessions.get(f.id))!.document;expect(adopted.resource_bindings).toContainEqual({ref,dependencies});
 const reopened=createDesktopCreationResourceAccess({root:f.root,resourcesRoot:resolve("resources"),metadata:f.metadata,sessions:f.entry.sessions,now:()=>f.clock.now().toISOString()});await reopened.initialize();f.entry.dependencies.resources=reopened;
 f.entry.controller.dependencies.runners=f.open();expect(await f.run("restart")).toMatchObject({status:"yielded"});
 expect((await f.entry.sessions.get(f.id))!.document.resource_bindings).toEqual(adopted.resource_bindings);
 const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{events.push(event);});
 expect(events.filter(event=>event.payload.type==="model.request").some(event=>event.payload.type==="model.request"&&event.payload.applied_resources.some(page=>page.ref.digest===ref.digest))).toBe(true);
 }finally{await f.close();}
},90_000);

it.each(["interactive", "plan_review"] as const)("continues %s creation after safe projection and original research receipt recovery",async mode=>{
 const f=await localFixture({research:"search",mode});
 try{
  const {createCreatorResearchCommands}=await import("../../src/utility/task-session/creation-research-commands.js");
  let dispatches=0,lookups=0;
  const original={schema_version:1,page_digest:"a".repeat(64),results:[{title:"Ball game reference",canonical_url:"https://example.org/ball",snippet:"Source link https://example.org/media?token=synthetic-test-value"},{title:"Useful evidence",snippet:"Two original animals take turns bouncing a ball."}]};
  f.state.commands=createCreatorResearchCommands({validateInput:(...args)=>f.state.binding!.validateInput(...args),resolve:(...args)=>f.state.binding!.resolve(...args),skillGrants:(...args)=>f.state.binding!.skillGrants(...args)},{creator:async(_request,phase)=>{if(phase==="lookup")lookups++;else dispatches++;return {status:"succeeded",output:original};}}) as typeof f.state.commands;
  f.state.decide=async turn=>turn.observations.length?reply():command("web.search",{schema_version:1,query:"original cartoon ball game",max_results:2});
  const append=f.entry.journal.append.bind(f.entry.journal);let crash=true;
  f.entry.journal.append=async(...args)=>{if(crash&&args[0].payload.type==="action.observation"){crash=false;throw Error("simulated_journal_interruption");}return append(...args);};
  expect(await f.run("research-recovery")).toMatchObject({status:"blocked",reason:"simulated_journal_interruption"});
  expect(await f.run("research-recovery")).toMatchObject({status:"yielded",reason:"reply"});
  expect(dispatches).toBe(1);expect(lookups).toBe(1);
  expect(f.turns.at(-1)?.observations).toMatchObject([{status:"succeeded",output:{page_digest:original.page_digest,results:[{snippet:"[redacted]"},{snippet:"Two original animals take turns bouncing a ball."}]}}]);
  expect(JSON.stringify((await f.entry.journal.page(f.id,{limit:100})).items)).not.toContain("synthetic-test-value");
  expect(original.results[0]!.snippet).toContain("synthetic-test-value");
 }finally{await f.close();}
});

it('accounts a native compaction under the original model owner before the subsequent creator request',async()=>{
 let summaries=0;let summaryInput:unknown;
 const f=await localFixture({parentCalls:2,context:{measureContext:turn=>({schema_version:1,input_bytes:1000,input_tokens_estimate:500,input_budget_tokens:1000,utilization:turn.context_checkpoint ? 0.4 : 0.8,fits:true,band:turn.context_checkpoint?'normal':'compact',estimation:'utf8-conservative-v1'}),summarizeContext:async input=>{summaries++;summaryInput=input;return {schema_version:1,goal:'Native checkpoint',requirements:['Keep original film'],decisions:[],open_items:[],next_steps:[]};}}});
 try{
  for(let n=0;n<9;n++)await f.entry.controller.send({task_session_id:f.id,event_id:`native_context_${n}`,text:`Film requirement ${n}`});
  expect(await f.run('native-compaction')).toMatchObject({status:'yielded',reason:'reply'});
  expect(summaries).toBe(1);expect(f.turns).toHaveLength(1);expect(f.turns[0]!.context_checkpoint?.summary.goal).toBe('Native checkpoint');
  const calls=(await f.entry.sessions.get(f.id))!.model_calls!;
  expect(calls).toHaveLength(2);expect(calls[0]!.kind).toBe('main');expect(calls[0]!.model_digest).toBe(calls[1]!.model_digest);
  expect(calls[0]!.request_digest).toBe(createHash('sha256').update(canonicalCreationValue(summaryInput)).digest('hex'));
  const events:import('@onepix/agent-contracts').CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{events.push(event);});
  expect(events.filter(event=>event.payload.type==='context.compaction.completed')).toHaveLength(1);
  expect(events.filter(event=>event.payload.type==='user.message')).toHaveLength(10);
 }finally{await f.close();}
},90000);


it.each(["owner_verification","budget_reservation","adapter"] as const)("projects an unknown model failure through the factory with finite substage %s",async model_stage=>{
 const {ProviderOperationError}=await import("@onepix/model-ports");
 const f=await localFixture();try{
  const records:unknown[]=[];
  const failure=new ProviderOperationError({adapter:{id:"fixture-text",version:"1.0.0"},code:"NETWORK_UNAVAILABLE",correlation_id:`correlation_${"a".repeat(26)}`,detail:"private provider payload and prompt",phase:"submit",provider_id:"private-provider",retryable:true});
  f.state.decide=async()=>{throw failure;};
  const native=new AbortController();if(model_stage==="budget_reservation")native.abort();
  projectionVi.spyOn(f.entry,"recoveryAdmission").mockReturnValue({signal:native.signal,verify:async()=>{}});
  if(model_stage==="owner_verification"){
   const get=f.metadata.get.bind(f.metadata);
   projectionVi.spyOn(f.metadata,"get").mockImplementation(async id=>{if((await f.entry.journal.readHead(id))?.continuation?.active_request)throw failure;return get(id);});
  }else if(model_stage==="budget_reservation")projectionVi.spyOn(f.entry,"reserveModelCall").mockRejectedValue(failure);
  f.entry.controller.dependencies.runners=new factory.DesktopCreationRunnerFactory({entry:f.entry,runtime:f.model.runtime,skills:{resolve:()=>f.state.skill},recordFailure:record=>records.push(record),catalogChanges:async(scope,after)=>unwrapResource(await new FileResourceCatalog({root:f.root,describe:describeResource}).changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:async()=>{throw Error("unexpected preview");},commands:async()=>[]});
  expect(await f.run()).toMatchObject({status:"unknown",reason:"model_reply_unknown"});
  expect(records).toEqual([{schema_version:1,task_session_id:f.id,stage:"model",kind:"provider",code:"NETWORK_UNAVAILABLE",phase:"submit",retryable:true,signals:{caller_aborted:false,dispatch_aborted:false,source:"adapter_or_internal"},model_stage,native_admission_aborted:native.signal.aborted}]);
  expect(JSON.stringify(records)).not.toMatch(/private|prompt|correlation|fixture-text/);expect(f.turns).toHaveLength(model_stage==="adapter"?1:0);
  expect((await f.entry.sessions.get(f.id))?.model_calls??[]).toHaveLength(model_stage==="adapter"?1:0);
 }finally{projectionVi.restoreAllMocks();await f.close();}
});

it.each(["reservation", "adapter"] as const)("reports authorization denial only when proven to precede model dispatch: %s", async phase => {
  const { CreationSessionError } = await import("@onepix/application");
  const f = await localFixture({ policy: defaultCreationLocalToolPolicy });
  try {
    const denial = new CreationSessionError("AUTHORIZATION_DENIED");
    const reserve = phase === "reservation" ? projectionVi.spyOn(f.entry, "reserveModelCall").mockRejectedValueOnce(denial) : undefined;
    if (phase === "adapter") f.state.decide = async () => { throw denial; };

    const result = await f.run();
    const events = (await f.entry.journal.page(f.id)).items;
    if (phase === "adapter") {
      expect(result).toMatchObject({ status: "unknown", reason: "model_reply_unknown" });
      expect(f.turns).toHaveLength(1);
      expect(events.filter(event => event.payload.type === "model.unknown")).toHaveLength(1);
      return;
    }

    expect(result).toMatchObject({ status: "blocked", reason: "model_authorization_denied" });
    expect(result.cause).toBeUndefined();
    expect(f.turns).toHaveLength(0);
    expect(events.some(event => event.payload.type === "model.unknown")).toBe(false);
    expect(events.find(event => event.payload.type === "model.failure")?.payload).toMatchObject({ message: "Model request failed: AUTHORIZATION_DENIED" });
    expect(events.find(event => event.payload.type === "execution.time.settle")?.payload).toMatchObject({ elapsed_ms: 0 });
    expect((await f.entry.journal.readHead(f.id))?.continuation).toMatchObject({ status: "yielded" });
    expect((await f.entry.journal.readHead(f.id))?.continuation?.active_request).toBeUndefined();

    reserve?.mockRestore();
    expect(await f.run("next-message")).toMatchObject({ reason: "reply" });
    expect(f.turns).toHaveLength(1);
  } finally {
    projectionVi.restoreAllMocks();
    await f.close();
  }
});

it.each(["preflight","adapter"] as const)("distinguishes native lease loss before dispatch from an unknown adapter outcome: %s",async phase=>{
 const {NativeFsGuardClientError}=await import("../../../../packages/node-engine/src/internal/native-fs-guard/client.js");
 const {CreationModelNotDispatchedError}=await import("@onepix/application");
 const f=await localFixture();try{
  const evidence={reason:"keepalive" as const,heartbeat_gap_ms:2010,next_input_sequence:7,next_output_sequence:7,received_type:"failed" as const,received_sequence:7,native_code:"TIMEOUT" as const};
  const native=new AbortController(),loss=new NativeFsGuardClientError("NATIVE_FS_GUARD_EXECUTION_LOST",evidence);
  const records:unknown[]=[];
  f.entry.controller.dependencies.runners=new factory.DesktopCreationRunnerFactory({entry:f.entry,runtime:f.model.runtime,skills:{resolve:()=>f.state.skill},recordFailure:record=>records.push(record),catalogChanges:async(scope,after)=>unwrapResource(await new FileResourceCatalog({root:f.root,describe:describeResource}).changes({actor:"agent",task_scope:scope,allow_global:true},{scope,after_revision:after,limit:64})),verifyArtifact:async()=>{throw Error("unexpected preview");},commands:async()=>[]});
  projectionVi.spyOn(f.entry,"recoveryAdmission").mockReturnValue({signal:native.signal,verify:async()=>{}});
  if(phase==="preflight")projectionVi.spyOn(f.entry,"reserveModelCall").mockImplementation(async()=>{native.abort(loss);throw loss;});
  else f.state.decide=async()=>{native.abort(loss);throw Error("transport_result_unknown");};
  const result=await f.run();
  expect(result).toMatchObject(phase==="preflight"?{status:"blocked",reason:"model_not_dispatched"}:{status:"unknown",reason:"model_reply_unknown"});
  if(phase==="preflight")expect(result.cause).toBeInstanceOf(CreationModelNotDispatchedError);
  else expect(result.cause).toBeUndefined();
  expect(records).toMatchObject([{stage:"model",native_lease:evidence}]);
  expect(f.turns).toHaveLength(phase==="preflight"?0:1);
  const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(f.id,event=>{events.push(event);});
  expect(events.some(event=>event.payload.type==="model.unknown")).toBe(phase==="adapter");
 }finally{projectionVi.restoreAllMocks();await f.close();}
});

it.each(["before_commit","after_commit"] as const)("preserves the shared last model quota after proven unsent loss %s",async boundary=>{
 const {NativeFsGuardClientError}=await import("../../../../packages/node-engine/src/internal/native-fs-guard/client.js");
 const f=await localFixture({parentCalls:1});try{
  let native=new AbortController(),first=true;
  projectionVi.spyOn(f.entry,"recoveryAdmission").mockImplementation(()=>({signal:native.signal,verify:async()=>{native.signal.throwIfAborted();}}));
  const reserve=f.entry.reserveModelCall.bind(f.entry);
  projectionVi.spyOn(f.entry,"reserveModelCall").mockImplementation(async(...args)=>{
   if(first){first=false;if(boundary==="after_commit")await reserve(...args);native.abort(new NativeFsGuardClientError("NATIVE_FS_GUARD_EXECUTION_LOST"));throw native.signal.reason;}
   await reserve(...args);
  });
  expect(await f.run("quota",8,2)).toMatchObject({reason:"model_not_dispatched"});
  native=new AbortController();
  expect(await f.run("quota",8,2)).toMatchObject({reason:boundary==="before_commit"?"reply":"model_budget"});
  const calls=(await f.entry.sessions.get(f.id))!.model_calls??[];
  expect(calls).toHaveLength(1);expect(new Set(calls.map(call=>call.call_id)).size).toBe(1);
  expect(f.turns).toHaveLength(boundary==="before_commit"?1:0);
 }finally{projectionVi.restoreAllMocks();await f.close();}
});

it("never expands the last continuation model slot for an unsent recovery",async()=>{
 const {NativeFsGuardClientError}=await import("../../../../packages/node-engine/src/internal/native-fs-guard/client.js");
 const f=await localFixture({parentCalls:null});try{
  let native=new AbortController();
  projectionVi.spyOn(f.entry,"recoveryAdmission").mockImplementation(()=>({signal:native.signal,verify:async()=>{}}));
  projectionVi.spyOn(f.entry,"reserveModelCall").mockImplementation(async()=>{native.abort(new NativeFsGuardClientError("NATIVE_FS_GUARD_EXECUTION_LOST"));throw native.signal.reason;});
  expect(await f.run("last-slot",8,1)).toMatchObject({reason:"model_not_dispatched"});
  native=new AbortController();
  expect(await f.run("last-slot",8,1)).toMatchObject({reason:"model_budget"});
  expect(f.turns).toHaveLength(0);expect((await f.entry.journal.readHead(f.id))?.continuation?.model_call_limit).toBe(1);
 }finally{projectionVi.restoreAllMocks();await f.close();}
});

it.each([[8,8],[2,2],[2,8]])("shares the task and continuation allowance across isolated DSH production reviewers (%i task, %i active)",async (limit,active)=>{
 const f=await localFixture({policy:defaultCreationLocalToolPolicy,parentCalls:limit});
 try {
  const prompts:string[]=[];
  const runtime=f.model.runtime;
  const begin=runtime.beginCreation.bind(runtime);
  vi.spyOn(runtime,"beginCreation").mockImplementation(async (...args)=>{
    const lease=await begin(...args);
    return lease?{...lease,reviewText:{async generate(request){
      prompts.push(request.prompt);
      return {response_format:"text",response:"Check cut 3. No footage supplied."} as never;
    }}}:undefined;
  });
  f.state.decide=async turn=>turn.observations.length?reply():command("creation.review.delegate",
    {question:"Check the story",roles:["editor","continuity"]});
  const result=await f.run("review",8,active,new AbortController().signal,"请独立审阅当前版本");
  expect(f.turns[0]?.tools).toContainEqual(expect.objectContaining({tool:{id:"creation.review.delegate",version:"1.0.0"},side_effect:"auxiliary"}));
  if(limit===2){
   expect(prompts).toEqual([]);
   expect(result.status).toBe("yielded");
   expect(f.turns.at(-1)?.observations).toContainEqual(expect.objectContaining({status:"failed"}));
  }else{
   expect(result.status).toBe("yielded");
   expect(prompts).toHaveLength(2);
   expect(prompts.every(p=>p.includes("Film")&&p.includes("Check the story"))).toBe(true);
   expect(f.turns.at(-1)?.observations[0]).toMatchObject({status:"succeeded",output:{
     document_revision:0, reviews:[{role:"editor"},{role:"continuity"}]}});
   expect((await f.entry.sessions.get(f.id))?.model_calls?.filter(c=>c.kind==="auxiliary")).toHaveLength(2);
   expect((await f.entry.journal.readHead(f.id))?.continuation?.model_calls).toBe(4);
  }
 } finally {await f.close();}
},90_000);

it.runIf(process.platform==="darwin")("removes compute after a project permission downgrade and passes project memory only with session search",async()=>{
 const f=await localFixture({policy:defaultCreationLocalToolPolicy,project_id:"project_"+"c".repeat(26),permission:"full-access"});
 try{
   const host=f.open();
   let enabled=true;
   host.dependencies.sessionSearchEnabled=async()=>enabled;
   f.entry.controller.dependencies.runners=host;
   f.state.decide=async()=>{
     if(f.turns.length>1)return reply();
     const metadata=(await f.metadata.get(f.id))!;
     await f.metadata.save({...metadata,revision:metadata.revision+1,agent_composition:{
       schema_version:3,permission_mode:"read-only",source_selections:{skills:[],knowledge:[]},
     }},metadata.revision);
     enabled=false;
     return command("creation.tools.describe",{tool:{id:"creation.history.read",version:"1.0.0"}});
   };
   const result=await f.run("decisions",8,8,new AbortController().signal,"项目设定：琪琪=长毛橘猫");
   expect(result.status).toBe("yielded");
   expect(f.turns[0]!.tools.some(t=>t.tool.id==="creation.compute")).toBe(true);
   expect(f.turns[0]!.execution_inputs?.project_decisions).toMatchObject([{key:"琪琪",value:"长毛橘猫",session_id:f.id}]);
   expect(f.turns).toHaveLength(2);
   expect(f.turns[1]!.execution_inputs?.project_decisions).toBeUndefined();
   expect(f.turns[1]!.tools.some(t=>t.tool.id==="creation.compute")).toBe(false);
 }finally{await f.close();}
},90_000);

it("finishes an unavailable DSH review without replaying the billed call or blocking the parent",async()=>{
 const f=await localFixture({policy:defaultCreationLocalToolPolicy,parentCalls:8});
 try{
  const runtime=f.model.runtime,begin=runtime.beginCreation.bind(runtime);
  const generate=vi.fn().mockRejectedValue(Error("private provider error"));
  vi.spyOn(runtime,"beginCreation").mockImplementation(async (...args)=>{
    const lease=await begin(...args);
    return lease?{...lease,reviewText:{generate}}:undefined;
  });
  f.state.decide=async turn=>turn.observations.length?reply():command("creation.review.delegate",
    {question:"Check the story",roles:["editor"]});
  const result=await f.run("unavailable",8,8,new AbortController().signal,"独立审阅当前版本");
  expect(result).toMatchObject({status:"yielded",reason:"reply"});
  expect(f.turns.at(-1)?.observations[0]).toMatchObject({status:"failed",output:{reason:"review_result_unavailable"}});
  expect(generate).toHaveBeenCalledOnce();
  expect((await f.entry.sessions.get(f.id))?.model_calls?.filter(c=>c.kind==="auxiliary")).toHaveLength(1);
 }finally{await f.close();}
},90_000);

it("coordinates a bounded DSH team with round-specific receipts, cross review, isolated reads and user follow-up",async()=>{
 const f=await localFixture({policy:defaultCreationLocalToolPolicy,parentCalls:18});
 try{
  const runtime=f.model.runtime,begin=runtime.beginCreation.bind(runtime);
  const prompts:string[]=[];
  const generate=vi.fn(async(request:{prompt:string})=>{
    prompts.push(request.prompt);
    const director=request.prompt.includes("independent director");
    return {response_format:"text",response:(director?"Direction note":"Writing note")+" "+prompts.length,
      usage:{input_tokens:12,output_tokens:4,total_tokens:16}} as never;
  });
  vi.spyOn(runtime,"beginCreation").mockImplementation(async (...args)=>{
    const lease=await begin(...args);
    return lease?{...lease,reviewText:{generate}}:undefined;
  });
  const restore=runtime.restoreCreation.bind(runtime);
  vi.spyOn(runtime,"restoreCreation").mockImplementation(async (...args)=>({...await restore(...args),reviewText:{generate}}));
  f.state.decide=async turn=>turn.observations.length?reply():command("creation.review.delegate",
    {question:"Plan the story",roles:["director","screenwriter"],assignments:[
      {role:"director",task:"Inspect the blocking",tools:["work.read"]},
      {role:"screenwriter",task:"Check subtext",tools:["script.read"]},
    ],cross_review:true,parallelism:2});
  expect(await f.run("team",12,7,new AbortController().signal,"请导演和编剧分工讨论")).toMatchObject({reason:"reply"});
  expect(prompts).toHaveLength(4);
  expect(prompts.slice(0,2).filter(prompt=>prompt.includes("Inspect the blocking"))).toHaveLength(1);
  expect(prompts.slice(0,2).filter(prompt=>prompt.includes("Check subtext"))).toHaveLength(1);
  expect(prompts.slice(2).every(p=>p.includes("Direction note")&&p.includes("Writing note"))).toBe(true);
  const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];
  await f.entry.journal.visit(f.id,event=>events.push(event));
  const progress=events.flatMap(event=>event.payload.type==="collaboration.progress"?[event.payload]:[]);
  expect(progress.filter(p=>p.progress.status==="running")).toHaveLength(4);
  expect(progress.filter(p=>p.progress.status==="succeeded")).toHaveLength(4);
  expect(progress.find(p=>p.progress.role==="director"&&p.progress.round===2&&p.progress.status==="succeeded")?.progress)
    .toMatchObject({peers:["screenwriter"],input_tokens:12,output_tokens:4,advice:expect.stringContaining("Direction note")});
  expect((await f.entry.sessions.get(f.id))?.model_calls?.filter(c=>c.kind==="auxiliary")).toHaveLength(4);
  const original=progress[0]!.action_event_id;
  const before=f.turns.length;
  f.state.decide=async()=>reply();
  await f.entry.controller.send({task_session_id:f.id,event_id:"message-follow",text:"@director#"+original+" 改成单镜头呢"});
  expect(await f.entry.controller.continue({task_session_id:f.id,continuation_id:"team",model_call_limit:7,
    tool_call_limit:12,signal:new AbortController().signal})).toMatchObject({reason:"reply"});
  const replies:import("@onepix/agent-contracts").CreationJournalEventV2["payload"][]=[];
  await f.entry.journal.visit(f.id,event=>{if(event.sequence>=events.length)replies.push(event.payload);});
  expect(replies.filter(p=>p.type==="model.decision")).toMatchObject([
    {host_decision:true,decision:{type:"command",input:{reply_to:original}}},
    {host_decision:true,decision:{type:"reply",assistant_message:expect.stringContaining("Direction note")}},
  ]);
  expect(prompts).toHaveLength(5);
  expect(prompts[4]).toContain("改成单镜头呢");
  expect(prompts[4]).toContain("Direction note");
  expect(prompts[4]).not.toContain("Writing note");
  expect(prompts[4]).toContain("work.read");
  expect(prompts[4]).not.toContain("script.read");
  expect(prompts[4]).not.toContain("history.read");
  expect(f.turns.length).toBe(before);
  const state=await f.entry.sessions.get(f.id);
  expect(state?.document.revision).toBe(0);
  expect(state?.model_calls?.filter(c=>c.kind==="main")).toHaveLength(2);
  expect(state?.model_calls?.filter(c=>c.kind==="auxiliary")).toHaveLength(5);
 }finally{await f.close();}
},180_000);

it("limits peer review before dispatch and requires the user's exact specialist address",async()=>{
 const f=await localFixture({policy:defaultCreationLocalToolPolicy,parentCalls:15});
 try{
  const runtime=f.model.runtime,begin=runtime.beginCreation.bind(runtime);
  const generate=vi.fn(async()=>({response_format:"text",response:"should not run"}) as never);
  vi.spyOn(runtime,"beginCreation").mockImplementation(async(...args)=>{
    const lease=await begin(...args);
    return lease?{...lease,reviewText:{generate}}:undefined;
  });
  f.state.decide=async turn=>turn.observations.length?reply():command("creation.review.delegate",
    {question:"Review",roles:["art","critic"],cross_review:true});
  expect(await f.run("no-room",8,5)).toMatchObject({reason:"reply"});
  expect(f.turns.at(-1)?.observations.at(-1)?.status).toBe("failed");
  let attempts=0;
  f.state.decide=async()=>attempts++?reply():command("creation.review.delegate",
    {question:"Review",roles:["art"],reply_to:"unverified_action"});
  expect(await f.run("forged",8,8)).toMatchObject({reason:"reply"});
  expect(f.turns.at(-1)?.observations.at(-1)?.status).toBe("failed");
  expect(generate).not.toHaveBeenCalled();
  expect((await f.entry.sessions.get(f.id))?.model_calls?.filter(c=>c.kind==="auxiliary")).toHaveLength(0);
 }finally{await f.close();}
},120_000);
