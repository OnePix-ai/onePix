import { describe, expect, it } from "vitest";

import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import {
  createProfileFromTemplate,
  directTtsProtocolBindingForProfile,
  directTtsProtocolBindingSchema,
  listProviderTemplates,
  listTtsProviderBindings,
  ttsBindingKey,
} from "../src/index.js";

const TTS_PROVIDER_IDS = [
  "aliyun-token-plan",
  "azure-ai-speech",
  "chatterbox-local",
  "dashscope",
  "edge-speech",
  "elevenlabs",
  "google-gemini-tts",
  "minimax-tts",
  "siliconflow-speech",
  "xiaomi-mimo-tts",
] as const;
const TTS_TEMPLATE_IDS = [
  "aliyun-token-plan-personal",
  ...TTS_PROVIDER_IDS.slice(1).map(id => id === "dashscope" ? "dashscope-media" : id),
] as const;

const DIRECT_FACTS = Object.freeze({
  "aliyun-token-plan": {
    auth: "bearer",
    base_path: "/api/v1",
    credential_placement: { kind: "bearer" },
    endpoint_policy: "fixed-https",
    formats: ["mp3"],
    request_codec: "dashscope-token-plan-binary",
    response_codec: "binary",
    synthesize_path: "/services/audio/tts/SpeechSynthesizer",
    voice_catalog: "builtin",
  },
  "azure-ai-speech": {
    auth: "api-key",
    base_path: "",
    credential_placement: {
      kind: "header-api-key",
      name: "ocp-apim-subscription-key",
    },
    endpoint_policy: "resource-https",
    formats: ["mp3", "wav"],
    request_codec: "ssml",
    response_codec: "binary",
    synthesize_path: "/cognitiveservices/v1",
    voice_catalog: "remote",
  },
  "chatterbox-local": {
    auth: "none",
    base_path: "/v1",
    credential_placement: null,
    endpoint_policy: "loopback",
    formats: ["mp3", "wav"],
    request_codec: "openai-speech",
    response_codec: "binary",
    synthesize_path: "/audio/speech",
    voice_catalog: "validated-id",
  },
  dashscope: {
    auth: "bearer",
    base_path: "/api/v1",
    credential_placement: { kind: "bearer" },
    endpoint_policy: "fixed-https",
    formats: ["mp3"],
    request_codec: "dashscope-tts",
    response_codec: "json-audio-url",
    synthesize_path: "/services/audio/tts/SpeechSynthesizer",
    voice_catalog: "builtin",
  },
  elevenlabs: {
    auth: "api-key",
    base_path: "/v1",
    credential_placement: {
      kind: "header-api-key",
      name: "xi-api-key",
    },
    endpoint_policy: "fixed-https",
    formats: ["mp3", "wav"],
    request_codec: "elevenlabs",
    response_codec: "binary",
    synthesize_path: "/text-to-speech",
    voice_catalog: "remote",
  },
  "google-gemini-tts": {
    auth: "api-key",
    base_path: "/v1beta",
    credential_placement: {
      kind: "header-api-key",
      name: "x-goog-api-key",
    },
    endpoint_policy: "fixed-https",
    formats: ["mp3", "wav"],
    request_codec: "gemini-tts",
    response_codec: "json-base64",
    synthesize_path: "/interactions",
    voice_catalog: "builtin",
  },
  "minimax-tts": {
    auth: "bearer",
    base_path: "/v1",
    credential_placement: { kind: "bearer" },
    endpoint_policy: "fixed-https",
    formats: ["mp3", "wav"],
    request_codec: "minimax-t2a",
    response_codec: "json-hex",
    synthesize_path: "/t2a_v2",
    voice_catalog: "remote",
  },
  "siliconflow-speech": {
    auth: "bearer",
    base_path: "/v1",
    credential_placement: { kind: "bearer" },
    endpoint_policy: "fixed-https",
    formats: ["mp3", "wav"],
    request_codec: "openai-speech",
    response_codec: "binary",
    synthesize_path: "/audio/speech",
    voice_catalog: "validated-id",
  },
  "xiaomi-mimo-tts": {
    auth: "api-key",
    base_path: "/v1",
    credential_placement: {
      kind: "header-api-key",
      name: "api-key",
    },
    endpoint_policy: "fixed-https",
    formats: ["mp3", "wav"],
    request_codec: "mimo-audio-chat",
    response_codec: "audio-chat-json",
    synthesize_path: "/chat/completions",
    voice_catalog: "builtin",
  },
} as const);

function profileFor(templateId: string): SafeProviderProfileV4 {
  return createProfileFromTemplate({
    alias: `Test ${templateId}`,
    profile_id: "provider_profile_01j00000000000000000000000",
    template_id: templateId,
  });
}

describe("reviewed TTS provider binding catalog", () => {
  it("contains Edge plus the reviewed direct TTS providers", () => {
    const bindings = listTtsProviderBindings();
    expect(bindings.map(({ provider_id }) => provider_id)).toEqual(TTS_PROVIDER_IDS);
    expect(bindings.map(({ template_id }) => template_id)).toEqual(TTS_TEMPLATE_IDS);
    expect(new Set(bindings.map(({ template_id, template_version }) =>
      ttsBindingKey(template_id, template_version)
    )).size).toBe(TTS_PROVIDER_IDS.length);
  });

  it("pins every direct provider protocol fact", () => {
    const actual = Object.fromEntries(listTtsProviderBindings()
      .filter((binding) => binding.kind === "direct-http")
      .map((binding) => {
        const {
          kind: _kind,
          provider_id,
          redirect_policy,
          stream,
          template_id: _templateId,
          template_version: _templateVersion,
          ...facts
        } = binding;
        expect(redirect_policy).toBe("reject");
        expect(stream).toBe(false);
        return [provider_id, facts];
      }));
    expect(actual).toEqual(DIRECT_FACTS);
  });

  it("retains the existing Edge transport as a distinct closed binding", () => {
    expect(listTtsProviderBindings().find(({ provider_id }) =>
      provider_id === "edge-speech"
    )).toEqual({
      formats: ["mp3", "wav"],
      kind: "edge-existing",
      provider_id: "edge-speech",
      template_id: "edge-speech",
      template_version: 1,
      voice_catalog: "builtin",
    });
    expect(() => directTtsProtocolBindingForProfile(profileFor("edge-speech")))
      .toThrowError(new TypeError("Unknown direct TTS binding identity"));
  });

  it("publishes one exact safe template for every binding", () => {
    const templates = listProviderTemplates();
    for (const binding of listTtsProviderBindings()) {
      const template = templates.find(({ template_id }) =>
        template_id === binding.template_id
      );
      expect(template).toBeDefined();
      expect(template).toMatchObject({
        provider_id: binding.provider_id,
        template_id: binding.template_id,
        template_version: binding.template_version,
      });
      expect(template?.capabilities).toContain("speech");
      const speechModels = template?.profile_defaults.models.filter((model) =>
        model.capabilities.includes("speech")
      );
      if (template?.model_catalog?.descriptor_source === "provider") {
        expect(template.profile_defaults.models).toEqual([
          expect.objectContaining({ verified: false }),
        ]);
        continue;
      }
      expect(speechModels).toHaveLength(binding.provider_id === "dashscope" ? 9 : 1);
      expect(speechModels?.[0]).toMatchObject({
        capabilities: ["speech"],
        input_modalities: ["text"],
        output_modalities: ["audio"],
        provider_id: binding.provider_id,
        verified: true,
      });
    }
  });

  it("pins Azure resources, MiniMax regions, and exact Chatterbox loopback authority", () => {
    const templates = new Map(listProviderTemplates().map((template) => [
      template.template_id,
      template,
    ]));
    expect(templates.get("azure-ai-speech")).toMatchObject({
      editable_fields: expect.arrayContaining([{
        endpoint_policy: "single-label-https-suffix",
        hostname_suffixes: ["tts.speech.microsoft.com"],
        kind: "origin",
        name: "origin",
        placeholder: "https://replace-me.tts.speech.microsoft.com",
      }]),
      profile_defaults: {
        credential_kind: "api-key",
        endpoint: {
          kind: "https",
          origin: "https://replace-me.tts.speech.microsoft.com",
          proxy: null,
        },
      },
    });
    expect(templates.get("minimax-tts")?.editable_fields).toContainEqual({
      kind: "origin",
      name: "origin",
      options: [
        "https://api-bj.minimaxi.com",
        "https://api-uw.minimax.io",
        "https://api.minimax.io",
        "https://api.minimaxi.com",
      ],
    });
    expect(templates.get("minimax-tts")?.profile_defaults.endpoint).toEqual({
      kind: "https",
      origin: "https://api.minimax.io",
      proxy: null,
    });
    expect(templates.get("chatterbox-local")?.profile_defaults).toMatchObject({
      credential_kind: "none",
      endpoint: {
        kind: "local-http",
        origin: "http://127.0.0.1:5001",
        proxy: null,
      },
    });
  });

  it("resolves direct bindings only by exact template identity", () => {
    for (const providerId of TTS_PROVIDER_IDS.filter((id) => id !== "edge-speech")) {
      const templateId = providerId === "aliyun-token-plan"
        ? "aliyun-token-plan-personal"
        : providerId === "dashscope" ? "dashscope-media" : providerId;
      expect(directTtsProtocolBindingForProfile(profileFor(templateId)).provider_id)
        .toBe(providerId);
    }
    const profile = profileFor("elevenlabs");
    expect(() => directTtsProtocolBindingForProfile({
      ...profile,
      template_version: 2,
    })).toThrowError(new TypeError("Unknown direct TTS binding identity"));
  });

  it("clones, closes, and deeply freezes parsed direct bindings", () => {
    const placement = { kind: "bearer" };
    const formats = ["mp3", "wav"];
    const parsed = directTtsProtocolBindingSchema.parse({
      ...listTtsProviderBindings().find(({ provider_id }) =>
        provider_id === "siliconflow-speech"
      ),
      credential_placement: placement,
      formats,
    });
    expect(parsed.credential_placement).not.toBe(placement);
    expect(parsed.formats).not.toBe(formats);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.credential_placement)).toBe(true);
    expect(Object.isFrozen(parsed.formats)).toBe(true);
    expect(directTtsProtocolBindingSchema.safeParse({ ...parsed, extra: true }).success)
      .toBe(false);
  });

  it("rejects the Token Plan binary codec on any other provider identity", () => {
    const tokenPlan = listTtsProviderBindings().find(({ provider_id }) =>
      provider_id === "aliyun-token-plan"
    );
    expect(tokenPlan?.kind).toBe("direct-http");
    expect(directTtsProtocolBindingSchema.safeParse({
      ...tokenPlan,
      provider_id: "forged-provider",
      template_id: "forged-provider",
    }).success).toBe(false);
  });

  it("contains hostile reflection failures without executing accessors", () => {
    const ordinary = listTtsProviderBindings().find(({ provider_id }) =>
      provider_id === "siliconflow-speech"
    );
    expect(ordinary?.kind).toBe("direct-http");
    let getterReads = 0;
    const accessor = { ...ordinary };
    Object.defineProperty(accessor, "auth", {
      enumerable: true,
      get() {
        getterReads += 1;
        return "bearer";
      },
    });
    const candidates = [
      accessor,
      { ...ordinary, [Symbol("extra")]: true },
      new Proxy({ ...ordinary }, { ownKeys: () => { throw new Error("trap"); } }),
    ];
    for (const candidate of candidates) {
      expect(() => directTtsProtocolBindingSchema.safeParse(candidate)).not.toThrow();
      expect(directTtsProtocolBindingSchema.safeParse(candidate).success).toBe(false);
    }
    expect(getterReads).toBe(0);
  });
});
