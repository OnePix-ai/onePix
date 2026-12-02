import { requireVideoCreationDocument, resourceRefSchema } from "@onepix/domain";
import {createHash,randomUUID} from "node:crypto";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {canonicalCreationValue} from "@onepix/application";
import { sourcePage } from "../../../../packages/agent-contracts/test/creation-source-fixture.js";
import { creationAppliedResourceProof } from "@onepix/agent-contracts";
import { mkdtemp, rm, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { FileCreationAdmissionStore, FileCreationSessionStore, FileCreationJournalStore, FileTaskSessionStore } from "@onepix/persistence";
import * as entry from "../../src/utility/task-session/creation-entry.js";
const roots: string[] = [];
afterEach(async ({task}) => {for(const root of roots.splice(0)){if(task.result?.state==="fail")await cp(root,resolve("test-results/native-evidence",`creation-entry-${process.pid}-${randomUUID()}`,root.split("/").pop()!),{recursive:true});await rm(root,{recursive:true,force:true});}});

it("retains the matching episode iteration before initializing or submitting a native child", async () => {
 const {createProviderConfigSnapshot}=await import("@onepix/provider-adapters");
 const dir=await mkdtemp(join(tmpdir(),"series-native-iteration-"));roots.push(dir);
 const parent=`task_session_${"p".repeat(26)}`,child=`task_session_${"c".repeat(26)}`;
 const seriesId="same_series",nodeId="episode_first",taskId="task_child_first",rootTaskId="task_parent";
 const plan=resourceRefSchema.parse({schema_version:1,task_id:rootTaskId,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)});
 const provider=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[],defaults:{},agent_defaults:{}});
 const digest=createHash("sha256").update(canonicalCreationValue(provider)).digest("hex");
 const trace: string[] = [];
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const host=new entry.DesktopCreationEntry({
  root:dir,metadata:new FileTaskSessionStore(dir),clock:{now:()=>new Date("2026-10-21T00:00:00Z")},
  workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},
  artifacts:{list:async()=>[],get:async()=>undefined},savedSnapshots:{loadForTask:async()=>provider},
  snapshots:{retainForTasks:async()=>({activate:async()=>{},release:async()=>{}})},
  kernel:{cancel:async()=>{},startWithAcceptance:()=>{throw Error("unexpected kernel dispatch");}},
  series:{
   prepare:async()=>({
    root:{task_id:rootTaskId,task_session_id:parent,provider_snapshot:{id:provider.snapshot_id,digest}},series_id:seriesId,
    input:{task_id:taskId,task_session_id:child,operation_id:"first_native",request:{pipeline_id:"short-drama"},series_parent:{node_id:nodeId}},
    policy:{schema_version:1,mode:"direct",submitted_input_revision:0},initialize:async()=>{trace.push("initialize");},
   }) as unknown as Awaited<ReturnType<NonNullable<entry.DesktopCreationEntryDependencies["series"]>["prepare"]>>,
   verify:async()=>{ throw Error("unexpected resume"); },
  },
  withSeriesEpisodeIteration:async (parentId,series,node,active,run)=>{
   expect([parentId,series,node]).toEqual([parent,seriesId,nodeId]);
   trace.push("episode");entered.resolve();await release.promise;
   return run(active);
  },
 });
 vi.spyOn(host.controller,"startDirect").mockImplementation(async()=>{trace.push("dispatch");throw Error("fixture terminal");});
 const dispatch=host.startSeriesChild(rootTaskId,plan,nodeId,new AbortController().signal);
 try {
  const result=dispatch.catch(error=>error);
  await Promise.race([entered.promise,result]);
  expect(trace).toEqual(["episode"]);
  release.resolve();
  await expect(result).resolves.toMatchObject({message:"fixture terminal"});
  expect(trace).toEqual(["episode","initialize","dispatch"]);
 } finally {
  release.resolve();
  await dispatch.catch(()=>undefined);
 }
});

it("acknowledges a running analysis before its terminal observer settles", async () => {
 const {creationAdmissionSchema}=await import("@onepix/agent-contracts");
 const {creationFixture}=await import("../../../../packages/domain/test/creation-fixture.js");
 const {createProviderConfigSnapshot}=await import("@onepix/provider-adapters");
 const root=await mkdtemp(join(tmpdir(),"creation-analysis-acceptance-"));roots.push(root);
 const at="2026-09-07T00:00:00Z",document=creationFixture(),task_id="task_analysis_acceptance";
 const snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[],defaults:{},agent_defaults:{}});
 const started=Promise.withResolvers<void>(),completion=Promise.withResolvers<void>();
 const controller=new entry.DesktopCreationEntry({
  root,metadata:new FileTaskSessionStore(root),clock:{now:()=>new Date(at)},
  workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},
  artifacts:{list:async()=>[],get:async()=>undefined},savedSnapshots:{loadForTask:async()=>snapshot},
  snapshots:{retainForTasks:async()=>({activate:async()=>{},release:async()=>{}})},
  kernel:{cancel:async()=>{},startWithAcceptance:()=>{started.resolve();return {accepted:Promise.resolve(),completion:completion.promise};}},
 });
 const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
 const request={schema_version:1,pipeline_id:"asset.analysis",pipeline_version:"1.0.0",input:{}};
 const raw=creationAdmissionSchema.parse({schema_version:2,operation_id:"analysis",task_id,task_session_id:`task_session_${"s".repeat(26)}`,
  scope:"global",document,input_revision:document.revision,resource_catalog_revision:0,request,resources:[],models:[],
  budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0},source:{kind:"direct"},
  provider_snapshot:{id:snapshot.snapshot_id,digest:digest(snapshot)},input_digest:digest(request),identity_digest:"b".repeat(64),
  admitted_at:at,intent_journal_revision:null});
 const submission=controller.controller.dependencies.kernel.submit({...raw,identity_digest:digest(creationAdmissionIdentity(raw))});
 try {
  await Promise.race([started.promise,submission]);
  const stillWaiting=new Promise<"waiting for completion">(resolve=>setImmediate(()=>resolve("waiting for completion")));
  await expect(Promise.race([submission,stillWaiting])).resolves.toEqual({status:"running",provider_receipt:task_id});
 } finally {
  completion.resolve();
  await submission.catch(()=>undefined);
 }
});

it("pins a stricter explicit manual generation budget inside an unrestricted saved parent",async()=>{
 const root=await mkdtemp(join(tmpdir(),"manual-current-budget-"));roots.push(root);
 const clock={now:()=>new Date("2026-10-18T00:00:00Z")},metadata=new FileTaskSessionStore(root);
 const controller=new entry.DesktopCreationEntry({root,metadata,clock,
  workspaces:{load:async task_id=>({schema_version:1,task_id,display_title:"Manual",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()})},
  snapshots:{retainForTasks:async()=>({activate:async()=>{},release:async()=>{}})},
  tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},
  kernel:{cancel:async()=>{},startWithAcceptance:()=>({accepted:Promise.resolve(),completion:Promise.resolve()})},
 });
 const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"First"}};
 await controller.start("task_first",request);
 const original=(await controller.originalAdmission("task_first"))!,state=(await controller.sessions.get(original.task_session_id))!;
 state.operations[0]!.status="succeeded";state.operations[0]!.outcome={status:"succeeded",artifacts:[]};state.revision++;
 await controller.sessions.store.save(state,state.revision-1);
 await controller.start("task_stricter",{...request,input:{topic:"Second"}},original.task_session_id,{creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["standard"],budget:{max_calls:17,cost_policy:{kind:"unknown_allowed"}}}});
 const next=(await controller.originalAdmission("task_stricter"))!;
 expect(next.budget).toEqual({max_calls:17,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}});
 expect(next.parent_allowance?.max_calls).toBeNull();
});
it("pins ordinary batch children to one original shared budget owner across every child",async()=>{
 const root=await mkdtemp(join(tmpdir(),"manual-batch-budget-"));roots.push(root);const clock={now:()=>new Date("2026-10-18T00:00:00Z")};
 const c=new entry.DesktopCreationEntry({root,clock,metadata:new FileTaskSessionStore(root),
  workspaces:{load:async task_id=>({schema_version:1,task_id,display_title:"Batch",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()})},snapshots:{retainForTasks:async()=>({activate:async()=>{},release:async()=>{}})},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},kernel:{cancel:async()=>{},startWithAcceptance:()=>({accepted:Promise.resolve(),completion:Promise.resolve()})}});
 const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"First"}};
 await c.start("task_batch_seed",request);const seed=(await c.originalAdmission("task_batch_seed"))!;
 const task_session_id=`task_session_${"q".repeat(26)}`,authorization={schema_version:1 as const,execution_policy:{mode:"direct" as const},capabilities:["standard" as const],budget:{max_calls:2,cost_policy:{kind:"unknown_allowed" as const}}};
 await c.controller.create({operation_id:"manual_batch_owner",task_session_id,kind:"manual",display_title:"Batch",output_policy:"global",scope:"global",manual_draft:{kind:"batch",max_prompt_words:100,min_prompt_words:0,n_scenes:1,narration_max_words:100,narration_min_words:0,title_prefix:"",topics:"First\nSecond\nThird"},creation_authorization:authorization,document:{...seed.document,id:"batch_work"},execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0,resources:[],models:[],budget:{...authorization.budget,max_cost_microunits:0}});
 const tasks=["task_batch_a","task_batch_b","task_batch_c"],grant=c.prepareBatchChildren(tasks,undefined,"direct","task_batch_owner",{task_session_id,creation_authorization:authorization});
 for(const task of tasks){await c.startBatchChild(task,request,grant);expect((await c.originalAdmission(task))?.batch_budget_owner).toMatchObject({task_session_id,batch_id:"task_batch_owner"});}
 const original=(await c.initializations.get(task_session_id))!;
 const reserve=(call_id:string)=>c.reserveModelCall({task_session_id,call_id,kind:"batch_provider",request_digest:"a".repeat(64),model_digest:"b".repeat(64),estimated_cost:{kind:"unknown"}},original);
 await reserve("provider_child_a");await reserve("provider_child_b");await expect(reserve("provider_child_c")).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
 expect((await c.sessions.get(task_session_id))?.model_calls).toHaveLength(2);
});

it("creates host-owned current work and metadata before the raw kernel accepts an ordinary direct facade", async () => {
  const root = await mkdtemp(join(tmpdir(), "desktop-creation-"));
  roots.push(root);
  const metadata = new FileTaskSessionStore(root);
  let calls = 0;
  const workspaces = {
    async load(task_id: string) {
      return {
        schema_version: 1 as const,
        task_id,
        display_title: "Film",
        output_policy: "global" as const,
        created_at: "2026-09-07T00:00:00Z",
        updated_at: "2026-09-07T00:00:00Z"
      };
    }
  };
  const dependencies = {
    root,
    metadata,
    resources: { resolve: async (_metadata: import("@onepix/domain").TaskSessionV1, boundary?: import("../../src/utility/task-session/creation-resources.js").CreationResourceBoundary) => { expect(boundary?.stage).toBe("brief"); return { pages: [sourcePage("Original method")], diagnostics: [] }; } },
    workspaces,
    clock: {
      now: () => new Date("2026-09-07T00:00:00Z")
    },
    snapshots: {
      async retainForTasks() {
        return {
          async activate() {},
          async release() {}
        };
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
        calls++;
        return {
          accepted: Promise.resolve(),
          completion: Promise.resolve()
        };
      }
    }
  };
  const controller = new entry.DesktopCreationEntry(dependencies);
  await controller.start("task_direct", {
    schema_version: 1,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    input: {
      topic: "film"
    }
  });
  dependencies.resources.resolve = async () => ({ pages: [sourcePage("New boundary guidance")], diagnostics: [] });
  await controller.start("task_direct", {
    input: {
      topic: "film"
    },
    pipeline_version: "1.0.0",
    pipeline_id: "standard",
    schema_version: 1
  });
  await expect(controller.start("task_direct", {
    schema_version: 1,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    input: {
      topic: "changed"
    }
  })).rejects.toThrow("admission_identity_conflict");
  expect(calls).toBe(1);
  const page = await metadata.list({
    limit: 10
  });
  const session = page.items[0]!;
  expect(session.run_task_ids).toEqual(["task_direct"]);
  const state = await new FileCreationSessionStore(root).get(session.task_session_id);
  expect(state?.operations).toHaveLength(1);
  expect(state?.session.confirmations).toEqual([]);
  const admission = await new FileCreationAdmissionStore(root).get(state!.operations[0]!.id);
  expect(admission?.budget.cost_policy).toEqual({kind:"unknown_allowed"});
  expect(admission?.resources).toEqual([creationAppliedResourceProof(sourcePage("Original method"))]);
  expect(admission).not.toHaveProperty("resources.0.text");
  const oldSelection={...session,revision:session.revision+1,agent_composition:{context_documents:[{document_id:"old.document",display_label:"Old"}],selected_skills:[]}};
  await metadata.save(oldSelection,session.revision);
  await expect(controller.start("task_unresolved",{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"new"}},session.task_session_id)).rejects.toThrow("creation_resource_selection_unresolved");
  expect(await metadata.get(session.task_session_id)).toEqual(oldSelection);

  expect(admission).toMatchObject({
    task_id: "task_direct",
    request: {
      input: {
        topic: "film"
      }
    }
  });
  const submissions=(await new FileCreationJournalStore(root).page(session.task_session_id)).items;
  expect(submissions).toMatchObject([
    {sequence:0,payload:{type:"direct.submission",task_id:"task_direct",request_digest:admission!.input_digest}},
    {sequence:1,payload:{type:"direct.submission",task_id:"task_unresolved"}}
  ]);
  expect(admission?.intent_journal_revision).toBe(1);
});
it("uses a trusted batch child pin once and rejects fabricated or cross-child handles", async () => {
  const root = await mkdtemp(join(tmpdir(), "creation-batch-pin-"));
  roots.push(root);
  let pins = 0;
  let submits = 0;
  const held: string[] = [];
  const owners: string[][] = [];
  const signal = new AbortController().signal;
  const own = async <T>(id: string, active: AbortSignal, operation: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    held.push(id);
    try { return await operation(active); }
    finally { expect(held.pop()).toBe(id); }
  };
  const adapter = new entry.DesktopCreationEntry({
    root,
    ownership: {
      withSession: own, withTask: own, withSessionControl: own, withTaskControl: own,
      admission() {
        if (held.length !== 2 || held[1] !== "task_child") throw Error("execution_owner_unavailable");
        owners.push([...held]);
        const original = [...held];
        return { signal, assertActive() { expect(held).toEqual(original); }, async verify() { expect(held).toEqual(original); } };
      },
      async untilAccepted<T>(operation: (accept: (value: T) => void) => Promise<unknown>) {
        let result: T | undefined;
        await operation(value => { result = value; });
        return result as T;
      },
      retain() { throw Error("Unexpected retained operation"); },
    },
    clock: {
      now: () => new Date("2026-09-07T00:00:00Z")
    },
    metadata: new FileTaskSessionStore(root),
    workspaces: {
      async load(task_id) {
        return {
          schema_version: 1,
          task_id,
          display_title: "Batch child",
          output_policy: "global",
          created_at: "2026-09-07T00:00:00Z",
          updated_at: "2026-09-07T00:00:00Z"
        };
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
    snapshots: {
      async retainForTasks() {
        pins++;
        throw Error("batch already owns pin");
      }
    },
    kernel: {
      async cancel() {},
      startWithAcceptance() {
        submits++;
        return {
          accepted: Promise.resolve(),
          completion: Promise.resolve()
        };
      }
    }
  });
  const grant = adapter.prepareBatchChildren(["task_child"], undefined, "direct");
  const request = {
    schema_version: 1 as const,
    pipeline_id: "standard",
    pipeline_version: "1.0.0" as const,
    input: {
      topic: "child"
    }
  };
  await expect(adapter.startBatchChild("task_child", request, {})).rejects.toThrow("batch_pin_not_owned");
  await expect(adapter.startBatchChild("task_other", request, grant)).rejects.toThrow("batch_pin_not_owned");
  await adapter.startBatchChild("task_child", request, grant);
  expect(pins).toBe(0);
  expect(submits).toBe(1);
  const metadata = (await new FileTaskSessionStore(root).list({
    limit: 10
  })).items[0]!;
  expect((await new FileCreationSessionStore(root).get(metadata.task_session_id))?.operations).toHaveLength(1);
  expect(owners.length).toBeGreaterThan(0);
  expect(owners.every(owner => owner[0] === metadata.task_session_id)).toBe(true);
  expect(held).toEqual([]);
});
it("restores the originally pinned provider snapshot before resuming a prepared entry", async () => {
  const {
    createProviderConfigSnapshot
  } = await import("@onepix/provider-adapters");
  const root = await mkdtemp(join(tmpdir(), "creation-pin-restart-"));
  roots.push(root);
  const snapshot = createProviderConfigSnapshot({
    schema_version: 6,
    revision: 1,
    profiles: [],
    defaults: {},
    agent_defaults: {}
  });
  let starts = 0;
  const retained: unknown[] = [];
  const dependencies: entry.DesktopCreationEntryDependencies = {
    root,
    metadata: new FileTaskSessionStore(root),
    clock: {
      now: () => new Date("2026-09-07T00:00:00Z")
    },
    workspaces: {
      async load(task_id) {
        return {
          schema_version: 1,
          task_id,
          display_title: "Film",
          output_policy: "global",
          created_at: "2026-09-07T00:00:00Z",
          updated_at: "2026-09-07T00:00:00Z"
        };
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
    savedSnapshots: {
      async loadForTask() {
        return snapshot;
      }
    },
    snapshots: {
      async retainForTasks(_ids, _scope, options) {
        retained.push(options);
        return {
          snapshot,
          async activate() {},
          async release() {}
        };
      }
    },
    kernel: {
      async cancel() {},
      startWithAcceptance() {
        starts++;
        return {
          accepted: Promise.resolve(),
          completion: Promise.resolve()
        };
      }
    }
  };
  const original = new entry.DesktopCreationEntry(dependencies);
  const save = original.sessions.store.save.bind(original.sessions.store);
  let crashed = false;
  original.sessions.store.save = async (state, revision) => {
    if (!crashed && state.operations.some(op => op.status === "dispatched")) {
      crashed = true;
      throw Error("crash_before_dispatch");
    }
    return save(state, revision);
  };
  const request = {
    schema_version: 1 as const,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    input: {
      topic: "film"
    }
  };
  await expect(original.start("task_pin_restart", request)).rejects.toThrow("crash_before_dispatch");
  expect(starts).toBe(0);
  await new entry.DesktopCreationEntry(dependencies).start("task_pin_restart", request);
  expect(starts).toBe(1);
  expect(retained).toEqual([undefined, {
    recoverySnapshot: snapshot
  }]);
});
it("verifies an original final ref from durable output after the live manifest is gone", async () => {
  const {
    artifactRefSchema,
    taskEventRecordSchema
  } = await import("@onepix/domain");
  const root = await mkdtemp(join(tmpdir(), "creation-artifact-restart-"));
  roots.push(root);
  const bytes=new Uint8Array([1,2,3]);let origin:{kind:"creation";operation_id:string;task_session_id:string}|undefined;
  const ref = artifactRefSchema.parse({
    schema_version: 1,
    task_id: "task_final",
    id: `art_${"0".repeat(24)}vi`,
    kind: "video",
    digest:createHash("sha256").update(bytes).digest("hex")
  });
  const output = {
    schema_version: 1,
    task_id: ref.task_id,
    pipeline: {
      id: "image-to-video",
      version: "1.0.0"
    },
    final_video: {
      artifact: ref,
      path: "video/final.mp4",
      size: 3,
      probe: {
        format: {
          duration: 2,
          format_name: "mp4"
        },
        streams: [{
          codec_type: "video",
          codec_name: "h264",
          width: 1920,
          height: 1080,
          r_frame_rate: "30/1"
        }]
      }
    },
    first_image: {
      schema_version: 1,
      task_id: ref.task_id,
      id: `res_${"a".repeat(26)}`,
      digest: "b".repeat(64)
    },
    selected_image_count: 1,
    ignored_image_count: 0,
    prompt: "A film",
    selection: {
      profile_id: `provider_profile_${"a".repeat(26)}`,
      provider_id: "fixture",
      model_id: "fixture"
    },
    warnings: []
  };
  const terminal = taskEventRecordSchema.parse({
    schema_version: 1,
    task_id: ref.task_id,
    journal_sequence: 0,
    kind: "pipeline",
    event: {
      schema_version: 1,
      sequence: 0,
      timestamp: "2026-09-07T00:00:00Z",
      type: "pipeline.completed",
      output
    }
  });
  const dependencies: entry.DesktopCreationEntryDependencies = {
    root,
    metadata: new FileTaskSessionStore(root),
    clock: {
      now: () => new Date("2026-09-07T00:00:00Z")
    },
    workspaces: {
      async load(task_id) {
        return {
          schema_version: 1,
          task_id,
          display_title: "Film",
          output_policy: "global",
          created_at: "2026-09-07T00:00:00Z",
          updated_at: "2026-09-07T00:00:00Z"
        };
      }
    },
    tasks: {
      async loadRun() {return origin?{schema_version:1,task_id:ref.task_id,pipeline_id:"image-to-video",pipeline_version:"1.0.0",provider_invocation_scope:"direct",origin,status:"completed",created_at:"2026-09-07T00:00:00Z",updated_at:"2026-09-07T00:00:00Z"}:undefined;},
      async loadMetadata() {
        return undefined;
      }
    },
    events: {
      async read() {
        return [terminal];
      }
    },
    artifacts: {
      async list(task_id) {
        return [{
          schema_version: 1,
          task_id,
          kind: "video",
          path: "video/final.mp4",
          sha256: ref.digest,
          size: 3,
          created_at: "2026-09-07T00:00:00Z"
        }];
      },
      async get() {
        return bytes;
      }
    },
    snapshots: {
      async retainForTasks() {
        return {
          async activate() {},
          async release() {}
        };
      }
    },
    kernel: {
      async cancel() {},
      startWithAcceptance(_id,_request,options) {
        if(options?.origin?.kind!=="creation")throw Error("actual_creation_origin_required");origin=options.origin;
        return {
          accepted: Promise.resolve(),
          completion: Promise.resolve()
        };
      }
    }
  };
  await new entry.DesktopCreationEntry(dependencies).start(ref.task_id, {
    schema_version: 1,
    pipeline_id: "image-to-video",
    pipeline_version: "1.0.0",
    input: {
      prompt: "film"
    }
  });
  const restarted = new entry.DesktopCreationEntry(dependencies);
  expect(await restarted.verifyOriginalFinalArtifact(ref)).toBe(true);
  expect(await restarted.originalFinalArtifactLocation(ref)).toEqual({ path: "video/final.mp4", size: 3 });
  const wrongRef = artifactRefSchema.parse({
    ...ref,
    id: `art_${"b".repeat(26)}`
  });
  expect(await restarted.verifyOriginalFinalArtifact(wrongRef)).toBe(false);
  expect(await restarted.originalFinalArtifactLocation(wrongRef)).toBeUndefined();
  expect(await restarted.verifyOriginalFinalArtifact(artifactRefSchema.parse({
    ...ref,
    digest: "c".repeat(64)
  }))).toBe(false);
});
it("settles the original typed transcription receipt across restart without completing a video document", async () => {
  const {
    resourceRefSchema,
    taskEventRecordSchema,
    taskRunSchema
  } = await import("@onepix/domain");
  const root = await mkdtemp(join(tmpdir(), "creation-transcription-"));
  roots.push(root);
  const now = "2026-09-07T00:00:00Z";
  const task_id = "task_transcript";
  let origin:{kind:"creation";operation_id:string;task_session_id:string}|undefined;
  let starts = 0;
  let completed = false;
  let verified = 0;
  const audio = resourceRefSchema.parse({
    schema_version: 1,
    task_id,
    id: `res_${"a".repeat(26)}`,
    digest: "b".repeat(64)
  });
  const selection = {
    profile_id: `provider_profile_${"a".repeat(26)}`,
    provider_id: "fixture",
    model_id: "fixture"
  };
  const output = {
    schema_version: 1,
    task_id,
    pipeline: {
      id: "audio-transcription",
      version: "1.0.0"
    },
    audio,
    selection,
    transcript: "The original transcript."
  };
  const terminal = taskEventRecordSchema.parse({
    schema_version: 1,
    task_id,
    journal_sequence: 0,
    kind: "pipeline",
    event: {
      schema_version: 1,
      sequence: 0,
      timestamp: now,
      type: "pipeline.completed",
      output
    }
  });
  const metadata = new FileTaskSessionStore(root);
  const dependencies: entry.DesktopCreationEntryDependencies = {
    root,
    metadata,
    clock: {
      now: () => new Date(now)
    },
    workspaces: {
      async load(id) {
        return {
          schema_version: 1,
          task_id: id,
          display_title: "Transcription",
          output_policy: "global",
          created_at: now,
          updated_at: now
        };
      }
    },
    tasks: {
      async loadRun() {
        return completed ? taskRunSchema.parse({
          schema_version: 1,
          task_id,
          pipeline_id: "audio-transcription",
          pipeline_version: "1.0.0",
          provider_invocation_scope: "direct",origin,
          status: "completed",
          created_at: now,
          updated_at: now
        }) : undefined;
      },
      async loadMetadata() {
        return undefined;
      }
    },
    events: {
      async read() {
        return [terminal];
      }
    },
    inputs: {
      async verify(ref) {
        expect(ref).toEqual(audio);
        verified++;
      }
    },
    artifacts: {
      async list() {
        throw Error("No fabricated transcript artifact");
      },
      async get() {
        throw Error("No fabricated transcript artifact");
      }
    },
    snapshots: {
      async retainForTasks() {
        return {
          async activate() {},
          async release() {}
        };
      }
    },
    kernel: {
      async cancel() {},
      startWithAcceptance(_id,_request,options) {
        if(options?.origin?.kind!=="creation")throw Error("actual_creation_origin_required");origin=options.origin;
        starts++;
        completed = true;
        return {
          accepted: Promise.resolve(),
          completion: Promise.resolve()
        };
      }
    }
  };
  const request = {
    schema_version: 1 as const,
    pipeline_id: "audio-transcription",
    pipeline_version: "1.0.0",
    input: {
      schema_version: 1,
      audio,
      selection,
      language_hints: []
    }
  };
  await new entry.DesktopCreationEntry(dependencies).start(task_id, request);
  const id = (await metadata.list({
    limit: 10
  })).items[0]!.task_session_id;
  const state = (await new FileCreationSessionStore(root).get(id))!;
  expect(state.operations[0]).toMatchObject({
    status: "succeeded",
    provider_receipt: task_id,
    outcome: {
      status: "succeeded",
      provider_receipt: task_id,
      artifacts: []
    }
  });
  expect(state.document.revision).toBe(0);
  expect(state.session.phase).not.toBe("completed");
  expect(requireVideoCreationDocument(state.document).timeline.clips).toEqual([]);
  expect(state.document.artifacts).toEqual([]);
  await new entry.DesktopCreationEntry(dependencies).start(task_id, request);
  expect(starts).toBe(1);
  expect(verified).toBeGreaterThan(0);
  expect(terminal.event).toMatchObject({
    output: {
      transcript: "The original transcript."
    }
  });
});
it("recreates the original work after interruption between admission and session publication", async () => {
  const {
    createProviderConfigSnapshot
  } = await import("@onepix/provider-adapters");
  const root = await mkdtemp(join(tmpdir(), "creation-admission-publication-"));
  roots.push(root);
  const now = "2026-09-07T00:00:00Z";
  const snapshot = createProviderConfigSnapshot({
    schema_version: 6,
    revision: 1,
    profiles: [],
    defaults: {},
    agent_defaults: {}
  });
  let starts = 0;
  const metadata = new FileTaskSessionStore(root);
  const dependencies: entry.DesktopCreationEntryDependencies = {
    root,
    metadata,
    clock: {
      now: () => new Date(now)
    },
    workspaces: {
      async load(task_id) {
        return {
          schema_version: 1,
          task_id,
          display_title: "Original work",
          output_policy: "global",
          created_at: now,
          updated_at: now
        };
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
    snapshots: {
      async retainForTasks() {
        return {
          snapshot,
          async activate() {},
          async release() {}
        };
      }
    },
    savedSnapshots: {
      async loadForTask() {
        return snapshot;
      }
    },
    kernel: {
      async cancel() {},
      startWithAcceptance() {
        starts++;
        return {
          accepted: Promise.resolve(),
          completion: Promise.resolve()
        };
      }
    }
  };
  const first = new entry.DesktopCreationEntry(dependencies);
  const save = first.admissions.save.bind(first.admissions);
  first.admissions.save = async admission => {
    await save(admission);
    throw Error("crash_after_admission");
  };
  const request = {
    schema_version: 1 as const,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    input: {
      topic: "Original request"
    }
  };
  await expect(first.start("task_admission_gap", request)).rejects.toThrow("crash_after_admission");
  const owner = (await metadata.list({
    limit: 10
  })).items[0]!;
  expect(await first.sessions.get(owner.task_session_id)).toBeUndefined();
  expect(starts).toBe(0);
  const restarted = new entry.DesktopCreationEntry(dependencies);
  await restarted.start("task_admission_gap", request);
  await restarted.start("task_admission_gap", request);
  const state = (await restarted.sessions.get(owner.task_session_id))!;
  expect(state.session.task_session_id).toBe(owner.task_session_id);
  expect(state.operations).toHaveLength(1);
  expect(starts).toBe(1);
  expect((await metadata.list({
    limit: 10
  })).items).toHaveLength(1);
  expect(await restarted.admissions.get(state.operations[0]!.id)).toMatchObject({
    task_session_id: owner.task_session_id,
    request
  });
});

it("keeps exact standalone local composition free of upstream provider pins",async()=>{
 const root=await mkdtemp(join(tmpdir(),"desktop-local-composition-"));roots.push(root);let starts=0;
 const controller=new entry.DesktopCreationEntry({root,metadata:new FileTaskSessionStore(root),resources:{resolve:async()=>({pages:[sourcePage("Approved method")],diagnostics:[]})},workspaces:{load:async task_id=>({schema_version:1,task_id,display_title:"Local composition",output_policy:"global",created_at:"2026-09-08T00:00:00Z",updated_at:"2026-09-08T00:00:00Z"})},clock:{now:()=>new Date("2026-09-08T00:00:00Z")},snapshots:{retainForTasks:async()=>{throw Error("local retained provider pin");}},savedSnapshots:{loadForTask:async()=>{throw Error("local loaded provider pin");}},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},kernel:{cancel:async()=>{},startWithAcceptance:()=>{starts++;return{accepted:Promise.resolve(),completion:Promise.resolve()};}}});
 await controller.start("task_local_composition",{schema_version:1,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input:{schema_version:1,intent:{execution_id:"execution1",owner:{kind:"creation",admission_id:"composition1"}},expected_owner_digest:"a".repeat(64)}});expect(starts).toBe(1);
 const request={schema_version:1 as const,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input:{schema_version:1,intent:{execution_id:"approved_execution",owner:{kind:"creation",admission_id:"approved_composition"}},expected_owner_digest:"b".repeat(64)}};
 const approved=await controller.prepareApproved({task_id:"task_approved_local",operation_id:"approved_operation",request,budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0}});
 expect(approved.resources).toEqual([creationAppliedResourceProof(sourcePage("Approved method"))]);
 expect(approved.request).toEqual(request);expect(approved.models).toEqual([]);expect(approved.provider_snapshot).toBeUndefined();
});

it("refuses authentic admission against standalone completion without artifact or provider fallback",async()=>{
 const root=await mkdtemp(join(tmpdir(),"desktop-completed-no-verifier-"));roots.push(root);
 const {creationAdmissionSchema}=await import("@onepix/agent-contracts"),{creationFixture}=await import("../../../../packages/domain/test/creation-fixture.js");
 const document=creationFixture(),task_id="task_no_verifier";
 const raw=creationAdmissionSchema.parse({schema_version:2,operation_id:"original",task_id,task_session_id:`task_session_${"s".repeat(26)}`,scope:"global",document,input_revision:document.revision,resource_catalog_revision:0,request:{schema_version:1,pipeline_id:"creation.compose",pipeline_version:"1.0.0",input:{}},resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0},source:{kind:"direct"},input_digest:"a".repeat(64),identity_digest:"b".repeat(64),admitted_at:"2026-09-08T00:00:00Z",intent_journal_revision:null});
 const input_digest=createHash("sha256").update(canonicalCreationValue(raw.request)).digest("hex"),pinned={...raw,input_digest},admission=creationAdmissionSchema.parse({...pinned,identity_digest:createHash("sha256").update(canonicalCreationValue(creationAdmissionIdentity(pinned))).digest("hex")});
 const forbidden=()=>{throw Error("No fallback authority");};
 const current=new entry.DesktopCreationEntry({root,clock:{now:()=>new Date("2026-09-08T00:00:00Z")},metadata:new FileTaskSessionStore(root),workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>({schema_version:1,task_id,pipeline_id:"creation.compose",pipeline_version:"1.0.0",provider_invocation_scope:"direct",status:"completed",created_at:"2026-09-08T00:00:00Z",updated_at:"2026-09-08T00:00:00Z"}),loadMetadata:async()=>forbidden()},events:{read:async()=>[{schema_version:1,task_id,journal_sequence:0,kind:"pipeline",event:{schema_version:1,sequence:0,timestamp:"2026-09-08T00:00:00Z",type:"pipeline.completed",output:{claimed:"done"}}}]},artifacts:{list:async()=>forbidden(),get:async()=>forbidden()},snapshots:{retainForTasks:async()=>forbidden()},kernel:{startWithAcceptance:()=>forbidden(),cancel:async()=>forbidden()}});
 await current.admissions.save(admission);expect(await current.admissions.get(admission.operation_id)).toEqual(admission);
 await expect(current.lookup(admission)).rejects.toThrow("creation_original_origin_mismatch");
});

// Every case below prepares verified packaged resources in a fresh native store.
const freshAdmissionDeadlineMs = 180_000;
const freshAdmissionTestTimeoutMs = freshAdmissionDeadlineMs + 20_000;

it("prepares fresh direct admission through production Access only after immutable original publication",async()=>{
 const {packagedCreationFixture}=await import("./packaged-creation-fixture.js"),f=await packagedCreationFixture({originalDeadlineMs:freshAdmissionDeadlineMs});let passed=false;
 try{
  const task_id=`task_${"d".repeat(26)}`;await f.workspace(task_id);
  const style=(await f.sources.inventory.headers()).find(item=>item.metadata.ref.id==="onepix.1080x1920.image-default")!.metadata.ref;
  const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"fresh",authoring:{schema_version:1,style}}};
  await f.entry.start(task_id,request);
  const admission=(await f.entry.originalAdmission(task_id))!,state=(await f.entry.sessions.get(admission.task_session_id))!;
  expect(admission.source.kind).toBe("direct");expect(admission.document.resource_bindings).toEqual([{ref:style,dependencies:[expect.objectContaining({id:`${style.id}.layout`}),expect.objectContaining({id:`${style.id}.brand`})]}]);expect(state.operations[0]!.resource_versions).toEqual(admission.document.resource_bindings);expect(state.session.confirmations).toEqual([]);
  expect(f.stats().renders).toBe(0);expect(f.stats().preparations).toBeGreaterThan(0);expect(f.nativeCaptures()).toBe(0);expect(f.stats().calls).toBe(1);const count=f.stats();
  await f.entry.start(task_id,request);expect(f.stats()).toEqual(count);expect(await f.entry.admissions.get(admission.operation_id)).toEqual(admission);passed=true;
 }finally{await f.close(passed);}
},freshAdmissionTestTimeoutMs);

it("prepares genuine fresh batch child delegation through production Access and retains original unknown retry",async()=>{
 const {packagedCreationFixture}=await import("./packaged-creation-fixture.js"),f=await packagedCreationFixture({originalDeadlineMs:freshAdmissionDeadlineMs});let passed=false;
 try{const id=`task_${"b".repeat(26)}`;await f.workspace(id);const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"batch child"}},grant=f.entry.prepareBatchChildren([id],undefined,"direct");
  await f.entry.startBatchChild(id,request,grant);const original=(await f.entry.originalAdmission(id))!,state=(await f.entry.sessions.get(original.task_session_id))!;
  expect(original.source.kind).toBe("direct");expect(original.resource_selection_intent).toBeDefined();expect(state.operations[0]!.resource_versions).toEqual(original.document.resource_bindings);expect(state.session.confirmations).toEqual([]);expect(f.submissions[0]!.options).toMatchObject({provider_invocation_scope:"direct"});
  const counts=f.stats();await f.entry.startBatchChild(id,request,grant);expect(f.stats()).toEqual(counts);expect(await f.entry.admissions.get(original.operation_id)).toEqual(original);passed=true;
 }finally{await f.close(passed);}
},freshAdmissionTestTimeoutMs);

 it("submits original direct after completed readiness beyond shared240000 without borrowing a task deadline",async()=>{
 const {packagedCreationFixture}=await import("./packaged-creation-fixture.js"),f=await packagedCreationFixture({originalDeadlineMs:freshAdmissionDeadlineMs});let passed=false;
 try{const id=`task_${"e".repeat(26)}`;await f.workspace(id);const originalResolve=f.access.resolve;
 f.entry.dependencies.resources={...f.entry.dependencies.resources!,resolve:async(...args)=>{const result=await originalResolve(...args);f.advance(240001);return result;}};
 await f.entry.start(id,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"original age is not resource lifetime"}});
 const admission=(await f.entry.originalAdmission(id))!;expect(admission.resource_selection_intent).toBeDefined();expect((await f.entry.sessions.get(admission.task_session_id))!.operations[0]!.resource_versions).toEqual(admission.document.resource_bindings);expect(f.stats().calls).toBe(1);expect(f.stats().renders).toBe(0);expect(f.stats().preparations).toBeGreaterThan(0);passed=true;
 }finally{await f.close(passed);}
 },freshAdmissionTestTimeoutMs);

 it.each(["default","cancel","shutdown"] as const)("refuses %s moved after actual readiness before direct operation admission",async boundary=>{
 const {packagedCreationFixture}=await import("./packaged-creation-fixture.js"),f=await packagedCreationFixture({originalDeadlineMs:freshAdmissionDeadlineMs});let passed=false;
 try{const id=`task_${"g".repeat(26)}`;await f.workspace(id);const originalResolve=f.access.resolve;
 f.entry.dependencies.resources={...f.entry.dependencies.resources!,resolve:async(...args)=>{const result=await originalResolve(...args);
 if(boundary==="default"){const {StyleResourceOwner}=await import("@onepix/library-management"),{unwrapResource}=await import("@onepix/application");const owner=new StyleResourceOwner({...f.sources.ownerDependencies.style,files:f.sources.files,bytesDigest:f.sources.bytesDigest,validation:{validate:async()=>{throw Error("no_validation_for_default");}}});unwrapResource(await owner.mutate({actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_default_after_ready",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"set_default",change:{slot:{kind:"style",scope:{kind:"global"},purpose:"creation"},expected_revision:null,target:null},reason:"Actual default changes before adoption"}));}
 else if(boundary==="cancel")await f.entry.cancel(id);else f.consumer.abort(Error("actual_utility_shutdown"));return result;}};
 await expect(f.entry.start(id,{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"pre-admission fence"}})).rejects.toThrow();const admission=(await f.entry.originalAdmission(id))!;expect((await f.entry.sessions.get(admission.task_session_id))!.operations).toEqual([]);expect(f.stats().calls).toBe(0);expect(f.stats().renders).toBe(0);expect(f.stats().preparations).toBeGreaterThan(0);passed=true;
 }finally{await f.close(passed);}
 },freshAdmissionTestTimeoutMs);

 it("retains genuine committed direct Style binding after later default changes without new preparation",async()=>{
 const {packagedCreationFixture}=await import("./packaged-creation-fixture.js"),f=await packagedCreationFixture({originalDeadlineMs:freshAdmissionDeadlineMs});let passed=false;
 try{const id=`task_${"p".repeat(26)}`;await f.workspace(id);const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"pinned original"}};await f.entry.start(id,request);
 const admission=(await f.entry.originalAdmission(id))!,counts=f.stats(),{StyleResourceOwner}=await import("@onepix/library-management"),{unwrapResource}=await import("@onepix/application");const owner=new StyleResourceOwner({...f.sources.ownerDependencies.style,files:f.sources.files,bytesDigest:f.sources.bytesDigest,validation:{validate:async()=>{throw Error("no_validation_for_default");}}});unwrapResource(await owner.mutate({actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_default_after_commit",timestamp:f.clock.now().toISOString()},{schema_version:1,action:"set_default",change:{slot:{kind:"style",scope:{kind:"global"},purpose:"creation"},expected_revision:null,target:null},reason:"Later default cannot retarget original Work"}));
 const metadata=(await f.metadata.get(admission.task_session_id))!,state=(await f.entry.sessions.get(admission.task_session_id))!,resolved=await f.access.resolve(metadata,{original:state.session,stage:state.session.current_stage,signal:f.consumer.signal});const binding=admission.document.resource_bindings[0]!;expect(admission.document.resource_bindings).toHaveLength(1);expect(resolved.styleRoot).toEqual(binding.ref);expect(resolved.stylePins).toEqual([binding.ref,...(binding.dependencies??[])]);expect(f.stats()).toEqual(counts);await f.entry.start(id,request);expect(f.stats()).toEqual(counts);expect(await f.entry.admissions.get(admission.operation_id)).toEqual(admission);passed=true;
 }finally{await f.close(passed);}
 },freshAdmissionTestTimeoutMs);
