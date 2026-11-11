import type { TaskConversationEventV1 } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import { projectTaskConversation } from
  "../../src/renderer/src/features/tasks/task-conversation-turns.js";

const taskSessionId = `task_session_${"a".repeat(26)}` as const;

function event(
  sequence: number,
  payload: TaskConversationEventV1["payload"],
): TaskConversationEventV1 {
  return {
    event_id: `task_session_event_${sequence.toString(36).padStart(26, "0")}`,
    payload,
    schema_version: 1,
    sequence,
    task_session_id: taskSessionId,
    timestamp: "2026-09-03T00:00:00.000Z",
  };
}

describe("projectTaskConversation", () => {
  it("groups activities, replies, planning links, and failures with their user turn", () => {
    const turns = projectTaskConversation([
      event(0, { message: "第一条", type: "user.message" }),
      event(1, {
        item_count: 0,
        kind: "knowledge",
        status: "running",
        type: "process.activity",
      }),
      event(2, {
        item_count: 3,
        kind: "knowledge",
        status: "completed",
        type: "process.activity",
      }),
      event(3, {
        decision: "continue",
        message: "第一条回复",
        rolling_summary: "摘要",
        rolling_summary_revision: 1,
        type: "assistant.reply",
      }),
      event(4, { message: "第二条", type: "user.message" }),
      event(5, {
        code: "PROVIDER_TRANSIENT",
        reason: "provider_timeout",
        retryable: true,
        stage: "planning",
        type: "assistant.failure",
      }),
    ]);

    expect(turns).toMatchObject([
      {
        activities: [{ itemCount: 3, kind: "knowledge", status: "completed" }],
        reply: { message: "第一条回复" },
        user: { message: "第一条" },
      },
      {
        failure: {
          code: "PROVIDER_TRANSIENT",
          reason: "provider_timeout",
          retryable: true,
          stage: "planning",
        },
        user: { message: "第二条" },
      },
    ]);
  });

  it("keeps legacy notices and plan links in order while reducing activity transitions", () => {
    const turns = projectTaskConversation([
      event(0, { message: "生成视频", type: "user.message" }),
      event(1, {
        item_count: 0,
        kind: "decision",
        status: "running",
        type: "process.activity",
      }),
      event(2, {
        item_count: 0,
        kind: "decision",
        status: "failed",
        type: "process.activity",
      }),
      event(3, {
        code: "provider_timeout",
        notice: "planning_failed",
        type: "system.notice",
      }),
      event(4, {
        agent_session_id: `agt_${"b".repeat(32)}`,
        request_sequence: 0,
        type: "plan.linked",
      }),
    ]);

    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      activities: [{ itemCount: 0, kind: "decision", status: "failed" }],
      notices: [{ code: "provider_timeout", notice: "planning_failed" }],
      planLinks: [{ agentSessionId: `agt_${"b".repeat(32)}` }],
    });
  });

  it("retains page-leading process metadata as a continued turn", () => {
    expect(projectTaskConversation([
      event(0, {
        item_count: 1,
        kind: "skills",
        status: "completed",
        type: "process.activity",
      }),
    ])).toMatchObject([{continued:true,items:[{sequence:0}],activities:[{kind:"skills",status:"completed",itemCount:1}]}]);
  });
});

it("retains every ordered reply and the page continuation before its first user event", () => {
 const reply=(message:string)=>({type:"assistant.reply" as const,decision:"continue" as const,message,rolling_summary:message,rolling_summary_revision:1});
 const first=event(5,reply("script preview")),second=event(6,reply("storyboard preview"));
 const turns=projectTaskConversation([second,first,first,event(7,{type:"user.message",message:"revise"}),event(8,reply("revised"))]);
 expect(turns).toHaveLength(2);
 expect(turns[0]?.continued).toBe(true);
 expect(turns[0]?.items.map(item=>item.sequence)).toEqual([5,6]);
 expect(turns[1]?.items.map(item=>item.sequence)).toEqual([8]);
});

it("merges persisted recovery control messages by native anchor without changing source events or duplicating pages",()=>{
 const source=[event(0,{type:"user.message",message:"Create"}),event(2,{type:"creation.stage",status:"yielded",label:"Creation paused",review:false}),event(4,{type:"assistant.reply",decision:"continue",message:"Original result recovered",rolling_summary:"Recovered",rolling_summary_revision:1})];
 const recovery={idempotency_key:`task_session_operation_${"r".repeat(26)}`,original_operation_id:`task_session_operation_${"p".repeat(26)}`,message:"重试原操作",timestamp:"2026-09-03T00:00:02.000Z",recorded_at:"2026-09-03T00:00:11.000Z",after_sequence:2};
 const before=structuredClone(source),turns=projectTaskConversation([...source,source[2]!],[recovery,recovery]);
 expect(turns).toHaveLength(2);expect(turns.map(turn=>turn.user.message)).toEqual(["Create","重试原操作"]);
 expect(turns[1]!.user.timestamp).toBe(recovery.timestamp);expect(turns[1]!.items).toEqual([source[2]]);expect(source).toEqual(before);
 const later=projectTaskConversation(source.slice(2),[recovery]);
 expect(later.at(-1)?.continued).toBe(true);expect(later.at(-1)?.user.message).toBe("重试原操作");expect(later.at(-1)?.reply?.message).toBe("Original result recovered");
});


it("limits recovery controls to the visible native page and its latest actual continuation",()=>{
 const controls=Array.from({length:128},(_,index)=>({idempotency_key:`task_session_operation_${index.toString(36).padStart(26,"0")}`,original_operation_id:`task_session_operation_${"p".repeat(26)}`,message:`Recovery ${index}`,timestamp:"2026-09-03T00:00:01.000Z",recorded_at:"2026-09-03T00:00:11.000Z",after_sequence:index}));
 const page=[event(80,{type:"creation.stage",status:"completed",label:"Recovered action",review:false}),event(81,{type:"assistant.reply",decision:"continue",message:"Done",rolling_summary:"Done",rolling_summary_revision:1})];
 const turns=projectTaskConversation(page,controls);
 expect(turns.map(turn=>turn.user.message)).toEqual(["Recovery 79","Recovery 80","Recovery 81"]);
 expect(turns[0]!.continued).toBe(true);expect(turns.filter(turn=>!turn.continued).map(turn=>turn.user.message)).toEqual(["Recovery 80","Recovery 81"]);
 expect(projectTaskConversation([event(80,{type:"user.message",message:"New request"}),...page.slice(1)],controls).map(turn=>turn.user.message)).toEqual(["New request","Recovery 80","Recovery 81"]);
});

it("measures recovered work from the user's send time instead of the later durable record time",async()=>{
 const {taskConversationTiming}=await import("../../src/renderer/src/features/tasks/task-conversation-timing.js");
 const source=[event(0,{type:"user.message",message:"Original"}),{...event(2,{type:"creation.stage",status:"running",label:"Action started",review:false}),timestamp:"2026-09-03T00:00:03.000Z"},{...event(3,{type:"creation.stage",status:"yielded",label:"Recovered",review:false}),timestamp:"2026-09-03T00:00:10.000Z"}];
 const recovery={idempotency_key:`task_session_operation_${"r".repeat(26)}`,original_operation_id:`task_session_operation_${"p".repeat(26)}`,message:"Retry",timestamp:"2026-09-03T00:00:01.000Z",recorded_at:"2026-09-03T00:00:11.000Z",after_sequence:0};
 const turn=projectTaskConversation(source,[recovery]).at(-1)!;
 expect(turn.user.timestamp).toBe(recovery.timestamp);expect(taskConversationTiming(turn,{active:false,now:Date.parse(recovery.recorded_at)})).toEqual({elapsedMs:9000,live:false});
});
