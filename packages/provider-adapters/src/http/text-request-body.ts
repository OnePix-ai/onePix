import { isBailianChatOrigin, MAX_TEXT_GENERATION_PROMPT_BYTES, MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES } from "@onepix/model-ports";
import type { ProviderHttpRequest } from "./contracts.js";

const textBodyLimits = new WeakMap<Uint8Array, number>();
const dashScopePaths = new WeakMap<Uint8Array, string>();
export const DASH_SCOPE_TEXT_PATH = "/services/aigc/text-generation/generation";
export const DASH_SCOPE_MULTIMODAL_PATH = "/services/aigc/multimodal-generation/generation";

// Control characters can expand sixfold in JSON. Reserve space for the codec envelope.
export const MAX_TEXT_GENERATION_BODY_BYTES = 6 * MAX_TEXT_GENERATION_PROMPT_BYTES + 16 * 1_024;
export const MAX_MULTIMODAL_GENERATION_BODY_BYTES = MAX_TEXT_GENERATION_BODY_BYTES +
  4 * Math.ceil(MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES / 3);

type ChatEnvelope = { messages: readonly { role: string; content: unknown }[] };

function onlyText(content: unknown): boolean {
  return typeof content === "string" || (Array.isArray(content) && content.every((part: unknown) =>
    part !== null && typeof part === "object" && Object.keys(part).length === 1 &&
    "text" in part && typeof part.text === "string"));
}

/** Used by trusted text codecs after validating the text generation request. */
export function encodeProviderTextBody(
  value: { input: string | ChatEnvelope } | ChatEnvelope,
  containsImages = false,
): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(value));
  if ("input" in value && typeof value.input !== "string") {
    const multimodal = containsImages || value.input.messages.some(message => Array.isArray(message.content));
    dashScopePaths.set(body, multimodal ? DASH_SCOPE_MULTIMODAL_PATH : DASH_SCOPE_TEXT_PATH);
  }
  // An unmarked image array must not inherit the expanded text-only allowance.
  if (containsImages) {
    textBodyLimits.set(body, MAX_MULTIMODAL_GENERATION_BODY_BYTES);
  } else if ("input" in value
    ? typeof value.input === "string" || value.input.messages.every(({ content }) => onlyText(content))
    : value.messages.every(message => typeof message.content === "string")) {
    textBodyLimits.set(body, MAX_TEXT_GENERATION_BODY_BYTES);
  }
  return body;
}

export function providerTextBodyLimit(body: Uint8Array): number | undefined {
  return textBodyLimits.get(body);
}

export function matchesTextBodyTarget(request: ProviderHttpRequest): boolean {
  if (request.body === undefined) return false;
  const nativePath = dashScopePaths.get(request.body);
  if (nativePath !== undefined) {
    return isBailianChatOrigin(request.origin) && request.path === "/api/v1" + nativePath &&
      request.redirectPolicy === "reject" && request.query === undefined;
  }
  if (providerTextBodyLimit(request.body) === MAX_MULTIMODAL_GENERATION_BODY_BYTES) {
    return request.path.endsWith("/chat/completions") && request.redirectPolicy === "reject";
  }
  return /\/(?:chat\/completions|responses)$/u.test(request.path);
}
