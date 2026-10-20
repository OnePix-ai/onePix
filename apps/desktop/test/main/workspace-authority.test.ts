import { expect, it } from "vitest";
import { assertWorkspaceJournalAction } from "../../src/main/workspace-authority.js";

it.each(["user.message", "control.notice"])("authenticates original action input and rejects newer %s before workspace effects", (controlType) => {
  const command = { schema_version: 1, root_id: "root_global", operation: "read", path: "brief.txt", offset: 0, length: 5 };
  const events = [
    { sequence: 0, event_id: "request", payload: { type: "model.request" } },
    { sequence: 1, event_id: "decision", payload: { type: "model.decision", request_event_id: "request", decision: { type: "command", tool: { id: "workspace.read", version: "1.0.0" }, input: command } } },
    { sequence: 2, event_id: "action", document_revision: 4, stage: "script", payload: { type: "action.intent", decision_event_id: "decision", operation_id: "original" } },
  ];
  const state = { document: { revision: 4 }, session: { current_stage: "script", phase: "working" } };
  const head = { continuation: { status: "active", active_action: { event_id: "action", operation_id: "original" }, active_decision: { event_id: "decision" } } };
  expect(assertWorkspaceJournalAction({ action_id: "action", command }, events as never, state as never, head as never, "execute").payload.operation_id).toBe("original");
  expect(() => assertWorkspaceJournalAction({ action_id: "action", command: { ...command, path: "secret.txt" } }, events as never, state as never, head as never, "execute")).toThrow("workspace_action_mismatch");
  expect(() => assertWorkspaceJournalAction({ action_id: "action", command }, [...events, { sequence: 3, event_id: "new-user", payload: { type: controlType } }] as never, state as never, head as never, "commit")).toThrow("workspace_action_stale");
});

it.each(["awaiting_review","completed"] as const)("authenticates a nested file command at %s without granting a stale work or message",async phase=>{
 const {createHash}=await import("node:crypto"),{canonicalCreationValue,CreationSessionService}=await import("@onepix/application"),{creationFixture}=await import("../../../../packages/application/test/creation-fixture.js"),{creationJournalEventSchema,reduceCreationJournal}=await import("@onepix/agent-contracts"),{catalogFixture}=await import("../../../../packages/agent-contracts/test/creation-catalog-fixture.js");
 const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),id=`task_session_${"a".repeat(26)}`;
 let state:import("@onepix/application").CreationStateV2|undefined;
 const sessions=new CreationSessionService({store:{get:async()=>state,getDocument:async()=>state?.document,save:async value=>{state=value;return true;}},clock:{now:()=>new Date("2026-10-05T00:00:00Z")}});
 await sessions.create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
 if(phase==="awaiting_review")await sessions.submitReview({task_session_id:id,operation_id:"pending",expected_revision:0,stage:"brief",document_revision:0,artifacts:[],summary:"Review"});else{state!.session.phase="completed";state!.session.current_stage="final";}
 let head:import("@onepix/agent-contracts").CreationJournalHeadV2|undefined;const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];
 const append=(payload:unknown)=>{const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`e${events.length}`,sequence:events.length,timestamp:"2026-10-05T00:00:00Z",stage:state!.session.current_stage,document_revision:0,payload});head=reduceCreationJournal(head,event);events.push(event);return event;};
 append({type:"continuation.start",continuation_id:"original",model_call_limit:5,tool_call_limit:5});append({type:"continuation.yield",continuation_id:"original",reason:"review"});const message=append({type:"user.message",text:"Read the original brief."});
 append({type:"conversation.start",continuation_id:"original",conversation_id:"conversation",binding:{message_event_id:message.event_id,message_sequence:message.sequence,message_digest:hash(message),state_revision:state!.revision,work_digest:hash(state!.document),scope_digest:hash({scope:"global",project_id:null}),review_digest:hash(state!.session.pending_review??null),policy_digest:hash(state!.session.execution_policy),model_digest:hash("pinned model"),phase}});
 const command={schema_version:1,root_id:"root_global",operation:"read",path:"brief.txt",offset:0,length:5};
 const request=append({type:"model.request",continuation_id:"original",conversation_id:"conversation",resource_catalog:catalogFixture(0),applied_resources:[]});
 const decision=append({type:"model.decision",continuation_id:"original",conversation_id:"conversation",request_event_id:request.event_id,decision:{schema_version:2,type:"command",assistant_message:"Read requested file",tool:{id:"workspace.read",version:"1.0.0"},input:command}});
 const action=append({type:"action.intent",continuation_id:"original",conversation_id:"conversation",decision_event_id:decision.event_id,operation_id:"original_file_read"});
 expect(assertWorkspaceJournalAction({action_id:action.event_id,command},events,state!,head,"execute").payload.operation_id).toBe("original_file_read");
 const changed=structuredClone(state!);changed.document.brief.title="Other work";expect(()=>assertWorkspaceJournalAction({action_id:action.event_id,command},events,changed,head,"commit")).toThrow();
 append({type:"user.message",text:"Stop"});expect(()=>assertWorkspaceJournalAction({action_id:action.event_id,command},events,state!,head,"execute")).toThrow();
 expect(assertWorkspaceJournalAction({action_id:action.event_id,command},events,state!,head,"lookup").payload.operation_id).toBe("original_file_read");
});
