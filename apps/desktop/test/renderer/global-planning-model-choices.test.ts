import { expect, it } from "vitest";
import { modelCapabilityFingerprint,createProfileFromTemplate, parseTokenPlanOpenAiModelCatalog, providerTemplateById } from "@onepix/provider-adapters";
import { sanitizeProviderProfileForRenderer } from "../../src/main/provider-profile-projection.js";
import { globalModelChoices } from "../../src/renderer/src/features/settings/global-model-settings.js";

it("retains unknown planning candidates and plain text execution defaults without treating names as proof", () => {
  const profile = createProfileFromTemplate({ alias: "Current Token Plan", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: "aliyun-token-plan-personal" });
  const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({
    object: "list", data: ["auto", "deepseek-v4.1-flash-1017"].map(id => ({ object: "model", id })),
  }))).filter(model => ["auto", "deepseek-v4.1-flash-1017"].includes(model.model_id));
  const template = providerTemplateById("aliyun-token-plan-personal");
  const renderer = sanitizeProviderProfileForRenderer({ ...profile, enabled: true, credential_ref: `credential_${"b".repeat(26)}`, models }, template);

  expect(globalModelChoices([renderer], [template], "planning").map(choice => choice.selection.model_id))
    .toEqual(["auto", "deepseek-v4.1-flash-1017"]);
  expect(globalModelChoices([renderer], [template], "text").map(choice => choice.selection.model_id))
    .toEqual(["auto", "deepseek-v4.1-flash-1017"]);
});

it("carries safe planning status separately from candidate selection", () => {
  const profile = createProfileFromTemplate({ alias: "Pending", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: "aliyun-token-plan-personal" });
  const template = providerTemplateById("aliyun-token-plan-personal");
  const renderer = sanitizeProviderProfileForRenderer({ ...profile, enabled: true, credential_ref: `credential_${"b".repeat(26)}`, models: parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({ object: "list", data: [{ object: "model", id: "arbitrary-model" }] }))) }, template);
  const choices = globalModelChoices([{ ...renderer, models: renderer.models.map(model => ({ ...model, planning_capability: "unknown" as const })) }], [template], "planning");
  expect(choices.length).toBeGreaterThan(0);
  expect(choices[0]).toMatchObject({ planning_capability: "unknown" });
});

it("keeps custom text catalog identity separate from pending and proven planning choices",()=>{
 const template=providerTemplateById("openai-compatible");
 const base=createProfileFromTemplate({alias:"Custom",profile_id:`provider_profile_${"a".repeat(26)}`,template_id:template.template_id});
 const profile={...base,enabled:true,credential_ref:`credential_${"b".repeat(26)}`,models:[{...base.models[0]!,model_id:"vendor-future-model"}]};
 const model=profile.models[0]!;
 expect(model.verified).toBe(false);
 const pending=sanitizeProviderProfileForRenderer(profile,template);
 expect(globalModelChoices([pending],[template],"planning")).toMatchObject([{planning_capability:"unknown",selection:{model_id:model.model_id}}]);
 const proven=sanitizeProviderProfileForRenderer({...profile,models:[{...model,capability_observations:[{schema_version:1,feature:"json_object",state:"supported",source:"probe",execution_fingerprint:modelCapabilityFingerprint(profile,model),observed_at:"2026-10-22T00:00:00.000Z",reason:"verified-json-object"}]}]},template);
 expect(proven.models[0]!.verified).toBe(false);
 expect(globalModelChoices([proven],[template],"planning")).toMatchObject([{planning_capability:"supported"}]);
 expect(globalModelChoices([{...proven,models:proven.models.map(entry=>({...entry,catalog_status:"pending"}))}],[template],"planning")).toEqual([]);
});
