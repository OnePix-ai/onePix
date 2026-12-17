import { MAX_TEXT_GENERATION_PROMPT_BYTES, MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES } from "@onepix/model-ports";

const textBodyLimits = new WeakMap<Uint8Array, number>();

// Control characters can expand sixfold in JSON. Reserve space for the codec envelope.
export const MAX_TEXT_GENERATION_BODY_BYTES = 6 * MAX_TEXT_GENERATION_PROMPT_BYTES + 16 * 1_024;
export const MAX_MULTIMODAL_GENERATION_BODY_BYTES = MAX_TEXT_GENERATION_BODY_BYTES +
  4 * Math.ceil(MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES / 3);

/** Used by trusted text codecs after validating the text generation request. */
export function encodeProviderTextBody(
  value: { input: string } | { messages: readonly { role: string; content: unknown }[] },
  containsImages = false,
): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(value));
  // An unmarked image array must not inherit the expanded text-only allowance.
  if (containsImages) {
    textBodyLimits.set(body, MAX_MULTIMODAL_GENERATION_BODY_BYTES);
  } else if ("input" in value || value.messages.every(message => typeof message.content === "string")) {
    textBodyLimits.set(body, MAX_TEXT_GENERATION_BODY_BYTES);
  }
  return body;
}

export function providerTextBodyLimit(body: Uint8Array): number | undefined {
  return textBodyLimits.get(body);
}
