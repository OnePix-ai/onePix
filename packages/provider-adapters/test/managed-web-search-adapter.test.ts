import { describe, expect, it, vi } from "vitest";

import type { ManagedTextGenerationPort } from "@onepix/model-ports";
import { ManagedWebSearchAdapter } from "../src/research/managed-web-search-adapter.js";

const selection = {
  model_id: "qwen3.8-max",
  profile_id: "provider_profile_01j80000000000000000000000",
  provider_id: "aliyun-token-plan",
} as const;

function dependencies(generateManaged: ManagedTextGenerationPort["generateManaged"]) {
  return {
    clock: { now: () => new Date("2026-08-30T00:00:00.000Z") },
    correlationId: () => `correlation_${"a".repeat(26)}` as const,
    generation: { generate: vi.fn(), generateManaged },
    providerId: "aliyun-token-plan",
    selection,
    taskId: "task_web_research",
  };
}

const request = {
  max_results: 5,
  query: "onePix planning",
  safe_search: "strict",
  schema_version: 1,
} as const;

describe("ManagedWebSearchAdapter", () => {
  it("requests managed search and returns normalized attributable sources", async () => {
    const generateManaged = vi.fn(async (
      _request: Parameters<ManagedTextGenerationPort["generateManaged"]>[0],
      _signal: AbortSignal,
    ) => ({
      adapter: { id: "aliyun-token-plan", version: "1.0.0" },
      diagnostics: [],
      managed_tool_trace: [{
        citations: [{ title: "Source", url: "https://example.com/source" }],
        elapsed_ms: 10,
        result_count: 1,
        status: "completed" as const,
        tool: "web_search" as const,
      }],
      response: {
        results: [{
          published_at: null,
          snippet: "Evidence",
          title: "Source",
          url: "https://example.com/source",
        }],
      },
      response_format: "json" as const,
      usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
    }));
    const page = await new ManagedWebSearchAdapter(dependencies(generateManaged)).search(
      request,
      new AbortController().signal,
    );

    expect(generateManaged).toHaveBeenCalledOnce();
    expect(generateManaged.mock.calls[0]?.[0]).toMatchObject({
      managed_tool_budget: { max_calls: 1 },
      managed_tools: ["web_search"],
      response_format: "json",
      selection,
      temperature: 0,
    });
    expect(page).toMatchObject({
      fetched_at: "2026-08-30T00:00:00.000Z",
      provider_id: "aliyun-token-plan",
      query: "onePix planning",
      results: [{
        canonical_url: "https://example.com/source",
        result_id: expect.stringMatching(/^source_[a-f0-9]{16}$/u),
      }],
    });
    expect(page.page_digest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("fails when the Provider did not execute admitted search", async () => {
    const generateManaged = vi.fn(async () => ({
      adapter: { id: "aliyun-token-plan", version: "1.0.0" },
      diagnostics: [],
      managed_tool_trace: [],
      response: { results: [] },
      response_format: "json" as const,
    }));

    await expect(new ManagedWebSearchAdapter(dependencies(generateManaged)).search(
      request,
      new AbortController().signal,
    )).rejects.toThrow("unavailable");
  });

  it("rejects URLs not attributable to the managed trace", async () => {
    const generateManaged = vi.fn(async () => ({
      adapter: { id: "aliyun-token-plan", version: "1.0.0" },
      diagnostics: [],
      managed_tool_trace: [{
        citations: [{ title: "Expected", url: "https://example.com/expected" }],
        elapsed_ms: 10,
        result_count: 1,
        status: "completed" as const,
        tool: "web_search" as const,
      }],
      response: { results: [{
        published_at: null,
        snippet: "Invented",
        title: "Invented",
        url: "https://example.com/invented",
      }] },
      response_format: "json" as const,
    }));

    await expect(new ManagedWebSearchAdapter(dependencies(generateManaged)).search(
      request,
      new AbortController().signal,
    )).rejects.toThrow("invalid");
  });
});
