import { describe, expect, it } from "vitest";

import {
  modelDescriptorSchema,
  providerConfigSnapshotBodySchema,
  providerConfigSnapshotSchema,
  providerFailureSchema,
  ProviderOperationError,
  safeProviderProfileSchema,
} from "@onepix/model-ports";

const textModel = {
  adapter: { id: "openai-compatible", version: "1.0.0" },
  capabilities: ["text"],
  input_modalities: ["text"],
  model_id: "gpt-4.1-mini",
  output_modalities: ["text", "json"],
  parameter_schema: {},
  provider_id: "openai-compatible",
  verified: true,
  version: "2025-04-14",
};

describe("provider contracts", () => {
  it("parses one safe provider snapshot and rejects secrets or unresolved defaults", () => {
    const profile = safeProviderProfileSchema.parse({
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_ref: "credential_01j00000000000000000000000",
      display_name: "Text",
      enabled: true,
      limits: {
        concurrency: 2,
        connect_timeout_ms: 5_000,
        first_byte_timeout_ms: 30_000,
        idle_timeout_ms: 30_000,
        max_attempts: 3,
        retry_base_delay_ms: 250,
        retry_max_delay_ms: 5_000,
        total_timeout_ms: 60_000,
      },
      models: [textModel],
      origin: "https://provider.example",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      proxy: null,
    });
    expect(providerConfigSnapshotBodySchema.parse({
      defaults: {
        text: { model_id: textModel.model_id, provider_id: profile.provider_id },
      },
      profiles: [profile],
      revision: 1,
      schema_version: 1,
    }).profiles).toHaveLength(1);
    expect(() => safeProviderProfileSchema.parse({
      ...profile,
      api_key: "must-not-cross",
    })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      defaults: { text: { model_id: "missing", provider_id: profile.provider_id } },
      profiles: [profile],
      revision: 1,
      schema_version: 1,
    })).toThrow();
  });

  it("requires a credential reference for enabled profiles and default selections", () => {
    const disabledProfile = {
      adapter: { id: "openai-compatible", version: "1.0.0" },
      display_name: "Disabled Text",
      enabled: false,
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
      models: [textModel],
      origin: "https://provider.example",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      proxy: null,
    };

    expect(safeProviderProfileSchema.parse(disabledProfile).enabled).toBe(false);
    expect(() => safeProviderProfileSchema.parse({ ...disabledProfile, enabled: true })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      defaults: { text: { model_id: textModel.model_id, provider_id: textModel.provider_id } },
      profiles: [disabledProfile],
      revision: 1,
      schema_version: 1,
    })).toThrow();
  });

  it("resolves defaults against every enabled profile in the snapshot", () => {
    const otherTextModel = { ...textModel, verified: false };
    const profiles = [
      {
        adapter: { id: "openai-compatible", version: "1.0.0" },
        credential_ref: "credential_01j00000000000000000000000",
        display_name: "Alternate Text",
        enabled: true,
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
        models: [otherTextModel],
        origin: "https://alternate.example",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "openai-compatible",
        proxy: null,
      },
      {
        adapter: { id: "openai-compatible", version: "1.0.0" },
        credential_ref: "credential_01j00000000000000000000001",
        display_name: "Selected Text",
        enabled: true,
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
        models: [textModel],
        origin: "https://selected.example",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "openai-compatible",
        proxy: null,
      },
    ];

    expect(providerConfigSnapshotBodySchema.parse({
      defaults: { text: { model_id: textModel.model_id, provider_id: textModel.provider_id } },
      profiles,
      revision: 1,
      schema_version: 1,
    }).profiles).toHaveLength(2);
  });

  it("rejects defaults that resolve to multiple enabled verified models", () => {
    const firstProfile = safeProviderProfileSchema.parse({
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_ref: "credential_01j00000000000000000000000",
      display_name: "First Text",
      enabled: true,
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
      models: [textModel],
      origin: "https://first.example",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      proxy: null,
    });
    const secondProfile = safeProviderProfileSchema.parse({
      ...firstProfile,
      credential_ref: "credential_01j00000000000000000000001",
      display_name: "Second Text",
      origin: "https://second.example",
      profile_id: "provider_profile_01j00000000000000000000001",
    });

    expect(() => providerConfigSnapshotBodySchema.parse({
      defaults: { text: { model_id: textModel.model_id, provider_id: textModel.provider_id } },
      profiles: [firstProfile, secondProfile],
      revision: 1,
      schema_version: 1,
    })).toThrow();
  });

  it("rejects duplicate profile IDs in a snapshot body", () => {
    const profile = safeProviderProfileSchema.parse({
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_ref: "credential_01j00000000000000000000000",
      display_name: "Text",
      enabled: true,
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
      models: [textModel],
      origin: "https://provider.example",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      proxy: null,
    });

    expect(() => providerConfigSnapshotBodySchema.parse({
      defaults: {},
      profiles: [profile, { ...profile, display_name: "Duplicate Text" }],
      revision: 1,
      schema_version: 1,
    })).toThrow();
  });

  it("keeps descriptors and provider failures serializable and credential-free", () => {
    expect(modelDescriptorSchema.parse(textModel)).toEqual(textModel);
    expect(() => modelDescriptorSchema.parse({ ...textModel, authorization: "Bearer secret" })).toThrow();

    const failure = providerFailureSchema.parse({
      adapter: { id: "openai-compatible", version: "1.0.0" },
      code: "UPSTREAM_UNAVAILABLE",
      correlation_id: "correlation_01j00000000000000000000000",
      detail: "Upstream is unavailable",
      phase: "connect",
      provider_id: "openai-compatible",
      retryable: true,
    });
    const error = new ProviderOperationError(failure);

    expect(error.message).toBe("Provider operation failed");
    expect(Object.isFrozen(error.failure)).toBe(true);
    expect("cause" in error).toBe(false);
    expect(providerFailureSchema.parse({
      ...failure,
      detail: "Bearer must-not-cross",
    }).detail).toBe("[REDACTED]");
  });

  it("accepts full snapshots only with a deterministic snapshot identifier", () => {
    const profile = safeProviderProfileSchema.parse({
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_ref: "credential_01j00000000000000000000000",
      display_name: "Text",
      enabled: true,
      limits: {
        concurrency: 2,
        connect_timeout_ms: 5_000,
        first_byte_timeout_ms: 30_000,
        idle_timeout_ms: 30_000,
        max_attempts: 3,
        retry_base_delay_ms: 250,
        retry_max_delay_ms: 5_000,
        total_timeout_ms: 60_000,
      },
      models: [textModel],
      origin: "https://provider.example",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      proxy: null,
    });

    expect(providerConfigSnapshotSchema.parse({
      defaults: { text: { model_id: textModel.model_id, provider_id: textModel.provider_id } },
      profiles: [profile],
      revision: 1,
      schema_version: 1,
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
    }).snapshot_id).toHaveLength("provider_snapshot_".length + 64);
  });
});
