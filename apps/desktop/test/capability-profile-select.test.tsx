// @vitest-environment happy-dom

import type { CapabilitySelection } from "@onepix/application";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CapabilityProfileSelect } from
  "../src/renderer/src/features/providers/CapabilityProfileSelect.js";
import {
  providerOptionKey,
} from "../src/renderer/src/features/providers/provider-option.js";
import { LocaleProvider, useI18n } from "../src/renderer/src/localization/LocaleProvider.js";

const PROFILE_A = "provider_profile_01j00000000000000000000000";
const PROFILE_B = "provider_profile_01j00000000000000000000001";

const production = Object.freeze({
  alias: "Production",
  capability: "text" as const,
  enabled: true,
  model_display_name: "model-a",
  model_id: "model-a",
  profile_id: PROFILE_A,
  provider_display_name: "OpenAI-compatible Text",
  provider_id: "openai-compatible",
  verified: true,
});
const staging = Object.freeze({
  ...production,
  alias: "Staging",
  profile_id: PROFILE_B,
});

function selection(profileId: string): CapabilitySelection {
  return {
    model_id: "model-a",
    profile_id: profileId,
    provider_id: "openai-compatible",
  };
}

afterEach(cleanup);

describe("CapabilityProfileSelect", () => {
  it("updates Chinese supplier labels on a live locale change without changing the selection", async () => {
    const changed = vi.fn();
    const selected = { ...selection(PROFILE_A), provider_id: "deepseek" };
    function LanguageSwitch() {
      const { setPreference } = useI18n();
      return <button onClick={() => void setPreference("zh-CN")}>中文</button>;
    }
    render(<LocaleProvider settings={{ get: async () => ({ ui_language: "en-US" }), update: async value => value }}>
      <LanguageSwitch />
      <CapabilityProfileSelect capability="text" entries={[{ ...production, provider_id: "deepseek", alias: "DeepSeek", provider_display_name: "DeepSeek" }, { ...staging, provider_id: "deepseek" }]} label="Supplier" onChange={changed} value={selected} />
    </LocaleProvider>);
    expect(await screen.findByRole("group", { name: "DeepSeek" })).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "中文" }));
    expect(await screen.findByRole("group", { name: "深度求索" })).toBeDefined();
    expect(screen.getByRole("group", { name: "Staging" })).toBeDefined();
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe(providerOptionKey(selected));
    expect(changed).not.toHaveBeenCalled();
  });

  it("groups same-model choices by alias or provider name with concise option labels", () => {
    expect(providerOptionKey(selection(PROFILE_A))).not.toBe(
      providerOptionKey(selection(PROFILE_B)),
    );

    const changed = vi.fn<(value: CapabilitySelection | undefined) => void>();
    const { container } = render(
      <CapabilityProfileSelect
        capability="text"
        entries={[
          production,
          {
            ...staging,
            alias: "   ",
            provider_display_name: "Fallback Provider",
            workflow_display_name: "Cinematic",
            workflow_id: "cinematic",
          },
        ]}
        label="Text provider"
        onChange={changed}
        value={selection(PROFILE_A)}
      />,
    );

    const groups = [...container.querySelectorAll("optgroup")];
    expect(groups.map((group) => group.label)).toEqual([
      "Production",
      "Fallback Provider",
    ]);
    expect(groups[0]?.querySelector("option")?.textContent).toBe("model-a");
    expect(groups[1]?.querySelector("option")?.textContent)
      .toBe("model-a · Cinematic");
  });

  it("retains ordinary text choices independently of planning JSON readiness", async () => {
    const changed = vi.fn();
    render(<CapabilityProfileSelect capability="text" entries={[{ ...production, supports_structured_json: false }, { ...staging, supports_structured_json: true }]} defaultSelection={selection(PROFILE_A)} label="Text provider" onChange={changed} value={undefined} />);
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByRole("group", { name: "Production" })).toBeDefined();
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(selection(PROFILE_A)));
    await userEvent.selectOptions(screen.getByRole("combobox"), providerOptionKey(selection(PROFILE_B)));
    expect(changed).toHaveBeenLastCalledWith(selection(PROFILE_B));
  });

  it("renders one exact option when the same model supports either requested capability", () => {
    const changed = vi.fn<(value: CapabilitySelection | undefined) => void>();
    render(
      <CapabilityProfileSelect
        capability={["image", "video"]}
        entries={[
          { ...production, capability: "image" },
          { ...production, capability: "video" },
        ]}
        label="Visual provider"
        onChange={changed}
        value={undefined}
      />,
    );

    expect(screen.getByRole("combobox", { name: "Visual provider" }).children)
      .toHaveLength(2);
  });

  it("preselects only the exact default while pristine and never selects the first entry", async () => {
    const changed = vi.fn<(value: CapabilitySelection | undefined) => void>();
    const { rerender } = render(
      <CapabilityProfileSelect
        capability="text"
        defaultSelection={selection(PROFILE_B)}
        entries={[production, staging]}
        label="Text provider"
        onChange={changed}
        value={undefined}
      />,
    );
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(selection(PROFILE_B)));

    changed.mockClear();
    rerender(
      <CapabilityProfileSelect
        capability="text"
        defaultSelection={undefined}
        entries={[production, staging]}
        label="Text provider"
        onChange={changed}
        value={undefined}
      />,
    );
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByRole("combobox", { name: "Text provider" })).toHaveProperty(
      "value",
      "",
    );
  });

  it("does not apply a refreshed default after the user clears the selection", async () => {
    const changed = vi.fn<(value: CapabilitySelection | undefined) => void>();
    const { rerender } = render(
      <CapabilityProfileSelect
        capability="text"
        defaultSelection={selection(PROFILE_A)}
        entries={[production, staging]}
        label="Text provider"
        onChange={changed}
        value={selection(PROFILE_A)}
      />,
    );
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Text provider" }),
      "",
    );
    expect(changed).toHaveBeenLastCalledWith(undefined);
    changed.mockClear();

    rerender(
      <CapabilityProfileSelect
        capability="text"
        defaultSelection={selection(PROFILE_B)}
        entries={[production, staging]}
        label="Text provider"
        onChange={changed}
        value={undefined}
      />,
    );
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(changed).not.toHaveBeenCalled();
  });

  it("clears a selected entry that disappears or becomes unavailable", async () => {
    const changed = vi.fn<(value: CapabilitySelection | undefined) => void>();
    const { rerender } = render(
      <CapabilityProfileSelect
        capability="text"
        entries={[production, staging]}
        label="Text provider"
        onChange={changed}
        value={selection(PROFILE_A)}
      />,
    );
    rerender(
      <CapabilityProfileSelect
        capability="text"
        entries={[{ ...production, enabled: false }, staging]}
        label="Text provider"
        onChange={changed}
        value={selection(PROFILE_A)}
      />,
    );
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(undefined));
    expect(changed).not.toHaveBeenCalledWith(selection(PROFILE_B));
  });
});
