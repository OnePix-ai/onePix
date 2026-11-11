import {
  managedTextGenerationRequestSchema,
  managedTextGenerationResultSchema,
  managedToolCitationSchema,
  modelDescriptorSchema,
  strictJsonValueSchema,
  textTokenUsageSchema,
  type ManagedTextGenerationRequest,
  type ManagedTextGenerationResult,
  type ManagedToolCitation,
  type ManagedToolName,
  type ManagedToolTraceEntry,
  type ModelDescriptor,
} from "@onepix/model-ports";
import { z } from "zod";

import { resolveTextReasoning, textReasoningEffective } from "../capabilities/reasoning.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { parseAssistantJsonText, parseBoundedProviderJson } from "../llm/response.js";
import { tokenPlanModelBindingForDescriptor } from "./catalog.js";
import {observeResponsesOutput,outputFailureDiagnostic,completedOutputDiagnostic,markTextOutputError,readTextOutputDiagnostic} from "../core/text-output-diagnostic.js";

const safeCount = z.number().int().safe().nonnegative();
const responseUsageSchema = z.object({
  input_tokens: safeCount,
  output_tokens: safeCount,
  total_tokens: safeCount,
}).superRefine((usage, context) => {
  if (usage.total_tokens !== usage.input_tokens + usage.output_tokens) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Responses usage total is invalid",
      path: ["total_tokens"],
    });
  }
}).transform((usage) => textTokenUsageSchema.parse(usage));

const outputTextSchema = z.object({
  text: z.string().min(1).max(1_000_000),
  type: z.literal("output_text"),
});
const messageItemSchema = z.object({
  content: z.array(outputTextSchema).min(1).max(16),
  role: z.literal("assistant"),
  status: z.literal("completed"),
  type: z.literal("message"),
});
const sourceSchema = z.object({
  type: z.literal("url"),
  url: z.string().min(1).max(2_048),
});
const webSearchItemSchema = z.object({
  action: z.object({
    sources: z.array(sourceSchema).max(32).optional(),
    type: z.literal("search"),
  }),
  status: z.enum(["completed", "failed"]),
  type: z.literal("web_search_call"),
});
const webExtractorItemSchema = z.object({
  status: z.enum(["completed", "failed"]),
  type: z.literal("web_extractor_call"),
  urls: z.array(z.string().min(1).max(2_048)).max(32).optional(),
});
const codeInterpreterItemSchema = z.object({
  status: z.enum(["completed", "failed"]),
  type: z.literal("code_interpreter_call"),
});
const imageToolResultSchema = z.object({
  title: z.string().min(1).max(256),
  url: z.string().min(1).max(2_048),
});
const webSearchImageItemSchema = z.object({
  name: z.literal("web_search_image"),
  output: z.string().min(1).max(262_144),
  status: z.enum(["completed", "failed"]),
  type: z.literal("web_search_image_call"),
});
const imageSearchItemSchema = z.object({
  name: z.literal("image_search"),
  output: z.string().min(1).max(262_144),
  status: z.enum(["completed", "failed"]),
  type: z.literal("image_search_call"),
});
const reasoningItemSchema = z.object({ type: z.literal("reasoning") });
const responseItemSchema = z.discriminatedUnion("type", [
  messageItemSchema,
  reasoningItemSchema,
  webSearchItemSchema,
  webExtractorItemSchema,
  codeInterpreterItemSchema,
  webSearchImageItemSchema,
  imageSearchItemSchema,
]);
const responsesBodySchema = z.object({
  model: z.string().min(1).max(128),
  object: z.literal("response"),
  output: z.array(responseItemSchema).max(64),
  status: z.literal("completed"),
  usage: responseUsageSchema.optional(),
});

export interface AlibabaResponsesRequestBody {
  readonly reasoning?: { readonly effort: string };
  readonly text?: { readonly format: { readonly type: "json_object" } };
  readonly input: string;
  readonly max_output_tokens: number;
  readonly model: string;
  readonly parallel_tool_calls: false;
  readonly store: false;
  readonly temperature: number;
  readonly tools: readonly { readonly type: ManagedToolName }[];
}

export function encodeAlibabaResponsesRequest(
  modelValue: unknown,
  requestValue: unknown,
): AlibabaResponsesRequestBody {
  try {
    const { model, request } = validateAuthority(modelValue, requestValue);
    return deepFreeze({
      ...resolveTextReasoning(model, request.reasoning, "responses", request.response_format, request.max_output_tokens).parameters,
      ...(request.response_format === "json" ? { text: { format: { type: "json_object" as const } } } : {}),
      input: request.prompt,
      max_output_tokens: request.max_output_tokens,
      model: model.model_id,
      parallel_tool_calls: false as const,
      store: false as const,
      temperature: request.temperature,
      tools: request.managed_tools.map((type) => ({ type })),
    });
  } catch {
    throw invalidRequest();
  }
}

export function decodeAlibabaResponsesResponse(
  modelValue: unknown,
  requestValue: unknown,
  responseValue: unknown,
  elapsedMsValue: unknown,
  responseBytes?:number,
): ManagedTextGenerationResult {
  let diagnostic:ReturnType<typeof observeResponsesOutput>|undefined;
  try {
    const { model, request } = validateAuthority(modelValue, requestValue);
    diagnostic=observeResponsesOutput(request,responseBytes,responseValue);
    const elapsedMs = z.number().int().safe().nonnegative().max(300_000)
      .parse(elapsedMsValue);
    const response = responsesBodySchema.parse(responseValue);
    if (response.model !== model.model_id) throw invalidResponse();
    const messages = response.output.filter((item) => item.type === "message");
    if (messages.length !== 1) throw invalidResponse();
    const requested = new Set(request.managed_tools);
    const toolTrace: ManagedToolTraceEntry[] = [];
    for (const item of response.output) {
      const trace = traceForItem(item, elapsedMs);
      if (trace === undefined) continue;
      if (!requested.has(trace.tool)) throw invalidResponse();
      toolTrace.push(trace);
    }
    if (toolTrace.length > request.managed_tool_budget.max_calls) {
      throw invalidResponse();
    }
    const text = messages[0]!.content.map(({ text: part }) => part).join("");
    let content:unknown=text;
    if(request.response_format==="json")try{content=strictJsonValueSchema.parse(parseAssistantJsonText(text));}
    catch{throw markTextOutputError(invalidResponse(),outputFailureDiagnostic(diagnostic,"json","invalid_json"));}
    let result:ManagedTextGenerationResult;
    try{result = managedTextGenerationResultSchema.parse({
      ...(request.response_format==="json"?{output_diagnostic:completedOutputDiagnostic(diagnostic,"json")} : {}),
      adapter: model.adapter,
      diagnostics: [],
      ...(request.reasoning === undefined ? {} : { reasoning_effective: textReasoningEffective(model, request, "responses") }),
      managed_tool_trace: toolTrace,
      response: content,
      response_format: request.response_format,
      ...(response.usage === undefined ? {} : { usage: response.usage }),
    });}catch(error){throw markTextOutputError(invalidResponse(),readTextOutputDiagnostic(error)??outputFailureDiagnostic(diagnostic,"schema","schema_rejected"));}
    return deepFreeze(result);
  } catch (error) {
    const fixed=invalidResponse();
    throw diagnostic?markTextOutputError(fixed,readTextOutputDiagnostic(error)??outputFailureDiagnostic(diagnostic,"response","invalid_response")):fixed;
  }
}

function validateAuthority(
  modelValue: unknown,
  requestValue: unknown,
): {
  readonly model: ModelDescriptor;
  readonly request: ManagedTextGenerationRequest;
} {
  const request = managedTextGenerationRequestSchema.parse(requestValue);
  const model = modelDescriptor(modelValue);
  const binding = tokenPlanModelBindingForDescriptor(model);
  if (
    model.adapter.id !== "aliyun-token-plan" ||
    model.adapter.version !== "1.0.0" ||
    model.provider_id !== "aliyun-token-plan" ||
    request.selection.model_id !== model.model_id ||
    request.selection.provider_id !== model.provider_id ||
    request.selection.workflow_id !== undefined ||
    !model.capabilities.includes("text") ||
    !binding.protocols.includes("responses") ||
    canonicalProviderJson(model.capabilities) !==
      canonicalProviderJson(binding.capabilities) ||
    canonicalProviderJson(model.input_modalities) !==
      canonicalProviderJson(binding.input_modalities) ||
    canonicalProviderJson(model.output_modalities) !==
      canonicalProviderJson(binding.output_modalities) ||
    request.managed_tools.some((tool) => !binding.harness_tools.includes(tool)) ||
    (request.managed_tools.includes("web_extractor") &&
      !request.managed_tools.includes("web_search"))
  ) throw invalidRequest();
  return Object.freeze({ model, request });
}

function modelDescriptor(value: unknown): ModelDescriptor {
  return modelDescriptorSchema.parse(value);
}

function traceForItem(
  item: z.infer<typeof responseItemSchema>,
  elapsedMs: number,
): ManagedToolTraceEntry | undefined {
  switch (item.type) {
    case "message":
    case "reasoning":
      return undefined;
    case "web_search_call":
      return trace(
        "web_search",
        item.status,
        elapsedMs,
        item.status === "completed"
          ? citationsFromUrls(item.action.sources?.map(({ url }) => url) ?? [])
          : [],
      );
    case "web_extractor_call":
      return trace(
        "web_extractor",
        item.status,
        elapsedMs,
        item.status === "completed" ? citationsFromUrls(item.urls ?? []) : [],
      );
    case "code_interpreter_call":
      return trace("code_interpreter", item.status, elapsedMs, []);
    case "web_search_image_call":
      return trace(
        "web_search_image",
        item.status,
        elapsedMs,
        item.status === "completed" ? citationsFromImageOutput(item.output) : [],
      );
    case "image_search_call":
      return trace(
        "image_search",
        item.status,
        elapsedMs,
        item.status === "completed" ? citationsFromImageOutput(item.output) : [],
      );
  }
}

function trace(
  tool: ManagedToolName,
  status: "completed" | "failed",
  elapsedMs: number,
  citations: readonly ManagedToolCitation[],
): ManagedToolTraceEntry {
  return {
    citations: [...citations],
    elapsed_ms: elapsedMs,
    result_count: citations.length,
    status,
    tool,
  };
}

function citationsFromUrls(values: readonly string[]): readonly ManagedToolCitation[] {
  return values.map((url) => citation(url, new URL(url).hostname));
}

function citationsFromImageOutput(value: string): readonly ManagedToolCitation[] {
  const parsed = z.array(imageToolResultSchema).max(32).parse(
    parseBoundedProviderJson(new TextEncoder().encode(value)),
  );
  return parsed.map(({ title, url }) => citation(url, title));
}

function citation(url: string, title: string): ManagedToolCitation {
  return managedToolCitationSchema.parse({ title, url });
}

function deepFreeze<Value>(value: Value): Value {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}

function invalidRequest(): TypeError {
  return new TypeError("Alibaba Responses request is invalid");
}

function invalidResponse(): TypeError {
  return new TypeError("Alibaba Responses response is invalid");
}
