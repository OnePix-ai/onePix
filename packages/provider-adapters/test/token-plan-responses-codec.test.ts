import {
  managedTextGenerationRequestSchema,
  type ModelDescriptor,
} from "@onepix/model-ports";
import {
  decodeAlibabaResponsesResponse,
  encodeAlibabaResponsesRequest,
  listTokenPlanReviewedModelDescriptors,
} from "@onepix/provider-adapters";
import { describe, expect, it } from "vitest";
import {readTextOutputDiagnostic} from "../src/core/text-output-diagnostic.js";

const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const TASK_ID = "task_token_plan_managed_text";

function model(modelId = "qwen3.8-max"): ModelDescriptor {
  return listTokenPlanReviewedModelDescriptors().find(
    ({ model_id }) => model_id === modelId,
  )!;
}

function request(modelId = "qwen3.8-max") {
  return managedTextGenerationRequestSchema.parse({
    correlation_id: `correlation_${"a".repeat(26)}`,
    managed_tool_budget: { max_calls: 3 },
    managed_tools: ["web_search", "web_extractor", "code_interpreter"],
    max_output_tokens: 512,
    prompt: "Research the current official Alibaba Model Studio documentation.",
    response_format: "json",
    selection: {
      model_id: modelId,
      profile_id: PROFILE_ID,
      provider_id: "aliyun-token-plan",
    },
    task_id: TASK_ID,
    temperature: 0,
  });
}

describe("Alibaba Token Plan Responses codec", () => {
  it.each([
    ["limit","truncated","response","max_output_tokens"],
    ["refusal","refused","content","refusal"],
    ["empty","empty","content","completed"],
    ["json","invalid_json","json","completed"],
  ] as const)("keeps finite Responses termination evidence (%s)",(kind,classification,boundary,completion_reason)=>{
    const text=kind==="empty"?" ":kind==="json"?"木木":"{}",wire={model:"qwen3.8-max",object:"response",status:kind==="limit"?"incomplete":"completed",...(kind==="limit"?{incomplete_details:{reason:"max_output_tokens"}}:{}),output:[{type:"message",role:"assistant",status:"completed",content:kind==="refusal"?[{type:"refusal",refusal:"private refusal"}]:[{type:"output_text",text}]}],...(kind==="limit"||kind==="refusal"?{usage:{input_tokens:-1,output_tokens:8,total_tokens:7}}:{})};
    let error:unknown;try{decodeAlibabaResponsesResponse(model(),request(),wire,37);}catch(value){error=value;}
    expect(error).toBeInstanceOf(TypeError);
    expect(readTextOutputDiagnostic(error)).toMatchObject({classification,boundary,completion_reason,requested_output_tokens:512});
    expect(readTextOutputDiagnostic(error)?.response_bytes).toBeUndefined();
    expect(readTextOutputDiagnostic(error)?.reported_tokens).toBeUndefined();
    expect(String(error)).not.toContain("private refusal");
  });
  it("encodes only the reviewed stateless Responses request fields", () => {
    const encoded = encodeAlibabaResponsesRequest(model(), request());
    expect(encoded).toEqual({
      input: "Research the current official Alibaba Model Studio documentation.",
      max_output_tokens: 512,
      model: "qwen3.8-max",
      parallel_tool_calls: false,
      store: false,
      temperature: 0,
      text: { format: { type: "json_object" } },
      tools: [
        { type: "web_search" },
        { type: "web_extractor" },
        { type: "code_interpreter" },
      ],
    });
    expect(Object.keys(encoded).sort()).toEqual([
      "input",
      "max_output_tokens",
      "model",
      "parallel_tool_calls",
      "store",
      "temperature",
      "text",
      "tools",
    ]);
  });

  it.each([["fast", "low"], ["deep", "high"]] as const)("maps %s to the Token Plan Responses effort", (mode, effort) => {
    const encoded = encodeAlibabaResponsesRequest(model(), {
      ...request(),
      reasoning: { schema_version: 1, mode },
    });
    expect(encoded).toMatchObject({ reasoning: { effort }, text: { format: { type: "json_object" } } });
  });

  it("rejects a managed tool unsupported by the exact catalog model", () => {
    expect(() => encodeAlibabaResponsesRequest(model("qwen3.7-max"), {
      ...request("qwen3.7-max"),
      managed_tools: ["image_search"],
    })).toThrow(/Responses request is invalid/iu);
  });

  it("decodes text, usage, and sanitized traces without raw tool payloads", () => {
    const result = decodeAlibabaResponsesResponse(model(), request(), {
      created_at: 1_777_000_000,
      id: "response-secret-id",
      model: "qwen3.8-max",
      object: "response",
      output: [
        {
          action: {
            query: "official Alibaba Model Studio documentation",
            sources: [
              { type: "url", url: "https://help.aliyun.com/zh/model-studio/token-plan-harness-tool" },
            ],
            type: "search",
          },
          id: "tool-secret-id",
          status: "completed",
          type: "web_search_call",
        },
        {
          code: "print('must never persist')",
          container_id: "container-secret-id",
          id: "tool-secret-id-2",
          outputs: [{ logs: "raw code output", type: "logs" }],
          status: "completed",
          type: "code_interpreter_call",
        },
        {
          content: [{
            annotations: [],
            text: "{\"answer\":\"verified\"}",
            type: "output_text",
          }],
          id: "message-secret-id",
          role: "assistant",
          status: "completed",
          type: "message",
        },
      ],
      status: "completed",
      unknown_provider_field: { authorization: "Bearer secret" },
      usage: {
        input_tokens: 21,
        output_tokens: 9,
        total_tokens: 30,
        x_tools: {
          code_interpreter: { count: 1 },
          web_search: { count: 1 },
        },
      },
    }, 37);

    expect(result).toEqual({
      reported_model_id: "qwen3.8-max",
      adapter: { id: "aliyun-token-plan", version: "1.0.0" },
      diagnostics: [],
      output_diagnostic: {schema_version:1,boundary:"json",classification:"complete",completion_reason:"completed",requested_output_tokens:512,content_bytes:21,reported_tokens:{input_tokens:21,output_tokens:9,total_tokens:30}},
      managed_tool_trace: [
        {
          citations: [{
            title: "help.aliyun.com",
            url: "https://help.aliyun.com/zh/model-studio/token-plan-harness-tool",
          }],
          elapsed_ms: 37,
          result_count: 1,
          status: "completed",
          tool: "web_search",
        },
        {
          citations: [],
          elapsed_ms: 37,
          result_count: 0,
          status: "completed",
          tool: "code_interpreter",
        },
      ],
      response: { answer: "verified" },
      response_format: "json",
      usage: { input_tokens: 21, output_tokens: 9, total_tokens: 30 },
    });
    expect(JSON.stringify(result)).not.toMatch(
      /response-secret|tool-secret|message-secret|container-secret|raw code|print|authorization/iu,
    );
  });

  it.each([
    '```json\n{"answer":"verified"}\n```',
    '\uFEFF```json\n{"answer":"verified"}\n```',
    '\uFEFF{"answer":"verified"}',
  ])("decodes unambiguous JSON presentation %j from managed model output", (text) => {
    const result = decodeAlibabaResponsesResponse(model(), request(), {
      model: "qwen3.8-max",
      object: "response",
      output: [{
        content: [{
          annotations: [],
          text,
          type: "output_text",
        }],
        role: "assistant",
        status: "completed",
        type: "message",
      }],
      status: "completed",
    }, 37);

    expect(result.response).toEqual({ answer: "verified" });
  });

  it.each([
    ["prose", 'Here is JSON:\n```json\n{}\n```'],
    ["multiple fences", '```json\n{}\n```\n```json\n{}\n```'],
    ["multiple values", '{} {}'],
    ["incomplete fence", '```json\n{"answer":"verified"}'],
    ["duplicate keys", '```json\n{"answer":1,"answer":2}\n```'],
    ["prototype key", '```json\n{"answer":[{"__proto__":{}}]}\n```'],
    ["constructor key", '{"answer":[{"constructor":{}}]}'],
    ["prototype name", '{"answer":{"prototype":{}}}'],
    ["depth 65", `${"[".repeat(65)}0${"]".repeat(65)}`],
    ["UTF-8 byte limit", `{"answer":"${"雪".repeat(350_000)}"}`],
    ["credential value", '```json\n{"authorization":"Bearer reflected-secret"}\n```'],
  ])("rejects %s in managed assistant JSON", (_name, text) => {
    expect(() => decodeAlibabaResponsesResponse(model(), request(), {
      model: "qwen-serving-snapshot", usage:{input_tokens:10}, object: "response", status: "completed",
      output: [{ content: [{ text, type: "output_text" }], role: "assistant", status: "completed", type: "message" }],
    }, 37)).toThrowError(new TypeError("Alibaba Responses response is invalid"));
  });

  it.each(["incomplete", "failed"])("rejects %s managed output even with complete JSON", (status) => {
    expect(() => decodeAlibabaResponsesResponse(model(), request(), {
      model: "qwen3.8-max", object: "response", status,
      output: [{ content: [{ text: '```json\n{}\n```', type: "output_text" }], role: "assistant", status: "completed", type: "message" }],
    }, 37)).toThrowError(new TypeError("Alibaba Responses response is invalid"));
  });

  it("preserves JSON presentation verbatim in managed text mode", () => {
    const text = '\uFEFF```json\n{"answer":"verified"}\n```';
    expect(decodeAlibabaResponsesResponse(model(), { ...request(), response_format: "text" }, {
      model: "qwen-serving-snapshot", usage:{input_tokens:10}, object: "response", status: "completed",
      output: [{ content: [{ text, type: "output_text" }], role: "assistant", status: "completed", type: "message" }],
    }, 37)).toMatchObject({ response: text, response_format: "text",reported_model_id:"qwen-serving-snapshot" });
  });

  it("sanitizes image-search results and rejects unrequested or malformed output", () => {
    const imageRequest = managedTextGenerationRequestSchema.parse({
      ...request(),
      managed_tool_budget: { max_calls: 1 },
      managed_tools: ["web_search_image"],
      response_format: "text",
    });
    const response = {
      model: "qwen3.8-max",
      object: "response",
      output: [
        {
          arguments: "{\"queries\":[\"onePix\"]}",
          id: "image-call-id",
          name: "web_search_image",
          output: "[{\"index\":1,\"title\":\"onePix reference\",\"url\":\"https://images.example/reference.png\",\"ignored\":\"raw\"}]",
          status: "completed",
          type: "web_search_image_call",
        },
        {
          content: [{ annotations: [], text: "Found one reference.", type: "output_text" }],
          id: "message-id",
          role: "assistant",
          status: "completed",
          type: "message",
        },
      ],
      status: "completed",
      usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
    };
    expect(decodeAlibabaResponsesResponse(model(), imageRequest, response, 5))
      .toMatchObject({
        managed_tool_trace: [{
          citations: [{
            title: "onePix reference",
            url: "https://images.example/reference.png",
          }],
          result_count: 1,
          tool: "web_search_image",
        }],
        response: "Found one reference.",
      });
    expect(() => decodeAlibabaResponsesResponse(model(), request(), {
      ...response,
      output: [{ id: "foreign", status: "completed", type: "function_call" }],
    }, 5)).toThrow(/Responses response is invalid/iu);
    expect(() => decodeAlibabaResponsesResponse(model(), imageRequest, {
      ...response,
      output: response.output.slice(0, 1),
    }, 5)).toThrow(/Responses response is invalid/iu);
  });
});
