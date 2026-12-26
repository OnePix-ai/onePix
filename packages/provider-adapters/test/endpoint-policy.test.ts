import { describe, expect, it } from "vitest";

import * as publicNodeProviderAdapters from "@onepix/provider-adapters/node";
import {
  ProviderEndpointPolicy,
  type ProviderLookup,
} from "@onepix/provider-adapters/node";
import { createTestOnlyProviderHttpGrant } from "../src/internal/test-only-provider-http-grant.js";

const signal = new AbortController().signal;
const publicV6 = "2606:2800:220:1:248:1893:25c8:1946";

describe("provider endpoint policy", () => {
  it.each([
    "createTestOnlyProviderHttpGrant",
    "isAuthorizedProviderRedirect",
    "withProviderHttpTransportTestObserver",
  ])("does not expose internal %s authority from the production node entrypoint", (name) => {
    expect(publicNodeProviderAdapters).not.toHaveProperty(name);
  });

  it.each([
    "http://provider.example",
    "http://127.0.0.1:11434",
    "https://user:pass@provider.example",
    "https://provider.example/path",
    "https://127.0.0.1",
    "https://10.0.0.1",
    "https://[::1]",
  ])("rejects unsafe production origin %s", async (origin) => {
    const policy = policyWithAnswers([{ address: "93.184.216.34", family: 4 }]);

    await expect(policy.authorize(origin, signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
  });

  it.each([
    ["authorize", "not a URL", "provider_target_invalid"],
    ["authorize", "http://provider.example", "provider_target_invalid"],
    ["authorize", "https://provider.example/path", "provider_target_invalid"],
    ["authorizeProxy", "http://localhost:0", "provider_proxy_invalid"],
    ["authorizeProxy", "https://user:password@proxy.example", "provider_proxy_invalid"],
  ] as const)("rejects invalid %s origin %s before lookup", async (method, origin, detail) => {
    let calls = 0;
    const policy = new ProviderEndpointPolicy({ lookup: async () => { calls++; return []; } });
    await expect(policy[method](origin, signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID", detail, retryable: false },
    });
    expect(calls).toBe(0);
  });

  it("identifies unsafe proxy DNS separately, even for localhost aliases", async () => {
    const policy = policyWithAnswers([{ address: "93.184.216.34", family: 4 }]);
    await expect(policy.authorizeProxy("http://localhost:10808", signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID", detail: "provider_proxy_dns_rejected", retryable: false },
    });
  });

  it("normalizes the exact origin and freezes the complete validated answer set", async () => {
    const calls: Array<{ hostname: string; options: { all: true } }> = [];
    const lookup: ProviderLookup = async (hostname, options) => {
      calls.push({ hostname, options });
      return [
        { address: publicV6, family: 6 },
        { address: "93.184.216.34", family: 4 },
      ];
    };
    const policy = new ProviderEndpointPolicy({ lookup });

    const authorized = await policy.authorize(
      "HTTPS://BÜCHER.example:443",
      signal,
    );

    expect(calls).toEqual([
      { hostname: "xn--bcher-kva.example", options: { all: true } },
    ]);
    expect(authorized).toEqual({
      addresses: [
        { address: publicV6, family: 6 },
        { address: "93.184.216.34", family: 4 },
      ],
      origin: "https://xn--bcher-kva.example",
    });
    expect(Object.isFrozen(authorized)).toBe(true);
    expect(Object.isFrozen(authorized.addresses)).toBe(true);
    expect(authorized.addresses.every(Object.isFrozen)).toBe(true);
  });

  it.each([
    "0.0.0.0",
    "127.0.0.1",
    "10.0.0.1",
    "169.254.1.1",
    "224.0.0.1",
    "192.0.2.1",
    "::",
    "::1",
    "fc00::1",
    "fe80::1",
    "ff02::1",
    "2001:db8::1",
    "malformed",
  ])("rejects a resolved unsafe address %s", async (address) => {
    const family = address.includes(":") ? 6 : 4;
    const policy = policyWithAnswers([
      { address: "93.184.216.34", family: 4 },
      { address, family },
    ]);

    await expect(
      policy.authorize("https://provider.example", signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID", detail: "provider_target_dns_rejected" },
    });
  });

  it("rejects an empty answer set and mismatched address families", async () => {
    const empty = policyWithAnswers([]);
    const mismatched = policyWithAnswers([
      { address: "93.184.216.34", family: 6 },
    ]);

    await expect(
      empty.authorize("https://provider.example", signal),
    ).rejects.toMatchObject({
      failure: { code: "NETWORK_UNAVAILABLE" },
    });
    await expect(
      mismatched.authorize("https://provider.example", signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
  });

  it("honors cancellation before and after lookup without leaking lookup errors", async () => {
    const before = new AbortController();
    before.abort(new Error("secret cancellation reason"));
    const after = new AbortController();
    const policy = new ProviderEndpointPolicy({
      lookup: async () => {
        after.abort(new Error("secret cancellation reason"));
        return [{ address: "93.184.216.34", family: 4 }];
      },
    });

    await expect(
      policy.authorize("https://provider.example", before.signal),
    ).rejects.toMatchObject({
      failure: { code: "CANCELLED" },
    });
    await expect(
      policy.authorize("https://provider.example", after.signal),
    ).rejects.toMatchObject({
      failure: { code: "CANCELLED" },
    });
  });

  it.each([
    ["http://proxy.example:8080", [{ address: "93.184.216.34", family: 4 }]],
    ["http://127.0.0.1:10808", [{ address: "127.0.0.1", family: 4 }]],
    ["http://[::1]:10808", [{ address: "::1", family: 6 }]],
    ["http://localhost:10808", [
      { address: "::1", family: 6 },
      { address: "127.0.0.1", family: 4 },
    ]],
    ["https://localhost:10808", [{ address: "127.0.0.1", family: 4 }]],
  ] as const)("pins addresses for the explicit proxy %s", async (origin, addresses) => {
    const policy = policyWithAnswers(addresses);

    await expect(policy.authorizeProxy(origin, signal)).resolves.toEqual({
      origin,
      addresses,
    });
    await expect(policy.authorize(origin, signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
  });

  it.each([
    ["http://localhost:10808", [
      { address: "127.0.0.1", family: 4 },
      { address: "93.184.216.34", family: 4 },
    ]],
    ["https://127.0.0.1:10808", [{ address: "::1", family: 6 }]],
    ["http://proxy.example:8080", [{ address: "127.0.0.1", family: 4 }]],
    ["http://127.1:10808", [{ address: "127.0.0.1", family: 4 }]],
    ["http://localhost:0", [{ address: "127.0.0.1", family: 4 }]],
  ] as const)("rejects unsafe proxy addresses or aliases for %s", async (origin, addresses) => {
    await expect(policyWithAnswers(addresses).authorizeProxy(origin, signal))
      .rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
  });

  it("limits the test grant to one exact loopback HTTP target", async () => {
    const origin = "http://127.0.0.1:43123";
    const policy = new ProviderEndpointPolicy({
      lookup: async () => [{ address: "127.0.0.1", family: 4 }],
      testOnlyHttpGrant: createTestOnlyProviderHttpGrant(origin),
    });
    const forged = new ProviderEndpointPolicy({
      lookup: async () => [{ address: "127.0.0.1", family: 4 }],
      testOnlyHttpGrant: { origin } as never,
    });

    await expect(policy.authorize(origin, signal)).resolves.toMatchObject({
      origin,
    });
    await expect(
      policy.authorize("http://127.0.0.1:43124", signal),
    ).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    await expect(policy.authorizeProxy("http://127.0.0.1:43124", signal)).resolves.toMatchObject({
      origin: "http://127.0.0.1:43124",
    });
    await expect(forged.authorize(origin, signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
  });
});

function policyWithAnswers(
  answers: Awaited<ReturnType<ProviderLookup>>,
): ProviderEndpointPolicy {
  return new ProviderEndpointPolicy({
    lookup: async () => answers,
  });
}
