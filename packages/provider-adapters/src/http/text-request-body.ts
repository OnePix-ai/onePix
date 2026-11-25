import { MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES } from "@onepix/model-ports";

const textBodyLimits = new WeakMap<Uint8Array, number>();

// A 1 MiB prompt can expand sixfold when JSON escapes control characters.
export const MAX_TEXT_GENERATION_BODY_BYTES = 6 * 1_024 * 1_024 + 16 * 1_024;
export const MAX_MULTIMODAL_GENERATION_BODY_BYTES = MAX_TEXT_GENERATION_BODY_BYTES +
  4 * Math.ceil(MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES / 3);

/** Used by trusted text codecs after validating the text generation request. */
export function encodeProviderTextBody(value: unknown, containsImages = false): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(value));
  textBodyLimits.set(body, containsImages ? MAX_MULTIMODAL_GENERATION_BODY_BYTES : MAX_TEXT_GENERATION_BODY_BYTES);
  return body;
}

export function providerTextBodyLimit(body: Uint8Array): number | undefined {
  return textBodyLimits.get(body);
}
