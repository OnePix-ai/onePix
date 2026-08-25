// @vitest-environment happy-dom

import { agentAvailabilitySchema } from "@onepix/contracts";
import type { AgentCapabilityCatalogV1 } from "@onepix/agent-contracts";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentModelSettings } from "../../src/renderer/src/features/tasks/AgentModelSettings.js";
import {
  buildAgentModelOptionGroups,
  decodeAgentModelSelection,
  encodeAgentModelSelection,
} from "../../src/renderer/src/features/tasks/agent-model-options.js";

const PROFILE_ID = "provider_profile_01j00000000000000000000000";

const catalog: AgentCapabilityCatalogV1 = [{
  alias: "  Studio  ",
  capabilities: ["text"],
  model_display_name: "Planning model",
  model_id: "planning-model",
  profile_id: PROFILE_ID,
  provider_display_name: "Studio provider",
  provider_id: "studio-provider",
}, {
  alias: "Media",
  capabilities: ["image"],
  model_display_name: "Image model",
  model_id: "image-model",
  profile_id: PROFILE_ID,
  provider_display_name: "Media provider",
  provider_id: "media-provider",
  workflow: { display_name: "Portrait workflow", workflow_id: "portrait-workflow" },
}, {
  alias: "Speech",
  capabilities: ["speech"],
  model_display_name: "Speech model",
  model_id: "speech-model",
  profile_id: PROFILE_ID,
  provider_display_name: "Media provider",
  provider_id: "media-provider",
}, {
  alias: "Vision", capabilities: ["vision"], model_display_name: "Vision model",
  model_id: "vision-model", profile_id: PROFILE_ID,
  provider_display_name: "Vision provider", provider_id: "vision-provider",
}, {
  alias: "Video", capabilities: ["video"], model_display_name: "Video model",
  model_id: "video-model", profile_id: PROFILE_ID,
  provider_display_name: "Video provider", provider_id: "video-provider",
  workflow: { display_name: "Video workflow", workflow_id: "video-workflow" },
}, {
  alias: "Speech", capabilities: ["speech"], model_display_name: "Second speech model",
  model_id: "speech-model-two", profile_id: PROFILE_ID,
  provider_display_name: "Speech provider", provider_id: "speech-provider",
}, {
  alias: "Transcription", capabilities: ["transcription"], model_display_name: "ASR model",
  model_id: "asr-model", profile_id: PROFILE_ID,
  provider_display_name: "ASR provider", provider_id: "asr-provider",
}];

afterEach(() => cleanup());

describe("Agent model settings options", () => {
  it("groups eligible entries by a trimmed alias or provider name, never both", () => {
    const catalogWithBlankAlias = [{
      ...catalog[1]!,
      alias: "   ",
    }] as unknown as AgentCapabilityCatalogV1;
    expect(buildAgentModelOptionGroups(catalogWithBlankAlias, "image")).toEqual([{
      label: "Media provider",
      options: [expect.objectContaining({ label: "Image model · Portrait workflow" })],
    }]);
    expect(buildAgentModelOptionGroups(catalog, "text")).toEqual([{
      label: "Studio",
      options: [expect.objectContaining({ label: "Planning model" })],
    }]);
  });

  it("round-trips only exact strict model identity values", () => {
    const [option] = buildAgentModelOptionGroups(catalog, "image")[0]!.options;
    expect(decodeAgentModelSelection(option!.value)).toEqual({
      model_id: "image-model",
      profile_id: PROFILE_ID,
      provider_id: "media-provider",
      workflow_id: "portrait-workflow",
    });
    expect(encodeAgentModelSelection({
      model_id: "planning-model",
      profile_id: PROFILE_ID,
      provider_id: "studio-provider",
    })).not.toContain("Planning model");
    expect(decodeAgentModelSelection('{"model_id":"x","unexpected":true}')).toBeUndefined();
  });
});

describe("AgentModelSettings", () => {
  it("is collapsed initially and renders grouped native selects with defaults", () => {
    const availability = agentAvailabilitySchema.parse({
      available: true,
      capability_catalog: catalog,
      capability_defaults: {
        image: {
          model_id: "image-model", profile_id: PROFILE_ID, provider_id: "media-provider",
          workflow_id: "portrait-workflow",
        },
      },
      planning_default: {
        model_id: "planning-model", profile_id: PROFILE_ID, provider_id: "studio-provider",
      },
    });
    if (!availability.available) throw new Error("Expected available Agent");
    const { container } = render(
      <AgentModelSettings availability={availability} onChange={() => undefined} />,
    );

    expect(container.querySelector("details")?.open).toBe(false);
    expect(screen.getByText("Model settings", { selector: "summary" })).toBeDefined();
    const planning = screen.getByRole("combobox", { name: /Planning/ });
    expect(planning.querySelector("optgroup")?.label).toBe("Studio");
    expect(screen.getByRole("option", { name: "Settings default: Planning model" }))
      .toBeDefined();
    expect(screen.getByRole("option", { name: "Image model · Portrait workflow" }))
      .toBeDefined();
    expect(screen.getAllByRole("combobox")).toHaveLength(7);
  });

  it("keeps a stale explicit value visible and reports it invalid", () => {
    const availability = agentAvailabilitySchema.parse({
      available: true,
      capability_catalog: catalog,
      capability_defaults: {},
      planning_default: {
        model_id: "planning-model", profile_id: PROFILE_ID, provider_id: "studio-provider",
      },
    });
    if (!availability.available) throw new Error("Expected available Agent");
    render(
      <AgentModelSettings
        availability={availability}
        modelOverrides={{
          planning: {
            model_id: "removed-model", profile_id: PROFILE_ID, provider_id: "studio-provider",
          },
          schema_version: 1,
        }}
        onChange={() => undefined}
      />,
    );

    const planning = screen.getByRole("combobox", { name: /Planning/ });
    expect(planning).toHaveProperty("value", encodeAgentModelSelection({
      model_id: "removed-model", profile_id: PROFILE_ID, provider_id: "studio-provider",
    }));
    expect(planning.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain("Selected model is unavailable");
  });

  it("marks planning invalid until an explicit model is chosen when no default exists", async () => {
    const availability = agentAvailabilitySchema.parse({
      available: true,
      capability_catalog: catalog,
      capability_defaults: {},
    });
    if (!availability.available) throw new Error("Expected available Agent");
    const onChange = vi.fn();
    const user = userEvent.setup();
    const view = render(
      <AgentModelSettings availability={availability} onChange={onChange} />,
    );

    const planning = screen.getByRole("combobox", { name: /Planning/ });
    expect(planning.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain("Choose a planning model");

    await user.selectOptions(
      planning,
      within(planning).getByRole("option", { name: "Planning model" }).getAttribute("value")!,
    );
    expect(onChange).toHaveBeenCalledWith({
      planning: {
        model_id: "planning-model",
        profile_id: PROFILE_ID,
        provider_id: "studio-provider",
      },
      schema_version: 1,
    });

    view.rerender(
      <AgentModelSettings
        availability={availability}
        modelOverrides={onChange.mock.calls[0]![0]}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("combobox", { name: "Planning" }).getAttribute("aria-invalid"))
      .toBeNull();
  });
});
