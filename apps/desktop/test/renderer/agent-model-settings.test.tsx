// @vitest-environment happy-dom

import { agentAvailabilitySchema } from "@onepix/contracts";
import type { AgentCapabilityCatalogV1 } from "@onepix/agent-contracts";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentModelSettings, areAgentModelSelectionsValid } from "../../src/renderer/src/features/tasks/AgentModelSettings.js";
import {
  buildAgentModelOptionGroups,
  decodeAgentModelSelection,
  encodeAgentModelSelection,
  isAgentModelSelectionAvailable,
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

  it("excludes models that explicitly lack structured JSON from planning and text execution",()=>{
    const unsupported={...catalog[0]!,supports_structured_json:false};
    expect(buildAgentModelOptionGroups([unsupported],"text",true)).toEqual([]);
    expect(buildAgentModelOptionGroups([unsupported],"text")).toEqual([]);
    expect(isAgentModelSelectionAvailable([unsupported],{model_id:unsupported.model_id,profile_id:unsupported.profile_id,provider_id:unsupported.provider_id},"text",true)).toBe(false);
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
  it("requires an explicit compatible choice for an incompatible inherited text model",()=>{
    const unsupported={...catalog[0]!,model_id:"text-only",supports_structured_json:false};
    const availability=agentAvailabilitySchema.parse({available:true,capability_catalog:[unsupported,...catalog],capability_defaults:{text:{model_id:unsupported.model_id,profile_id:unsupported.profile_id,provider_id:unsupported.provider_id}},planning_default:{model_id:catalog[0]!.model_id,profile_id:catalog[0]!.profile_id,provider_id:catalog[0]!.provider_id}});
    if(!availability.available)throw Error("Expected fixture availability");
    expect(areAgentModelSelectionsValid(availability,undefined)).toBe(false);
    expect(areAgentModelSelectionsValid(availability,{schema_version:2,execution:{text:null}})).toBe(true);
  });

  it("shows an incompatible planning default as unavailable so Automatic can be explicitly selected",async()=>{
    const unsupported={...catalog[0]!,model_id:"auto",model_display_name:"auto",supports_structured_json:false};
    const changed=vi.fn();
    render(<AgentModelSettings availability={agentAvailabilitySchema.parse({available:true,capability_catalog:[unsupported,...catalog],capability_defaults:{},planning_default:{model_id:"auto",profile_id:unsupported.profile_id,provider_id:unsupported.provider_id}}) as Extract<import("@onepix/contracts").AgentAvailabilityV1,{available:true}>} onChange={changed}/>);
    await userEvent.click(screen.getByRole("button",{name:"Model settings"}));
    const planning=screen.getByRole("combobox",{name:/^Planning/});
    expect(planning).toHaveProperty("value",encodeAgentModelSelection({model_id:"auto",profile_id:unsupported.profile_id,provider_id:unsupported.provider_id}));
    expect(planning.getAttribute("aria-invalid")).toBe("true");
    await userEvent.selectOptions(planning,"__automatic__");
    expect(changed).toHaveBeenLastCalledWith({schema_version:2,planning:null});
  });

  it("uses a task-style collapsed summary and selects defaults on real grouped options", async () => {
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

    expect(container.querySelector("details")).toBeNull();
    const summary = screen.getByRole("button", { name: "Model settings" });
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".agent-model-settings__fields")?.hasAttribute("hidden"))
      .toBe(true);
    const chips = container.querySelectorAll(".agent-model-settings__chips span");
    expect([...chips].map((chip) => chip.textContent)).toEqual([
      "Planning · Planning model",
      "Text · Automatic",
      "Vision · Automatic",
      "Image · Image model · Portrait workflow",
      "Video · Automatic",
      "Speech · Automatic",
      "Transcription · Automatic",
    ]);

    await userEvent.click(summary);
    const planning = screen.getByRole("combobox", { name: /Planning/ });
    expect(planning.querySelector("optgroup")?.label).toBe("Studio");
    for (const select of screen.getAllByRole("combobox")) {
      expect(within(select).getByRole("option", { name: "Automatic" })).toBeDefined();
    }
    expect(within(planning).queryByRole("option", { name: /Settings default/ }))
      .toBeNull();
    expect(planning).toHaveProperty("value", encodeAgentModelSelection({
      model_id: "planning-model",
      profile_id: PROFILE_ID,
      provider_id: "studio-provider",
    }));
    expect(screen.getByRole("option", { name: "Image model · Portrait workflow" }))
      .toBeDefined();
    expect(screen.getAllByRole("combobox")).toHaveLength(7);
  });

  it("serializes explicit Automatic as V2 and restores inheritance on the exact default", async () => {
    const availability = agentAvailabilitySchema.parse({
      available: true,
      capability_catalog: catalog,
      capability_defaults: {},
      planning_default: {
        model_id: "planning-model", profile_id: PROFILE_ID, provider_id: "studio-provider",
      },
    });
    if (!availability.available) throw new Error("Expected available Agent");
    const onChange = vi.fn();
    const user = userEvent.setup();
    const view = render(
      <AgentModelSettings availability={availability} onChange={onChange} />,
    );

    await user.click(screen.getByRole("button", { name: "Model settings" }));
    const planning = screen.getByRole("combobox", { name: "Planning" });
    expect(planning).toHaveProperty("value", encodeAgentModelSelection({
      model_id: "planning-model",
      profile_id: PROFILE_ID,
      provider_id: "studio-provider",
    }));
    await user.selectOptions(planning, "__automatic__");
    expect(onChange).toHaveBeenLastCalledWith({ planning: null, schema_version: 2 });

    view.rerender(
      <AgentModelSettings
        availability={availability}
        modelOverrides={onChange.mock.calls.at(-1)![0]}
        onChange={onChange}
      />,
    );
    expect([...view.container.querySelectorAll(".agent-model-settings__chips span")]
      .map((chip) => chip.textContent)).toContain("Planning · Automatic");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Planning" }),
      encodeAgentModelSelection({
        model_id: "planning-model",
        profile_id: PROFILE_ID,
        provider_id: "studio-provider",
      }),
    );
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it("stores an execution capability as explicit Automatic instead of inheriting its default", async () => {
    const imageDefault = {
      model_id: "image-model",
      profile_id: PROFILE_ID,
      provider_id: "media-provider",
      workflow_id: "portrait-workflow",
    };
    const availability = agentAvailabilitySchema.parse({
      available: true,
      capability_catalog: catalog,
      capability_defaults: { image: imageDefault },
      planning_default: {
        model_id: "planning-model", profile_id: PROFILE_ID, provider_id: "studio-provider",
      },
    });
    if (!availability.available) throw new Error("Expected available Agent");
    const onChange = vi.fn();
    const user = userEvent.setup();
    const view = render(
      <AgentModelSettings availability={availability} onChange={onChange} />,
    );

    await user.click(screen.getByRole("button", { name: "Model settings" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Image" }), "__automatic__");
    expect(onChange).toHaveBeenLastCalledWith({
      execution: { image: null },
      schema_version: 2,
    });

    view.rerender(
      <AgentModelSettings
        availability={availability}
        modelOverrides={onChange.mock.calls.at(-1)![0]}
        onChange={onChange}
      />,
    );
    expect([...view.container.querySelectorAll(".agent-model-settings__chips span")]
      .map((chip) => chip.textContent)).toContain("Image · Automatic");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Image" }),
      encodeAgentModelSelection(imageDefault),
    );
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it("keeps a stale explicit value visible and reports it invalid", async () => {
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

    await userEvent.click(screen.getByRole("button", { name: "Model settings" }));
    const planning = screen.getByRole("combobox", { name: /Planning/ });
    expect(planning).toHaveProperty("value", encodeAgentModelSelection({
      model_id: "removed-model", profile_id: PROFILE_ID, provider_id: "studio-provider",
    }));
    expect(planning.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain("Selected model is unavailable");
  });

  it("treats Automatic planning as valid when the trusted catalog has an eligible model", async () => {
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

    await user.click(screen.getByRole("button", { name: "Model settings" }));
    const planning = screen.getByRole("combobox", { name: /Planning/ });
    expect(planning).toHaveProperty("value", "__automatic__");
    expect(planning.getAttribute("aria-invalid")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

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
      schema_version: 2,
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

  it("clears a redundant planning override when the configured default is chosen", async () => {
    const alternate = {
      ...catalog[0]!,
      alias: "Alternate",
      model_display_name: "Alternate model",
      model_id: "alternate-model",
      provider_display_name: "Alternate provider",
      provider_id: "alternate-provider",
    };
    const availability = agentAvailabilitySchema.parse({
      available: true,
      capability_catalog: [...catalog, alternate],
      capability_defaults: {},
      planning_default: {
        model_id: "planning-model", profile_id: PROFILE_ID, provider_id: "studio-provider",
      },
    });
    if (!availability.available) throw new Error("Expected available Agent");
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(
      <AgentModelSettings
        availability={availability}
        modelOverrides={{
          planning: {
            model_id: "alternate-model",
            profile_id: PROFILE_ID,
            provider_id: "alternate-provider",
          },
          schema_version: 1,
        }}
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Model settings" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Planning" }),
      encodeAgentModelSelection({
        model_id: "planning-model",
        profile_id: PROFILE_ID,
        provider_id: "studio-provider",
      }),
    );

    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
});
