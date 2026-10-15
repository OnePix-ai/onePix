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

  it("accepts a successful Exa test response containing an untitled result", async () => {
    const service = new ExternalSearchService({
      clock: { now: () => new Date("2026-09-01T00:00:00.000Z") },
      settings: {
        get: async () => view,
        resolveCredential: async () => "exa-fixture",
      },
      transport: {
        async request() {
          return {
            body: { results: [{ title: "", text: "source content", url: "https://example.com/report" }] },
            status: 200,
          };
        },
      },
    });

    await expect(service.test("exa")).resolves.toEqual({
      connector_id: "exa",
      schema_version: 1,
      status: "connected",
    });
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
it("executes the original connector pin without consulting current defaults or credentials",async()=>{
 const pin={connector_id:"exa" as const,credential_version:"3a6f8ea9-9ec2-4596-a3b9-5740b372c8a0",adapter_version:"1.0.0" as const};let networkCalls=0;let unavailable=false;
 const service=new ExternalSearchService({clock:{now:()=>new Date("2026-09-23T00:00:00.000Z")},settings:{
   async get(){throw Error("current defaults must not be read");},async resolveCredential(){throw Error("current credential must not be used");},
   async pinConnector(){return pin;},async resolvePinnedCredential(original){expect(original).toEqual(pin);if(unavailable)throw Error("Original search connector is unavailable");return "original-key";},
 },transport:{async request(input){networkCalls++;expect(input.headers["x-api-key"]).toBe("original-key");return {body:{results:[]},status:200};}}});
 expect(await service.pinConnectors(["exa"])).toEqual([pin]);
 const request={schema_version:1 as const,query:"Evidence",max_results:1,safe_search:"strict" as const};
 await expect(service.searchPinned([pin],request,new AbortController().signal)).resolves.toMatchObject({provider_id:"exa"});
 unavailable=true;await expect(service.searchPinned([pin],request,new AbortController().signal)).rejects.toThrow();expect(networkCalls).toBe(1);
});

it("accounts each pinned network attempt before transport and passes streamed byte accounting",async()=>{
 const pin={connector_id:"exa" as const,credential_version:"3a6f8ea9-9ec2-4596-a3b9-5740b372c8a0",adapter_version:"1.0.0" as const};let calls=0;const usage:{network_requests:number;bytes:number}[]=[];
 const service=new ExternalSearchService({clock:{now:()=>new Date("2026-09-27T00:00:00Z")},settings:{get:async()=>{throw Error("no current defaults");},resolveCredential:async()=>{throw Error("no current secret");},resolvePinnedCredential:async()=>"original-key"},transport:{request:async(_request,_signal,accept)=>{expect(usage[0]?.network_requests).toBe(1);calls++;await accept!(32);return {body:{results:[]},status:200};}}});
 const request={schema_version:1 as const,query:"Sources",max_results:1,safe_search:"strict" as const};
 await service.searchPinned([pin],request,new AbortController().signal,async value=>{usage.push(value);});expect(usage[1]).toEqual({network_requests:0,bytes:32});
 await expect(service.searchPinned([pin],request,new AbortController().signal,async()=>{throw Error("research_budget_exhausted");})).rejects.toThrow();expect(calls).toBe(1);
});
