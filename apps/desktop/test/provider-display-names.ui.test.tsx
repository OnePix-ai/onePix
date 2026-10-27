// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { createProfileFromTemplate, providerTemplateById } from "@onepix/provider-adapters";
import { sanitizeProviderProfileForRenderer } from "../src/main/provider-profile-projection.js";
import { LocaleProvider, useI18n } from "../src/renderer/src/localization/LocaleProvider.js";
import { ProviderAddForm } from "../src/renderer/src/features/settings/ProviderAddForm.js";
import { suggestedProviderAlias, type RendererProviderTemplate } from "../src/renderer/src/features/settings/provider-form-state.js";

afterEach(cleanup);
const template = providerTemplateById("deepseek") as RendererProviderTemplate;

function LanguageSwitch() {
  const { setPreference } = useI18n();
  return <button onClick={() => void setPreference("zh-CN")}>中文</button>;
}

function mountForm() {
  const create = vi.fn(async () => ({ profile_id: "provider_profile_01j00000000000000000000000" }));
  const api = { providers: { create } } as unknown as Window["onePix"];
  render(<LocaleProvider settings={{ get: async () => ({ ui_language: "en-US" }), update: async value => value }}>
    <LanguageSwitch />
    <ProviderAddForm api={api} profiles={[]} templates={[template, providerTemplateById("openai")]} onCancel={vi.fn()} onCreated={vi.fn()} />
  </LocaleProvider>);
  return { create };
}

it("localizes supplier types and untouched alias suggestions while retaining connection edits", async () => {
  mountForm();
  await userEvent.clear(screen.getByLabelText("Timeout (ms)"));
  await userEvent.type(screen.getByLabelText("Timeout (ms)"), "90000");
  expect((screen.getByLabelText("Alias") as HTMLInputElement).value).toBe("DeepSeek");
  await userEvent.click(screen.getByRole("button", { name: "中文" }));
  expect(await screen.findByRole("option", { name: "深度求索" })).toBeDefined();
  expect(screen.getByRole("option", { name: "OpenAI" })).toBeDefined();
  expect((screen.getByLabelText("别名") as HTMLInputElement).value).toBe("深度求索");
  expect((screen.getByLabelText("超时（毫秒）") as HTMLInputElement).value).toBe("90000");
});

it("keeps a manually edited alias through language switching and submits stable provider identity", async () => {
  const { create } = mountForm();
  await userEvent.clear(screen.getByLabelText("Alias"));
  await userEvent.type(screen.getByLabelText("Alias"), "My studio");
  await userEvent.clear(screen.getByLabelText("Model ID"));
  await userEvent.type(screen.getByLabelText("Model ID"), "deepseek-chat");
  await userEvent.click(screen.getByRole("button", { name: "中文" }));
  expect(await screen.findByRole("option", { name: "深度求索" })).toBeDefined();
  expect((screen.getByLabelText("别名") as HTMLInputElement).value).toBe("My studio");
  await userEvent.click(screen.getByRole("button", { name: "创建服务商" }));
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ alias: "My studio", template_id: "deepseek", model_ids: ["deepseek-chat"] }));
});

it("numbers default aliases consistently across profiles created in either language", () => {
  const profile = (alias: string, suffix: string) => sanitizeProviderProfileForRenderer(createProfileFromTemplate({ alias, profile_id: `provider_profile_01j0000000000000000000000${suffix}`, template_id: "deepseek" }), template);
  const profiles = [profile("DeepSeek", "0"), profile("深度求索 2", "1")];
  expect(suggestedProviderAlias(template, profiles, "zh-CN")).toBe("深度求索 3");
  expect(suggestedProviderAlias(template, profiles, "en-US")).toBe("DeepSeek 3");
});
