import type { TaskConversationEventV1 } from "@onepix/domain";
import { describe, expect, it } from "vitest";
import { projectTaskConversation, type TaskConversationTurn } from "../../src/renderer/src/features/tasks/task-conversation-turns.js";
import { taskConversationTiming } from "../../src/renderer/src/features/tasks/task-conversation-timing.js";
import { currentOperationEvents, operationBlocksHandoff } from "../../src/renderer/src/features/tasks/conversation-operations.js";

const id = `task_session_${"a".repeat(26)}`;
const stamp = (milliseconds: number) => new Date(milliseconds).toISOString();
type Payload = TaskConversationEventV1["payload"];
const reply: Payload = { type: "assistant.reply", decision: "continue", message: "Done", rolling_summary: "", rolling_summary_revision: 1 };
const running: Payload = { type: "creation.stage", label: "Working", status: "running", review: false };
const paused: Payload = { type: "creation.stage", label: "Paused", status: "yielded", review: false };
function event(sequence: number, milliseconds: number, payload: Payload): TaskConversationEventV1 {
  return { schema_version: 1, task_session_id: id, event_id: `task_session_event_${sequence.toString().padStart(26, "0")}`, sequence, timestamp: stamp(milliseconds), payload };
}
function turn(items: TaskConversationEventV1[] = []): TaskConversationTurn {
  return projectTaskConversation([event(0, 0, { type: "user.message", message: "Create a film" }), ...items])[0]!;
}

describe("taskConversationTiming", () => {
  it("keeps collaboration receipts from pausing the parent clock or settling the parent operation",()=>{
    const creation={event_id:"first",stage:"brief" as const,document_revision:2,action_event_id:"group.1"};
    const parent={...event(1,500,running),creation};
    const child={...event(2,1200,{...running,status:"failed",collaboration:{
      role:"editor",round:1,task:"Check cut",tools:[],status:"failed",
    }}),creation:{...creation,event_id:"second"}};
    const withheld={...event(3,1700,{...running,label:"Collaboration progress",status:"unknown"}),
      creation:{...creation,event_id:"third"}};
    const current=turn([parent,child,withheld]);
    expect(taskConversationTiming(current,{active:true,now:2100})).toEqual({elapsedMs:2100,live:true});
    expect(currentOperationEvents(current.items).filter(operationBlocksHandoff)).toEqual([parent]);
  });
  it("freezes an inactive response at its last event rather than the current clock", () => {
    expect(taskConversationTiming(turn([event(1, 500, running), event(2, 2500, reply)]), { active: false, now: 60000 }))
      .toEqual({ elapsedMs: 2500, live: false });
  });

  it("counts a live interval from the original send without resetting at repeated running events", () => {
    const current = turn([event(1, 500, running), event(2, 2000, { type: "process.activity", kind: "planning", status: "running", item_count: 0 })]);
    expect(taskConversationTiming(current, { active: true, now: 4500 })).toEqual({ elapsedMs: 4500, live: true });
    expect(taskConversationTiming(current, { active: true, now: 6500 })).toEqual({ elapsedMs: 6500, live: true });
  });

  it.each([
    paused,
    { ...paused, status: "completed", review: true },
    { ...paused, status: "cancelled" },
    { ...paused, status: "unknown" },
    { ...paused, status: "failed" },
    { type: "assistant.failure", stage: "conversation", code: "WORKFLOW_FAILED", retryable: true },
    { type: "process.activity", kind: "planning", status: "failed", item_count: 0 },
    { type: "plan.linked", agent_session_id: `agt_${"a".repeat(32)}`, request_sequence: 0 },
    ...(["conversation_interrupted", "planning_failed", "planning_interrupted", "process_unavailable", "creation_no_progress", "task_cancelled"] as const).map(notice => ({ type: "system.notice" as const, notice })),
  ] satisfies Payload[])("does not count waiting or a later narrative reply after terminal event %j", terminal => {
    const current = turn([event(1, 500, running), event(2, 2000, terminal), event(3, 60000, reply)]);
    expect(taskConversationTiming(current, { active: false, now: 90000 })).toEqual({ elapsedMs: 2000, live: false });
    expect(taskConversationTiming(current, { active: true, now: 90000 })).toEqual({ elapsedMs: 2000, live: false });
  });

  it.each([
    running,
    { type: "process.activity", kind: "decision", status: "running", item_count: 0 },
    { type: "run.linked", source: "agent", task_id: "task_original" },
  ] satisfies Payload[])("accumulates only processing intervals when a later event restarts work: %j", restart => {
    const current = turn([event(1, 2000, paused), event(2, 10000, restart), event(3, 13000, reply)]);
    expect(taskConversationTiming(current, { active: false, now: 60000 })).toEqual({ elapsedMs: 5000, live: false });
    expect(taskConversationTiming(current, { active: true, now: 15000 })).toEqual({ elapsedMs: 7000, live: true });
  });

  it("does not stop at ordinary completed actions or intermediate assistant narration", () => {
    const current = turn([event(1, 1000, running), event(2, 2000, { ...running, status: "completed" }), event(3, 3000, reply), event(4, 4000, running), event(5, 5000, reply)]);
    expect(taskConversationTiming(current, { active: false, now: 60000 })).toEqual({ elapsedMs: 5000, live: false });
  });

  it("does not invent a total duration for a continued page or a missing user timestamp", () => {
    const current = turn([event(1, 1000, running)]);
    const { timestamp: _timestamp, ...user } = current.user;
    expect(taskConversationTiming({ ...current, user }, { active: true, now: 9000 })).toEqual({ elapsedMs: undefined, live: false });
    expect(taskConversationTiming({ ...current, continued: true }, { active: true, now: 9000 })).toEqual({ elapsedMs: undefined, live: false });
  });

  it("orders events by sequence, ignores duplicate or invalid timestamps, and prevents clock rollback from subtracting time", () => {
    const first = event(1, 2000, running), terminal = event(2, 1000, paused), resumed = event(3, 4000, running), last = event(4, 3000, reply);
    const invalid = { ...event(5, 5000, running), timestamp: "invalid" };
    const current = turn();
    expect(taskConversationTiming({ ...current, items: [last, resumed, first, first, terminal, invalid] }, { active: false, now: 60000 }))
      .toEqual({ elapsedMs: 2000, live: false });
    expect(taskConversationTiming({ ...current, user: { ...current.user, timestamp: "invalid" } }, { active: true, now: 60000 }))
      .toEqual({ elapsedMs: undefined, live: false });
  });
});
