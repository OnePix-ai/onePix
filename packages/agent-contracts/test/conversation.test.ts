import { describe, expect, it } from "vitest";

import {
  agentConversationDecisionSchema,
  agentConversationRequestSchema,
} from "../src/index.js";

const taskSessionId = `task_session_${"a".repeat(26)}`;

describe("Agent conversation contracts", () => {
  it("accepts a bounded continue decision and rolling summary", () => {
    expect(agentConversationDecisionSchema.parse({
      assistant_message: "你希望视频更偏写实还是卡通？",
      decision: "continue",
      rolling_summary: "用户希望生成兔子短片，画风未确定。",
      schema_version: 1,
    })).toMatchObject({ decision: "continue" });
  });

  it("captures trusted intent, recent turns, memory, knowledge, and skills", () => {
    expect(agentConversationRequestSchema.parse({
      context: [{
        content: "品牌风格偏清新",
        content_digest: "b".repeat(64),
        kind: "memory",
        label: "品牌偏好",
      }],
      latest_user_message: "做成卡通风格，生成方案",
      planning_intent: "user_requested",
      recent_turns: [{ role: "user", text: "做一个兔子短片" }],
      rolling_summary: "用户需要兔子短片。",
      schema_version: 1,
      skills: [{ id: "video.storyboard", summary: "生成分镜", version: "1.0.0" }],
      task_session_id: taskSessionId,
    })).toMatchObject({ planning_intent: "user_requested" });
  });

  it("fails closed on extra keys, secrets, and absolute paths", () => {
    expect(() => agentConversationDecisionSchema.parse({
      assistant_message: "api_key=sk-proj-1234567890123456",
      decision: "continue",
      rolling_summary: "safe",
      schema_version: 1,
    })).toThrow();
    expect(() => agentConversationDecisionSchema.parse({
      assistant_message: "See /Users/alice/private.txt",
      decision: "continue",
      rolling_summary: "safe",
      schema_version: 1,
    })).toThrow();
    expect(() => agentConversationDecisionSchema.parse({
      assistant_message: "safe",
      decision: "plan",
      owner_token: "forbidden",
      rolling_summary: "safe",
      schema_version: 1,
    })).toThrow();
  });
});
