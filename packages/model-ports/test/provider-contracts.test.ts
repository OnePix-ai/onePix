import { describe, expect, it } from "vitest";

import {
  type ProviderRegistrySnapshot,
  type WorkflowDescriptor,
  type WorkflowExecutionPort,
  modelDescriptorSchema,
  migrateProviderSnapshotBody,
  providerConfigSnapshotBodySchema,
  providerConfigSnapshotSchema,
  providerEndpointSchema,
  providerFailureSchema,
  ProviderOperationError,
  safeProviderProfileSchema,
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

describe("provider contracts", () => {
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

  it("migrates v1 through the endpoint shape to canonical v3 HTTPS policy", () => {
    const v1Body = {
      defaults: {},
      profiles: [{
        adapter: { id: "openai-compatible", version: "1.0.0" },
        credential_ref: "credential_01j00000000000000000000000",
        display_name: "Migrated Text",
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
        origin: " https://PROVIDER.example:443/ ",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "openai-compatible",
        proxy: { origin: "https://PROXY.example:443/" },
      }],
      revision: 7,
      schema_version: 1,
    };

    expect(migrateProviderSnapshotBody(v1Body)).toEqual({
      defaults: v1Body.defaults,
      profiles: [{
        adapter: v1Body.profiles[0]!.adapter,
        credential_kind: "bearer",
        credential_ref: v1Body.profiles[0]!.credential_ref,
        display_name: v1Body.profiles[0]!.display_name,
        enabled: v1Body.profiles[0]!.enabled,
        limits: v1Body.profiles[0]!.limits,
        models: v1Body.profiles[0]!.models,
        endpoint: {
          kind: "https",
          origin: "https://provider.example",
          proxy: { origin: "https://proxy.example" },
        },
        profile_id: v1Body.profiles[0]!.profile_id,
        provider_id: v1Body.profiles[0]!.provider_id,
        result_origins: ["https://provider.example"],
      }],
      revision: 7,
      schema_version: 3,
    });
  });

  it("migrates v2 HTTPS and local profiles to deterministic v3 policy", () => {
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
    const migrated = migrateProviderSnapshotBody({
      defaults: {},
      profiles: [{
        adapter: textModel.adapter,
        credential_ref: "credential_01j00000000000000000000000",
        display_name: "Remote",
        enabled: true,
        endpoint: { kind: "https", origin: "https://api.openai.com", proxy: null },
        limits,
        models: [textModel],
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "openai-compatible",
      }, {
        adapter: localModel.adapter,
        credential_ref: "credential_01j00000000000000000000001",
        display_name: "Local",
        enabled: true,
        endpoint: {
          kind: "comfyui-local",
          origin: "http://127.0.0.1:8188",
          progress: "http",
          proxy: null,
        },
        limits,
        models: [localModel],
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "comfyui.local",
      }],
      revision: 2,
      schema_version: 2,
    });

    expect(migrated).toMatchObject({
      profiles: [{
        credential_kind: "bearer",
        result_origins: ["https://api.openai.com"],
      }, {
        credential_kind: "none",
        result_origins: [],
      }],
      schema_version: 3,
    });
    expect(migrated.profiles[1]).not.toHaveProperty("credential_ref");
  });

  it.each([
    ["https://provider.example/", "https://provider.example"],
    ["https://provider.example:443", "https://provider.example"],
    [" https://provider.example ", "https://provider.example"],
    ["https://PROVIDER.example", "https://provider.example"],
    ["https://example.com%2e", "https://example.com."],
    ["https://éxample.com", "https://xn--xample-9ua.com"],
    ["https://127.1", "https://127.0.0.1"],
  ])("canonicalizes legacy v2 HTTPS origin %s during migration", (origin, canonicalOrigin) => {
    const migrated = migrateProviderSnapshotBody({
      defaults: {},
      profiles: [{
        adapter: textModel.adapter,
        credential_ref: "credential_01j00000000000000000000000",
        display_name: "Remote",
        enabled: true,
        endpoint: {
          kind: "https",
          origin,
          proxy: { origin: "https://PROXY.example:443/" },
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
        models: [textModel],
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "openai-compatible",
      }],
      revision: 2,
      schema_version: 2,
    });

    expect(migrated.profiles[0]).toMatchObject({
      endpoint: {
        origin: canonicalOrigin,
        proxy: { origin: "https://proxy.example" },
      },
      result_origins: [canonicalOrigin],
    });
  });

  it("accepts credential-free local ComfyUI endpoints and rejects unsafe endpoint combinations", () => {
    expect(providerEndpointSchema.parse({
      kind: "comfyui-local",
      origin: "http://127.0.0.1:8188",
      progress: "websocket",
      proxy: null,
    })).toBeDefined();

    const localProfile = {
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
    expect(safeProviderProfileSchema.parse(localProfile)).toMatchObject({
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
    expect(() => safeProviderProfileSchema.parse({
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
    expect(safeProviderProfileSchema.parse(profile)).toMatchObject({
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
      expect(() => safeProviderProfileSchema.parse(candidate)).toThrow();
    }
    expect(() => safeProviderProfileSchema.parse({
      ...profile,
      credential_kind: "none",
      endpoint: {
        kind: "https",
        origin: "https://speech.platform.bing.com",
        proxy: null,
      },
    })).toThrow();
  });

  it("strictly validates v3 result origins and rejects runtime registration metadata", () => {
    const profile = {
      adapter: { id: "openai-compatible", version: "1.0.0" },
      credential_kind: "bearer",
      display_name: "Remote",
      enabled: false,
      endpoint: { kind: "https", origin: "https://provider.example", proxy: null },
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
      result_origins: ["https://a.example", "https://b.example"],
    };

    expect(safeProviderProfileSchema.parse(profile).result_origins).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
    for (const result_origins of [
      ["https://b.example", "https://a.example"],
      ["https://a.example", "https://a.example"],
      ["https://a.example/path"],
      ["https://*.example"],
      Array.from({ length: 9 }, (_, index) => `https://${index}.example`),
    ]) {
      expect(() => safeProviderProfileSchema.parse({ ...profile, result_origins })).toThrow();
    }
    expect(() => safeProviderProfileSchema.parse({
      ...profile,
      connection_mode: "direct",
    })).toThrow();
    expect(() => migrateProviderSnapshotBody({
      defaults: {},
      profiles: [{
        ...profile,
        result_origins: ["https://b.example", "https://a.example"],
      }],
      revision: 1,
      schema_version: 3,
    })).toThrow();
  });

  it("requires canonical URL serialization for current HTTPS endpoints and result origins", () => {
    const profile = {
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
      expect(() => safeProviderProfileSchema.parse({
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
      expect(safeProviderProfileSchema.parse({
        ...profile,
        endpoint: { ...profile.endpoint, origin },
        result_origins: [origin],
      }).result_origins).toEqual([origin]);
    }
  });

  it("enforces HTTPS and local credential-kind invariants", () => {
    const httpsProfile = {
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

    expect(safeProviderProfileSchema.parse(httpsProfile).credential_kind)
      .toBe("kling-access-secret");
    expect(safeProviderProfileSchema.parse({
      ...httpsProfile,
      credential_kind: "bearer",
      credential_ref: undefined,
      enabled: false,
    }).credential_kind).toBe("bearer");
    expect(() => safeProviderProfileSchema.parse({
      ...httpsProfile,
      credential_kind: "none",
    })).toThrow();
    expect(() => safeProviderProfileSchema.parse({
      ...httpsProfile,
      credential_ref: undefined,
    })).toThrow();
    expect(() => safeProviderProfileSchema.parse({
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
    expect(() => safeProviderProfileSchema.parse({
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
      workflow_catalog: [workflow],
      resolveText: () => { throw new Error("unused"); },
      resolveVision: () => { throw new Error("unused"); },
      resolveImage: () => { throw new Error("unused"); },
      videoInputRoles: () => { throw new Error("unused"); },
      resolveVideo: () => { throw new Error("unused"); },
      resolveSpeech: () => { throw new Error("unused"); },
      resolveWorkflow: (selection, workflowId) => {
        expect(selection).toEqual({
          model_id: "workflow-runtime",
          provider_id: "comfyui.local",
          workflow_id: "image-flux",
        });
        expect(workflowId).toBe("image-flux");
        return workflowPort;
      },
      retain: () => { throw new Error("unused"); },
    };

    expect(registry.resolveWorkflow(
      { model_id: "workflow-runtime", provider_id: "comfyui.local", workflow_id: "image-flux" },
      "image-flux",
    )).toBe(workflowPort);
    expect(registry.workflow_catalog).toEqual([workflow]);
  });

  it("parses one safe provider snapshot and rejects secrets or unresolved defaults", () => {
    const profile = safeProviderProfileSchema.parse({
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
      defaults: {
        text: { model_id: textModel.model_id, provider_id: profile.provider_id },
      },
      profiles: [profile],
      revision: 1,
      schema_version: 3,
    }).profiles).toHaveLength(1);
    expect(() => safeProviderProfileSchema.parse({
      ...profile,
      api_key: "must-not-cross",
    })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      defaults: { text: { model_id: "missing", provider_id: profile.provider_id } },
      profiles: [profile],
      revision: 1,
      schema_version: 3,
    })).toThrow();
  });

  it("requires a credential reference for enabled profiles and default selections", () => {
    const disabledProfile = {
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

    expect(safeProviderProfileSchema.parse(disabledProfile).enabled).toBe(false);
    expect(() => safeProviderProfileSchema.parse({ ...disabledProfile, enabled: true })).toThrow();
    expect(() => providerConfigSnapshotBodySchema.parse({
      defaults: { text: { model_id: textModel.model_id, provider_id: textModel.provider_id } },
      profiles: [disabledProfile],
      revision: 1,
      schema_version: 3,
    })).toThrow();
  });

  it("resolves defaults against every enabled profile in the snapshot", () => {
    const otherTextModel = { ...textModel, verified: false };
    const profiles = [
      {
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
      defaults: { text: { model_id: textModel.model_id, provider_id: textModel.provider_id } },
      profiles,
      revision: 1,
      schema_version: 3,
    }).profiles).toHaveLength(2);
  });

  it("rejects defaults that resolve to multiple enabled verified models", () => {
    const firstProfile = safeProviderProfileSchema.parse({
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
    const secondProfile = safeProviderProfileSchema.parse({
      ...firstProfile,
      credential_ref: "credential_01j00000000000000000000001",
      display_name: "Second Text",
      endpoint: { kind: "https", origin: "https://second.example", proxy: null },
      profile_id: "provider_profile_01j00000000000000000000001",
      result_origins: ["https://second.example"],
    });

    expect(() => providerConfigSnapshotBodySchema.parse({
      defaults: { text: { model_id: textModel.model_id, provider_id: textModel.provider_id } },
      profiles: [firstProfile, secondProfile],
      revision: 1,
      schema_version: 3,
    })).toThrow();
  });

  it("rejects duplicate profile IDs in a snapshot body", () => {
    const profile = safeProviderProfileSchema.parse({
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
      defaults: {},
      profiles: [profile, { ...profile, display_name: "Duplicate Text" }],
      revision: 1,
      schema_version: 3,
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
      defaults: { text: { model_id: textModel.model_id, provider_id: textModel.provider_id } },
      profiles: [profile],
      revision: 1,
      schema_version: 3,
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
    }).snapshot_id).toHaveLength("provider_snapshot_".length + 64);
  });
});
