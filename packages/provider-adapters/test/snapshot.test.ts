import { describe, expect, it } from "vitest";

import {
  canonicalProviderJson,
  createProviderConfigSnapshot,
  verifyProviderConfigSnapshot,
} from "@onepix/provider-adapters";
import type { StrictJsonRecord } from "@onepix/model-ports";

const BODY = {
  agent_defaults: {},
  defaults: {},
  profiles: [],
  revision: 1,
  schema_version: 6,
} as const;

function profileWithJson(
  config: StrictJsonRecord,
  parameterSchema: StrictJsonRecord,
) {
  return {
    adapter: { id: "openai-compatible", version: "1.0.0" },
    alias: "Remote",
    config,
    credential_kind: "bearer" as const,
    display_name: "Remote",
    enabled: false,
    endpoint: { kind: "https" as const, origin: "https://api.example", proxy: null },
    limits: {
      concurrency: 1,
      connect_timeout_ms: 5_000,
      first_byte_timeout_ms: 30_000,
      idle_timeout_ms: 30_000,
      max_attempts: 1,
      retry_base_delay_ms: 250,
      retry_max_delay_ms: 250,
      total_timeout_ms: 60_000,
    },
    models: [{
      adapter: { id: "openai-compatible", version: "1.0.0" },
      capabilities: ["text" as const],
      input_modalities: ["text" as const],
      model_id: "model",
      output_modalities: ["text" as const],
      parameter_schema: parameterSchema,
      provider_id: "openai-compatible",
      verified: false,
      version: "1.0.0",
    }],
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "openai-compatible",
    result_origins: ["https://api.example"],
    template_id: "openai-compatible",
    template_version: 1,
  };
}

describe("provider configuration snapshots", () => {
  it("derives the full snapshot id from canonical safe content", () => {
    const first = createProviderConfigSnapshot(BODY);
    const second = createProviderConfigSnapshot({
      agent_defaults: { ...BODY.agent_defaults },
      profiles: [...BODY.profiles],
      defaults: { ...BODY.defaults },
      revision: BODY.revision,
      schema_version: 6,
    });

    expect(first).toEqual(second);
    expect(first.snapshot_id).toBe(
      "provider_snapshot_b68c1ac7798fddd5a3716dac3f1ca7e4ccb189f050892ac5319a0905445c54b9",
    );
    expect(first.snapshot_id).toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
    expect(Object.isFrozen(first.defaults)).toBe(true);
    expect(Object.isFrozen(first.profiles)).toBe(true);
  });

  it("includes every new V4 profile identity field in snapshot identity", () => {
    const profile = {
      adapter: { id: "openai-compatible", version: "1.0.0" },
      alias: "Remote",
      config: {},
      credential_kind: "bearer" as const,
      display_name: "Remote",
      enabled: false,
      endpoint: { kind: "https" as const, origin: "https://api.example", proxy: null },
      limits: {
        concurrency: 1,
        connect_timeout_ms: 5_000,
        first_byte_timeout_ms: 30_000,
        idle_timeout_ms: 30_000,
        max_attempts: 1,
        retry_base_delay_ms: 250,
        retry_max_delay_ms: 250,
        total_timeout_ms: 60_000,
      },
      models: [{
        adapter: { id: "openai-compatible", version: "1.0.0" },
        capabilities: ["text" as const],
        input_modalities: ["text" as const],
        model_id: "model",
        output_modalities: ["text" as const],
        parameter_schema: {},
        provider_id: "openai-compatible",
        verified: false,
        version: "1.0.0",
      }],
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      result_origins: ["https://api.example"],
      template_id: "openai-compatible",
      template_version: 1,
    };
    const first = createProviderConfigSnapshot({
      ...BODY,
      profiles: [profile],
    });
    const differentKind = createProviderConfigSnapshot({
      ...BODY,
      profiles: [{ ...profile, credential_kind: "kling-access-secret" }],
    });
    const differentOrigins = createProviderConfigSnapshot({
      ...BODY,
      profiles: [{ ...profile, result_origins: ["https://results.example"] }],
    });
    const differentAlias = createProviderConfigSnapshot({
      ...BODY,
      profiles: [{ ...profile, alias: "Staging" }],
    });
    const differentTemplate = createProviderConfigSnapshot({
      ...BODY,
      profiles: [{ ...profile, template_id: "another-template" }],
    });
    const differentConfig = createProviderConfigSnapshot({
      ...BODY,
      profiles: [{ ...profile, config: { region: "us-east" } }],
    });

    expect(new Set([
      first.snapshot_id,
      differentKind.snapshot_id,
      differentOrigins.snapshot_id,
      differentAlias.snapshot_id,
      differentTemplate.snapshot_id,
      differentConfig.snapshot_id,
    ])).toHaveLength(6);
  });

  it("clones caller-owned JSON before deeply freezing a snapshot", () => {
    const config = { routing: { region: "cn-east" } };
    const parameterSchema = { properties: { prompt: { type: "string" } } };

    const snapshot = createProviderConfigSnapshot({
      ...BODY,
      profiles: [profileWithJson(config, parameterSchema)],
    });
    const returnedProfile = snapshot.profiles[0]!;
    const returnedModel = returnedProfile.models[0]!;
    const returnedConfig = returnedProfile.config as {
      readonly routing: { readonly region: string };
    };
    const returnedParameterSchema = returnedModel.parameter_schema as {
      readonly properties: { readonly prompt: { readonly type: string } };
    };

    expect(returnedConfig).not.toBe(config);
    expect(returnedParameterSchema).not.toBe(parameterSchema);
    expect(Object.isFrozen(config)).toBe(false);
    expect(Object.isFrozen(config.routing)).toBe(false);
    expect(Object.isFrozen(parameterSchema)).toBe(false);
    expect(Object.isFrozen(parameterSchema.properties.prompt)).toBe(false);
    expect(Object.isFrozen(returnedConfig)).toBe(true);
    expect(Object.isFrozen(returnedConfig.routing)).toBe(true);
    expect(Object.isFrozen(returnedParameterSchema)).toBe(true);
    expect(Object.isFrozen(returnedParameterSchema.properties)).toBe(true);

    config.routing.region = "cn-west";
    parameterSchema.properties.prompt.type = "number";
    expect(returnedConfig).toEqual({ routing: { region: "cn-east" } });
    expect(returnedParameterSchema).toEqual({
      properties: { prompt: { type: "string" } },
    });
  });

  it("deeply freezes cloned children from shallow-frozen input", () => {
    const configChild = { region: "cn-east" };
    const parameterChild = { prompt: { type: "string" } };
    const config = Object.freeze({ routing: configChild });
    const parameterSchema = Object.freeze({ properties: parameterChild });

    const snapshot = createProviderConfigSnapshot({
      ...BODY,
      profiles: [profileWithJson(config, parameterSchema)],
    });
    const returnedProfile = snapshot.profiles[0]!;
    const returnedModel = returnedProfile.models[0]!;
    const returnedConfig = returnedProfile.config as {
      readonly routing: { readonly region: string };
    };
    const returnedParameterSchema = returnedModel.parameter_schema as {
      readonly properties: { readonly prompt: { readonly type: string } };
    };

    expect(returnedConfig).not.toBe(config);
    expect(returnedParameterSchema).not.toBe(parameterSchema);
    expect(Object.isFrozen(configChild)).toBe(false);
    expect(Object.isFrozen(parameterChild.prompt)).toBe(false);
    expect(Object.isFrozen(returnedConfig.routing)).toBe(true);
    expect(Object.isFrozen(returnedParameterSchema.properties)).toBe(true);
    expect(Object.isFrozen(returnedParameterSchema.properties.prompt)).toBe(true);
  });

  it("verifies a canonical safe snapshot and rejects unknown keys or a mismatched digest", () => {
    const snapshot = createProviderConfigSnapshot(BODY);

    expect(verifyProviderConfigSnapshot(snapshot)).toEqual(snapshot);
    expect(() => verifyProviderConfigSnapshot({ ...snapshot, unexpected: true })).toThrow();
    expect(() => verifyProviderConfigSnapshot({
      ...snapshot,
      snapshot_id: `provider_snapshot_${"0".repeat(64)}`,
    })).toThrow();
  });

  it("sorts record keys recursively while preserving array order", () => {
    expect(canonicalProviderJson({ z: [{ b: true, a: "first" }, 2], a: { y: null, x: 1 } }))
      .toBe('{"a":{"x":1,"y":null},"z":[{"a":"first","b":true},2]}');
  });

  it.each([
    ["cycles", (() => { const value: { self?: unknown } = {}; value.self = value; return value; })()],
    ["undefined", { value: undefined }],
    ["non-finite numbers", { value: Number.NaN }],
    ["non-plain prototypes", new Date("2026-07-28T00:00:00.000Z")],
    ["sparse arrays", [, "present"]],
    ["unsupported values", { value: 1n }],
  ])("rejects %s", (_description, value) => {
    expect(() => canonicalProviderJson(value)).toThrow();
  });

});
