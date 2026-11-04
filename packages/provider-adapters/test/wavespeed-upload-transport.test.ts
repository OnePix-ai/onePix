import { describe, expect, it } from "vitest";
import type { SafeProviderProfileV4, StrictJsonRecord } from "@onepix/model-ports";
import { createProviderConfigSnapshot, waveSpeedTemplate, ProviderEndpointPolicy, ProviderHttpTransport, type ProviderMediaHttpRequest } from "@onepix/provider-adapters/node";
import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";
import { withProviderHttpTransportRequestExecutor } from "../src/internal/provider-http-transport-test-seam.js";
const now = Date.parse("2026-11-05T01:00:00Z");
const rawUrl = "https://storage-dynamic.example/bucket/a%2Fb.wav?z=one+two&sig=a%2fb%3D&z=last";
const ticketBody = (upload = {}) => ({
  code: 200,
  data: {
    type: "audio",
    download_url: "https://static.wavespeed.ai/input.wav",
    filename: "renamed.wav",
    size: 3,
    upload: {
      method: "PUT",
      url: rawUrl,
      headers: {
        "Content-Type": "audio/wav",
        "If-None-Match": "*"
      },
      expires_at: "2026-11-05T01:05:00Z",
      ...upload
    }
  }
});
type JsonFixtureRequest = Omit<ProviderMediaHttpRequest, "multipart">;
function request(json: StrictJsonRecord = {
  filename: "left.wav",
  size: 3,
  content_type: "audio/wav"
}): JsonFixtureRequest {
  return {
    credential: {
      credential_ref: "credential_01j00000000000000000000000",
      placements: [{
        kind: "bearer"
      }],
      purpose: {
        authorization: "bearer",
        kind: "provider-http",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "wavespeed"
      }
    },
    deadline_at_ms: now + 10_000,
    headers: {
      accept: "application/json"
    },
    json,
    limits: {
      connect_timeout_ms: 100,
      first_byte_timeout_ms: 100,
      idle_timeout_ms: 100,
      total_timeout_ms: 1000
    },
    method: "POST",
    operation: "non-idempotent-submit",
    origin: "https://api.wavespeed.ai",
    path: "/api/v3/media/uploads",
    proxy: null,
    redirectPolicy: "reject"
  };
}
function setup(body = ticketBody(), options: {
  privateStorage?: boolean;
  putStatus?: number;
  oversize?: boolean;
  apiOrigin?: string;
} = {}) {
  const boundary = createProviderMediaHttpBoundary();
  const template = waveSpeedTemplate();
  const endpoint = template.profile_defaults.endpoint;
  if (endpoint.kind !== "https") throw new Error("Expected an HTTPS WaveSpeed fixture endpoint");
  const profile: SafeProviderProfileV4 = { ...template.profile_defaults, endpoint: { kind: "https", proxy: endpoint.proxy, origin: options.apiOrigin ?? endpoint.origin }, alias: "wavespeed", config: {}, display_name: "WaveSpeed", enabled: true, credential_ref: "credential_01j00000000000000000000000" as const, profile_id: "provider_profile_01j00000000000000000000000" as const, provider_id: "wavespeed", template_id: "wavespeed", template_version: 1 };
  const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, profiles: [profile], defaults: {}, agent_defaults: {} });
  const authority = boundary.issueWaveSpeedUploadAuthority(profile, snapshot);
  const calls: {
    url: string;
    method: string;
    headers: any;
    bytes: number[];
  }[] = [];
  let credentialResolutions = 0;
  const config = withProviderHttpTransportRequestExecutor({
    clock: {
      now: () => now
    },
    endpointPolicy: new ProviderEndpointPolicy({
      lookup: async hostname => [{
        address: options.privateStorage && hostname === "storage-dynamic.example" ? "127.0.0.1" : "93.184.216.34",
        family: 4 as const
      }]
    }),
    credentialResolver: {
      async resolve() {
        credentialResolutions++;
        return {
          async use(operation: any) {
            return operation(new TextEncoder().encode("mock-key"));
          },
          dispose() {}
        };
      }
    }
  }, (async (url: any, input: any) => {
    const chunks: number[] = [];
    if (input.body) for await (const chunk of input.body) chunks.push(...(typeof chunk === "number" ? [chunk] : chunk));
    calls.push({
      url: String(url),
      method: input.method,
      headers: input.headers,
      bytes: chunks
    });
    return {
      statusCode: calls.length === 1 ? 200 : options.putStatus ?? 204,
      headers: {},
      body: async function* () {
        if (calls.length === 1) yield new TextEncoder().encode(JSON.stringify(body));
      }()
    };
  }) as never);
  const transport = boundary.createTransport(config as never);
  const grant = boundary.grantIssuer.issue({
    byte_length: 3,
    content_type: "audio/wav",
    filename: "left.wav",
    kind: "audio",
    async *open() {
      yield Uint8Array.of(1, 2, 3, ...(options.oversize ? [4] : []));
    }
  });
  return {
    transport,
    boundary,
    profile,
    snapshot,
    authority,
    grant,
    calls,
    credentialResolutions: () => credentialResolutions,
    config
  };
}
const signed = (ticket: any, grant: any): ProviderMediaHttpRequest => ({
  ...request(),
  credential: undefined,
  json: undefined,
  headers: {},
  operation: "idempotent-submit",
  waveSpeedUpload: {
    ticket,
    grant,
    profile_id: "provider_profile_01j00000000000000000000000"
  }
}) as any;
describe("WaveSpeed authenticated native signed upload", () => {
  it("preserves the current opaque URL, ticket headers and raw bytes without bearer on dynamic PUT", async () => {
    const {
      transport,
      authority,
      grant,
      calls
    } = setup();
    const ticket = await transport.request({
      ...request(),
      waveSpeedUploadSource: grant, waveSpeedUploadAuthority: authority
    } as any, new AbortController().signal);
    await transport.request(signed(ticket, grant), new AbortController().signal);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers.authorization).toBe("Bearer mock-key");
    expect(calls[1]).toMatchObject({
      url: rawUrl,
      method: "PUT",
      bytes: [1, 2, 3]
    });
    expect(calls[1]!.headers).toMatchObject({
      "Content-Type": "audio/wav",
      "If-None-Match": "*",
      "content-length": "3"
    });
    expect(Object.keys(calls[1]!.headers).map(x => x.toLowerCase())).not.toContain("authorization");
    await expect(transport.request(signed(ticket, grant), new AbortController().signal)).rejects.toBeDefined();
  });
  it("rejects copied receipt, foreign grant and generic direct PUT without network", async () => {
    const {
      transport,
      authority,
      grant,
      calls,
      config
    } = setup();
    const ticket = await transport.request({
      ...request(),
      waveSpeedUploadSource: grant, waveSpeedUploadAuthority: authority
    } as any, new AbortController().signal);
    await expect(transport.request(signed({
      ...ticket
    }, grant), new AbortController().signal)).rejects.toBeDefined();
    await expect(transport.request(signed(ticket, {
      ...grant
    }), new AbortController().signal)).rejects.toBeDefined();
    await expect(new ProviderHttpTransport(config as never).request({
      ...request(),
      method: "PUT"
    } as never, new AbortController().signal)).rejects.toBeDefined();
    expect(calls).toHaveLength(1);
  });
  it.each([{
    method: "POST"
  }, {
    url: "http://storage-dynamic.example/a"
  }, {
    url: "https://u:p@storage-dynamic.example/a"
  }, {
    headers: {
      Authorization: "Bearer evil"
    }
  }, {
    expires_at: "2026-11-05T00:59:00Z"
  }])("rejects unsafe or expired authenticated ticket %j before storage access", async upload => {
    const {
      transport,
      authority,
      grant,
      calls
    } = setup(ticketBody(upload));
    let ticket;
    try {
      ticket = await transport.request({
        ...request(),
        waveSpeedUploadSource: grant, waveSpeedUploadAuthority: authority
      } as any, new AbortController().signal);
    } catch {}
    if (ticket) await expect(transport.request(signed(ticket, grant), new AbortController().signal)).rejects.toBeDefined();
    expect(calls).toHaveLength(1);
  });
  it("rejects private storage DNS and storage redirects", async () => {
    for (const options of [{
      privateStorage: true
    }, {
      putStatus: 307
    }]) {
      const {
        transport,
        authority,
        grant,
        calls
      } = setup(ticketBody(), options);
      const ticket = await transport.request({
        ...request(),
        waveSpeedUploadSource: grant, waveSpeedUploadAuthority: authority
      } as any, new AbortController().signal);
      await expect(transport.request(signed(ticket, grant), new AbortController().signal)).rejects.toBeDefined();
      expect(calls.length).toBe(options.privateStorage ? 1 : 2);
    }
  });
  it("detects raw stream byte excess", async () => {
    const {
      transport,
      authority,
      grant
    } = setup(ticketBody(), {
      oversize: true
    });
    const ticket = await transport.request({
      ...request(),
      waveSpeedUploadSource: grant, waveSpeedUploadAuthority: authority
    } as any, new AbortController().signal);
    await expect(transport.request(signed(ticket, grant), new AbortController().signal)).rejects.toBeDefined();
  });
  it("preserves required supplier headers across storage vendors", async () => {
    const {
      transport,
      authority,
      grant,
      calls
    } = setup(ticketBody({
      headers: {
        "Content-Type": "audio/wav",
        "X-Custom-Storage-Metadata": "opaque-value"
      }
    }));
    const ticket = await transport.request({
      ...request(),
      waveSpeedUploadSource: grant, waveSpeedUploadAuthority: authority
    } as any, new AbortController().signal);
    await transport.request(signed(ticket, grant), new AbortController().signal);
    expect(calls[1]!.headers["X-Custom-Storage-Metadata"]).toBe("opaque-value");
  });
  it("normalizes malformed ticket URLs without exposing the temporary credential", async () => {
    const {
      transport,
      authority,
      grant,
      calls
    } = setup(ticketBody({
      url: "invalid-url?signature=temporary-upload-secret"
    }));
    const failure = await transport.request({
      ...request(),
      waveSpeedUploadSource: grant, waveSpeedUploadAuthority: authority
    } as any, new AbortController().signal).catch(error => error);
    expect(failure).toMatchObject({
      failure: {
        code: "CONFIG_INVALID"
      }
    });
    expect(JSON.stringify(failure)).not.toContain("temporary-upload-secret");
    expect(calls).toHaveLength(1);
  });
  it("rejects an unowned API origin before resolving credentials", async () => {
    const h = setup();
    await expect(h.transport.request({ ...request(), origin: "https://attacker.example", waveSpeedUploadSource: h.grant, waveSpeedUploadAuthority: h.authority }, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(h.calls).toHaveLength(0);
  });
  it("snapshots upload source accessors without executing them", async () => {
    const h = setup();let reads = 0;
    const candidate = Object.defineProperty({ ...request(), waveSpeedUploadAuthority: h.authority }, "waveSpeedUploadSource", { enumerable: true, get() { reads++;return h.grant; } });
    await expect(h.transport.request(candidate, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(reads).toBe(0);expect(h.calls).toHaveLength(0);
  });
  it("does not let a patched WeakMap get fabricate a delegated receipt", async () => {
    const h = setup(), forged = {}, original = WeakMap.prototype.get;
    let result: unknown;
    try {
      WeakMap.prototype.get = function(key: object) { return key === forged ? { source: h.grant, origin: "https://api.wavespeed.ai", profile_id: "provider_profile_01j00000000000000000000000", ticket: { url: rawUrl, headers: {}, expires_at_ms: now + 10000, download_url: "https://static.wavespeed.ai/a.wav" } } : Reflect.apply(original, this, [key]); };
      result = await h.transport.request(signed(forged, h.grant), new AbortController().signal).catch(error => error);
    } finally { WeakMap.prototype.get = original; }
    expect(result).toMatchObject({ failure: { code: "CONFIG_INVALID" } });expect(h.calls).toHaveLength(0);
  });
  it.each(["media", "http"])("delivers a completely buffered native %s submit response after lease-return cancellation", async kind => {
    const boundary = createProviderMediaHttpBoundary(), controller = new AbortController();
    const accepted = { code: 200, data: { id: "pred_native_late", model: "wavespeed-ai/longcat-avatar-1.5/multi", status: "created" } };
    const config = withProviderHttpTransportRequestExecutor({ endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 as const }] }), credentialResolver: { async resolve() { return { async use(operation: any) { const result = await operation(new TextEncoder().encode("fixture-key"));controller.abort();return result; } }; } } }, (async () => ({ statusCode: 200, headers: {}, body: (async function*() { yield new TextEncoder().encode(JSON.stringify(accepted)); })() })) as never);
    const transport = kind === "media" ? boundary.createTransport(config as never) : new ProviderHttpTransport(config as never);
    const result = await transport.request({ ...request(), deadline_at_ms: Date.now() + 10000, path: "/api/v3/wavespeed-ai/longcat-avatar-1.5/multi" }, controller.signal);
    expect(JSON.parse(new TextDecoder().decode(result.body))).toEqual(accepted);expect(controller.signal.aborted).toBe(true);
  });

  it.each(["origin", "credential", "profile", "proxy", "forged-authority"])("rejects changed saved-profile authority %s before bearer resolution", async field => {
    const h = setup(), candidate = { ...request(), waveSpeedUploadSource: h.grant, waveSpeedUploadAuthority: h.authority };
    if (field === "origin") candidate.origin = "https://attacker.example";
    if (field === "credential") candidate.credential = { ...candidate.credential!, credential_ref: "credential_11j00000000000000000000000" };
    if (field === "profile") candidate.credential = { ...candidate.credential!, purpose: { ...candidate.credential!.purpose, profile_id: "provider_profile_11j00000000000000000000000" } };
    if (field === "proxy") candidate.proxy = { origin: "https://proxy.example" };
    if (field === "forged-authority") candidate.waveSpeedUploadAuthority = { ...h.authority };
    await expect(h.transport.request(candidate, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(h.credentialResolutions()).toBe(0);expect(h.calls).toHaveLength(0);
  });
  it("supports explicitly configured API origins and binds the original PUT proxy", async () => {
    const h = setup(ticketBody(), { apiOrigin: "https://configured.example" });
    const ticket = await h.transport.request({ ...request(), origin: h.profile.endpoint.origin, waveSpeedUploadSource: h.grant, waveSpeedUploadAuthority: h.authority }, new AbortController().signal);
    expect(h.calls[0]!.url).toBe("https://configured.example/api/v3/media/uploads");
    await expect(h.transport.request({ ...signed(ticket, h.grant), origin: h.profile.endpoint.origin, proxy: { origin: "https://changed-proxy.example" } }, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    await h.transport.request({ ...signed(ticket, h.grant), origin: h.profile.endpoint.origin }, new AbortController().signal);
    expect(h.calls).toHaveLength(2);
  });
  it("consumes receipts once despite patched WeakMap delete and set", async () => {
    const h = setup(), originalDelete = WeakMap.prototype.delete, originalSet = WeakMap.prototype.set;
    const ticket = await h.transport.request({ ...request(), waveSpeedUploadSource: h.grant, waveSpeedUploadAuthority: h.authority }, new AbortController().signal);
    let first: unknown, second: unknown;
    try { WeakMap.prototype.delete = () => true;WeakMap.prototype.set = function() { return this; };first = await h.transport.request(signed(ticket, h.grant), new AbortController().signal);second = await h.transport.request(signed(ticket, h.grant), new AbortController().signal).catch(error => error); } finally { WeakMap.prototype.delete = originalDelete;WeakMap.prototype.set = originalSet; }
    expect(first).toMatchObject({ status: 204 });expect(second).toMatchObject({ failure: { code: "CONFIG_INVALID" } });expect(h.calls).toHaveLength(2);
  });
  it("rejects authorities from another boundary and profiles outside the saved snapshot", async () => {
    const h = setup(), other = setup();
    await expect(h.transport.request({ ...request(), waveSpeedUploadSource: h.grant, waveSpeedUploadAuthority: other.authority }, new AbortController().signal)).rejects.toBeDefined();
    expect(() => h.boundary.issueWaveSpeedUploadAuthority({ ...h.profile, endpoint: { kind: "https", proxy: h.profile.endpoint.proxy, origin: "https://attacker.example" } }, h.snapshot)).toThrow();
    expect(() => h.boundary.issueWaveSpeedUploadAuthority({ ...h.profile, enabled: false }, h.snapshot)).toThrow();expect(h.calls).toHaveLength(0);
  });
  it.each(["media", "http"])("does not deliver a partially read %s submit body after cancellation", async kind => {
    const controller = new AbortController(), boundary = createProviderMediaHttpBoundary();
    const config = withProviderHttpTransportRequestExecutor({ endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 as const }] }), credentialResolver: { async resolve() { return { async use(operation: any) { return operation(new TextEncoder().encode("fixture-key")); } }; } } }, (async () => ({ statusCode: 200, headers: {}, body: (async function*() { yield new TextEncoder().encode('{"code":200,"data":{"id":');controller.abort();throw new Error("unread remainder"); })() })) as never);
    const transport = kind === "media" ? boundary.createTransport(config as never) : new ProviderHttpTransport(config as never);
    await expect(transport.request({ ...request(), deadline_at_ms: Date.now() + 10000, path: "/api/v3/wavespeed-ai/longcat-avatar-1.5/multi" }, controller.signal)).rejects.toMatchObject({ failure: { code: "CANCELLED" } });
  });

  it("keeps ticket maps private when the global WeakMap constructor is replaced after load", async () => {
    const h = setup(), Native = globalThis.WeakMap, shared = new Native<object, unknown>();let first: typeof h.transport, second: typeof h.transport;
    try { globalThis.WeakMap = function() { return shared; } as unknown as typeof WeakMap;first = h.boundary.createTransport(h.config as never);second = h.boundary.createTransport(h.config as never); } finally { globalThis.WeakMap = Native; }
    const ticket = await first!.request({ ...request(), waveSpeedUploadSource: h.grant, waveSpeedUploadAuthority: h.authority }, new AbortController().signal);
    await expect(second!.request(signed(ticket, h.grant), new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });expect(h.calls).toHaveLength(1);
  });
  it("delivers a fully read native submit receipt after cleanup exceeds the deadline", async () => {
    const boundary = createProviderMediaHttpBoundary(), accepted = { id: "pred_late_deadline" };
    const config = withProviderHttpTransportRequestExecutor({ endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 as const }] }), credentialResolver: { async resolve() { return { async use(operation: any) { const result = await operation(new TextEncoder().encode("fixture-key"));await new Promise(resolve => setTimeout(resolve, 150));return result; } }; } } }, (async () => ({ statusCode: 200, headers: {}, body: (async function*() { yield new TextEncoder().encode(JSON.stringify(accepted)); })() })) as never);
    const input = request();const result = await boundary.createTransport(config as never).request({ ...input, deadline_at_ms: Date.now() + 10000, limits: { ...input.limits, total_timeout_ms: 100 }, path: "/api/v3/wavespeed-ai/longcat-avatar-1.5/multi" }, new AbortController().signal);
    expect(JSON.parse(new TextDecoder().decode(result.body))).toEqual(accepted);
  });
  it("retains cancellation semantics for an already-read ordinary GET", async () => {
    const controller = new AbortController();
    const config = withProviderHttpTransportRequestExecutor({ endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 as const }] }), credentialResolver: { async resolve() { return { async use(operation: any) { const result = await operation(new TextEncoder().encode("fixture-key"));controller.abort();return result; } }; } } }, (async () => ({ statusCode: 200, headers: {}, body: (async function*() { yield Uint8Array.of(123, 125); })() })) as never);
    const { json: _json, ...input } = request();await expect(new ProviderHttpTransport(config as never).request({ ...input, method: "GET", operation: "read" }, controller.signal)).rejects.toMatchObject({ failure: { code: "CANCELLED" } });
  });

  it("requires source and saved-profile authority for the ticket route before resolving credentials", async () => {
    for (const field of ["source", "authority"]) {
      const h = setup(), candidate = field === "source" ? { ...request(), waveSpeedUploadAuthority: h.authority } : { ...request(), waveSpeedUploadSource: h.grant };
      await expect(h.transport.request(candidate, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });expect(h.credentialResolutions()).toBe(0);expect(h.calls).toHaveLength(0);
    }
  });

});
