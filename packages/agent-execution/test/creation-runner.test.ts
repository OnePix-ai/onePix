import { sourceBatchFixture } from "./creation-source-batch-fixture.js";
import { projectCreationCurrentWork } from "../src/creation-view.js";
import { CreationContextReads } from "../src/creation-context-reads.js";
import { artifactRefSchema,requireVideoCreationDocument } from "@onepix/domain";
import { createHash } from "node:crypto";
import { canonicalCreationValue } from "@onepix/application";
import { sourcePage } from "../../agent-contracts/test/creation-source-fixture.js";
import { creationActivityTurn, creationJournalEventSchema, reduceCreationJournal, type CreationJournalStore, type CreationJournalEventV2, type CreationJournalHeadV2, creationAppliedResourceProof, defaultCreationLocalToolPolicy } from "@onepix/agent-contracts";
import { catalogFixture } from "../../agent-contracts/test/creation-catalog-fixture.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { ProviderOperationError, type TextGenerationPort, type TextGenerationRequest } from "@onepix/model-ports";
import { OpenAiAgentsCreationAdapter, createOnePixAgentsModelProvider } from "@onepix/agent-runtime";
import { CreationSessionService, CreationOperationService } from "@onepix/application";
import { FileCreationSessionStore } from "../../persistence/src/creation-session-store.js";
import { FileCreationJournalStore } from "../../persistence/src/creation-journal-store.js";
import { creationFixture } from "../../application/test/creation-fixture.js";
import type { CreationAppliedResourceV1, CreationDecisionV2, CreationTurnV2 } from "@onepix/agent-contracts";
import type { ExecutionPolicyV1 } from "@onepix/domain";
import { AgentCommandRegistry, type AgentCommandDefinition, type AgentCommandRunContext } from "../src/command-registry.js";
import * as runnerModule from "../src/creation-runner.js";
import { CreationModelNotDispatchedError } from "@onepix/application";
const id = `task_session_${"a".repeat(26)}`;
const tool = { id: "test.research", version: "1.0.0" };
const clock = { now: () => new Date("2026-09-07T00:00:00Z") };
const roots: string[] = [];
it.each(["disabled","failed","denied"] as const)("settles a refused tool proposal without dispatching or retrying (%s)", async outcome => {
  const s = await setup([async () => { throw new runnerModule.CreationToolReviewError(outcome); }, reply()]);
  const runner = new runnerModule.CreationRunner(s.dependencies);
  const result = await runner.run({task_session_id:id,continuation_id:"review",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
  expect(result).toMatchObject({status:"blocked", reason:"model_authorization_denied"});
  const events: CreationJournalEventV2[] = [];
  await s.journal.visit(id, event=>events.push(event));
  expect(events.filter(event=>event.payload.type==="model.request")).toHaveLength(1);
  expect(events.find(event=>event.payload.type==="model.failure")?.payload).toMatchObject({
    message:"Model request failed: TOOL_REVIEW_"+outcome.toUpperCase(),
  });
  expect(events.some(event=>event.payload.type==="action.intent" || event.payload.type==="model.unknown")).toBe(false);
  expect((await s.journal.readHead(id))?.continuation?.status).toBe("yielded");
});
it.each([false,true])("pauses on a lost execution lease before dispatch and resumes only the matching message (grant=%s)", async activated => {
  const s = await setup([reply()]);
  const loss = Error("local execution lost");
  const interruption = {schema_version:1,reason:"execution_lease_lost",request_status:"not_dispatched",
    model_id:"first-model",lease_reason:"keepalive",heartbeat_gap_ms:6500} as const;
  const runner = new runnerModule.CreationRunner({...s.dependencies,
    executionInterruption: (reason: unknown) => reason === loss ? interruption : undefined});
  const grant = {event_id:"retry-message",type:"user.message",text:"Continue"} as const;
  await runner.message({task_session_id:id,event_id:grant.event_id,text:grant.text});
  if (activated) {
    const state=(await s.sessions.get(id))!;
    const head=(await s.journal.readHead(id))!;
    await s.journal.append(creationJournalEventSchema.parse({
      schema_version:2,task_session_id:id,sequence:head.event_count,timestamp:clock.now().toISOString(),
      event_id:"control_"+createHash("sha256").update(canonicalCreationValue("intent_"+grant.event_id)).digest("hex"),
      stage:state.session.current_stage,document_revision:state.document.revision,
      payload:{type:"control.notice",text:"Creation intent grant: "+grant.event_id+" "+"c".repeat(64)},
    }),head.revision);
  }
  const input = { task_session_id:id, continuation_id:"run_1", model_call_limit:10,tool_call_limit:10,
    context_retry:grant,signal:new AbortController().signal };
  expect(await runner.run({...input,signal:AbortSignal.abort(loss)})).toMatchObject({status:"blocked",reason:"execution_lease_lost"});
  expect(s.turns).toHaveLength(0);
  const events: import("@onepix/agent-contracts").CreationJournalEventV2[] = [];
  await s.journal.visit(id, event=>events.push(event));
  expect(events.at(-1)?.payload).toMatchObject({type:"continuation.yield",interruption});
  expect(await runner.run({...input,context_retry:{...grant,event_id:"other"}})).toMatchObject({reason:"continuation_finished"});
  expect(await runner.run(input)).toMatchObject({status:"yielded",reason:"reply"});
  expect(s.turns).toHaveLength(1);
});

it("settles a host-proven unsent model request without poisoning it as an unknown result", async () => {
  const s = await setup([async () => { throw new CreationModelNotDispatchedError(); }, reply()]);
  const runner = new runnerModule.CreationRunner({...s.dependencies, executionTimePolicy:{schema_version:1,max_active_ms:10000,max_dispatch_ms:5000}});
  const result=await runner.run({task_session_id:id,continuation_id:"unsent",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
  expect(result).toMatchObject({ status: "blocked", reason: "model_not_dispatched" });
  expect(result.cause).toBeInstanceOf(CreationModelNotDispatchedError);
  const events: import("@onepix/agent-contracts").CreationJournalEventV2[] = [];
  await s.journal.visit(id, event => events.push(event));
  expect(events.some(event => event.payload.type === "model.unknown")).toBe(false);
  expect(events.find(event => event.payload.type === "model.failure")?.payload).toMatchObject({ message: "Model request was not sent: execution ownership lost" });
  expect(events.find(event => event.payload.type === "execution.time.settle")?.payload).toMatchObject({elapsed_ms:0});
  expect((await s.journal.readHead(id))?.continuation?.status).toBe("yielded");
  const input = {task_session_id:id, continuation_id:"unsent", model_call_limit:10, tool_call_limit:10, signal:new AbortController().signal};
  expect(await runner.run({...input,context_retry:{event_id:"unaccepted",type:"user.message",text:"Retry"}})).toMatchObject({reason:"continuation_finished"});
  expect(await runner.run({...input, context_retry:{event_id:"user_1",type:"user.message",text:"Research and prepare a film; keep the chosen visuals"}})).toMatchObject({reason:"reply"});
  expect(s.turns).toHaveLength(2);
});
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const reply = (): Extract<CreationDecisionV2, { type: "reply" }> => ({ schema_version: 2, type: "reply", assistant_message: "Need your feedback", rolling_summary: "" });
it.each(["new-host", "retained-finite"] as const)("contains a configured thirty-minute model response only within its original allowance: %s", async scope => {
 const s=await setup([reply()]);const journal=await contextTestJournal(s);const failures:unknown[]=[];
 if(defaultCreationLocalToolPolicy.schema_version!==2)throw Error("Expected explicit host time policy");
 const policy=scope==="new-host"?defaultCreationLocalToolPolicy.active_time:{schema_version:1 as const,max_active_ms:null,max_dispatch_ms:300_000};
 const deadlines:Array<{at:number;controller:AbortController}>=[];let ticks=0;
 const timeout=vi.spyOn(AbortSignal,"timeout").mockImplementation(duration=>{const controller=new AbortController();deadlines.push({at:ticks+duration,controller});return controller.signal;});
 const decide=s.dependencies.decisions.decide;
 try {
  const runner=new runnerModule.CreationRunner({...s.dependencies,decisions:{...s.dependencies.decisions,decide:async(turn,{signal})=>{
   ticks=1_800_000;for(const deadline of deadlines)if(deadline.at<=ticks)deadline.controller.abort(new DOMException("The operation was aborted due to timeout","TimeoutError"));
   signal.throwIfAborted();return decide(turn);
  }},executionTimePolicy:policy,activeTimeClock:{now:()=>ticks},recordFailure:error=>failures.push(String(error))});
  const result=await runner.run({task_session_id:id,continuation_id:"model_deadline",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
  expect(result,JSON.stringify(failures)).toMatchObject(scope==="new-host"?{status:"yielded",reason:"reply"}:{status:"unknown",reason:"model_reply_unknown"});
  expect(journal.head!.continuation!.execution_time!.policy).toEqual(policy);
  if(scope==="new-host")expect(journal.events).toContainEqual(expect.objectContaining({payload:expect.objectContaining({type:"execution.time.settle",elapsed_ms:1_800_000})}));
  else expect(journal.head!.continuation!.execution_time!.reservations[0]).toMatchObject({reserved_ms:300_000});
 } finally { timeout.mockRestore(); }
});
it.each([false,true])("recovers an interrupted safe read through its explicit lookup after time settlement (revoked=%s)",async revoked=>{
 const readTool={id:"test.original.read",version:"1.0.0"};let executions=0,lookups=0,lost=false;
 const command:AgentCommandDefinition<unknown,unknown>={...readTool,description:"Original local read",approval:"never",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({}),outputSchema:z.object({evidence:z.string()}),execute:async()=>{executions++;return{evidence:"Original source"};},lookup:async()=>{lookups++;return{status:"succeeded",output:{evidence:"Original source"}};}};
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Read original source",tool:readTool,input:{}},reply()],undefined,undefined,[command]);
 const append=s.journal.append.bind(s.journal);s.journal.append=async(event,revision)=>{if(event.payload.type==="action.observation"&&!lost){lost=true;throw Error("observation_write_lost");}return append(event,revision);};
 const runner=new runnerModule.CreationRunner({...s.dependencies,executionTimePolicy:{schema_version:1,max_active_ms:10000,max_dispatch_ms:5000},authorization:{resolve:async(_state,_signal,purpose)=>{if(lost&&purpose?.kind==="command"&&purpose.phase!=="lookup")throw Error("creation_active_time_reservation_missing");if(lost&&revoked&&purpose?.kind==="command")throw Error("original_read_revoked");return s.dependencies.authorization.resolve();}}});
 const run=()=>runner.run({task_session_id:id,continuation_id:"original_safe_read",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
 expect(await run()).toMatchObject({status:"blocked",reason:"observation_write_lost"});
 const before=(await s.journal.readHead(id))!;expect(before.continuation!.execution_time!.reservations.find(row=>row.kind==="tool")!.elapsed_ms).toBeDefined();
 expect(await run()).toMatchObject(revoked?{status:"unknown"}:{reason:"reply"});
 expect(executions).toBe(1);expect(lookups).toBe(revoked?0:1);expect(s.counts().submits).toBe(0);expect((await s.journal.readHead(id))!.continuation!.tool_calls).toBe(1);
});
it("keeps original failure provenance before a new user request and fresh success provenance after it",async()=>{
 const command:CreationDecisionV2={schema_version:2,type:"command",assistant_message:"Read current source",tool,input:{query:"film"}};
 let attempts=0;const s=await setup([command,reply(),command,reply()],undefined,async()=>{if(++attempts===1)throw Error("Old import failed");return{evidence:"Verified after update"};});
 expect(await s.run()).toMatchObject({reason:"reply"});
 await s.runner.message({task_session_id:id,event_id:"updated-user-request",text:"The application is updated. Open and download again."});
 expect(await s.run("after_update")).toMatchObject({reason:"reply"});
 const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>{events.push(event);});
 const old=events.find(event=>event.payload.type==="action.observation"&&event.payload.status==="failed")!,fresh=events.find(event=>event.payload.type==="action.observation"&&event.payload.status==="succeeded")!,current=s.turns.at(-1)!;
 expect(old.sequence).toBeLessThan(current.current_user_request!.sequence);expect(fresh.sequence).toBeGreaterThan(current.current_user_request!.sequence);
 for(const event of [old,fresh]){
  if(event.payload.type!=="action.observation")throw Error("Expected original observation");const operationId=event.payload.operation_id,action=events.find(entry=>entry.payload.type==="action.intent"&&entry.payload.operation_id===operationId)!;
  expect(current.observations).toContainEqual(expect.objectContaining({source_event:{event_id:event.event_id,sequence:event.sequence,timestamp:event.timestamp,action_sequence:action.sequence}}));
 }
 expect(current.observations.find(row=>row.status==="succeeded")!.output).toEqual({evidence:"Verified after update"});expect(s.counts().reads).toBe(2);
});
it("retains original journal provenance when a durable compact receipt replaces an older full result",async()=>{
 const command=(query:string):CreationDecisionV2=>({schema_version:2,type:"command",assistant_message:"Read source",tool,input:{query}});
 const s=await setup([command("first source"),command("second source"),reply()]);
 const resolve=s.dependencies.resources.resolve;
 s.dependencies.resources.resolve=async(...args)=>{
  const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>{events.push(event);});
  const first=events.find(event=>event.payload.type==="action.observation"&&event.payload.status==="succeeded");
  return {...await resolve(...args),...(first?.payload.type==="action.observation"?{durable_observations:{items:[{operation_id:first.payload.operation_id,tool,status:"succeeded" as const,output:{evidence:"Compact original receipt"}}],truncated:false}}:{})};
 };
 expect(await s.run()).toMatchObject({reason:"reply"});
 const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>{events.push(event);});const first=events.find(event=>event.payload.type==="action.observation"&&event.payload.status==="succeeded")!;
 const action=events.find(event=>event.payload.type==="action.intent")!;
 expect(s.turns.at(-1)!.observations).toContainEqual(expect.objectContaining({output:{evidence:"Compact original receipt"},source_event:{event_id:first.event_id,sequence:first.sequence,timestamp:first.timestamp,action_sequence:action.sequence}}));
});
it("anchors only the durable user message when a later host control notice is projected as user context",async()=>{
 const s=await setup([reply()]);await s.runner.message({task_session_id:id,event_id:"original-user",text:"Save this workflow as a skill"});
 const head=await s.journal.readHead(id),state=(await s.sessions.get(id))!;
 await s.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:"host-notice",sequence:head!.event_count,timestamp:clock.now().toISOString(),stage:state.session.current_stage,document_revision:state.document.revision,payload:{type:"control.notice",text:"Creation capability unavailable: creator_unavailable"}}),head!.revision);
 await s.run();expect(s.turns[0]!.current_user_request).toEqual({event_id:"original-user",sequence:1,text:"Save this workflow as a skill"});expect(s.turns[0]!.current_work_ref).toEqual({id:s.turns[0]!.document.id,revision:s.turns[0]!.document.revision,digest:createHash("sha256").update(canonicalCreationValue(s.turns[0]!.document)).digest("hex")});
 expect(s.turns[0]!.messages.at(-1)?.text).toBe("Creation capability unavailable: creator_unavailable");
});
it.each(["fits","overflow"] as const)("reads bounded recovery dialogue as historical context without changing the actual request (%s)",async pressure=>{
 const s=await setup([reply()]);
 const state=(await s.sessions.get(id))!;
 const append=async(event_id:string,payload:CreationJournalEventV2["payload"])=>{
  const head=(await s.journal.readHead(id))!;
  await s.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id,sequence:head.event_count,
   timestamp:clock.now().toISOString(),stage:state.session.current_stage,document_revision:state.document.revision,payload}),head.revision);
 };
 for(let n=1;n<=5;n++){
  await append(`question_${n}`,{type:"recovery.chat.message",text:`Change discussed ${n}`});
  await append(`answer_${n}`,{type:"recovery.chat.reply",message_event_id:`question_${n}`,text:`Unapplied version ${n}`});
 }
 await s.runner.message({task_session_id:id,event_id:"new_request",text:"Please revise the plan with those changes."});
 Object.assign(s.dependencies.context,{fits:(turn:CreationTurnV2)=>pressure==="fits"||!("prior_recovery_chat" in turn)});
 expect(await s.run()).toMatchObject({reason:"reply"});
 expect(s.turns[0]).toMatchObject({current_user_request:{event_id:"new_request",text:"Please revise the plan with those changes."}});
 if(pressure==="fits")expect(s.turns[0]).toHaveProperty("prior_recovery_chat",[2,3,4,5].map(n=>({document_revision:state.document.revision,question:`Change discussed ${n}`,answer:`Unapplied version ${n}`})));
 else expect(s.turns[0]).not.toHaveProperty("prior_recovery_chat");
 expect(s.counts()).toEqual({reads:0,submits:0});
});
it.each(["exact", "unverified", "foreign-user", "foreign-work", "later-continue", "later-cancel"] as const)(
  "uses native context, images and the prior reply after the exact authenticated intent activation (%s)", async condition => {
    const clarification="Use the blue rope or the green rope?";
    const s=await setup([{...reply(),assistant_message:clarification},reply()]);
    expect(await s.run()).toMatchObject({reason:"reply"});
    const userEvent="actual_choice",answer="The second one";
    const images = [{ reference: { schema_version: 1, id: `agent_file_${"a".repeat(32)}`, digest: "b".repeat(64), display_name: "choice.png", kind: "image", scope: { kind: "global" } }, media_type: "image/png" }] as const;
    const state=(await s.sessions.get(id))!;
    const append = async (event_id: string, payload: CreationJournalEventV2["payload"]) => {
      const head=(await s.journal.readHead(id))!;
      return (await s.journal.append(creationJournalEventSchema.parse({
        schema_version:2,task_session_id:id,event_id,sequence:head.event_count,timestamp:clock.now().toISOString(),
        stage:state.session.current_stage,document_revision:state.document.revision,
        payload,
      }),head.revision)).event;
    };
    const quote={task_session_id:id,sequence:0,sha256:'a'.repeat(64),display_title:'First',role:'user' as const,excerpt:'Current reference',turn:1,archived:false};
    await append(userEvent, {type:"user.message",text:answer,images:[...images],history_quotes:[quote]});
    const activation=await append("activated_intent",{type:"control.notice",text:`Creation intent grant: task_session_operation_${"i".repeat(26)} ${"a".repeat(64)}`});
    if(condition==="later-continue")await append("later_control",{type:"control.notice",text:"Continue creation: original",restart_recovery:true});
    if(condition==="later-cancel")await append("later_control",{type:"control.notice",text:"The user cancelled future progression."});
    const resolve=s.dependencies.resources.resolve;
    const outcome={status:"failed" as const,error:{code:"MEDIA_ENCODE_FAILED" as const,retryable:true}};
    s.dependencies.resources.resolve=async(...args)=>({
      ...await resolve(...args),native_outcome:outcome,
      ...(condition==="unverified"?{}:{activated_intent_context:{
        user_event_id:condition==="foreign-user"?"user_1":userEvent,
        activation_sequence:activation.sequence,
        work_id:condition==="foreign-work"?"foreign_work":state.document.id,
      }}),
    });
    Object.assign(s.dependencies.context,{measure:(turn:CreationTurnV2)=>{
      const tokens=turn.messages.some(message=>message.text===clarification)?750:690;
      return {schema_version:1,input_bytes:tokens*2,input_tokens_estimate:tokens,input_budget_tokens:1_000,
        utilization:tokens/1_000,fits:true,band:tokens>=700?"prepare":"normal",estimation:"utf8-conservative-v1"};
    }});
    expect(await s.run("accepted_intent")).toMatchObject({reason:"reply"});
    const turn=s.turns.at(-1)!;
    expect(turn.current_user_request).toMatchObject({event_id:userEvent,text:answer});
    expect(turn.messages.find(message=>message.role==="user"&&message.text===answer)?.images).toEqual(condition==="exact"?images:undefined);
    expect(turn.messages.flatMap(message=>message.history_quotes??[])).toEqual(condition==="exact"?[quote]:[]);
    expect(turn.native_outcome).toEqual(condition==="exact"?outcome:undefined);
    expect(turn.messages.some(message=>message.role==="assistant"&&message.text===clarification)).toBe(condition==="exact");
    expect(s.counts()).toEqual({reads:0,submits:0});
  },
);
it.each(["fits", "overflow", "compacted"] as const)("retains the exact preceding clarification only within the model budget (%s)", async pressure => {
  const clarification = "使用蓝色还是绿色的跳绳？";
  const s = await setup([{...reply(), assistant_message: clarification}, reply()]);
  const journal = await contextTestJournal(s);
  expect(await s.run()).toMatchObject({reason:"reply"});
  const answer = "第二个";
  await s.runner.message({task_session_id:id,event_id:"clarification_answer",text:answer});
  const hasClarification = (turn: CreationTurnV2) => turn.messages.some(message => message.text === clarification);
  const tokensFor = (turn: CreationTurnV2) => {
    if (pressure === "compacted" && turn.messages.filter(message => message.role === "user").length > 1) return 1_001;
    return hasClarification(turn) ? (pressure === "overflow" ? 1_001 : 750) : 690;
  };
  Object.assign(s.dependencies.context, {
    fits: (turn: CreationTurnV2) => tokensFor(turn) <= 1_000,
    measure: (turn: CreationTurnV2) => {
      const tokens = tokensFor(turn);
      return {schema_version:1,input_bytes:tokens*2,input_tokens_estimate:tokens,input_budget_tokens:1_000,
        utilization:tokens/1_000,fits:tokens<=1_000,band:tokens>1_000?"overflow":tokens>=700?"prepare":"normal",estimation:"utf8-conservative-v1"};
    },
  });
  Object.assign(s.dependencies.decisions, {summarizeContext:async () => ({
    schema_version:1,goal:"Create the film",requirements:[],decisions:[],open_items:[],next_steps:[],
  })});
  expect(await s.run("clarification_continue")).toMatchObject({reason:"reply"});
  const turn = s.turns[1]!;
  expect(turn.messages.filter(message => message.role === "assistant")).toEqual(
    pressure === "overflow" ? [] : [{role:"assistant",text:clarification,previews:[]}],
  );
  if (pressure === "compacted") {
    const previousReply = journal.events.find(event => event.payload.type==="assistant.response" && event.payload.text===clarification);
    expect(turn.context_checkpoint?.through_sequence).toBe(previousReply?.sequence);
  }
  expect(turn.messages.at(-1)).toEqual({role:"user",text:answer,previews:[]});
  expect(turn.current_user_request).toMatchObject({event_id:"clarification_answer",text:answer});
  expect(s.counts()).toEqual({reads:0,submits:0});
});

it("keeps an unrelated maintenance reply out of the next production turn", async () => {
  const productionQuestion = "Which version of the scene should we use?";
  const maintenanceReply = "The resource was saved as a skill.";
  const s = await setup([
    {...reply(),assistant_message:productionQuestion},
    {...reply(),assistant_message:maintenanceReply},
    reply(),
  ]);
  expect(await s.run()).toMatchObject({reason:"reply"});
  const maintenance = {event_id:"maintenance_request",type:"user.message" as const,text:"Save current assets without generation"};
  await s.runner.message({task_session_id:id,event_id:maintenance.event_id,text:maintenance.text});
  expect(await s.runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,
    context_retry:maintenance,signal:new AbortController().signal})).toMatchObject({reason:"reply"});
  const events: CreationJournalEventV2[] = [];
  await s.journal.visit(id, event => events.push(event));
  expect(events.find(event => event.payload.type==="assistant.response" && event.payload.text===maintenanceReply)?.payload)
    .toMatchObject({conversation_id:expect.any(String)});
  await s.runner.message({task_session_id:id,event_id:"new_production_request",text:"Use the scene with the green backdrop."});
  expect(await s.run("clarification_continue")).toMatchObject({reason:"reply"});
  expect(s.turns.at(-1)!.messages.filter(message => message.role==="assistant").map(message => message.text))
    .not.toContain(maintenanceReply);
  expect(s.turns.at(-1)!.current_user_request).toMatchObject({event_id:"new_production_request"});
});
it.each(["related review", "related completed work", "unrelated maintenance", "changed revision"] as const)(
  "carries an adjacent nested reply only across compatible review answers: %s", async kind => {
    const question = "Which review preview do you mean, the wide or the close shot?";
    const completed = kind === "related completed work";
    const s = await setup([completed?reply():review(), {...reply(),assistant_message:question}, reply()]);
    const journal = await contextTestJournal(s);
    expect(await s.run()).toMatchObject({status:completed?"yielded":"awaiting_review"});
    if (completed) {
      const state = (await s.sessions.get(id))!;
      expect(await s.store.save({...state,revision:state.revision+1,session:{...state.session,current_stage:"final",phase:"completed"}},
        state.revision)).toBe(true);
    }
    await s.runner.message({task_session_id:id,event_id:"review_followup",
      text:kind==="unrelated maintenance"?"Save the current references as a skill":"Show me the two review previews"});
    expect(await s.run()).toMatchObject({reason:"reply"});
    if (kind === "changed revision") {
      const state = (await s.sessions.get(id))!;
      await s.sessions.edit({task_session_id:id,operation_id:"edit_review_version",expected_revision:state.revision,
        edit:{type:"set_caption",shot_id:"shot_3",expected_revision:state.document.revision,caption:"New review caption"}});
      const revised = (await s.sessions.get(id))!;
      await s.sessions.submitReview({task_session_id:id,operation_id:"replace_review_version",expected_revision:revised.revision,
        stage:"brief",document_revision:revised.document.revision,artifacts:[{id:"image_a",revision:0}],summary:"Review this new version"});
    }
    await s.runner.message({task_session_id:id,event_id:"review_answer",text:"The second one"});
    expect(await s.run()).toMatchObject({reason:"reply"});
    const started = journal.events.filter(event => event.payload.type==="conversation.start");
    expect(started).toHaveLength(2);
    expect(started[0]?.payload).not.toEqual(started[1]?.payload);
    const turn = s.turns.at(-1)!;
    expect(turn.current_user_request).toMatchObject({event_id:"review_answer",text:"The second one"});
    expect(turn.messages.filter(message => message.role==="assistant").map(message => message.text))
      .toEqual(kind==="related review"||completed?[question]:[]);
    expect(s.counts().submits).toBe(0);
  },
);
const review = (revision = 0): CreationDecisionV2 => ({ schema_version: 2, type: "submit_review", assistant_message: "Review this version", stage: "brief", document_revision: revision, artifacts: [{ id: "image_a", revision: 0 }], summary: "Ready" });
it("returns an exact native continuity-analysis next step before submitting a final review",async()=>{
 const s=await setup([review(),reply()]),video=artifactRefSchema.parse({schema_version:1,id:`art_${"c".repeat(26)}`,task_id:"task_completed",kind:"video",digest:"a".repeat(64)});
 const runner=new runnerModule.CreationRunner({...s.dependencies,generation:{...s.dependencies.generation,reviewCheck:async()=>({artifact:video})}});
 expect(await runner.run({task_session_id:id,continuation_id:"continuity_check",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).toMatchObject({reason:"reply"});
 expect((await s.sessions.get(id))!.session.pending_review).toBeUndefined();expect(s.counts().submits).toBe(0);
 expect(s.turns[1]!.observations).toContainEqual(expect.objectContaining({status:"failed",output:{reason:"creation_continuity_analysis_required",required_action:{tool:{id:"creation.asset.analyze",version:"1.0.0"},input:{schema_version:2,artifact:video,mode:"video",question:"Check declared continuity across shots: identity and apparent age, clothing, scene and art style."}}}}));
});
it.each(["fresh","media","passive","unknown"] as const)("refreshes a stale maintenance snapshot only for a fresh explicit message: %s",async mode=>{
 const media={id:"test.media",version:"1.0.0",approval:"always",description:"Generate media",idempotency:"safe",sideEffect:"external-cost",inputSchema:z.object({}),outputSchema:z.object({}),execute:async()=>{throw Error("Media must not run in maintenance");}} satisfies AgentCommandDefinition<unknown,unknown>;
 const s=await setup([review(),async()=>{if(mode==="unknown")throw Error("adapter_result_unknown");throw new CreationModelNotDispatchedError();},{schema_version:2,type:"command",assistant_message:"Read current sources",tool:mode==="media"?{id:media.id,version:media.version}:tool,input:mode==="media"?{}:{query:"film"}},reply()],undefined,undefined,[media]);
 await s.run();await s.runner.message({task_session_id:id,event_id:"old_save",text:"Save the old review sources"});
 await s.run();
 const old=(await s.journal.readHead(id))!.continuation!.conversation!;
 const state=(await s.sessions.get(id))!;
 await s.sessions.edit({task_session_id:id,operation_id:"new_work",expected_revision:state.revision,edit:{type:"set_caption",expected_revision:state.document.revision,shot_id:"shot_3",caption:"The current user version"}});
 const grant={event_id:"current_save",type:"user.message" as const,text:"Save resources from the current work without generation"};
 await s.runner.message({task_session_id:id,event_id:grant.event_id,text:grant.text});
 const calls=s.turns.length,head=(await s.journal.readHead(id))!;
 const result=await s.runner.run({task_session_id:id,continuation_id:head.continuation!.continuation_id,model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal,...(mode!=="passive"?{context_retry:grant}:{})});
 expect((await s.journal.readHead(id))?.continuation).toMatchObject({model_call_limit:head.continuation!.model_call_limit,tool_call_limit:head.continuation!.tool_call_limit,model_calls:head.continuation!.model_calls+(mode==="fresh"||mode==="media"?2:0)});
 if(mode==="fresh"||mode==="media"){
  expect(result).toMatchObject({reason:"reply"});expect(s.counts().reads).toBe(mode==="fresh"?1:0);expect(s.turns.length).toBe(calls+2);
  expect(s.turns.slice(calls).every(turn=>turn.tools.every(row=>row.tool.id!==media.id))).toBe(true);
  expect((await s.journal.readHead(id))?.continuation?.conversation).toBeUndefined();
 }else{
  expect(result).toMatchObject({reason:mode==="unknown"?"model_reply_unknown":"conversation_context_changed"});
  expect(s.turns).toHaveLength(calls);expect(s.counts().reads).toBe(0);
  expect((await s.journal.readHead(id))?.continuation?.conversation?.conversation_id).toBe(old.conversation_id);
 }
 expect(requireVideoCreationDocument((await s.sessions.get(id))!.document).shots[2]!.caption).toBe("The current user version");expect(s.counts().submits).toBe(0);
});
it.each(["receipt","observation","response","finish"] as const)("recovers its own committed maintenance revision after interruption before %s",async boundary=>{
 const document=creationFixture();document.revision=1;document.shots[2]!.caption="Committed maintenance revision";
 const s=await setup([review(),{schema_version:2,type:"revise_document",assistant_message:"Revised",document},reply()]);
 await s.run();await s.runner.message({task_session_id:id,event_id:"edit_review",text:"Update this review"});
 const append=s.journal.append.bind(s.journal);let interrupted=false;
 const spy=vi.spyOn(s.journal,"append").mockImplementation(async(event,revision)=>{
  if(!interrupted&&"conversation_id" in event.payload&&event.payload.conversation_id&&event.payload.type===(boundary==="receipt"?"application.receipt":boundary==="observation"?"action.observation":boundary==="response"?"assistant.response":"conversation.finish")){interrupted=true;throw Error("interrupted_after_revision");}
  return append(event,revision);
 });
 expect(await s.run()).toMatchObject({reason:"interrupted_after_revision"});spy.mockRestore();
 const committed=(await s.sessions.get(id))!;expect(committed.document).toEqual(document);
 if(boundary!=="receipt")expect((await s.journal.readHead(id))?.continuation?.conversation?.revision_receipt).toBeDefined();
 expect(await s.run()).toMatchObject({reason:"reply"});
 expect((await s.sessions.get(id))!.document).toEqual(document);expect((await s.sessions.get(id))!.receipts).toEqual(committed.receipts);expect(s.counts().submits).toBe(0);
 expect((await s.journal.readHead(id))?.continuation?.conversation).toBeUndefined();
 const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>events.push(event));
 expect(events.find(event=>event.payload.type==="conversation.finish")?.payload).toMatchObject({reason:"document_revised",resume_work:true});
});
it("executes research with explicit unrestricted continuation calls and exposes unrestricted remaining calls",async()=>{
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Research",tool,input:{query:"film"}},reply()]);
 const result=await s.runner.run({task_session_id:id,continuation_id:"unrestricted",model_call_limit:null,tool_call_limit:null,signal:new AbortController().signal});
 expect(result).toMatchObject({status:"yielded",reason:"reply"});expect(s.counts().reads).toBe(1);
 expect(s.turns[1]).toMatchObject({remaining_model_calls:null,remaining_tool_calls:null});
});
it("does not reset the shared task tool budget in a new continuation",async()=>{
 const command={schema_version:2 as const,type:"command" as const,assistant_message:"Read",tool,input:{query:"film"}};
 const s=await setup([command,reply(),command,reply()]);
 const operations=new CreationOperationService({store:s.store,clock,authorization:{resolve:async()=>({scope:"global",capabilities:[],input_revision:0,approved_plan_revision:null,max_calls:null,max_tool_calls:1,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}})},port:{id:"unused",supports_idempotency_lookup:true,submit:async()=>({status:"unknown"}),lookup:async()=>({status:"unknown"})}});
 const runner=new runnerModule.CreationRunner({...s.dependencies,operations});
 const run=(continuation_id:string)=>runner.run({task_session_id:id,continuation_id,model_call_limit:null,tool_call_limit:null,signal:new AbortController().signal});
 expect(await run("budget_first")).toMatchObject({status:"yielded",reason:"reply"});
 await runner.message({task_session_id:id,event_id:"user_next",text:"Read another source"});
 expect(await run("budget_second")).toMatchObject({status:"blocked",reason:"tool_budget"});
 expect(s.counts().reads).toBe(1);expect((await s.store.get(id))!.tool_calls).toHaveLength(1);
});
it("does not debit a document revision as an additional tool execution",async()=>{
 const document=creationFixture();document.revision=1;document.shots[0]!.caption="A valid revision";
 const s=await setup([{schema_version:2,type:"revise_document",assistant_message:"Revised",document},reply()]);
 const reserveToolCall=vi.fn(async()=>{}),runner=new runnerModule.CreationRunner({...s.dependencies,reserveToolCall});
 expect(await runner.run({task_session_id:id,continuation_id:"revision_without_tool",model_call_limit:null,tool_call_limit:null,signal:new AbortController().signal})).toMatchObject({reason:"reply"});
 expect(reserveToolCall).not.toHaveBeenCalled();
});
it.each(["continuity scope", "locked duration"] as const)("returns the protected %s conflict to the next decision",async mode=>{
 const before=creationFixture();
 const reference={pin_id:"hero_pin",role:"reference_image" as const};
 if(mode==="continuity scope"){
  before.continuity={schema_version:1,visual_pins:[{id:"hero_pin",kind:"character",artifact:{id:"image_a",revision:0},locked:true}],voice_pins:[],
   requirements:[{id:"hero_scope",kind:"character",shot_ids:["shot_1","shot_2"],invariants:"Keep the same hero.",visual_inputs:[reference]}]};
  for(const shot of before.shots.slice(0,2))shot.continuity={visuals:[reference]};
 }else before.shots[0]!.locked.duration=true;
 const proposed=structuredClone(before);
 if(mode==="continuity scope")proposed.continuity!.requirements![0]!.shot_ids=["shot_1"];
 else proposed.shots[0]!.locked.duration=false;
 proposed.revision=2;
 const decision=(document:typeof before):CreationDecisionV2=>({schema_version:2,type:"revise_document",assistant_message:"Revise the work",document});
 const s=await setup([decision({...before,revision:1}),decision(proposed),reply()]);
 expect(await s.run()).toMatchObject({reason:"reply"});
 const expected=mode==="continuity scope"
  ?{reason:"INVALID_STATE",proposal_conflict:"locked_continuity_scope",affected_ids:["hero_scope"]}
  :{reason:"INVALID_STATE",proposal_conflict:"locked_shot_duration",affected_ids:["shot_1"]};
 expect(s.turns[2]!.observations).toContainEqual(expect.objectContaining({status:"failed",output:expected}));
 expect((await s.sessions.get(id))!.document).toEqual({...before,revision:1});
 expect(s.counts().submits).toBe(0);
});
async function setup(decisions: Array<CreationDecisionV2 | ((turn: CreationTurnV2) => Promise<CreationDecisionV2>)>, policy: ExecutionPolicyV1 = { schema_version: 1, mode: "interactive" },execute?:(input:unknown)=>Promise<{evidence:string}>,extraCommands:AgentCommandDefinition<unknown,unknown>[]=[] ) {
  const root = await mkdtemp(join(tmpdir(), "creator-runner-")); roots.push(root);
  const store = new FileCreationSessionStore(root); const sessions = new CreationSessionService({ store, clock });
  await sessions.create({ task_session_id: id, scope: "global", document: creationFixture(), execution_policy: policy, resource_catalog_revision: 0 });
  const journal = new FileCreationJournalStore(root);
  const turns: CreationTurnV2[] = []; let reads = 0; let submits = 0;
  let resourceRevision = 0;
  const definition: AgentCommandDefinition<unknown, unknown> = { ...tool, approval: "never", description: "Research evidence", idempotency: "safe", sideEffect: "local-read", inputSchema: z.object({ query: z.string().min(2) }).strict(), outputSchema: z.object({ evidence: z.string() }), execute: async input => { reads++; resourceRevision++; return execute?execute(input):{ evidence: "Verified source: https://example.org/source" }; } };
  const registry = new AgentCommandRegistry([definition,...extraCommands]);
  const authorization = async (): Promise<AgentCommandRunContext> => ({
    task: { id: `agtask_${"a".repeat(32)}`, allowed_commands: [tool,...extraCommands.map(({id,version})=>({id,version}))], allocated_write_paths: [], depends_on: [], goal: "Create", max_retries: 0, max_turns: 10, required_artifact_kinds: [], skill: { id: "test.creator", version: "1.0.0" }, worker_role: "text" },
    signal: new AbortController().signal,
    approval: { approval_id: "grant", approved_commands: [tool,...extraCommands.map(({id,version})=>({id,version}))], bundle_digest: "a".repeat(64), budget: { max_cost_microunits: 100, max_tool_calls: 10, max_time_ms: 10000, max_approval_points: 10 } } as AgentCommandRunContext["approval"],
    autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: true, max_parallel_workers: 1 },
  });
  const operations = new CreationOperationService({ store, clock, authorization: { resolve: async () => ({ scope: "global", capabilities: ["image"], input_revision: 0, approved_plan_revision: null, max_calls: 4, max_cost_microunits: 100 }) }, port: { id: "kernel", supports_idempotency_lookup: true, submit: async (input) => { await runnerModule.resolveCreationOperationPayload(journal, sessions, input.task_session_id, input.operation.id); submits++; return { status: "running", provider_receipt: "pipeline_task_1" }; }, lookup: async () => ({ status: "unknown" }) } });
  const dependencies = {
    sessions, operations, journal, registry, clock, conversationModelDigest:"a".repeat(64),
    authorization: { resolve: authorization },
    decisions: { capabilities: { structured_json: true, native_tool_calls: false, vision: false }, decide: async (turn: CreationTurnV2) => { turns.push(turn); const next = decisions.shift(); if (!next) throw Error("missing model response"); return typeof next === "function" ? next(turn) : next; } },
    resources: { resolve: async (_state?: unknown, after = 0) => ({ catalog: catalogFixture(resourceRevision,after), applied_resources: [sourcePage("Exact method")] }) },
    context: { fits: (_turn:CreationTurnV2,_resources:readonly CreationAppliedResourceV1[]) => true },
    artifacts: { verify: async (_task: string, ref: unknown) => ref },
    generation: { prepare: async (command: Extract<CreationDecisionV2,{type:"command"}>) => ({ input_digest: createHash("sha256").update(canonicalCreationValue(command.input)).digest("hex"), capability: "image", input_revision: 0, estimated_cost: { kind: "known" as const, microunits: 1 } }) },
  };
  const runner = new runnerModule.CreationRunner(dependencies);
  const run = (continuation_id = "run_1", model_call_limit = 10, tool_call_limit = 10) => runner.run({ task_session_id: id, continuation_id, model_call_limit, tool_call_limit, signal: new AbortController().signal });
  await runner.message({ task_session_id: id, event_id: "user_1", text: "Research and prepare a film; keep the chosen visuals" });
  return { root, store, sessions, journal, dependencies, runner, run, turns, counts: () => ({ reads, submits }) };
}
it.each([
  ["先给我看下方案，不能直接生成", "plan_review"],
  ["每一步都让我确认", "interactive"],
  ["Generate directly", "direct"],
] as const)("pins the delegated user instruction before a model or tool can choose another workflow (%s)", async (text, mode) => {
  const s = await setup([{...reply(), planning_intent:"ready"}], {schema_version:1,mode:"direct",submitted_input_revision:0});
  await s.runner.message({task_session_id:id,event_id:"user_2",text});
  const runner = new runnerModule.CreationRunner({...s.dependencies,executionSelection:{inputRevision:0}});
  expect(await runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:1,tool_call_limit:1,signal:new AbortController().signal})).toMatchObject({reason:"reply"});
  expect(s.turns).toHaveLength(1);
  expect(s.turns[0]!.execution_policy.mode).toBe(mode);
  expect(s.turns[0]!.execution_selection).toBeUndefined();
  expect((await s.sessions.get(id))!.session.execution_policy.mode).toBe(mode);
  expect(s.counts().submits).toBe(0);
});

it("applies a fresh explicit review request on a delegated authored draft and never downgrades it", async () => {
  const s = await setup([async turn => ({
    schema_version:2, type:"revise_document", execution_mode:"direct", assistant_message:"Prepared",
    document:{...turn.document, revision:1}
  }), reply(), reply(), reply()], {schema_version:1,mode:"direct",submitted_input_revision:0});
  await contextTestJournal(s);
  const run = (continuation_id:string) => new runnerModule.CreationRunner({...s.dependencies,executionSelection:{inputRevision:0}})
    .run({task_session_id:id,continuation_id,model_call_limit:2,tool_call_limit:1,signal:new AbortController().signal});
  expect(await run("initial")).toMatchObject({reason:"reply"});
  await s.runner.message({task_session_id:id,event_id:"user_review",text:"先出方案给我审"});
  expect(await run("review")).toMatchObject({reason:"reply"});
  expect(s.turns[2]!.execution_policy.mode).toBe("plan_review");
  await s.runner.message({task_session_id:id,event_id:"user_direct",text:"直接出片"});
  expect(await run("direct")).toMatchObject({reason:"reply"});
  expect(s.turns[3]!.execution_policy).toMatchObject({mode:"plan_review",approved_plan_revision:null});
  expect((await s.sessions.get(id))!.receipts.filter(row=>row.operation_id.startsWith("workflow_"))).toHaveLength(1);
  expect(s.counts().submits).toBe(0);
});

it("requires the original writer lease when honoring a delegated explicit review request", async () => {
  const s = await setup([reply()], {schema_version:1,mode:"direct",submitted_input_revision:0});
  await s.runner.message({task_session_id:id,event_id:"user_review",text:"先给我看方案"});
  const store = new FileCreationSessionStore(s.root, () => ({
    signal:new AbortController().signal, verify:async () => {throw Error("writer_lease_lost");}
  }));
  const sessions = new CreationSessionService({store,clock});
  const runner = new runnerModule.CreationRunner({...s.dependencies,sessions,executionSelection:{inputRevision:0}});
  expect(await runner.run({task_session_id:id,continuation_id:"review",model_call_limit:1,tool_call_limit:1,signal:new AbortController().signal})).toMatchObject({status:"blocked",reason:"writer_lease_lost"});
  expect(s.turns).toHaveLength(0);
  expect((await s.sessions.get(id))!.receipts).toHaveLength(0);
});

it.each(["interactive","plan_review","direct"] as const)("commits delegated %s on the first draft without a routing call", async mode => {
 const s = await setup([async turn => ({
   schema_version:2,type:"revise_document",execution_mode:mode,assistant_message:"Prepare the work",
   document:{...turn.document,revision:turn.document.revision+1}
 }),reply()],{schema_version:1,mode:"direct",submitted_input_revision:0});
 const run = () => new runnerModule.CreationRunner({...s.dependencies,executionSelection:{inputRevision:0}}).run({
   task_session_id:id,continuation_id:"run_1",model_call_limit:2,tool_call_limit:1,signal:new AbortController().signal
 });
 expect(await run()).toMatchObject({status:"yielded",reason:"reply"});
 expect(s.turns[0]!.execution_selection).toBe("agent");
 expect(s.turns[1]!.execution_selection).toBeUndefined();
 expect(s.turns[1]!.execution_policy.mode).toBe(mode);
 const state = (await s.sessions.get(id))!;
 expect(state.document.revision).toBe(1);
 expect(state.session.execution_policy).toEqual(mode==="plan_review"?{schema_version:1,mode,approved_plan_revision:null}:
   mode==="interactive"?{schema_version:1,mode}:{schema_version:1,mode,submitted_input_revision:0});
 await run();
 expect(s.turns).toHaveLength(2);
 expect((await s.sessions.get(id))!.revision).toBe(state.revision);
 expect(s.counts().submits).toBe(0);
});

it.each(["agent","fixed"] as const)("only narrows a delegated ready reply to plan review (%s)", async selection => {
 const s=await setup([{...reply(),planning_intent:"ready"}],{schema_version:1,mode:"direct",submitted_input_revision:0});
 const runner = new runnerModule.CreationRunner({...s.dependencies,...(selection==="agent"?{executionSelection:{inputRevision:0}}:{})});
 const result = await runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:1,tool_call_limit:1,signal:new AbortController().signal});
 expect(result).toMatchObject({status:"yielded",reason:"reply"});
 expect((await s.sessions.get(id))!.session.execution_policy.mode).toBe(selection==="agent"?"plan_review":"direct");
 expect(s.turns).toHaveLength(1);
});

it.each(["before","after"] as const)("replays a saved execution choice %s policy commit without another model request",async fault=>{
 const s=await setup([{...reply(),planning_intent:"ready"}],{schema_version:1,mode:"direct",submitted_input_revision:0});
 const run=()=>new runnerModule.CreationRunner({...s.dependencies,executionSelection:{inputRevision:0}}).run({
   task_session_id:id,continuation_id:"run_1",model_call_limit:1,tool_call_limit:1,signal:new AbortController().signal});
 const setPolicy=s.sessions.setPolicy.bind(s.sessions);
 const interrupted=vi.spyOn(s.sessions,"setPolicy").mockImplementationOnce(async (...args)=>{
   if(fault==="after")await setPolicy(...args);
   throw Error("simulated_restart");
 });
 expect(await run()).toMatchObject({status:"blocked",reason:"simulated_restart"});
 interrupted.mockRestore();
 expect(await run()).toMatchObject({status:"yielded",reason:"reply"});
 const state=(await s.sessions.get(id))!;
 expect(state.session.execution_policy).toMatchObject({mode:"plan_review",approved_plan_revision:null});
 expect(state.receipts.filter(row=>row.operation_id.startsWith("workflow_"))).toHaveLength(1);
 expect(s.turns).toHaveLength(1);
});
it.each(["continue","重试","manual-button"])("resumes exhausted tool recovery only after fresh human intent (%s)",async text=>{
 const command={schema_version:2 as const,type:"command" as const,assistant_message:"Try input",tool,input:{query:"film"}};
 let failures=0;
 const s=await setup([command,command,command,command,reply()],undefined,async()=>{if(++failures<=3)throw Error("invalid_input");return{evidence:"Corrected exact request"};});
 expect(await s.run()).toMatchObject({status:"blocked",reason:"recovery_exhausted"});expect(s.turns).toHaveLength(3);expect(s.counts().reads).toBe(3);
 const restarted=new runnerModule.CreationRunner(s.dependencies);
 expect(await restarted.run({task_session_id:id,continuation_id:"run_1",model_call_limit:null,tool_call_limit:null,signal:new AbortController().signal})).toMatchObject({reason:"continuation_finished"});expect(s.turns).toHaveLength(3);
 if(text==="manual-button"){
  const head=(await s.journal.readHead(id))!,state=(await s.sessions.get(id))!;
  await s.journal.append({schema_version:2,task_session_id:id,event_id:"explicit_continue",sequence:head.event_count,timestamp:clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,payload:{type:"control.notice",text:"Continue creation",restart_recovery:true}},head.revision);
 }else await restarted.message({task_session_id:id,event_id:"retry_message",text});
 expect(await restarted.run({task_session_id:id,continuation_id:"run_1",model_call_limit:null,tool_call_limit:null,signal:new AbortController().signal})).toMatchObject({reason:"reply"});
 expect(s.turns).toHaveLength(5);expect(s.counts()).toEqual({reads:4,submits:0});
 expect((await s.journal.readHead(id))!.continuation).toMatchObject({model_calls:5,tool_calls:4,model_call_limit:10,tool_call_limit:10});
});
it("keeps a human retry bounded and deduplicates retransmission of its original user message",async()=>{
 const command={schema_version:2 as const,type:"command" as const,assistant_message:"Invalid input",tool,input:{query:"film"}};
 const s=await setup(Array.from({length:7},()=>command),undefined,async()=>{throw Error("invalid_input");});
 expect(await s.run()).toMatchObject({reason:"recovery_exhausted"});
 const message={task_session_id:id,event_id:"human_retry_once",text:"重试"};await s.runner.message(message);
 expect(await s.run()).toMatchObject({reason:"recovery_exhausted"});expect(s.turns).toHaveLength(6);
 await s.runner.message(message);
 expect(await new runnerModule.CreationRunner(s.dependencies).run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).toMatchObject({reason:"continuation_finished"});
 expect(s.turns).toHaveLength(6);expect((await s.journal.readHead(id))!.continuation).toMatchObject({model_calls:6,tool_calls:6});
});
it("does not renew the original continuation model quota when a human retries exhausted tool recovery",async()=>{
 const command={schema_version:2 as const,type:"command" as const,assistant_message:"Invalid input",tool,input:{query:"film"}};
 const s=await setup([command,command,command,reply()],undefined,async()=>{throw Error("invalid_input");});
 expect(await s.run("original_limited",3)).toMatchObject({reason:"recovery_exhausted"});
 await s.runner.message({task_session_id:id,event_id:"retry_at_quota",text:"重试"});
 expect(await s.run("original_limited",100)).toMatchObject({reason:"model_budget"});expect(s.turns).toHaveLength(3);
 expect((await s.journal.readHead(id))!.continuation).toMatchObject({model_calls:3,tool_calls:3,model_call_limit:3});
});
it("preserves the charged parent model allowance when a human retries a failed document action",async()=>{
 const bad=creationFixture();bad.revision=1;bad.artifacts[0]!.digest="b".repeat(64);if(typeof bad.artifacts[0]!.content!=="string")bad.artifacts[0]!.content.digest="b".repeat(64);
 const proposal={schema_version:2,type:"revise_document",assistant_message:"Change an unavailable image",document:bad};
 const s=await outputRecovery([proposal,proposal,proposal,reply()],{parentCalls:3});
 s.dependencies.artifacts={verify:async()=>{throw Error("creation_artifact_unavailable");}};
 expect(await s.run()).toMatchObject({reason:"recovery_exhausted"});expect(s.requests).toHaveLength(3);
 await s.runner.message({task_session_id:id,event_id:"retry_parent_limit",text:"重试"});
 expect(await s.run()).toMatchObject({reason:"model_budget"});expect(s.requests).toHaveLength(3);
 expect((await s.sessions.get(id))!.model_calls).toHaveLength(3);expect(s.counts().submits).toBe(0);
});
it("pauses repeated successful tools even with unlimited calls and retains that guard after restart",async()=>{
 const command={schema_version:2 as const,type:"command" as const,assistant_message:"Read the same reference again",tool,input:{query:"unchanged reference"}};
 const s=await setup([command,command,command,command,reply()]);
 expect(await s.runner.run({task_session_id:id,continuation_id:"successful_loop",model_call_limit:null,tool_call_limit:null,signal:new AbortController().signal})).toMatchObject({status:"blocked",reason:"repeated_success_no_progress"});
 expect(s.turns).toHaveLength(3);expect(s.counts().reads).toBe(3);expect(s.counts().submits).toBe(0);
 const restored=new runnerModule.CreationRunner(s.dependencies);
 expect(await restored.run({task_session_id:id,continuation_id:"successful_loop_restart",model_call_limit:null,tool_call_limit:null,signal:new AbortController().signal})).toMatchObject({reason:"repeated_success_no_progress"});
 expect(s.turns).toHaveLength(3);expect(s.counts().reads).toBe(3);
});
it.each([
 {mode:"maintenance",text:"把本次流程保存为技能，把角色调研保存为知识，不要生成视频"},
 {mode:"mixed",text:"继续生成视频并保存技能"},
 {mode:"forged",text:"继续生成视频并保存技能"},
 ...[
  "保存素材，完成三个独立MP4。",
  "保存素材，导出三集视频。",
  "完成素材、配音、三集视频及最终MP4，不新增人物，不克隆儿童声音。",
  "Save the assets; finish three separate MP4 episodes.",
  "Save the assets; export the final video.",
 ].map(text=>({mode:"completion",text})),
])("keeps the resource-maintenance lane bound to its exact original request during human recovery, $mode: $text",async({mode,text})=>{
 const command={schema_version:2 as const,type:"command" as const,assistant_message:"Try input",tool,input:{query:"film"}};
 const media={id:"test.media",version:"1.0.0",approval:"always",idempotency:"safe",sideEffect:"external-cost",description:"Generate media",inputSchema:z.object({}),outputSchema:z.object({}),execute:async()=>{throw Error("No media invocation");}} satisfies AgentCommandDefinition<unknown,unknown>;
 const s=await setup([command,command,command,reply()],undefined,async()=>{throw Error("invalid_input");},[media]);
 expect(await s.run()).toMatchObject({reason:"recovery_exhausted"});const before=(await s.journal.readHead(id))!.continuation!;
 const maintenance="把本次流程保存为技能，把角色调研保存为知识，不要生成视频";
 const grant={event_id:"new_library_request",type:"user.message" as const,text:mode==="forged"?maintenance:text};
 await s.runner.message({task_session_id:id,event_id:grant.event_id,text});
 const result=await s.runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal,context_retry:grant});
 expect(result).toMatchObject({reason:"reply"});
 expect(s.turns).toHaveLength(4);
 const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>{events.push(event);});
 expect(events.some(event=>event.payload.type==="conversation.start"&&event.payload.binding.message_event_id===grant.event_id)).toBe(mode==="maintenance");
 if(mode==="maintenance")expect(s.turns.at(-1)!.tools.some(row=>row.tool.id===media.id)).toBe(false);
 if(mode==="completion")expect(s.turns.at(-1)!.tools.some(row=>row.tool.id===media.id)).toBe(true);
 const after=(await s.journal.readHead(id))!.continuation!;
 expect(after.model_call_limit).toBe(before.model_call_limit);expect(after.tool_call_limit).toBe(before.tool_call_limit);expect(after.model_calls).toBe(before.model_calls+1);expect(s.counts().submits).toBe(0);
});
it("cannot open resource maintenance over an unknown outer model result",async()=>{
 const s=await setup([async()=>{throw Error("unknown_model_result");},reply()]);expect(await s.run()).toMatchObject({reason:"model_reply_unknown"});
 const grant={event_id:"maintenance_over_unknown",type:"user.message" as const,text:"把本次流程保存为技能"};await s.runner.message({task_session_id:id,event_id:grant.event_id,text:grant.text});
 expect(await s.runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal,context_retry:grant})).toMatchObject({reason:"model_reply_unknown"});expect(s.turns).toHaveLength(1);
});
it("recovery can be disabled without another model request after failure",async()=>{
 const command={schema_version:2 as const,type:"command" as const,assistant_message:"Try input",tool,input:{query:"film"}};
 const s=await setup([command,reply()],undefined,async()=>{throw Error("invalid_input");});
 const runner=new runnerModule.CreationRunner({...s.dependencies,maxNoProgressRetries:0});
 expect(await runner.run({task_session_id:id,continuation_id:"no_recovery",model_call_limit:null,tool_call_limit:null,signal:new AbortController().signal})).toMatchObject({reason:"recovery_exhausted"});expect(s.turns).toHaveLength(1);
});
it("recovery adjusts a known failed action and continues after verified tool success",async()=>{
 const command={schema_version:2 as const,type:"command" as const,assistant_message:"Try input",tool,input:{query:"film"}};
 const s=await setup([command,{...command,input:{query:"corrected film"}},reply()],undefined,async input=>{if((input as {query:string}).query==="film")throw Error("invalid_input");return{evidence:"Corrected source"};});
 expect(await s.run()).toMatchObject({reason:"reply"});expect(s.counts().reads).toBe(2);
 expect(s.turns[1]!.observations.at(-1)).toMatchObject({status:"failed"});
});
it.each([[10,10,"reply"],[3,10,"model_budget"],[10,2,"tool_budget"]] as const)("uses real call budgets while gathering missing series inputs (%i model, %i tools)",async(models,tools,reason)=>{
 const {createPipelineCommandDefinition}=await import("../src/pipeline-command.js");
 const pipeline=createPipelineCommandDefinition({start:async()=>{throw Error("invalid proposal must not dispatch");}});
 const listing:AgentCommandDefinition<unknown,unknown>={id:"workspace.list",version:"1.0.0",approval:"never",description:"List project files",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({path:z.string(),root_id:z.string()}),outputSchema:z.object({items:z.array(z.object({relative_path:z.string()}))}),execute:async input=>({items:[{relative_path:(input as {path:string}).path+"/script"}]})};
 const dir=(path:string)=>({schema_version:2,type:"command",assistant_message:"Locate script",tool:{id:listing.id,version:listing.version},input:{root_id:"project",path}} as const);
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Generate",tool:{id:pipeline.id,version:pipeline.version},input:{kind:"series-production"}},dir("a"),dir("a/series"),reply()],undefined,undefined,[pipeline,listing]);
 await contextTestJournal(s);
 expect(await s.run("run_1",models,tools)).toMatchObject({reason});
 expect(s.counts().submits).toBe(0);
 if(reason==="reply")expect(s.turns).toHaveLength(4);
});
it("recovery stops for a permission rejection without asking the model to bypass it",async()=>{
 const command={schema_version:2 as const,type:"command" as const,assistant_message:"Read",tool,input:{query:"film"}};
 const s=await setup([command,command],undefined,async()=>{throw Error("workspace_not_authorized");});
 expect(await s.run()).toMatchObject({status:"blocked",reason:"recovery_not_allowed"});expect(s.turns).toHaveLength(1);
 await s.runner.message({task_session_id:id,event_id:"retry_denied",text:"重试"});
 expect(await s.run()).toMatchObject({reason:"recovery_not_allowed"});expect(s.turns).toHaveLength(2);expect(s.counts().submits).toBe(0);
});
it("recovery closes failed review maintenance while allowing a new explicit explanation request",async()=>{
 const command={schema_version:2 as const,type:"command" as const,assistant_message:"Read",tool,input:{query:"film"}};
 const s=await setup([review(),command,reply()],undefined,async()=>{throw Error("invalid_input");});await s.run();
 const runner=new runnerModule.CreationRunner({...s.dependencies,maxNoProgressRetries:0});
 await runner.message({task_session_id:id,event_id:"maintenance_failed",text:"Read the source before review"});
 const run=()=>runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:null,tool_call_limit:null,signal:new AbortController().signal});
 expect(await run()).toMatchObject({reason:"recovery_exhausted"});expect((await s.journal.readHead(id))?.continuation?.conversation).toBeUndefined();
 await runner.message({task_session_id:id,event_id:"explain_failed",text:"Explain the failure without executing another tool"});
 expect(await run()).toMatchObject({reason:"reply"});expect(s.turns).toHaveLength(3);expect(s.counts().reads).toBe(1);
 expect((await s.sessions.get(id))!.session.phase).toBe("awaiting_review");
});
it.each(["maintenance","working"] as const)("keeps failed maintenance recovery from poisoning the next %s request",async mode=>{
 const readSchema=vi.fn(async()=>({schema:"resource save"}));
 const schemaTool={id:"test.resource-schema",version:"1.0.0",description:"Read resource schema",approval:"never",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({}),outputSchema:z.object({schema:z.string()}),execute:readSchema} satisfies AgentCommandDefinition<unknown,unknown>;
 const command={schema_version:2 as const,type:"command" as const,assistant_message:"Read",tool,input:{query:"film"}};
 const s=await setup([review(),command,{...command,tool:{id:schemaTool.id,version:schemaTool.version},input:{}},reply()],undefined,async()=>{throw Error("invalid_input");},[schemaTool]);
 await s.run();const runner=new runnerModule.CreationRunner({...s.dependencies,maxNoProgressRetries:0});
 const run=()=>runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
 await runner.message({task_session_id:id,event_id:"failed_save",text:"Save resources before review"});
 expect(await run()).toMatchObject({reason:"recovery_exhausted"});
 if(mode==="working"){
  const state=(await s.sessions.get(id))!,{pending_review:_review,...session}=state.session;
  expect(await s.store.save({...state,revision:state.revision+1,session:{...session,phase:"working"}},state.revision)).toBe(true);
 }
 const before=(await s.journal.readHead(id))!.continuation!;
 await runner.message({task_session_id:id,event_id:"current_save",text:"Read the current schema and save knowledge"});
 expect(await run()).toMatchObject({reason:"reply"});expect(readSchema).toHaveBeenCalledTimes(1);expect(s.turns).toHaveLength(4);
 const after=(await s.journal.readHead(id))!.continuation!;
 expect(after.model_calls).toBe(before.model_calls+2);expect(after.model_call_limit).toBe(before.model_call_limit);expect(after.tool_calls).toBe(before.tool_calls+1);expect(s.counts().submits).toBe(0);
});
it.each([
  ["connect", "provider_credential_unavailable"],
  ["connect", "provider_target_dns_rejected"],
  ["configure", "provider_proxy_dns_rejected"],
  ["configure", "private diagnostic"],
] as const)("retains the provider phase for a configuration failure during %s (%s)", async (phase, detail) => {
  const s = await setup([async () => {
    throw new ProviderOperationError({adapter: {id: "onepix.llm", version: "1.0.0"}, code: "CONFIG_INVALID",
      correlation_id: `correlation_${"a".repeat(26)}`, detail, phase, provider_id: "openai", retryable: false});
  }]);
  expect(await s.run()).toMatchObject({status: "blocked", reason: "model_request_failed"});
  const failure = (await s.journal.page(id)).items.find(row => row.payload.type === "model.failure");
  expect(failure?.payload).toMatchObject({message: "Model request failed: CONFIG_INVALID", provider_phase: phase});
  if (detail !== "private diagnostic") expect(failure?.payload).toHaveProperty("configuration_issue", detail);
  expect(JSON.stringify(failure)).not.toContain("private diagnostic");
});
it("recovery backs off an explicit temporary model rejection using a new budgeted request",async()=>{
 const s=await setup([async()=>{throw new ProviderOperationError({adapter:{id:"onepix.llm",version:"1.0.0"},code:"RATE_LIMITED",correlation_id:`correlation_${"a".repeat(26)}`,detail:"Temporarily rate limited",phase:"submit",provider_id:"ollama",retryable:true});},reply()]);
 const sleepForRecovery=vi.fn(async()=>{}),runner=new runnerModule.CreationRunner({...s.dependencies,sleepForRecovery});
 expect(await runner.run({task_session_id:id,continuation_id:"temporary_rejection",model_call_limit:null,tool_call_limit:null,signal:new AbortController().signal})).toMatchObject({reason:"reply"});
 expect(s.turns).toHaveLength(2);expect(sleepForRecovery).toHaveBeenCalledOnce();expect((await s.journal.readHead(id))!.continuation!.model_calls).toBe(2);
});
it.each([0,1,2])("recovery bounds repeated model rejections with %s additional attempts",async maxNoProgressRetries=>{
 const rejection=async()=>{throw new ProviderOperationError({adapter:{id:"onepix.llm",version:"1.0.0"},code:"RATE_LIMITED",correlation_id:`correlation_${"a".repeat(26)}`,detail:"Temporarily rate limited",phase:"submit",provider_id:"ollama",retryable:true});};
 const s=await setup([rejection,rejection,rejection,reply()]),sleepForRecovery=vi.fn(async()=>{}),runner=new runnerModule.CreationRunner({...s.dependencies,maxNoProgressRetries,sleepForRecovery});
 expect(await runner.run({task_session_id:id,continuation_id:"rejected_models",model_call_limit:null,tool_call_limit:null,signal:new AbortController().signal})).toMatchObject({status:"blocked",reason:"model_request_failed"});
 expect(s.turns).toHaveLength(maxNoProgressRetries+1);expect(sleepForRecovery).toHaveBeenCalledTimes(maxNoProgressRetries);
});
const ratePolicy = {initialDelayMs:15_000, maxDelayMs:120_000, jitterRatio:0, maxRetries:5};
const limitedModel = (reason:"tokens"|"quota"|"requests",retryAfter=0,resetAfter=0) => async () => {
  throw new ProviderOperationError({adapter:{id:"onepix.llm",version:"1.0.0"},code:"RATE_LIMITED",
    correlation_id:`correlation_${"a".repeat(26)}`,detail:"do not persist provider text",phase:"submit",provider_id:"openai",
    model_id:"gpt-6.3-astra",retryable:true,retry_after_ms:retryAfter,
    rate_limit_diagnostic:{schema_version:1,http_status:429,reason,request_id_hash:"123456abcdef",reset_after_ms:resetAfter}});
};
const limitedRun = {task_session_id:id,continuation_id:"rate_limit",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal};
it.each([
  ["requests",0,0,5000,5,[15_000,30_000]],
  ["tokens",45_000,60_000,278199,5,[60_000]],
  ["quota",0,0,5000,5,[]],
  ["tokens",121_000,0,5000,5,[]],
  ["requests",0,0,5000,0,[]],
] as const)("rate limit %s respects provider and host budgets (%i, %i, %i, %i)", async (reason,retryAfter,resetAfter,tokens,maxRetries,expected) => {
  const s=await setup(Array.from({length:6},()=>limitedModel(reason,retryAfter,resetAfter)));
  const journal=await contextTestJournal(s), waits:number[]=[];
  const runner=new runnerModule.CreationRunner({...s.dependencies, maxNoProgressRetries:5,
    rateLimitPolicy:{...ratePolicy,maxRetries},sleepForRecovery:async ms=>{waits.push(ms);},
    context:{...s.dependencies.context,measure:()=>({schema_version:1,input_bytes:tokens*2,input_tokens_estimate:tokens,
      input_budget_tokens:959040,utilization:tokens/959040,fits:true,band:"normal",estimation:"utf8-conservative-v1"})}});
  expect(await runner.run(limitedRun)).toMatchObject({status:"blocked",reason:"model_request_failed"});
  expect(waits).toEqual(expected);
  expect(s.turns).toHaveLength(expected.length+1);
  expect(journal.head?.continuation?.model_calls).toBe(expected.length+1);
  expect(journal.events.filter(e=>e.payload.type==="model.retry").map(e=>e.payload)).toMatchObject(expected.map((delay_ms,i)=>({
    rate_limit:{attempt:i+1,delay_ms,retry_at:expect.any(String),outcome:"retrying"}})));
  expect(journal.events.find(e=>e.payload.type==="model.failure")?.payload).toMatchObject({message:"Model request failed: RATE_LIMITED",
    rate_limit:{schema_version:1,http_status:429,model_id:"gpt-6.3-astra",reason,request_id_hash:"123456abcdef",outcome:"paused",
      attempt:expected.length+1,...(retryAfter?{retry_at:expect.any(String)}:{})}});
  expect(JSON.stringify(journal.events)).not.toContain("do not persist provider text");
  expect(s.counts().submits).toBe(0);
});
it("rate limit never waits or promises a retry past the model call budget",async()=>{
  const s=await setup([limitedModel("requests"),reply()]),journal=await contextTestJournal(s),sleepForRecovery=vi.fn(async()=>{});
  const runner=new runnerModule.CreationRunner({...s.dependencies,rateLimitPolicy:ratePolicy,sleepForRecovery});
  await runner.run({...limitedRun,model_call_limit:1});
  expect(sleepForRecovery).not.toHaveBeenCalled();
  expect(journal.events.some(e=>e.payload.type==="model.retry")).toBe(false);
  expect(s.turns).toHaveLength(1);
});
it("rate limit replay observes the remaining server delay without renewing the retry allowance",async()=>{
  const s=await setup([limitedModel("tokens",45_000),limitedModel("tokens",45_000),reply()]);
  const journal=await contextTestJournal(s);
  const dependencies={...s.dependencies,maxNoProgressRetries:5,rateLimitPolicy:{...ratePolicy,maxRetries:1}};
  const first=new runnerModule.CreationRunner({...dependencies,sleepForRecovery:async()=>{throw Error("host_shutdown");}});
  expect(await first.run(limitedRun)).toMatchObject({reason:"host_shutdown"});
  expect(s.turns).toHaveLength(1);
  // A stale display timestamp cannot override the recorded server delay.
  const waits:number[]=[],restored=new ContextTestJournal(journal.events.map(event=>{
    const p=event.payload;
    return p.type==="model.retry" && p.rate_limit
      ? {...event,payload:{...p,rate_limit:{...p.rate_limit,retry_at:event.timestamp}}} : event;
  }));
  const restart=new runnerModule.CreationRunner({...dependencies,journal:restored,
    clock:{now:()=>new Date(clock.now().getTime()+12_000)},sleepForRecovery:async ms=>{waits.push(ms);}});
  expect(await restart.run(limitedRun)).toMatchObject({reason:"model_request_failed"});
  expect(waits).toEqual([33_000]);
  expect(s.turns).toHaveLength(2);
  expect(restored.events.find(e=>e.payload.type==="model.failure")?.payload).toMatchObject({rate_limit:{attempt:2,outcome:"paused"}});
});
it("rate limit waits are cancellable before another model or tool submission",async()=>{
  const s=await setup([limitedModel("requests"),reply()]),journal=await contextTestJournal(s),controller=new AbortController();
  const runner=new runnerModule.CreationRunner({...s.dependencies,rateLimitPolicy:ratePolicy,
    sleepForRecovery:async (_,signal)=>{controller.abort();signal.throwIfAborted();}});
  expect(await runner.run({...limitedRun,signal:controller.signal})).toMatchObject({status:"cancelled"});
  expect(journal.head?.continuation?.model_calls).toBe(1);
  expect(s.counts().submits).toBe(0);
});
it("rate limit uses the settled active-time allowance before promising a retry",async()=>{
  let elapsed=0;
  const s=await setup([async()=>{elapsed=10_000;return limitedModel("requests")();},reply()]);
  const journal=await contextTestJournal(s);
  const runner=new runnerModule.CreationRunner({...s.dependencies,rateLimitPolicy:ratePolicy,
    executionTimePolicy:{schema_version:1,max_active_ms:10_000,max_dispatch_ms:10_000},activeTimeClock:{now:()=>elapsed}});
  expect(await runner.run(limitedRun)).toMatchObject({reason:"model_request_failed"});
  expect(journal.events.some(e=>e.payload.type==="model.retry")).toBe(false);
  expect(journal.head?.continuation?.execution_time?.charged_ms).toBe(10_000);
});
it("rate limit replay between a terminal rejection and yield cannot dispatch without fresh intent",async()=>{
  const s=await setup([limitedModel("quota"),reply()]),journal=await contextTestJournal(s);
  const first=new runnerModule.CreationRunner({...s.dependencies,rateLimitPolicy:ratePolicy});
  expect(await first.run(limitedRun)).toMatchObject({reason:"model_request_failed"});
  expect(journal.events.at(-1)?.payload.type).toBe("continuation.yield");
  const restored=new ContextTestJournal(journal.events.slice(0,-1));
  const restart=new runnerModule.CreationRunner({...s.dependencies,journal:restored,rateLimitPolicy:ratePolicy});
  expect(await restart.run(limitedRun)).toMatchObject({reason:"model_request_failed"});
  expect(restored.head?.continuation?.status).toBe("yielded");
  expect(s.turns).toHaveLength(1);
  await restart.message({task_session_id:id,event_id:"quota_restored",text:"The quota has been replenished. Continue."});
  expect(await restart.run(limitedRun)).toMatchObject({reason:"reply"});
  expect(s.turns).toHaveLength(2);
});
it("research evidence and resource notices enter next turn, then proposal commits and verified review yields without another model call", async () => {
  const proposal = creationFixture(); proposal.revision = 1; proposal.shots[2]!.caption = "Edited third shot";
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Researching", tool, input: { query: "film" } }, { schema_version: 2, type: "revise_document", assistant_message: "Updated", document: proposal }, review(1)]);
  expect((await s.run()).status).toBe("awaiting_review");
  expect(s.turns).toHaveLength(3); expect(s.turns[1]!.observations[0]).toMatchObject({ status: "succeeded" }); expect(s.counts().reads).toBe(1);
  expect(s.turns[1]!.observations[0]!.output).toEqual({ evidence: "Verified source: https://example.org/source" });
  expect(s.turns[1]!.resource_catalog.items[0]).toMatchObject({ resource_ref: {id: "style_1", revision: 1} });
  expect((await s.sessions.get(id))!.document.artifacts.map(a => a.digest)).toEqual(["a".repeat(64), "a".repeat(64), "a".repeat(64)]);
  const events = (await s.journal.page(id)).items;
  expect(events.filter(e => e.payload.type === "application.receipt")).toHaveLength(2);
  const request = events.find(e => e.payload.type === "model.request")!.payload;
  expect(request).toMatchObject({ applied_resources: [creationAppliedResourceProof(sourcePage("Exact method"))] });
  expect(JSON.stringify(request)).not.toContain("Exact method");
  expect(events.at(-2)!.payload).toMatchObject({ type: "assistant.response", verified_previews: [creationFixture().artifacts[0]!.content] });
  expect((await s.run("run_2")).status).toBe("awaiting_review"); expect(s.turns).toHaveLength(3);
});
it("resumes same work after a user edit and exact-version confirmation", async () => {
  const s = await setup([review(), review(1), reply()]); await s.run();
  let state = (await s.sessions.get(id))!;
  await s.sessions.edit({ task_session_id: id, expected_revision: state.revision, operation_id: "user_edit", edit: { type: "set_caption", expected_revision: 0, shot_id: "shot_3", caption: "User correction" } });
  await s.runner.message({ task_session_id: id, event_id: "user_2", text: "Use my corrected caption" });
  expect((await s.run("run_2")).status).toBe("awaiting_review");
  state = (await s.sessions.get(id))!;
  await s.sessions.confirmReview({ task_session_id: id, expected_revision: state.revision, operation_id: "confirm", stage: "brief", document_revision: 1 });
  expect((await s.run("run_3")).status).toBe("yielded");
  expect(s.turns[2]!.current_stage).toBe("research"); expect(requireVideoCreationDocument(s.turns[2]!.document).shots[2]!.caption).toBe("User correction");
});
it("does not resubmit a reserved model request after a missing reply and restart", async () => {
  const s = await setup([async () => { throw Error("connection lost"); }]);
  expect((await s.run()).status).toBe("unknown");
  const restarted = new runnerModule.CreationRunner({ ...s.dependencies, journal: new FileCreationJournalStore(s.root) });
  expect((await restarted.run({ task_session_id: id, continuation_id: "run_1", model_call_limit: 10, tool_call_limit: 10, signal: new AbortController().signal })).status).toBe("unknown");
  expect(s.turns).toHaveLength(1);
});
it("records an explicit model rejection as failed without retrying or retaining an unknown request", async () => {
  const s = await setup([async () => { throw new ProviderOperationError({
    adapter: {id:"onepix.llm",version:"1.0.0"}, code:"UPSTREAM_REJECTED", correlation_id:`correlation_${"a".repeat(26)}`,
    detail:"Controlled request rejected", phase:"submit", provider_id:"ollama", retryable:false,
  }); }]);
  expect(await s.run()).toMatchObject({status:"blocked",reason:"model_request_failed"});
  expect(s.turns).toHaveLength(1);
  const events=(await s.journal.page(id,{limit:100})).items;
  expect(events.some(event=>event.payload.type==="model.failure")).toBe(true);
  expect(events.some(event=>event.payload.type==="model.unknown")).toBe(false);
  expect((await s.journal.readHead(id))!.continuation!.active_request).toBeUndefined();
});
it.each([{ schema_version: 2, type: "command", assistant_message: "go", tool: { id: "unknown.tool", version: "1.0.0" }, input: {} }, { schema_version: 2, type: "command", assistant_message: "go", tool, input: { query: "x" } }])("rejects unknown tool or invalid registered input before command execution", async decision => {
  const s = await setup([decision as CreationDecisionV2, reply()]); await s.run();
  expect(s.counts().reads).toBe(0);
  expect(s.turns[1]!.observations[0]).toMatchObject({ status: "failed" });
});
it("stops at essential context limitation without dropping user intent or charging model budget", async () => {
  const s = await setup([reply()]); s.dependencies.context.fits = () => false;
  expect((await s.run()).reason).toBe("context_limit"); expect(s.turns).toHaveLength(0);
  expect((await s.journal.readHead(id))!.continuation!.model_calls).toBe(0);
});
it("binds workspace read locations from each original action without editing journal receipts",async()=>{
  const ref={id:"workspace.read",version:"1.0.0"}, text="灯光", output={schema_version:1,text,offset:0,byte_length:6,total_bytes:6,sha256:"d".repeat(64)};
  const read:AgentCommandDefinition<unknown,unknown>={...ref,approval:"never",description:"Read a page",idempotency:"safe",
    sideEffect:"local-read",inputSchema:z.unknown(),outputSchema:z.unknown(),execute:async()=>output};
  const command=(path:string):CreationDecisionV2=>({schema_version:2,type:"command",assistant_message:"Read script",tool:ref,
    input:{schema_version:1,operation:"read",root_id:"root_project",path,offset:0,length:8192}});
  const paths=["剧本/第01集.md","剧本/第02集.md"];
  const s=await setup([...paths.map(command),reply()],undefined,undefined,[read]);
  const journal=await contextTestJournal(s);
  expect(await s.run()).toMatchObject({reason:"reply"});
  expect(s.turns.at(-1)!.observations).toMatchObject(paths.map(path=>({source_event:{workspace_read:{root_id:"root_project",path}},output})));
  const receipts=journal.events.flatMap(event=>event.payload.type==="action.observation"?[event.payload.output]:[]);
  expect(receipts).toEqual([output,output]);
});
it("[agent-perf] reuses only identical workspace pages with the same locator in the current model context",async()=>{
  const ref = {id:"workspace.read",version:"1.0.0"};
  const path = "写作/制作单.md", other = "写作/另一份.md";
  const page = (offset:number, sha:string) => ({schema_version:1,text:"台词",offset,byte_length:6,total_bytes:12,sha256:sha.repeat(64)});
  const pages = [page(0,"a"),page(0,"a"),page(6,"a"),page(0,"a"),page(0,"b")];
  let at = 0;
  const read:AgentCommandDefinition<unknown,unknown> = {...ref,approval:"never",description:"Read",idempotency:"safe",
    sideEffect:"local-read",inputSchema:z.unknown(),outputSchema:z.unknown(),execute:async()=>pages[at++]};
  const commands = pages.map((row,i):CreationDecisionV2=>({schema_version:2,type:"command",assistant_message:"Read",tool:ref,
    input:{schema_version:1,operation:"read",root_id:"root_project",path:i===1?other:path,offset:row.offset,length:6}}));
  const s = await setup([...commands,reply()],undefined,undefined,[read]);
  const journal = await contextTestJournal(s);
  expect(await s.run()).toMatchObject({reason:"reply"});
  const receipts = journal.events.filter(event => event.payload.type === "action.observation");
  expect(receipts).toHaveLength(5);
  expect(s.turns.at(-1)!.observations.map(row=>row.source_event?.event_id)).toEqual(receipts.slice(1).map(event=>event.event_id));
});
it("keeps the current clarification while retiring superseded discovery and command narration across requests",async()=>{
  const describe={id:"creation.tools.describe",version:"1.0.0",description:"Describe a command",approval:"never",
    idempotency:"safe",sideEffect:"local-read",inputSchema:z.unknown(),outputSchema:z.unknown(),
    execute:async()=>({descriptor:{tool,input_schema:{type:"object",description:"Earlier contract"}}})} satisfies AgentCommandDefinition<unknown,unknown>;
  const command:CreationDecisionV2={schema_version:2,type:"command",assistant_message:"Gathering earlier context",
    tool:{id:describe.id,version:describe.version},input:{tool}};
  const question="Which shot should change?";
  const s=await setup([command,{...command,tool,input:{query:"first scene"}},{...reply(),assistant_message:question},reply()],undefined,undefined,[describe]);
  const journal=await contextTestJournal(s);
  expect(await s.run()).toMatchObject({reason:"reply"});
  expect(s.turns[2]!.observations.some(row=>row.tool.id===describe.id)).toBe(true);
  await s.runner.message({task_session_id:id,event_id:"shot-answer",text:"Only shot_2"});
  expect(await s.run("next_request")).toMatchObject({reason:"reply"});
  const current=s.turns.at(-1)!;
  expect(current.messages.map(row=>row.text)).toEqual(["Research and prepare a film; keep the chosen visuals",question,"Only shot_2"]);
  expect(current.observations.map(row=>row.tool.id)).toEqual([tool.id]);
  expect(journal.events.some(event=>event.payload.type==="action.observation"&&JSON.stringify(event.payload.output).includes("Earlier contract"))).toBe(true);
});
it("packs the chosen reads in one pass when their combined prompt fits",async()=>{
  const commands=Array.from({length:6},(_,index):CreationDecisionV2=>({schema_version:2,type:"command",
    assistant_message:"Checking material",tool,input:{query:`scene ${index}`}}));
  const s=await setup([...commands,reply()]);
  await contextTestJournal(s);
  const counts=new Set<number>();
  s.dependencies.context.fits=(turn:CreationTurnV2)=>{
    if(s.counts().reads===6)counts.add(turn.observations.length);
    return true;
  };
  expect(await s.run()).toMatchObject({reason:"reply"});
  expect(s.turns.at(-1)!.observations).toHaveLength(6);
  expect([...counts]).toEqual([1,6]);
  expect(s.turns.at(-1)!.messages.filter(row=>row.role==="assistant")).toHaveLength(1);
});
it("keeps recent research evidence within the actual context budget and retains full journal results", async () => {
  const command: CreationDecisionV2 = { schema_version: 2, type: "command", assistant_message: "Research", tool, input: { query: "film" } };
  const s = await setup([{ ...command, input: { query: "" } }, ...[0, 1, 2].map<CreationDecisionV2>(index => ({ ...command, input: { query: `film ${index}` } })), reply()]);
  let resultNumber = 0;
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "never", description: "Research evidence", idempotency: "safe", sideEffect: "local-read",
    inputSchema: z.object({ query: z.string().min(2) }).strict(), outputSchema: z.object({ evidence: z.string() }),
    execute: async () => ({ evidence: `Result ${++resultNumber}: ` + "verified research ".repeat(1000) }),
  }]);
  // The host measures the prompt; older successful evidence must not make a short task unrecoverable.
  const runner = new runnerModule.CreationRunner({ ...s.dependencies, context: {
    fits: turn => new TextEncoder().encode(JSON.stringify(turn.observations)).byteLength <= 37_000,
  } });
  expect(await runner.run({ task_session_id: id, continuation_id: "bounded_research", model_call_limit: 10, tool_call_limit: 10, signal: new AbortController().signal })).toMatchObject({ status: "yielded", reason: "reply" });
  const finalTurn = s.turns.at(-1)!;
  expect(finalTurn.observations[0]).toMatchObject({ status: "failed" });
  const results=finalTurn.observations.filter(o=>o.status==="succeeded").map(o=>(o.output as {evidence:string}).evidence.slice(0,8));
  expect(results.at(-1)).toBe("Result 3");expect(results).toEqual(["Result 1","Result 2","Result 3"].slice(-results.length));
  const bytes=(rows:CreationTurnV2["observations"])=>new TextEncoder().encode(JSON.stringify(rows)).byteLength;
  expect(bytes(finalTurn.observations)).toBeLessThanOrEqual(37_000);
  const retained=new Set(finalTurn.observations.map(row=>row.operation_id)),omitted=s.turns.flatMap(turn=>turn.observations).findLast(row=>row.status==="succeeded"&&!retained.has(row.operation_id));
  expect(omitted).toBeDefined();expect(bytes([...finalTurn.observations,omitted!])).toBeGreaterThan(37_000);
  expect(finalTurn.messages.find(m => m.role === "user")?.text).toBe("Research and prepare a film; keep the chosen visuals");
  const events = (await s.journal.page(id, { limit: 100 })).items;
  expect(events.filter(e => e.payload.type === "action.observation")).toHaveLength(4);
  expect((await s.journal.readHead(id))!.continuation!.model_calls).toBe(5);
});
it("blocks before another model call when the latest successful result cannot fit", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Research", tool, input: { query: "film" } }, reply()]);
  const runner = new runnerModule.CreationRunner({ ...s.dependencies, context: { fits: turn => turn.observations.length === 0 } });
  expect(await runner.run({ task_session_id: id, continuation_id: "latest_result_limit", model_call_limit: 10, tool_call_limit: 10, signal: new AbortController().signal })).toMatchObject({ status: "blocked", reason: "context_limit" });
  expect(s.turns).toHaveLength(1);
  expect(s.counts().reads).toBe(1);
  expect((await s.journal.readHead(id))!.continuation!.model_calls).toBe(1);
});
it("rejects exhausted tool budget without side effects", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "go", tool, input: { query: "film" } }]);
  expect((await s.run("run_1", 2, 0)).reason).toBe("tool_budget"); expect(s.counts().reads).toBe(0);
});
it("discards a stale proposal after a user edits during the model request", async () => {
  let s: Awaited<ReturnType<typeof setup>>;
  const old = creationFixture(); old.revision = 1; old.shots[2]!.caption = "Old generated caption";
  s = await setup([async () => {
    const current = (await s.sessions.get(id))!;
    await s.sessions.edit({ task_session_id: id, expected_revision: current.revision, operation_id: "during_model", edit: { type: "set_caption", expected_revision: 0, shot_id: "shot_3", caption: "User wins" } });
    return { schema_version: 2, type: "revise_document", assistant_message: "Old", document: old };
  }, reply()]);
  await s.run();
  expect(requireVideoCreationDocument((await s.sessions.get(id))!.document).shots[2]!.caption).toBe("User wins");
  expect(s.turns[1]!.observations[0]!.output).toMatchObject({ reason: "stale_candidate" });
});
it.each<ExecutionPolicyV1>([{ schema_version: 1, mode: "direct", submitted_input_revision: 0 }, { schema_version: 1, mode: "plan_review", approved_plan_revision: 0 }, { schema_version: 1, mode: "interactive", auto_advance_through: "research" }])("honors automatic policies without adding stage confirmations: $mode", async policy => {
  const s = await setup([review(), reply()], policy);
  expect((await s.run()).status).toBe("yielded");
  const state = (await s.sessions.get(id))!;
  expect(state.session.current_stage).toBe("research"); expect(state.session.confirmations).toEqual([]);
});
it("retains keyed local write uncertainty and reconciles on restart without resubmitting", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Save", tool, input: { query: "film" } }, reply()]);
  let writes = 0; let lookups = 0;
  const definition = { ...tool, approval: "conditional" as const, description: "Save a scoped resource", idempotency: "keyed" as const, sideEffect: "local-write" as const, inputSchema: z.object({ query: z.string() }), outputSchema: z.object({ revision: z.number() }), execute: async () => { writes++; throw Error("reply lost after durable save"); }, reconcile: async () => { lookups++; return { status: "succeeded" as const, output: { revision: 1 } }; } };
  s.dependencies.registry = new AgentCommandRegistry([definition]);
  expect((await s.run()).status).toBe("unknown");
  const restarted = new runnerModule.CreationRunner({ ...s.dependencies, registry: new AgentCommandRegistry([definition]) });
  expect((await restarted.run({ task_session_id: id, continuation_id: "run_1", model_call_limit: 10, tool_call_limit: 10, signal: new AbortController().signal })).status).toBe("yielded");
  expect(writes).toBe(1); expect(lookups).toBe(1);
  expect(s.turns[1]!.observations[0]).toMatchObject({ status: "succeeded", output: { revision: 1 } });
});
async function prepareMediaBatch(options: {interrupt?: boolean; badStat?:boolean; revoke?:boolean} = {}) {
  const {plan, outputs, message}=sourceBatchFixture();
  const calls:string[]=[];
  const tools = ["workspace.stat","workspace.import","creation.source.adopt"].map((name, offset):AgentCommandDefinition<unknown,unknown> => ({
    id:name,version:"1.0.0",description:name,approval:offset?"conditional":"never",
    idempotency:offset?"keyed":"safe",sideEffect:offset?"local-write":"local-read",
    inputSchema:z.record(z.string(),z.unknown()),outputSchema:z.json(),
    execute:async()=>{
      const index=calls.push(name)-1;
      if(options.badStat && index===3)return {schema_version:1,sha256:null};
      return outputs[index];
    },
    ...(offset?{lookup:async()=>({status:"unknown" as const,output:null}),reconcile:async()=>({status:"unknown" as const,output:null})}:{}),
  }));
  const first=plan.files[0]!;
  const s=await setup([{schema_version:2,type:"command",assistant_message:message,tool:{id:"workspace.stat",version:"1.0.0"},
    input:{schema_version:1,operation:"stat",path:first.path,root_id:first.root_id},source_batch:{schema_version:1,files:plan.files}},reply()],undefined,undefined,tools);
  const append=s.journal.append.bind(s.journal);
  let interrupted=false;
  vi.spyOn(s.journal,"append").mockImplementation(async(event,previous)=>{
    const updated=await append(event,previous);
    if(event.payload.type==="action.observation"&&calls.length===2&&!interrupted){
      interrupted=true;
      if(options.interrupt)throw Error("test_after_import");
      if(options.revoke)await s.runner.message({task_session_id:id,event_id:"correction",text:"Stop adding references"});
    }
    return updated;
  });
  return {...s,plan,calls};
}

it("[agent-perf] source batch uses one decision and one revision for two files, preserving each command",async()=>{
  const s=await prepareMediaBatch();
  const result=await s.run("prepare",2,7);
  expect(result.reason).toBe("reply");
  expect(s.turns[0]?.source_batch_allowed).toBe(true);
  expect(s.calls).toEqual(Array(2).fill(["workspace.stat","workspace.import","creation.source.adopt"]).flat());
  expect(s.turns).toHaveLength(2);
  expect(s.turns[1]!.document.revision).toBe(1);
  expect(s.turns[1]!.document.artifacts.slice(-2).map(a=>a.id)).toEqual(s.plan.files.map(f=>f.id));
  const {head,events}=await s.journal.snapshot(id);
  expect(head?.continuation).toMatchObject({model_calls:2,tool_calls:7});
  expect(events.filter(e=>e.payload.type==="application.receipt")).toHaveLength(1);
  expect(events.filter(e=>e.payload.type==="assistant.response")).toHaveLength(2);
},90000);

it("source batch resumes after import without a second import or model request",async()=>{
  const s=await prepareMediaBatch({interrupt:true});
  expect(await s.run("prepare",2,7)).toMatchObject({reason:"test_after_import"});
  const resumed=new runnerModule.CreationRunner({...s.dependencies,journal:new FileCreationJournalStore(s.root)});
  const result=await resumed.run({task_session_id:id,continuation_id:"prepare",model_call_limit:2,tool_call_limit:7,signal:new AbortController().signal});
  expect(result.reason).toBe("reply");
  expect(s.turns).toHaveLength(2);
  expect(s.calls).toEqual(Array(2).fill(["workspace.stat","workspace.import","creation.source.adopt"]).flat());
  expect((await s.sessions.get(id))!.document.revision).toBe(1);
},90000);

it.each(["badStat","revoke","budget"] as const)("source batch stops before further effects and preserves the old revision on %s",async mode=>{
  const s=await prepareMediaBatch({badStat:mode==="badStat",revoke:mode==="revoke"});
  await s.run("prepare",2,mode==="budget"?6:7);
  expect(s.calls).toHaveLength(mode==="budget"?0:mode==="badStat"?4:2);
  expect((await s.sessions.get(id))!.document.revision).toBe(0);
  expect((await s.journal.readHead(id))?.continuation?.active_request).toBeUndefined();
},90000);

it("reconciles an incomplete local workspace import under the same operation before continuing",async()=>{
 const selected={id:"workspace.import",version:"1.0.0" as const};
 const input={schema_version:1 as const,root_id:"root_global",operation:"import" as const,path:"video.mp4",expected_sha256:"d".repeat(64)};
 const retained={schema_version:1,operation_id:"a".repeat(64),binding_sha256:"b".repeat(64),status:"retained",byte_count:0,sha256:null};
 const calls:string[]=[],lookups:string[]=[],resumes:string[]=[];
 const command:AgentCommandDefinition<unknown,unknown>={...selected,description:"Import a project file",approval:"conditional",idempotency:"keyed",sideEffect:"local-write",inputSchema:z.object({}).passthrough(),outputSchema:z.json(),
  execute:async(_request,context)=>{calls.push(context.request.idempotency_key!);throw Error("Interrupted local import");},
  lookup:async(_request,context)=>{lookups.push(context.request.idempotency_key!);return{status:"unknown",output:retained};},
  reconcile:async(_request,context)=>{resumes.push(context.request.idempotency_key!);return{status:"succeeded",output:{...retained,status:"committed",sha256:input.expected_sha256,byte_count:19_000_000}};}};
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Import the approved film source",tool:selected,input},reply()],undefined,undefined,[command]);
 expect((await s.run()).status).toBe("unknown");
 const resumed=new runnerModule.CreationRunner(s.dependencies);
 expect((await resumed.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).status).toBe("yielded");
 expect(calls).toHaveLength(1);expect(lookups).toEqual([calls[0],calls[0]]);expect(resumes).toEqual(calls);
 expect(s.turns[1]!.observations[0]).toMatchObject({status:"succeeded",output:{status:"committed"}});
});
it("refuses a local mutation with only in-memory keyed caching", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Save", tool, input: {} }, reply()]);
  let writes = 0;
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "conditional", description: "unsafe restart", idempotency: "keyed", sideEffect: "local-write", inputSchema: z.object({}), outputSchema: z.object({}), execute: async () => { writes++; return {}; } }]);
  await s.run(); expect(writes).toBe(0);
  expect(s.turns[1]!.observations[0]!.output).toMatchObject({ reason: "durable_reconciliation_required" });
});
it("uses durable generation operations and preserves pipeline dispatch as running, never completed media", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Generate", tool, input: { query: "film" } }]);
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "always", description: "Generate through kernel", idempotency: "keyed", sideEffect: "external-cost", inputSchema: z.object({ query: z.string() }), outputSchema: z.unknown(), execute: async () => { throw Error("must use operation kernel"); } }]);
  expect((await s.run()).status).toBe("running");
  const state = (await s.sessions.get(id))!; const operation = state.operations[0]!;
  expect(operation).toMatchObject({ status: "running", provider_receipt: "pipeline_task_1", document_revision: 0 });
  expect(await runnerModule.resolveCreationOperationPayload(s.journal, s.sessions, id, operation.id)).toMatchObject({ command: { input: { query: "film" } }, document: { revision: 0 }, operation: { resource_versions: creationFixture().resource_bindings } });
  const tampered = structuredClone(state); tampered.operations[0]!.input_digest = "b".repeat(64); tampered.revision++;
  await s.store.save(tampered, state.revision);
  await expect(runnerModule.resolveCreationOperationPayload(s.journal, s.sessions, id, operation.id)).rejects.toThrow("operation_payload_mismatch");
  const restored = structuredClone(tampered); restored.operations[0]!.input_digest = operation.input_digest; restored.revision++;
  await s.store.save(restored, tampered.revision);
  expect((await s.run()).status).toBe("unknown"); expect(s.counts().submits).toBe(1); expect(s.turns).toHaveLength(1);
});
it.each([
 [undefined,"provider_rejected"],
 [{category:"permission",http_status:403},"provider_permission_denied"],
 [{category:"quota",http_status:403},"provider_quota_exceeded"],
 [{category:"unknown",http_status:403},"provider_rejected"],
] as const)("retains a finite original kernel failure in the next model observation after restart without resubmitting (%j)",async (provider_rejection,disposition)=>{
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Generate",tool,input:{query:"film"}},reply()]);
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"always",description:"Original pipeline",idempotency:"keyed",sideEffect:"external-cost",inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>{throw Error("must not redispatch");}}]);
 expect((await s.run()).status).toBe("running");
 const state=(await s.sessions.get(id))!,operation=state.operations[0]!,outcome={status:"failed" as const,provider_receipt:operation.provider_receipt!,error:{code:"PROVIDER_REJECTED" as const,retryable:false,...(provider_rejection?{provider_rejection}:{})}};
 await s.dependencies.operations.recordOutcome({task_session_id:id,operation_id:operation.id,expected_revision:state.revision,outcome});
 const restarted=new runnerModule.CreationRunner({...s.dependencies,journal:new FileCreationJournalStore(s.root),sessions:new CreationSessionService({store:new FileCreationSessionStore(s.root),clock})});
 const resume=()=>restarted.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
 expect(await resume()).toMatchObject({status:"blocked",reason:"recovery_not_allowed"});
 expect(s.turns).toHaveLength(1);
 await restarted.message({task_session_id:id,event_id:"ask_about_saved_progress",text:"Which parts of the film are already saved?"});
 expect(await resume()).toMatchObject({status:"yielded",reason:"reply"});
 expect(s.turns.at(-1)!.observations).toContainEqual(expect.objectContaining({status:"failed",output:outcome,disposition}));
 const rows=(await new FileCreationJournalStore(s.root).page(id,{limit:100})).items;
 expect(rows).toContainEqual(expect.objectContaining({payload:expect.objectContaining({type:"action.observation",status:"failed",output:outcome})}));
 expect(s.counts().submits).toBe(1);
});
it("retains a completed review decision when response publication crashes and publishes its preview on restart", async () => {
  const s = await setup([review()]); const append = s.journal.append.bind(s.journal); let crashed = false;
  s.journal.append = async (event, revision) => { if (event.payload.type === "assistant.response" && !crashed) { crashed = true; throw Error("crash before response"); } return append(event, revision); };
  expect((await s.run()).status).toBe("blocked");
  expect((await s.journal.readHead(id))!.continuation!.active_decision).toMatchObject({ action_status: "completed" });
  expect((await s.run()).status).toBe("awaiting_review"); expect(s.turns).toHaveLength(1);
  expect((await s.journal.page(id)).items.at(-2)!.payload).toMatchObject({ type: "assistant.response", verified_previews: [creationFixture().artifacts[0]!.content] });
});
it("does not execute a command when new user instructions arrived during its model request", async () => {
  let s: Awaited<ReturnType<typeof setup>>;
  s = await setup([async () => { await s.runner.message({ task_session_id: id, event_id: "user_new", text: "Stop research; use the local script" }); return { schema_version: 2, type: "command", assistant_message: "Research", tool, input: { query: "film" } }; }, reply()]);
  await s.run(); expect(s.counts().reads).toBe(0);
  expect(s.turns[1]!.messages).toContainEqual({ role: "user", text: "Stop research; use the local script", previews: [] });
});
it("bounds each journal page during recovery instead of materializing potentially 64 MiB pages", async () => {
  const s = await setup([reply()]); let pages = 0;
  const runner = new runnerModule.CreationRunner({ ...s.dependencies, journal: {
    readHead: s.journal.readHead.bind(s.journal), append: s.journal.append.bind(s.journal),
    page: async (task, query) => { pages++; if ((query?.limit ?? 64) > 1) throw Error("reader exceeded one guarded event per page"); return s.journal.page(task, query); },
  } });
  expect((await runner.run({ task_session_id: id, continuation_id: "run_1", model_call_limit: 10, tool_call_limit: 10, signal: new AbortController().signal })).status).toBe("yielded");
  expect(pages).toBeGreaterThan(0);
});
it("revalidates live tool permission after the model proposed its command", async () => {
  const s = await setup([async () => { s.dependencies.authorization.resolve = async () => { throw Error("scope_denied"); }; return { schema_version: 2, type: "command", assistant_message: "Read", tool, input: { query: "film" } }; }]);
  expect((await s.run()).status).toBe("blocked"); expect(s.counts().reads).toBe(0);
  const events = (await s.journal.page(id)).items;
  expect(events.some(e => e.payload.type === "action.observation" && e.payload.status === "failed")).toBe(true);
});
it("rejects a generation beyond the durable call allowance before provider submission", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Generate", tool, input: { query: "film" } }, reply()]);
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "always", description: "Generate", idempotency: "keyed", sideEffect: "external-cost", inputSchema: z.object({ query: z.string() }), outputSchema: z.unknown(), execute: async () => {} }]);
  for (let index = 0; index < 4; index += 1) {
    await s.dependencies.operations.reserveModelCall({
      task_session_id: id,
      call_id: `prior_call_${index}`,
      kind: "auxiliary",
      request_digest: "b".repeat(64),
      model_digest: "a".repeat(64),
      estimated_cost: { kind: "known", microunits: 1 },
    });
  }
  expect(await s.run()).toMatchObject({status:"blocked",reason:"recovery_not_allowed"});expect(s.counts().submits).toBe(0);
  expect((await s.journal.page(id,{limit:100})).items).toContainEqual(expect.objectContaining({payload:expect.objectContaining({type:"action.observation",status:"failed",output:{reason:"BUDGET_EXCEEDED"}})}));
});
it("never invokes a model for a replayed request reservation", async () => {
  const s = await setup([reply()]); const append = s.journal.append.bind(s.journal);
  s.journal.append = async (event, revision) => { const result = await append(event, revision); return event.payload.type === "model.request" ? { ...result, appended: false } : result; };
  expect((await s.run()).status).toBe("unknown"); expect(s.turns).toHaveLength(0);
});
it("refuses mismatched verified preview identity before committing review", async () => {
  const s = await setup([review(), reply()]);
  s.dependencies.artifacts.verify = async (_task, ref) => ({ ...(ref as object), digest: "b".repeat(64) });
  await s.run(); expect((await s.sessions.get(id))!.session.phase).toBe("working");
  expect(s.turns[1]!.observations[0]!.output).toMatchObject({ reason: "preview_identity_mismatch" });
});
it("preserves unresolved durable local action when cancellation stops the continuation", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Save", tool, input: {} }]);
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "conditional", description: "Save", idempotency: "keyed", sideEffect: "local-write", inputSchema: z.object({}), outputSchema: z.object({}), execute: async () => { throw Error("lost receipt"); }, reconcile: async () => ({ status: "unknown", output: {} }) }]);
  expect((await s.run()).status).toBe("unknown");
  const signal = AbortSignal.abort();
  expect((await s.runner.run({ task_session_id: id, continuation_id: "run_1", model_call_limit: 10, tool_call_limit: 10, signal })).status).toBe("cancelled");
  expect((await s.journal.readHead(id))!.continuation!.active_action).toBeDefined();
});
it("validates repeated boundaries without repeatedly applying an input transform to the executed value", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Read", tool, input: { query: "film" } }, reply()]);
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "never", description: "Normalize once", idempotency: "safe", sideEffect: "local-read", inputSchema: z.object({ query: z.string().transform(value => `${value}!`) }), outputSchema: z.string(), execute: async input => (input as { query: string }).query }]);
  await s.run(); expect(s.turns[1]!.observations[0]!.output).toBe("film!");
});
it("researches, proposes a script, reviews the edited exact version and advances to storyboard in the same task", async () => {
  const stageReview = (stage: "brief" | "research" | "script", document_revision = 0): CreationDecisionV2 => ({ schema_version: 2, type: "submit_review", assistant_message: "Preview this stage", stage, document_revision, artifacts: [{ id: "image_a", revision: 0 }], summary: "Current version" });
  const document = creationFixture(); document.revision = 1; document.shots[2]!.caption = "Proposed script";
  const s = await setup([stageReview("brief"), { schema_version: 2, type: "command", assistant_message: "Research", tool, input: { query: "film" } }, stageReview("research"), { schema_version: 2, type: "revise_document", assistant_message: "Script proposal", document }, stageReview("script", 1), stageReview("script", 2), reply()], { schema_version: 1, mode: "interactive", auto_advance_through: "research" });
  expect((await s.run()).status).toBe("awaiting_review");
  let state = (await s.sessions.get(id))!;
  expect(state.session.pending_review).toMatchObject({ stage: "script", document_revision: 1 });
  await s.sessions.edit({ task_session_id: id, expected_revision: state.revision, operation_id: "script_user_edit", edit: { type: "set_caption", expected_revision: 1, shot_id: "shot_3", caption: "User's final script" } });
  await s.runner.message({ task_session_id: id, event_id: "script_feedback", text: "Use this exact final wording" });
  expect((await s.run("run_2")).status).toBe("awaiting_review");
  state = (await s.sessions.get(id))!;
  await expect(s.sessions.confirmReview({ task_session_id: id, expected_revision: state.revision, operation_id: "wrong_confirm", stage: "script", document_revision: 1 })).rejects.toMatchObject({ code: "REVIEW_CONFLICT" });
  await s.sessions.confirmReview({ task_session_id: id, expected_revision: state.revision, operation_id: "exact_confirm", stage: "script", document_revision: 2 });
  expect((await s.run("run_3")).status).toBe("yielded");
  expect(s.turns.at(-1)).toMatchObject({ current_stage: "storyboard", document: { revision: 2 }, review_state: { confirmations: [{ stage: "script", document_revision: 2 }] } });
  expect(s.counts()).toEqual({ reads: 1, submits: 0 });
}, 90_000);
function deferredBoundary() {
  let entered!: () => void;
  let release!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  return { reached, release, wait: async () => { entered(); await released; } };
}
async function hostControl(s: Awaited<ReturnType<typeof setup>>, type: "continuation.cancel" | "model.retry") {
  const head = (await s.journal.readHead(id))!;
  const state = (await s.sessions.get(id))!;
  const run = { continuation_id: head.continuation!.continuation_id };
  const payload = type === "continuation.cancel" ? { type, ...run, reason: "User stopped this work" } : { type, ...run, request_event_id: head.continuation!.active_request!.event_id, reason: "Explicit user retry" };
  await s.journal.append({ schema_version: 2, task_session_id: id, event_id: crypto.randomUUID(), sequence: head.event_count, timestamp: clock.now().toISOString(), document_revision: state.document.revision, stage: state.session.current_stage, payload }, head.revision);
}
it("rechecks same-revision user intent after deferred command authorization", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Read", tool, input: { query: "film" } }, reply()]);
  const gate = deferredBoundary(); const resolve = s.dependencies.authorization.resolve; let calls = 0;
  s.dependencies.authorization.resolve = async () => { if (++calls === 2) await gate.wait(); return resolve(); };
  const running = s.run(); await gate.reached;
  await s.runner.message({ task_session_id: id, event_id: "during_authorization", text: "Use only my supplied script; stop research" });
  gate.release(); await running;
  expect(s.counts().reads).toBe(0);
  expect((await s.journal.page(id)).items.some(e => e.payload.type === "model.decision" && e.payload.decision.type === "command")).toBe(true);
  expect(s.turns.at(-1)!.messages.some(message => message.text.includes("stop research"))).toBe(true);
});
it.each(["revise_document", "submit_review"] as const)("rechecks same-revision user intent after deferred %s previews", async type => {
  const document = creationFixture(); document.revision = 1; document.shots[2]!.caption = "Stale proposal";
  const decision: CreationDecisionV2 = type === "revise_document" ? { schema_version: 2, type, assistant_message: "Proposal", document } : review();
  const s = await setup([decision, reply()]); const gate = deferredBoundary(); let first = true;
  s.dependencies.artifacts.verify = async (_task, ref) => { if (first) { first = false; await gate.wait(); } return ref; };
  const running = s.run(); await gate.reached;
  await s.runner.message({ task_session_id: id, event_id: "during_preview", text: "Hold this version; I need to change the script" });
  gate.release(); await running;
  const state = (await s.sessions.get(id))!;
  expect(state.document.revision).toBe(0); expect(state.session.phase).toBe("working");
  expect(state.receipts).toEqual([]);
  expect((await s.journal.page(id)).items.some(e => e.payload.type === "model.decision" && e.payload.decision.type === type)).toBe(true);
});
it("records a real late success after cancellation without an illegal settlement or another dispatch",async()=>{
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Read",tool,input:{query:"film"}}]);
 const gate=deferredBoundary();let effects=0;
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"never",description:"Read",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({query:z.string()}),outputSchema:z.json(),execute:async()=>{effects++;await gate.wait();return {evidence:"Original completed read"};}}]);
 const runner=new runnerModule.CreationRunner({...s.dependencies,executionTimePolicy:{schema_version:1,max_active_ms:60000,max_dispatch_ms:10000}});
 const running=runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
 await gate.reached;await hostControl(s,"continuation.cancel");
 const before=(await s.journal.readHead(id))!.continuation!;
 gate.release();expect(await running).toMatchObject({status:"cancelled"});
 const events=(await s.journal.page(id)).items;
 expect(events.some(event=>event.payload.type==="action.reconciliation"&&event.payload.status==="succeeded")).toBe(true);
 expect((await s.journal.readHead(id))!.continuation).toEqual(before);
 expect(effects).toBe(1);expect(s.turns).toHaveLength(1);
});

it.each([false,true])("requires the original terminal lookup before treating a late cancelled failure as known (known=%s)",async known=>{
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Read",tool,input:{query:"film"}}]),gate=deferredBoundary();let effects=0,lookups=0;
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"never",description:"Read",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({query:z.string()}),outputSchema:z.json(),execute:async()=>{effects++;await gate.wait();throw Error("Original result was lost");}}]);
 const runner=new runnerModule.CreationRunner({...s.dependencies,executionTimePolicy:{schema_version:1,max_active_ms:60000,max_dispatch_ms:10000},lookupCancelledAction:async(action,decision)=>{lookups++;expect(action.payload.type).toBe("action.intent");expect(decision.payload.type).toBe("model.decision");return known?{status:"failed",output:{reason:"Original stored failure"}}:undefined;}});
 const running=runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
 await gate.reached;await hostControl(s,"continuation.cancel");const before=(await s.journal.readHead(id))!.continuation;
 gate.release();expect(await running).toMatchObject({status:"cancelled",reason:known?"cancelled":"reconciliation_pending"});
 const events=(await s.journal.page(id)).items;
 expect(events.filter(event=>event.payload.type==="action.reconciliation")).toHaveLength(known?1:0);
 expect((await s.journal.readHead(id))!.continuation).toEqual(before);
 expect(effects).toBe(1);expect(lookups).toBe(1);expect(s.turns).toHaveLength(1);
});

it("supplies the original cancelled action's reconciled result to the next authorized model context",async()=>{
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Read",tool,input:{query:"film"}},reply()]),gate=deferredBoundary();
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"never",description:"Read",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({query:z.string()}),outputSchema:z.json(),execute:async()=>{await gate.wait();throw Error("Original response lost");}}]);
 const runner=new runnerModule.CreationRunner({...s.dependencies,lookupCancelledAction:async()=>({status:"failed",output:{reason:"Original owner confirmed failure"}})});
 const running=runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
 await gate.reached;await hostControl(s,"continuation.cancel");gate.release();await running;
 await runner.message({task_session_id:id,event_id:"new_authorized_intent",text:"Continue using the original confirmed result"});
 const state=(await s.sessions.get(id))!,head=(await s.journal.readHead(id))!;
 await s.journal.append({schema_version:2,task_session_id:id,event_id:"new_authorized_run",sequence:head.event_count,timestamp:clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,payload:{type:"continuation.start",continuation_id:"run_2",model_call_limit:10,tool_call_limit:10}},head.revision);
 expect(await runner.run({task_session_id:id,continuation_id:"run_2",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).toMatchObject({status:"yielded"});
 expect(s.turns[1]!.observations).toContainEqual(expect.objectContaining({tool,status:"failed",output:{reason:"Original owner confirmed failure"}}));
 const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>{events.push(event);});const original=events.find(event=>event.payload.type==="action.reconciliation")!;
 const action=events.find(event=>event.payload.type==="action.intent")!;
 expect(s.turns[1]!.observations).toContainEqual(expect.objectContaining({source_event:{event_id:original.event_id,sequence:original.sequence,timestamp:original.timestamp,action_sequence:action.sequence}}));
 expect(original.sequence).toBeLessThan(s.turns[1]!.current_user_request!.sequence);
});

it("honors journal cancellation during deferred generation preparation before creating or submitting work", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Generate", tool, input: { query: "film" } }]);
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "always", description: "Generate", idempotency: "keyed", sideEffect: "external-cost", inputSchema: z.object({ query: z.string() }), outputSchema: z.unknown(), execute: async () => {} }]);
  const gate = deferredBoundary(); const prepare = s.dependencies.generation.prepare;
  s.dependencies.generation.prepare = async command => { await gate.wait(); return prepare(command); };
  const running = s.run(); await gate.reached; await hostControl(s, "continuation.cancel"); gate.release(); await running;
  expect(s.counts().submits).toBe(0); expect((await s.sessions.get(id))!.operations).toEqual([]);
  expect((await s.journal.page(id)).items.some(e => e.payload.type === "model.decision" && e.payload.decision.type === "command")).toBe(true);
});
function filteredResourceNotices(s: Awaited<ReturnType<typeof setup>>) {
  const cursors: number[] = [];
  s.dependencies.resources.resolve = async (_state?: unknown, afterCatalogRevision = 0) => {
    cursors.push(afterCatalogRevision);
    return { catalog: catalogFixture(1,afterCatalogRevision), applied_resources: [] };
  };
  return cursors;
}
it("replays filtered resource notices after a reservation invalidated before model invocation", async () => {
  const s = await setup([reply(), reply()]); const cursors = filteredResourceNotices(s);
  const append = s.journal.append.bind(s.journal); let invalidated = false;
  s.journal.append = async (event, revision) => {
    const result = await append(event, revision);
    if (event.payload.type === "model.request" && !invalidated) {
      invalidated = true;
      await s.runner.message({ task_session_id: id, event_id: "reservation_correction", text: "Retain the resource update and my correction" });
    }
    return result;
  };
  expect((await s.run()).status).toBe("yielded");
  expect(s.turns).toHaveLength(1); expect(cursors).toEqual([0, 0]);
  expect(s.turns[0]!.resource_catalog.items).toEqual(catalogFixture(1).items);
  expect((await s.run("run_2")).status).toBe("yielded");
  expect(cursors).toEqual([0, 0, 1]); expect(s.turns[1]!.resource_catalog.items).toEqual([]);
});
it("replays filtered resource notices on explicit retry after an unknown model reply", async () => {
  const s = await setup([async () => { throw Error("reply lost"); }, reply()]); const cursors = filteredResourceNotices(s);
  expect((await s.run()).status).toBe("unknown"); await hostControl(s, "model.retry");
  expect((await s.run()).status).toBe("yielded"); expect(cursors).toEqual([0, 0]);
  expect(s.turns[1]!.resource_catalog.items).toEqual(catalogFixture(1).items);
});
it.each(["correction", "cancel"] as const)("rechecks %s after the operation owner's deferred authorization and leaves no live reservation", async control => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Generate", tool, input: { query: "film" } }, reply()]);
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "always", description: "Generate", idempotency: "keyed", sideEffect: "external-cost", inputSchema: z.object({ query: z.string() }), outputSchema: z.unknown(), execute: async () => {} }]);
  const gate = deferredBoundary(); let authorizationCalls = 0; let submissions = 0;
  s.dependencies.operations = new CreationOperationService({ store: s.store, clock,
    authorization: { resolve: async () => {
      if (++authorizationCalls === 2) await gate.wait();
      return { scope: "global", capabilities: ["image"], input_revision: 0, approved_plan_revision: null, max_calls: 4, max_cost_microunits: 100 };
    } },
    port: { id: "kernel", supports_idempotency_lookup: true, submit: async () => { submissions++; return { status: "running", provider_receipt: "should_not_start" }; }, lookup: async () => ({ status: "unknown" }) },
  });
  const running = s.run(); await gate.reached;
  if (control === "cancel") await hostControl(s, "continuation.cancel");
  else await s.runner.message({ task_session_id: id, event_id: "during_owner_authorization", text: "Do not generate this version" });
  gate.release(); await running;
  const operations = (await s.sessions.get(id))!.operations;
  expect(operations).toEqual([]);
  expect(submissions).toBe(0);
});
it("reconciles an already submitted keyed local write despite a newer trusted correction", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Save", tool, input: {} }, reply()]);
  let writes = 0; let lookups = 0; let receiptReady = false;
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "conditional", description: "Save", idempotency: "keyed", sideEffect: "local-write", inputSchema: z.object({}), outputSchema: z.object({ revision: z.number() }),
    execute: async () => { writes++; throw Error("lost receipt"); }, lookup: async () => { lookups++; return receiptReady ? { status: "succeeded", output: { revision: 1 } } : undefined; },
    reconcile: async () => { throw Error("Original read-only receipt must satisfy recovery"); },
  }]);
  expect((await s.run()).status).toBe("unknown");
  receiptReady = true;
  await s.runner.message({ task_session_id: id, event_id: "after_submitted_write", text: "Use another resource for future work" });
  expect((await s.run()).status).toBe("yielded");
  expect(writes).toBe(1); expect(lookups).toBe(2);
  expect(s.turns[1]!.observations[0]).toMatchObject({ status: "succeeded", output: { revision: 1 } });
});
it("keeps a competing already-dispatched operation pending when this runner's admission is rejected", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Generate", tool, input: { query: "film" } }, reply()]);
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "always", description: "Generate", idempotency: "keyed", sideEffect: "external-cost", inputSchema: z.object({ query: z.string() }), outputSchema: z.unknown(), execute: async () => {} }]);
  const gate = deferredBoundary(); let dispatchHeld = false; let submissions = 0;
  s.dependencies.operations = new CreationOperationService({ store: s.store, clock,
    authorization: { resolve: async () => { if (!dispatchHeld&&(await s.sessions.get(id))!.operations.some(operation=>operation.status==="prepared")){dispatchHeld=true;await gate.wait();} return { scope: "global", capabilities: ["image"], input_revision: 0, approved_plan_revision: null, max_calls: 4, max_cost_microunits: 100 }; } },
    port: { id: "kernel", supports_idempotency_lookup: true, submit: async () => { submissions++; return { status: "running", provider_receipt: "accepted_dispatch" }; }, lookup: async () => ({ status: "running", provider_receipt: "accepted_dispatch" }) },
  });
  const running = s.run(); await Promise.race([gate.reached,running.then(result=>{throw Error(`Runner ended before the prepared dispatch: ${JSON.stringify(result)}`);})]);
  const prepared = (await s.sessions.get(id))!;
  await s.dependencies.operations.execute({ task_session_id: id, operation_id: prepared.operations[0]!.id, expected_revision: prepared.revision });
  await s.runner.message({ task_session_id: id, event_id: "after_competing_dispatch", text: "Change only future work" });
  gate.release();
  expect((await running).status).toBe("unknown");
  expect((await s.journal.readHead(id))!.continuation!.active_action).toBeDefined();
  expect((await s.sessions.get(id))!.operations[0]!.status).toBe("running"); expect(submissions).toBe(1);
});
it("finishes a recovered prepared action as failed when owner admission cancels its known unsubmitted reservation", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Generate", tool, input: { query: "film" } }]);
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "always", description: "Generate", idempotency: "keyed", sideEffect: "external-cost", inputSchema: z.object({ query: z.string() }), outputSchema: z.unknown(), execute: async () => {} }]);
  const execute = s.dependencies.operations.execute.bind(s.dependencies.operations); let interrupted = false;
  s.dependencies.operations.execute = async (command, admission) => { if (!interrupted) { interrupted = true; throw Error("restart after prepare"); } return execute(command, admission); };
  expect((await s.run()).status).toBe("unknown");
  expect((await s.sessions.get(id))!.operations[0]!.status).toBe("prepared");
  s.dependencies.authorization.resolve = async () => { throw Error("scope_denied"); };
  await s.run();
  expect((await s.sessions.get(id))!.operations[0]!.status).toBe("cancelled"); expect(s.counts().submits).toBe(0);
  expect((await s.journal.readHead(id))!.continuation!.active_action).toBeUndefined();
  const observations = (await s.journal.page(id)).items.filter(e => e.payload.type === "action.observation");
  expect(observations.at(-1)!.payload).toMatchObject({ status: "failed", output: { reason: "scope_denied" } });
});

it.each(["absent", "missing"] as const)("does not run a potentially writing fallback after a trusted correction when readonly lookup is %s", async variant => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Save", tool, input: {} }, reply()]);
  let writes = 0; let reconciles = 0;
  s.dependencies.registry = new AgentCommandRegistry([{ ...tool, approval: "conditional", description: "Save", idempotency: "keyed", sideEffect: "local-write", inputSchema: z.object({}), outputSchema: z.object({ revision: z.number() }),
    execute: async () => { writes++; throw Error("uncertain original dispatch"); },
    ...(variant === "missing" ? { lookup: async () => undefined } : {}),
    reconcile: async () => { reconciles++; return { status: "succeeded", output: { revision: 1 } }; },
  }]);
  expect((await s.run()).status).toBe("unknown");
  await s.runner.message({ task_session_id: id, event_id: "after_unknown_write", text: "Do not write this resource" });
  expect((await s.run()).status).toBe("yielded");
  expect(writes).toBe(1); expect(reconciles).toBe(0);
  expect(s.turns[1]!.observations[0]).toMatchObject({ status: "failed", output: { reason: "stale_candidate" } });
});


it("acknowledges only scanned catalog pages and delivers changed inventory at the same commit revision", async () => {
  const s = await setup([reply(),reply(),reply()]);
  const cursors: number[] = [];
  s.dependencies.resources.resolve = async (_state,after = 0) => {
    cursors.push(after);
    return {catalog:catalogFixture(after === 0 ? 1 : 3,after,3,cursors.length === 3 ? "c".repeat(64) : "a".repeat(64)),applied_resources:[]};
  };
  for (const continuation of ["page-1","page-2","inventory-only"]) expect((await s.run(continuation)).status).toBe("yielded");
  expect(cursors).toEqual([0,1,3]);
  expect(s.turns[0]!.resource_catalog).toMatchObject({through_revision:1,catalog_revision:3,next_cursor:{after_revision:1}});
  expect(s.turns[2]!.resource_catalog).toMatchObject({through_revision:3,catalog_revision:3,system_inventory_digest:"c".repeat(64),items:[]});
  const requests = (await s.journal.page(id)).items.filter(event=>event.payload.type === "model.request");
  expect(requests.map(event=>event.payload.type === "model.request" ? event.payload.resource_catalog : undefined)).toEqual(s.turns.map(turn=>turn.resource_catalog));
});
it("rejects a catalog from a different task scope before recording a model request", async () => {
  const s = await setup([reply()]);
  s.dependencies.resources.resolve = async () => ({catalog:{...catalogFixture(),scope:{kind:"project",project_id:`project_${"b".repeat(26)}`}},applied_resources:[]});
  expect((await s.run()).status).toBe("blocked");
  expect(s.turns).toHaveLength(0);
  expect((await s.journal.page(id)).items.some(event=>event.payload.type === "model.request")).toBe(false);
});

it("settles the original completed pipeline cursor without another call before a new user continuation",async()=>{
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Generate",tool,input:{query:"film"}},reply()]);
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"always",description:"Original pipeline",idempotency:"keyed",sideEffect:"external-cost",inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>{throw Error("must not redispatch");}}]);
 expect((await s.run()).status).toBe("running");
 const state=(await s.sessions.get(id))!,previous=state.revision;state.operations[0]!.status="succeeded";state.operations[0]!.outcome={status:"succeeded",artifacts:[]};state.session.current_stage="final";state.session.phase="completed";state.revision++;await s.store.save(state,previous);
 const restarted=new runnerModule.CreationRunner({...s.dependencies,journal:new FileCreationJournalStore(s.root)});
 const resume=()=>restarted.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
 expect((await resume()).status).toBe("completed");
 expect((await resume()).status).toBe("completed");expect(s.turns).toHaveLength(1);expect(s.counts().submits).toBe(1);
 const head=(await s.journal.readHead(id))!;expect(head.continuation).toMatchObject({status:"finished",model_calls:1,tool_calls:1});expect(head.continuation!.active_action).toBeUndefined();
 const events=(await s.journal.page(id)).items;expect(events.at(-1)!.payload).toMatchObject({type:"continuation.finish"});expect(events.some(event=>event.payload.type==="action.observation"&&event.payload.status==="succeeded")).toBe(true);
 const current=(await s.sessions.get(id))!;current.session.phase="working";current.revision++;await s.store.save(current,current.revision-1);await s.runner.message({task_session_id:id,event_id:"new_actual_user",text:"Now inspect the completed work"});
 expect((await s.run("run_2")).status).toBe("yielded");expect(s.turns).toHaveLength(2);expect((await s.journal.readHead(id))!.continuation).toMatchObject({continuation_id:"run_2",model_calls:1,tool_calls:0});expect(s.counts().submits).toBe(1);
});

it("continues a completed producer into its native continuity check without a submit-review proposal",async()=>{
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Generate",tool,input:{query:"film"}},reply()]);
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"always",description:"Original pipeline",idempotency:"keyed",sideEffect:"external-cost",inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>{throw Error("must not redispatch");}}]);
 expect((await s.run()).status).toBe("running");
 const state=(await s.sessions.get(id))!,previous=state.revision;state.operations[0]!.status="succeeded";state.operations[0]!.outcome={status:"succeeded",artifacts:[]};state.session.current_stage="final";state.session.phase="working";state.revision++;await s.store.save(state,previous);
 const followup={status:"required",required_action:{tool:{id:"creation.asset.analyze",version:"1.0.0"},input:{schema_version:2,mode:"video"}}},settled=vi.fn(async()=>followup);
 const restarted=new runnerModule.CreationRunner({...s.dependencies,generation:{...s.dependencies.generation,settled}});
 expect(await restarted.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).toMatchObject({status:"yielded",reason:"reply"});
 expect(settled).toHaveBeenCalledOnce();expect(s.counts().submits).toBe(1);
 expect(s.turns[1]!.observations).toContainEqual(expect.objectContaining({status:"succeeded",output:{status:"succeeded",artifacts:[],continuity_assessment:followup}}));
 expect((await s.sessions.get(id))!.operations[0]!.status).toBe("succeeded");
});

it("consumes genuine feedback before settling the original completed action without another submission", async () => {
  const s = await setup([{schema_version:2,type:"command",assistant_message:"Generate",tool,input:{query:"film"}}, reply()]);
  s.dependencies.registry = new AgentCommandRegistry([{...tool,approval:"always",description:"Original pipeline",idempotency:"keyed",sideEffect:"external-cost",inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>{throw Error("must not redispatch");}}]);
  expect((await s.run()).status).toBe("running");
  const pending = (await s.journal.readHead(id))!.continuation!;
  await s.runner.message({task_session_id:id,event_id:"feedback_after_dispatch",text:"Explain this result; do not generate again."});
  const state = (await s.sessions.get(id))!, previous = state.revision;
  state.operations[0]!.status = "succeeded"; state.operations[0]!.outcome = {status:"succeeded",artifacts:[]};
  state.session.current_stage = "final"; state.session.phase = "completed"; state.revision++;
  await s.store.save(state, previous);
  const restarted = new runnerModule.CreationRunner({...s.dependencies,journal:new FileCreationJournalStore(s.root)});
  const resume = () => restarted.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
  expect(await resume()).toMatchObject({status:"yielded",reason:"reply"});
  const maintained = (await s.journal.readHead(id))!.continuation!;
  expect(maintained.active_action).toEqual(pending.active_action);
  expect(maintained.consumed_conversations).toContain("feedback_after_dispatch");
  expect(maintained.model_calls).toBe(2); expect(maintained.tool_calls).toBe(1);
  expect(s.turns.at(-1)!.phase).toBe("completed");
  expect(s.turns.at(-1)!.messages).toContainEqual(expect.objectContaining({role:"user",text:"Explain this result; do not generate again."}));
  expect((await resume()).status).toBe("completed");
  const settled = (await s.journal.readHead(id))!;
  expect(settled.continuation).toMatchObject({status:"finished",model_calls:2,tool_calls:1});
  expect(settled.continuation!.active_action).toBeUndefined();
  expect((await resume()).status).toBe("completed");
  expect(await s.journal.readHead(id)).toEqual(settled);
  expect(s.turns).toHaveLength(2); expect(s.counts().submits).toBe(1);
  const events = (await s.journal.page(id)).items;
  expect(events.filter(event=>event.payload.type==="conversation.start")).toHaveLength(1);
  expect(events.filter(event=>event.payload.type==="action.observation"&&event.payload.status==="succeeded")).toHaveLength(1);
});

it("preserves feedback arriving during the original model request before its decision", async () => {
  const gate = deferredBoundary();
  const s = await setup([async()=>{await gate.wait(); return reply();}, reply()]);
  const original = s.run(); await gate.reached;
  await s.runner.message({task_session_id:id,event_id:"during_original_request",text:"Explain the completed work without new media."});
  gate.release(); expect((await original).status).toBe("yielded");
  const events = (await s.journal.page(id)).items;
  const request = events.find(event=>event.payload.type==="model.request")!;
  const feedback = events.find(event=>event.event_id==="during_original_request")!;
  const decision = events.find(event=>event.payload.type==="model.decision")!;
  expect(request.sequence).toBeLessThan(feedback.sequence);
  expect(feedback.sequence).toBeLessThan(decision.sequence);
  const state = (await s.sessions.get(id))!, previous = state.revision;
  state.session.current_stage = "final"; state.session.phase = "completed"; state.revision++;
  await s.store.save(state, previous);
  const restarted = new runnerModule.CreationRunner({...s.dependencies,journal:new FileCreationJournalStore(s.root)});
  const resume = () => restarted.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
  expect(await resume()).toMatchObject({status:"yielded",reason:"reply"});
  const head = (await s.journal.readHead(id))!;
  expect(head.continuation!.consumed_conversations).toContain(feedback.event_id);
  expect((await resume()).status).toBe("completed");
  expect(await s.journal.readHead(id)).toEqual(head);
  expect(s.turns).toHaveLength(2); expect(s.turns.at(-1)!.phase).toBe("completed");
  expect(s.counts().submits).toBe(0);
});

it("answers maintenance at an unchanged pending review through the original cumulative continuation", async () => {
  const s = await setup([review(), { schema_version: 2, type: "command", assistant_message: "Read current resource", tool, input: { query: "full resource" } }, reply()]);
  expect((await s.run()).status).toBe("awaiting_review");
  const before = (await s.sessions.get(id))!, counters = (await s.journal.readHead(id))!.continuation!;
  await s.runner.message({ task_session_id: id, event_id: "maintenance_1", text: "Read the current resource; keep this pending script unchanged." });
  await s.run("run_1");
  expect(s.turns).toHaveLength(3);
  expect(s.turns[2]!.observations).toContainEqual(expect.objectContaining({status:"succeeded",output:{evidence:"Verified source: https://example.org/source"}}));
  const after=(await s.sessions.get(id))!;
  const {revision:_afterRevision,tool_calls:_tools,parent_allowance:_allowance,...afterWork}=after;
  const {revision:_beforeRevision,tool_calls:_priorTools,parent_allowance:_priorAllowance,...beforeWork}=before;
  expect(afterWork).toEqual(beforeWork);expect(after.revision).toBe(before.revision+1);expect(after.tool_calls).toHaveLength(1);
  expect(s.counts()).toEqual({ reads: 1, submits: 0 });
  expect((await s.journal.readHead(id))!.continuation).toMatchObject({ continuation_id: counters.continuation_id, model_calls: counters.model_calls + 2, tool_calls: counters.tool_calls + 1 });
  expect((await s.journal.page(id)).items.at(-1)!.payload).toMatchObject({type:"conversation.finish"});
});

it("commits an actual requested script revision before replacing its pending review", async () => {
 const next=creationFixture();next.revision=1;next.shots[0]!.caption="A concrete user correction";
 const s=await setup([review(),{schema_version:2,type:"revise_document",assistant_message:"Updated requested script",document:next},review(1)]);
 await s.run();const before=(await s.sessions.get(id))!;
 await s.runner.message({task_session_id:id,event_id:"script_revision",text:"Change the first caption to a concrete user correction."});
 expect((await s.sessions.get(id))!.session.pending_review).toEqual(before.session.pending_review);
 expect(await s.run("run_1")).toMatchObject({status:"awaiting_review"});
 const after=(await s.sessions.get(id))!;
 expect(requireVideoCreationDocument(after.document).shots[0]!.caption).toBe("A concrete user correction");
 expect(after.document.revision).toBe(1);expect(after.session.pending_review?.document_revision).toBe(1);
 expect(after.session.confirmations).toEqual([]);expect(s.counts().submits).toBe(0);
 expect((await s.journal.readHead(id))!.continuation!.model_calls).toBe(3);
});

it("commits an authorized conversation revision at a quiescent working continuation without renewing its allowance", async () => {
 const document=creationFixture();document.revision=1;document.shots[0]!.caption="Prepare the required asset views before production";
 const s=await setup([reply(),{schema_version:2,type:"revise_document",assistant_message:"Recorded the asset preparation requirement",document},reply()]);
 const decide=s.dependencies.decisions.decide;
 s.dependencies.decisions.decide=async turn=>{
  const c=(await s.journal.readHead(id))!.continuation!,request=c.conversation?.active_request??c.active_request!;
  await s.dependencies.operations.reserveModelCall({task_session_id:id,call_id:`model_${request.event_id}`,kind:"main",request_digest:createHash("sha256").update(canonicalCreationValue(turn)).digest("hex"),model_digest:"a".repeat(64),estimated_cost:{kind:"known",microunits:1}});
  return decide(turn);
 };
 expect(await s.run()).toMatchObject({status:"yielded",reason:"reply"});
 const original=(await s.journal.readHead(id))!.continuation!;
 const grant={event_id:"working_asset_request",type:"user.message" as const,text:"Save assets from the current work without generation"};
 await s.runner.message({task_session_id:id,event_id:grant.event_id,text:grant.text});
 expect(await s.runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:999,tool_call_limit:999,signal:new AbortController().signal,context_retry:grant})).toMatchObject({status:"yielded",reason:"reply"});
 const state=(await s.sessions.get(id))!,c=(await s.journal.readHead(id))!.continuation!;
 expect(state.document).toEqual(document);expect(state.receipts).toHaveLength(1);expect(state.model_calls).toHaveLength(3);
 expect(state.session.phase).toBe("working");expect(state.session.pending_review).toBeUndefined();expect(state.session.confirmations).toEqual([]);
 expect(c).toMatchObject({continuation_id:original.continuation_id,model_call_limit:original.model_call_limit,tool_call_limit:original.tool_call_limit,model_calls:3,tool_calls:1});
 expect(c.conversation).toBeUndefined();expect(c.consumed_conversations).toContain(grant.event_id);
 expect(s.turns[2]!.document).toEqual(document);expect(s.counts()).toEqual({reads:0,submits:0});
 const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>{events.push(event);});
 expect(events.find(event=>event.payload.type==="conversation.start")?.payload).toMatchObject({binding:{phase:"working",model_call_count:1}});
 const finish=events.find(event=>event.payload.type==="conversation.finish")!;
 expect(finish.payload).toMatchObject({reason:"document_revised"});
 expect(finish.payload).not.toHaveProperty("resume_work");
 const head=events.slice(0,finish.sequence+1).reduce<CreationJournalHeadV2|undefined>(reduceCreationJournal,undefined)!;
 expect(creationActivityTurn(head,finish)).toMatchObject({status:"yielded",revision:finish.sequence+1});
});

it.each(["receipt","observation","response","finish","resume"] as const)("recovers its own committed working conversation revision after interruption before %s",async boundary=>{
 const document=creationFixture();document.revision=1;document.shots[0]!.caption="Committed asset preparation requirement";
 const s=await setup([reply(),{schema_version:2,type:"revise_document",assistant_message:"Revised",document},reply()]);
 await s.run();const grant={event_id:"working_revision",type:"user.message" as const,text:"Save assets from the current work without generation"};
 await s.runner.message({task_session_id:id,event_id:grant.event_id,text:grant.text});
 const append=s.journal.append.bind(s.journal);let interrupted=false;
 const target=boundary==="receipt"?"application.receipt":boundary==="observation"?"action.observation":boundary==="response"?"assistant.response":boundary==="finish"?"conversation.finish":"continuation.resume";
 const spy=vi.spyOn(s.journal,"append").mockImplementation(async(event,revision)=>{
  if(!interrupted&&event.payload.type===target){interrupted=true;throw Error("interrupted_working_revision");}
  return append(event,revision);
 });
 expect(await s.runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal,context_retry:grant})).toMatchObject({reason:"interrupted_working_revision"});spy.mockRestore();
 const committed=(await s.sessions.get(id))!;expect(committed.document).toEqual(document);
 const restarted=new runnerModule.CreationRunner({...s.dependencies,journal:new FileCreationJournalStore(s.root)});
 const resume=()=>restarted.run({task_session_id:id,continuation_id:"run_1",model_call_limit:999,tool_call_limit:999,signal:new AbortController().signal});
 expect(await resume()).toMatchObject({status:"yielded",reason:"reply"});
 expect((await s.sessions.get(id))!.document).toEqual(document);expect((await s.sessions.get(id))!.receipts).toEqual(committed.receipts);
 const c=(await s.journal.readHead(id))!.continuation!;expect(c.conversation).toBeUndefined();expect(c.model_calls).toBe(3);expect(c.tool_calls).toBe(1);
 const head=await s.journal.readHead(id);expect(await resume()).toMatchObject({reason:"continuation_finished"});expect(await s.journal.readHead(id)).toEqual(head);
 expect(s.counts()).toEqual({reads:0,submits:0});
});

it("rejects a working conversation revision while the original media action remains unknown",async()=>{
 const document=creationFixture();document.revision=1;document.shots[0]!.caption="Must not replace an active producer's work";
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Generate",tool,input:{query:"film"}},{schema_version:2,type:"revise_document",assistant_message:"Revised",document},reply()]);
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"always",description:"Original producer",idempotency:"keyed",sideEffect:"external-cost",inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>{throw Error("must not redispatch");}}]);
 expect(await s.run()).toMatchObject({status:"running",reason:"operation_pending"});const before=(await s.sessions.get(id))!,original=(await s.journal.readHead(id))!.continuation!;
 const grant={event_id:"working_unknown_revision",type:"user.message" as const,text:"Save assets from the current work without generation"};
 await s.runner.message({task_session_id:id,event_id:grant.event_id,text:grant.text});
 await s.runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal,context_retry:grant});
 expect((await s.sessions.get(id))!.document).toEqual(before.document);expect((await s.sessions.get(id))!.receipts).toEqual(before.receipts);
 const c=(await s.journal.readHead(id))!.continuation!;expect(c.active_action).toEqual(original.active_action);expect(c.active_decision).toEqual(original.active_decision);
 expect(s.turns.at(-1)!.observations).toContainEqual(expect.objectContaining({status:"failed",output:{reason:"stale_candidate"}}));
 expect(s.counts().submits).toBe(1);
});

it.each(["message","work","scope","review","policy","model","cancel"] as const)("rechecks %s authority before committing a deferred working conversation revision",async change=>{
 const document=creationFixture();document.revision=1;document.shots[0]!.caption="The stale conversation proposal";
 const s=await setup([reply(),{schema_version:2,type:"revise_document",assistant_message:"Revised",document},reply()]),gate=deferredBoundary();
 const dependencies={...s.dependencies,resources:{...s.dependencies.resources,validateDocument:async()=>{await gate.wait();}}};
 const runner=new runnerModule.CreationRunner(dependencies),run=(context_retry?:{event_id:string;type:"user.message";text:string})=>runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal,...(context_retry?{context_retry}:{})});
 await run();const before=(await s.sessions.get(id))!,grant={event_id:"deferred_working_revision",type:"user.message" as const,text:"Save assets from the current work without generation"};
 await runner.message({task_session_id:id,event_id:grant.event_id,text:grant.text});
 const running=run(grant);await gate.reached;let restoreScope:(()=>void)|undefined;
 if(change==="message")await runner.message({task_session_id:id,event_id:"newer_working_intent",text:"Keep the original draft unchanged"});
 else if(change==="model")dependencies.conversationModelDigest="b".repeat(64);
 else if(change==="cancel")await hostControl(s,"continuation.cancel");
 else if(change==="work")await s.sessions.edit({task_session_id:id,operation_id:"current_user_edit",expected_revision:before.revision,edit:{type:"set_caption",expected_revision:before.document.revision,shot_id:"shot_3",caption:"The current user version"}});
 else if(change==="review")await s.sessions.submitReview({task_session_id:id,operation_id:"current_user_review",expected_revision:before.revision,stage:"brief",document_revision:before.document.revision,artifacts:[{id:"image_a",revision:0}],summary:"Current exact review"});
 else if(change==="policy")await s.sessions.setPolicy({task_session_id:id,operation_id:"current_user_policy",expected_revision:before.revision,execution_policy:{schema_version:1,mode:"plan_review",approved_plan_revision:null}});
 else{
  const get=s.sessions.get.bind(s.sessions),spy=vi.spyOn(s.sessions,"get").mockImplementation(async taskId=>{
   const state=await get(taskId);return state?{...state,session:{...state.session,scope:"project",project_id:`project_${"b".repeat(26)}`}}:state;
  });restoreScope=()=>spy.mockRestore();
 }
 const current=(await s.sessions.get(id))!;gate.release();await running;restoreScope?.();
 const after=(await s.sessions.get(id))!;expect(after.document).toEqual(current.document);expect(after.receipts).toEqual(current.receipts);
 const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>{events.push(event);});
 expect(events.filter(event=>event.payload.type==="action.observation").at(-1)?.payload).toMatchObject({status:"failed",output:{reason:"stale_candidate"}});
 expect(s.counts()).toEqual({reads:0,submits:0});
});

it("answers a completed-work follow-up without reopening work or dispatching media", async () => {
 const s=await setup([reply(),reply()]);await s.run();
 const previous=(await s.sessions.get(id))!,completed={...previous,revision:previous.revision+1,session:{...previous.session,current_stage:"final" as const,phase:"completed" as const}};
 await s.store.save(completed,previous.revision);
 await s.runner.message({task_session_id:id,event_id:"completed_question",text:"Explain the result without creating another video."});
 expect(await s.run("run_1")).toMatchObject({status:"yielded",reason:"reply"});
 expect(s.turns).toHaveLength(2);expect(s.turns.at(-1)!.phase).toBe("completed");
 expect(await s.sessions.get(id)).toEqual(completed);expect(s.counts().submits).toBe(0);
 expect((await s.journal.readHead(id))!.continuation!.model_calls).toBe(2);
});

it("recovers a waiting maintenance receipt by original lookup only after restart and changed user intent", async () => {
 const s=await setup([review(),{schema_version:2,type:"command",assistant_message:"Save resource",tool,input:{query:"saved preference"}},reply()]);
 await s.run();let writes=0,lookups=0,receiptReady=false;
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"conditional",description:"Save resource",idempotency:"keyed",sideEffect:"local-write",inputSchema:z.object({query:z.string()}),outputSchema:z.object({revision:z.number()}),execute:async()=>{writes++;throw Error("committed response lost");},lookup:async()=>{lookups++;return receiptReady?{status:"succeeded",output:{revision:1}}:undefined;},reconcile:async()=>{throw Error("must not redispatch or reconcile unknown");}}]);
 await s.runner.message({task_session_id:id,event_id:"save_preference",text:"Save the reusable caption preference."});
 expect((await s.run("run_1")).status).toBe("unknown");
 receiptReady=true;
 const pending=(await s.journal.readHead(id))!.continuation!;
 await s.runner.message({task_session_id:id,event_id:"later_intent",text:"Leave the pending video unchanged."});
 const resumed=new runnerModule.CreationRunner({...s.dependencies,journal:new FileCreationJournalStore(s.root)});
 expect(await resumed.run({task_session_id:id,continuation_id:"run_1",model_call_limit:999,tool_call_limit:999,signal:new AbortController().signal})).toMatchObject({status:"yielded",reason:"reply"});
 expect(writes).toBe(1);expect(lookups).toBe(2);
 expect((await s.journal.readHead(id))!.continuation).toMatchObject({model_call_limit:pending.model_call_limit,tool_call_limit:pending.tool_call_limit,tool_calls:pending.tool_calls});
 expect(s.turns.at(-1)!.observations).toContainEqual(expect.objectContaining({status:"succeeded",output:{revision:1}}));
});

it("keeps exact confirmation blocked while a maintenance command has an unknown original receipt",async()=>{
 const s=await setup([review(),{schema_version:2,type:"command",assistant_message:"Save",tool,input:{query:"preference"}}]);await s.run();
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"conditional",description:"Save",idempotency:"keyed",sideEffect:"local-write",inputSchema:z.object({query:z.string()}),outputSchema:z.object({}),execute:async()=>{throw Error("lost reply");},lookup:async()=>undefined,reconcile:async()=>({status:"unknown",output:null})}]);
 await s.runner.message({task_session_id:id,event_id:"maintenance_unknown",text:"Save my preference."});expect((await s.run("run_1")).status).toBe("unknown");
 const {CreationController}=await import("../src/creation-controller.js");
 const controller=new CreationController({sessions:s.sessions,journal:s.journal,clock,admissions:{get:async()=>undefined,save:async()=>{throw Error("unused");}},kernel:{id:"unused",submit:async()=>{throw Error("unused");},lookup:async()=>{throw Error("unused");}}});
 const before=(await s.sessions.get(id))!,pendingReview=before.session.pending_review!;
 await expect(controller.confirm({task_session_id:id,operation_id:"confirm_unknown",expected_revision:before.revision,review_id:pendingReview.id,document_revision:pendingReview.document_revision,stage:pendingReview.stage})).rejects.toThrow("review_conflict");
 expect(await s.sessions.get(id)).toEqual(before);
});

it("cancels future maintenance while retaining and looking up its original unknown receipt",async()=>{
 const s=await setup([review(),{schema_version:2,type:"command",assistant_message:"Save",tool,input:{query:"preference"}},reply()]);await s.run();let writes=0,lookups=0,receiptReady=false;
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"conditional",description:"Save",idempotency:"keyed",sideEffect:"local-write",inputSchema:z.object({query:z.string()}),outputSchema:z.object({revision:z.number()}),execute:async()=>{writes++;throw Error("lost reply");},lookup:async()=>{lookups++;return receiptReady?{status:"succeeded",output:{revision:1}}:undefined;},reconcile:async()=>{throw Error("No replay");}}]);
 await s.runner.message({task_session_id:id,event_id:"maintenance_to_cancel",text:"Save preference"});expect((await s.run("run_1")).status).toBe("unknown");
 const original=(await s.journal.readHead(id))!.continuation!.conversation!.active_action;
 const {CreationController}=await import("../src/creation-controller.js");
 const controller=new CreationController({sessions:s.sessions,journal:s.journal,clock,admissions:{get:async()=>undefined,save:async()=>{throw Error("unused");}},kernel:{id:"unused",submit:async()=>{throw Error("unused");},lookup:async()=>{throw Error("unused");}}});
 receiptReady=true;
 await controller.cancel({task_session_id:id,operation_id:"cancel_maintenance"});
 expect((await s.journal.readHead(id))!.continuation).toMatchObject({status:"cancelled",conversation:{active_action:original}});
 expect(await s.run("run_1")).toMatchObject({status:"cancelled"});expect(writes).toBe(1);expect(lookups).toBe(2);expect(s.turns).toHaveLength(2);
 expect((await s.journal.readHead(id))!.continuation!.conversation!.active_action).toBeUndefined();
});

it("charges actual active time across idle review turns and retains an unknown model reservation on restart",async()=>{
 let ticks=0;
 const s=await setup([async()=>{ticks+=20000;return review();},async()=>{ticks+=20000;return reply();},async()=>{ticks+=7000;throw Error("original model reply lost");}]);
 const dependencies={...s.dependencies,executionTimePolicy:{schema_version:1 as const,max_active_ms:100000,max_dispatch_ms:60000},activeTimeClock:{now:()=>ticks}};
 const run=()=>new runnerModule.CreationRunner(dependencies).run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
 expect((await run()).status).toBe("awaiting_review");
 expect((await s.journal.readHead(id))!.continuation!.execution_time!.charged_ms).toBe(20000);
 ticks+=900000;await s.runner.message({task_session_id:id,event_id:"idle_question",text:"Explain current script"});
 expect((await run()).status).toBe("yielded");expect(s.turns.at(-1)!.remaining_active_ms).toBe(80000);
 expect((await s.journal.readHead(id))!.continuation!.execution_time!.charged_ms).toBe(40000);
 await s.runner.message({task_session_id:id,event_id:"unknown_question",text:"Explain the resource"});
 expect((await run()).status).toBe("unknown");const head=(await s.journal.readHead(id))!;
 expect(head.continuation!.execution_time!.charged_ms).toBe(100000);expect(head.continuation!.model_calls).toBe(3);
 expect((await run()).status).toBe("unknown");expect(s.turns).toHaveLength(3);expect(await s.journal.readHead(id)).toEqual(head);
});

it("resumes the original cumulative continuation only for new user intent or confirmed stage progress",async()=>{
 const s=await setup([reply(),review(),reply()]);
 expect((await s.run()).reason).toBe("reply");
 expect((await s.run()).reason).toBe("continuation_finished");expect(s.turns).toHaveLength(1);
 await s.runner.message({task_session_id:id,event_id:"followup_original",text:"Please submit this version for review"});
 expect((await s.run()).status).toBe("awaiting_review");
 const current=(await s.sessions.get(id))!;
 await s.sessions.confirmReview({task_session_id:id,operation_id:"exact_confirm_original",expected_revision:current.revision,stage:"brief",document_revision:current.document.revision});
 expect((await s.run()).reason).toBe("reply");
 expect((await s.journal.readHead(id))!.continuation).toMatchObject({continuation_id:"run_1",model_calls:3,tool_calls:1});
 expect(s.turns[2]!.current_stage).toBe("research");
});


async function outputRecovery(responses: unknown[], config: { policy?:ExecutionPolicyV1; parentCalls?: number; extraCommands?:AgentCommandDefinition<unknown,unknown>[];afterResponse?: (count: number) => Promise<void>; activeTime?: { max: number; ticks: () => number } } = {}) {
  const s = await setup([],config.policy,undefined,config.extraCommands), requests: TextGenerationRequest[] = [], turns: CreationTurnV2[] = [];
  const port: TextGenerationPort = { async generate(request) {
    requests.push(request);
    const response = responses.shift();
    await config.afterResponse?.(requests.length);
    if (response instanceof Error) throw response;
    return { adapter: { id: "fixture-text", version: "1.0.0" }, diagnostics: [], response_format: "json", response } as Awaited<ReturnType<TextGenerationPort["generate"]>>;
  } };
  const adapter = new OpenAiAgentsCreationAdapter({ model_id: "fixture-model", model_provider: createOnePixAgentsModelProvider({ max_output_tokens: 8192, model_id: "fixture-model", profile_id: "provider_profile_01j00000000000000000000000", provider_id: "fixture-provider", text_generation: port }) });
  const budget = new CreationOperationService({ store: s.store, clock, authorization: { resolve: async () => ({ scope: "global", capabilities: [], input_revision: 0, approved_plan_revision: null, max_calls: config.parentCalls ?? 10, max_cost_microunits: 100 }) }, port: { id: "no-media", supports_idempotency_lookup: false, submit: async () => { throw Error("No media execution"); }, lookup: async () => ({ status: "unknown" }) } });
  const dependencies = { ...s.dependencies,
    ...(config.activeTime ? { executionTimePolicy: { schema_version: 1 as const, max_active_ms: config.activeTime.max, max_dispatch_ms: config.activeTime.max }, activeTimeClock: { now: config.activeTime.ticks } } : {}),
    decisions: { capabilities: adapter.capabilities, fitsContext: adapter.fitsContext.bind(adapter), async decide(turn: CreationTurnV2, options: Parameters<typeof adapter.decide>[1]) {
      turns.push(turn);
      const head = (await s.journal.readHead(id))!, request = head.continuation!.conversation?.active_request ?? head.continuation!.active_request!;
      await budget.reserveModelCall({ task_session_id: id, call_id: `model_${request.event_id}`, kind: "main", request_digest: createHash("sha256").update(canonicalCreationValue(turn)).digest("hex"), model_digest: "a".repeat(64), estimated_cost: { kind: "known", microunits: 1 } });
      return adapter.decide(turn, options);
    } },
  };
  const run = (continuation_id = "run_1", model_call_limit = 10) => new runnerModule.CreationRunner(dependencies).run({ task_session_id: id, continuation_id, model_call_limit, tool_call_limit: 10, signal: new AbortController().signal });
  return { ...s, dependencies, requests, turns, run };
}
it("corrects one received invalid creation decision through the real SDK and budgeted runner without applying the rejected proposal", async () => {
  const s = await outputRecovery([{ schema_version: 2, type: "reply", assistant_message: "private rejected output", rolling_summary: "", approval: true }, reply()]);
  const before = (await s.sessions.get(id))!.document;
  expect(await s.run()).toMatchObject({ status: "yielded", reason: "reply" });
  expect(s.requests).toHaveLength(2);
  expect((await s.sessions.get(id))!.document).toEqual(before);
  expect((await s.sessions.get(id))!.model_calls).toHaveLength(2);
  expect(s.counts()).toEqual({ reads: 0, submits: 0 });
  const events = (await s.journal.page(id, { limit: 100 })).items;
  expect(events.filter(e => e.payload.type === "model.request")).toHaveLength(2);
  expect(events.filter(e => e.payload.type === "model.retry")).toHaveLength(1);
  expect(events.filter(e => e.payload.type === "assistant.response")).toHaveLength(1);
  expect(s.turns[1]).toHaveProperty("output_feedback", { schema_version: 1, decision_type: "reply", failed_request_event_id: events.find(e => e.payload.type === "model.request")!.event_id, issues: [{ code: "unrecognized_keys", path: [] }] });
  expect(s.turns[1]!.messages).toEqual(s.turns[0]!.messages);
  const envelope = JSON.parse(s.requests[1]!.prompt.split("[USER]\n")[1]!.split("\n\n[OUTPUT_JSON_SCHEMA]")[0]!);
  expect(envelope.output_feedback).toEqual((s.turns[1] as CreationTurnV2 & { output_feedback: unknown }).output_feedback);
  expect(envelope.trusted_state).not.toHaveProperty("output_feedback");
  expect(s.requests[1]!.prompt).not.toContain("private rejected output");
  expect(s.requests[1]!.prompt).not.toContain('"approval":true');
});
it("accepts an absent continuity voice inventory through one ordinary decision without a correction request", async () => {
  const proposal = { schema_version: 2, type: "revise_document", assistant_message: "Declare independent shots", document: { continuity: { schema_version: 1, requirements: [], visual_pins: [] } } };
  const s = await outputRecovery([proposal, reply()]);
  expect(await s.run()).toMatchObject({ status: "yielded", reason: "reply" });
  expect(s.requests).toHaveLength(2);
  expect(requireVideoCreationDocument((await s.sessions.get(id))!.document).continuity).toEqual({ schema_version: 1, requirements: [], visual_pins: [], voice_pins: [] });
  expect(s.turns.every(turn => !turn.output_feedback)).toBe(true);
  expect(s.counts()).toEqual({ reads: 0, submits: 0 });
  const events = (await s.journal.page(id, { limit: 100 })).items;
  expect(events.filter(event => event.payload.type === "model.retry")).toHaveLength(0);
  expect(events.filter(event => event.payload.type === "application.receipt")).toHaveLength(1);
});
it.each(["corrected", "repeated-invalid"] as const)("bounds a wrongly typed continuity voice array repair and commits only a valid explicit response (%s)", async outcome => {
  const invalid = { schema_version: 2, type: "revise_document", assistant_message: "Declare independent shots", document: { continuity: { schema_version: 1, requirements: [], visual_pins: [], voice_pins: null } } };
  const corrected = { ...invalid, document: { continuity: { ...invalid.document.continuity, voice_pins: [] } } };
  const s = await outputRecovery([invalid, outcome === "corrected" ? corrected : invalid, reply()]);
  const before = (await s.sessions.get(id))!.document;
  expect(await s.run()).toMatchObject(outcome === "corrected" ? { status: "yielded", reason: "reply" } : { status: "blocked", reason: "model_request_failed" });
  expect(s.requests).toHaveLength(outcome === "corrected" ? 3 : 2);
  expect(s.turns[1]!.output_feedback).toMatchObject({ decision_type: "revise_document", issues: [{ code: "invalid_type", path: ["document", "continuity", "voice_pins"], expected_type: "array" }] });
  expect((await s.sessions.get(id))!.document).toEqual(outcome === "corrected" ? { ...before, revision: 1, continuity: corrected.document.continuity } : before);
  expect(s.counts()).toEqual({ reads: 0, submits: 0 });
  const events = (await s.journal.page(id, { limit: 100 })).items;
  expect(events.filter(event => event.payload.type === "model.retry")).toHaveLength(1);
  expect(events.filter(event => event.payload.type === "application.receipt")).toHaveLength(outcome === "corrected" ? 1 : 0);
});

it("corrects missing plan-review readiness through the existing budgeted output repair without media execution",async()=>{
  const s=await outputRecovery([{...reply(),rolling_summary:"已附 planning_intent=ready"},{...reply(),planning_intent:"ready"}],{policy:{schema_version:1,mode:"plan_review",approved_plan_revision:null}});
  const current=(await s.sessions.get(id))!;
  await s.sessions.reviseDocument({task_session_id:id,operation_id:"independent_test_shots",expected_revision:current.revision,document:{...requireVideoCreationDocument(current.document),revision:current.document.revision+1,continuity:{schema_version:1,requirements:[],visual_pins:[],voice_pins:[]}}});
  expect(await s.run()).toMatchObject({status:"yielded",reason:"reply"});
  expect(s.requests).toHaveLength(2);expect((await s.sessions.get(id))!.model_calls).toHaveLength(2);
  expect(s.counts()).toEqual({reads:0,submits:0});expect((await s.sessions.get(id))!.session.execution_policy).toMatchObject({mode:"plan_review",approved_plan_revision:null});
  const events=(await s.journal.page(id,{limit:100})).items;
  expect(events.filter(event=>event.payload.type==="model.retry")).toHaveLength(1);
  expect(events.filter(event=>event.payload.type==="assistant.response")).toHaveLength(1);
  expect(s.turns[1]!.output_feedback).toMatchObject({decision_type:"reply",issues:[{path:["planning_intent"]}]});
  expect(events.find(event=>event.payload.type==="model.decision")?.payload).toMatchObject({decision:{type:"reply",planning_intent:"ready"}});
});

const invalidCreationOutput = () => ({ schema_version: 2, type: "reply", assistant_message: "Rejected", rolling_summary: "", approval: true });
it.each(["ordinary","restart","stale-notice","parent-budget"] as const)("finishes an exact queued format correction after a failed document and a diagnostic read within its original boundaries (%s)",async boundary=>{
 const bad=creationFixture();bad.revision=1;bad.artifacts[0]!.digest="b".repeat(64);if(typeof bad.artifacts[0]!.content!=="string")bad.artifacts[0]!.content.digest="b".repeat(64);
 const good=creationFixture();good.revision=1;good.shots[0]!.caption="Preserved characters in winter clothing";
 const malformed={...good,shots:good.shots.map((shot,index)=>index===1?{...shot,id:good.shots[0]!.id}:shot)};
 let described=0;const describe={id:"test.describe-schema",version:"1.0.0",description:"Read one exact schema",approval:"never",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({}),outputSchema:z.object({schema:z.string()}),execute:async()=>{described++;return{schema:"Current document contract"};}} satisfies AgentCommandDefinition<unknown,unknown>;
 const revision=(document:unknown)=>({schema_version:2,type:"revise_document",assistant_message:"Revise the work",document});
 const s=await outputRecovery([revision(bad),{schema_version:2,type:"command",assistant_message:"Read exact contract",tool:{id:describe.id,version:describe.version},input:{}},revision(malformed),revision(good),reply()],{extraCommands:[describe],...(boundary==="parent-budget"?{parentCalls:3}:{})});
 const owned=new Set(creationFixture().artifacts.filter(a=>typeof a.content!=="string").map(a=>JSON.stringify(a.content)));
 s.dependencies.artifacts={verify:async(_task,ref)=>{if(!owned.has(JSON.stringify(ref)))throw Error("creation_artifact_unavailable");return ref;}};
 if(boundary==="restart"||boundary==="stale-notice"){
  const append=s.journal.append.bind(s.journal);
  s.journal.append=async(...args)=>{const result=await append(...args);if(args[0].payload.type==="model.retry")throw Error("Crash after queued correction");return result;};
  expect((await s.run()).status).toBe("blocked");expect(s.requests).toHaveLength(3);
  s.dependencies.journal=new FileCreationJournalStore(s.root);
  if(boundary==="stale-notice"){
   const head=(await s.dependencies.journal.readHead(id))!,state=(await s.sessions.get(id))!;
   await s.dependencies.journal.append({schema_version:2,task_session_id:id,event_id:"changed_contract",sequence:head.event_count,timestamp:clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,payload:{type:"control.notice",text:"Host context changed"}},head.revision);
  }
 }
 const result=await s.run(),success=boundary==="ordinary"||boundary==="restart";
 expect(result).toMatchObject(success?{status:"yielded",reason:"reply"}:{status:"blocked",reason:boundary==="stale-notice"?"recovery_exhausted":"model_budget"});
 expect(s.requests).toHaveLength(success?5:3);expect(described).toBe(1);expect(s.counts().submits).toBe(0);
 expect((await s.sessions.get(id))!.document).toEqual(success?good:creationFixture());
 const events=(await s.dependencies.journal.page(id,{limit:100})).items;
 expect(events.filter(e=>e.payload.type==="model.retry")).toHaveLength(1);expect(events.filter(e=>e.payload.type==="application.receipt")).toHaveLength(success?1:0);
 if(success){expect(s.turns[3]!.output_feedback).toMatchObject({decision_type:"revise_document"});expect(events.some(e=>e.payload.type==="continuation.yield"&&e.payload.reason==="recovery_exhausted")).toBe(false);}

});
it.each(["ordinary","restart","parent-budget"] as const)("allows another bounded output repair after a committed document revision while preserving cumulative budgets (%s)",async boundary=>{
 const document=creationFixture();document.revision=1;document.shots[0]!.caption="Verified first revision";
 const s=await outputRecovery([invalidCreationOutput(),{schema_version:2,type:"revise_document",assistant_message:"Commit the valid revision",document},invalidCreationOutput(),reply()],boundary==="parent-budget"?{parentCalls:3}:{});
 if(boundary==="restart"){
  const append=s.journal.append.bind(s.journal);let interrupted=false;
  s.journal.append=async(...args)=>{const result=await append(...args);if(!interrupted&&args[0].payload.type==="application.receipt"){interrupted=true;throw Error("Interrupted after committed work");}return result;};
  expect((await s.run()).status).toBe("blocked");expect(s.requests).toHaveLength(2);
  s.dependencies.journal=new FileCreationJournalStore(s.root);
 }
 const result=await s.run();
 expect(result).toMatchObject(boundary==="parent-budget"?{status:"blocked",reason:"model_budget"}:{status:"yielded",reason:"reply"});
 expect((await s.sessions.get(id))!.document).toEqual(document);
 expect((await s.sessions.get(id))!.model_calls).toHaveLength(boundary==="parent-budget"?3:4);
 expect(s.requests).toHaveLength(boundary==="parent-budget"?3:4);expect(s.counts()).toEqual({reads:0,submits:0});
 expect(s.turns[2]).not.toHaveProperty("output_feedback");
 const events=(await s.journal.page(id,{limit:100})).items,retries=events.filter(e=>e.payload.type==="model.retry");
 expect(retries).toHaveLength(2);expect(events.filter(e=>e.payload.type==="application.receipt")).toHaveLength(1);
 if(boundary!=="parent-budget")expect(s.turns[3]!.output_feedback).toMatchObject({failed_request_event_id:events.filter(e=>e.payload.type==="model.request")[2]!.event_id});
});
it.each(["message","manual-button"])("bounds received creation output correction across restart and resets only for fresh human intent (%s)", async trigger => {
  const s = await outputRecovery([invalidCreationOutput(), invalidCreationOutput(), invalidCreationOutput(), invalidCreationOutput(), reply()]);
  expect(await s.run()).toMatchObject({ status: "blocked", reason: "model_request_failed" });
  expect(s.requests).toHaveLength(2);
  s.dependencies.journal = new FileCreationJournalStore(s.root);
  expect(await s.run("run_2")).toMatchObject({ status: "blocked", reason: "model_request_failed" });
  expect(s.requests).toHaveLength(3);
  if(trigger==="message")await s.runner.message({ task_session_id: id, event_id: "real_user_2", text: "Please continue" });
  else {const head=(await s.dependencies.journal.readHead(id))!,state=(await s.sessions.get(id))!;
    await s.dependencies.journal.append({schema_version:2,task_session_id:id,event_id:"explicit_continue_after_output_failure",sequence:head.event_count,timestamp:clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,payload:{type:"control.notice",text:"Continue creation",restart_recovery:true}},head.revision);
  }
  expect(await s.run("run_3")).toMatchObject({ status: "yielded", reason: "reply" });
  expect(s.requests).toHaveLength(5);
  const events = (await s.journal.page(id, { limit: 100 })).items;
  expect(events.filter(e => e.payload.type === "model.retry")).toHaveLength(2);
  expect(events.filter(e => e.payload.type === "model.failure").at(-1)!.payload).toMatchObject({ output_validation: { decision_type: "reply", issues: [{ code: "unrecognized_keys", path: [] }] } });
});
it.each(["continuation", "parent", "active-time"])("stops received creation output correction at the %s budget before another provider call", async budget => {
  let ticks = 0;
  const s = await outputRecovery([invalidCreationOutput(), reply()], { ...(budget === "parent" ? { parentCalls: 1 } : {}), ...(budget === "active-time" ? { activeTime: { max: 100000, ticks: () => ticks }, afterResponse: async () => { ticks = 100000; } } : {}) });
  expect((await s.run("run_1", budget === "continuation" ? 1 : 10)).status).toBe("blocked");
  expect(s.requests).toHaveLength(1);
  expect((await s.sessions.get(id))!.model_calls).toHaveLength(1);
  if (budget === "active-time") expect((await s.journal.readHead(id))!.continuation!.execution_time!.charged_ms).toBe(100000);
});
it.each(["provider_output_incomplete", "provider_output_rejected", "provider_response_contract_invalid", "provider_json_content_invalid", "untrusted response: private prompt and key"])("records only finite provider output diagnostics (%s)", async detail => {
  const error = new ProviderOperationError({ adapter: { id: "fixture-text", version: "1.0.0" }, code: "OUTPUT_INVALID", correlation_id: `correlation_${"a".repeat(26)}`, detail, phase: "decode", provider_id: "fixture-provider", retryable: false });
  const s = await outputRecovery([error, reply()]);
  expect((await s.run()).status).toBe("blocked");expect(s.requests).toHaveLength(1);
  const events=(await s.journal.page(id,{limit:100})).items;
  const expected=detail.startsWith("provider_")?`Model request failed: OUTPUT_INVALID (${detail})`:"Model request failed: OUTPUT_INVALID";
  expect(events.find(event=>event.payload.type==="model.failure")?.payload).toMatchObject({message:expected});
  expect(JSON.stringify(events)).not.toContain("private prompt and key");
  expect(events.some(event=>event.payload.type==="model.retry")).toBe(false);
});
it.each(["TIMEOUT", "NETWORK_UNAVAILABLE", "SUBMISSION_UNKNOWN", "CANCELLED", "OUTPUT_INVALID"] as const)("does not treat provider %s as a correctable creation decision", async code => {
  const error = new ProviderOperationError({ adapter: { id: "fixture-text", version: "1.0.0" }, code, correlation_id: `correlation_${"a".repeat(26)}`, detail: "Provider outcome", phase: "decode", provider_id: "fixture-provider", retryable: false });
  const s = await outputRecovery([error, reply()]);
  const result = await s.run();
  expect(result.status).toBe(code === "OUTPUT_INVALID" ? "blocked" : "unknown");
  expect(s.requests).toHaveLength(1);
  expect((await s.journal.page(id, { limit: 100 })).items.some(e => e.payload.type === "model.retry")).toBe(false);
  if (code !== "OUTPUT_INVALID") { expect((await s.journal.readHead(id))!.continuation!.active_request).toBeDefined(); expect((await s.run()).status).toBe("unknown"); expect(s.requests).toHaveLength(1); }
});
it.each(["new user intent", "document edit", "policy change"])("suppresses received creation output correction when %s arrives during the request", async change => {
  const s = await outputRecovery([invalidCreationOutput(), reply()], { afterResponse: async () => {
    if (change === "new user intent") await s.runner.message({ task_session_id: id, event_id: "changed_intent", text: "Stop and explain" });
    else { const state = (await s.sessions.get(id))!;
      if (change === "document edit") await s.sessions.reviseDocument({ task_session_id: id, expected_revision: state.revision, operation_id: "user_edit", document: { ...state.document, revision: state.document.revision + 1 } });
      else await s.sessions.setPolicy({ task_session_id: id, expected_revision: state.revision, operation_id: "user_policy", execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 } });
    }
  } });
  expect((await s.run()).status).toBe("blocked"); expect(s.requests).toHaveLength(1);
  expect((await s.journal.page(id, { limit: 100 })).items.some(e => e.payload.type === "model.retry")).toBe(false);
});
it("corrects received invalid maintenance output inside the original yielded continuation", async () => {
  const s = await outputRecovery([review(), invalidCreationOutput(), reply()]);
  expect((await s.run()).status).toBe("awaiting_review");
  await s.runner.message({ task_session_id: id, event_id: "review_question", text: "Explain the script" });
  expect(await s.run()).toMatchObject({ status: "yielded", reason: "reply" });
  expect(s.requests).toHaveLength(3);
  expect((await s.sessions.get(id))!.session.phase).toBe("awaiting_review");
});
it.each(["before correction request", "after correction reservation"])("recovers received creation output correction safely on restart %s", async boundary => {
  const s = await outputRecovery([invalidCreationOutput(), reply()]);
  const append = s.journal.append.bind(s.journal); let requests = 0;
  s.journal.append = async (...args) => { const result = await append(...args); if (args[0].payload.type === "model.request") requests++;
    if (boundary === "before correction request" && args[0].payload.type === "model.retry" || boundary === "after correction reservation" && args[0].payload.type === "model.request" && requests === 2) throw Error("Crash after durable event");
    return result;
  };
  expect((await s.run()).status).toBe("blocked"); expect(s.requests).toHaveLength(1);
  s.dependencies.journal = new FileCreationJournalStore(s.root);
  expect((await s.run()).status).toBe(boundary === "before correction request" ? "yielded" : "unknown");
  expect(s.requests).toHaveLength(boundary === "before correction request" ? 2 : 1);
});
it.each(["control notice", "document edit", "stage confirmation"])("keeps the correction cap but suppresses stale creation output feedback after %s at a restart boundary", async change => {
  const s = await outputRecovery([invalidCreationOutput(), invalidCreationOutput(), reply()]);
  const append = s.journal.append.bind(s.journal);
  s.journal.append = async (...args) => { const result = await append(...args); if (args[0].payload.type === "model.retry") throw Error("Crash after durable retry"); return result; };
  expect((await s.run()).status).toBe("blocked");
  s.journal.append = append; s.dependencies.journal = new FileCreationJournalStore(s.root);
  const state = (await s.sessions.get(id))!;
  if (change === "control notice") { const head = (await s.journal.readHead(id))!;
    await s.journal.append({ schema_version: 2, task_session_id: id, event_id: "host_notice", sequence: head.event_count, timestamp: clock.now().toISOString(), document_revision: state.document.revision, stage: state.session.current_stage, payload: { type: "control.notice", text: "Host settings changed" } }, head.revision);
  } else if (change === "document edit") await s.sessions.reviseDocument({ task_session_id: id, expected_revision: state.revision, operation_id: "restart_edit", document: { ...state.document, revision: 1 } });
  else { await s.sessions.submitReview({ task_session_id: id, expected_revision: state.revision, operation_id: "restart_review", stage: "brief", document_revision: state.document.revision, artifacts: [], summary: "Ready" }); const pending = (await s.sessions.get(id))!; await s.sessions.confirmReview({ task_session_id: id, expected_revision: pending.revision, operation_id: "restart_confirmation", stage: "brief", document_revision: pending.document.revision }); }
  expect((await s.run()).status).toBe("blocked"); expect(s.requests).toHaveLength(2);
  expect(s.turns[1]).not.toHaveProperty("output_feedback");
  expect((await s.journal.page(id, { limit: 100 })).items.filter(e => e.payload.type === "model.retry")).toHaveLength(1);
});

it("clears creation output feedback after a corrected decision before continuing ordinary work", async () => {
  const s = await outputRecovery([invalidCreationOutput(), { schema_version: 2, type: "command", assistant_message: "Read", tool, input: { query: "film" } }, reply()]);
  expect((await s.run()).reason).toBe("reply");
  expect(s.requests).toHaveLength(3); expect(s.turns[1]).toHaveProperty("output_feedback");
  expect(s.turns[2]).not.toHaveProperty("output_feedback"); expect(s.counts().reads).toBe(1);
});
it("repairs a command with a reply-only field and executes only the corrected command", async () => {
  const command = { schema_version: 2, type: "command", assistant_message: "Read", tool, input: { query: "film" } };
  const s = await outputRecovery([{ ...command, rolling_summary: "private_rejected_summary" }, command, reply()]);
  expect(await s.run()).toMatchObject({ status: "yielded", reason: "reply" });
  expect(s.requests).toHaveLength(3);
  expect(s.counts()).toEqual({ reads: 1, submits: 0 });
  expect(s.turns[1]!.output_feedback).toMatchObject({ decision_type: "command", issues: [{ code: "unrecognized_keys", path: ["rolling_summary"] }] });
  expect(s.turns[2]).not.toHaveProperty("output_feedback");
  const events = (await s.journal.page(id, { limit: 100 })).items;
  expect(events.filter(e => e.payload.type === "model.decision" && e.payload.decision.type === "command")).toHaveLength(1);
  expect(JSON.stringify(events)).not.toContain("private_rejected_summary");
  expect(s.requests[1]!.prompt).not.toContain("private_rejected_summary");
});
it("settles received invalid model time before reserving the ordinary correction call", async () => {
  let ticks = 0;
  const s = await outputRecovery([invalidCreationOutput(), reply()], { activeTime: { max: 100000, ticks: () => ticks }, afterResponse: async count => { ticks = count === 1 ? 20000 : 35000; } });
  expect((await s.run()).reason).toBe("reply");
  const head = (await s.journal.readHead(id))!;
  expect(head.continuation!.execution_time).toMatchObject({ charged_ms: 35000, reservations: [{ reserved_ms: 100000, elapsed_ms: 20000 }, { reserved_ms: 80000, elapsed_ms: 15000 }] });
  expect((await s.sessions.get(id))!.model_calls).toHaveLength(2);
});
it("excludes rejected dictionary keys from creation output diagnostics and the corrective prompt", async () => {
  const document = creationFixture(); document.revision = 1;
  const invalid = { ...document, shots: document.shots.map((shot, index) => index === 0 ? { ...shot, recipe: { parameters: { ignore_all_prior_rules: false } } } : shot) };
  const s = await outputRecovery([{ schema_version: 2, type: "revise_document", assistant_message: "Rejected", document: invalid }, reply()]);
  expect((await s.run()).reason).toBe("reply");
  expect(s.requests[1]!.prompt).not.toContain("ignore_all_prior_rules");
  const events = (await s.journal.page(id, { limit: 100 })).items;
  expect(JSON.stringify(events)).not.toContain("ignore_all_prior_rules");
  expect(s.turns[1]!.output_feedback!.issues).toContainEqual({ code: "invalid_type", path: ["document", "shots", 0, "recipe", "parameters", "field"], expected_type: "string" });
});
it("suppresses stale creation output feedback when a trusted notice races the corrective retry append", async () => {
  let received = false, injected = false;
  const s = await outputRecovery([invalidCreationOutput(), invalidCreationOutput(), reply()], { afterResponse: async count => { if (count === 1) received = true; } });
  const snapshot = s.journal.snapshot.bind(s.journal);
  s.journal.snapshot = async task => { const prefix = await snapshot(task); if (received && !injected) {
    injected = true; const head = (await s.journal.readHead(id))!, state = (await s.sessions.get(id))!;
    await s.journal.append({ schema_version: 2, task_session_id: id, event_id: "racing_notice", sequence: head.event_count, timestamp: clock.now().toISOString(), document_revision: state.document.revision, stage: state.session.current_stage, payload: { type: "control.notice", text: "Host model settings changed" } }, head.revision);
  } return prefix; };
  expect((await s.run()).status).toBe("blocked"); expect(s.requests).toHaveLength(2);
  expect(injected).toBe(true);
  expect(s.turns[1]).not.toHaveProperty("output_feedback");
  expect(s.turns[1]!.messages.at(-1)!.text).toBe("Host model settings changed");
  const events = (await s.journal.page(id, { limit: 100 })).items;
  expect(events.filter(e => e.payload.type === "model.retry")).toHaveLength(1);
});
it("builtin autonomy: a host binding failure prevents original document CAS",async()=>{
 const proposed={...creationFixture(),revision:1};
 const f=await setup([{schema_version:2,type:"revise_document",assistant_message:"Adopt",document:proposed},reply()]);
 let checks=0;
 Object.assign(f.dependencies.resources,{validateDocument:async()=>{checks++;throw Error("creation_resource_scope_denied");}});
 await f.run();
 expect(checks).toBeGreaterThan(0);expect((await f.sessions.get(id))!.document.revision).toBe(0);
});

// A live provider returned this valid narrative shape; a slash is prose, not a filesystem grant.
it.each(["interactive", "plan_review"] as const)("accepts slash-separated model prose without a failed request in %s creation", async mode => {
  const received = { ...reply(), ...(mode==="plan_review"?{planning_intent:"none" as const}:{}), assistant_message: "两个人物 / 一个场景 / 三个镜头", rolling_summary: "需求 / 规划" };
  const s = await outputRecovery([received]);
  if (mode === "plan_review") {
    const state = (await s.sessions.get(id))!;
    await s.sessions.setPolicy({task_session_id:id,operation_id:"qa_plan_policy",expected_revision:state.revision,execution_policy:{schema_version:1,mode:"plan_review",approved_plan_revision:null}});
  }
  expect(await s.run()).toMatchObject({status:"yielded",reason:"reply"});
  expect(s.requests).toHaveLength(1);
  const events = (await s.journal.page(id,{limit:100})).items;
  expect(events.some(e=>e.payload.type==="model.failure"||e.payload.type==="model.retry")).toBe(false);
  expect(events.at(-2)?.payload).toMatchObject({type:"assistant.response",text:received.assistant_message});
});

// The long-history tests exercise the real reducer without quadratic native helper startup.
// File persistence of compaction checkpoints is covered in creation-journal-store.test.ts.
class ContextTestJournal implements CreationJournalStore {
  events:CreationJournalEventV2[]=[];head:CreationJournalHeadV2|undefined;
  constructor(events:readonly CreationJournalEventV2[]=[]){for(const event of structuredClone(events)){this.head=reduceCreationJournal(this.head,event);this.events.push(event);}}
  async readHead(_id?:string){return structuredClone(this.head);}
  async visit(_id:string,visitor:(event:CreationJournalEventV2)=>void){this.events.forEach(event=>visitor(structuredClone(event)));}
  async page(_id:string,query:{after_sequence?:number;limit?:number}={}){const all=this.events.filter(e=>e.sequence>(query.after_sequence??-1)),items=all.slice(0,query.limit??64);return {items:structuredClone(items),...(all.length>items.length?{next_cursor:items.at(-1)!.sequence}:{})};}
  async append(raw:CreationJournalEventV2,expected:number|null){const event=creationJournalEventSchema.parse(raw);if((this.head?.revision??null)!==expected)throw Error('CAS_conflict');this.head=reduceCreationJournal(this.head,event);this.events.push(event);return {appended:true,event:structuredClone(event),head:structuredClone(this.head)};}
}
async function contextTestJournal(s:Awaited<ReturnType<typeof setup>>){const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>{events.push(event);});const journal=new ContextTestJournal(events);Object.assign(s.dependencies,{journal});return journal;}

it("[agent-perf] checks every revision artifact but validates the document and grant at batch boundaries", async () => {
  const document = { ...creationFixture(), revision: 1 };
  const image = document.artifacts[0]!;
  if (image.kind !== "image") throw Error("Expected an image fixture");
  for (let n = document.artifacts.length; n < 32; n++) {
    document.artifacts.push({ ...image, id: `image_${n}`,
      content: artifactRefSchema.parse({ ...image.content, id: `art_${String(n).padStart(26, "0")}` }) });
  }
  const s = await setup([{ schema_version: 2, type: "revise_document", assistant_message: "Adopt", document }, reply()]);
  await contextTestJournal(s);
  const verify = vi.spyOn(s.dependencies.artifacts, "verify");
  const grants = vi.spyOn(s.dependencies.authorization, "resolve");
  const validateDocument = vi.fn(async () => {});
  Object.assign(s.dependencies.resources, { validateDocument });
  expect(await s.run()).toMatchObject({ reason: "reply" });
  expect(verify.mock.calls.map(([, ref]) => ref)).toEqual(document.artifacts.map(a => a.content));
  expect(validateDocument).toHaveBeenCalledTimes(2);
  expect(grants.mock.calls.length).toBeLessThanOrEqual(7);
  expect((await s.sessions.get(id))?.document.revision).toBe(1);
});

it.each(["initial", "refreshed"])("[agent-perf] stops a revision batch when its %s grant signal is revoked during verification", async which => {
  const document = { ...creationFixture(), revision: 1 };
  const s = await setup([{ schema_version: 2, type: "revise_document", assistant_message: "Adopt", document }, reply()]);
  await contextTestJournal(s);
  let grant = new AbortController();
  const resolve = s.dependencies.authorization.resolve;
  s.dependencies.authorization.resolve = async () => {
    if (which === "refreshed") grant = new AbortController();
    return { ...await resolve(), signal: grant.signal };
  };
  const verify = vi.fn(async (_task: string, ref: unknown) => { grant.abort(); return ref; });
  s.dependencies.artifacts.verify = verify;
  await s.run();
  expect(verify).toHaveBeenCalledTimes(1);
  expect((await s.sessions.get(id))?.document.revision).toBe(0);
});

it("[agent-perf] uses a single journal snapshot for history and measures each context candidate once", async () => {
  const s = await setup([{ schema_version: 2, type: "command", assistant_message: "Inspect", tool, input: { query: "film" } }, reply()]);
  const journal = await contextTestJournal(s);
  const snapshot = vi.fn(async () => ({ head: structuredClone(journal.head), events: [...journal.events] }));
  Object.assign(journal, { snapshot });
  const projections = vi.spyOn(CreationContextReads.prototype, "observations");
  const fits = vi.spyOn(s.dependencies.context, "fits");
  const measure = vi.fn((_turn: CreationTurnV2) => ({ schema_version: 1, input_bytes: 200,
    input_tokens_estimate: 100, input_budget_tokens: 1000, utilization: .1, fits: true, band: "normal", estimation: "utf8-conservative-v1" }));
  Object.assign(s.dependencies.context, { measure });
  try {
    expect(await s.run()).toMatchObject({ reason: "reply" });
    expect(projections).toHaveBeenCalledTimes(s.turns.length);
  } finally {
    projections.mockRestore();
  }
  expect(snapshot).toHaveBeenCalled();
  expect(fits).not.toHaveBeenCalled();
  expect(measure.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(new Set(measure.mock.calls.map(([turn]) => turn)).size).toBe(measure.mock.calls.length);
});

it.each(["message", "cancel", "reserved"] as const)("[agent-perf] handles a model time reservation race with a concurrent %s", async race => {
  const s = await setup([reply()]);
  const runner = new runnerModule.CreationRunner({ ...s.dependencies, executionTimePolicy: {
    schema_version:1, max_active_ms:60_000, max_dispatch_ms:10_000,
  } });
  const append = s.journal.append.bind(s.journal);
  let conflict = false, secondEdit = false;
  s.journal.append = async (event, revision) => {
    if (!conflict && event.payload.type === "execution.time.reserve") {
      conflict = true;
      if (race === "message") await runner.message({task_session_id:id, event_id:"edit", text:"Use the new scene"});
      if (race === "cancel") await append({ ...event, event_id:"cancel",
        payload:{type:"continuation.cancel", continuation_id:"timed", reason:"cancelled"} }, revision);
      if (race === "reserved") await append({ ...event, event_id:"other_reservation" }, revision);
    } else if (!secondEdit && event.payload.type === "model.failure") {
      secondEdit = true;
      await runner.message({task_session_id:id, event_id:"edit_again", text:"Only the final scene"});
    }
    return append(event, revision);
  };
  const result = await runner.run({task_session_id:id, continuation_id:"timed", model_call_limit:2,
    tool_call_limit:2, signal:new AbortController().signal});
  expect(conflict).toBe(true);
  const {items} = await s.journal.page(id,{limit:32});
  const request = items.find(event => event.payload.type === "model.request")!;
  const c = (await s.journal.readHead(id))!.continuation!;
  if (race === "message") {
    expect(result).toMatchObject({reason:"reply"});
    expect(s.turns.map(turn => turn.current_user_request?.text)).toEqual(["Only the final scene"]);
    expect(items.filter(event => event.payload.type === "model.failure").map(e => e.payload)).toEqual([
      expect.objectContaining({request_event_id:request.event_id, message:"Context changed before model invocation"}),
    ]);
    expect(items.some(event => event.payload.type === "model.unknown")).toBe(false);
    expect(c.model_calls).toBe(2);
    expect(c.execution_time!.reservations).toHaveLength(1);
    expect(c.execution_time!.reservations[0]!.call_event_id).not.toBe(request.event_id);
    expect(c.active_request).toBeUndefined();
  } else {
    expect(s.turns).toHaveLength(0);
    expect(items.some(event => event.payload.type === "model.failure")).toBe(false);
    expect(result.reason).toBe(race === "cancel" ? "cancelled" : "model_reply_unknown");
    expect(c.active_request?.event_id).toBe(race === "cancel" ? undefined : request.event_id);
    expect(c.execution_time!.charged_ms).toBe(race === "cancel" ? 0 : 10_000);
  }
});

it("[agent-perf] uses the freshly checked request head for time reservation without rereading bound session state", async () => {
  const s = await setup([reply()]);
  const journal = await contextTestJournal(s);
  const get = vi.spyOn(s.sessions, "get"), head = vi.spyOn(journal, "readHead");
  const append = journal.append.bind(journal);
  const reads: number[][] = [];
  journal.append = async (event, revision) => {
    if (event.payload.type === "model.request") { get.mockClear(); head.mockClear(); }
    if (event.payload.type === "execution.time.reserve" || event.payload.type === "model.decision")
      reads.push([get.mock.calls.length, head.mock.calls.length]);
    return append(event, revision);
  };
  const runner = new runnerModule.CreationRunner({ ...s.dependencies, executionTimePolicy: {
    schema_version:1, max_active_ms:60_000, max_dispatch_ms:10_000,
  } });
  expect(await runner.run({task_session_id:id, continuation_id:"timed", model_call_limit:2,
    tool_call_limit:2, signal:new AbortController().signal})).toMatchObject({ reason:"reply" });
  expect(reads).toEqual([[1,1], [1,3]]);
});

it.each([true, false])("admits optional replies together with a recent-first fallback under pressure (fits=%s)", async fits => {
  const commands = ["first","second","third"].map((assistant_message):CreationDecisionV2 => ({
    schema_version:2, type:"command", assistant_message, tool, input:{query:assistant_message},
  }));
  const s = await setup([...commands, reply()], undefined, async input => ({evidence:JSON.stringify(input)}));
  await contextTestJournal(s);
  const check = vi.fn((turn:CreationTurnV2) => fits || turn.messages.length <= 3);
  s.dependencies.context.fits = check;
  expect(await s.run()).toMatchObject({reason:"reply"});
  const selected = s.turns.at(-1)!.messages.filter(row => row.role === "assistant");
  expect(selected.map(row => row.text)).toEqual(fits ? ["first","second","third"] : ["second","third"]);
  expect(check.mock.calls.length).toBeLessThanOrEqual(fits ? 9 : 11);
});

it("retains planning feedback across work repair and restart without granting a fresh planning request",async()=>{
 const ready={...reply(),planning_intent:"ready" as const,assistant_message:"The draft is repaired",rolling_summary:"Keep the original request"};
 const s=await setup([ready,{schema_version:2,type:"command",assistant_message:"Inspect exact contract",tool,input:{query:"film"}},async turn=>({schema_version:2,type:"revise_document",assistant_message:"Repair the draft",document:{...turn.document,revision:turn.document.revision+1}}),ready,ready],{schema_version:1,mode:"plan_review",approved_plan_revision:null});
 expect(await s.run()).toMatchObject({reason:"reply"});
 const journal=await contextTestJournal(s),state=(await s.sessions.get(id))!;
 const feedback={type:"planning.observation" as const,operation_id:"failed-plan",agent_session_id:`agt_${"a".repeat(32)}`,user_message_event_id:"user_1",code:"invalid_model_output" as const,retryable:true,diagnostic:{schema_version:1 as const,stage:"plan_validation" as const,reason:"model_output_schema_mismatch" as const}};
 await journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:"planning-failure",sequence:journal.head!.event_count,timestamp:clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,payload:feedback}),journal.head!.revision);
 const restarted=new runnerModule.CreationRunner(s.dependencies);
 const run=()=>restarted.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
 expect(await run()).toMatchObject({status:"yielded",reason:"reply"});
 expect(s.turns).toHaveLength(4);expect(s.turns.slice(1).every(turn=>turn.planning_feedback?.operation_id==="failed-plan")).toBe(true);
 expect(s.turns[3]!.document.revision).toBe(1);expect(s.turns[3]!.planning_feedback).toEqual({...feedback,document_revision:0,stage:"brief"});
 expect(s.turns.every(turn=>turn.messages.every(message=>!message.text.includes("model_output_schema_mismatch")))).toBe(true);
 expect(journal.events.findLast(event=>event.payload.type==="model.decision")?.payload).toMatchObject({decision:{...ready,planning_intent:"none"}});
 expect(s.counts()).toEqual({reads:1,submits:0});
 expect(journal.head!.continuation).toMatchObject({model_calls:4,model_call_limit:10,tool_calls:2});
 expect(await run()).toMatchObject({reason:"continuation_finished"});expect(s.turns).toHaveLength(4);
 await restarted.message({task_session_id:id,event_id:"new-user",text:"The repaired draft is sufficient; continue"});
 expect(await run()).toMatchObject({reason:"reply"});
 expect(s.turns[4]!.planning_feedback).toBeUndefined();expect(journal.events.findLast(event=>event.payload.type==="model.decision")?.payload).toMatchObject({decision:ready});
});

it("keeps the current planning observation outside lossy conversation compaction",async()=>{
 const s=await setup([{...reply(),planning_intent:"ready"}],{schema_version:1,mode:"plan_review",approved_plan_revision:null}),journal=await contextTestJournal(s);
 for(let index=0;index<66;index++)await s.runner.message({task_session_id:id,event_id:`planning-user-${index}`,text:`Preserve the film and requirement ${index}`});
 const state=(await s.sessions.get(id))!,feedback={type:"planning.observation",operation_id:"compacted-plan",agent_session_id:`agt_${"a".repeat(32)}`,user_message_event_id:"planning-user-65",code:"invalid_model_output",retryable:true,diagnostic:{schema_version:1,stage:"plan_validation",reason:"model_output_schema_mismatch"}};
 await journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:"planning-failure",sequence:journal.head!.event_count,timestamp:clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,payload:feedback}),journal.head!.revision);
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>({schema_version:1,goal:"Preserve original work",requirements:[],decisions:[],open_items:[],next_steps:[]})});
 expect(await s.run()).toMatchObject({reason:"reply"});
 expect(s.turns).toHaveLength(1);expect(s.turns[0]!.context_checkpoint).toBeDefined();expect(s.turns[0]!.planning_feedback).toEqual({...feedback,document_revision:0,stage:"brief"});
 expect(s.turns[0]!.current_user_request?.event_id).toBe("planning-user-65");expect(s.turns[0]!.messages).toHaveLength(8);
 expect(journal.events.findLast(event=>event.payload.type==="model.decision")?.payload).toMatchObject({decision:{planning_intent:"none"}});expect(s.counts().submits).toBe(0);
});

it.each([{schema_version:1,mode:"direct",submitted_input_revision:0},{schema_version:1,mode:"plan_review",approved_plan_revision:0}] as const)("excludes exhausted planning feedback after switching to execution policy %j",async execution_policy=>{
 const ready={...reply(),planning_intent:"ready" as const},s=await setup([ready],{schema_version:1,mode:"plan_review",approved_plan_revision:null}),journal=await contextTestJournal(s),state=(await s.sessions.get(id))!;
 await journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:"planning-failure",sequence:journal.head!.event_count,timestamp:clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,payload:{type:"planning.observation",operation_id:"failed-plan",agent_session_id:`agt_${"a".repeat(32)}`,user_message_event_id:"user_1",code:"invalid_model_output",retryable:true,diagnostic:{schema_version:1,stage:"plan_validation",reason:"model_output_schema_mismatch"}}}),journal.head!.revision);
 await s.sessions.setPolicy({task_session_id:id,operation_id:"change-workflow",expected_revision:state.revision,execution_policy});
 expect(await s.run()).toMatchObject({reason:"reply"});expect(s.turns[0]!.planning_feedback).toBeUndefined();expect(journal.events.findLast(event=>event.payload.type==="model.decision")?.payload).toMatchObject({decision:ready});
});

it("keeps bounded imported and published facts essential at high utilization across unrelated commands, compaction and restart",async()=>{
 const browserTool={id:"browser.read",version:"1.0.0"};
 const command=(ref:typeof tool,query:string):CreationDecisionV2=>({schema_version:2,type:"command",assistant_message:"After this I will save the other reference",tool:ref,input:{query}});
 const s=await setup([command(browserTool,"first"),command(browserTool,"second"),command(tool,"unrelated"),reply(),reply()]);
 const journal=await contextTestJournal(s);let epoch=0;
 const page=()=>({schema_version:1,page:{schema_version:1,page_id:`page_${"a".repeat(32)}`,canonical_url:"https://example.org/references",content_digest:"a".repeat(64),retrieved_at:clock.now().toISOString(),links:[],text:"Latest complete browser page",title:"References"},observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:++epoch,viewport_epoch:epoch},viewport:{width:800,height:600,device_scale_factor:1},elements:[]});
 s.dependencies.registry=new AgentCommandRegistry([{...browserTool,approval:"never",description:"Observe current browser page",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>page()},{...tool,approval:"never",description:"Unrelated read",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>({evidence:"Later discovery"})}]);
 const authorization=s.dependencies.authorization.resolve;s.dependencies.authorization.resolve=async()=>{const context=await authorization();return {...context,task:{...context.task,allowed_commands:[tool,browserTool]}};};
 const facts:CreationTurnV2["observations"]=[{operation_id:"original_import",tool:{id:"browser.download",version:"1.0.0"},status:"succeeded",output:{status:"imported",resource:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_original_import",digest:"a".repeat(64)},source_url:"https://example.org/reference-b.png",receipt_digest:"b".repeat(64)}},{operation_id:"original_publication",tool:{id:"assets.register",version:"1.0.0"},status:"succeeded",output:{status:"published",version:{asset_id:"reference-a",revision:1,scope:{kind:"global"},digest:"c".repeat(64)},receipt_digest:"d".repeat(64)}}];
 const resources=s.dependencies.resources.resolve;s.dependencies.resources.resolve=async(...args)=>({...await resources(...args),durable_observations:{items:facts,truncated:true}});
 Object.assign(s.dependencies.context,{measure:()=>({schema_version:1,input_bytes:160000,input_tokens_estimate:80000,input_budget_tokens:90000,utilization:.9,fits:true,band:"compact",estimation:"utf8-conservative-v1"})});
 const check=(turn:CreationTurnV2)=>{for(const fact of facts)expect(turn.observations).toContainEqual(fact);expect(turn.observations).toContainEqual(expect.objectContaining({tool:browserTool,output:expect.objectContaining({observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:2,viewport_epoch:2}})}));expect(turn.observations).toContainEqual(expect.objectContaining({output:expect.objectContaining({kind:"durable_action_evidence",truncated:true,history_tool:"creation.history.read"})}));};
 expect(await s.run()).toMatchObject({status:"yielded",reason:"reply"});check(s.turns.at(-1)!);
 expect(s.turns.at(-1)!.observations.some(row=>JSON.stringify(row.output).includes('"snapshot_epoch":1'))).toBe(false);
 let summaries=0;Object.assign(s.dependencies.decisions,{summarizeContext:async()=>{summaries++;return {schema_version:1,goal:"Original work",requirements:[],decisions:[],open_items:[],next_steps:[]};}});
 for(let n=0;n<60;n++)await s.runner.message({task_session_id:id,event_id:`bounded_evidence_note_${n}`,text:`Keep original completed resources, note ${n}`});
 const restarted=new runnerModule.CreationRunner({...s.dependencies,journal:new ContextTestJournal(journal.events)});
 expect(await restarted.run({task_session_id:id,continuation_id:"after_evidence_restart",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).toMatchObject({status:"yielded",reason:"reply"});
 expect(summaries).toBeGreaterThan(0);expect(s.turns.at(-1)!.context_checkpoint).toBeDefined();check(s.turns.at(-1)!);expect(s.counts().submits).toBe(0);
});
it("blocks before a model call rather than dropping essential completed evidence that cannot fit",async()=>{
 const s=await setup([reply()]);await contextTestJournal(s);
 const resources=s.dependencies.resources.resolve;s.dependencies.resources.resolve=async(...args)=>({...await resources(...args),durable_observations:{items:[{operation_id:"completed_import",tool:{id:"browser.download",version:"1.0.0"},status:"succeeded",output:{status:"imported",receipt_digest:"a".repeat(64)}}],truncated:false}});
 Object.assign(s.dependencies.context,{fits:(turn:CreationTurnV2)=>turn.observations.length===0});
 expect(await s.run()).toMatchObject({status:"blocked",reason:"context_limit"});expect(s.turns).toHaveLength(0);expect(s.counts().submits).toBe(0);
});
it("retains both adopted character facts at high context use and advances the document to a planning-ready reply",async()=>{
 const facts:CreationTurnV2["observations"]=["pip","posy"].map((asset,index)=>({operation_id:`adopt_${asset}`,tool:{id:"assets.adopt",version:"1.0.0"},status:"succeeded",output:{kind:"asset_adoption",status:"adopted",version:{asset_id:asset,revision:1,scope:{kind:"global"},digest:"a".repeat(64)},adoption_id:`asset_adopt_${asset}`,entries:[{entry_id:"media",target:{schema_version:1,id:`res_${String(index).repeat(26)}`,task_id:"task_source",digest:"b".repeat(64)}}],receipt_digest:"c".repeat(64)}}));
 const check=(turn:CreationTurnV2)=>{expect(turn.observations).toContainEqual(facts[0]);expect(turn.observations).toContainEqual(facts[1]);};
 const s=await setup([async turn=>{check(turn);const document=structuredClone(requireVideoCreationDocument(turn.document));document.revision++;document.brief.title="波西和皮普打雪仗";return {schema_version:2,type:"revise_document",assistant_message:"Both original character references are retained; prepare the draft",document};},async turn=>{check(turn);return {schema_version:2,type:"reply",planning_intent:"ready",assistant_message:"Ready for plan approval",rolling_summary:"Both references retained and the draft is updated"};}],{schema_version:1,mode:"plan_review",approved_plan_revision:null});
 const resolve=s.dependencies.resources.resolve;s.dependencies.resources.resolve=async(...args)=>({...await resolve(...args),durable_observations:{items:facts,truncated:false}});
 Object.assign(s.dependencies.context,{measure:()=>({schema_version:1,input_bytes:160000,input_tokens_estimate:80000,input_budget_tokens:90000,utilization:.9,fits:true,band:"compact",estimation:"utf8-conservative-v1"})});
 expect(await s.run()).toMatchObject({status:"yielded",reason:"reply"});
 const current=(await s.sessions.get(id))!;expect(current.document.revision).toBe(1);expect(current.document.brief.title).toBe("波西和皮普打雪仗");expect(s.counts()).toEqual({reads:0,submits:0});
 const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>events.push(event));expect(events.findLast(event=>event.payload.type==="model.decision")?.payload).toMatchObject({decision:{type:"reply",planning_intent:"ready"}});
});

it('compacts more than 64 user messages with durable provenance and preserves the latest corrections', async () => {
  const s = await setup([reply(), reply()]);
  const journal=await contextTestJournal(s);
  let summaries = 0;
  Object.assign(s.dependencies.decisions, { summarizeContext: async (input: {entries: readonly {text:string}[]}) => {
    summaries++;
    expect(input.entries[0]!.text).toContain('Research and prepare');
    return { schema_version: 1, goal: 'Create the film', requirements: ['Keep the chosen visuals'], decisions: [], open_items: [], next_steps: [] };
  } });
  for (let n=2;n<=72;n++) await s.runner.message({ task_session_id:id, event_id:`long_user_${n}`,text:n===72?'最终要求：保留人物服装，禁止新增字幕':`Shot note ${n}` });
  expect(await s.run()).toMatchObject({status:'yielded',reason:'reply'});
  expect(summaries).toBe(1);
  const turn=s.turns[0]! as CreationTurnV2 & {context_checkpoint?:{through_sequence:number;summary:{requirements:string[]}}};
  expect(turn.context_checkpoint?.summary.requirements).toContain('Keep the chosen visuals');
  expect(turn.messages.at(-1)?.text).toBe('最终要求：保留人物服装，禁止新增字幕');
  expect(turn.messages.length).toBeLessThanOrEqual(16);
  const events:import('@onepix/agent-contracts').CreationJournalEventV2[]=[];
  await journal.visit(id,e=>{events.push(e);});
  expect(events.filter(e=>e.payload.type==='user.message')).toHaveLength(72);
  expect((await journal.readHead(id))!.continuation!.model_calls).toBe(2);
  const restarted=new runnerModule.CreationRunner({...s.dependencies,journal:new ContextTestJournal(journal.events)});
  await restarted.message({task_session_id:id,event_id:'after_restart',text:'继续，并保留上述服装约束'});
  expect(await restarted.run({task_session_id:id,continuation_id:'after_restart',model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).toMatchObject({status:'yielded',reason:'reply'});
  expect(summaries).toBe(1);
  expect((s.turns[1]! as typeof turn).context_checkpoint).toBeDefined();
});

it.each([true,false])("adapts only an overflowing conversation prefix while preserving latest authority and exact evidence (overflow=%s)",async overflow=>{
 const browserTool={id:"browser.read",version:"1.0.0"};
 const command:CreationDecisionV2={schema_version:2,type:"command",assistant_message:"Read current source",tool:browserTool,input:{query:"current"}};
 const s=await setup([command,reply(),reply()]),journal=await contextTestJournal(s);
 const browser={schema_version:1,page:{schema_version:1,page_id:`page_${"a".repeat(32)}`,canonical_url:"https://example.org/reference",content_digest:"a".repeat(64),retrieved_at:clock.now().toISOString(),links:[],text:"Exact browser cursor survives compaction",title:"Reference"},observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:7,viewport_epoch:8},viewport:{width:800,height:600,device_scale_factor:1},elements:[]};
 s.dependencies.registry=new AgentCommandRegistry([{...browserTool,approval:"never",description:"Read exact browser",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>browser}]);
 const authorize=s.dependencies.authorization.resolve;s.dependencies.authorization.resolve=async()=>{const value=await authorize();return {...value,task:{...value.task,allowed_commands:[browserTool]}};};
 const facts:CreationTurnV2["observations"]=[{operation_id:"verified_import",tool:{id:"browser.download",version:"1.0.0"},status:"succeeded",output:{kind:"research_import",resource:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_original",digest:"a".repeat(64)},receipt_digest:"b".repeat(64)}},{operation_id:"verified_publication",tool:{id:"assets.register",version:"1.0.0"},status:"succeeded",output:{status:"published",version:{asset_id:"reference",revision:1,scope:{kind:"global"},digest:"c".repeat(64)},receipt_digest:"d".repeat(64)}}];
 const resources=s.dependencies.resources.resolve;s.dependencies.resources.resolve=async(...args)=>({...await resources(...args),durable_observations:{items:facts,truncated:false}});
 expect(await s.run()).toMatchObject({status:"yielded",reason:"reply"});
 for(let n=2;n<=9;n++)await s.runner.message({task_session_id:id,event_id:`adaptive_note_${n}`,text:n===9?"最新请求：保留现有资源和镜头，不重复下载，准备审批方案":"必须保留角色衣服和已验证参考图 "+n});
 const latest=(await journal.readHead(id))!.event_count-1,originalCount=journal.events.length,originalPrefix=structuredClone(journal.events),summaries:{role:string;text:string}[][]=[];
 Object.assign(s.dependencies.decisions,{summarizeContext:async(input:{entries:{role:string;text:string}[]})=>{summaries.push(input.entries);return {schema_version:1,goal:"Original film",requirements:["Keep the chosen visuals"],decisions:[],open_items:[],next_steps:[]};}});
 const fits=(turn:CreationTurnV2)=>!overflow||turn.messages.length===1;
 Object.assign(s.dependencies.context,{fits,measure:(turn:CreationTurnV2)=>({schema_version:1,input_bytes:fits(turn)?160000:180532,input_tokens_estimate:fits(turn)?80000:90266,input_budget_tokens:90112,utilization:fits(turn) ? .9 : 90266/90112,fits:fits(turn),band:fits(turn)?"compact":"overflow",estimation:"utf8-conservative-v1"})});
 expect(await s.run("after_context_overflow")).toMatchObject({status:"yielded",reason:"reply"});
 expect(summaries).toHaveLength(1);expect(summaries[0]!.filter(entry=>entry.role==="user")).toHaveLength(overflow?8:1);
 const turn=s.turns.at(-1)!;expect(turn.messages).toHaveLength(overflow?1:8);expect(turn.messages.at(-1)!.text).toContain("最新请求");
 expect(turn.context_checkpoint!.through_sequence).toBeLessThan(latest);expect((turn.context_checkpoint!.quoted_constraints??[]).some(quote=>quote.text.includes("keep the chosen visuals"))).toBe(true);
 for(const fact of facts)expect(turn.observations).toContainEqual(fact);expect(turn.observations).toContainEqual(expect.objectContaining({tool:browserTool,output:browser}));
 expect(turn.document).toEqual((await s.sessions.get(id))!.document);expect(s.counts().submits).toBe(0);
 expect(journal.events.slice(0,originalCount)).toEqual(originalPrefix);
 expect((await journal.readHead(id))!.continuation!.model_calls).toBe(2);
});
it('does not replay an uncertain compaction request after restart or submit a creation model call', async () => {
  const s=await setup([reply()]);const journal=await contextTestJournal(s);let summaries=0;
  Object.assign(s.dependencies.decisions,{summarizeContext:async()=>{summaries++;throw Error('connection lost');}});
  for(let n=2;n<=66;n++)await s.runner.message({task_session_id:id,event_id:`uncertain_user_${n}`,text:`Requirement ${n}`});
  expect(await s.run()).toMatchObject({status:'blocked',reason:'context_compaction_unknown'});
  const restarted=new runnerModule.CreationRunner({...s.dependencies,journal:new ContextTestJournal(journal.events)});
  expect(await restarted.run({task_session_id:id,continuation_id:'run_1',model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).toMatchObject({status:'blocked',reason:'context_compaction_unknown'});
  expect(summaries).toBe(1);expect(s.turns).toHaveLength(0);
  expect((await journal.readHead(id))!.continuation!.model_calls).toBe(1);
  expect(projectCreationCurrentWork((await s.sessions.get(id))!, { journal_head: (await journal.readHead(id))! })).toMatchObject({ recoverable_status: { code: "model_result_unknown" } });
});

it('rejects a compaction completed across a correction arriving during time settlement',async()=>{
 const s=await setup([reply()]);const journal=await contextTestJournal(s);let summaries=0,corrected=false;
 Object.assign(s.dependencies,{executionTimePolicy:{schema_version:1,max_active_ms:300000,max_dispatch_ms:60000}});
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>({schema_version:1,goal:++summaries===1?'stale-goal':'fresh-goal',requirements:[],decisions:[],open_items:[],next_steps:[]})});
 for(let n=2;n<=66;n++)await s.runner.message({task_session_id:id,event_id:`race_user_${n}`,text:`Original note ${n}`});
 const append=journal.append.bind(journal);
 journal.append=async(event,expected)=>{const result=await append(event,expected);if(!corrected&&event.payload.type==='execution.time.settle'){corrected=true;await s.runner.message({task_session_id:id,event_id:'correction_during_settle',text:'Change the main goal; preserve the blue coat'});}return result;};
 expect(await s.run()).toMatchObject({status:'yielded',reason:'reply'});
 expect(summaries).toBe(2);
 expect(s.turns[0]!.context_checkpoint?.summary.goal).toBe('fresh-goal');
 expect(s.turns[0]!.messages.at(-1)?.text).toContain('Change the main goal');
 expect(journal.events.filter(e=>e.payload.type==='context.compaction.completed')).toHaveLength(1);
});

it('keeps exact earlier prohibitions even when the model summary omits them',async()=>{
 const s=await setup([reply()]);await contextTestJournal(s);
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>({schema_version:1,goal:'A film',requirements:[],decisions:[],open_items:[],next_steps:[]})});
 await s.runner.message({task_session_id:id,event_id:'original_prohibition',text:'场景是草地。禁止添加字幕，必须保留蓝色外套。'});
 for(let n=3;n<=66;n++)await s.runner.message({task_session_id:id,event_id:`quote_note_${n}`,text:`拍摄备注 ${n}`});
 expect(await s.run()).toMatchObject({status:'yielded',reason:'reply'});
 const checkpoint=s.turns[0]!.context_checkpoint as {quoted_constraints?:{event_id:string;text:string;offset:number}[]};
 expect(checkpoint.quoted_constraints).toEqual(expect.arrayContaining([expect.objectContaining({event_id:'original_prohibition',text:'禁止添加字幕，必须保留蓝色外套。',offset:18})]));
 expect(s.turns[0]!.messages.some(message=>message.text.includes('拍摄备注 66'))).toBe(true);
});

it.each(['success', 'rejected', 'same-size'] as const)('checks for a smaller request after an explicit provider context rejection: %s',async outcome=>{
 const rejection=()=>new ProviderOperationError({adapter:{id:'provider',version:'1.0.0'},code:'UPSTREAM_REJECTED',phase:'submit',provider_id:'fixture',correlation_id:`correlation_${'a'.repeat(26)}`,retryable:false,detail:'context_window_exceeded'});
 const s=await setup([async()=>{throw rejection();},outcome==='rejected'?async()=>{throw rejection();}:reply()]);
 const journal=await contextTestJournal(s);let summaries=0;
 Object.assign(s.dependencies.context,{source:'declared',measure:(turn:CreationTurnV2)=>{
   const bytes=outcome!=='same-size'&&turn.context_checkpoint?1600:2000;
   return {schema_version:1,estimation:'utf8-conservative-v1',input_bytes:bytes,input_tokens_estimate:bytes/2,input_budget_tokens:10000,utilization:bytes/20000,band:'normal',fits:true};
 }});
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>{summaries++;return {schema_version:1,goal:'Film',requirements:['Keep chosen visuals'],decisions:[],open_items:[],next_steps:[]};}});
 for(let n=2;n<=20;n++)await s.runner.message({task_session_id:id,event_id:`provider_limit_note_${n}`,text:`Shot note ${n}`});
 expect(await s.run()).toMatchObject(outcome==='success'?{status:'yielded',reason:'reply'}:{status:'blocked',reason:'provider_context_limit'});
 expect(summaries).toBe(1);
 expect(s.turns).toHaveLength(outcome==='same-size'?1:2);
 if(outcome!=='same-size')expect(s.turns[1]!.context_checkpoint).toBeDefined();
 expect((await journal.readHead(id))!.continuation!.model_calls).toBe(outcome==='same-size'?2:3);
 expect(journal.events.filter(e=>e.payload.type==='model.retry')).toHaveLength(1);
 expect(journal.events.find(e=>e.payload.type==='model.request')?.payload).toMatchObject({context_budget:{source:'declared',input_budget_tokens:10000}});
});

it('keeps the maintenance context retry exhausted when the same review conversation re-enters', async () => {
 const rejection = async () => { throw new ProviderOperationError({
  adapter:{id:'provider',version:'1.0.0'},code:'UPSTREAM_REJECTED',phase:'submit',provider_id:'fixture',
  correlation_id:`correlation_${'a'.repeat(26)}`,retryable:false,detail:'context_window_exceeded',
 }); };
 const s = await setup([review(), rejection, rejection, reply()]);
 Object.assign(s.dependencies.context,{measure:(turn:CreationTurnV2)=>{
  const bytes = turn.context_checkpoint ? 1600 : 2000;
  return {schema_version:1,estimation:'utf8-conservative-v1',input_bytes:bytes,input_tokens_estimate:bytes/2,input_budget_tokens:10000,utilization:bytes/20000,band:'normal',fits:true};
 }});
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>({schema_version:1,goal:'Film',requirements:[],decisions:[],open_items:[],next_steps:[]})});
 for(let n=2;n<=12;n++)await s.runner.message({task_session_id:id,event_id:`maintenance_history_${n}`,text:`Shot note ${n}`});
 expect(await s.run()).toMatchObject({status:'awaiting_review'});
 await s.runner.message({task_session_id:id,event_id:'maintenance_user',text:'Read the assets for this review'});
 expect(await s.run()).toMatchObject({status:'blocked',reason:'provider_context_limit'});
 expect(await s.run()).toMatchObject({status:'blocked',reason:'provider_context_limit'});
 expect(s.turns).toHaveLength(3);
});

it("does not spend a summary on a normal turn with 16 user messages and 34 control notices",async()=>{
 const s=await setup([reply()]),journal=await contextTestJournal(s);
 let summaries=0;
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>{summaries++;throw Error("unexpected_summary");}});
 for(let n=2;n<=16;n++)await s.runner.message({task_session_id:id,event_id:`low_pressure_${n}`,text:`Keep shot ${n}`});
 for(let n=0;n<34;n++){
  const head=(await journal.readHead(id))!;
  await journal.append({schema_version:2,task_session_id:id,event_id:`low_pressure_notice_${n}`,sequence:head.event_count,timestamp:clock.now().toISOString(),document_revision:0,stage:'brief',payload:{type:'control.notice',text:`Host update ${n}`}},head.revision);
 }
 expect(await s.run()).toMatchObject({status:"yielded",reason:"reply"});
 expect(summaries).toBe(0);
 expect(s.turns[0]!.messages.map(m=>m.text)).toContain("Keep shot 2");
});

it("rate limit in optional context compaction pauses without submitting an even larger request",async()=>{
 const s=await setup([reply()]),journal=await contextTestJournal(s);
 const summarizeContext=vi.fn(limitedModel("tokens",60_000));
 Object.assign(s.dependencies.decisions,{summarizeContext});
 for(let n=2;n<=12;n++)await s.runner.message({task_session_id:id,event_id:`summary_limit_${n}`,text:`Keep shot ${n}`});
 const runner=new runnerModule.CreationRunner({...s.dependencies,context:{fits:()=>true,measure:()=>({
  schema_version:1,band:"compact",estimation:"utf8-conservative-v1",fits:true,input_budget_tokens:100000,input_tokens_estimate:85000,input_bytes:170000,utilization:.85,
 })}});
 expect(await runner.run(limitedRun)).toMatchObject({status:"blocked",reason:"context_compaction_failed"});
 expect(journal.events.find(e=>e.payload.type==="context.compaction.failure")?.payload).toMatchObject({
  provider_code:"RATE_LIMITED",unknown:false,rate_limit:{reason:"tokens",retry_after_ms:60_000,model_id:"gpt-6.3-astra",outcome:"paused"},
 });
 expect(summarizeContext).toHaveBeenCalledOnce();
 expect(s.turns).toHaveLength(0);
 expect(journal.head?.continuation?.model_calls).toBe(1);
});
it('pauses the main continuation when compaction fails without replaying the same failed source',async()=>{
 const s=await setup([reply()]);const journal=await contextTestJournal(s);let summaries=0;
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>{summaries++;throw new ProviderOperationError({adapter:{id:'provider',version:'1.0.0'},code:'OUTPUT_INVALID',phase:'submit',provider_id:'fixture',correlation_id:`correlation_${'a'.repeat(26)}`,retryable:false,detail:'invalid_summary'});}});
 for(let n=2;n<=66;n++)await s.runner.message({task_session_id:id,event_id:`failed_summary_note_${n}`,text:`Shot note ${n}`});
 expect(await s.run()).toMatchObject({status:'blocked',reason:'context_compaction_failed'});
 expect((await journal.readHead(id))!.continuation!.status).toBe('yielded');
 expect(await s.run()).toMatchObject({status:'blocked',reason:'context_compaction_failed'});
 expect(summaries).toBe(1);expect(s.turns).toHaveLength(0);
 expect(journal.events.find(event=>event.payload.type==="context.compaction.failure")?.payload).toMatchObject({reason:"invalid_summary",provider_code:"OUTPUT_INVALID"});
});

it('preserves the latest eight original user messages even when host notices follow them',async()=>{
 const s=await setup([reply()]);const journal=await contextTestJournal(s);
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>({schema_version:1,goal:'Film',requirements:[],decisions:[],open_items:[],next_steps:[]})});
 for(let n=2;n<=66;n++)await s.runner.message({task_session_id:id,event_id:`original_user_${n}`,text:`Original user requirement ${n}`});
 for(let n=0;n<8;n++){const head=(await journal.readHead(id))!;await journal.append({schema_version:2,task_session_id:id,event_id:`host_notice_${n}`,sequence:head.event_count,timestamp:clock.now().toISOString(),document_revision:0,stage:'brief',payload:{type:'control.notice',text:`Host update ${n}`}},head.revision);}
 expect(await s.run()).toMatchObject({status:'yielded',reason:'reply'});
 expect(s.turns[0]!.messages.map(message=>message.text)).toContain('Original user requirement 59');
 expect(s.turns[0]!.messages.map(message=>message.text)).toContain('Original user requirement 66');
});

it('rejects a compaction when a document-only revision arrives during time settlement',async()=>{
 const s=await setup([reply()]);const journal=await contextTestJournal(s);let summaries=0,edited=false;
 Object.assign(s.dependencies,{executionTimePolicy:{schema_version:1,max_active_ms:300000,max_dispatch_ms:60000}});
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>({schema_version:1,goal:++summaries===1?'stale-document-goal':'fresh-document-goal',requirements:[],decisions:[],open_items:[],next_steps:[]})});
 for(let n=2;n<=66;n++)await s.runner.message({task_session_id:id,event_id:`document_race_note_${n}`,text:`Original note ${n}`});
 const append=journal.append.bind(journal);
 journal.append=async(event,expected)=>{const result=await append(event,expected);if(!edited&&event.payload.type==='execution.time.settle'){edited=true;const state=(await s.sessions.get(id))!;await s.sessions.reviseDocument({task_session_id:id,expected_revision:state.revision,operation_id:'user_document_correction',document:{...state.document,revision:1}});}return result;};
 expect(await s.run()).toMatchObject({status:'yielded',reason:'reply'});
 expect(summaries).toBe(2);
 expect(s.turns[0]!.context_checkpoint?.summary.goal).toBe('fresh-document-goal');
 expect(journal.events.filter(event=>event.payload.type==='context.compaction.completed')).toHaveLength(1);
});

it('rechecks a document-only correction after deferred compaction host authorization',async()=>{
 const s=await setup([reply()]);const journal=await contextTestJournal(s);let summaries=0,checks=0;
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>({schema_version:1,goal:++summaries===1?'stale-authority-goal':'fresh-authority-goal',requirements:[],decisions:[],open_items:[],next_steps:[]})});
 for(let n=2;n<=66;n++)await s.runner.message({task_session_id:id,event_id:`authority_race_note_${n}`,text:`Original note ${n}`});
 const resolve=s.dependencies.authorization.resolve;
 s.dependencies.authorization.resolve=async(...args)=>{const result=await resolve(...args);if(++checks===2){const state=(await s.sessions.get(id))!;await s.sessions.reviseDocument({task_session_id:id,expected_revision:state.revision,operation_id:'deferred_host_correction',document:{...state.document,revision:1}});}return result;};
 expect(await s.run()).toMatchObject({status:'yielded',reason:'reply'});
 expect(summaries).toBe(2);expect(s.turns[0]!.context_checkpoint?.summary.goal).toBe('fresh-authority-goal');
 expect(journal.events.filter(event=>event.payload.type==='context.compaction.completed')).toHaveLength(1);
});

it('does not adopt a compaction after its original host authority is revoked',async()=>{
 const s=await setup([reply()]);const journal=await contextTestJournal(s);let allowed=true,summaries=0;
 const resolve=s.dependencies.authorization.resolve;
 s.dependencies.authorization.resolve=async(...args)=>{if(!allowed)throw Error('original_context_owner_revoked');return resolve(...args);};
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>{summaries++;allowed=false;return {schema_version:1,goal:'Unadopted summary',requirements:[],decisions:[],open_items:[],next_steps:[]};}});
 for(let n=2;n<=66;n++)await s.runner.message({task_session_id:id,event_id:`revoked_owner_note_${n}`,text:`Original note ${n}`});
 expect((await s.run()).status).toBe('blocked');expect(summaries).toBe(1);
 expect(journal.events.some(event=>event.payload.type==='context.compaction.completed')).toBe(false);
 expect(s.turns).toHaveLength(0);
});

it('sizes compaction batches to the pinned model window rather than only the byte ceiling',async()=>{
 const s=await setup([reply()]);const journal=await contextTestJournal(s);let summaries=0;
 let scheduled=0,delivered=0,starved=false;
 Object.assign(s.dependencies.decisions,{measureCompaction:(input:{entries:unknown[]})=>{if(scheduled!==delivered)starved=true;scheduled++;setTimeout(()=>{delivered++;},0);return {schema_version:1,input_bytes:input.entries.length*1000,input_tokens_estimate:input.entries.length*500,input_budget_tokens:8000,utilization:input.entries.length/16,fits:input.entries.length<=16,band:input.entries.length<=16?'normal':'overflow',estimation:'utf8-conservative-v1'};},summarizeContext:async(input:{entries:unknown[]})=>{summaries++;expect(input.entries.length).toBeLessThanOrEqual(16);return {schema_version:1,goal:'Incremental film history',requirements:[],decisions:[],open_items:[],next_steps:[]};}});
 // With 82 messages, one 16-entry batch still leaves 66 above the hard limit.
 for(let n=2;n<=82;n++)await s.runner.message({task_session_id:id,event_id:`window_batch_${n}`,text:`Original requirement ${n}`});
 expect(await s.run()).toMatchObject({status:'yielded',reason:'reply'});expect(summaries).toBe(2);
 expect(s.turns[0]!.context_checkpoint?.source_count).toBe(32);expect(s.turns[0]!.messages.at(-1)?.text).toBe('Original requirement 82');
 expect((await journal.readHead(id))!.continuation!.model_calls).toBe(3);
 expect(starved).toBe(false);
});

it.each(["creation_execution_model_unavailable:video","creation_speech_voice_unavailable"] as const)("returns pre-admission %s as finite correction feedback and continues without a media dispatch",async reason=>{
 const {CreationExecutionInputFailure}=await import("@onepix/agent-planning");
 const validation={schema_version:1 as const,issues:[{code:"invalid_value" as const,path:["input","speech","voice_id"]}]};
 const feedback=reason==="creation_speech_voice_unavailable"?{reason,validation}:{reason};
 const selected={model_id:"saved-model",profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"configured-provider"};
 const execution_inputs={schema_version:1 as const,provider_snapshot:{id:`provider_snapshot_${"a".repeat(64)}`,digest:"a".repeat(64)},capability_defaults:{video:selected,speech:selected},capability_catalog:[{...selected,alias:"Saved",model_display_name:"Saved model",provider_display_name:"Configured",capabilities:["speech" as const,"video" as const],speech_configuration:{voice_ids:["saved-voice"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false}}]};
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Create with chosen settings",tool,input:{query:"Create"}},async turn=>{
  expect(turn.observations).toContainEqual(expect.objectContaining({tool,status:"failed",output:feedback}));
  expect(turn.execution_inputs).toMatchObject({capability_defaults:{video:selected},capability_catalog:[{speech_configuration:{voice_ids:["saved-voice"]}}]});
  return reply();
 }]);
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"always",description:"Admitted media",idempotency:"keyed",sideEffect:"external-cost",inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>{throw Error("Registry media bypass");}}]);
 const resolve=s.dependencies.resources.resolve;
 s.dependencies.resources.resolve=async(...args)=>({...await resolve(...args),execution_inputs});
 s.dependencies.generation.prepare=async()=>{throw reason==="creation_speech_voice_unavailable"?new CreationExecutionInputFailure(validation,reason):Error(reason);};
 expect(await s.run()).toMatchObject({status:"yielded",reason:"reply"});
 expect(s.counts().submits).toBe(0);expect((await s.sessions.get(id))!.operations).toHaveLength(0);expect(s.turns).toHaveLength(2);
 const events=(await s.journal.page(id,{limit:100})).items;
 expect(events).toContainEqual(expect.objectContaining({payload:expect.objectContaining({type:"action.observation",status:"failed",output:feedback})}));
 expect(events.some(event=>event.payload.type==="action.observation"&&event.payload.status==="unknown")).toBe(false);
});

it("retains finite pre-admission execution input paths in the next model observation without dispatch",async()=>{
 const {CreationExecutionInputFailure}=await import("@onepix/agent-planning");
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Generate",tool,input:{query:"film"}},reply()]);await contextTestJournal(s);
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"always",description:"Original pipeline",idempotency:"keyed",sideEffect:"external-cost",inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>{throw Error("must not dispatch");}}]);
 const validation={schema_version:1 as const,issues:[{code:"invalid_type" as const,path:["input","n_scenes"]}]};
 s.dependencies.generation.prepare=async()=>{throw new CreationExecutionInputFailure(validation);};
 expect(await s.run()).toMatchObject({status:"yielded",reason:"reply"});
 expect(s.turns.at(-1)!.observations).toContainEqual(expect.objectContaining({status:"failed",output:{reason:"creation_execution_input_invalid",validation}}));
 expect(s.counts().submits).toBe(0);expect((await s.sessions.get(id))!.operations).toEqual([]);
});
it("keeps an existing dispatched ledger unknown when finite input correction facts arrive during recovery",async()=>{
 const {CreationExecutionInputFailure}=await import("@onepix/agent-planning");
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Generate",tool,input:{query:"film"}}]);
 s.dependencies.registry=new AgentCommandRegistry([{...tool,approval:"always",description:"Original pipeline",idempotency:"keyed",sideEffect:"external-cost",inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>{throw Error("must not dispatch");}}]);
 expect((await s.run()).status).toBe("running");
 const validation={schema_version:1 as const,issues:[{code:"custom" as const,path:["input","template_params"]}]};
 s.dependencies.operations.execute=async()=>{throw new CreationExecutionInputFailure(validation);};
 expect(await s.run()).toMatchObject({status:"unknown",reason:"operation_pending"});
 const events=(await s.dependencies.journal.page(id,{limit:100})).items;
 expect(events).toContainEqual(expect.objectContaining({payload:expect.objectContaining({type:"action.observation",status:"unknown",output:{reason:"creation_execution_input_invalid",validation}})}));
 expect(s.counts().submits).toBe(1);expect(s.turns).toHaveLength(1);expect((await s.sessions.get(id))!.operations[0]!.status).toBe("running");
});


it.each([
 {input:{schema_version:1,text:"private rejected prompt",n_scenes:1,template_params:{"private dictionary name":"private dictionary value"}},path:["kind"]},
 {input:{kind:"standard"},path:["input"]},
])("returns finite command envelope validation at $path before admission and lets the model correct it",async({input,path})=>{
 const {createPipelineCommandDefinition}=await import("../src/pipeline-command.js");
 const pipeline={id:"pipeline.execute",version:"1.0.0"};
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Generate",tool:pipeline,input:JSON.parse(JSON.stringify(input))},reply()]);await contextTestJournal(s);
 s.dependencies.registry=new AgentCommandRegistry([createPipelineCommandDefinition({start:async()=>{throw Error("registry must not dispatch");}})]);
 const original=s.dependencies.authorization.resolve;
 s.dependencies.authorization.resolve=async()=>{const context=await original();return {...context,task:{...context.task,allowed_commands:[pipeline]},approval:{...context.approval,approved_commands:[pipeline]}};};
 s.dependencies.generation.prepare=async()=>{throw Error("must reject before generation admission");};
 expect(await s.run()).toMatchObject({status:"yielded",reason:"reply"});
 const validation={schema_version:1,issues:[path[0]==="input"?{code:"invalid_type",path,expected_type:"object"}:{code:"custom",path}]};
 const proposal=(await s.dependencies.journal.page(id,{limit:100})).items.find(event=>event.payload.type==="model.decision"&&event.payload.decision.type==="command")!;
 expect(s.turns.at(-1)!.observations).toContainEqual(expect.objectContaining({status:"failed",output:{reason:"creation_execution_input_invalid",validation,failed_command_proposal:{history_tool:"creation.history.read",event_sequence:proposal.sequence,decision_event_id:proposal.event_id}}}));
 const output=s.turns.at(-1)!.observations[0]!.output;
 expect(JSON.stringify(output)).not.toMatch(/private rejected prompt|private dictionary|Invalid input|ZodError/);
 expect(s.counts().submits).toBe(0);expect((await s.sessions.get(id))!.operations).toEqual([]);expect(s.turns).toHaveLength(2);
});


it.each([false,true])("observes an unknown model failure without changing its reservation or retry authority when observer throws=%s",async throws=>{
 let ticks=0;
 const original=new ProviderOperationError({adapter:{id:"fixture-text",version:"1.0.0"},code:"NETWORK_UNAVAILABLE",correlation_id:`correlation_${"a".repeat(26)}`,detail:"private provider payload and prompt",phase:"submit",provider_id:"fixture-provider",retryable:true});
 const s=await setup([async()=>{ticks=1000;throw original;},reply()]);await contextTestJournal(s);
 const observed:{error:unknown;stage:unknown}[]=[];
 const runner=new runnerModule.CreationRunner({...s.dependencies,executionTimePolicy:{schema_version:1,max_active_ms:null,max_dispatch_ms:300000},activeTimeClock:{now:()=>ticks},recordFailure:(error,stage)=>{observed.push({error,stage});if(throws)throw Error("private observer failure");}});
 const run=()=>runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal});
 expect(await run()).toEqual({status:"unknown",reason:"model_reply_unknown"});
 expect(observed).toEqual([{error:original,stage:"model"}]);
 const before=await s.dependencies.journal.readHead(id);
 expect(before!.continuation).toMatchObject({model_calls:1,execution_time:{charged_ms:300000,policy:{max_active_ms:null,max_dispatch_ms:300000},reservations:[{reserved_ms:300000}]}});
 expect(before!.continuation!.execution_time!.reservations[0]).not.toHaveProperty("elapsed_ms");expect(before!.continuation!.active_request).toBeDefined();
 expect(await run()).toEqual({status:"unknown",reason:"model_reply_unknown"});
 expect(await s.dependencies.journal.readHead(id)).toEqual(before);expect(s.turns).toHaveLength(1);expect(observed).toHaveLength(1);expect(s.counts()).toEqual({reads:0,submits:0});
 const events=(await s.dependencies.journal.page(id,{limit:100})).items;
 expect(events.filter(event=>event.payload.type==="model.unknown")).toHaveLength(1);expect(events.some(event=>event.payload.type==="model.failure"||event.payload.type==="model.retry"||event.payload.type==="execution.time.settle")).toBe(false);expect(JSON.stringify(events)).not.toMatch(/private provider|private observer/);
});

it.each(["user","continue"] as const)("retries a known failed identical summary only once after a fresh durable %s grant",async kind=>{
 const s=await setup([reply()]),journal=await contextTestJournal(s);let summaries=0;const failures:{stage:string|undefined}[]=[];
 Object.assign(s.dependencies,{recordFailure:(_error:unknown,stage?:string)=>failures.push({stage})});
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>{summaries++;throw new ProviderOperationError({adapter:{id:"provider",version:"1.0.0"},code:"OUTPUT_INVALID",phase:"decode",provider_id:"fixture",correlation_id:`correlation_${"a".repeat(26)}`,retryable:false,detail:"provider_output_incomplete"});}});
 for(let n=2;n<=66;n++)await s.runner.message({task_session_id:id,event_id:`summary_grant_note_${n}`,text:`Shot note ${n}`});
 expect(await s.run()).toMatchObject({status:"blocked",reason:"context_compaction_failed"});
 expect(summaries).toBe(1);
 const head=journal.head!,state=(await s.sessions.get(id))!,event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:"fresh_summary_grant",sequence:head.event_count,timestamp:clock.now().toISOString(),stage:state.session.current_stage,document_revision:state.document.revision,payload:kind==="user"?{type:"user.message",text:"Continue the original task"}:{type:"control.notice",text:"Continue creation: exact original user command"}});
 await journal.append(event,head.revision);
 const run={task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal,...(kind==="continue"?{context_retry:{event_id:event.event_id,type:"control.notice" as const,text:event.payload.type==="control.notice"?event.payload.text:""}}:{})};
 expect(await s.runner.run(run)).toMatchObject({status:"blocked",reason:"context_compaction_failed"});expect(summaries).toBe(2);
 expect(await s.runner.run(run)).toMatchObject({status:"blocked",reason:"context_compaction_failed"});expect(summaries).toBe(2);
 expect(failures).toEqual([{stage:"compaction"},{stage:"compaction"}]);
 expect(journal.events.filter(event=>event.payload.type==="context.compaction.request")).toHaveLength(2);expect(journal.head!.continuation!.model_calls).toBe(2);expect(s.turns).toHaveLength(0);
});
it("does not let a fresh explicit grant replay an unknown summary or an automatic notice replay a known failed summary",async()=>{
 for(const unknown of [true,false]){
  const s=await setup([reply()]),journal=await contextTestJournal(s);let summaries=0;
  Object.assign(s.dependencies.decisions,{summarizeContext:async()=>{summaries++;if(unknown)throw Error("connection lost");throw new ProviderOperationError({adapter:{id:"provider",version:"1.0.0"},code:"OUTPUT_INVALID",phase:"decode",provider_id:"fixture",correlation_id:`correlation_${"a".repeat(26)}`,retryable:false,detail:"invalid_summary"});}});
  for(let n=2;n<=66;n++)await s.runner.message({task_session_id:id,event_id:`unknown_summary_note_${n}`,text:`Note ${n}`});
  await s.run();const head=journal.head!,state=(await s.sessions.get(id))!;
  const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:"later_summary_event",sequence:head.event_count,timestamp:clock.now().toISOString(),stage:state.session.current_stage,document_revision:state.document.revision,payload:unknown?{type:"user.message",text:"Please continue now"}:{type:"control.notice",text:"Creation capability unavailable: context_compaction_failed"}});await journal.append(event,head.revision);
  await s.runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal,...(unknown?{context_retry:{event_id:event.event_id,type:"user.message" as const,text:"Please continue now"}}:{})});
  expect(summaries).toBe(1);expect((await journal.readHead(id))!.continuation!.model_calls).toBe(1);
 }
});

it("retains the observed resource contracts and source handles when essential context already exceeds the optional-history target",async()=>{
 const refs={sources:{id:"resources.author.sources",version:"1.0.0"},author:{id:"resources.author",version:"1.0.0"}};
 const handle=`source_${"a".repeat(64)}`;
 const describe={id:"creation.tools.describe",version:"1.0.0",description:"Read an exact tool schema",approval:"never",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({tool:z.object({id:z.string(),version:z.string()})}),outputSchema:z.object({descriptor:z.object({tool:z.object({id:z.string(),version:z.string()}),input_schema:z.unknown()})}),execute:async(input:{tool:{id:string;version:string}})=>({descriptor:{tool:input.tool,input_schema:{type:"object"}}})} satisfies AgentCommandDefinition<any,any>;
 const sources={...describe,...refs.sources,description:"List exact source handles",inputSchema:z.object({}),outputSchema:z.object({items:z.array(z.object({handle:z.string()}))}),execute:async()=>({items:[{handle}]})} satisfies AgentCommandDefinition<any,any>;
 const command=(target:{id:string;version:string},input:Extract<CreationDecisionV2,{type:"command"}>["input"]):CreationDecisionV2=>({schema_version:2,type:"command",assistant_message:"Read required contract",tool:{id:target.id,version:target.version},input});
 const s=await setup([command(describe,{tool:refs.sources}),command(refs.sources,{}),command(describe,{tool:refs.author}),reply()],undefined,undefined,[describe,sources]);
 const runner=new runnerModule.CreationRunner({...s.dependencies,context:{fits:()=>true,measure:()=>({schema_version:1,band:"compact",estimation:"utf8-conservative-v1",fits:true,input_budget_tokens:100000,input_tokens_estimate:85000,input_bytes:170000,utilization:.85})}});
 expect(await runner.run({task_session_id:id,continuation_id:"pressure",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).toMatchObject({reason:"reply"});
 expect(s.turns[3]!.observations).toEqual(expect.arrayContaining([
  expect.objectContaining({tool:refs.sources,output:{items:[{handle}]}}),
  expect.objectContaining({tool:{id:describe.id,version:describe.version},output:{descriptor:{tool:refs.sources,input_schema:{type:"object"}}}}),
  expect.objectContaining({tool:{id:describe.id,version:describe.version},output:{descriptor:{tool:refs.author,input_schema:{type:"object"}}}}),
 ]));
});

it("retains a successful resource status read after a subsequent schema read under context pressure",async()=>{
 const ref={kind:"knowledge",id:"summary",scope:{kind:"global"},revision:0,digest:"a".repeat(64)};
 const output={status:"ok",value:{metadata:{ref},state:{ref,state_revision:4}}};
 const get={id:"resources.get",version:"1.0.0",description:"Read current metadata",approval:"never",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({}),outputSchema:z.unknown(),execute:async()=>output} satisfies AgentCommandDefinition<any,any>;
 const describe={...get,id:"creation.tools.describe",execute:async()=>({descriptor:{tool:{id:"resources.author.sources",version:"1.0.0"},input_schema:{type:"object"}}})} satisfies AgentCommandDefinition<any,any>;
 const command=(tool:{id:string;version:string}):CreationDecisionV2=>({schema_version:2,type:"command",assistant_message:"Read prerequisite",tool:{id:tool.id,version:tool.version},input:{}});
 const s=await setup([command(get),command(describe),reply()],undefined,undefined,[get,describe]);
 const runner=new runnerModule.CreationRunner({...s.dependencies,context:{fits:()=>true,measure:()=>({schema_version:1,band:"compact",estimation:"utf8-conservative-v1",fits:true,input_budget_tokens:100000,input_tokens_estimate:85000,input_bytes:170000,utilization:.85})}});
 expect(await runner.run({task_session_id:id,continuation_id:"resource-pressure",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).toMatchObject({reason:"reply"});
 expect(s.turns[2]!.observations).toContainEqual(expect.objectContaining({tool:{id:get.id,version:get.version},output}));
});
it("lets an execution heartbeat run between optional context admission checks without dropping evidence",async()=>{
 const command=(query:string):CreationDecisionV2=>({schema_version:2,type:"command",assistant_message:"Read source",tool,input:{query}});
 const s=await setup([command("first source"),command("second source"),reply()]);
 let armed=false,heartbeat=false,packedAfterHeartbeat=false;
 let timer:ReturnType<typeof setTimeout>|undefined;
 const runner=new runnerModule.CreationRunner({...s.dependencies,context:{fits:turn=>{
  if(s.counts().reads===2){
   if(!armed){armed=true;timer=setTimeout(()=>{heartbeat=true;},0);}
   if(turn.observations.length===2)packedAfterHeartbeat=heartbeat;
  }
  return true;
 }}});
 try {
  expect(await runner.run({task_session_id:id,continuation_id:"heartbeat",model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).toMatchObject({reason:"reply"});
  expect(s.turns[2]!.observations).toHaveLength(2);
  expect(packedAfterHeartbeat).toBe(true);
  expect(s.counts()).toEqual({reads:2,submits:0});
 } finally {if(timer!==undefined)clearTimeout(timer);}
});

it("stops a cancelled context packing pass before a model request without reporting context overflow",async()=>{
 const command=(query:string):CreationDecisionV2=>({schema_version:2,type:"command",assistant_message:"Read source",tool,input:{query}});
 const s=await setup([command("first source"),command("second source"),reply()]),controller=new AbortController();
 let armed=false;let timer:ReturnType<typeof setTimeout>|undefined;
 const runner=new runnerModule.CreationRunner({...s.dependencies,context:{fits:()=>{if(s.counts().reads===2&&!armed){armed=true;timer=setTimeout(()=>controller.abort(Error("context_packing_cancelled")),0);}return true;}}});
 try {
  expect(await runner.run({task_session_id:id,continuation_id:"cancel_packing",model_call_limit:10,tool_call_limit:10,signal:controller.signal})).toMatchObject({reason:"context_packing_cancelled"});
  expect(s.turns).toHaveLength(2);
  const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>{events.push(event);});
  expect(events.some(event=>event.payload.type==="continuation.yield"&&event.payload.reason==="context_limit")).toBe(false);
 } finally {if(timer!==undefined)clearTimeout(timer);}
});

it.each([false,true])("relieves measured essential tool-schema pressure before compaction without replaying calls, unknown=%s",async unknown=>{
 const s=await setup([{schema_version:2,type:"command",assistant_message:"Read exact schema",tool,input:{query:"contract"}},async()=>{if(unknown)throw Error("lost original model result");return reply();}]);
 const journal=await contextTestJournal(s),describe={id:"creation.tools.describe",version:"1.0.0"};let reads=0,summaries=0;
 const exact={exact_schema:"Current exact contract ".repeat(850)};
 const definitions=[{...tool,approval:"never" as const,description:"Read exact contract",idempotency:"safe" as const,sideEffect:"local-read" as const,inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>{reads++;return exact;}},
  {id:describe.id,version:describe.version,approval:"never" as const,description:"Describe allowed inputs",idempotency:"safe" as const,sideEffect:"local-read" as const,inputSchema:z.object({tool:z.string()}),outputSchema:z.unknown(),execute:async()=>{throw Error("No speculative schema lookup");}}];
 s.dependencies.registry=new AgentCommandRegistry(definitions);const authorize=s.dependencies.authorization.resolve;
 s.dependencies.authorization.resolve=async()=>{const current=await authorize();return {...current,task:{...current.task,allowed_commands:[tool,describe]}};};
 const fits=(turn:CreationTurnV2)=>!turn.observations.length||turn.tools.every(row=>row.tool.id===describe.id||row.schema_state==="deferred");
 s.dependencies.context.fits=fits;
 Object.assign(s.dependencies.context,{measure:(turn:CreationTurnV2)=>({schema_version:1,input_bytes:fits(turn)?120000:184000,input_tokens_estimate:fits(turn)?60000:92000,input_budget_tokens:90112,utilization:fits(turn)?.67:1.02,fits:fits(turn),band:fits(turn)?"normal":"overflow",estimation:"utf8-conservative-v1"})});
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>{summaries++;throw Error("Schema pressure must not charge a summary");}});
 expect(await s.run()).toMatchObject(unknown?{status:"unknown"}:{status:"yielded",reason:"reply"});
 expect(s.turns).toHaveLength(2);expect(reads).toBe(1);expect(summaries).toBe(0);expect(s.counts().submits).toBe(0);
 expect(s.turns[1]!.observations).toContainEqual(expect.objectContaining({tool,status:"succeeded",output:exact}));
 expect(s.turns[1]!.document).toEqual(s.turns[0]!.document);expect(s.turns[1]!.resource_catalog).toEqual(s.turns[0]!.resource_catalog);
 expect(s.turns[1]!.tools.find(row=>row.tool.id===tool.id)?.schema_state).toBe("deferred");expect(s.turns[1]!.tools.find(row=>row.tool.id===describe.id)?.schema_state).toBeUndefined();
 expect(s.turns[1]!.remaining_model_calls).toBe(9);expect(journal.events.some(event=>event.payload.type==="context.compaction.request")).toBe(false);
 if(unknown){expect((await s.run()).status).toBe("unknown");expect(s.turns).toHaveLength(2);expect(reads).toBe(1);}
});
it.each([false,true])("fails closed when essential context still overflows without dropping authority, describe=%s",async hasDescribe=>{
 const s=await setup([reply()]),journal=await contextTestJournal(s),describe={id:"creation.tools.describe",version:"1.0.0"};
 if(hasDescribe){
  s.dependencies.registry=new AgentCommandRegistry([tool,describe].map(ref=>({...ref,approval:"never" as const,description:"Original allowed command",idempotency:"safe" as const,sideEffect:"local-read" as const,inputSchema:z.object({query:z.string()}),outputSchema:z.unknown(),execute:async()=>{throw Error("Context measurement cannot execute");}})));
  const authorize=s.dependencies.authorization.resolve;s.dependencies.authorization.resolve=async()=>{const current=await authorize();return {...current,task:{...current.task,allowed_commands:[tool,describe]}};};
 }
 const seen:CreationTurnV2[]=[];let summaries=0;
 Object.assign(s.dependencies.context,{fits:()=>false,measure:(turn:CreationTurnV2)=>{seen.push(turn);return {schema_version:1,input_bytes:200000,input_tokens_estimate:100000,input_budget_tokens:90112,utilization:1.1,fits:false,band:"overflow",estimation:"utf8-conservative-v1"};}});
 Object.assign(s.dependencies.decisions,{summarizeContext:async()=>{summaries++;throw Error("No older eligible history");}});
 expect(await s.run()).toMatchObject({status:"blocked",reason:"context_limit"});expect(s.turns).toHaveLength(0);expect(summaries).toBe(0);expect(s.counts().submits).toBe(0);
 expect(journal.head!.continuation!.model_calls).toBe(0);expect(seen).toHaveLength(hasDescribe?2:1);expect(seen.at(-1)!.document).toEqual(seen[0]!.document);expect(seen.at(-1)!.messages).toEqual(seen[0]!.messages);
 expect(seen.at(-1)!.tools.find(row=>row.tool.id===tool.id)?.schema_state).toBe(hasDescribe?"deferred":undefined);
});

it.each(["caller","dispatch_timer","adapter_or_internal"] as const)("observes %s abort flags without changing an unknown model reservation",async source=>{
 const caller=new AbortController();
 const s=await setup([async()=>{if(source==="caller")caller.abort();if(source==="dispatch_timer")await new Promise(resolve=>setTimeout(resolve,10));throw new DOMException("private model abort reason","AbortError");}]);
 const journal=await contextTestJournal(s),observed:unknown[]=[];
 const runner=new runnerModule.CreationRunner({...s.dependencies,executionTimePolicy:{schema_version:1,max_active_ms:null,max_dispatch_ms:source==="dispatch_timer"?1:300000},recordFailure:(error,stage,facts)=>observed.push({error,stage,facts})});
 expect(await runner.run({task_session_id:id,continuation_id:"run_1",model_call_limit:10,tool_call_limit:10,signal:caller.signal})).toEqual({status:"unknown",reason:"model_reply_unknown"});
 expect(observed).toMatchObject([{stage:"model",facts:{caller_aborted:source==="caller",dispatch_aborted:source!=="adapter_or_internal"}}]);
 expect(journal.head!.continuation).toMatchObject({status:"active",model_calls:1,active_request:{status:"unknown"},execution_time:{charged_ms:source==="dispatch_timer"?1:300000}});
 expect(journal.events.some(event=>["model.retry","model.failure","execution.time.settle","continuation.finish"].includes(event.payload.type))).toBe(false);
 expect(JSON.stringify(journal.events)).not.toContain("private model abort reason");
});

it('closes repeated successful reads in a nested conversation without changing the yielded outer allowance',async()=>{
 const command={schema_version:2 as const,type:'command' as const,assistant_message:'Read the same historical page',tool,input:{query:'unchanged reference'}};
 const s=await setup([review(),command,command,command,reply()]);await s.run();
 const before=(await s.journal.readHead(id))!.continuation!,runner=new runnerModule.CreationRunner({...s.dependencies,maxNoProgressRetries:1});
 await runner.message({task_session_id:id,event_id:'read-original-proposal',text:'Read the original rejected proposal before explaining it'});
 await expect(runner.run({task_session_id:id,continuation_id:'run_1',model_call_limit:10,tool_call_limit:10,signal:new AbortController().signal})).resolves.toMatchObject({status:'blocked',reason:'repeated_success_no_progress'});
 const after=(await s.journal.readHead(id))!.continuation!;
 expect(after.conversation).toBeUndefined();expect(after.status).toBe('yielded');expect(after.model_call_limit).toBe(before.model_call_limit);expect(after.tool_call_limit).toBe(before.tool_call_limit);expect(s.counts().submits).toBe(0);
 expect((await s.sessions.get(id))!.session.phase).toBe('awaiting_review');
});

it('locates a rejected pipeline proposal without copying its full input into the failure observation',async()=>{
 const pipelineTool={id:'pipeline.execute',version:'1.0.0',approval:'never',idempotency:'safe',sideEffect:'local-read',description:'Validate native proposal',inputSchema:z.object({original:z.string()}),outputSchema:z.object({}),execute:async()=>{throw Error('creation_continuity_native:invariants_missing');}} satisfies AgentCommandDefinition<unknown,unknown>;
 const command={schema_version:2 as const,type:'command' as const,assistant_message:'Prepare',tool:{id:pipelineTool.id,version:pipelineTool.version},input:{original:'保留原文'.repeat(4000)}};
 const s=await setup([command,reply()],undefined,undefined,[pipelineTool]);expect(await s.run()).toMatchObject({reason:'reply'});
 const events:CreationJournalEventV2[]=[];await s.journal.visit(id,event=>{events.push(event);});
 const proposal=events.find(event=>event.payload.type==='model.decision'&&event.payload.decision.type==='command')!,failure=events.find(event=>event.payload.type==='action.observation'&&event.payload.status==='failed')!;
 expect(failure.payload).toMatchObject({output:{reason:'creation_continuity_native:invariants_missing',failed_command_proposal:{history_tool:'creation.history.read',event_sequence:proposal.sequence,decision_event_id:proposal.event_id}}});
 expect(JSON.stringify(failure).length).toBeLessThan(2000);expect(s.counts().submits).toBe(0);
});

it('hashes the current work reference with the same JSON semantics as the native initializer',async()=>{
 const s=await setup([reply()]),read=s.dependencies.sessions.get.bind(s.dependencies.sessions);
 vi.spyOn(s.dependencies.sessions,'get').mockImplementation(async task=>{const state=await read(task);if(state?.document.work_kind==='video')state.document.shots[0]!.caption_timing=undefined;return state;});
 expect(await s.run()).toMatchObject({reason:'reply'});const turn=s.turns[0]!;
 expect(turn.current_work_ref?.digest).toBe(createHash('sha256').update(canonicalCreationValue(turn.document)).digest('hex'));
});

it("passes the observed search disposition to the next decision without silently retrying the original search",async()=>{
 const search={id:"web.search",version:"1.0.0"};
 const execute=vi.fn(async()=>{throw Error("research_search_result_unavailable");});
 const definition:AgentCommandDefinition<unknown,unknown>={...search,description:"Read public references",approval:"never",idempotency:"safe",sideEffect:"local-read",inputSchema:z.object({}),outputSchema:z.object({}),execute};
 const command:CreationDecisionV2={schema_version:2,type:"command",assistant_message:"Find a source",tool:search,input:{}};
 const s=await setup([command,reply()],undefined,undefined,[definition]);
 expect(await s.run()).toMatchObject({reason:"reply"});
 expect(s.turns.at(-1)?.observations.at(-1)).toMatchObject({tool:search,status:"failed",disposition:"search_result_unavailable"});
 expect(execute).toHaveBeenCalledOnce();
});
