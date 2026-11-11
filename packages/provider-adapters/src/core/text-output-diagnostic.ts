import {
  textGenerationOutputDiagnosticV1Schema,
  type TextGenerationOutputDiagnosticV1,
  type TextGenerationRequest,
} from "@onepix/model-ports";

type Diagnostic = TextGenerationOutputDiagnosticV1;
type Allowance = Pick<TextGenerationRequest, "max_output_tokens">;
type ResponsesRequest = Allowance & { readonly selection?: Pick<TextGenerationRequest["selection"], "model_id"> };
const recorded = new WeakMap<object, Diagnostic>();
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
const tokenSchema = textGenerationOutputDiagnosticV1Schema.shape.reported_tokens.unwrap();
const reasonSchema = textGenerationOutputDiagnosticV1Schema.shape.completion_reason;

function field(value: unknown, key: string): unknown {
  try {
    if (value === null || typeof value !== "object") return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && "value" in descriptor ? descriptor.value : undefined;
  } catch { return undefined; }
}

// Evidence must not come from an envelope the strict decoder would reject for
// hostile structure. Inspect descriptors without executing accessors or iterators.
function safeTree(value: unknown): boolean {
  const pending = [value];
  const seen = new WeakSet<object>();
  let count = 0;
  try {
    while (pending.length > 0) {
      const current = pending.pop();
      if (++count > 100_000) return false;
      if (current === null || typeof current !== "object") continue;
      if (seen.has(current)) return false;
      seen.add(current);
      const prototype = Object.getPrototypeOf(current);
      if (prototype !== Object.prototype && prototype !== null && prototype !== Array.prototype) return false;
      if (Object.getOwnPropertySymbols(current).length > 0) return false;
      for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(current))) {
        if (["__proto__", "constructor", "prototype"].includes(key) || !("value" in descriptor)) return false;
        pending.push(descriptor.value);
      }
    }
    return true;
  } catch { return false; }
}

function array(value: unknown, maximum = 64): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const length = field(value, "length");
  return typeof length === "number" && Number.isInteger(length) && length >= 0 && length <= maximum
    ? Array.from({ length }, (_, index) => field(value, String(index))) : undefined;
}

function finish(value: unknown): Diagnostic["completion_reason"] {
  const parsed = reasonSchema.safeParse(value);
  return parsed.success ? parsed.data : "unknown";
}

function usage(value: unknown, responses = false) {
  const parsed = tokenSchema.safeParse({
    input_tokens: field(value, responses ? "input_tokens" : "prompt_tokens"),
    output_tokens: field(value, responses ? "output_tokens" : "completion_tokens"),
    total_tokens: field(value, "total_tokens"),
  });
  return parsed.success ? { reported_tokens: parsed.data } : {};
}

function immutable(value: unknown): Diagnostic {
  const parsed = textGenerationOutputDiagnosticV1Schema.parse(value);
  if (parsed.reported_tokens) Object.freeze(parsed.reported_tokens);
  return Object.freeze(parsed);
}

function base(request: Allowance, responseBytes: number | undefined): Diagnostic {
  return immutable({
    schema_version: 1,
    boundary: "response",
    classification: "invalid_response",
    completion_reason: "unknown",
    requested_output_tokens: request.max_output_tokens,
    ...(responseBytes === undefined ? {} : { response_bytes: responseBytes }),
  });
}

/** Projects only known fields. Bad usage cannot hide an explicit stop or refusal. */
export function observeChatOutput(request: Allowance, responseBytes: number | undefined, wire: unknown): Diagnostic {
  const diagnostic = base(request, responseBytes);
  if (!safeTree(wire)) return diagnostic;
  const choices = array(field(wire, "choices"), 1);
  if (choices?.length !== 1) return diagnostic;
  const choice = choices[0];
  const message = field(choice, "message");
  if (field(choice, "index") !== 0 || field(message, "role") !== "assistant") return diagnostic;
  const tools = field(message, "tool_calls");
  if (tools !== undefined && tools !== null && array(tools, 0) === undefined) return diagnostic;
  if (["audio", "function_call"].some(key => field(message, key) != null)) return diagnostic;
  const content = field(message, "content");
  const refusal = field(message, "refusal");
  const completion = finish(field(choice, "finish_reason"));
  if (refusal != null && typeof refusal !== "string") return diagnostic;
  const refused = completion === "content_filter" || typeof refusal === "string" && refusal.length > 0;
  if (!refused && typeof content !== "string" && !(completion === "length" && content === null)) return diagnostic;
  const classification: Diagnostic["classification"] = refused ? "refused"
    : completion === "length" ? "truncated"
    : completion === "stop" && typeof content === "string" ? (content.trim() ? "complete" : "empty")
    : "invalid_response";
  return immutable({
    ...diagnostic,
    ...usage(field(wire, "usage")),
    ...(typeof content === "string" ? { content_bytes: bytes(content) } : {}),
    completion_reason: refused && completion !== "content_filter" ? "refusal" : completion,
    classification,
    boundary: refused || classification === "empty" ? "content" : "response",
  });
}

const responsesItemTypes = [
  "message", "reasoning", "web_search_call", "web_extractor_call",
  "code_interpreter_call", "web_search_image_call", "image_search_call",
];

export function observeResponsesOutput(request: ResponsesRequest, responseBytes: number | undefined, wire: unknown): Diagnostic {
  const diagnostic = base(request, responseBytes);
  if (!safeTree(wire) || field(wire, "object") !== "response") return diagnostic;
  const model = field(wire, "model");
  if (typeof model !== "string" || model.length === 0 || model.length > 128 ||
      (request.selection !== undefined && model !== request.selection.model_id)) return diagnostic;
  const output = array(field(wire, "output"));
  if (!output || output.some(item => !responsesItemTypes.some(type => type === field(item, "type")))) return diagnostic;
  const status = field(wire, "status");
  if (status !== "completed" && status !== "incomplete") return diagnostic;
  const truncated = status === "incomplete" && field(field(wire, "incomplete_details"), "reason") === "max_output_tokens";
  const messages = output.filter(item => field(item, "type") === "message");
  // A model may exhaust the allowance while thinking, before emitting assistant text.
  if (messages.length === 0 && truncated && output.length > 0 && output.every(item => field(item, "type") === "reasoning")) {
    return immutable({ ...diagnostic, ...usage(field(wire, "usage"), true), classification: "truncated", completion_reason: "max_output_tokens" });
  }
  if (messages.length !== 1 || field(messages[0], "role") !== "assistant") return diagnostic;
  const messageStatus = field(messages[0], "status");
  if (messageStatus !== "completed" && messageStatus !== "incomplete") return diagnostic;
  const content = array(field(messages[0], "content"));
  if (!content?.length) return diagnostic;
  const parts: string[] = [];
  let refused = false;
  for (const part of content) {
    const type = field(part, "type");
    const text = field(part, "text");
    const refusal = field(part, "refusal");
    if (type === "refusal" && typeof refusal === "string" && refusal.length > 0) refused = true;
    else if (type === "output_text" && typeof text === "string") parts.push(text);
    else return diagnostic;
  }
  const text = parts.join("");
  const classification: Diagnostic["classification"] = refused ? "refused" : truncated ? "truncated"
    : status === "completed" ? (text.trim() ? "complete" : "empty") : "invalid_response";
  return immutable({
    ...diagnostic,
    ...usage(field(wire, "usage"), true),
    ...(parts.length > 0 ? { content_bytes: bytes(text) } : {}),
    completion_reason: refused ? "refusal" : truncated ? "max_output_tokens" : status === "completed" ? "completed" : "unknown",
    classification,
    boundary: refused || classification === "empty" ? "content" : "response",
  });
}

export function outputFailureDiagnostic(diagnostic: Diagnostic, boundary: Diagnostic["boundary"], classification: Diagnostic["classification"]): Diagnostic {
  return ["truncated", "refused", "empty"].includes(diagnostic.classification)
    ? diagnostic : immutable({ ...diagnostic, boundary, classification });
}

export function completedOutputDiagnostic(diagnostic: Diagnostic, boundary: Diagnostic["boundary"]): Diagnostic {
  return immutable({ ...diagnostic, boundary, classification: "complete" });
}

/** Only errors marked inside the decoder can supply this observation. */
export function markTextOutputError<T extends object>(error: T, diagnostic: Diagnostic): T {
  recorded.set(error, immutable(diagnostic));
  return error;
}

export function readTextOutputDiagnostic(error: unknown): Diagnostic | undefined {
  return error !== null && typeof error === "object" ? recorded.get(error) : undefined;
}
