import { describe, expect, it } from "vitest";

import { AgentConversationJsonStreamDecoder } from "@onepix/agent-runtime";

function decision(message: string) {
  return {
    assistant_message: message,
    decision: "continue" as const,
    rolling_summary: "用户需要一个短片。",
    schema_version: 1 as const,
  };
}

describe("Agent conversation JSON stream decoder", () => {
  it("emits only decoded assistant-message text across arbitrary JSON chunks", () => {
    const decoder = new AgentConversationJsonStreamDecoder();
    expect(decoder.push('{"assistant_mes')).toBeUndefined();
    expect(decoder.push('sage":"你\\u597d，下一')).toBe("你好，");
    expect(decoder.push('步请确认画风。","decision":"continue",')).toBeUndefined();
    expect(decoder.push('"rolling_summary":"用户需要一个短片。","schema_version":1}'))
      .toBeUndefined();
    expect(decoder.finish(decision("你好，下一步请确认画风。")))
      .toBe("下一步请确认画风。");
  });

  it("rejects unsafe paths and credentials even when split across chunks", () => {
    for (const chunks of [
      ['{"assistant_message":"See /Use', 'rs/alice/private.txt"'],
      ['{"assistant_message":"api_key=sk-proj-', '1234567890123456"'],
      ['{"assistant_message":"https', '://provider.invalid/private"'],
    ]) {
      const decoder = new AgentConversationJsonStreamDecoder();
      expect(() => {
        for (const chunk of chunks) decoder.push(chunk);
      }).toThrow(/invalid/iu);
    }
  });

  it("rejects wrong field order, malformed escapes, oversize, and final mismatch", () => {
    expect(() => new AgentConversationJsonStreamDecoder().push(
      '{"decision":"continue","assistant_message":"hello"}',
    )).toThrow(/invalid/iu);
    expect(() => new AgentConversationJsonStreamDecoder().push(
      '{"assistant_message":"bad\\x',
    )).toThrow(/invalid/iu);
    expect(() => new AgentConversationJsonStreamDecoder().push(
      `{"assistant_message":"${"x".repeat(20_000)}`,
    )).toThrow(/invalid/iu);

    const decoder = new AgentConversationJsonStreamDecoder();
    decoder.push(JSON.stringify(decision("first")));
    expect(() => decoder.finish(decision("second"))).toThrow(/invalid/iu);
  });
});
