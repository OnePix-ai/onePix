import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { SafeProviderProfileV4 } from "@onepix/model-ports";
import {
  credentialPlacementSchema,
  providerBasePathSchema,
  providerCredentialKindSchema,
  safeProviderProfileV4Schema,
} from "@onepix/model-ports";

import {
  assertProfileMatchesTemplate,
  createProfileFromTemplate,
  listLlmProtocolBindings,
  listProviderTemplates,
  llmProviderCodecIds,
  llmBindingKey,
  llmProtocolBindingForProfile,
  llmProtocolBindingSchema,
  type LlmCredentialPlacement,
  providerTemplateById,
} from "../src/index.js";

// @ts-expect-error Binding placement is deliberately narrower than transport placements.
const BODY_PLACEMENT_IS_NOT_AN_LLM_PLACEMENT: LlmCredentialPlacement = { field: "apiKey", kind: "json-string" };
void BODY_PLACEMENT_IS_NOT_AN_LLM_PLACEMENT;

const PROVIDER_IDS = [
  "aihubmix",
  "aimlapi",
  "alibaba-qwen",
  "azure-openai",
  "cloudflare-workers-ai",
  "deepseek",
  "evolink",
  "google-gemini",
  "groq",
  "litellm-proxy",
  "minimax",
  "modelscope",
  "moonshot",
  "ollama",
  "oneapi",
  "openai",
  "pollinations",
  "volcengine-ark",
  "xai",
  "xiaomi-mimo",
] as const;

const canonicalPathSchema = z.string().refine((value) => {
  if (value === "/") return true;
  return value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("//") &&
    !value.endsWith("/") &&
    !/[%\\?#\p{White_Space}\p{Cc}\p{Cf}]/u.test(value) &&
    /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/u.test(value) &&
    !value.split("/").some((segment) => segment === "." || segment === "..");
});
const evidenceBindingSchema = z.object({
  auth: z.enum(["bearer", "api-key", "none", "optional-bearer"]),
  base_path: providerBasePathSchema,
  chat_path: canonicalPathSchema,
  codec: z.enum(["openai-chat", "azure-openai-v1", "cloudflare-openai"]),
  credential_placement: credentialPlacementSchema.nullable(),
  endpoint_policy: z.enum([
    "fixed-https",
    "resource-https",
    "https-or-loopback",
    "loopback",
  ]),
  models_path: canonicalPathSchema.nullable(),
  stream: z.literal(false),
}).strict();
const sourceUrlsSchema = z.array(z.string().url().refine((value) =>
  value.startsWith("https://")
)).min(1).max(4);
const evidenceProviderSchema = z.object({
  binding: evidenceBindingSchema,
  provider_id: z.enum(PROVIDER_IDS),
  reviewed_at: z.literal("2026-08-15"),
  sources: z.object({
    auth: sourceUrlsSchema,
    base_path: sourceUrlsSchema,
    chat_path: sourceUrlsSchema,
    codec: sourceUrlsSchema,
    models_path: sourceUrlsSchema,
    origin: sourceUrlsSchema,
  }).strict(),
  template: z.object({
    allowed_origins: z.array(z.string().url()).min(1).max(3).optional(),
    credential_kind: providerCredentialKindSchema,
    default_origin: z.string().url(),
    endpoint_kind: z.enum(["https", "local-http"]),
  }).strict(),
  template_id: z.enum(PROVIDER_IDS),
  template_version: z.literal(1),
}).strict();
const evidenceManifestSchema = z.object({
  providers: z.array(evidenceProviderSchema).length(PROVIDER_IDS.length),
  schema_version: z.literal(1),
}).strict();

const evidenceText = await readFile(
  new URL("./fixtures/llm-binding-evidence-v1.json", import.meta.url),
  "utf8",
);
const evidenceManifest = evidenceManifestSchema.parse(JSON.parse(evidenceText));

it("publishes one frozen finite codec identity authority", () => {
  expect(llmProviderCodecIds).toEqual([
    "openai-chat",
    "azure-openai-v1",
    "cloudflare-openai",
  ]);
  expect(Object.isFrozen(llmProviderCodecIds)).toBe(true);
});

function bindingFacts(binding: ReturnType<typeof listLlmProtocolBindings>[number]) {
  const {
    provider_id: _providerId,
    template_id: _templateId,
    template_version: _templateVersion,
    redirect_policy: _redirectPolicy,
    ...facts
  } = binding;
  return facts;
}

function profileFor(templateId: string): SafeProviderProfileV4 {
  return createProfileFromTemplate({
    alias: `Test ${templateId}`,
    profile_id: "provider_profile_01j00000000000000000000000",
    template_id: templateId,
  });
}

describe("reviewed LLM protocol binding catalog", () => {
  it("contains the exact approved twenty-item order with no duplicate identity", () => {
    const bindings = listLlmProtocolBindings();
    expect(bindings.map(({ provider_id }) => provider_id)).toEqual(PROVIDER_IDS);
    expect(bindings.map(({ template_id }) => template_id)).toEqual(PROVIDER_IDS);
    expect(new Set(bindings.map(({ provider_id }) => provider_id)).size).toBe(20);
    expect(new Set(bindings.map(({ template_id, template_version }) =>
      llmBindingKey(template_id, template_version)
    )).size).toBe(20);
  });

  it("matches every date-and-URL-backed manifest fact exactly", () => {
    expect(evidenceManifest.providers.map(({ provider_id }) => provider_id)).toEqual(PROVIDER_IDS);
    expect(evidenceManifest.providers.map((evidence) => ({
      binding: bindingFacts(llmProtocolBindingForProfile(
        profileFor(evidence.template_id),
      )),
      provider_id: evidence.provider_id,
      template_id: evidence.template_id,
      template_version: evidence.template_version,
    }))).toEqual(evidenceManifest.providers.map((evidence) => ({
      binding: evidence.binding,
      provider_id: evidence.provider_id,
      template_id: evidence.template_id,
      template_version: evidence.template_version,
    })));
    for (const evidence of evidenceManifest.providers) {
      expect(Object.values(evidence.sources).flat().every((url) =>
        url.startsWith("https://")
      )).toBe(true);
    }
  });

  it("pins Pollinations chat to the officially required Bearer credential", () => {
    expect(llmProtocolBindingForProfile(profileFor("pollinations"))).toMatchObject({
      auth: "bearer",
      credential_placement: { kind: "bearer" },
    });
  });

  it("keeps bindings closed, canonical, deeply frozen, and stable", () => {
    const first = listLlmProtocolBindings();
    expect(listLlmProtocolBindings()).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    for (const binding of first) {
      const expectedKeys = [
        "auth",
        "base_path",
        "chat_path",
        "codec",
        "credential_placement",
        "endpoint_policy",
        "models_path",
        "provider_id",
        ...(binding.redirect_policy === undefined ? [] : ["redirect_policy"]),
        "stream",
        "template_id",
        "template_version",
      ];
      expect(Object.keys(binding).sort()).toEqual(expectedKeys.sort());
      expect(Object.isFrozen(binding)).toBe(true);
      if (binding.credential_placement !== null) {
        expect(Object.isFrozen(binding.credential_placement)).toBe(true);
      }
      expect(providerBasePathSchema.parse(binding.base_path)).toBe(binding.base_path);
      expect(canonicalPathSchema.parse(binding.chat_path)).toBe(binding.chat_path);
      if (binding.models_path !== null) {
        expect(canonicalPathSchema.parse(binding.models_path)).toBe(binding.models_path);
      }
      expect(binding.stream).toBe(false);
    }
  });

  it("clones and freezes caller inputs instead of retaining caller identity", () => {
    const placement = { kind: "bearer" };
    const candidate = {
      ...evidenceManifest.providers[0]!.binding,
      credential_placement: placement,
      provider_id: "aihubmix",
      template_id: "aihubmix",
      template_version: 1,
    };
    const parsed = llmProtocolBindingSchema.parse(candidate);
    expect(parsed).not.toBe(candidate);
    expect(parsed.credential_placement).not.toBe(placement);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.credential_placement)).toBe(true);
    placement.kind = "mutated";
    expect(parsed.credential_placement).toEqual({ kind: "bearer" });
  });

  it("accepts only an absent or exact reject redirect policy without reading accessors", () => {
    const ordinary = { ...listLlmProtocolBindings()[0] };
    let getterReads = 0;
    const accessor = { ...ordinary };
    Object.defineProperty(accessor, "redirect_policy", {
      enumerable: true,
      get() {
        getterReads += 1;
        return "reject";
      },
    });
    const nonEnumerable = { ...ordinary };
    Object.defineProperty(nonEnumerable, "redirect_policy", {
      enumerable: false,
      value: "reject",
    });
    for (const candidate of [
      { ...ordinary, redirect_policy: undefined },
      { ...ordinary, redirect_policy: "same-origin-read" },
      accessor,
      nonEnumerable,
      { ...ordinary, [Symbol("redirect_policy")]: "reject" },
    ]) {
      expect(llmProtocolBindingSchema.safeParse(candidate).success).toBe(false);
    }
    expect(getterReads).toBe(0);
    expect(llmProtocolBindingSchema.parse({
      ...ordinary,
      redirect_policy: "reject",
    }).redirect_policy).toBe("reject");
  });

  it("contains hostile reflection failures and never executes accessors", () => {
    const ordinary = {
      ...evidenceManifest.providers[0]!.binding,
      provider_id: "aihubmix",
      template_id: "aihubmix",
      template_version: 1,
    };
    let calls = 0;
    const accessor = { ...ordinary };
    Object.defineProperty(accessor, "auth", {
      enumerable: true,
      get() {
        calls += 1;
        return "bearer";
      },
    });
    const nestedAccessor = {
      ...ordinary,
      credential_placement: { kind: "bearer" },
    };
    Object.defineProperty(nestedAccessor.credential_placement, "kind", {
      enumerable: true,
      get() {
        calls += 1;
        return "bearer";
      },
    });
    const symbol = { ...ordinary, [Symbol("extra")]: true };
    const nonEnumerable = { ...ordinary };
    Object.defineProperty(nonEnumerable, "hidden", { value: true });
    const cycle = { ...ordinary } as typeof ordinary & { self?: unknown };
    cycle.self = cycle;
    const hostile = [
      accessor,
      nestedAccessor,
      symbol,
      nonEnumerable,
      cycle,
      new Proxy(ordinary, { getPrototypeOf: () => { throw new Error("trap"); } }),
      new Proxy(ordinary, { ownKeys: () => { throw new Error("trap"); } }),
      new Proxy(ordinary, {
        getOwnPropertyDescriptor: () => { throw new Error("trap"); },
      }),
    ];
    for (const candidate of hostile) {
      expect(() => llmProtocolBindingSchema.safeParse(candidate)).not.toThrow();
      expect(llmProtocolBindingSchema.safeParse(candidate).success).toBe(false);
    }
    expect(calls).toBe(0);
  });

  it("rejects extra fields, non-canonical paths, and auth-placement mismatches", () => {
    const base = {
      ...evidenceManifest.providers[0]!.binding,
      provider_id: "aihubmix",
      template_id: "aihubmix",
      template_version: 1,
    };
    expect(llmProtocolBindingSchema.safeParse({ ...base, route: "/admin" }).success).toBe(false);
    for (const path of [
      "chat/completions",
      "//chat/completions",
      "/chat//completions",
      "/chat/../admin",
      "/chat/%2e%2e/admin",
      "/chat%2fadmin",
      "/chat\\admin",
      "/chat?key=value",
      "/chat#fragment",
    ]) {
      expect(llmProtocolBindingSchema.safeParse({ ...base, chat_path: path }).success).toBe(false);
    }
    expect(llmProtocolBindingSchema.safeParse({
      ...base,
      auth: "api-key",
      credential_placement: { kind: "bearer" },
    }).success).toBe(false);
    expect(llmProtocolBindingSchema.safeParse({
      ...base,
      auth: "none",
      credential_placement: { kind: "bearer" },
    }).success).toBe(false);
    expect(llmProtocolBindingSchema.safeParse({
      ...base,
      auth: "api-key",
      credential_placement: { field: "apiKey", kind: "json-string" },
    }).success).toBe(false);
  });

  it("looks up only the exact template ID and version", () => {
    expect(llmBindingKey("openai", 1)).toBe("openai@1");
    expect(llmProtocolBindingForProfile(profileFor("openai")).provider_id).toBe("openai");
    expect(() => llmProtocolBindingForProfile({
      ...profileFor("openai"),
      template_version: 2,
    })).toThrow(TypeError);
    expect(() => llmProtocolBindingForProfile({
      ...profileFor("openai"),
      template_id: "openai-compatible",
    })).toThrow(TypeError);
    expect(() => llmBindingKey("openai@1", 1)).toThrow(TypeError);
  });
});

describe("named LLM provider templates", () => {
  it("projects all twenty bindings through template authority", () => {
    const bindingTemplates = listLlmProtocolBindings().map((binding) =>
      providerTemplateById(binding.template_id)
    );
    expect(bindingTemplates.map(({ provider_id }) => provider_id)).toEqual(PROVIDER_IDS);
    for (const [index, template] of bindingTemplates.entries()) {
      const binding = listLlmProtocolBindings()[index]!;
      const evidence = evidenceManifest.providers[index]!;
      expect(template.capabilities).toEqual(["text", "vision"]);
      expect(template.profile_defaults.adapter).toEqual({ id: "llm-text", version: "1.0.0" });
      expect(template.profile_defaults.credential_kind).toBe(evidence.template.credential_kind);
      expect(template.profile_defaults.endpoint).toMatchObject({
        kind: evidence.template.endpoint_kind,
        origin: evidence.template.default_origin,
        proxy: null,
      });
      const bailian = template.template_id === "alibaba-qwen";
      if (bailian) {
        expect(template.editable_fields).toContainEqual({kind: "origin", name: "origin", endpoint_policy: "bailian-chat"});
      } else if (evidence.template.allowed_origins !== undefined) {
        expect(template.editable_fields).toContainEqual({
          kind: "origin",
          name: "origin",
          options: evidence.template.allowed_origins,
        });
      }
      expect(template.editable_fields).toContainEqual({
        default: binding.base_path,
        kind: "enum",
        name: "base_path",
        options: bailian ? [binding.base_path, "/api/v1"] : [binding.base_path],
      });
      expect(template.editable_fields).toContainEqual({
        kind: "model-id",
        name: "model_id",
        ...(bailian ? {} : { placeholder: "replace-with-provider-model-id" }),
      });
      const profile = profileFor(template.template_id);
      expect(safeProviderProfileV4Schema.parse(profile)).toEqual(profile);
      expect(profile.config.base_path).toBe(binding.base_path);
      expect(assertProfileMatchesTemplate(profile)).toEqual(profile);
      expect(Object.isFrozen(profile)).toBe(true);
      expect(Object.isFrozen(profile.config)).toBe(true);
      if (bailian) expect(profile.models.map(row => row.model_id)).toContain("qwen4-max");
      else expect(profile.models).toHaveLength(1);
      expect(profile.models[0]?.provider_id).toBe(template.provider_id);
      expect(profile.models[0]?.verified).toBe(true);
      const enable = () => assertProfileMatchesTemplate({
        ...profile,
        ...(profile.credential_kind === "none"
          ? {}
          : { credential_ref: "credential_01j00000000000000000000000" }),
        enabled: true,
      });
      if (bailian) expect(enable).not.toThrow();
      else expect(enable).toThrow(TypeError);
    }
  });

  it("keeps operation routes, headers, secrets, and arbitrary JSON out of editable fields", () => {
    for (const binding of listLlmProtocolBindings()) {
      const template = providerTemplateById(binding.template_id);
      const names = template.editable_fields.map(({ name }) => name);
      expect(names).not.toEqual(expect.arrayContaining([
        "auth",
        "authorization",
        "chat_path",
        "headers",
        "models_path",
        "query",
        "request_json",
        "secret",
      ]));
      expect(() => assertProfileMatchesTemplate({
        ...profileFor(binding.template_id),
        config: {
          ...profileFor(binding.template_id).config,
          base_path: "/admin",
        },
      })).toThrow(TypeError);
      const profile = profileFor(binding.template_id);
      const { base_path: _basePath, ...withoutBasePath } = profile.config;
      expect(() => assertProfileMatchesTemplate({
        ...profile,
        config: withoutBasePath,
      })).toThrow(TypeError);
    }
  });

  it("uses closed Cloudflare identifiers instead of an editable raw route", () => {
    const template = providerTemplateById("cloudflare-workers-ai");
    expect(template.editable_fields).toEqual([
      { kind: "integer", maximum: 64, minimum: 1, name: "concurrency" },
      { kind: "integer", maximum: 1_800_000, minimum: 30_000, name: "total_timeout_ms" },
      { default: "/client/v4/accounts", kind: "enum", name: "base_path", options: ["/client/v4/accounts"] },
      { default: "replace-with-account-id", kind: "single-line", maximum: 64, minimum: 1, name: "account_id", placeholder: "replace-with-account-id" },
      { kind: "model-id", name: "model_id", placeholder: "replace-with-provider-model-id" },
    ]);
    const profile = profileFor("cloudflare-workers-ai");
    expect(() => assertProfileMatchesTemplate({
      ...profile,
      config: { ...profile.config, account_id: "../admin" },
    })).toThrow(TypeError);
  });

  it("supports only canonical HTTPS or exact loopback for optional-auth self-hosted templates", () => {
    for (const templateId of ["litellm-proxy", "oneapi"] as const) {
      const template = providerTemplateById(templateId);
      expect(template.profile_defaults).toMatchObject({
        credential_kind: "bearer",
        credential_required: false,
      });
      expect(template.editable_fields).toContainEqual({
        endpoint_policy: "https-or-loopback",
        kind: "origin",
        name: "origin",
      });

      const initial = profileFor(templateId);
      for (const endpoint of [
        { kind: "local-http" as const, origin: "http://127.0.0.1:4312", proxy: null },
        { kind: "https" as const, origin: "https://llm.example.test", proxy: null },
      ]) {
        const secretless = {
          ...initial,
          credential_required: false as const,
          enabled: true,
          endpoint,
          models: initial.models.map((model) => ({
            ...model,
            model_id: "fixture-model",
          })),
        };
        expect(safeProviderProfileV4Schema.safeParse(secretless).success).toBe(true);
        expect(assertProfileMatchesTemplate(secretless)).toEqual(secretless);
        expect(assertProfileMatchesTemplate({
          ...secretless,
          credential_ref: "credential_01j00000000000000000000000",
        })).toMatchObject({ credential_ref: "credential_01j00000000000000000000000" });
      }
    }

    const required = { ...profileFor("openai"), enabled: true };
    expect(safeProviderProfileV4Schema.safeParse(required).success).toBe(false);
  });

  it("exposes catalog refresh on the separate custom OpenAI-compatible template", () => {
    const custom = providerTemplateById("openai-compatible");
    expect(custom).toMatchObject({
      capabilities: ["text", "vision"],
      display_name: "OpenAI-compatible Text",
      editable_fields: [
        { kind: "integer", maximum: 64, minimum: 1, name: "concurrency" },
        { kind: "integer", maximum: 1_800_000, minimum: 30_000, name: "total_timeout_ms" },
        { kind: "origin", name: "origin" },
        { default: "/v1", kind: "enum", name: "base_path", options: ["/v1"] },
        { kind: "model-id", name: "model_id" },
      ],
      model_catalog: { max_models: 10_000, mode: "refreshable" },
      profile_defaults: {
        adapter: { id: "openai-compatible", version: "1.0.0" },
        credential_kind: "bearer",
        endpoint: { kind: "https", origin: "https://api.openai.com", proxy: null },
      },
      provider_id: "openai-compatible",
      template_id: "openai-compatible",
      template_version: 1,
    });
    expect(listLlmProtocolBindings().some(({ template_id }) =>
      template_id === custom.template_id
    )).toBe(false);
    expect(listProviderTemplates().filter(({ template_id }) =>
      template_id === "openai-compatible"
    )).toHaveLength(1);
  });
});
