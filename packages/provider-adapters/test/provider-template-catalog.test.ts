import { describe, expect, it } from "vitest";

import type {
  ProviderProfileId,
  ProviderProfileV3,
  ProviderTemplate,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  cloneRendererSafeMetadataValue,
  migrateProviderSnapshotBody,
  providerProfileDraftSchema,
  safeProviderProfileV4Schema,
} from "@onepix/model-ports";

import {
  assertProfileMatchesProviderTemplate,
  assertProfileMatchesTemplate,
  createDashScopeBindings,
  createKlingBindings,
  createOpenAiImageBindings,
  createProfileFromProviderTemplate,
  createProfileFromTemplate,
  createVolcengineArkBindings,
  listProviderTemplates,
  providerSnapshotMigrationCatalog,
  providerTemplateById,
} from "../src/index.js";

const PROFILE_A =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const PROFILE_B =
  "provider_profile_01j00000000000000000000001" as ProviderProfileId;

function legacyProfile(profile: SafeProviderProfileV4): ProviderProfileV3 {
  const {
    alias: _alias,
    config: _config,
    template_id: _templateId,
    template_version: _templateVersion,
    ...legacy
  } = profile;
  return providerProfileDraftSchema.required({ profile_id: true })
    .parse(legacy) as ProviderProfileV3;
}

function adapterProfile(profile: SafeProviderProfileV4): SafeProviderProfileV4 {
  return safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
}

function migrateLegacyProfile(
  profile: ProviderProfileV3,
): SafeProviderProfileV4 {
  const migrated = migrateProviderSnapshotBody({
    defaults: {},
    profiles: [profile],
    revision: 7,
    schema_version: 3,
  }, providerSnapshotMigrationCatalog);
  return migrated.profiles[0]!;
}

function resolveV3Profile(profile: ProviderProfileV3) {
  return providerSnapshotMigrationCatalog.resolve(
    profile,
    { source_version: 3 },
  );
}

function legacySourceBody(
  profile: SafeProviderProfileV4,
  schemaVersion: 1 | 2 | 3,
): unknown {
  const legacy = legacyProfile(profile);
  if (schemaVersion === 3) {
    return {
      defaults: {},
      profiles: [legacy],
      revision: 7,
      schema_version: 3,
    };
  }
  const {
    credential_kind: _credentialKind,
    result_origins: _resultOrigins,
    ...withoutV3Authority
  } = legacy;
  const endpoint = legacy.endpoint.kind === "edge-speech"
    ? {
        kind: "https" as const,
        origin: legacy.endpoint.origin,
        proxy: null,
      }
    : legacy.endpoint;
  const v2Profile = { ...withoutV3Authority, endpoint };
  if (schemaVersion === 2) {
    return {
      defaults: {},
      profiles: [v2Profile],
      revision: 7,
      schema_version: 2,
    };
  }
  if (endpoint.kind !== "https") {
    throw new TypeError("Provider identity is not representable in V1");
  }
  const { endpoint: _endpoint, ...withoutEndpoint } = v2Profile;
  return {
    defaults: {},
    profiles: [{
      ...withoutEndpoint,
      origin: endpoint.origin,
      proxy: endpoint.proxy,
    }],
    revision: 7,
    schema_version: 1,
  };
}

describe("provider template catalog", () => {
  it("lists the existing provider types without creating disabled profiles", () => {
    expect(listProviderTemplates().map(({ template_id }) => template_id)).toEqual([
      "aihubmix",
      "aimlapi",
      "alibaba-qwen",
      "aliyun-token-plan-personal",
      "azure-ai-speech",
      "azure-openai",
      "chatterbox-local",
      "cloudflare-workers-ai",
      "comfyui-local",
      "dashscope-media",
      "deepseek",
      "edge-speech",
      "elevenlabs",
      "evolink",
      "google-gemini",
      "google-gemini-tts",
      "groq",
      "kling-video",
      "litellm-proxy",
      "minimax",
      "minimax-tts",
      "modelscope",
      "moonshot",
      "ollama",
      "oneapi",
      "openai",
      "openai-compatible",
      "openai-image",
      "pollinations",
      "runninghub",
      "siliconflow-speech",
      "volcengine-ark",
      "volcengine-ark-media",
      "xai",
      "xiaomi-mimo",
      "xiaomi-mimo-tts",
    ]);
  });

  it("keeps every shipped template eligible for the Renderer-safe projection", () => {
    for (const template of listProviderTemplates()) {
      expect(template.invocation_scopes).toEqual(
        template.template_id === "aliyun-token-plan-personal"
          ? ["agent-interactive"]
          : ["agent-interactive", "direct"],
      );
      expect(cloneRendererSafeMetadataValue(template), template.template_id)
        .toBeDefined();
    }
  });

  it("pins the shipped adapter, provider, endpoint, credential, limits, and models", () => {
    expect(listProviderTemplates().map((template) => ({
      adapter: template.profile_defaults.adapter,
      credential_kind: template.profile_defaults.credential_kind,
      endpoint: template.profile_defaults.endpoint,
      invocation_scopes: template.invocation_scopes,
      limits: template.profile_defaults.limits,
      models: template.profile_defaults.models.map((model) => ({
        capabilities: model.capabilities,
        model_id: model.model_id,
        provider_id: model.provider_id,
        verified: model.verified,
        version: model.version,
      })),
      provider_id: template.provider_id,
      result_origins: template.profile_defaults.result_origins,
      template_id: template.template_id,
    }))).toMatchSnapshot();
  });

  it("returns sorted deeply immutable safe template metadata", () => {
    const templates = listProviderTemplates();
    const openAi = providerTemplateById("openai-compatible");

    expect(Object.isFrozen(templates)).toBe(true);
    expect(Object.isFrozen(openAi)).toBe(true);
    expect(Object.isFrozen(openAi.profile_defaults)).toBe(true);
    expect(Object.isFrozen(openAi.profile_defaults.models)).toBe(true);
    expect(Object.isFrozen(openAi.profile_defaults.models[0]?.parameter_schema))
      .toBe(true);
    expect(openAi).not.toHaveProperty("config");
    expect(openAi.profile_defaults).not.toHaveProperty("credential_ref");
    expect(JSON.stringify(openAi)).not.toMatch(
      /api[_-]?key|authorization|credential_ref|password|secret/i,
    );
    expect(() => providerTemplateById("missing-template")).toThrowError(
      new TypeError("Unknown provider template"),
    );
  });

  it("creates two independent profiles from one template", () => {
    const firstInput = {
      alias: "  Production  ",
      profile_id: PROFILE_A,
      template_id: "openai-compatible",
    } as const;
    const secondInput = {
      alias: "Staging",
      profile_id: PROFILE_B,
      template_id: "openai-compatible",
    } as const;

    const first = createProfileFromTemplate(firstInput);
    const second = createProfileFromTemplate(secondInput);

    expect(first.alias).toBe("Production");
    expect(first.provider_id).toBe(second.provider_id);
    expect(first.profile_id).not.toBe(second.profile_id);
    expect(first.models).not.toBe(second.models);
    expect(first.config).not.toBe(second.config);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.models[0]?.parameter_schema)).toBe(true);
    expect(Object.isFrozen(firstInput)).toBe(false);
    expect(Object.isFrozen(secondInput)).toBe(false);
  });

  it("reuses the exact shipped direct-media model and parameter catalogs", () => {
    const profile = (templateId: string, suffix: number) =>
      adapterProfile(createProfileFromTemplate({
        alias: `Profile ${suffix}`,
        profile_id: `provider_profile_01j0000000000000000000000${suffix}`,
        template_id: templateId,
      }));

    expect(createDashScopeBindings(profile("dashscope-media", 1))).toHaveLength(9);
    expect(createOpenAiImageBindings(profile("openai-image", 2))).toHaveLength(1);
    expect(createVolcengineArkBindings(profile("volcengine-ark-media", 3)))
      .toHaveLength(2);
    expect(createKlingBindings(profile("kling-video", 4))).toHaveLength(1);
  });

  it("clones, freezes, and rejects profiles that do not match template identity", () => {
    const created = createProfileFromTemplate({
      alias: "Production",
      profile_id: PROFILE_A,
      template_id: "openai-compatible",
    });
    const callerOwned = JSON.parse(JSON.stringify(created)) as SafeProviderProfileV4;

    const asserted = assertProfileMatchesTemplate(callerOwned);

    expect(asserted).toEqual(created);
    expect(asserted).not.toBe(callerOwned);
    expect(asserted.models).not.toBe(callerOwned.models);
    expect(Object.isFrozen(asserted)).toBe(true);
    expect(Object.isFrozen(callerOwned)).toBe(false);
    expect(() => assertProfileMatchesTemplate({
      ...callerOwned,
      template_version: callerOwned.template_version + 1,
    })).toThrowError(new TypeError("Provider profile does not match its template"));
    expect(() => assertProfileMatchesTemplate({
      ...callerOwned,
      credential_kind: "api-key",
    })).toThrowError(new TypeError("Provider profile does not match its template"));
  });

  it("accepts only complete declared config and limit deviations", () => {
    const template: ProviderTemplate = {
      ...providerTemplateById("openai-compatible"),
      editable_fields: [
        { kind: "single-line", minimum: 1, name: "region" },
        { default: 7, kind: "integer", maximum: 10, minimum: 0, name: "seed" },
        { kind: "integer", maximum: 8, minimum: 1, name: "concurrency" },
      ],
    };
    const base = createProfileFromProviderTemplate({
      alias: "Production",
      profile_id: PROFILE_A,
      template_id: template.template_id,
    }, template);
    const candidate: SafeProviderProfileV4 = {
      ...base,
      config: { region: "east", seed: 9 },
      limits: { ...base.limits, concurrency: 4 },
    };

    expect(assertProfileMatchesProviderTemplate(candidate, template)).toEqual(candidate);
    expect(() => assertProfileMatchesProviderTemplate({
      ...candidate,
      config: { region: "east" },
    }, template)).toThrow("Provider profile does not match its template");
    expect(() => assertProfileMatchesProviderTemplate({
      ...candidate,
      config: { ...candidate.config, undeclared: "closed" },
    }, template)).toThrow("Provider profile does not match its template");
    expect(() => assertProfileMatchesProviderTemplate({
      ...candidate,
      limits: { ...candidate.limits, max_attempts: 4 },
    }, template)).toThrow("Provider profile does not match its template");
  });

  it("rejects one-field tampering across every template-controlled profile field", () => {
    const canonical = createProfileFromTemplate({
      alias: "Production",
      profile_id: PROFILE_A,
      template_id: "dashscope-media",
    });
    const firstModel = canonical.models[0]!;
    const tampering: ReadonlyArray<readonly [
      string,
      (profile: SafeProviderProfileV4) => SafeProviderProfileV4,
    ]> = [
      ["adapter identity", (profile) => ({
        ...profile,
        adapter: { id: "tampered-adapter", version: "1.0.0" },
        models: profile.models.map((model) => ({
          ...model,
          adapter: { id: "tampered-adapter", version: "1.0.0" },
        })),
      })],
      ["config", (profile) => ({ ...profile, config: { region: "tampered" } })],
      ["credential_kind", (profile) => ({ ...profile, credential_kind: "api-key" })],
      ["display_name", (profile) => ({ ...profile, display_name: "Tampered" })],
      ["endpoint.origin", (profile) => ({
        ...profile,
        endpoint: {
          kind: "https",
          origin: "https://tampered.example",
          proxy: null,
        },
      })],
      ["endpoint.proxy", (profile) => ({
        ...profile,
        endpoint: {
          kind: "https",
          origin: "https://dashscope.aliyuncs.com",
          proxy: { origin: "https://proxy.example" },
        },
      })],
      ["limits", (profile) => ({
        ...profile,
        limits: { ...profile.limits, concurrency: profile.limits.concurrency + 1 },
      })],
      ["models.length", (profile) => ({
        ...profile,
        models: [...profile.models, firstModel],
      })],
      ["models.capabilities", (profile) => ({
        ...profile,
        models: [{ ...firstModel, capabilities: ["text"] }, ...profile.models.slice(1)],
      })],
      ["models.input_modalities", (profile) => ({
        ...profile,
        models: [{ ...firstModel, input_modalities: ["text"] }, ...profile.models.slice(1)],
      })],
      ["models.model_id", (profile) => ({
        ...profile,
        models: [{ ...firstModel, model_id: "tampered-model" }, ...profile.models.slice(1)],
      })],
      ["models.output_modalities", (profile) => ({
        ...profile,
        models: [{ ...firstModel, output_modalities: ["json"] }, ...profile.models.slice(1)],
      })],
      ["models.parameter_schema", (profile) => ({
        ...profile,
        models: [{
          ...firstModel,
          parameter_schema: { injected: { type: "string" } },
        }, ...profile.models.slice(1)],
      })],
      ["models.verified", (profile) => ({
        ...profile,
        models: [{ ...firstModel, verified: !firstModel.verified }, ...profile.models.slice(1)],
      })],
      ["models.version", (profile) => ({
        ...profile,
        models: [{ ...firstModel, version: "tampered-version" }, ...profile.models.slice(1)],
      })],
      ["provider identity", (profile) => ({
        ...profile,
        models: profile.models.map((model) => ({
          ...model,
          provider_id: "tampered-provider",
        })),
        provider_id: "tampered-provider",
      })],
      ["result_origins", (profile) => ({
        ...profile,
        result_origins: ["https://tampered.example"],
      })],
      ["template_id", (profile) => ({ ...profile, template_id: "openai-image" })],
      ["template_version", (profile) => ({
        ...profile,
        template_version: profile.template_version + 1,
      })],
    ];

    for (const [field, tamper] of tampering) {
      const candidate = tamper(canonical);
      expect(
        safeProviderProfileV4Schema.safeParse(candidate).success,
        `${field} must remain schema-valid before template authority validation`,
      ).toBe(true);
      expect(
        () => assertProfileMatchesTemplate(candidate),
        field,
      ).toThrowError(new TypeError("Provider profile does not match its template"));
    }
  });

  it("preserves user state and only the template-declared endpoint and model edits", () => {
    const openAi = createProfileFromTemplate({
      alias: "Production",
      profile_id: PROFILE_A,
      template_id: "openai-compatible",
    });
    const editedOpenAi = assertProfileMatchesTemplate({
      ...openAi,
      alias: "Staging",
      credential_ref: "credential_01j00000000000000000000000",
      enabled: true,
      endpoint: {
        kind: "https",
        origin: "https://gateway.example",
        proxy: null,
      },
      models: [{ ...openAi.models[0]!, model_id: "deployment-model" }],
      profile_id: PROFILE_B,
      result_origins: ["https://gateway.example"],
    });
    const comfy = createProfileFromTemplate({
      alias: "Local",
      profile_id: PROFILE_A,
      template_id: "comfyui-local",
    });
    const editedComfy = assertProfileMatchesTemplate({
      ...comfy,
      enabled: true,
      endpoint: {
        kind: "comfyui-local",
        origin: "http://127.0.0.1:8288",
        progress: "websocket",
        proxy: null,
      },
    });

    expect(editedOpenAi).toMatchObject({
      alias: "Staging",
      enabled: true,
      endpoint: { origin: "https://gateway.example" },
      profile_id: PROFILE_B,
      result_origins: ["https://gateway.example"],
    });
    expect(editedOpenAi.models[0]?.model_id).toBe("deployment-model");
    expect(editedComfy.endpoint).toMatchObject({
      origin: "http://127.0.0.1:8288",
      progress: "websocket",
    });
  });

  it("rejects V3 authority tampering before assigning a repository template", () => {
    const canonical = legacyProfile(createProfileFromTemplate({
      alias: "Production",
      profile_id: PROFILE_A,
      template_id: "dashscope-media",
    }));
    const firstModel = canonical.models[0]!;
    const tampering: ReadonlyArray<readonly [
      string,
      (profile: ProviderProfileV3) => ProviderProfileV3,
    ]> = [
      ["endpoint", (profile) => ({
        ...profile,
        endpoint: {
          kind: "https",
          origin: "https://tampered.example",
          proxy: null,
        },
      })],
      ["limits", (profile) => ({
        ...profile,
        limits: { ...profile.limits, concurrency: profile.limits.concurrency + 1 },
      })],
      ["result_origins", (profile) => ({
        ...profile,
        result_origins: ["https://tampered.example"],
      })],
      ["models", (profile) => ({
        ...profile,
        models: [{ ...firstModel, model_id: "tampered-model" }, ...profile.models.slice(1)],
      })],
      ["parameter_schema", (profile) => ({
        ...profile,
        models: [{
          ...firstModel,
          parameter_schema: { injected: { type: "string" } },
        }, ...profile.models.slice(1)],
      })],
    ];

    for (const [field, tamper] of tampering) {
      const candidate = tamper(canonical);
      expect(
        providerProfileDraftSchema.required({ profile_id: true })
          .safeParse(candidate).success,
        `${field} must remain schema-valid before template authority resolution`,
      ).toBe(true);
      expect(
        () => migrateLegacyProfile(candidate),
        field,
      ).toThrowError(new TypeError("Unknown legacy provider identity"));
    }
  });

  const legacyMigrationCases = [
    [1, "dashscope-media"],
    [1, "edge-speech"],
    [1, "kling-video"],
    [1, "openai-compatible"],
    [1, "openai-image"],
    [1, "runninghub"],
    [1, "volcengine-ark-media"],
    [2, "comfyui-local"],
    [2, "dashscope-media"],
    [2, "edge-speech"],
    [2, "kling-video"],
    [2, "openai-compatible"],
    [2, "openai-image"],
    [2, "runninghub"],
    [2, "volcengine-ark-media"],
    [3, "comfyui-local"],
    [3, "dashscope-media"],
    [3, "edge-speech"],
    [3, "kling-video"],
    [3, "openai-compatible"],
    [3, "openai-image"],
    [3, "runninghub"],
    [3, "volcengine-ark-media"],
  ] as const;

  it.each(legacyMigrationCases)(
    "migrates representable V%i %s authority through the concrete catalog",
    (schemaVersion, templateId) => {
      const created = createProfileFromTemplate({
        alias: "Migrated",
        profile_id: PROFILE_A,
        template_id: templateId,
      });
      const migrated = migrateProviderSnapshotBody(
        legacySourceBody(created, schemaVersion),
        providerSnapshotMigrationCatalog,
      );

      expect(migrated).toMatchObject({
        agent_defaults: {},
        profiles: [{
          alias: created.display_name,
          credential_kind: created.credential_kind,
          profile_id: PROFILE_A,
          provider_id: created.provider_id,
          template_id: templateId,
          template_version: 1,
        }],
        revision: 7,
        schema_version: 5,
      });
    },
  );

  it("restores Kling credentials and DashScope result authority from V2", () => {
    const kling = createProfileFromTemplate({
      alias: "Kling",
      profile_id: PROFILE_A,
      template_id: "kling-video",
    });
    const dashScope = createProfileFromTemplate({
      alias: "DashScope",
      profile_id: PROFILE_A,
      template_id: "dashscope-media",
    });

    const migratedKling = migrateProviderSnapshotBody(
      legacySourceBody(kling, 2),
      providerSnapshotMigrationCatalog,
    ).profiles[0]!;
    const migratedDashScope = migrateProviderSnapshotBody(
      legacySourceBody(dashScope, 2),
      providerSnapshotMigrationCatalog,
    ).profiles[0]!;

    expect(migratedKling.credential_kind).toBe("kling-access-secret");
    expect(migratedDashScope.result_origins).toEqual([
      "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com",
    ]);
  });

  it("maps every shipped legacy identity and rejects unknown or ambiguous identities", () => {
    const legacyTemplateIds = new Set<string>(legacyMigrationCases.map(([, templateId]) =>
      templateId
    ));
    for (const [index, template] of listProviderTemplates().filter(({ template_id }) =>
      legacyTemplateIds.has(template_id)
    ).entries()) {
      const profile = legacyProfile(createProfileFromTemplate({
        alias: `${template.display_name} ${index + 1}`,
        profile_id: `provider_profile_01j0000000000000000000000${index}` as ProviderProfileId,
        template_id: template.template_id,
      }));
      expect(resolveV3Profile(profile)).toMatchObject({
        display_name: template.display_name,
        profile,
        template_id: template.template_id,
        template_version: template.template_version,
      });
    }

    const openAi = legacyProfile(createProfileFromTemplate({
      alias: "Production",
      profile_id: PROFILE_A,
      template_id: "openai-compatible",
    }));
    expect(() => resolveV3Profile({
      ...openAi,
      adapter: { id: "unknown-adapter", version: "1.0.0" },
      models: openAi.models.map((model) => ({
        ...model,
        adapter: { id: "unknown-adapter", version: "1.0.0" },
      })),
    })).toThrowError(new TypeError("Unknown legacy provider identity"));
    expect(() => resolveV3Profile({
      ...openAi,
      adapter: { id: "openai-image", version: "1.0.0" },
      models: openAi.models.map((model) => ({
        ...model,
        adapter: { id: "openai-image", version: "1.0.0" },
      })),
    })).toThrowError(new TypeError("Ambiguous legacy provider identity"));

    const runningHub = legacyProfile(createProfileFromTemplate({
      alias: "RunningHub",
      profile_id: PROFILE_A,
      template_id: "runninghub",
    }));
    const comfy = legacyProfile(createProfileFromTemplate({
      alias: "ComfyUI",
      profile_id: PROFILE_A,
      template_id: "comfyui-local",
    }));
    expect(resolveV3Profile(runningHub)).toMatchObject({
      profile: { provider_id: "runninghub" },
      template_id: "runninghub",
    });
    expect(resolveV3Profile(comfy)).toMatchObject({
      profile: { provider_id: "comfyui.local" },
      template_id: "comfyui-local",
    });
  });
});
