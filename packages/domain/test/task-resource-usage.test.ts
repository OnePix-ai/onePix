import { describe, expect, it } from "vitest";

import { taskResourceUsageSchema } from "../src/index.js";

const base = {
  active_execution_ms: 20,
  cache_eligible_lookups: 4,
  cache_hits: 3,
  first_response_ms: 120,
  generation_requests: 2,
  input_tokens: 11,
  output_tokens: 5,
  schema_version: 1 as const,
  token_reporting: "complete" as const,
};

describe("TaskResourceUsageV1", () => {
  it("accepts the exact bounded aggregate projection", () => {
    expect(taskResourceUsageSchema.parse(base)).toEqual(base);
  });

  it("rejects unknown keys, unsafe integers, and inconsistent cache counters", () => {
    expect(() => taskResourceUsageSchema.parse({ ...base, secret: "token" })).toThrow();
    expect(() => taskResourceUsageSchema.parse({
      ...base,
      generation_requests: Number.MAX_SAFE_INTEGER + 1,
    })).toThrow();
    expect(() => taskResourceUsageSchema.parse({
      ...base,
      cache_eligible_lookups: 2,
      cache_hits: 3,
    })).toThrow();
    expect(() => taskResourceUsageSchema.parse({
      ...base,
      cache_eligible_lookups: null,
    })).toThrow();
  });

  it("keeps token availability aligned with its reporting state", () => {
    expect(taskResourceUsageSchema.parse({
      ...base,
      input_tokens: null,
      output_tokens: null,
      token_reporting: "not_applicable",
    })).toBeDefined();
    expect(taskResourceUsageSchema.parse({
      ...base,
      input_tokens: null,
      output_tokens: null,
      token_reporting: "partial",
    })).toBeDefined();
    expect(() => taskResourceUsageSchema.parse({
      ...base,
      input_tokens: null,
      token_reporting: "partial",
    })).toThrow();
    expect(() => taskResourceUsageSchema.parse({
      ...base,
      token_reporting: "not_applicable",
    })).toThrow();
    expect(() => taskResourceUsageSchema.parse({
      ...base,
      first_response_ms: null,
      generation_requests: 0,
      input_tokens: null,
      output_tokens: null,
      token_reporting: "partial",
    })).toThrow();
  });
});
