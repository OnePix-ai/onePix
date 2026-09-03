import { describe, expect, it } from "vitest";

import { decodeOpenAiChatCompletionSse } from "@onepix/provider-adapters";

const encoder = new TextEncoder();

async function* chunks(...values: Array<string | Uint8Array>) {
  for (const value of values) {
    yield typeof value === "string" ? encoder.encode(value) : value;
  }
}

async function collect(source: AsyncIterable<Uint8Array>, signal = new AbortController().signal) {
  const events = [];
  for await (const event of decodeOpenAiChatCompletionSse(source, signal)) {
    events.push(event);
  }
  return events;
}

describe("OpenAI chat SSE decoder", () => {
  it("decodes LF and CRLF frames, comments, split bytes, and terminal usage", async () => {
    const first = ': keep-alive\r\ndata: {"choices":[{"index":0,"delta":{"content":"Quiet "},"finish_reason":null}]}\r\n\r\n';
    const second = 'data: {"choices":[{"index":0,"delta":{"content":"city"},\n';
    const third = 'data: "finish_reason":null}]}\n\n';
    const terminal = 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}}\n\ndata: [DONE]\n\n';
    const encodedSecond = encoder.encode(second);

    await expect(collect(chunks(
      first,
      encodedSecond.subarray(0, encodedSecond.byteLength - 2),
      encodedSecond.subarray(encodedSecond.byteLength - 2),
      third,
      terminal,
    ))).resolves.toEqual([
      { content: "Quiet ", type: "content.delta" },
      { content: "city", type: "content.delta" },
      {
        type: "response.completed",
        usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
      },
    ]);
  });

  it("preserves UTF-8 characters split between transport chunks", async () => {
    const body = encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"安静"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    const split = body.findIndex((value) => value > 0x7f) + 1;
    await expect(collect(chunks(body.subarray(0, split), body.subarray(split))))
      .resolves.toEqual([
        { content: "安静", type: "content.delta" },
        { type: "response.completed" },
      ]);
  });

  it("rejects invalid UTF-8, oversized frames, and missing terminal events", async () => {
    await expect(collect(chunks(new Uint8Array([0xc3, 0x28])))).rejects.toThrow();
    await expect(collect(chunks(`data: ${"x".repeat(300_000)}\n\n`))).rejects.toThrow();
    await expect(collect(chunks('data: {"choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'))).rejects.toThrow();
  });

  it("stops immediately when aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(collect(chunks("data: [DONE]\n\n"), controller.signal)).rejects.toThrow();
  });
});
