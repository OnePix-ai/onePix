import { describe, expect, it } from "vitest";

import { providerTemplateById } from "@onepix/provider-adapters";

import {
  initialProviderFieldValues,
  providerCreateCommand,
  providerFieldsValid,
  providerUpdateCommand,
} from "../src/renderer/src/features/settings/provider-form-state.js";

describe("provider form endpoint policies", () => {
  it("submits WaveSpeed endpoint and limits while keeping its two model identities fixed", () => {
    const template = providerTemplateById("wavespeed");
    const values = {
      ...initialProviderFieldValues(template),
      origin: "https://configured-api.example.test",
      concurrency: "4",
      total_timeout_ms: "300000",
    };
    expect(providerFieldsValid(template, values)).toBe(true);
    const editable = {
      alias: "WaveSpeed pending",
      endpoint: { origin: "https://configured-api.example.test" },
      limits: { concurrency: 4, total_timeout_ms: 300_000 },
    };
    expect(providerCreateCommand(template, "WaveSpeed pending", values)).toEqual({
      ...editable, template_id: "wavespeed",
    });
    expect(providerUpdateCommand(template, "WaveSpeed pending", values, "provider_profile_01j00000000000000000000000"))
      .toEqual({ ...editable, profile_id: "provider_profile_01j00000000000000000000000" });
    expect(providerFieldsValid(template, { ...values, origin: "http://configured-api.example.test" })).toBe(false);
    expect(providerFieldsValid(template, { ...values, concurrency: "65" })).toBe(false);
  });

  it("keeps model IDs out of the provider field commands", () => {
    const template = providerTemplateById("openai");
    const values = {
      ...initialProviderFieldValues(template),
      model_id: "gpt-4.1-mini",
    };

    const create = providerCreateCommand(template, "OpenAI", values);
    expect(create).toMatchObject({ alias: "OpenAI", template_id: "openai" });
    expect(create).not.toHaveProperty("model_ids");
    const update = providerUpdateCommand(
      template,
      "OpenAI",
      values,
      "provider_profile_01j00000000000000000000000",
    );
    expect(update).toMatchObject({
      alias: "OpenAI",
      profile_id: "provider_profile_01j00000000000000000000000",
    });
    expect(update).not.toHaveProperty("model_ids");
  });

  it("validates Bailian workspace hosts on the editable provider form and retains the old regional endpoint", () => {
    const template = providerTemplateById("dashscope-media");
    const initial = initialProviderFieldValues(template);
    for (const origin of ["https://dashscope.aliyuncs.com", "https://llm-test.eu-central-1.maas.aliyuncs.com"]) {
      expect(providerFieldsValid(template, {...initial, origin})).toBe(true);
    }
    for (const origin of ["https://trial.cn-beijing.maas.aliyuncs.com", "https://token-plan.cn-beijing.maas.aliyuncs.com", "https://llm-test.eu-central-1.maas.aliyuncs.com.other.test"]) {
      expect(providerFieldsValid(template, {...initial, origin})).toBe(false);
    }
  });

  it("accepts only official Azure resource origins", () => {
    const template = providerTemplateById("azure-openai");
    const initial = initialProviderFieldValues(template);
    expect(template.editable_fields).toContainEqual({
      endpoint_policy: "single-label-https-suffix",
      hostname_suffixes: ["openai.azure.com", "services.ai.azure.com"],
      kind: "origin",
      name: "origin",
      placeholder: "https://resource.openai.azure.com",
    });
    for (const origin of [
      "https://northwind.openai.azure.com",
      "https://northwind.services.ai.azure.com",
    ]) {
      expect(providerFieldsValid(template, {
        ...initial,
        model_id: "production-chat-deployment",
        origin,
      })).toBe(true);
    }
    for (const origin of [
      "https://evil.invalid",
      "https://northwind.openai.azure.com.evil.invalid",
      "https://nested.northwind.openai.azure.com",
      "https://northwind.openai.azure.com/path",
      "https://user@northwind.openai.azure.com",
    ]) {
      expect(providerFieldsValid(template, {
        ...initial,
        model_id: "production-chat-deployment",
        origin,
      })).toBe(false);
    }
  });

  it("keeps provider-owned placeholders invalid until all required values are replaced", () => {
    const openai = providerTemplateById("openai");
    const openaiInitial = initialProviderFieldValues(openai);
    expect(providerFieldsValid(openai, openaiInitial)).toBe(false);
    expect(providerFieldsValid(openai, {
      ...openaiInitial,
      model_id: "gpt-4.1-mini",
    })).toBe(true);

    const cloudflare = providerTemplateById("cloudflare-workers-ai");
    const cloudflareInitial = initialProviderFieldValues(cloudflare);
    expect(providerFieldsValid(cloudflare, cloudflareInitial)).toBe(false);
    expect(providerFieldsValid(cloudflare, {
      ...cloudflareInitial,
      account_id: "023e105f4ecef8ad9ca31a8372d0c353",
      model_id: "@cf/meta/llama-3.1-8b-instruct",
    })).toBe(true);

    const azure = providerTemplateById("azure-openai");
    const azureInitial = initialProviderFieldValues(azure);
    expect(providerFieldsValid(azure, azureInitial)).toBe(false);
    expect(providerFieldsValid(azure, {
      ...azureInitial,
      model_id: "production-chat-deployment",
      origin: "https://northwind.openai.azure.com",
    })).toBe(true);
  });

  it("accepts canonical HTTPS or exact loopback only for dual-policy origins", () => {
    for (const templateId of ["litellm-proxy", "oneapi"] as const) {
      const template = providerTemplateById(templateId);
      const initial = initialProviderFieldValues(template);
      for (const origin of [
        "https://llm.example.test",
        "http://127.0.0.1:4312",
      ]) {
        expect(providerFieldsValid(template, {
          ...initial,
          model_id: "fixture-model",
          origin,
        })).toBe(true);
      }
      for (const origin of [
        "http://localhost:4312",
        "http://127.0.0.1:4312/path",
        "https://user:pass@llm.example.test",
        "https://llm.example.test/path",
      ]) {
        expect(providerFieldsValid(template, {
          ...initial,
          model_id: "fixture-model",
          origin,
        })).toBe(false);
      }
    }
  });

  it("keeps loopback-only templates closed to exact loopback", () => {
    const template = providerTemplateById("ollama");
    const initial = initialProviderFieldValues(template);
    expect(providerFieldsValid(template, {
      ...initial,
      model_id: "fixture-model",
      origin: "http://127.0.0.1:11434",
    })).toBe(true);
    expect(providerFieldsValid(template, {
      ...initial,
      model_id: "fixture-model",
      origin: "https://ollama.example.test",
    })).toBe(false);
  });
});
