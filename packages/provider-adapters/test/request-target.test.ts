import { describe, expect, it } from "vitest";

import {
  credentialPlacementSchema,
  providerBasePathSchema,
  providerProfileConfigSchema,
  safeProviderProfileV4Schema,
} from "@onepix/model-ports";
import { composeProviderRequestTarget } from "@onepix/provider-adapters/node";

describe("provider request targets", () => {
  it.each([
    ["", "/chat/completions", "https://api.example/chat/completions"],
    ["/", "/chat/completions", "https://api.example/chat/completions"],
    ["/v1", "/chat/completions", "https://api.example/v1/chat/completions"],
    ["/v1/", "/chat/completions", "https://api.example/v1/chat/completions"],
    ["/v1", "/", "https://api.example/v1"],
  ] as const)(
    "composes canonical base path %s and operation path %s",
    (basePath, operationPath, expected) => {
      const target = composeProviderRequestTarget(
        "https://api.example",
        basePath,
        operationPath,
      );

      expect(target).toBeInstanceOf(URL);
      expect(target.href).toBe(expected);
    },
  );

  it.each([
    ["unsafe HTTPS origin path", "https://api.example/v1", "", "/chat"],
    ["unsafe HTTPS credentials", "https://user:pass@api.example", "", "/chat"],
    ["unsafe HTTP remote origin", "http://api.example", "", "/chat"],
    ["unsafe loopback alias", "http://localhost:11434", "", "/chat"],
    ["origin replacement", "https://api.example", "", "//attacker.example/chat"],
    ["absolute operation URL", "https://api.example", "", "https://attacker.example/chat"],
    ["raw traversal", "https://api.example", "/v1/../admin", "/chat"],
    ["operation traversal", "https://api.example", "/v1", "/../admin"],
    ["encoded dot traversal", "https://api.example", "/v1/%2e%2e/admin", "/chat"],
    ["encoded slash", "https://api.example", "/v1%2fadmin", "/chat"],
    ["encoded backslash", "https://api.example", "/v1", "/chat%5cadmin"],
    ["double encoded traversal", "https://api.example", "/v1/%252e%252e/admin", "/chat"],
    ["duplicate slash", "https://api.example", "/v1//admin", "/chat"],
    ["query injection", "https://api.example", "/v1?admin=true", "/chat"],
    ["fragment injection", "https://api.example", "/v1", "/chat#fragment"],
    ["raw backslash", "https://api.example", "/v1\\admin", "/chat"],
    ["Unicode separator ambiguity", "https://api.example", "/v1∕admin", "/chat"],
    ["control ambiguity", "https://api.example", "/v1\u0000admin", "/chat"],
    ["whitespace ambiguity", "https://api.example", "/v1 admin", "/chat"],
  ] as const)(
    "rejects %s without URL normalization",
    (_label, origin, basePath, operationPath) => {
      expect(() => composeProviderRequestTarget(origin, basePath, operationPath))
        .toThrow();
    },
  );

  it("accepts only exact loopback HTTP or canonical HTTPS origins", () => {
    expect(composeProviderRequestTarget(
      "http://127.0.0.1:11434",
      "/v1",
      "/chat/completions",
    ).href).toBe("http://127.0.0.1:11434/v1/chat/completions");

    for (const origin of [
      "http://127.0.0.1",
      "http://127.0.0.1:0",
      "http://127.0.0.1:65536",
      "http://127.0.0.2:11434",
      "https://API.example",
      "https://api.example:443",
      "https://*.example",
    ]) {
      expect(() => composeProviderRequestTarget(origin, "", "/chat"))
        .toThrow();
    }
  });

  it("normalizes only safe root and trailing-slash base paths", () => {
    expect(providerBasePathSchema.parse("")).toBe("");
    expect(providerBasePathSchema.parse("/")).toBe("");
    expect(providerBasePathSchema.parse("/v1/")).toBe("/v1");
    expect(providerBasePathSchema.parse("/openai/v1")).toBe("/openai/v1");
    expect(() => providerBasePathSchema.parse(" /v1 ")).toThrow();
    expect(() => providerBasePathSchema.parse("/v1//admin")).toThrow();
  });

  it("stores a canonical base_path in a strict V4 profile config", () => {
    const profile = safeProviderProfileV4Schema.parse({
      adapter: { id: "llm-http", version: "1.0.0" },
      alias: "Fixture 1",
      config: { base_path: "/v1/" },
      credential_kind: "bearer",
      display_name: "Fixture",
      enabled: false,
      endpoint: {
        kind: "https",
        origin: "https://api.example",
        proxy: null,
      },
      limits: {
        concurrency: 1,
        connect_timeout_ms: 1_000,
        first_byte_timeout_ms: 1_000,
        idle_timeout_ms: 1_000,
        max_attempts: 1,
        retry_base_delay_ms: 1,
        retry_max_delay_ms: 1,
        total_timeout_ms: 1_000,
      },
      models: [{
        adapter: { id: "llm-http", version: "1.0.0" },
        capabilities: ["text"],
        input_modalities: ["text"],
        model_id: "fixture-model",
        output_modalities: ["text"],
        parameter_schema: {},
        provider_id: "fixture",
        verified: false,
        version: "1.0.0",
      }],
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "fixture",
      result_origins: [],
      template_id: "fixture",
      template_version: 1,
    });

    expect(profile.config).toEqual({ base_path: "/v1" });
    expect(() => safeProviderProfileV4Schema.parse({
      ...profile,
      config: { base_path: "/v1/../admin" },
    })).toThrow();
  });

  it.each([
    ["getPrototypeOf", { getPrototypeOf() { throw new Error("trap"); } }],
    ["ownKeys", { ownKeys() { throw new Error("trap"); } }],
    ["getOwnPropertyDescriptor", {
      getOwnPropertyDescriptor() { throw new Error("trap"); },
    }],
  ] as const)(
    "contains a hostile config %s trap as a schema rejection",
    (_label, handler) => {
      const config = new Proxy({ base_path: "/v1" }, handler);

      for (const input of [config, { nested: config }]) {
        expect(() => providerProfileConfigSchema.safeParse(input)).not.toThrow();
        expect(providerProfileConfigSchema.safeParse(input).success).toBe(false);
      }
    },
  );

  it("rejects nested config accessors without calling their getter", () => {
    let getterReads = 0;
    const nested = {} as Record<string, unknown>;
    Object.defineProperty(nested, "value", {
      enumerable: true,
      get() {
        getterReads += 1;
        return "unsafe getter value";
      },
    });

    expect(providerProfileConfigSchema.safeParse({ nested }).success).toBe(false);
    expect(getterReads).toBe(0);
  });
});

describe("closed credential placements", () => {
  it.each([
    { kind: "bearer" },
    { kind: "kling-jwt-hs256" },
    { field: "apiKey", kind: "json-string" },
    { field: "apiKey", kind: "multipart-string" },
    { kind: "header-api-key", name: "api-key" },
    { kind: "header-api-key", name: "ocp-apim-subscription-key" },
    { kind: "header-api-key", name: "x-goog-api-key" },
    { kind: "header-api-key", name: "xi-api-key" },
    { kind: "query-api-key", name: "key" },
  ] as const)("accepts the reviewed placement $kind $name", (placement) => {
    expect(credentialPlacementSchema.parse(placement)).toEqual(placement);
  });

  it.each([
    { kind: "header-api-key", name: "x-attacker" },
    { kind: "header-api-key", name: "X-Goog-Api-Key" },
    { kind: "header-api-key", name: "x-goog-api-key\r\nx-attacker" },
    { kind: "query-api-key", name: "api_key" },
    { kind: "query-api-key", name: "KEY" },
    { kind: "bearer", name: "authorization" },
    { kind: "header-api-key", name: "api-key", route: "/chat" },
  ] as const)("rejects unreviewed or case-confused placement %#", (placement) => {
    expect(credentialPlacementSchema.safeParse(placement).success).toBe(false);
  });
});
