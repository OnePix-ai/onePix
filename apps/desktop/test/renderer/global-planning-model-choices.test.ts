import { expect, it } from "vitest";
import { createProfileFromTemplate, parseTokenPlanOpenAiModelCatalog, providerTemplateById } from "@onepix/provider-adapters";
import { sanitizeProviderProfileForRenderer } from "../../src/shared/settings-sanitizer.js";
import { globalModelChoices } from "../../src/renderer/src/features/settings/global-model-settings.js";

it("limits planning defaults to JSON models while retaining plain text execution defaults", () => {
  const profile = createProfileFromTemplate({ alias: "Current Token Plan", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: "aliyun-token-plan-personal" });
  const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({
    object: "list", data: ["auto", "deepseek-v4.1-flash-1017"].map(id => ({ object: "model", id })),
  }))).filter(model => ["auto", "deepseek-v4.1-flash-1017"].includes(model.model_id));
  const template = providerTemplateById("aliyun-token-plan-personal");
  const renderer = sanitizeProviderProfileForRenderer({ ...profile, enabled: true, credential_ref: `credential_${"b".repeat(26)}`, models }, template);

  expect(globalModelChoices([renderer], [template], "planning").map(choice => choice.selection.model_id))
    .toEqual(["deepseek-v4.1-flash-1017"]);
  expect(globalModelChoices([renderer], [template], "text").map(choice => choice.selection.model_id))
    .toEqual(["auto", "deepseek-v4.1-flash-1017"]);
});
