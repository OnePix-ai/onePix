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
  expect(within(planning).getByRole("option", { name: model.model_id })).toHaveProperty("disabled", false);
  await userEvent.click(screen.getByRole("button", { name: "Save global settings" }));
  expect(saved).toHaveBeenCalledWith(settings);
  expect(onSaved).toHaveBeenCalledWith(settings);
});

it("automatically verifies only the newly selected planning model and displays a red failure beside it",async()=>{
 const template=providerTemplateById("aliyun-token-plan-personal");
 const base=createProfileFromTemplate({alias:"Studio",profile_id:`provider_profile_${"a".repeat(26)}`,template_id:template.template_id});
 const renderer=sanitizeProviderProfileForRenderer({...base,enabled:true,credential_ref:`credential_${"b".repeat(26)}`,models:parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({object:"list",data:[{object:"model",id:"future-a"},{object:"model",id:"future-b"}]})))},template);
 let complete!:(value:unknown)=>void;
 const probe=vi.fn(()=>new Promise(resolve=>{complete=resolve;}));
 const api={providers:{probeModelCapabilities:probe,setGlobalModelSettings:vi.fn(async value=>value),settings:vi.fn(async()=>({profiles:[renderer]}))}} as unknown as Window["onePix"];
 render(<GlobalModelSettings api={api} onSaved={vi.fn()} profiles={[renderer]} settings={{defaults:{},agent_defaults:{}}} templates={[template]}/>);
 expect(probe).not.toHaveBeenCalled();
 const selection={model_id:"future-b",profile_id:base.profile_id,provider_id:base.provider_id};
 await userEvent.selectOptions(screen.getByRole("combobox",{name:"Agent planning model"}),globalModelSelectionKey(selection));
 await vi.waitFor(()=>expect(probe).toHaveBeenCalledOnce());
 expect(probe).toHaveBeenCalledWith({schema_version:1,profile_id:base.profile_id,model_id:"future-b",reuse_verified:true,probe_authorization:{max_calls:1,allow_unknown_cost:true}});
 expect(screen.getByRole("status").textContent).toMatch(/verifying/i);
 complete({schema_version:1,profile_id:base.profile_id,model_id:"future-b",snapshot_id:`provider_snapshot_${"a".repeat(64)}`,observation:{schema_version:1,feature:"json_object",state:"unsupported",source:"probe",execution_fingerprint:renderer.models.find(entry=>entry.model_id==="future-b")!.planning_verification_key!,observed_at:"2026-10-23T00:00:00.000Z",reason:"unsupported-response-format"}});
 await vi.waitFor(()=>expect(screen.getByRole("alert").className).toContain("error-text"));
 expect(screen.getByRole("alert").textContent).toMatch(/JSON/);
 expect(probe).toHaveBeenCalledOnce();
});
