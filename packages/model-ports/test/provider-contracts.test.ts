import { describe, expect, expectTypeOf, it } from "vitest";

import {
  type ProviderRegistrySnapshot,

  type ProviderProfileDraft,

  type SafeProviderProfile,
  type SafeProviderProfileV4,
  type SafeProviderProfileV5,
  type WorkflowDescriptor,
  type WorkflowExecutionPort,
  modelDescriptorSchema,

  providerConfigSnapshotBodySchema,
  providerConfigSnapshotSchema,
  providerCapabilitySchema,
  providerCredentialKindSchema,
  providerEndpointSchema,
  providerFailureSchema,
  providerFailureToTaskError,
  providerInvocationScopeSchema,
  providerSnapshotIdSchema,
  ProviderOperationError,
  providerTemplateSchema,
  resultOriginsSchema,
  safeProviderProfileSchema,
  safeProviderProfileV4Schema,
  safeProviderProfileV5Schema,
  workflowIdSchema,
  workflowDescriptorSchema,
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

const localModel = {
  adapter: { id: "comfyui", version: "1.0.0" },
  capabilities: ["image"],
  input_modalities: ["text"],
  model_id: "workflow-runtime",
  output_modalities: ["image"],
  parameter_schema: {},
  provider_id: "comfyui.local",
  verified: true,
  version: "1.0.0",
};

const removedRealtimeModel = {
  adapter: { id: "token-plan-personal", version: "1.0.0" },
  capabilities: ["realtime-speech"],
  input_modalities: ["audio", "text"],
  model_id: "qwen-audio-3.0-realtime-plus",
  output_modalities: ["audio", "text"],
  parameter_schema: {},
  provider_id: "aliyun-token-plan",
  verified: true,
  version: "2026-08-23",
} as const;


const limits = {
  concurrency: 1,
  connect_timeout_ms: 5_000,
  first_byte_timeout_ms: 30_000,
  idle_timeout_ms: 30_000,
  max_attempts: 1,
  retry_base_delay_ms: 250,
  retry_max_delay_ms: 250,
  total_timeout_ms: 60_000,
};

function v4ProfileIdentity(alias: string, template_id = "existing-provider") {
  return {
    alias,
    config: {},
    template_id,
    template_version: 1,
  } as const;
}

function legacyV3Profile(input: {
  readonly display_name: string;
  readonly profile_id: string;
  readonly provider_id?: "comfyui.local" | "openai-compatible";
  readonly verified?: boolean;
}) {
  const providerId = input.provider_id ?? "openai-compatible";
  const local = providerId === "comfyui.local";
  const model = local ? localModel : { ...textModel, verified: input.verified ?? true };
  return {
    adapter: model.adapter,
    credential_kind: local ? "none" : "bearer",
    ...(local ? {} : { credential_ref: "credential_01j00000000000000000000000" }),
    display_name: input.display_name,
    enabled: true,
    endpoint: local
      ? {
          kind: "comfyui-local",
          origin: "http://127.0.0.1:8188",
          progress: "http",
          proxy: null,
        }
      : { kind: "https", origin: "https://provider.example", proxy: null },
    limits,
    models: [model],
    profile_id: input.profile_id,
    provider_id: providerId,
    result_origins: local ? [] : ["https://provider.example"],
  };
}

function enabledTextProfile(): SafeProviderProfileV4 {
  return safeProviderProfileV4Schema.parse({
    ...v4ProfileIdentity("Text", "openai-compatible"),
    adapter: textModel.adapter,
    credential_kind: "bearer",
    credential_ref: "credential_01j00000000000000000000000",
    display_name: "Text",
    enabled: true,
    endpoint: { kind: "https", origin: "https://provider.example", proxy: null },
    limits,
    models: [textModel],
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "openai-compatible",
    result_origins: ["https://provider.example"],
  }) as SafeProviderProfileV4;
}

describe("provider contracts", () => {
  it("rejects the removed realtime speech capability and model descriptor", () => {
    expect(providerCapabilitySchema.safeParse("realtime-speech").success).toBe(false);
    expect(modelDescriptorSchema.safeParse(removedRealtimeModel).success).toBe(false);
  });

  it.each([providerConfigSnapshotBodySchema, providerConfigSnapshotSchema])(
    "rejects realtime speech defaults as an unknown current snapshot field",
    (schema) => {
      const profile = enabledTextProfile();
      const selection = {
        model_id: textModel.model_id,
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
      };
      const result = schema.safeParse({
        agent_defaults: {},
        defaults: { "realtime-speech": selection },
        profiles: [profile],
        revision: 1,
        schema_version: 6,
        ...(schema === providerConfigSnapshotSchema
          ? { snapshot_id: `provider_snapshot_${"a".repeat(64)}` }
          : {}),
      });

      expect(result.success).toBe(false);
      if (result.success) throw new Error("Expected realtime speech defaults to be rejected");
      expect(result.error.issues).toContainEqual(expect.objectContaining({
        code: "unrecognized_keys",
        keys: ["realtime-speech"],
        path: ["defaults"],
      }));
    },
  );

  const removedEmbeddingModel = {
    adapter: { id: "volcengine-agent-plan", version: "1.0.0" },
    provider_id: "volcengine-agent-plan",
    model_id: "doubao-embedding-vision", version: "2026-11-05", verified: true,
    capabilities: ["embedding"], input_modalities: ["text"], output_modalities: ["json"],
    parameter_schema: { type: "object", properties: {}, additionalProperties: false },
  };

  it("rejects the removed embedding descriptor instead of preserving a frozen annotation", () => {
    expect(modelDescriptorSchema.safeParse(removedEmbeddingModel).success).toBe(false);
  });

  it("uses the current contract for frozen provider snapshots without an embedding default exception", () => {
    const profile = {
      ...enabledTextProfile(),
      adapter: removedEmbeddingModel.adapter,
      provider_id: removedEmbeddingModel.provider_id,
      template_id: "volcengine-agent-plan",
      config: { base_path: "/api/plan/v3", model_catalog_edition: "personal" },
      endpoint: { kind: "https", origin: "https://ark.cn-beijing.volces.com", proxy: null },
      models: [removedEmbeddingModel],
    };
    const selection = { model_id: removedEmbeddingModel.model_id, profile_id: profile.profile_id, provider_id: profile.provider_id };
    expect(providerConfigSnapshotSchema.safeParse({
      agent_defaults: {}, defaults: { embedding: selection }, profiles: [profile], revision: 1, schema_version: 6,
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
    }).success).toBe(false);
  });

  it("preserves the narrow snapshot ID schema identity and exact ID grammar", async () => {
    const narrowSpecifier = "@onepix/model-ports/provider-snapshot-id";
    const narrow = await import(narrowSpecifier);
    const snapshot = await import("../src/provider/snapshot.js");
    expect(narrow.providerSnapshotIdSchema).toBe(providerSnapshotIdSchema);
    expect(snapshot.providerSnapshotIdSchema).toBe(providerSnapshotIdSchema);
    const valid = `provider_snapshot_${"a".repeat(64)}`;
    expect(narrow.providerSnapshotIdSchema.parse(valid)).toBe(valid);
    for (const invalid of [
      `provider_snapshot_${"a".repeat(63)}`, `provider_snapshot_${"a".repeat(65)}`,
      `provider_snapshot_${"A".repeat(64)}`, `provider_snapshot_${"g".repeat(64)}`,
      `snapshot_${"a".repeat(64)}`, ` ${valid}`, `${valid} `, null,
    ]) {
      expect(narrow.providerSnapshotIdSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("preserves explicit catalog status independently from catalog identity verification", () => {
    for (const catalogStatus of ["pending", "available"] as const) {
      const descriptor = { ...textModel, catalog_status: catalogStatus, verified: false };
      expect(modelDescriptorSchema.parse(descriptor)).toEqual(descriptor);
    }
    expect(modelDescriptorSchema.safeParse({ ...textModel, catalog_status: "guessed" }).success).toBe(false);
  });

  it.each(["unknown", "supported"] as const)("persists custom unverified Text and Agent planning defaults with %s structured capability", (state) => {
    const profile = safeProviderProfileV4Schema.parse({
      ...enabledTextProfile(),
      models: [{
        ...textModel,
        ...(state === "supported" ? {
          catalog_status: "available",
          capability_observations: [{
            execution_fingerprint: "a".repeat(64), feature: "json_object", observed_at: "2026-10-22T00:00:00.000Z",
            reason: "verified-json-object", schema_version: 1, source: "probe", state: "supported",
          }],
        } : {}),
        model_id: "manual-custom-model",
        verified: false,
      }],
    });
    const selection = { model_id: "manual-custom-model", profile_id: profile.profile_id, provider_id: profile.provider_id };
    const body = { agent_defaults: { planning: selection }, defaults: { text: selection }, profiles: [profile], revision: 1, schema_version: 6 };
    const parsed = providerConfigSnapshotBodySchema.parse(body);
    expect(parsed.defaults.text).toEqual(selection);
    expect(parsed.agent_defaults.planning).toEqual(selection);
    expect(parsed.profiles[0]?.models[0]?.verified).toBe(false);
    expect(parsed.profiles[0]?.models[0]?.capability_observations).toEqual(profile.models[0]?.capability_observations);
  });

  it.each([true, false])("rejects pending catalog Text defaults even when verified is %s", (verified) => {
    const profile = { ...enabledTextProfile(), models: [{ ...textModel, catalog_status: "pending", verified }] };
    const selection = { model_id: textModel.model_id, profile_id: profile.profile_id, provider_id: profile.provider_id };
    for (const defaults of [
      { agent_defaults: {}, defaults: { text: selection } },
      { agent_defaults: { planning: selection }, defaults: {} },
    ]) expect(providerConfigSnapshotBodySchema.safeParse({ ...defaults, profiles: [profile], revision: 1, schema_version: 6 }).success).toBe(false);
  });

  it.each(["image", "speech", "workflow"] as const)("keeps unverified %s defaults unavailable", (capability) => {
    const profile = { ...enabledTextProfile(), models: [{ ...textModel, capabilities: [capability], verified: false }] };
    const selection = { model_id: textModel.model_id, profile_id: profile.profile_id, provider_id: profile.provider_id,
      ...(capability === "workflow" ? { workflow_id: "manual-workflow" } : {}),
    };
    expect(providerConfigSnapshotBodySchema.safeParse({
      agent_defaults: {}, defaults: { [capability]: selection }, profiles: [profile], revision: 1, schema_version: 6,
    }).success).toBe(false);
  });

  it("advances canonical snapshots to V6 with compatible Agent Harness defaults", () => {
    const managedModel = {
      ...textModel,
      managed_tools: ["web_search", "web_extractor"],
    } as const;
    const profile = safeProviderProfileV4Schema.parse({
      ...enabledTextProfile(),
      models: [managedModel],
    });
    const selection = {
      model_id: managedModel.model_id,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    };
    const body = {
      agent_defaults: {
        managed_tools: {
          max_calls: 2,
          tools: ["web_search", "web_extractor"],
        },
        planning: selection,
      },
      defaults: { text: selection },
      profiles: [profile],
      revision: 4,
      schema_version: 6,
    } as const;

    expect(providerConfigSnapshotBodySchema.parse(body)).toEqual(body);
    expect(safeProviderProfileV5Schema.parse(profile)).toEqual(profile);
    expectTypeOf<SafeProviderProfileV5>().toEqualTypeOf<SafeProviderProfileV4>();
    expect(() => providerConfigSnapshotBodySchema.parse({
      ...body,
      agent_defaults: { planning: selection, unknown: true },
    })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      ...body,
      agent_defaults: {
        planning: { ...selection, model_id: "missing-model" },
      },
    })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      ...body,
      agent_defaults: { managed_tools: body.agent_defaults.managed_tools },
    })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      ...body,
      agent_defaults: {
        ...body.agent_defaults,
        managed_tools: { max_calls: 9, tools: ["web_search"] },
      },
    })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      ...body,
      agent_defaults: {
        ...body.agent_defaults,
        managed_tools: {
          max_calls: 2,
          tools: ["web_search", "web_search"],
        },
      },
    })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      ...body,
      agent_defaults: {
        ...body.agent_defaults,
        managed_tools: { max_calls: 1, tools: ["web_extractor"] },
      },
    })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      ...body,
      agent_defaults: {
        ...body.agent_defaults,
        managed_tools: { max_calls: 1, tools: ["code_interpreter"] },
      },
    })).toThrow();
    expect(providerConfigSnapshotBodySchema.parse({
      ...body,
      profiles: [{
        ...profile,
        models: [{ ...managedModel, verified: false }],
      }],
    }).profiles[0]?.models[0]?.verified).toBe(false);
    expect(() => providerConfigSnapshotBodySchema.parse({
      ...body,
      profiles: [{
        ...profile,
        models: [{
          ...managedModel,
          capabilities: ["image"],
          input_modalities: ["text"],
          output_modalities: ["image"],
        }],
      }],
    })).toThrow();
  });


  it("accepts only sorted unique provider invocation scopes", () => {
    const template = {
      capabilities: ["text"],
      display_name: "Scoped provider",
      editable_fields: [],
      profile_defaults: {
        adapter: { id: "scoped-provider", version: "1.0.0" },
        credential_kind: "bearer",
        enabled: false,
        endpoint: {
          kind: "https",
          origin: "https://provider.example",
          proxy: null,
        },
        limits,
        models: [{
          ...textModel,
          adapter: { id: "scoped-provider", version: "1.0.0" },
          provider_id: "scoped-provider",
        }],
        result_origins: ["https://provider.example"],
      },
      provider_id: "scoped-provider",
      template_id: "scoped-provider",
      template_version: 1,
    } as const;

    expect(providerInvocationScopeSchema.options).toEqual([
      "agent-interactive",
      "direct",
    ]);
    expect(providerTemplateSchema.safeParse({
      ...template,
      invocation_scopes: ["agent-interactive", "direct"],
    }).success).toBe(true);
    expect(providerTemplateSchema.safeParse({
      ...template,
      invocation_scopes: ["agent-interactive"],
    }).success).toBe(true);
    for (const invocation_scopes of [
      [],
      ["direct", "agent-interactive"],
      ["direct", "direct"],
      ["batch"],
    ]) {
      expect(providerTemplateSchema.safeParse({
        ...template,
        invocation_scopes,
      }).success).toBe(false);
    }
  });

  it("rejects removed realtime speech templates in every invocation scope", () => {
    const template = {
      capabilities: ["realtime-speech"],
      display_name: "Token Plan Personal",
      editable_fields: [],
      invocation_scopes: ["agent-interactive", "direct"],
      profile_defaults: {
        adapter: removedRealtimeModel.adapter,
        credential_kind: "bearer",
        enabled: false,
        endpoint: {
          kind: "https",
          origin: "https://token-plan.cn-beijing.maas.aliyuncs.com",
          proxy: null,
        },
        limits,
        models: [removedRealtimeModel],
        result_origins: [],
      },
      provider_id: "aliyun-token-plan",
      template_id: "aliyun-token-plan-personal",
      template_version: 1,
    } as const;

    for (const invocation_scopes of [
      ["agent-interactive", "direct"],
      ["agent-interactive"],
      ["direct"],
    ]) {
      expect(providerTemplateSchema.safeParse({ ...template, invocation_scopes }).success).toBe(false);
    }
  });

  it("preserves the exact optional fields of legacy public provider types", () => {
    expectTypeOf<{ readonly credential_ref: undefined }>()
      .not.toMatchTypeOf<Pick<SafeProviderProfile, "credential_ref">>();
    expectTypeOf<{ readonly profile_id: undefined }>()
      .not.toMatchTypeOf<Pick<ProviderProfileDraft, "profile_id">>();
    expectTypeOf<{ readonly text: undefined }>()
      .not.toMatchTypeOf<{text?:{provider_id:string;model_id:string}}>();
    expectTypeOf<{ readonly credential_ref: undefined }>()
      .toMatchTypeOf<Pick<SafeProviderProfileV4, "credential_ref">>();
  });

  it("keeps the legacy profile schema distinct from the strict V4 schema", () => {
    const legacyProfile = legacyV3Profile({
      display_name: "Legacy Text",
      profile_id: "provider_profile_01j00000000000000000000000",
    });

    expect(safeProviderProfileSchema.parse(legacyProfile)).toEqual(legacyProfile);
    expect(safeProviderProfileV4Schema.safeParse(legacyProfile).success).toBe(false);
  });

  it("shares provider profile identity with the domain contract", async () => {
    const [domain, root, identity] = await Promise.all([
      import("@onepix/domain"),
      import("@onepix/model-ports"),
      import("@onepix/model-ports/provider-profile-id"),
    ]);

    expect(identity.providerProfileIdSchema).toBe(domain.providerProfileIdSchema);
    expect(root.providerProfileIdSchema).toBe(domain.providerProfileIdSchema);
  });


  it("accepts a configured HTTP proxy independently of provider and result origins", () => {
    const proxy = { origin: "http://127.0.0.1:10808" };
    const endpoint = { kind: "https", origin: "https://provider.example", proxy };

    expect(providerEndpointSchema.parse(endpoint)).toEqual(endpoint);
    expect(providerEndpointSchema.safeParse({ ...endpoint, origin: proxy.origin }).success).toBe(false);
    expect(resultOriginsSchema.safeParse([proxy.origin]).success).toBe(false);
    expect(providerEndpointSchema.safeParse({ kind: "local-http", origin: "http://127.0.0.1:11434", proxy }).success).toBe(false);
  });

  it("accepts only exact loopback local HTTP endpoints", () => {
    expect(providerEndpointSchema.parse({
      kind: "local-http",
      origin: "http://127.0.0.1:11434",
      proxy: null,
    })).toEqual({
      kind: "local-http",
      origin: "http://127.0.0.1:11434",
      proxy: null,
    });

    for (const origin of [
      "http://127.0.0.1",
      "http://localhost:11434",
      "http://0.0.0.0:11434",
      "http://127.0.0.1:11434/",
      "http://127.0.0.1:11434?key=value",
      "https://127.0.0.1:11434",
    ]) {
      expect(() => providerEndpointSchema.parse({
        kind: "local-http",
        origin,
        proxy: null,
      })).toThrow();
    }
  });

  it("accepts API-key credentials as a closed credential kind", () => {
    expect(providerCredentialKindSchema.parse("api-key")).toBe("api-key");
  });

  it("keeps the narrow provider profile identity export compatible with the root", async () => {
    const [root, identity] = await Promise.all([
      import("@onepix/model-ports"),
      import("@onepix/model-ports/provider-profile-id"),
    ]);
    expect(identity.providerProfileIdSchema).toBe(root.providerProfileIdSchema);
    expect(identity.providerProfileIdSchema.parse(
      "provider_profile_01j00000000000000000000000",
    )).toBe("provider_profile_01j00000000000000000000000");
  });


  it("accepts credential-free local ComfyUI endpoints and rejects unsafe endpoint combinations", () => {
    expect(providerEndpointSchema.parse({
      kind: "comfyui-local",
      origin: "http://127.0.0.1:8188",
      progress: "websocket",
      proxy: null,
    })).toBeDefined();

    const localProfile = {
      ...v4ProfileIdentity("Local ComfyUI", "comfyui-local"),
      adapter: { id: "comfyui", version: "1.0.0" },
      credential_kind: "none" as const,
      display_name: "Local ComfyUI",
      enabled: true,
      endpoint: {
        kind: "comfyui-local" as const,
        origin: "http://127.0.0.1:8188",
        progress: "http" as const,
        proxy: null,
      },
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
        adapter: { id: "comfyui", version: "1.0.0" },
        capabilities: ["image"],
        input_modalities: ["text"],
        model_id: "workflow-runtime",
        output_modalities: ["image"],
        parameter_schema: {},
        provider_id: "comfyui.local",
        verified: true,
        version: "1.0.0",
      }],
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "comfyui.local",
      result_origins: [],
    };
    expect(safeProviderProfileV4Schema.parse(localProfile)).toMatchObject({
      endpoint: { kind: "comfyui-local" },
    });
    expect(() => providerEndpointSchema.parse({
      ...localProfile.endpoint,
      proxy: { origin: "https://proxy.example" },
    })).toThrow();
    expect(() => providerEndpointSchema.parse({
      ...localProfile.endpoint,
      origin: "http://localhost:8188",
    })).toThrow();
    expect(() => safeProviderProfileV4Schema.parse({
      ...localProfile,
      endpoint: {
        kind: "https",
        origin: "https://provider.example",
        proxy: null,
      },
    })).toThrow();
  });

  it("accepts only the closed credential-free Edge Speech endpoint", () => {
    const endpoint = {
      kind: "edge-speech" as const,
      origin: "https://speech.platform.bing.com" as const,
      proxy: null,
    };
    const profile = {
      ...v4ProfileIdentity("Edge Speech", "edge-speech"),
      adapter: { id: "edge-speech", version: "1.0.0" },
      credential_kind: "none" as const,
      display_name: "Edge Speech",
      enabled: true,
      endpoint,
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
        adapter: { id: "edge-speech", version: "1.0.0" },
        capabilities: ["speech"],
        input_modalities: ["text"],
        model_id: "edge-read-aloud",
        output_modalities: ["audio"],
        parameter_schema: {},
        provider_id: "edge-speech",
        verified: true,
        version: "1.0.0",
      }],
      profile_id: "provider_profile_01j00000000000000000000008",
      provider_id: "edge-speech",
      result_origins: [],
    } as const;

    expect(providerEndpointSchema.parse(endpoint)).toEqual(endpoint);
    expect(safeProviderProfileV4Schema.parse(profile)).toMatchObject({
      credential_kind: "none",
      enabled: true,
      endpoint,
      result_origins: [],
    });
    for (const candidate of [
      { ...endpoint, origin: "https://example.com" },
      { ...endpoint, origin: "https://speech.platform.bing.com/v1" },
      { ...endpoint, origin: "https://speech.platform.bing.com:8443" },
      { ...endpoint, proxy: { origin: "https://proxy.example" } },
      { ...endpoint, progress: "websocket" },
    ]) {
      expect(() => providerEndpointSchema.parse(candidate)).toThrow();
    }
    for (const candidate of [
      { ...profile, credential_kind: "bearer" },
      {
        ...profile,
        credential_ref: "credential_01j00000000000000000000000",
      },
      { ...profile, result_origins: ["https://speech.platform.bing.com"] },
    ]) {
      expect(() => safeProviderProfileV4Schema.parse(candidate)).toThrow();
    }
    expect(() => safeProviderProfileV4Schema.parse({
      ...profile,
      credential_kind: "none",
      endpoint: {
        kind: "https",
        origin: "https://speech.platform.bing.com",
        proxy: null,
      },
    })).toThrow();
  });


  it("requires canonical URL serialization for current HTTPS endpoints and result origins", () => {
    const profile = {
      ...v4ProfileIdentity("Remote", "openai-compatible"),
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_kind: "bearer" as const,
      display_name: "Remote",
      enabled: false,
      endpoint: { kind: "https" as const, origin: "https://provider.example", proxy: null },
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
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      result_origins: ["https://provider.example"],
    };
    const nonCanonicalOrigins = [
      "https://provider.example/",
      "https://provider.example:443",
      " https://provider.example ",
      "https://PROVIDER.example",
      "https://example.com%2e",
      "https://éxample.com",
      "https://127.1",
      "https://[2001:DB8:0:0::1]",
    ];

    for (const origin of nonCanonicalOrigins) {
      expect(() => providerEndpointSchema.parse({
        kind: "https",
        origin,
        proxy: null,
      })).toThrow();
      expect(() => safeProviderProfileV4Schema.parse({
        ...profile,
        result_origins: [origin],
      })).toThrow();
    }

    for (const origin of ["https://127.0.0.1", "https://[2001:db8::1]"]) {
      expect(providerEndpointSchema.parse({
        kind: "https",
        origin,
        proxy: null,
      })).toMatchObject({ origin });
      expect(safeProviderProfileV4Schema.parse({
        ...profile,
        endpoint: { ...profile.endpoint, origin },
        result_origins: [origin],
      }).result_origins).toEqual([origin]);
    }
  });

  it("enforces HTTPS and local credential-kind invariants", () => {
    const httpsProfile = {
      ...v4ProfileIdentity("Remote", "openai-compatible"),
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_kind: "kling-access-secret" as const,
      credential_ref: "credential_01j00000000000000000000000",
      display_name: "Remote",
      enabled: true,
      endpoint: { kind: "https" as const, origin: "https://provider.example", proxy: null },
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
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      result_origins: [],
    };

    expect(safeProviderProfileV4Schema.parse(httpsProfile).credential_kind)
      .toBe("kling-access-secret");
    expect(safeProviderProfileV4Schema.parse({
      ...httpsProfile,
      credential_kind: "bearer",
      credential_ref: undefined,
      enabled: false,
    }).credential_kind).toBe("bearer");
    expect(safeProviderProfileV4Schema.parse({
      ...httpsProfile,
      credential_kind: "bearer",
      credential_ref: undefined,
      credential_required: false,
    }).credential_required).toBe(false);
    for (const credential_kind of ["none", "api-key", "kling-access-secret"] as const) {
      expect(() => safeProviderProfileV4Schema.parse({
        ...httpsProfile,
        credential_kind,
        credential_required: false,
      })).toThrow();
    }
    expect(() => safeProviderProfileV4Schema.parse({
      ...httpsProfile,
      credential_required: true,
    })).toThrow();
    expect(() => safeProviderProfileV4Schema.parse({
      ...httpsProfile,
      credential_kind: "none",
    })).toThrow();
    expect(() => safeProviderProfileV4Schema.parse({
      ...httpsProfile,
      credential_ref: undefined,
    })).toThrow();
    expect(() => safeProviderProfileV4Schema.parse({
      ...httpsProfile,
      credential_kind: "none",
      credential_ref: undefined,
      endpoint: {
        kind: "comfyui-local",
        origin: "http://127.0.0.1:8188",
        progress: "http",
        proxy: null,
      },
    })).not.toThrow();
    expect(() => safeProviderProfileV4Schema.parse({
      ...httpsProfile,
      credential_kind: "none",
      endpoint: {
        kind: "comfyui-local",
        origin: "http://127.0.0.1:8188",
        progress: "http",
        proxy: null,
      },
    })).toThrow();
  });

  it.each([1, 80, 65_535])(
    "accepts an explicit local ComfyUI port %i",
    (port) => {
      expect(providerEndpointSchema.parse({
        kind: "comfyui-local",
        origin: `http://127.0.0.1:${port}`,
        progress: "http",
        proxy: null,
      })).toMatchObject({ origin: `http://127.0.0.1:${port}` });
    },
  );

  it.each([
    "http://127.0.0.1",
    "http://127.0.0.1:0",
    "http://127.0.0.1:65536",
    "http://127.0.0.1:08188",
    "http://127.0.0.1:8188/",
    "http://127.0.0.1:8188?queue=1",
    "http://127.0.0.1:8188#status",
    "http://user:pass@127.0.0.1:8188",
    "http://localhost:8188",
  ])("rejects an unsafe local ComfyUI origin %s", (origin) => {
    expect(() => providerEndpointSchema.parse({
      kind: "comfyui-local",
      origin,
      progress: "http",
      proxy: null,
    })).toThrow();
  });

  it("parses a complete workflow descriptor without freezing it", () => {
    const descriptor = workflowDescriptorSchema.parse({
      adapter: { id: "comfyui", version: "1.0.0" },
      capabilities: ["image"],
      digest: "a".repeat(64),
      display_name: "Flux image",
      model_id: "workflow-runtime",
      parameter_schema: { type: "object" },
      provider_id: "comfyui.local",
      supports_cancel: true,
      version: "1.0.0",
      workflow_id: "image-flux",
    });

    expect(descriptor.workflow_id).toBe("image-flux");
    expect(Object.isFrozen(descriptor)).toBe(false);
  });

  it.each([
    "Image-flux",
    "image_flux",
    "image-flux/remote",
    "image-flux/C:\\workflow.json",
  ])("rejects unsafe workflow ID %s", (workflow_id) => {
    expect(() => workflowDescriptorSchema.parse({
      adapter: { id: "comfyui", version: "1.0.0" },
      capabilities: ["image"],
      digest: "a".repeat(64),
      display_name: "Flux image",
      model_id: "workflow-runtime",
      parameter_schema: { type: "object" },
      provider_id: "comfyui.local",
      supports_cancel: true,
      version: "1.0.0",
      workflow_id,
    })).toThrow();
  });

  it("rejects non-SHA-256 workflow digests", () => {
    expect(() => workflowDescriptorSchema.parse({
      adapter: { id: "comfyui", version: "1.0.0" },
      capabilities: ["image"],
      digest: "not-a-sha-256-digest",
      display_name: "Flux image",
      model_id: "workflow-runtime",
      parameter_schema: { type: "object" },
      provider_id: "comfyui.local",
      supports_cancel: true,
      version: "1.0.0",
      workflow_id: "image-flux",
    })).toThrow();
  });

  it("keeps onePix workflow identities stable and free of remote numeric IDs", () => {
    expect(workflowIdSchema.parse("image-flux")).toBe("image-flux");
    expect(() => workflowIdSchema.parse("123456")).toThrow();
  });

  it("rejects duplicate workflow capabilities", () => {
    expect(() => workflowDescriptorSchema.parse({
      adapter: { id: "comfyui", version: "1.0.0" },
      capabilities: ["image", "image"],
      digest: "a".repeat(64),
      display_name: "Flux image",
      model_id: "workflow-runtime",
      parameter_schema: { type: "object" },
      provider_id: "comfyui.local",
      supports_cancel: true,
      version: "1.0.0",
      workflow_id: "image-flux",
    })).toThrow();
  });

  it("rejects unknown workflow descriptor fields", () => {
    expect(() => workflowDescriptorSchema.parse({
      adapter: { id: "comfyui", version: "1.0.0" },
      capabilities: ["image"],
      digest: "a".repeat(64),
      display_name: "Flux image",
      model_id: "workflow-runtime",
      parameter_schema: { type: "object" },
      provider_id: "comfyui.local",
      supports_cancel: true,
      version: "1.0.0",
      workflow_id: "image-flux",
      remote_id: "workflow-remote-id",
    })).toThrow();
  });

  it("compiles a registry snapshot with a workflow ID resolver", () => {
    const workflowPort = {} as WorkflowExecutionPort;
    const profileId = "provider_profile_01j00000000000000000000000";
    const workflow: WorkflowDescriptor = {
      adapter: { id: "comfyui", version: "1.0.0" },
      capabilities: ["image"],
      digest: "a".repeat(64),
      display_name: "Flux image",
      model_id: "workflow-runtime",
      parameter_schema: {},
      provider_id: "comfyui.local",
      supports_cancel: true,
      version: "1.0.0",
      workflow_id: "image-flux",
    };
    const registry: ProviderRegistrySnapshot = {
      catalog: [],
      defaults: {},
      snapshot: {} as ProviderRegistrySnapshot["snapshot"],
      snapshot_id: "provider_snapshot_" + "a".repeat(64),
      workflow_catalog: [{ alias: "local-comfyui", profile_id: profileId, workflow }],
      resolveText: () => { throw new Error("unused"); },
      resolveVision: () => { throw new Error("unused"); },
      resolveImage: () => { throw new Error("unused"); },
      videoInputRoles: () => { throw new Error("unused"); },
      resolveVideo: () => { throw new Error("unused"); },
      resolveSpeech: () => { throw new Error("unused"); },
      resolveTranscription: () => { throw new Error("unused"); },
      resolveWorkflow: (selection, workflowId) => {
        expect(selection).toEqual({
          model_id: "workflow-runtime",
          profile_id: profileId,
          provider_id: "comfyui.local",
          workflow_id: "image-flux",
        });
        expect(workflowId).toBe("image-flux");
        return workflowPort;
      },
      retain: () => { throw new Error("unused"); },
    };

    expect(registry.resolveWorkflow(
      {
        model_id: "workflow-runtime",
        profile_id: profileId,
        provider_id: "comfyui.local",
        workflow_id: "image-flux",
      },
      "image-flux",
    )).toBe(workflowPort);
    expect(registry.workflow_catalog).toEqual([{
      alias: "local-comfyui",
      profile_id: profileId,
      workflow,
    }]);
  });

  it("parses one safe provider snapshot and rejects secrets or unresolved defaults", () => {
    const profile = safeProviderProfileV4Schema.parse({
      ...v4ProfileIdentity("Text", "openai-compatible"),
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_kind: "bearer",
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
      endpoint: { kind: "https", origin: "https://provider.example", proxy: null },
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      result_origins: ["https://provider.example"],
    });
    expect(providerConfigSnapshotBodySchema.parse({
      agent_defaults: {},
      defaults: {
        text: {
          model_id: textModel.model_id,
          profile_id: profile.profile_id,
          provider_id: profile.provider_id,
        },
      },
      profiles: [profile],
      revision: 1,
      schema_version: 6,
    }).profiles).toHaveLength(1);
    expect(() => safeProviderProfileV4Schema.parse({
      ...profile,
      api_key: "must-not-cross",
    })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      agent_defaults: {},
      defaults: {
        text: {
          model_id: "missing",
          profile_id: profile.profile_id,
          provider_id: profile.provider_id,
        },
      },
      profiles: [profile],
      revision: 1,
      schema_version: 6,
    })).toThrow();
  });

  it("requires a credential reference for enabled profiles and default selections", () => {
    const disabledProfile = {
      ...v4ProfileIdentity("Disabled Text", "openai-compatible"),
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_kind: "bearer",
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
      endpoint: { kind: "https", origin: "https://provider.example", proxy: null },
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      result_origins: ["https://provider.example"],
    };

    expect(safeProviderProfileV4Schema.parse(disabledProfile).enabled).toBe(false);
    expect(() => safeProviderProfileV4Schema.parse({ ...disabledProfile, enabled: true })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      agent_defaults: {},
      defaults: {
        text: {
          model_id: textModel.model_id,
          profile_id: disabledProfile.profile_id,
          provider_id: textModel.provider_id,
        },
      },
      profiles: [disabledProfile],
      revision: 1,
      schema_version: 6,
    })).toThrow();
  });

  it("resolves defaults against every enabled profile in the snapshot", () => {
    const otherTextModel = { ...textModel, verified: false };
    const profiles = [
      {
        ...v4ProfileIdentity("Alternate Text", "openai-compatible"),
        adapter: { id: "openai-compatible", version: "1.0.0" },
        credential_kind: "bearer",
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
        endpoint: { kind: "https", origin: "https://alternate.example", proxy: null },
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "openai-compatible",
        result_origins: ["https://alternate.example"],
      },
      {
        ...v4ProfileIdentity("Selected Text", "openai-compatible"),
        adapter: { id: "openai-compatible", version: "1.0.0" },
        credential_kind: "bearer",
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
        endpoint: { kind: "https", origin: "https://selected.example", proxy: null },
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "openai-compatible",
        result_origins: ["https://selected.example"],
      },
    ];

    expect(providerConfigSnapshotBodySchema.parse({
      agent_defaults: {},
      defaults: {
        text: {
          model_id: textModel.model_id,
          profile_id: "provider_profile_01j00000000000000000000001",
          provider_id: textModel.provider_id,
        },
      },
      profiles,
      revision: 1,
      schema_version: 6,
    }).profiles).toHaveLength(2);
  });

  it("resolves same-provider defaults through the exact profile identity", () => {
    const firstProfile = safeProviderProfileV4Schema.parse({
      ...v4ProfileIdentity("First Text", "openai-compatible"),
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_kind: "bearer",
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
      endpoint: { kind: "https", origin: "https://first.example", proxy: null },
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      result_origins: ["https://first.example"],
    });
    const secondProfile = safeProviderProfileV4Schema.parse({
      ...firstProfile,
      alias: "Second Text",
      credential_ref: "credential_01j00000000000000000000001",
      display_name: "Second Text",
      endpoint: { kind: "https", origin: "https://second.example", proxy: null },
      profile_id: "provider_profile_01j00000000000000000000001",
      result_origins: ["https://second.example"],
    });

    expect(providerConfigSnapshotBodySchema.parse({
      agent_defaults: {},
      defaults: {
        text: {
          model_id: textModel.model_id,
          profile_id: firstProfile.profile_id,
          provider_id: textModel.provider_id,
        },
      },
      profiles: [firstProfile, secondProfile],
      revision: 1,
      schema_version: 6,
    }).defaults.text?.profile_id).toBe(firstProfile.profile_id);
    expect(() => providerConfigSnapshotBodySchema.parse({
      agent_defaults: {},
      defaults: {
        text: {
          model_id: textModel.model_id,
          profile_id: firstProfile.profile_id,
          provider_id: "different-provider",
        },
      },
      profiles: [firstProfile, secondProfile],
      revision: 1,
      schema_version: 6,
    })).toThrow();
  });

  it("rejects duplicate profile IDs in a snapshot body", () => {
    const profile = safeProviderProfileV4Schema.parse({
      ...v4ProfileIdentity("Text", "openai-compatible"),
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_kind: "bearer",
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
      endpoint: { kind: "https", origin: "https://provider.example", proxy: null },
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      result_origins: ["https://provider.example"],
    });

    expect(() => providerConfigSnapshotBodySchema.parse({
      agent_defaults: {},
      defaults: {},
      profiles: [profile, { ...profile, display_name: "Duplicate Text" }],
      revision: 1,
      schema_version: 6,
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

  it("allows only finite 429 observations and a hashed request identifier in provider failures", () => {
    const diagnostic = {
      schema_version: 1, http_status: 429, reason: "tokens",
      request_id_hash: "55ff07919c13", reset_after_ms: 1_500,
    };
    const failure = {
      adapter: { id: "llm-text", version: "1.0.0" },
      code: "RATE_LIMITED", phase: "submit", retryable: true,
      correlation_id: "correlation_01j00000000000000000000000",
      provider_id: "openai", detail: "Provider operation failed",
      retry_after_ms: 2_000, rate_limit_diagnostic: diagnostic,
    };
    const error = new ProviderOperationError(failure);
    expect(error.failure).toEqual(failure);
    expect(Object.isFrozen(error.failure.rate_limit_diagnostic)).toBe(true);
    for (const patch of [
      { reason: "private" }, { http_status: 400 }, { schema_version: 2 },
      { request_id_hash: "req-original" }, { request_id_hash: "abc" },
      { reset_after_ms: -1 }, { reset_after_ms: 0.1 }, { reset_after_ms: 2 ** 53 },
      { message: "private" }, { headers: { authorization: "Bearer private" } },
    ]) {
      expect(providerFailureSchema.safeParse({
        ...failure, rate_limit_diagnostic: { ...diagnostic, ...patch },
      }).success).toBe(false);
    }
  });

  it("accepts full snapshots only with a deterministic snapshot identifier", () => {
    const profile = safeProviderProfileV4Schema.parse({
      ...v4ProfileIdentity("Text", "openai-compatible"),
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_kind: "bearer",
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
      endpoint: { kind: "https", origin: "https://provider.example", proxy: null },
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
      result_origins: ["https://provider.example"],
    });

    expect(providerConfigSnapshotSchema.parse({
      agent_defaults: {},
      defaults: {
        text: {
          model_id: textModel.model_id,
          profile_id: profile.profile_id,
          provider_id: textModel.provider_id,
        },
      },
      profiles: [profile],
      revision: 1,
      schema_version: 6,
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
    }).snapshot_id).toHaveLength("provider_snapshot_".length + 64);
  });
});

it("exposes only the exact temporary hosting diagnosis on a matching pre-submit failure", () => {
  const detail = "beacon.host has insufficient storage for this video upload";
  const failure = {code:"QUOTA_EXCEEDED",phase:"connect",detail,retryable:false,
    adapter:{id:"dashscope-media",version:"1.0.0"},provider_id:"dashscope",correlation_id:"correlation_"+"0".repeat(26)} as const;
  expect(providerFailureToTaskError(failure).message).toBe(detail);
  for (const mismatched of [
    {...failure,detail:detail+" https://private.example/token",}, {...failure,phase:"submit" as const},
    {...failure,code:"OUTPUT_INVALID" as const}, {...failure,retryable:true},
  ]) expect(providerFailureToTaskError(mismatched).message).not.toContain("beacon.host");
});
