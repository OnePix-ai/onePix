import { ReasoningModeSelect } from "../../src/renderer/src/features/settings/ReasoningModeSelect.js";
// @vitest-environment happy-dom

import { agentAvailabilitySchema } from "@onepix/contracts";
import type { AgentCapabilityCatalogV1 } from "@onepix/agent-contracts";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
  planning_capability: "supported",
  supports_structured_json: true,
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

  it("retains pending planning candidates and ordinary text without allowing pending planning execution", () => {
    const pending = { ...catalog[0]!, planning_capability: "unknown" as const, supports_structured_json: false };
    const selection = { model_id: pending.model_id, profile_id: pending.profile_id, provider_id: pending.provider_id };
    expect(buildAgentModelOptionGroups([pending], "text", true)[0]?.options[0]?.selection).toEqual(selection);
    expect(buildAgentModelOptionGroups([pending], "text")[0]?.options[0]?.selection).toEqual(selection);
    expect(isAgentModelSelectionAvailable([pending], selection, "text", true)).toBe(false);
    expect(isAgentModelSelectionAvailable([pending], selection, "text")).toBe(true);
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
  it("accepts an inherited plain text model independently of planning JSON readiness",()=>{
    const unsupported={...catalog[0]!,model_id:"text-only",supports_structured_json:false};
    const availability=agentAvailabilitySchema.parse({available:true,capability_catalog:[unsupported,...catalog],capability_defaults:{text:{model_id:unsupported.model_id,profile_id:unsupported.profile_id,provider_id:unsupported.provider_id}},planning_default:{model_id:catalog[0]!.model_id,profile_id:catalog[0]!.profile_id,provider_id:catalog[0]!.provider_id}});
    if(!availability.available)throw Error("Expected fixture availability");
    expect(areAgentModelSelectionsValid(availability,undefined)).toBe(true);
    expect(areAgentModelSelectionsValid(availability,{schema_version:2,execution:{text:null}})).toBe(true);
  });

  it("retains an unsupported planning default by name so Automatic can be explicitly selected",async()=>{
    const unsupported={...catalog[0]!,model_id:"auto",model_display_name:"auto",planning_capability:"unsupported",supports_structured_json:false};
    const changed=vi.fn();
    const availability = agentAvailabilitySchema.parse({available:true,capability_catalog:[unsupported,...catalog],capability_defaults:{},planning_default:{model_id:"auto",profile_id:unsupported.profile_id,provider_id:unsupported.provider_id}}) as Extract<import("@onepix/contracts").AgentAvailabilityV1,{available:true}>;
    expect(areAgentModelSelectionsValid(availability, undefined)).toBe(false);
    expect(areAgentModelSelectionsValid(availability, { schema_version: 2, planning: null })).toBe(true);
    render(<AgentModelSettings availability={availability} onChange={changed}/>);
    await userEvent.click(screen.getByRole("button",{name:"Model settings"}));
    const planning=screen.getByRole("combobox",{name:/^Planning/});
    expect(planning).toHaveProperty("value",encodeAgentModelSelection({model_id:"auto",profile_id:unsupported.profile_id,provider_id:unsupported.provider_id}));
    expect(planning.getAttribute("aria-invalid")).toBe("true");
    await userEvent.selectOptions(planning,"__automatic__");
    expect(changed).toHaveBeenLastCalledWith({schema_version:2,planning:null});
  });

  it("retains an unverified planning default by name without treating it as incompatible", async () => {
    const pending = { ...catalog[0]!, planning_capability: "unknown", supports_structured_json: false };
    const defaultSelection = { model_id: pending.model_id, profile_id: pending.profile_id, provider_id: pending.provider_id };
    const availability = agentAvailabilitySchema.parse({ available: true, capability_catalog: [pending], capability_defaults: {}, planning_default: defaultSelection });
    if (!availability.available) throw Error("Expected fixture availability");
    expect(areAgentModelSelectionsValid(availability, undefined)).toBe(true);
    expect(areAgentModelSelectionsValid(availability, { schema_version: 2, planning: null })).toBe(true);
    expect(areAgentModelSelectionsValid(availability, { schema_version: 2, planning: defaultSelection })).toBe(true);
    const onChange = vi.fn();
    const view = render(<AgentModelSettings availability={availability} onChange={onChange} />);
    expect(view.container.querySelector(".agent-model-settings__chips")?.textContent).toContain("Planning · Planning model");
    await userEvent.click(screen.getByRole("button", { name: "Model settings" }));
    const planning = screen.getByRole("combobox", { name: /^Planning/ });
    expect(planning).toHaveProperty("value", encodeAgentModelSelection(defaultSelection));
    expect(within(planning).getByRole("option", { name: "Planning model" })).toHaveProperty("disabled", false);
    expect(planning.getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByText(/first planning selection is verified automatically/i)).toBeDefined();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps verification with the expanded Planning field and clears it when the selected model changes", async () => {
    const entries = [{ ...catalog[0]!, planning_capability: "unknown" as const, supports_structured_json: false }, {
      ...catalog[0]!, model_id: "proven-model", model_display_name: "Proven model",
    }];
    const availability = { available: true as const, capability_catalog: entries, capability_defaults: {} };
    const probe = vi.fn(async () => { throw Error("connection lost"); });
    const providers = { probeModelCapabilities: probe };
    const view = render(<AgentModelSettings availability={availability} providers={providers} onChange={vi.fn()} />);
    await act(async () => { await Promise.resolve(); });
    expect(probe).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry verification" })).toBeNull();

    // Select the unverified candidate explicitly so a proven Automatic candidate
    // cannot hide a failure belonging to a different model.
    const modelOverrides = { schema_version: 2 as const, planning: {
      model_id: "planning-model", profile_id: PROFILE_ID, provider_id: "studio-provider",
    } };
    view.rerender(<AgentModelSettings availability={availability} providers={providers} modelOverrides={modelOverrides} onChange={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Model settings" }));
    const planningField = screen.getByRole("group", { name: "Planning" });
    expect((await within(planningField).findByRole("alert")).textContent).toContain("inconclusive");
    expect(within(planningField).getByRole("button", { name: "Retry verification" })).toBeDefined();
    expect(probe).toHaveBeenCalledOnce();

    await userEvent.click(screen.getByRole("button", { name: "Model settings" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry verification" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Model settings" }));
    expect(within(planningField).getByRole("alert")).toBeDefined();
    expect(probe).toHaveBeenCalledOnce();

    view.rerender(<AgentModelSettings availability={availability} providers={providers} modelOverrides={{ schema_version: 2, planning: {
      model_id: "proven-model", profile_id: PROFILE_ID, provider_id: "studio-provider",
    } }} onChange={vi.fn()} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry verification" })).toBeNull();
    expect(probe).toHaveBeenCalledOnce();
  });

  it("uses planning verification for pending screenshot input after JSON is confirmed", async () => {
    const entry = { ...catalog[0]!, image_probe_state: "unknown" as const };
    const availability = { available: true as const, capability_catalog: [entry], capability_defaults: {} };
    const probe = vi.fn(async () => { throw Error("controlled verification failure"); });
    render(<AgentModelSettings availability={availability} providers={{probeModelCapabilities:probe}} onChange={vi.fn()} />);
    expect(probe).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", {name:"Model settings"}));
    await waitFor(() => expect(probe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      profile_id: PROFILE_ID,
      model_id: "planning-model",
      probe_authorization: {allow_unknown_cost: true, max_calls: 2},
    })));
    expect(within(screen.getByRole("group", {name:"Planning"})).queryByRole("alert")).toBeNull();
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
    expect(screen.getAllByRole("combobox")).toHaveLength(8);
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

it("keeps the failed Automatic candidate visible without automatically probing every other model",async()=>{
 const entries=["first","second"].map(model_id=>({...catalog[0]!,model_id,model_display_name:model_id,planning_capability:"unknown" as const,supports_structured_json:false}));
 const availability={available:true as const,capability_catalog:entries,capability_defaults:{}};
 const proof={schema_version:1 as const,model_id:"first",profile_id:PROFILE_ID,snapshot_id:`provider_snapshot_${"a".repeat(64)}`,observation:{schema_version:1 as const,feature:"json_object" as const,source:"probe" as const,state:"unsupported" as const,reason:"unsupported-response-format" as const,execution_fingerprint:"a".repeat(64),observed_at:"2026-10-23T00:00:00.000Z"}};
 const probe=vi.fn(async()=>proof),providers={probeModelCapabilities:probe};
 const view=render(<AgentModelSettings availability={availability} providers={providers} onChange={vi.fn()}/>);
 await userEvent.click(screen.getByRole("button",{name:"Model settings"}));
 await vi.waitFor(()=>expect(probe).toHaveBeenCalledOnce());
 await vi.waitFor(()=>expect(screen.getByRole("alert").textContent).toMatch(/JSON/));
 expect(within(screen.getByRole("group",{name:"Planning"})).getByText("first",{selector:"span.quiet-text"})).toBeDefined();
 view.rerender(<AgentModelSettings availability={{...availability,capability_catalog:[{...entries[0]!,planning_capability:"unsupported"},entries[1]!]}} providers={providers} onChange={vi.fn()}/>);
 await new Promise(resolve=>setTimeout(resolve,30));
 expect(probe).toHaveBeenCalledOnce();
 expect(screen.getByRole("alert").textContent).toMatch(/JSON/);
});

it("persists task thinking intent inside the existing model settings surface", async () => {
  const availability = agentAvailabilitySchema.parse({ available: true, capability_catalog: catalog, capability_defaults: {} });
  if (!availability.available) throw Error("Expected available Agent");
  const onChange = vi.fn();
  render(<AgentModelSettings availability={availability} onChange={onChange} />);
  await userEvent.click(screen.getByRole("button", { name: "Model settings" }));
  const thinking = screen.getByRole("combobox", { name: "Thinking" });
  expect(thinking).toHaveProperty("value", "auto");
  await userEvent.selectOptions(thinking, "deep");
  expect(onChange).toHaveBeenCalledWith({ schema_version: 2, reasoning_mode: "deep" });
});

it("shows the effective provider fallback beside a deep thinking intent", async () => {
  const { model_id, profile_id, provider_id } = catalog[0]!;
  const availability = agentAvailabilitySchema.parse({
    available: true,
    capability_catalog: catalog,
    capability_defaults: {},
    planning_default: { model_id, profile_id, provider_id },
  });
  if (!availability.available) throw Error("Expected available Agent");
  render(<AgentModelSettings availability={availability} modelOverrides={{ schema_version: 2, reasoning_mode: "deep" }} onChange={vi.fn()} />);
  await userEvent.click(screen.getByRole("button", { name: "Model settings" }));
  expect(screen.getByText("Thinking is controlled by the provider default.")).toBeDefined();
});

it("shows native thinking outcomes for a task with an inherited planning model", async () => {
  const entry = {
    ...catalog[0]!,
    context_window_tokens: 8192,
    reasoning_capability: {
      schema_version: 1,
      dialect: "thinking-budget",
      json_mode: "supported",
      minimum_budget_tokens: 1024,
      maximum_budget_tokens: 16000,
    },
    planning_configurations: {
      auto: {
        state: "supported",
        execution_fingerprint: "a".repeat(64),
        reasoning_effective: { schema_version: 1, mode: "auto", effort: "high", effective: "provider-default" },
      },
      fast: {
        state: "supported",
        execution_fingerprint: "b".repeat(64),
        reasoning_effective: { schema_version: 1, mode: "fast", effort: "low", effective: "disabled" },
      },
      deep: {
        state: "supported",
        execution_fingerprint: "c".repeat(64),
        reasoning_effective: { schema_version: 1, mode: "deep", effort: "high", effective: "budget-2047" },
      },
    },
  } as const;
  const { model_id, profile_id, provider_id } = entry;
  const availability = {
    available: true as const,
    capability_catalog: [entry],
    capability_defaults: {},
    planning_default: { model_id, profile_id, provider_id },
  };
  const onChange = vi.fn();
  const view = render(<AgentModelSettings availability={availability} onChange={onChange} />);
  await userEvent.click(screen.getByRole("button", { name: "Model settings" }));
  expect(screen.getByText(/controlled by the provider default/i)).toBeDefined();

  view.rerender(<AgentModelSettings availability={availability} modelOverrides={{ schema_version: 2, reasoning_mode: "fast" }} onChange={onChange} />);
  expect(screen.getByText(/thinking will be disabled/i)).toBeDefined();

  view.rerender(<AgentModelSettings availability={availability} modelOverrides={{ schema_version: 2, reasoning_mode: "deep" }} onChange={onChange} />);
  expect(screen.getByText(/request a thinking budget of 2047 tokens/i)).toBeDefined();

  view.rerender(<AgentModelSettings availability={availability} modelOverrides={{ schema_version: 2, planning: null, reasoning_mode: "deep" }} onChange={onChange} />);
  expect(screen.getByText(/planning model onePix selects/i)).toBeDefined();
  expect(screen.queryByText(/2047 tokens/i)).toBeNull();
});

it.each([
  ["provider-default", "provider-default", /controlled by the provider default/i],
  ["disabled", "json-disabled", /JSON output requires thinking to be disabled/i],
] as const)("shows the native %s result when a declaration exists", (effect, fallback, message) => {
  const capability = { schema_version: 1 as const, dialect: "reasoning-effort" as const, json_mode: "supported" as const, efforts: ["low", "high"] as const };
  const nativeResult = { effective: { schema_version: 1 as const, mode: "deep" as const, effort: "high" as const, effective: effect, fallback } };
  render(<ReasoningModeSelect value="deep" capability={capability} {...nativeResult} onChange={vi.fn()} />);
  expect(screen.getByText(message)).toBeDefined();
});

it("shows the automatic default and declared fast and deep efforts without a native preview", () => {
  const capability = { schema_version: 1 as const, dialect: "reasoning-effort" as const, json_mode: "supported" as const, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const };
  const view = render(<ReasoningModeSelect value="auto" capability={capability} onChange={vi.fn()} />);
  expect(screen.getByText(/controlled by the provider default/i)).toBeDefined();
  view.rerender(<ReasoningModeSelect value="fast" capability={capability} onChange={vi.fn()} />);
  expect(screen.getByText(/request low thinking effort/i)).toBeDefined();
  view.rerender(<ReasoningModeSelect value="deep" capability={capability} onChange={vi.fn()} />);
  expect(screen.getByText(/request max thinking effort/i)).toBeDefined();
});
