import { describe, expect, it } from "vitest";

import {
  configuredModelCatalogEntrySchema,
  configuredWorkflowCatalogEntrySchema,
  isExactSingleLabelHttpsOrigin,
  normalizeProviderAlias,
  providerAliasSchema,
  providerTemplateSchema,
} from "@onepix/model-ports";

const PROFILE_A = "provider_profile_01j00000000000000000000000";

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

const imageWorkflow = {
  adapter: { id: "comfyui", version: "1.0.0" },
  capabilities: ["image"],
  digest: "a".repeat(64),
  display_name: "Image workflow",
  model_id: "workflow-runtime",
  parameter_schema: {},
  provider_id: "comfyui.local",
  supports_cancel: true,
  version: "1.0.0",
  workflow_id: "image-workflow",
};

const profileDefaults = {
  adapter: textModel.adapter,
  credential_kind: "bearer",
  enabled: false,
  endpoint: { kind: "https", origin: "https://api.example", proxy: null },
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
  result_origins: ["https://api.example"],
};

describe("provider template contracts", () => {
  it("normalizes aliases without merging different provider types", () => {
    expect(normalizeProviderAlias("  Production\u3000API  ")).toBe("production api");
    expect(providerAliasSchema.parse("  Production\u3000API  ")).toBe("Production API");
  });

  it.each(["", " ", "bad\u0000name", "bad\u200Ename", "x".repeat(65)])(
    "rejects an unsafe provider alias %j",
    (alias) => expect(() => providerAliasSchema.parse(alias)).toThrow(),
  );

  it("requires profile identity on configured model and workflow entries", () => {
    expect(configuredModelCatalogEntrySchema.parse({
      alias: "Production",
      model: textModel,
      profile_id: PROFILE_A,
    }).profile_id).toBe(PROFILE_A);
    expect(configuredWorkflowCatalogEntrySchema.parse({
      alias: "Production",
      profile_id: PROFILE_A,
      workflow: imageWorkflow,
    }).profile_id).toBe(PROFILE_A);
    expect(() => configuredModelCatalogEntrySchema.parse({
      alias: "Production",
      model: textModel,
    })).toThrow();
    expect(() => configuredWorkflowCatalogEntrySchema.parse({
      alias: "Production",
      workflow: imageWorkflow,
    })).toThrow();
  });

  it("accepts only safe, uniquely named editable fields and credential-free defaults", () => {
    const template = providerTemplateSchema.parse({
      capabilities: ["text"],
      display_name: "OpenAI-compatible Text",
      invocation_scopes: ["agent-interactive", "direct"],
      editable_fields: [
        { kind: "origin", name: "origin" },
        { kind: "model-id", name: "model_id" },
        { default: true, kind: "boolean", name: "enabled" },
        { default: 1, kind: "integer", maximum: 8, minimum: 1, name: "concurrency" },
        { default: "team-a", kind: "single-line", maximum: 32, minimum: 1, name: "group" },
        { default: "us", kind: "enum", name: "region", options: ["eu", "us"] },
      ],
      profile_defaults: profileDefaults,
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    });

    expect(Object.isFrozen(template)).toBe(true);
    expect(Object.isFrozen(template.profile_defaults)).toBe(true);
    expect(Object.isFrozen(template.editable_fields)).toBe(true);
    if (false) {
      // @ts-expect-error Parsed templates expose a readonly field collection.
      template.editable_fields.push({ kind: "origin", name: "origin" });
      // @ts-expect-error Parsed template field descriptors are readonly.
      template.editable_fields[0]!.name = "replacement";
      // @ts-expect-error Parsed profile defaults expose readonly models.
      template.profile_defaults.models.push(textModel);
    }
    expect(() => providerTemplateSchema.parse({
      ...template,
      capabilities: ["text", "text"],
    })).toThrow();
    expect(() => providerTemplateSchema.parse({
      ...template,
      editable_fields: [
        { kind: "boolean", name: "enabled" },
        { kind: "boolean", name: "enabled" },
      ],
    })).toThrow();
    expect(() => providerTemplateSchema.parse({
      ...template,
      editable_fields: [{ kind: "single-line", name: "unsafe-name" }],
    })).toThrow();
    expect(() => providerTemplateSchema.parse({
      ...template,
      profile_defaults: {
        ...profileDefaults,
        credential_ref: "credential_01j00000000000000000000000",
      },
    })).toThrow();
  });

  it("keeps variable model catalogs provider-neutral, bounded, and template-owned", () => {
    const refreshable = providerTemplateSchema.parse({
      capabilities: ["text"],
      display_name: "Refreshable text",
      invocation_scopes: ["agent-interactive", "direct"],
      editable_fields: [{ kind: "model-id", name: "model_id" }],
      model_catalog: { max_models: 10_000, mode: "refreshable" },
      profile_defaults: profileDefaults,
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    });
    expect(refreshable.model_catalog).toEqual({
      max_models: 10_000,
      mode: "refreshable",
    });
    expect(Object.isFrozen(refreshable.model_catalog)).toBe(true);

    for (const model_catalog of [
      undefined,
      { max_models: 9_999, mode: "refreshable" },
      { max_models: 10_000, mode: "dynamic" },
      { max_models: 10_000, mode: "refreshable", provider_id: "openai" },
    ]) {
      expect(providerTemplateSchema.safeParse({
        ...refreshable,
        model_catalog,
      }).success).toBe(false);
    }
    expect(providerTemplateSchema.safeParse({
      ...refreshable,
      editable_fields: [],
    }).success).toBe(false);
    const multipleDefaults = {
      ...refreshable,
      profile_defaults: {
        ...profileDefaults,
        models: [textModel, { ...textModel, model_id: "second" }],
      },
    };
    expect(providerTemplateSchema.safeParse(multipleDefaults).success).toBe(true);
    expect(providerTemplateSchema.safeParse({
      ...multipleDefaults,
      model_catalog: { ...refreshable.model_catalog, descriptor_source: "provider" },
    }).success).toBe(false);
    expect(providerTemplateSchema.safeParse({
      ...refreshable,
      profile_defaults: { ...profileDefaults, models: [] },
    }).success).toBe(false);
  });

  it("keeps optional Bearer and HTTPS-or-loopback template metadata closed", () => {
    const dual = providerTemplateSchema.parse({
      capabilities: ["text"],
      display_name: "Self-hosted Text",
      invocation_scopes: ["agent-interactive", "direct"],
      editable_fields: [{
        endpoint_policy: "https-or-loopback",
        kind: "origin",
        name: "origin",
      }],
      profile_defaults: {
        ...profileDefaults,
        credential_required: false,
        endpoint: { kind: "local-http", origin: "http://127.0.0.1:4000", proxy: null },
        result_origins: [],
      },
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    });
    expect(dual.profile_defaults.credential_required).toBe(false);
    expect(dual.editable_fields[0]).toMatchObject({
      endpoint_policy: "https-or-loopback",
    });
    expect(() => providerTemplateSchema.parse({
      ...dual,
      profile_defaults: {
        ...dual.profile_defaults,
        credential_kind: "api-key",
      },
    })).toThrow();
    expect(() => providerTemplateSchema.parse({
      ...dual,
      editable_fields: [{
        endpoint_policy: "https-or-loopback",
        kind: "origin",
        name: "origin",
      }],
      profile_defaults: {
        ...dual.profile_defaults,
        endpoint: { kind: "local-http", origin: "http://127.0.0.1:4000", proxy: {
          origin: "https://proxy.example",
        } },
      },
    })).toThrow();
  });

  it("expresses exact single-label HTTPS suffix policies without provider identity", () => {
    const template = providerTemplateSchema.parse({
      capabilities: ["text"],
      display_name: "Resource Text",
      invocation_scopes: ["agent-interactive", "direct"],
      editable_fields: [{
        endpoint_policy: "single-label-https-suffix",
        hostname_suffixes: ["api.example.com", "services.example.com"],
        kind: "origin",
        name: "origin",
      }],
      profile_defaults: {
        ...profileDefaults,
        endpoint: {
          kind: "https",
          origin: "https://resource.api.example.com",
          proxy: null,
        },
      },
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    });
    expect(template.editable_fields[0]).toEqual({
      endpoint_policy: "single-label-https-suffix",
      hostname_suffixes: ["api.example.com", "services.example.com"],
      kind: "origin",
      name: "origin",
    });
    expect(isExactSingleLabelHttpsOrigin(
      "https://tenant.services.example.com",
      ["api.example.com", "services.example.com"],
    )).toBe(true);
    for (const origin of [
      "https://services.example.com",
      "https://nested.tenant.services.example.com",
      "https://tenant.services.example.com:443",
      "https://tenant.services.example.com/path",
      "https://tenant.services.example.com.evil.test",
    ]) {
      expect(isExactSingleLabelHttpsOrigin(
        origin,
        ["api.example.com", "services.example.com"],
      )).toBe(false);
    }
  });

  it("rejects invalid suffix metadata, unknown policies, and accessor suffixes", () => {
    const candidate = {
      capabilities: ["text"],
      display_name: "Resource Text",
      invocation_scopes: ["agent-interactive", "direct"],
      editable_fields: [{
        endpoint_policy: "single-label-https-suffix",
        hostname_suffixes: ["api.example.com"],
        kind: "origin",
        name: "origin",
      }],
      profile_defaults: {
        ...profileDefaults,
        endpoint: {
          kind: "https",
          origin: "https://resource.api.example.com",
          proxy: null,
        },
      },
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    };
    for (const field of [
      { ...candidate.editable_fields[0], endpoint_policy: "vendor-resource" },
      { ...candidate.editable_fields[0], hostname_suffixes: ["*.example.com"] },
      { ...candidate.editable_fields[0], hostname_suffixes: ["services.example.com", "api.example.com"] },
      { ...candidate.editable_fields[0], hostname_suffixes: ["api.example.com", "api.example.com"] },
      { ...candidate.editable_fields[0], hostname_suffixes: undefined },
    ]) {
      expect(providerTemplateSchema.safeParse({
        ...candidate,
        editable_fields: [field],
      }).success).toBe(false);
    }
    let getterReads = 0;
    const suffixes = Object.defineProperty([], "0", {
      enumerable: true,
      get() {
        getterReads += 1;
        return "api.example.com";
      },
    });
    Object.defineProperty(suffixes, "length", { value: 1 });
    expect(isExactSingleLabelHttpsOrigin(
      "https://resource.api.example.com",
      suffixes,
    )).toBe(false);
    expect(getterReads).toBe(0);
  });

  it.each([
    { default: "sk-...", kind: "single-line", name: "api_key" },
    { default: "sk-providers-secret-value", kind: "single-line", name: "group" },
    { default: "us", kind: "enum", name: "region", options: ["sk-...", "us"] },
    { default: "us\nwest", kind: "enum", name: "region", options: ["us\nwest"] },
  ])("rejects credential-shaped or unsafe editable field data %#", (field) => {
    expect(() => providerTemplateSchema.parse({
      capabilities: ["text"],
      display_name: "OpenAI-compatible Text",
      invocation_scopes: ["agent-interactive", "direct"],
      editable_fields: [field],
      profile_defaults: profileDefaults,
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    })).toThrow();
  });

  it.each(["refresh_token", "secret_key", "private_key"])(
    "rejects credential-bearing editable field name %s",
    (name) => expect(() => providerTemplateSchema.parse({
      capabilities: ["text"],
      display_name: "OpenAI-compatible Text",
      invocation_scopes: ["agent-interactive", "direct"],
      editable_fields: [{ default: "ordinary-value", kind: "single-line", name }],
      profile_defaults: profileDefaults,
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    })).toThrow(),
  );

  it.each([
    { default: "ordinary-value", kind: "single-line", name: "session_token" },
    { default: "ordinary-value", kind: "single-line", name: "id_token" },
    { default: "value", kind: "enum", name: "session_token", options: ["value"] },
    { default: "value", kind: "enum", name: "id_token", options: ["value"] },
  ])("rejects credential-oriented token field %# when it can carry text", (field) => {
    expect(() => providerTemplateSchema.parse({
      capabilities: ["text"],
      display_name: "OpenAI-compatible Text",
      invocation_scopes: ["agent-interactive", "direct"],
      editable_fields: [field],
      profile_defaults: profileDefaults,
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    })).toThrow();
  });

  it("rejects a credential-shaped enum default", () => {
    expect(() => providerTemplateSchema.parse({
      capabilities: ["text"],
      display_name: "OpenAI-compatible Text",
      invocation_scopes: ["agent-interactive", "direct"],
      editable_fields: [{
        default: "sk-...",
        kind: "enum",
        name: "region",
        options: ["sk-..."],
      }],
      profile_defaults: profileDefaults,
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    })).toThrow();
  });

  it.each([
    { kind: "model-id", name: "model_id" },
    { kind: "origin", name: "origin" },
    { default: "us", kind: "enum", name: "region", options: ["us"] },
    { default: "team-a", kind: "single-line", name: "group" },
    { default: "production", kind: "single-line", name: "deployment" },
    { default: "/v1", kind: "single-line", name: "base_path" },
    { default: true, kind: "boolean", name: "enabled" },
    { default: 1, kind: "integer", name: "concurrency" },
    { default: 8_192, kind: "integer", name: "max_tokens" },
  ])("accepts ordinary editable field name $name", (field) => {
    expect(providerTemplateSchema.parse({
      capabilities: ["text"],
      display_name: "OpenAI-compatible Text",
      invocation_scopes: ["agent-interactive", "direct"],
      editable_fields: [field],
      profile_defaults: profileDefaults,
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    })).toBeDefined();
  });
});
