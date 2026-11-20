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

  it("keeps a finished delta with an incomplete usage report and the observed backend model", async () => {
    const wire = {model:"chat-backend-2026", choices:[{index:0,delta:{content:"ok"},finish_reason:"stop"}], usage:{prompt_tokens:2}};
    expect(await collect(chunks("data: "+JSON.stringify(wire)+"\n\ndata: [DONE]\n\n"))).toEqual([
      {type:"content.delta",content:"ok"},{type:"response.completed",reported_model_id:"chat-backend-2026"},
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

  const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
  const stopped = frame({model:"observed-chat",choices:[{index:0,delta:{content:"answer"},finish_reason:"stop"}]});
  const usage = frame({choices:[],usage:{prompt_tokens:3,completion_tokens:1,total_tokens:4}});
  const done = "data: [DONE]\n\n";

  it.each(["",done])("accepts a single stop choice and a terminal usage-only frame with optional sentinel", async sentinel => {
    expect(await collect(chunks(stopped,usage,": heartbeat\n\n",sentinel))).toEqual([
      {type:"content.delta",content:"answer"},
      {type:"response.completed",reported_model_id:"observed-chat",usage:{input_tokens:3,output_tokens:1,total_tokens:4}},
    ]);
  });

  it.each([
    ["content after stop",stopped+frame({choices:[{index:0,delta:{content:"extra"}}]})+done],
    ["error after stop",stopped+frame({error:{code:"failed"},choices:[]})+done],
    ["error on a stop choice",frame({error:{code:"failed"},choices:[{index:0,delta:{content:"partial"},finish_reason:"stop"}]})+done],
    ["refusal",frame({choices:[{index:0,delta:{content:"partial",refusal:"declined"},finish_reason:"stop"}]})+done],
    ["tool response",frame({choices:[{index:0,delta:{content:"partial",tool_calls:[{id:"tool"}]},finish_reason:"stop"}]})+done],
    ["error event","event: error\n"+stopped+done],
    ["truncated response",frame({choices:[{index:0,delta:{content:"partial"},finish_reason:"length"}]})],
    ["stop followed by half frame",stopped+'data: {"choices":'],
    ["content already buffered behind the sentinel",stopped+done+frame({choices:[{index:0,delta:{content:"extra"}}]})],
  ])("rejects %s", async (_label,body) => {
    await expect(collect(chunks(body!))).rejects.toThrow("Provider SSE was invalid");
  });

  it("does not complete a stopped choice when the transport fails or the request is cancelled before EOF",async()=>{
    async function* interrupted(){yield encoder.encode(stopped);throw Error("disconnected");}
    await expect(collect(interrupted())).rejects.toThrow("Provider SSE was invalid");
    const controller=new AbortController();
    async function* cancelled(){yield encoder.encode(stopped);controller.abort();}
    await expect(collect(cancelled(),controller.signal)).rejects.toMatchObject({name:"AbortError"});
  });

  it("stops immediately when aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(collect(chunks("data: [DONE]\n\n"), controller.signal)).rejects.toThrow();
  });
});
