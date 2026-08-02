import { describe, expect, it } from "vitest";

import { parseDashScopeProviderJson } from "../src/dashscope/schemas.js";
import {
  openAiImageResponseSchema,
  parseOpenAiImageProviderJson,
} from "../src/openai-image/schemas.js";
import {
  parseSeedreamProviderJson,
  seedreamImageResponseSchema,
} from "../src/volcengine-ark/schemas.js";

const encode = (value: string) => new TextEncoder().encode(value);

function openAiResponse(base64: string) {
  return { created: 0, data: [{ b64_json: base64 }] };
}

function seedreamResponse(base64: string) {
  return {
    created: 0,
    data: [{ b64_json: base64 }],
    model: "doubao-seedream-5-0-260128",
  };
}

describe("direct-media provider schema hardening", () => {
  it.each([
    ["AAAA", true],
    ["AA==", true],
    ["Aa==", false],
    ["A0==", false],
    ["A+==", false],
    ["A/==", false],
    ["AAA=", true],
    ["AAa=", false],
    ["AA1=", false],
    ["AA+=", false],
    ["AA/=", false],
  ])("accepts only canonical Base64 pad bits for %s", (base64, accepted) => {
    expect(openAiImageResponseSchema.safeParse(openAiResponse(base64)).success).toBe(accepted);
    expect(seedreamImageResponseSchema.safeParse(seedreamResponse(base64)).success).toBe(accepted);
  });

  it.each([
    ["DashScope", parseDashScopeProviderJson],
    ["OpenAI Image", parseOpenAiImageProviderJson],
    ["Volcengine Ark", parseSeedreamProviderJson],
  ])("bounds %s JSON structure before parsing", (_name, parseProviderJson) => {
    expect(() => parseProviderJson(encode("}"))).toThrow("Provider JSON was invalid");
    expect(() => parseProviderJson(encode(`${"[".repeat(65)}${"]".repeat(65)}`)))
      .toThrow("Provider JSON was invalid");
    expect(parseProviderJson(encode('{"escaped":"\\\\\\\""}'))).toEqual({ escaped: '\\"' });
  });
});
