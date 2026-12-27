import { chatTokenUsageSchema } from "../core/token-usage.js";
import { readReportedModelId } from "../core/reported-model.js";
import { rememberVerifiedTextExecution, resolveTextExecutionReasoning } from "../capabilities/evidence.js";
import { describeTextReasoning } from "../capabilities/reasoning.js";
import {
  strictJsonRecordSchema,
  strictJsonValueSchema,
  textGenerationResultSchema,
  textTokenUsageSchema,
  type SafeProviderProfileV4,
  type StrictJsonRecord,
  type TextFunctionProposal,
  type TextGenerationRequest,
  type TextGenerationResult,
} from "@onepix/model-ports";
import { z } from "zod";

import { parseAssistantJsonText, parseBoundedProviderJson } from "../core/provider-json.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import type { LlmProtocolBinding } from "./binding.js";
import { normalizeDashScopeChat, usesDashScopeChat } from "./bailian.js";
import { catalogModalities } from "./catalog-modalities.js";
import { rateLimitDiagnostic } from "./rate-limit.js";
import { validateLlmRequestAuthority } from "./request.js";
import {observeChatOutput,outputFailureDiagnostic,completedOutputDiagnostic,markTextOutputError,readTextOutputDiagnostic} from "../core/text-output-diagnostic.js";

const MAX_PROVIDER_JSON_BYTES = 1024 * 1024;
const typedArrayByteLengthGetter = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  "byteLength",
)?.get;

function isSafeProviderHeaderName(name: string): boolean {
  return ![
    "authorization",
    "rawbody",
    "rawproviderresponse",
    "rawmodelresponse",
    "rawresponse",
  ].includes(name.replace(/[^A-Za-z0-9]/gu, "").toLowerCase());
}

export const openAiChatCompletionSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    index: z.literal(0),
    message: z.object({
      content: z.string(),
      role: z.literal("assistant"),
    }).strict(),
  }).strict()).length(1),
  model: z.unknown().transform(readReportedModelId).optional(),
  usage: textTokenUsageSchema.optional(),
}).strict();

// External metadata is not part of the canonical response or an authority source.
// Explicit unsupported outputs must be rejected before projecting the text fields.
const chatCompletionWireSchema = z.object({
  error: z.null().optional(),
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    index: z.literal(0),
    message: z.object({
      content: z.string(),
      role: z.literal("assistant"),
      refusal: z.union([z.null(), z.literal("")]).optional(),
      tool_calls: z.array(z.never()).max(0).nullish(),
      function_call: z.null().optional(),
      audio: z.null().optional(),
    }),
  })).length(1),
  model: z.unknown().transform(readReportedModelId).optional(),
  usage: chatTokenUsageSchema,
});

// A proposed call is data, never permission to execute a function. Plain text,
// refusals and ambiguous multiple calls are not valid proposals.
const proposalWireSchema = chatCompletionWireSchema.extend({
  choices: z.array(z.object({
    index: z.literal(0),
    finish_reason: z.literal("tool_calls"),
    message: z.object({
      role: z.literal("assistant"),
      content: z.literal("").nullish(),
      refusal: z.literal("").nullish(),
      function_call: z.null().optional(),
      audio: z.null().optional(),
      tool_calls: z.array(z.object({
        index: z.literal(0).optional(),
        id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u),
        type: z.literal("function"),
        function: z.object({ name: z.string(), arguments: z.string().min(2) }).strict(),
      }).strict()).length(1),
    }),
  })).length(1),
});

function record(value: unknown): value is StrictJsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Only inspect the outer argument envelope. Domain-specific validation of
// nested proposals stays with the owner of the action, after model decoding.
function validateArguments(schema: StrictJsonRecord, args: StrictJsonRecord): void {
  if (Array.isArray(schema.required) && schema.required.some(key => !Object.hasOwn(args, key))) throw invalidResponse();
  const props: StrictJsonRecord = record(schema.properties) ? schema.properties : {};
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(props, key)) {
      if (schema.additionalProperties === false) throw invalidResponse();
      continue;
    }
    const rule = props[key];
    if (rule === false) throw invalidResponse();
    if (!record(rule)) continue;
    const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    if (typeof rule.type === "string" && rule.type !== actual &&
        !(rule.type === "integer" && Number.isInteger(value))) throw invalidResponse();
    if (Array.isArray(rule.enum) && typeof value !== "object" && !rule.enum.includes(value)) throw invalidResponse();
  }
}

function decodeProposal(value: unknown, proposal: TextFunctionProposal, initial: ReturnType<typeof observeChatOutput>) {
  const wire = proposalWireSchema.parse(value);
  const call = wire.choices[0]!.message.tool_calls[0]!;
  if (call.function.name !== proposal.name) throw invalidResponse();
  const encoded = new TextEncoder().encode(call.function.arguments);
  const diagnostic = {
    ...initial, completion_reason: "tool_calls" as const, content_bytes: encoded.byteLength,
    ...(wire.usage && wire.usage.total_tokens <= 0xffff_ffff ? { reported_tokens: wire.usage } : {}),
  };
  let raw: unknown;
  try {
    raw = parseBoundedProviderJson(encoded);
    assertSafeChatKeys(raw);
  } catch {
    throw markTextOutputError(invalidResponse(), outputFailureDiagnostic(diagnostic, "json", "invalid_json"));
  }
  let args: StrictJsonRecord;
  try {
    args = strictJsonRecordSchema.parse(raw);
    validateArguments(proposal.parameters, args);
  } catch {
    throw markTextOutputError(invalidResponse(), outputFailureDiagnostic(diagnostic, "schema", "schema_rejected"));
  }
  return {
    model: wire.model, usage: wire.usage, diagnostic,
    proposal: { name: proposal.name, tool_call_id: call.id, arguments: args },
  };
}

function assertSafeChatKeys(value: unknown): void {
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (current === null || typeof current !== "object") continue;
    for (const [key, child] of Object.entries(current)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw invalidResponse();
      pending.push(child);
    }
  }
}

function decodeChatCompletionWire(value: unknown) {
  const wire = chatCompletionWireSchema.parse(value);
  return openAiChatCompletionSchema.parse({
    choices: wire.choices.map(choice => ({
      finish_reason: choice.finish_reason,
      index: choice.index,
      message: {content: choice.message.content, role: choice.message.role},
    })),
    model: wire.model,
    ...(wire.usage == null ? {} : {usage: wire.usage}),
  });
}

export const openAiModelsListSchema = z.object({
  data: z.array(z.object({
    id: z.string().min(1).max(256),
    object: z.literal("model"),
    ...catalogModalities.shape,
    error: z.null().optional(),
  })).max(10_000),
  object: z.literal("list"),
  error: z.null().optional(),
});

export function parseLlmChatResponse(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
  request: TextGenerationRequest,
  response: ProviderHttpResponse,
  responseBytes?:number|null,
): TextGenerationResult {
  let diagnostic:ReturnType<typeof observeChatOutput>|undefined;
  try {
    const authority = validateLlmRequestAuthority(binding, profile, request);
    diagnostic=observeChatOutput(authority.request,undefined,undefined);
    const snapshot = snapshotLlmHttpResponse(response);
    const wireBytes=responseBytes===null?undefined:responseBytes??snapshot.body.byteLength;
    diagnostic=observeChatOutput(authority.request,wireBytes,undefined);
    if (snapshot.status < 200 || snapshot.status >= 300) throw invalidResponse();
    const raw = parseBoundedProviderJson(snapshot.body);
    assertSafeChatKeys(raw);
    const wire = usesDashScopeChat(authority.profile) ? normalizeDashScopeChat(raw) : raw;
    diagnostic=observeChatOutput(authority.request,wireBytes,wire);
    const parsed = authority.request.function_proposal
      ? decodeProposal(wire, authority.request.function_proposal, diagnostic)
      : decodeChatCompletionWire(wire);
    let content: unknown;
    if ("proposal" in parsed) {
      content = parsed.proposal;
      diagnostic = parsed.diagnostic;
    } else {
      const choice = parsed.choices[0]!;
      content = choice.message.content;
      if(authority.request.response_format==="json")try{content=strictJsonValueSchema.parse(parseAssistantJsonText(choice.message.content));}
      catch{throw markTextOutputError(invalidResponse(),outputFailureDiagnostic(diagnostic,"json","invalid_json"));}
    }
    const result = {
      ...(authority.request.response_format==="json"?{output_diagnostic:completedOutputDiagnostic(diagnostic,"json")} : {}),
      adapter: authority.profile.adapter,
      ...(parsed.model ? { reported_model_id: parsed.model } : {}),
      diagnostics: [],
      ...(authority.request.reasoning === undefined ? {} : { reasoning_effective: describeTextReasoning(authority.request.reasoning, resolveTextExecutionReasoning(authority.profile, authority.model, authority.request)) }),
      response: content,
      response_format: authority.request.response_format,
      ...(parsed.usage === undefined ? {} : { usage: parsed.usage }),
    };
    let validated:TextGenerationResult;
    try{validated=textGenerationResultSchema.parse(result);}
    catch{throw markTextOutputError(invalidResponse(),outputFailureDiagnostic(diagnostic,"schema","schema_rejected"));}
    if (!authority.request.function_proposal) {
      rememberVerifiedTextExecution(authority.profile, authority.model, authority.request, validated.response);
    }
    return validated;
  } catch (error) {
    const failure=invalidResponse();
    throw diagnostic?markTextOutputError(failure,readTextOutputDiagnostic(error)??outputFailureDiagnostic(diagnostic,"response","invalid_response")):failure;
  }
}

export { parseAssistantJsonText, parseBoundedProviderJson };

export function snapshotLlmHttpResponse(
  response: ProviderHttpResponse,
): ProviderHttpResponse {
  const snapshot = inspectLlmHttpResponse(response);
  if (snapshot.body_byte_length > MAX_PROVIDER_JSON_BYTES) {
    throw invalidResponse();
  }
  const body = new Uint8Array(snapshot.body_byte_length);
  Uint8Array.prototype.set.call(body, snapshot.body);
  return Object.freeze({
    body,
    headers: snapshot.headers,
    status: snapshot.status,
  });
}

export function snapshotLlmHttpResponseMetadata(
  response: ProviderHttpResponse,
) {
  const snapshot = inspectLlmHttpResponse(response);
  return Object.freeze({
    headers: snapshot.headers,
    status: snapshot.status,
    ...(snapshot.status === 429 ? { rate_limit_diagnostic: rateLimitDiagnostic(snapshot) } : {}),
  });
}

function inspectLlmHttpResponse(
  response: ProviderHttpResponse,
): Readonly<{
  body: Uint8Array;
  body_byte_length: number;
  headers: Readonly<Record<string, string>>;
  status: number;
}> {
  if (
    response === null ||
    typeof response !== "object" ||
    Array.isArray(response) ||
    (Object.getPrototypeOf(response) !== Object.prototype &&
      Object.getPrototypeOf(response) !== null)
  ) {
    throw invalidResponse();
  }
  const expected = ["body", "headers", "status"] as const;
  const keys = Reflect.ownKeys(response);
  if (
    keys.length !== expected.length ||
    keys.some((key) =>
      typeof key !== "string" ||
      !expected.some((name) => name === key)
    )
  ) throw invalidResponse();
  const body = ownEnumerableData(response, "body");
  const status = ownEnumerableData(response, "status");
  const headersValue = ownEnumerableData(response, "headers");
  const bodyByteLength = body instanceof Uint8Array && typedArrayByteLengthGetter !== undefined
    ? typedArrayByteLengthGetter.call(body)
    : undefined;
  if (
    !(body instanceof Uint8Array) ||
    typeof bodyByteLength !== "number" ||
    typeof status !== "number" ||
    !Number.isSafeInteger(status) ||
    status < 100 ||
    status > 599
  ) {
    throw invalidResponse();
  }
  const headers = snapshotHeaders(headersValue);
  return Object.freeze({
    body,
    body_byte_length: bodyByteLength,
    headers,
    status,
  });
}

function snapshotHeaders(value: unknown): Readonly<Record<string, string>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw invalidResponse();
  }
  const capturedHeaders: Record<string, string> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw invalidResponse();
    const headerValue = ownEnumerableData(value, key);
    if (typeof headerValue !== "string") throw invalidResponse();
    Object.defineProperty(capturedHeaders, key, {
      configurable: false,
      enumerable: true,
      value: headerValue,
      writable: false,
    });
  }
  const headerEntries: Array<[string, string]> = [];
  for (const [key, headerValue] of Object.entries(capturedHeaders)) {
    if (
      !isSafeProviderHeaderName(key) ||
      typeof headerValue !== "string" ||
      /[\r\n]/u.test(key) ||
      /[\r\n]/u.test(headerValue) ||
      key.toLowerCase() === "cookie" ||
      key.toLowerCase() === "host" ||
      key.toLowerCase() === ":authority"
    ) throw invalidResponse();
    headerEntries.push([key, headerValue]);
  }
  const headers = Object.fromEntries(headerEntries);
  return Object.freeze(headers);
}

function ownEnumerableData(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    !descriptor.enumerable
  ) {
    throw invalidResponse();
  }
  return descriptor.value;
}

function invalidResponse(): TypeError {
  return new TypeError("LLM chat response was invalid");
}
