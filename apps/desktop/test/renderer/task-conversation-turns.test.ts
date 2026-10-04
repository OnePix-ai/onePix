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
        kind: "memory",
        status: "running",
        type: "process.activity",
      }),
      event(2, {
        item_count: 3,
        kind: "memory",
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
        activities: [{ itemCount: 3, kind: "memory", status: "completed" }],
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
