import { describe, expect, it } from "vitest";
import { utilityCommandSchema } from "@onepix/contracts";

import {
  createProviderConfigSnapshot,
  createProfileFromTemplate,
  listTokenPlanModelBindings,
  providerTemplateById,
  TOKEN_PLAN_ORIGIN,
} from "@onepix/provider-adapters";

describe("Alibaba Token Plan Personal cross-category profile", () => {
  it("creates one fixed Agent and Direct profile spanning every reviewed category", () => {
    const template = providerTemplateById("aliyun-token-plan-personal");
    const profile = createProfileFromTemplate({
      alias: "Personal Token Plan",
      profile_id: "provider_profile_01j00000000000000000000000",
      template_id: template.template_id,
    });
    const realtime = profile.models.find(({ model_id }) =>
      model_id === "qwen-audio-3.0-realtime-plus"
    );

    expect(template.invocation_scopes).toEqual(["agent-interactive", "direct"]);
    expect(template.editable_fields).toEqual([]);
    expect(profile.endpoint.origin).toBe(TOKEN_PLAN_ORIGIN);
    expect(profile.enabled).toBe(false);
    expect(profile.models).toHaveLength(17);
    expect(new Set(profile.models.flatMap(({ capabilities }) => capabilities)))
      .toEqual(new Set([
        "image",
        "realtime-speech",
        "speech",
        "text",
        "transcription",
        "video",
        "vision",
      ]));
    expect(realtime).toMatchObject({
      capabilities: ["realtime-speech"],
      verified: true,
    });
  });

  it("binds Harness only to compatible text models and keeps Direct available", () => {
    const bindings = listTokenPlanModelBindings();
    expect(Object.fromEntries(bindings
      .filter(({ harness_tools }) => harness_tools.length > 0)
      .map(({ harness_tools, model_id }) => [model_id, harness_tools])))
      .toEqual({
        "qwen3.7-max": ["code_interpreter", "web_extractor", "web_search"],
        "qwen3.7-plus": [
          "code_interpreter",
          "image_search",
          "web_extractor",
          "web_search",
          "web_search_image",
        ],
        "qwen3.8-max": [
          "code_interpreter",
          "image_search",
          "web_extractor",
          "web_search",
          "web_search_image",
        ],
      });
    expect(providerTemplateById("aliyun-token-plan-personal").invocation_scopes)
      .toEqual(["agent-interactive", "direct"]);
  });

  it("serializes the complete provider snapshot across the Utility boundary", () => {
    const profile = createProfileFromTemplate({
      alias: "Personal Token Plan",
      profile_id: "provider_profile_01j00000000000000000000000",
      template_id: "aliyun-token-plan-personal",
    });
    const snapshot = createProviderConfigSnapshot({
      agent_defaults: {},
      defaults: {},
      profiles: [profile],
      revision: 1,
      schema_version: 5,
    });

    expect(utilityCommandSchema.safeParse({
      request_id: "provider_request_01j00000000000000000000000",
      schema_version: 1,
      snapshot,
      timestamp: "2026-08-23T00:00:00.000Z",
      type: "provider.prepare",
    })).toMatchObject({ success: true });
  });
});
