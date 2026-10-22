// @vitest-environment happy-dom

import { createProfileFromTemplate, parseTokenPlanOpenAiModelCatalog, providerTemplateById } from "@onepix/provider-adapters";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { GlobalModelSettings } from "../../src/renderer/src/features/settings/GlobalModelSettings.js";
import { globalModelSelectionKey } from "../../src/renderer/src/features/settings/global-model-settings.js";
import { sanitizeProviderProfileForRenderer } from "../../src/main/provider-profile-projection.js";

afterEach(cleanup);

it("keeps a pending configured planning default selected and saves it without replacing it", async () => {
  const template = providerTemplateById("aliyun-token-plan-personal");
  const profile = createProfileFromTemplate({ alias: "Studio", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: template.template_id });
  const renderer = sanitizeProviderProfileForRenderer({ ...profile, enabled: true, credential_ref: `credential_${"b".repeat(26)}`, models: parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({ object: "list", data: [{ object: "model", id: "arbitrary-model" }] }))) }, template);
  const model = renderer.models[0]!;
  const selection = { model_id: model.model_id, profile_id: profile.profile_id, provider_id: profile.provider_id };
  const settings = { defaults: {}, agent_defaults: { planning: selection } };
  const saved = vi.fn(async command => command);
  const onSaved = vi.fn();
  const api = { providers: { setGlobalModelSettings: saved } } as unknown as Window["onePix"];
  render(<GlobalModelSettings api={api} onSaved={onSaved} profiles={[renderer]} settings={settings} templates={[template]} />);

  const planning = screen.getByRole("combobox", { name: "Agent planning model" });
  expect(planning).toHaveProperty("value", globalModelSelectionKey(selection));
  expect(within(planning).getByRole("option", { name: `${model.model_id} · Pending verification` })).toHaveProperty("disabled", false);
  await userEvent.click(screen.getByRole("button", { name: "Save global settings" }));
  expect(saved).toHaveBeenCalledWith(settings);
  expect(onSaved).toHaveBeenCalledWith(settings);
});
