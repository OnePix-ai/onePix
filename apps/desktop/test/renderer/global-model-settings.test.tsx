// @vitest-environment happy-dom

import { createProfileFromTemplate, listTokenPlanReviewedModelDescriptors, modelCapabilityFingerprint, parseTokenPlanOpenAiModelCatalog, providerTemplateById } from "@onepix/provider-adapters";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { GlobalModelSettings } from "../../src/renderer/src/features/settings/GlobalModelSettings.js";
import { globalModelSelectionKey } from "../../src/renderer/src/features/settings/global-model-settings.js";
import { sanitizeProviderProfileForRenderer } from "../../src/main/provider-profile-projection.js";

afterEach(cleanup);

it("selects and persists Bailian speech and transcription in their own workspace", async () => {
  const template = providerTemplateById("dashscope-media");
  const profile = createProfileFromTemplate({
    alias: "Bailian", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: template.template_id,
  });
  const project = (origin: string) => sanitizeProviderProfileForRenderer({
    ...profile, endpoint: { kind: "https", proxy: null, origin }, enabled: true, credential_ref: `credential_${"b".repeat(26)}`,
  }, template);
  const saved = vi.fn(async value => value);
  const props = {
    api: { providers: { setGlobalModelSettings: saved } } as unknown as Window["onePix"],
    templates: [template], settings: { defaults: {}, agent_defaults: {} }, onSaved: vi.fn(),
  };
  const view = render(<GlobalModelSettings {...props} profiles={[project("https://ws-demo.cn-beijing.maas.aliyuncs.com")]} />);
  const speech = screen.getByRole("combobox", { name: "Speech model" });
  const transcription = screen.getByRole("combobox", { name: "Transcription model" });
  for (const version of ["3.1", "3.0"]) {
    for (const tier of ["plus", "flash"]) {
      const name = `qwen-audio-${version}-tts-${tier}`;
      expect(within(speech).getByRole("option", { name })).toHaveProperty("disabled", false);
      expect(within(transcription).queryByRole("option", { name })).toBeNull();
    }
    const name = `qwen-audio-${version}-asr-flash`;
    expect(within(transcription).getByRole("option", { name })).toHaveProperty("disabled", false);
    expect(within(speech).queryByRole("option", { name })).toBeNull();
  }
  const selection = (model_id: string) => ({ model_id, provider_id: "dashscope", profile_id: profile.profile_id });
  const defaults = { speech: selection("qwen-audio-3.0-tts-plus"), transcription: selection("qwen-audio-3.0-asr-flash") };
  await userEvent.selectOptions(speech, globalModelSelectionKey(defaults.speech));
  await userEvent.selectOptions(transcription, globalModelSelectionKey(defaults.transcription));
  await userEvent.click(screen.getByRole("button", { name: "Save global settings" }));
  expect(saved).toHaveBeenCalledWith({ defaults, agent_defaults: {} });
  view.rerender(<GlobalModelSettings {...props} profiles={[project("https://dashscope.aliyuncs.com")]} />);
  expect(within(speech).queryByRole("option", { name: defaults.speech.model_id })).toBeNull();
  expect(within(transcription).queryByRole("option", { name: defaults.transcription.model_id })).toBeNull();
});

it("drops a rejected vision default after the catalog changes while keeping other unsaved selections", async () => {
  const template = providerTemplateById("aliyun-token-plan-personal");
  const profile = createProfileFromTemplate({
    alias: "Studio", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: template.template_id,
  });
  const model = listTokenPlanReviewedModelDescriptors().find(model => model.model_id === "qwen4-max")!;
  const initial = sanitizeProviderProfileForRenderer({
    ...profile, models: [model], enabled: true, credential_ref: `credential_${"b".repeat(26)}`,
  }, template);
  const updated: typeof initial = {
    ...initial,
    models: [{ ...initial.models[0]!, capabilities: ["text"], input_modalities: ["text"], image_probe_state: "unsupported" }],
  };
  const selection = { provider_id: profile.provider_id, profile_id: profile.profile_id, model_id: model.model_id };
  const saved = vi.fn(async value => value);
  const props = {
    api: { providers: { setGlobalModelSettings: saved } } as unknown as Window["onePix"],
    onSaved: vi.fn(), templates: [template], settings: { defaults: { vision: selection }, agent_defaults: {} },
  };
  const view = render(<GlobalModelSettings {...props} profiles={[initial]} />);
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Text model" }), globalModelSelectionKey(selection));
  view.rerender(<GlobalModelSettings {...props} profiles={[updated]} />);
  await userEvent.click(screen.getByRole("button", { name: "Save global settings" }));
  expect(saved).toHaveBeenCalledWith({ defaults: { text: selection }, agent_defaults: {} });
});

it("offers Token Plan image understanding and standard HappyWan in the global defaults", async () => {
  const template = providerTemplateById("aliyun-token-plan-personal");
  const profile = createProfileFromTemplate({
    alias: "Token Plan", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: template.template_id,
  });
  const imageModels = ["qwen4-max", "qwen3.8-flash", "deepseek-v4.1-flash", "deepseek-v4.1-flash-1017", "glm-5.4"];
  const listed = [...imageModels, "deepseek-v4-pro", "wan3.0-video", "happywan-prime"];
  const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({
    object: "list", data: listed.map(id => ({ object: "model", id })),
  })));
  const renderer = sanitizeProviderProfileForRenderer({
    ...profile, models, enabled: true, credential_ref: `credential_${"b".repeat(26)}`,
  }, template);
  const saved = vi.fn(async value => value);
  const api = { providers: { setGlobalModelSettings: saved } } as unknown as Window["onePix"];
  render(<GlobalModelSettings api={api} onSaved={vi.fn()} profiles={[renderer]} templates={[template]}
    settings={{ defaults: {}, agent_defaults: {} }} />);

  const vision = screen.getByRole("combobox", { name: "Vision model" });
  const video = screen.getByRole("combobox", { name: "Video model" });
  for (const name of imageModels) {
    expect(within(vision).getByRole("option", { name })).toHaveProperty("disabled", false);
  }
  expect(within(vision).queryByRole("option", { name: "deepseek-v4-pro" })).toBeNull();
  expect(within(video).queryByRole("option", { name: "happywan-prime" })).toBeNull();
  const selection = (model_id: string) => ({ model_id, profile_id: profile.profile_id, provider_id: profile.provider_id });
  const defaults = { vision: selection("deepseek-v4.1-flash"), video: selection("happywan") };
  await userEvent.selectOptions(vision, globalModelSelectionKey(defaults.vision));
  await userEvent.selectOptions(video, globalModelSelectionKey(defaults.video));
  await userEvent.click(screen.getByRole("button", { name: "Save global settings" }));
  expect(saved).toHaveBeenCalledWith({ defaults, agent_defaults: {} });
});

it("offers Agent Plan DeepSeek 1214 for planning, text and image understanding", () => {
  const template = providerTemplateById("volcengine-agent-plan");
  const profile = createProfileFromTemplate({ alias: "Plan", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: template.template_id });
  const renderer = sanitizeProviderProfileForRenderer({ ...profile, enabled: true, credential_ref: `credential_${"b".repeat(26)}` }, template);
  render(<GlobalModelSettings api={{} as Window["onePix"]} onSaved={vi.fn()} profiles={[renderer]}
    templates={[template]} settings={{ defaults: {}, agent_defaults: {} }} />);
  const name = "deepseek-v4.1-flash-1214";
  for (const label of ["Agent planning model", "Text model", "Vision model"]) {
    expect(within(screen.getByRole("combobox", { name: label })).getByRole("option", { name })).toHaveProperty("disabled", false);
  }
  expect(within(screen.getByRole("combobox", { name: "Video model" })).queryByRole("option", { name })).toBeNull();
});

it("does not expose an unused vector-model setting or invoke a model when saving defaults",async()=>{
  const template=providerTemplateById("volcengine-agent-plan");
  const base=createProfileFromTemplate({alias:"Plan",profile_id:`provider_profile_${"a".repeat(26)}`,template_id:template.template_id});
  const renderer=sanitizeProviderProfileForRenderer({...base,enabled:true,credential_ref:`credential_${"b".repeat(26)}`},template);
  const saved=vi.fn(async value=>value),probe=vi.fn();
  const api={providers:{setGlobalModelSettings:saved,probeModelCapabilities:probe}} as unknown as Window["onePix"];
  render(<GlobalModelSettings api={api} onSaved={vi.fn()} profiles={[renderer]} templates={[template]} settings={{defaults:{},agent_defaults:{}}}/>);
  expect(screen.queryByRole("combobox",{name:"Embedding"})).toBeNull();
  expect(screen.queryByRole("option",{name:"doubao-embedding-vision"})).toBeNull();
  await userEvent.click(screen.getByRole("button",{name:"Save global settings"}));
  expect(saved).toHaveBeenLastCalledWith({defaults:{},agent_defaults:{}});
  expect(probe).not.toHaveBeenCalled();
});

it("keeps a pending configured planning default selected and saves it without replacing it", async () => {
  const template = providerTemplateById("aliyun-token-plan-personal");
  const profile = createProfileFromTemplate({ alias: "Studio", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: template.template_id });
  const renderer = sanitizeProviderProfileForRenderer({ ...profile, enabled: true, credential_ref: `credential_${"b".repeat(26)}`, models: parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({ object: "list", data: [{ object: "model", id: "arbitrary-text-model" }] }))) }, template);
  const model = renderer.models.find(candidate => candidate.model_id === "arbitrary-text-model")!;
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
 const renderer=sanitizeProviderProfileForRenderer({...base,enabled:true,credential_ref:`credential_${"b".repeat(26)}`,models:parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({object:"list",data:[{object:"model",id:"future-text-a"},{object:"model",id:"future-text-b"}]})))},template);
 let complete!:(value:unknown)=>void;
 const probe=vi.fn(()=>new Promise(resolve=>{complete=resolve;}));
 const api={providers:{probeModelCapabilities:probe,setGlobalModelSettings:vi.fn(async value=>value),settings:vi.fn(async()=>({profiles:[renderer]}))}} as unknown as Window["onePix"];
 render(<GlobalModelSettings api={api} onSaved={vi.fn()} profiles={[renderer]} settings={{defaults:{},agent_defaults:{}}} templates={[template]}/>);
 expect(probe).not.toHaveBeenCalled();
 const selection={model_id:"future-text-b",profile_id:base.profile_id,provider_id:base.provider_id};
 await userEvent.selectOptions(screen.getByRole("combobox",{name:"Agent planning model"}),globalModelSelectionKey(selection));
 await vi.waitFor(()=>expect(probe).toHaveBeenCalledOnce());
 expect(probe).toHaveBeenCalledWith({schema_version:1,profile_id:base.profile_id,model_id:"future-text-b",reuse_verified:true,probe_authorization:{max_calls:2,allow_unknown_cost:true}});
 expect(screen.getByRole("status").textContent).toMatch(/verifying/i);
 complete({schema_version:1,profile_id:base.profile_id,model_id:"future-text-b",snapshot_id:`provider_snapshot_${"a".repeat(64)}`,observation:{schema_version:1,feature:"json_object",state:"unsupported",source:"probe",execution_fingerprint:renderer.models.find(entry=>entry.model_id==="future-text-b")!.planning_verification_key!,observed_at:"2026-10-23T00:00:00.000Z",reason:"unsupported-response-format"}});
 await vi.waitFor(()=>expect(screen.getByRole("alert").className).toContain("error-text"));
 expect(screen.getByRole("alert").textContent).toMatch(/JSON/);
 expect(probe).toHaveBeenCalledOnce();
 expect(api.providers.setGlobalModelSettings).not.toHaveBeenCalled();
});

it("removes the last managed tool while preserving thinking intent", async () => {
  const template = providerTemplateById("aliyun-token-plan-personal");
  const base = createProfileFromTemplate({ alias: "Studio", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: template.template_id });
  const descriptor = listTokenPlanReviewedModelDescriptors().find(model => model.managed_tools?.includes("web_search"))!;
  const renderer = sanitizeProviderProfileForRenderer({ ...base, models: [descriptor], enabled: true, credential_ref: `credential_${"b".repeat(26)}` }, template);
  const selection = { model_id: descriptor.model_id, profile_id: base.profile_id, provider_id: base.provider_id };
  const saved = vi.fn(async value => value);
  const api = { providers: { setGlobalModelSettings: saved } } as unknown as Window["onePix"];
  render(<GlobalModelSettings api={api} onSaved={vi.fn()} profiles={[renderer]} templates={[template]} settings={{ defaults: {}, agent_defaults: { planning: selection, reasoning_mode: "fast", managed_tools: { max_calls: 1, tools: ["web_search"] } } }} />);
  const chosen = screen.getAllByRole("checkbox").find(input => (input as HTMLInputElement).checked)!;
  await userEvent.click(chosen);
  expect(chosen).toHaveProperty("checked", false);
  await userEvent.click(screen.getByRole("button", { name: "Save global settings" }));
  expect(saved).toHaveBeenCalledWith({ defaults: {}, agent_defaults: { planning: selection, reasoning_mode: "fast" } });
});

it("reuses verified planning while checking the saved model's missing image capability", async () => {
  const template = providerTemplateById("oneapi");
  const base = createProfileFromTemplate({ alias: "Gateway", profile_id: `provider_profile_${"v".repeat(26)}`, template_id: template.template_id });
  const model = { ...base.models[0]!, model_id: "gateway-multimodal-model" };
  const profile = { ...base, enabled: true, models: [model] };
  const fingerprint = modelCapabilityFingerprint(profile, model);
  const observation = { schema_version: 1 as const, feature: "json_object" as const, state: "supported" as const, source: "probe" as const,
    reason: "verified-json-object" as const, observed_at: "2026-10-22T00:00:00.000Z", execution_fingerprint: fingerprint };
  const projected = sanitizeProviderProfileForRenderer({ ...profile, models: [{ ...model, capability_observations: [observation] }] }, template);
  let complete!: (value: unknown) => void;
  const probe = vi.fn(() => new Promise(resolve => { complete = resolve; }));
  const api = { providers: { probeModelCapabilities: probe, settings: vi.fn(async () => ({ profiles: [projected] })) } } as unknown as Window["onePix"];
  const selection = { model_id: model.model_id, profile_id: base.profile_id, provider_id: base.provider_id };
  render(<GlobalModelSettings api={api} onSaved={vi.fn()} profiles={[projected]} templates={[template]}
    settings={{ defaults: {}, agent_defaults: { planning: selection } }} />);

  await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
  expect(probe).toHaveBeenCalledWith(expect.objectContaining({ model_id: model.model_id, reuse_verified: true,
    probe_authorization: { max_calls: 2, allow_unknown_cost: true } }));
  expect(screen.queryByText("Verifying planning capability…")).toBeNull();
  complete({ schema_version: 1, profile_id: base.profile_id, model_id: model.model_id,
    snapshot_id: `provider_snapshot_${"a".repeat(64)}`, observation });
});

it("uses the selected small model window for automatic verification", async () => {
  const template = providerTemplateById("openai");
  const base = createProfileFromTemplate({ alias: "Small model", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: template.template_id });
  const descriptor = { ...base.models[0]!, verified: true, context_window_tokens: 8192, reasoning_capability: { schema_version: 1 as const, dialect: "thinking-budget" as const, json_mode: "supported" as const, minimum_budget_tokens: 1024, maximum_budget_tokens: 16000 } };
  const renderer = sanitizeProviderProfileForRenderer({ ...base, models: [descriptor], enabled: true, credential_ref: `credential_${"b".repeat(26)}` }, template);
  const selection = { model_id: descriptor.model_id, profile_id: base.profile_id, provider_id: base.provider_id };
  const probe = vi.fn(async (_request: Parameters<Window["onePix"]["providers"]["probeModelCapabilities"]>[0]) => ({ schema_version: 1, profile_id: base.profile_id, model_id: descriptor.model_id, snapshot_id: `provider_snapshot_${"a".repeat(64)}`, observation: { schema_version: 1, feature: "json_object", source: "probe", state: "unknown", reason: "timeout", observed_at: "2026-10-24T00:00:00.000Z", execution_fingerprint: renderer.models[0]!.planning_verification_key } }));
  const api = { providers: { probeModelCapabilities: probe } } as unknown as Window["onePix"];
  render(<GlobalModelSettings api={api} onSaved={vi.fn()} profiles={[renderer]} templates={[template]} settings={{ defaults: {}, agent_defaults: { planning: selection } }} />);
  await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
  expect(probe.mock.calls[0]?.[0]).toMatchObject({ execution_config: { max_output_tokens: 2048, reasoning: { schema_version: 1, mode: "auto", effort: "high" } } });
});

it("previews the planning request for the selected model and mode", async () => {
  const template = providerTemplateById("openai");
  const base = createProfileFromTemplate({ alias: "OpenAI", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: template.template_id });
  const descriptor = {
    ...base.models[0]!,
    model_id: "gpt-6.2-sol",
  };
  const profile = { ...base, models: [descriptor], enabled: true, credential_ref: `credential_${"b".repeat(26)}` as const };
  const renderer = sanitizeProviderProfileForRenderer(profile, template);
  const selection = { model_id: descriptor.model_id, profile_id: profile.profile_id, provider_id: profile.provider_id };
  const api = { providers: undefined } as unknown as Window["onePix"];
  render(<GlobalModelSettings api={api} onSaved={vi.fn()} profiles={[renderer]} templates={[template]} settings={{ defaults: {}, agent_defaults: {} }} />);

  expect(screen.getByText(/planning model onePix selects/i)).toBeDefined();
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Agent planning model" }), globalModelSelectionKey(selection));
  expect(screen.getByText(/controlled by the provider default/i)).toBeDefined();
  const thinking = screen.getByRole("combobox", { name: "Thinking" });
  await userEvent.selectOptions(thinking, "fast");
  expect(screen.getByText(/request low thinking effort/i)).toBeDefined();
  await userEvent.selectOptions(thinking, "deep");
  expect(screen.getByText(/request high thinking effort/i)).toBeDefined();
});

it("reports a cached thinking parameter rejection without rechecking the model", () => {
  const template = providerTemplateById("openai");
  const base = createProfileFromTemplate({ alias: "OpenAI", profile_id: `provider_profile_${"a".repeat(26)}`, template_id: template.template_id });
  const descriptor = { ...base.models[0]!, model_id: "configured-text-model" };
  const profile = { ...base, models: [descriptor], enabled: true, credential_ref: `credential_${"b".repeat(26)}` as const };
  const config = { schema_version: 1, protocol: "chat-completions", response_format: "json", reasoning: { schema_version: 1, mode: "deep" } } as const;
  const observation = { schema_version: 1, feature: "json_object", state: "unsupported", source: "probe", execution_config: config,
    execution_fingerprint: modelCapabilityFingerprint(profile, descriptor, config), observed_at: "2026-10-23T00:00:00.000Z", reason: "parameter-rejected" } as const;
  const renderer = sanitizeProviderProfileForRenderer({ ...profile, models: [{ ...descriptor, capability_observations: [observation] }] }, template);
  const selection = { model_id: descriptor.model_id, profile_id: profile.profile_id, provider_id: profile.provider_id };
  const probe = vi.fn();
  const api = { providers: { probeModelCapabilities: probe } } as unknown as Window["onePix"];
  render(<GlobalModelSettings api={api} onSaved={vi.fn()} profiles={[renderer]} templates={[template]} settings={{ defaults: {}, agent_defaults: { planning: selection, reasoning_mode: "deep" } }} />);

  expect(screen.getByRole("alert").textContent).toMatch(/rejected a request parameter/i);
  expect(probe).not.toHaveBeenCalled();
});
