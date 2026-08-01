import { describe, expect, it } from "vitest";

import {
  canonicalProviderJson,
  createProviderConfigSnapshot,
  verifyProviderConfigSnapshot,
} from "@onepix/provider-adapters";

const BODY = {
  defaults: {},
  profiles: [],
  revision: 1,
  schema_version: 3,
} as const;

describe("provider configuration snapshots", () => {
  it("derives the full snapshot id from canonical safe content", () => {
    const first = createProviderConfigSnapshot(BODY);
    const second = createProviderConfigSnapshot({
      profiles: [...BODY.profiles],
      defaults: { ...BODY.defaults },
      revision: BODY.revision,
      schema_version: 3,
    });

    expect(first).toEqual(second);
    expect(first.snapshot_id).toBe(
      "provider_snapshot_7f8c6c0dd0e5196d1bdfc16314f784b2b96fae842c27238c8dff04809f51655f",
    );
    expect(first.snapshot_id).toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
  });

  it("includes credential kind and exact result origins in snapshot identity", () => {
    const profile = {
      adapter: { id: "openai-compatible", version: "1.0.0" },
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

    expect(new Set([
      first.snapshot_id,
      differentKind.snapshot_id,
      differentOrigins.snapshot_id,
    ])).toHaveLength(3);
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
