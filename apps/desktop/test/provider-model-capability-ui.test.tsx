// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { createProfileFromTemplate, providerTemplateById } from "@onepix/provider-adapters";
import { rendererProviderTemplateSchema } from "@onepix/contracts";
import { sanitizeProviderProfileForRenderer } from "../src/main/provider-profile-projection.js";
import { ProviderProfileCard } from "../src/renderer/src/features/settings/ProviderProfileCard.js";

afterEach(cleanup);

it("opens settings for a saved model without starting a planning probe", async () => {
  const template = providerTemplateById("oneapi");
  const base = createProfileFromTemplate({
    alias: "Gateway",
    profile_id: `provider_profile_${"p".repeat(26)}`,
    template_id: "oneapi",
  });
  const native = {
    ...base,
    enabled: true,
    models: [{ ...base.models[0]!, model_id: "vendor/future-model", verified: true }],
  };
  const profile = sanitizeProviderProfileForRenderer(native, template);
  const probe = vi.fn();
  const api = { providers: { probeModelCapabilities: probe } } as unknown as Window["onePix"];
  render(<ProviderProfileCard
    api={api} beginOperation={() => 1} expanded finishOperation={vi.fn()}
    isOperationCurrent={() => true} onChanged={vi.fn()} onModelsRefreshed={async () => {}} onRemoved={vi.fn()}
    onToggle={vi.fn()} onWorkflowCatalogChanged={vi.fn()} operation={undefined}
    profile={profile} profiles={[profile]} template={rendererProviderTemplateSchema.parse(template)}
  />);

  expect(screen.queryByText("Advanced model capabilities")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Model settings vendor/future-model" }));
  const settings = within(screen.getByRole("dialog", { name: "Model settings" }));
  expect(settings.getByLabelText("Model ID")).toHaveProperty("value", "vendor/future-model");
  expect(settings.getByLabelText("Context window (tokens)")).toBeDefined();
  expect(settings.getByLabelText("Thinking interface")).toBeDefined();
  expect(screen.queryByText("Planning verification diagnostics (optional)")).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Model to verify" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Verify planning capability" })).toBeNull();
  expect(probe).not.toHaveBeenCalled();
});
