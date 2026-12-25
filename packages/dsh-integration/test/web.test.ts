import { expect, it, vi } from "vitest";
import { searchWeb } from "../src/web.js";

const request = { query: "park", maxResults: 1 };
const result = { provider_id: "b", query: "park", results: [{ canonical_url: "https://example.org/", title: "Park", snippet: "city park" }] };

it("respects the pinned provider over ambient defaults, preserves evidence and forwards cancellation", async () => {
  vi.stubEnv("DSH_WEB_SEARCH_PROVIDER", "a");
  try {
    const signal = new AbortController().signal;
    const denied = vi.fn(async () => result);
    const approved = vi.fn(async () => result);
    const page = await searchWeb([{id:"a", search:denied}, {id:"b", search:approved}], "b", request, signal);
    expect(page).toBe(result);
    expect(denied).not.toHaveBeenCalled();
    expect(approved).toHaveBeenCalledWith(request, signal);
  } finally { vi.unstubAllEnvs(); }
});

it("rejects conflicting IDs, missing pins and pre-aborted work before touching any connector", async () => {
  const search = vi.fn(async () => result);
  const provider = {id:"b", search};
  const controller = new AbortController();
  await expect(searchWeb([provider,provider], "b", request, controller.signal)).rejects.toThrow();
  await expect(searchWeb([provider], "missing", request, controller.signal)).rejects.toThrow();
  controller.abort();
  await expect(searchWeb([provider], "b", request, controller.signal)).rejects.toThrow();
  expect(search).not.toHaveBeenCalled();
});

it("never reuses a digest for a truncated or substituted page", async () => {
  for (const mismatched of [{...result, provider_id:"a"}, {...result,query:"else"}, {...result, results: result.results.concat(result.results)}]) {
    await expect(searchWeb([{id:"b", search: async () => mismatched}], "b", request, new AbortController().signal))
      .rejects.toThrow("web_evidence_mismatch");
  }
});
