import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

const MAX_PROVIDER_JSON_BYTES = 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;

/** Normalize completed assistant JSON text only; HTTP envelopes stay strict JSON. */
export function parseAssistantJsonText(content: string): unknown {
  const encoder = new TextEncoder();
  if (encoder.encode(content).byteLength > MAX_PROVIDER_JSON_BYTES) {
    throw new TypeError("Provider JSON was invalid");
  }
  const text = content.startsWith("\uFEFF") ? content.slice(1) : content;
  const fenced = /^[ \t\r\n]*```json[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t\r\n]*$/iu.exec(text);
  const value = parseBoundedProviderJson(encoder.encode(fenced?.[1] ?? text));
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (current === null || typeof current !== "object") continue;
    for (const [key, child] of Object.entries(current)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) {
        throw new TypeError("Provider JSON was invalid");
      }
      pending.push(child);
    }
  }
  return value;
}

export function parseBoundedProviderJson(body: Uint8Array): unknown {
  try {
    if (!(body instanceof Uint8Array) || body.byteLength > MAX_PROVIDER_JSON_BYTES) {
      throw new TypeError();
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    assertBoundedJsonDepth(text);
    parseWithoutDuplicateKeys(text, false);
    return JSON.parse(text) as unknown;
  } catch {
    throw new TypeError("Provider JSON was invalid");
  }
}

function assertBoundedJsonDepth(text: string): void {
  let depth = 0;
  let escaped = false;
  let inString = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === "\"") {
        inString = false;
      }
      continue;
    }
    if (character === "\"") {
      inString = true;
      continue;
    }
    if (character === "{" || character === "[") {
      depth += 1;
      if (depth > MAX_PROVIDER_JSON_DEPTH) throw new TypeError();
    } else if (character === "}" || character === "]") {
      depth -= 1;
      if (depth < 0) throw new TypeError();
    }
  }
}
