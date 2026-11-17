// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createProfileFromTemplate, providerTemplateById } from "@onepix/provider-adapters";
import { rendererProviderTemplateSchema } from "@onepix/contracts";
import { sanitizeProviderProfileForRenderer } from "../src/main/provider-profile-projection.js";
import { ProviderProfileCard } from "../src/renderer/src/features/settings/ProviderProfileCard.js";

afterEach(cleanup);

it("shows saved models without a separate manual planning verification flow", () => {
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

  expect(screen.getByRole("button", { name: "Edit model vendor/future-model" })).toBeDefined();
  expect(screen.queryByText("Planning verification diagnostics (optional)")).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Model to verify" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Verify planning capability" })).toBeNull();
  expect(probe).not.toHaveBeenCalled();
});
