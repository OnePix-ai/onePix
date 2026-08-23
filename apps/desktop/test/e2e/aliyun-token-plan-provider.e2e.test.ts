import { describe, expect, it } from "vitest";

import {
  createProfileFromTemplate,
  listTokenPlanModelBindings,
  providerTemplateById,
  TOKEN_PLAN_ORIGIN,
  TOKEN_PLAN_REALTIME_PROTOCOL_STATUS,
} from "@onepix/provider-adapters";

describe("Alibaba Token Plan Personal cross-category profile", () => {
  it("creates one fixed Agent-only profile spanning every reviewed category", () => {
    const template = providerTemplateById("aliyun-token-plan-personal");
    const profile = createProfileFromTemplate({
      alias: "Personal Token Plan",
      profile_id: "provider_profile_01j00000000000000000000000",
      template_id: template.template_id,
    });
    const realtime = profile.models.find(({ model_id }) =>
      model_id === "qwen-audio-3.0-realtime-plus"
    );

    expect(template.invocation_scopes).toEqual(["agent-interactive"]);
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
      verified: false,
    });
    expect(TOKEN_PLAN_REALTIME_PROTOCOL_STATUS)
      .toBe("protocol-verification-required");
  });

  it("binds Harness only to compatible text models and keeps Direct/Batch absent", () => {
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
      .not.toEqual(expect.arrayContaining(["direct", "batch"]));
  });
});
