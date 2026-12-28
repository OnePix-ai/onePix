import { requireVideoCreationDocument } from "@onepix/domain";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import * as execution from "../src/index.js";
import * as persistence from "../../persistence/src/index.js";
import { CreationSessionService } from "@onepix/application";
import { matchesCreationAdmissionJournal } from "@onepix/agent-contracts";
import { catalogFixture } from "../../agent-contracts/test/creation-catalog-fixture.js";
import { creationFixture } from "../../application/test/creation-fixture.js";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {
    recursive: true,
    force: true
  })));
});
const id = `task_session_${"a".repeat(26)}`;
const clock = {
  now: () => new Date("2026-09-07T00:00:00Z")
};
it("yields a just-opened successor on execution lease loss without leaving an active cursor", async () => {
 const root=await mkdtemp(join(tmpdir(),"creation-resume-"));roots.push(root);
 const store=new persistence.FileCreationSessionStore(root),sessions=new CreationSessionService({store,clock});
 const journal=new persistence.FileCreationJournalStore(root),admissions=new persistence.FileCreationAdmissionStore(root);
 await sessions.create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
 const state=(await sessions.get(id))!;
 const input={task_session_id:id,continuation_id:"opening",model_call_limit:5,tool_call_limit:3};
 const {task_session_id,...limits}=input;
 await journal.append({schema_version:2,task_session_id,event_id:"start",sequence:0,timestamp:clock.now().toISOString(),
  document_revision:state.document.revision,stage:state.session.current_stage,payload:{type:"continuation.start",...limits}},null);
 const lease=new AbortController();
 const controller=new execution.CreationController({sessions,journal,admissions,clock,
  kernel:{id:"unused",submit:async()=>{throw Error("No media effect");},lookup:async()=>({status:"unknown"})},
  runners:{open:async()=>{lease.abort(Error("lease")); throw lease.signal.reason;},
   executionInterruption:()=>({schema_version:1,reason:"execution_lease_lost",request_status:"not_dispatched"})}});
 const result=await controller.continue({...input,signal:lease.signal});
 expect(result).toMatchObject({status:"blocked",reason:"execution_lease_lost"});
 expect((await journal.readHead(id))?.continuation).toMatchObject({status:"yielded",model_calls:0});
 expect((await journal.page(id)).items.at(-1)?.payload).toMatchObject({type:"continuation.yield",reason:"execution_lease_lost"});
});

it("persists an explicit Continue recovery marker once without changing work or original allowance",async()=>{
 const root=await mkdtemp(join(tmpdir(),"manual-recovery-control-"));roots.push(root);
 const store=new persistence.FileCreationSessionStore(root),sessions=new CreationSessionService({store,clock}),journal=new persistence.FileCreationJournalStore(root),admissions=new persistence.FileCreationAdmissionStore(root);
 await sessions.create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
 const before=await sessions.get(id),controller=new execution.CreationController({sessions,journal,admissions,clock,kernel:{id:"unused",submit:async()=>{throw Error("No media effect");},lookup:async()=>({status:"unknown"})}});
 const input={task_session_id:id,operation_id:"manual_continue",text:"Continue creation",restart_recovery:true as const};
 await controller.recordIntent(input);await controller.recordIntent(input);
 const events=(await journal.page(id)).items;expect(events).toHaveLength(1);expect(events[0]!.payload).toEqual({type:"control.notice",text:"Continue creation",restart_recovery:true});
 expect(await sessions.get(id)).toEqual(before);
 await expect(controller.recordIntent({task_session_id:id,operation_id:input.operation_id,text:input.text})).rejects.toThrow("journal_id_conflict");
});
it.each(["lookup","adoption"])("retains original recovery state when ownership expires during %s without dispatch or publication",async phase=>{
 const root=await mkdtemp(join(tmpdir(),"creation-guarded-recovery-"));roots.push(root);
 const store=new persistence.FileCreationSessionStore(root),sessions=new CreationSessionService({store,clock}),admissions=new persistence.FileCreationAdmissionStore(root),journal=new persistence.FileCreationJournalStore(root);
 const document=creationFixture(),control=new AbortController(),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 let submits=0,published=0;
 const controller=new execution.CreationController({sessions,admissions,journal,clock,kernel:{id:"kernel",submit:async()=>{submits++;return{status:"running",provider_receipt:"original-receipt"};},lookup:async()=>{if(phase==="lookup"){entered.resolve();await release.promise;}return{status:"succeeded",provider_receipt:"original-receipt",artifacts:[document.artifacts[0]!.content]};}},adoption:{published:async()=>{published++;},resolve:async()=>{if(phase==="adoption"){entered.resolve();await release.promise;}return{...document,revision:1};}}});
 await controller.startDirect({operation_id:"guarded-direct",task_id:"task_original",task_session_id:id,scope:"global",input_revision:0,document,resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:1,max_cost_microunits:100},request:{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"original"}},estimated_cost:{kind:"known",microunits:20}});
 const recovery=controller.recover(id,"guarded-direct",{signal:control.signal,verify:async()=>{control.signal.throwIfAborted();}});void recovery.catch(()=>{});await entered.promise;
 const original=await store.get(id);control.abort(Error("original owner expired"));release.resolve();await expect(recovery).rejects.toThrow();
 expect(await store.get(id)).toEqual(original);expect(await store.getDocument(id,1)).toBeUndefined();expect(submits).toBe(1);expect(published).toBe(0);
});
it("owns the exact direct input durably before kernel submission and recovers the original receipt without a second submission", async () => {
  expect(execution).toHaveProperty("CreationController");
  const root = await mkdtemp(join(tmpdir(), "creation-controller-"));
  roots.push(root);
  const store = new persistence.FileCreationSessionStore(root);
  const sessions = new CreationSessionService({
    store,
    clock
  });
  const admissions = new persistence.FileCreationAdmissionStore(root);
  const journal = new persistence.FileCreationJournalStore(root);
  let submits = 0;
  let lookups = 0;
  const dependencies: execution.CreationControllerDependencies = {
    sessions,
    admissions,
    journal,
    clock,
    kernel: {
      id: "kernel",
      async submit(admission) {
        submits++;
        expect(await admissions.get(admission.operation_id)).toEqual(admission);
        const work = await store.get(id);
        expect(work?.operations[0]?.status).toBe("dispatched");
        expect(work?.session.confirmations).toEqual([]);
        return {
          status: "running",
          provider_receipt: "task_11111111111111111111111111"
        };
      },
      async lookup() {
        lookups++;
        return {
          status: "unknown",
          provider_receipt: "task_11111111111111111111111111",
          actual_cost_microunits: 17
        };
      }
    }
  };
  const controller = new execution.CreationController(dependencies);
  const request: import("@onepix/agent-contracts").CreationDirectInput = {
    operation_id: "direct_1",
    task_id: "task_11111111111111111111111111",
    task_session_id: id,
    scope: "global",
    input_revision: 0,
    document: creationFixture(),
    resource_catalog_revision: 0,
    resources: [],
    models: [],
    budget: {
      max_calls: 1,
      max_cost_microunits: 100
    },
    request: {
      schema_version: 1,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      input: {
        topic: "film"
      }
    },
    estimated_cost: {
      kind: "known",
      microunits: 20
    }
  };
  await controller.startDirect(request);
  const restarted = new execution.CreationController({
    ...dependencies,
    admissions: new persistence.FileCreationAdmissionStore(root)
  });
  await restarted.startDirect(request);
  expect(submits).toBe(1);
  expect(lookups).toBe(1);
  expect((await sessions.get(id))?.operations[0]).toMatchObject({
    status: "unknown",
    observed_cost_microunits: 17
  });
  expect((await journal.page(id)).items.filter(event => event.payload.type === "model.decision")).toEqual([]);
  await expect(restarted.startDirect({
    ...request,
    input_revision: 1
  })).rejects.toThrow("admission_identity_conflict");
});
it("adopts verified full-pipeline output without adding plan or stage gates", async () => {
  const root = await mkdtemp(join(tmpdir(), "creation-adoption-"));
  roots.push(root);
  const sessions = new CreationSessionService({
    store: new persistence.FileCreationSessionStore(root),
    clock
  });
  const document = creationFixture();
  let publications=0;
  const controller = new execution.CreationController({
    sessions,
    clock,
    journal: new persistence.FileCreationJournalStore(root),
    admissions: new persistence.FileCreationAdmissionStore(root),
    kernel: {
      id: "kernel",
      async submit() {
        return {
          status: "succeeded",
          artifacts: [document.artifacts[0]!.content]
        };
      },
      async lookup() {
        throw Error("unexpected lookup");
      }
    },
    adoption: {
      async published(admission) {
        expect(admission.operation_id).toBe("complete_1");
        const actual=await sessions.get(id);expect(actual?.document.revision).toBe(1);expect(actual?.receipts.some(receipt=>receipt.operation_id.startsWith("adopt_"))).toBe(true);publications++;
      },
      async resolve() {
        return {
          ...document,
          revision: 1
        };
      }
    }
  });
  await controller.startDirect({
    operation_id: "complete_1",
    task_id: "task_complete",
    task_session_id: id,
    scope: "global",
    input_revision: 0,
    document,
    resource_catalog_revision: 0,
    resources: [],
    models: [],
    budget: {
      max_calls: 1,
      max_cost_microunits: 100
    },
    request: {
      schema_version: 1,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      input: {
        topic: "film"
      }
    },
    estimated_cost: {
      kind: "known",
      microunits: 20
    }
  });
  expect(publications).toBe(1);
  await controller.recover(id,"complete_1");expect(publications).toBe(2);
  expect((await sessions.get(id))?.session).toMatchObject({
    phase: "completed",
    current_stage: "final",
    confirmations: []
  });
});
it("preserves review on ordinary feedback and invalidates only three actual document revisions", async () => {
  const root = await mkdtemp(join(tmpdir(), "creation-feedback-"));
  roots.push(root);
  const sessions = new CreationSessionService({
    store: new persistence.FileCreationSessionStore(root),
    clock
  });
  await sessions.create({
    task_session_id: id,
    scope: "global",
    document: creationFixture(),
    execution_policy: {
      schema_version: 1,
      mode: "interactive"
    },
    resource_catalog_revision: 0
  });
  const journal = new persistence.FileCreationJournalStore(root);
  const controller = new execution.CreationController({
    sessions,
    clock,
    journal,
    admissions: new persistence.FileCreationAdmissionStore(root),
    kernel: {
      id: "kernel",
      async submit() {
        throw Error("unexpected submit");
      },
      async lookup() {
        throw Error("unexpected lookup");
      }
    }
  });
  for (let round = 0; round < 3; round++) {
    const state = (await sessions.get(id))!;
    await sessions.submitReview({
      task_session_id: id,
      expected_revision: state.revision,
      operation_id: `review_${round}`,
      stage: "brief",
      document_revision: state.document.revision,
      artifacts: [{
        id: "image_a",
        revision: 0
      }],
      summary: "Please review"
    });
    await controller.send({
      task_session_id: id,
      event_id: `feedback_${round}`,
      text: `Correction ${round}`
    });
    const waiting = (await sessions.get(id))!;
    expect(waiting.session.pending_review?.id).toBe(`review_${round}`);
    expect(waiting.document).toEqual(state.document);
    await sessions.reviseDocument({task_session_id:id,expected_revision:waiting.revision,operation_id:`actual_revision_${round}`,document:{...waiting.document,revision:waiting.document.revision+1}});
    expect((await sessions.get(id))?.session.pending_review).toBeUndefined();
  }
  const state = (await sessions.get(id))!;
  await expect(controller.confirm({
    task_session_id: id,
    operation_id: "stale",
    expected_revision: state.revision,
    review_id: "review_0",
    document_revision: 0,
    stage: "brief"
  })).rejects.toThrow();
  expect(state.document.revision).toBe(3);
  expect(state.session.confirmations).toEqual([]);
  expect((await journal.page(id)).items.filter(event => event.payload.type === "user.message")).toHaveLength(3);
});
it("replaying a delivered message cannot invalidate a later review", async () => {
  const root = await mkdtemp(join(tmpdir(), "creation-message-replay-"));
  roots.push(root);
  const sessions = new CreationSessionService({
    store: new persistence.FileCreationSessionStore(root),
    clock
  });
  await sessions.create({
    task_session_id: id,
    scope: "global",
    document: creationFixture(),
    execution_policy: {
      schema_version: 1,
      mode: "interactive"
    },
    resource_catalog_revision: 0
  });
  const controller = new execution.CreationController({
    sessions,
    clock,
    journal: new persistence.FileCreationJournalStore(root),
    admissions: new persistence.FileCreationAdmissionStore(root),
    kernel: {
      id: "kernel",
      async submit() {},
      async lookup() {}
    }
  });
  const input = {
    task_session_id: id,
    event_id: "message_once",
    text: "Please prepare a preview"
  };
  await controller.send(input);
  await sessions.submitReview({
    task_session_id: id,
    expected_revision: 0,
    operation_id: "new_review",
    stage: "brief",
    document_revision: 0,
    artifacts: [],
    summary: "Ready"
  });
  await controller.send(input);
  expect((await sessions.get(id))?.session.pending_review?.id).toBe("new_review");
});
it.each(["idle","idle-chat","legacy monetary caps","call-count-overflow","not-sent","not-sent-chat","ordinary-failure","unknown","later-intent","interleaved-edit","charged-time","concurrent","superseded-approval","blocked-continue","blocked-continue-chat","changed-continue","superseded-continue"] as const)("executes the exact stored displayed plan only after a settled, unchanged creator (%s)", async situation => {
  const root = await mkdtemp(join(tmpdir(), "creation-plan-"));
  roots.push(root);
  const sessions = new CreationSessionService({
    store: new persistence.FileCreationSessionStore(root),
    clock
  });
  const document = creationFixture();
  await sessions.create({
    task_session_id: id,
    scope: "global",
    document,
    execution_policy: {
      schema_version: 1,
      mode: "plan_review",
      approved_plan_revision: null
    },
    resource_catalog_revision: 0
  });
  const budget = {
    max_approval_points: 0,
    max_cost_microunits: 100,
    max_time_ms: 1000,
    max_tool_calls: 1
  };
  const bundle = {
    schema_version: 1,
    agent_session_id: `agt_${"a".repeat(32)}`,
    bundle_digest: "a".repeat(64),
    context_digest: "b".repeat(64),
    model_digest: "c".repeat(64),
    prompt_digest: "d".repeat(64),
    registry_digest: "e".repeat(64),
    skill_set_digest: "f".repeat(64),
    plan_id: `pln_${"a".repeat(32)}`,
    status: "awaiting_approval",
    citations: [],
    execution_request: {
      kind: "standard",
      input: {
        topic: "approved"
      }
    },
    skill: {
      id: "creator",
      version: "1.0.0"
    },
    plan: {
      schema_version: 1,
      approval_points: [],
      budget,
      capability_requirements: [],
      constraints: {},
      estimates: {
        approval_points: 0,
        cost_microunits: 20,
        time_ms: 100,
        tool_calls: 1
      },
      max_steps: 1,
      pipeline: {
        id: "standard",
        version: "1.0.0"
      },
      steps: [{
        description: "Create",
        id: "generate",
        stage: "generate_content",
        tools: [{
          id: "content.generate",
          version: "1.0.0"
        }],
        version: "1.0.0"
      }],
      target_artifacts: [{
        kind: "video",
        path: "output.mp4"
      }]
    }
  };
  let resolves = 0;
  let submits = 0;
  const admissions = new persistence.FileCreationAdmissionStore(root);
  const journal = new persistence.FileCreationJournalStore(root);
  const continuation_id = "original_creator";
  const write = async (event_id:string,payload:import("@onepix/agent-contracts").CreationJournalEventV2["payload"]) => {
    const head = await journal.readHead(id);
    return journal.append({schema_version:2,task_session_id:id,document_revision:document.revision,stage:"brief",event_id,
      sequence:head?.event_count??0,timestamp:clock.now().toISOString(),payload},head?.revision??null);
  };
  const chat = async () => {
    await write("chat_question",{type:"recovery.chat.message",text:"What did the old execution do?"});
    await write("chat_answer",{type:"recovery.chat.reply",message_event_id:"chat_question",text:"The plan remains available."});
  };
  const continueRecovery = ["blocked-continue", "blocked-continue-chat", "changed-continue", "superseded-continue"].includes(situation);
  if (situation !== "idle" && situation !== "idle-chat") {
    await write("start",{type:"continuation.start",continuation_id,model_call_limit:2,tool_call_limit:2,active_time_policy:{schema_version:1,max_active_ms:10000,max_dispatch_ms:5000}});
    if (continueRecovery) await write("reply", { type: "continuation.yield", continuation_id, reason: "reply" });
    else {
      await write("req",{type:"model.request",continuation_id,resource_catalog:catalogFixture(),resource_context_issues:[],applied_resources:[]});
      await write("reserve",{type:"execution.time.reserve",continuation_id,call_event_id:"req",kind:"model",reserved_ms:5000});
      if(situation==="interleaved-edit") await write("edit",{type:"control.notice",text:"Stop the current step"});
      await write("settle",{type:"execution.time.settle",continuation_id,call_event_id:"req",elapsed_ms:situation==="charged-time"?1:0});
      await write("fail",{type:situation==="unknown"?"model.unknown":"model.failure",continuation_id,request_event_id:"req",
        message:situation==="ordinary-failure"?"Provider unavailable":"Model request was not sent: execution ownership lost"});
      if(situation==="later-intent") await write("edit",{type:"user.message",text:"Changed the scene"});
    }
  }
  const controller = new execution.CreationController({
    sessions,clock,admissions,journal,
    plans: {
      async resolve() {
        resolves++;
        return {
          plan_revision: 3,
          bundle,
          input: {
            operation_id: "plan_1",
            task_id: "task_plan",
            task_session_id: id,
            scope: "global",
            input_revision: 0,
            document,
            resource_catalog_revision: 0,
            resources: [],
            models: [],
            budget: {
              max_calls: situation === "call-count-overflow" ? 2 : 1,
              max_cost_microunits: situation === "legacy monetary caps" ? 101 : 100
            },
            estimated_cost: {
              kind: "known",
              microunits: 20
            },
            request: {
              schema_version: 1,
              pipeline_id: "standard",
              pipeline_version: "1.0.0",
              input: {
                topic: "approved"
              }
            }
          }
        };
      }
    },
    kernel: {
      id: "kernel",
      async submit(admission) {
        submits++;
        expect(admission.source).toMatchObject({
          kind: "approved_plan",
          approval_id: "approval_1",
          plan_revision: 3
        });
        return {
          status: "running",
          provider_receipt: "task_plan"
        };
      },
      async lookup() {
        return {
          status: "running",
          provider_receipt: "task_plan"
        };
      }
    }
  });
  const request = {
    task_session_id: id,
    operation_id: "plan_1",
    expected_revision: 0,
    plan_id: bundle.plan_id,
    plan_revision: 3,
    approval_id: "approval_1"
  };
  await expect(controller.approvePlan({
    ...request,
    plan_revision: 4
  })).rejects.toThrow("plan_approval_mismatch");
  if(situation==="call-count-overflow"){
    await expect(controller.approvePlan(request)).rejects.toThrow("plan_approval_mismatch");
    expect(submits).toBe(0);
    return;
  }
  if (continueRecovery) {
    const setPolicy = sessions.setPolicy.bind(sessions);
    sessions.setPolicy = async (...args) => { await setPolicy(...args); throw Error("host_stopped"); };
    await expect(controller.approvePlan(request)).rejects.toThrow("host_stopped");
    sessions.setPolicy = setPolicy;
    const approved = (await sessions.get(id))!;
    expect(approved.operations).toEqual([]);
    for (const [index, suffix] of ["x", "y"].entries()) {
      const operation_id = `task_session_operation_${suffix.repeat(26)}`;
      const continueRequest = { document_revision: document.revision, expected_revision: approved.revision + Number(situation === "changed-continue"), operation_id, schema_version: 1, task_session_id: id };
      await controller.recordIntent({ task_session_id: id, operation_id, text: `Continue creation: ${JSON.stringify(continueRequest)}`, restart_recovery: true });
      if (index === 0) await write("resume", { type: "continuation.resume", continuation_id, reason: "authorized_work_progression" });
      await controller.recordIntent({ task_session_id: id, operation_id: `${operation_id}:blocked:creation_stage_plan_original_missing`, text: "Creation capability unavailable: creation_stage_plan_original_missing" });
      if (index === 0 && situation === "blocked-continue-chat") await chat();
    }
    if (situation === "superseded-continue") await write("new_edit", { type: "user.message", text: "Changed the approved scene" });
    if (situation !== "blocked-continue" && situation !== "blocked-continue-chat") {
      await expect(controller.approvePlan(request)).rejects.toThrow("admission_intent_changed");
      expect(submits).toBe(0);
      return;
    }
    await expect(controller.approvePlan(request)).resolves.toMatchObject({ id: request.operation_id, status: "running" });
    await controller.approvePlan(request);
    expect(submits).toBe(1);
    expect(await matchesCreationAdmissionJournal(journal, (await admissions.get(request.operation_id))!, await journal.readHead(id))).toBe(true);
    return;
  }
  if (situation === "ordinary-failure" || situation === "unknown" || situation === "later-intent" || situation === "interleaved-edit" || situation === "charged-time") {
    await expect(controller.approvePlan(request)).rejects.toThrow("creation_continuation_active");
    expect(submits).toBe(0);
    return;
  }
  if (situation === "not-sent" || situation === "not-sent-chat" || situation === "idle-chat" || situation === "concurrent" || situation === "superseded-approval") {
    // Simulate a host stopped after committing the original approval, prior to dispatch.
    const setPolicy = sessions.setPolicy.bind(sessions);
    sessions.setPolicy = async () => { throw Error("host_stopped"); };
    await expect(controller.approvePlan(request)).rejects.toThrow("host_stopped");
    sessions.setPolicy = setPolicy;
    if (situation !== "idle-chat") expect((await journal.readHead(id))?.continuation?.status).toBe("active");
    expect((await admissions.get("plan_1"))?.intent_journal_revision).toBe(situation === "idle-chat" ? null : 5);
    if (situation === "not-sent-chat" || situation === "idle-chat") await chat();
    if (situation === "superseded-approval") {
      await write("new_edit",{type:"user.message",text:"New artwork instructions"});
      await expect(controller.approvePlan(request)).rejects.toThrow("admission_intent_changed");
      expect((await journal.readHead(id))?.continuation?.status).toBe("active");
      expect(submits).toBe(0);
      return;
    }
  }
  if (situation === "concurrent") {
    const restart = new execution.CreationController(controller.dependencies);
    const results=await Promise.allSettled([controller.approvePlan(request),restart.approvePlan(request)]);
    expect(results.some(result=>result.status==="fulfilled")).toBe(true);
  } else await controller.approvePlan(request);
  await controller.approvePlan(request);
  if (situation === "not-sent" || situation === "not-sent-chat" || situation === "concurrent") {
    const events=(await journal.page(id)).items;
    expect(events.at(-1)?.payload).toMatchObject({type:"continuation.yield",continuation_id,reason:"approved_plan_after_unsent_model"});
    expect(events).toHaveLength(situation === "not-sent-chat" ? 8 : 6);
  }
  expect(submits).toBe(1);
  expect(resolves).toBe(2);
  expect((await sessions.get(id))?.session.confirmations).toEqual([]);
  expect((await admissions.get("plan_1"))?.source).toMatchObject({
    bundle: {
      execution_request: {
        input: {
          topic: "approved"
        }
      }
    }
  });
  if(situation==="legacy monetary caps")expect(await admissions.get("plan_1")).toMatchObject({
    budget:{max_calls:1,max_cost_microunits:101},source:{bundle:{plan:{budget:{max_cost_microunits:100}}}}
  });
});
it("continues the real creator loop and switches future review policy without fabricating an approval", async () => {
  const {
    CreationOperationService
  } = await import("@onepix/application");
  const root = await mkdtemp(join(tmpdir(), "creation-real-loop-"));
  roots.push(root);
  const store = new persistence.FileCreationSessionStore(root);
  const sessions = new CreationSessionService({
    store,
    clock
  });
  const journal = new persistence.FileCreationJournalStore(root);
  await sessions.create({
    task_session_id: id,
    scope: "global",
    document: creationFixture(),
    execution_policy: {
      schema_version: 1,
      mode: "interactive"
    },
    resource_catalog_revision: 0
  });
  let calls = 0;
  const operations = new CreationOperationService({
    store,
    clock,
    authorization: {
      async resolve() {
        return undefined;
      }
    },
    port: {
      id: "kernel",
      supports_idempotency_lookup: true,
      async submit() {
        throw Error("unexpected paid call");
      },
      async lookup() {}
    }
  });
  const runner = new execution.CreationRunner({
    conversationModelDigest:"a".repeat(64),
    sessions,
    operations,
    journal,
    clock,
    registry: new execution.AgentCommandRegistry([]),
    authorization: {
      async resolve() {
        return {
          task: {
            id: "agtask_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            allowed_commands: []
          },
          signal: new AbortController().signal
        } as never;
      }
    },
    decisions: {
      capabilities: {
        structured_json: true,
        native_tool_calls: false,
        vision: false
      },
      async decide(turn) {
        calls++;
        if(turn.phase === "awaiting_review") return {schema_version:2,type:"revise_document",assistant_message:`Actual correction ${turn.document.revision+1}`,document:{...turn.document,revision:turn.document.revision+1,shots:requireVideoCreationDocument(turn.document).shots.map((shot,index)=>index?shot:{...shot,caption:`Actual correction ${turn.document.revision+1}`})}};
        return {
          schema_version: 2,
          type: "submit_review",
          assistant_message: "Preview",
          stage: turn.current_stage,
          document_revision: turn.document.revision,
          artifacts: [{
            id: "image_a",
            revision: 0
          }],
          summary: "Review exact version"
        };
      }
    },
    resources: {
      async resolve() {
        return {
          catalog: catalogFixture(),
          applied_resources: []
        };
      }
    },
    context: {
      fits: () => true
    },
    artifacts: {
      async verify(_id, ref) {
        return ref;
      }
    },
    generation: {
      async prepare() {
        throw Error("unexpected generation");
      }
    }
  });
  const controller = new execution.CreationController({
    sessions,
    clock,
    journal,
    admissions: new persistence.FileCreationAdmissionStore(root),
    kernel: {
      id: "kernel",
      async submit() {},
      async lookup() {}
    },
    runners: {
      async open(state, _signal, originalRun) {
        expect(originalRun).toMatchObject({model_call_limit:8,tool_call_limit:8});
        expect(originalRun.continuation_id).toBe("real_run_0");
        expect(state.session.task_session_id).toBe(id);
        return {
          runner,
          release() {}
        };
      }
    }
  });
  for (let round = 0; round < 4; round++) {
    await controller.send({
      task_session_id: id,
      event_id: `real_message_${round}`,
      text: `feedback ${round}`
    });
    expect((await controller.continue({
      task_session_id: id,
      continuation_id: "real_run_0",
      model_call_limit: 8,
      tool_call_limit: 8,
      signal: new AbortController().signal
    })).status).toBe("awaiting_review");
  }
  const state = (await sessions.get(id))!;
  const review = state.session.pending_review!;
  await controller.confirm({
    task_session_id: id,
    operation_id: "real_confirm",
    expected_revision: state.revision,
    review_id: review.id,
    document_revision: review.document_revision,
    stage: review.stage
  });
  const before = (await sessions.get(id))!;
  await controller.switchPolicy({
    task_session_id: id,
    operation_id: "mode_plan",
    expected_revision: before.revision,
    mode: "plan_review"
  });
  const after = (await sessions.get(id))!;
  expect(after.session.execution_policy).toMatchObject({
    mode: "plan_review",
    approved_plan_revision: null
  });
  expect(after.session.confirmations).toEqual(before.session.confirmations);
  expect(after.document).toEqual(before.document);
  expect(calls).toBe(7);
  expect(after.document.revision).toBe(3);
  expect(requireVideoCreationDocument(after.document).shots[0]!.caption).toBe("Actual correction 3");
  expect((await journal.readHead(id))!.continuation).toMatchObject({continuation_id:"real_run_0",model_calls:7,tool_calls:7});
},90000);
it("cancels a submitted operation as pending provider cancellation and retains late costs", async () => {
  const root = await mkdtemp(join(tmpdir(), "creation-cancel-"));
  roots.push(root);
  const sessions = new CreationSessionService({
    store: new persistence.FileCreationSessionStore(root),
    clock
  });
  const document = creationFixture();
  const controller = new execution.CreationController({
    sessions,
    clock,
    journal: new persistence.FileCreationJournalStore(root),
    admissions: new persistence.FileCreationAdmissionStore(root),
    kernel: {
      id: "kernel",
      async submit() {
        return {
          status: "running",
          provider_receipt: "task_cancel"
        };
      },
      async cancel() {
        return {
          status: "running",
          provider_receipt: "task_cancel",
          actual_cost_microunits: 21
        };
      },
      async lookup() {
        return {
          status: "succeeded",
          provider_receipt: "task_cancel",
          actual_cost_microunits: 30,
          artifacts: [document.artifacts[0]!.content]
        };
      }
    }
  });
  await controller.startDirect({
    operation_id: "cancel_1",
    task_id: "task_cancel",
    task_session_id: id,
    scope: "global",
    input_revision: 0,
    document,
    resource_catalog_revision: 0,
    resources: [],
    models: [],
    budget: {
      max_calls: 1,
      max_cost_microunits: 100
    },
    estimated_cost: {
      kind: "known",
      microunits: 20
    },
    request: {
      schema_version: 1,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      input: {
        topic: "film"
      }
    }
  });
  await controller.cancel({
    task_session_id: id,
    operation_id: "user_cancel"
  });
  const state = (await sessions.get(id))!;
  expect(state.operations[0]).toMatchObject({
    status: "cancelled",
    observed_cost_microunits: 21,
    late_outcome: {
      status: "running"
    }
  });
  await controller.recover(id, "cancel_1");
  const recovered = (await sessions.get(id))!;
  expect(recovered.operations[0]).toMatchObject({
    status: "cancelled",
    observed_cost_microunits: 30,
    late_outcome: {
      status: "succeeded"
    }
  });
  expect(recovered.session.phase).toBe("working");
});
it("replays immutable initialization after work changes and rejects reused identity with changed submitted fields", async () => {
  const root = await mkdtemp(join(tmpdir(), "creation-init-"));
  roots.push(root);
  const sessions = new CreationSessionService({
    store: new persistence.FileCreationSessionStore(root),
    clock
  });
  const controller = new execution.CreationController({
    sessions,
    clock,
    journal: new persistence.FileCreationJournalStore(root),
    admissions: new persistence.FileCreationAdmissionStore(root),
    initializations: new persistence.FileCreationInitializationStore(root),
    kernel: {
      id: "kernel",
      async submit() {},
      async lookup() {}
    }
  });
  const input: import("@onepix/agent-contracts").CreationInitializationInput = {
    operation_id: "create_1",
    task_session_id: id,
    scope: "global",
    kind: "agent",
    display_title: "Film",
    output_policy: "global",
    document: creationFixture(),
    execution_policy: {
      schema_version: 1,
      mode: "interactive"
    },
    resource_catalog_revision: 0,
    budget: {
      max_calls: 8,
      max_cost_microunits: 100
    },
    resources: [],
    models: [],
    initial_message: "Make a film"
  };
  await controller.create(input);
  await sessions.edit({
    task_session_id: id,
    expected_revision: 0,
    operation_id: "edit_init",
    edit: {
      type: "set_caption",
      shot_id: "shot_3",
      expected_revision: 0,
      caption: "Changed"
    }
  });
  await controller.create(input);
  expect(requireVideoCreationDocument((await sessions.get(id))?.document).shots[2]?.caption).toBe("Changed");
  await expect(controller.create({
    ...input,
    initial_message: "Different"
  })).rejects.toThrow("initialization_identity_conflict");
});
it("bounds cyclic submitted JSON before schema traversal", async () => {
  const {
    creationDirectInputSchema
  } = await import("@onepix/agent-contracts");
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  const raw = {
    operation_id: "cycle",
    task_id: "task_cycle",
    task_session_id: id,
    scope: "global",
    input_revision: 0,
    document: creationFixture(),
    resource_catalog_revision: 0,
    resources: [],
    models: [],
    budget: {
      max_calls: 1,
      max_cost_microunits: 100
    },
    estimated_cost: {
      kind: "unknown"
    },
    request: {
      schema_version: 1,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      input: cycle
    }
  };
  expect(() => creationDirectInputSchema.safeParse(raw)).not.toThrow();
  expect(creationDirectInputSchema.safeParse(raw).success).toBe(false);
});
it.each([false, true])("resumes a prepared operation only without newer user intent (%s)", async newerIntent => {
  const root = await mkdtemp(join(tmpdir(), "creation-prepare-restart-"));
  roots.push(root);
  const store = new persistence.FileCreationSessionStore(root);
  const sessions = new CreationSessionService({
    store,
    clock
  });
  let fail = true;
  let submits = 0;
  const original = store.save.bind(store);
  store.save = async (next, revision) => {
    if (fail && next.operations.some(op => op.status === "dispatched")) {
      fail = false;
      throw Error("simulated_restart");
    }
    return original(next, revision);
  };
  const controller = new execution.CreationController({
    sessions,
    clock,
    journal: new persistence.FileCreationJournalStore(root),
    admissions: new persistence.FileCreationAdmissionStore(root),
    kernel: {
      id: "kernel",
      async submit() {
        submits++;
        return {
          status: "running",
          provider_receipt: "task_restart"
        };
      },
      async lookup() {
        return {
          status: "unknown"
        };
      }
    }
  });
  const request: import("@onepix/agent-contracts").CreationDirectInput = {
    operation_id: "prepare_1",
    task_id: "task_restart",
    task_session_id: id,
    scope: "global",
    input_revision: 0,
    document: creationFixture(),
    resource_catalog_revision: 0,
    resources: [],
    models: [],
    budget: {
      max_calls: 1,
      max_cost_microunits: 100
    },
    estimated_cost: {
      kind: "known",
      microunits: 1
    },
    request: {
      schema_version: 1,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      input: {
        topic: "film"
      }
    }
  };
  await expect(controller.startDirect(request)).rejects.toThrow("simulated_restart");
  expect((await sessions.get(id))?.operations[0]?.status).toBe("prepared");
  if (newerIntent) {
    await controller.send({
      task_session_id: id,
      event_id: "later_intent",
      text: "Change direction"
    });
    await expect(controller.startDirect(request)).rejects.toThrow("admission_intent_changed");
    expect(submits).toBe(0);
  } else {
    await controller.startDirect(request);
    expect(submits).toBe(1);
  }
});
it("owns an approved batch container receipt without inventing one video document", async () => {
  const root = await mkdtemp(join(tmpdir(), "creation-plan-"));
  roots.push(root);
  const sessions = new CreationSessionService({
    store: new persistence.FileCreationSessionStore(root),
    clock
  });
  const document = creationFixture();
  await sessions.create({
    task_session_id: id,
    scope: "global",
    document,
    execution_policy: {
      schema_version: 1,
      mode: "plan_review",
      approved_plan_revision: null
    },
    resource_catalog_revision: 0
  });
  const budget = {
    max_approval_points: 0,
    max_cost_microunits: 100,
    max_time_ms: 1000,
    max_tool_calls: 1
  };
  const bundle = {
    schema_version: 1,
    agent_session_id: `agt_${"a".repeat(32)}`,
    bundle_digest: "a".repeat(64),
    context_digest: "b".repeat(64),
    model_digest: "c".repeat(64),
    prompt_digest: "d".repeat(64),
    registry_digest: "e".repeat(64),
    skill_set_digest: "f".repeat(64),
    plan_id: `pln_${"a".repeat(32)}`,
    status: "awaiting_approval",
    citations: [],
    execution_request: {
      kind: "batch",
      input: {
        schema_version: 2,
        topics: ["approved"],
        configuration: {}
      }
    },
    skill: {
      id: "creator",
      version: "1.0.0"
    },
    plan: {
      schema_version: 1,
      approval_points: [],
      budget,
      capability_requirements: [],
      constraints: {},
      estimates: {
        approval_points: 0,
        cost_microunits: 20,
        time_ms: 100,
        tool_calls: 1
      },
      max_steps: 1,
      pipeline: {
        id: "standard",
        version: "1.0.0"
      },
      steps: [{
        description: "Create",
        id: "generate",
        stage: "generate_content",
        tools: [{
          id: "content.generate",
          version: "1.0.0"
        }],
        version: "1.0.0"
      }],
      target_artifacts: [{
        kind: "video",
        path: "output.mp4"
      }]
    }
  };
  let resolves = 0;
  let submits = 0;
  const admissions = new persistence.FileCreationAdmissionStore(root);
  const controller = new execution.CreationController({
    sessions,
    clock,
    admissions,
    journal: new persistence.FileCreationJournalStore(root),
    plans: {
      async resolve() {
        resolves++;
        return {
          plan_revision: 3,
          bundle,
          input: {
            operation_id: "plan_1",
            task_id: "task_plan",
            task_session_id: id,
            scope: "global",
            input_revision: 0,
            document,
            resource_catalog_revision: 0,
            resources: [],
            models: [],
            budget: {
              max_calls: 1,
              max_cost_microunits: 100
            },
            estimated_cost: {
              kind: "known",
              microunits: 20
            },
            request: {
              kind: "batch",
              input: {
                schema_version: 2,
                topics: ["approved"],
                configuration: {}
              }
            }
          }
        };
      }
    },
    kernel: {
      id: "kernel",
      async submit(admission) {
        submits++;
        expect(admission.source).toMatchObject({
          kind: "approved_plan",
          approval_id: "approval_1",
          plan_revision: 3
        });
        return {
          status: "running",
          provider_receipt: "task_plan"
        };
      },
      async lookup() {
        return {
          status: "running",
          provider_receipt: "task_plan"
        };
      }
    }
  });
  const request = {
    task_session_id: id,
    operation_id: "plan_1",
    expected_revision: 0,
    plan_id: bundle.plan_id,
    plan_revision: 3,
    approval_id: "approval_1"
  };
  await expect(controller.approvePlan({
    ...request,
    plan_revision: 4
  })).rejects.toThrow("plan_approval_mismatch");
  await controller.approvePlan(request);
  await controller.approvePlan(request);
  expect(submits).toBe(1);
  expect(resolves).toBe(2);
  expect((await sessions.get(id))?.session.confirmations).toEqual([]);
  expect((await admissions.get("plan_1"))?.source).toMatchObject({
    bundle: {
      execution_request: {
        kind: "batch",
        input: {
          topics: ["approved"]
        }
      }
    }
  });
});
it("retains a completed result as a candidate when user feedback arrives after pipeline admission", async () => {
  const root = await mkdtemp(join(tmpdir(), "creation-late-feedback-"));
  roots.push(root);
  const sessions = new CreationSessionService({
    store: new persistence.FileCreationSessionStore(root),
    clock
  });
  const document = creationFixture();
  let adopted = 0;
  const controller = new execution.CreationController({
    sessions,
    clock,
    journal: new persistence.FileCreationJournalStore(root),
    admissions: new persistence.FileCreationAdmissionStore(root),
    kernel: {
      id: "kernel",
      async submit() {
        return {
          status: "running",
          provider_receipt: "task_late"
        };
      },
      async lookup() {
        return {
          status: "succeeded",
          artifacts: [document.artifacts[0]!.content]
        };
      }
    },
    adoption: {
      async resolve() {
        adopted++;
        return {
          ...document,
          revision: 1
        };
      }
    }
  });
  await controller.startDirect({
    operation_id: "late",
    task_id: "task_late",
    task_session_id: id,
    scope: "global",
    input_revision: 0,
    document,
    resource_catalog_revision: 0,
    resources: [],
    models: [],
    budget: {
      max_calls: 1,
      max_cost_microunits: 0
    },
    estimated_cost: {
      kind: "unknown"
    },
    request: {
      schema_version: 1,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      input: {
        topic: "film"
      }
    }
  });
  await controller.send({
    task_session_id: id,
    event_id: "correction",
    text: "Change the direction"
  });
  await controller.recover(id, "late");
  expect((await sessions.get(id))?.operations[0]?.status).toBe("succeeded");
  expect(adopted).toBe(0);
  expect((await sessions.get(id))?.document).toEqual(document);
});
it('starts a newly authorized operation on a completed work without reopening its original operation or resetting its allowance',async()=>{
 const root=await mkdtemp(join(tmpdir(),'creation-finished-followup-'));roots.push(root);const store=new persistence.FileCreationSessionStore(root),sessions=new CreationSessionService({store,clock}),admissions=new persistence.FileCreationAdmissionStore(root),journal=new persistence.FileCreationJournalStore(root),document=creationFixture();let submits=0;const controller=new execution.CreationController({sessions,admissions,journal,clock,kernel:{id:'kernel',submit:async()=>({status:'running',provider_receipt:`run_${++submits}`}),lookup:async()=>({status:'unknown'})}}),first={operation_id:'original_finished',task_id:'task_original',task_session_id:id,scope:'global' as const,input_revision:0,document,resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:4,max_cost_microunits:100},request:{schema_version:1 as const,pipeline_id:'standard',pipeline_version:'1.0.0',input:{topic:'original'}},estimated_cost:{kind:'known' as const,microunits:10}};await controller.startDirect(first);const state=(await store.get(id))!;state.operations[0]!.status='succeeded';state.operations[0]!.outcome={status:'succeeded',provider_receipt:'run_1',artifacts:[]};state.session.phase='completed';state.session.current_stage='final';state.revision++;await store.save(state,state.revision-1);const before=(await store.get(id))!;
 const next={...first,operation_id:'authorized_followup',task_id:'task_followup',parent_allowance:before.parent_allowance};await controller.startDirect(next);const after=(await store.get(id))!;expect(submits).toBe(2);expect(after.operations[0]).toEqual(before.operations[0]);expect(after.parent_allowance).toEqual(before.parent_allowance);expect(after.document).toEqual(before.document);expect(after.session.phase).toBe('working');await controller.startDirect(next);expect(submits).toBe(2);await expect(controller.startDirect({...next,operation_id:'wrong_work',task_id:'task_wrong',document:{...document,revision:1}})).rejects.toThrow();expect(submits).toBe(2);
});

it("forwards only the host-bound explicit context retry to the runner without replacing the original run limits",async()=>{
 const grant={event_id:"original_explicit_continue",type:"control.notice" as const,text:"Continue creation: exact original request"},runs:unknown[]=[];let released=0;
 const controller=new execution.CreationController({sessions:{get:async()=>({session:{task_session_id:id}})},runners:{open:async()=>({runner:{run:async(input:unknown)=>{runs.push(input);return {status:"yielded",reason:"blocked"};}},release:()=>{released++;}})}} as unknown as ConstructorParameters<typeof execution.CreationController>[0]);
 await controller.continue({task_session_id:id,continuation_id:"original",model_call_limit:7,tool_call_limit:9,signal:new AbortController().signal,context_retry:grant});
 expect(runs).toEqual([expect.objectContaining({context_retry:grant,continuation_id:"original",model_call_limit:7,tool_call_limit:9})]);expect(released).toBe(1);
});
