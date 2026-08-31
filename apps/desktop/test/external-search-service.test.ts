import { describe, expect, it } from "vitest";

import type { SearchConnectorSettingsViewV1 } from "@onepix/contracts";

import { ExternalSearchService } from "../src/main/external-search-service.js";

const view: SearchConnectorSettingsViewV1 = {
  connectors: [
    { configured: true, enabled: true, id: "exa", primary: false },
    { configured: true, enabled: true, id: "tavily", primary: true },
  ],
  schema_version: 1,
};

describe("ExternalSearchService", () => {
  it("orders enabled connectors by the selected primary", async () => {
    const calls: string[] = [];
    const service = new ExternalSearchService({
      clock: { now: () => new Date("2026-09-01T00:00:00.000Z") },
      settings: {
        get: async () => view,
        resolveCredential: async (id) => `${id}-key`,
      },
      transport: {
        async request(request) {
          calls.push(request.url);
          return { body: { results: [] }, status: 200 };
        },
      },
    });

    const result = await service.search({
      max_results: 1,
      query: "onePix",
      safe_search: "strict",
      schema_version: 1,
    }, new AbortController().signal);

    expect(result.provider_id).toBe("tavily");
    expect(calls).toEqual(["https://api.tavily.com/search"]);
  });

  it("tests only the requested connector and returns a sanitized result", async () => {
    const calls: string[] = [];
    const service = new ExternalSearchService({
      clock: { now: () => new Date("2026-09-01T00:00:00.000Z") },
      settings: {
        get: async () => view,
        resolveCredential: async (id) => `${id}-key`,
      },
      transport: {
        async request(request) {
          calls.push(request.url);
          return { body: { results: [] }, status: 401 };
        },
      },
    });

    await expect(service.test("exa")).resolves.toEqual({
      connector_id: "exa",
      error_code: "invalid_credential",
      schema_version: 1,
      status: "failed",
    });
    expect(calls).toEqual(["https://api.exa.ai/search"]);
  });

  it("does not broaden a planning run to a newly available connector", async () => {
    const calls: string[] = [];
    const service = new ExternalSearchService({
      clock: { now: () => new Date("2026-09-01T00:00:00.000Z") },
      settings: {
        get: async () => view,
        resolveCredential: async (id) => `${id}-key`,
      },
      transport: {
        async request(request) {
          calls.push(request.url);
          return { body: { results: [] }, status: 200 };
        },
      },
    });

    const result = await service.searchAdmitted(["exa"], {
      max_results: 1,
      query: "onePix",
      safe_search: "strict",
      schema_version: 1,
    }, new AbortController().signal);

    expect(result.provider_id).toBe("exa");
    expect(calls).toEqual(["https://api.exa.ai/search"]);
  });
});
