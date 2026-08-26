// @vitest-environment happy-dom

import type { AgentSkillReferenceV1 } from "@onepix/agent-contracts";
import type { RendererLibraryPageV1 } from "@onepix/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { AgentSkillPicker } from
  "../../src/renderer/src/features/tasks/AgentSkillPicker.js";

const NOW = "2026-08-26T12:00:00.000Z";
const ACTIVE_SKILLS: RendererLibraryPageV1 = {
  items: [{
    display_name: "Brand tone",
    id: "skill.brand-tone",
    kind: "skill",
    origin: "human-created",
    revision: 2,
    schema_version: 1,
    scope: { kind: "global" },
    status: "active",
    skill_reference: { id: "brand-tone", version: "1.2.0" },
    updated_at: NOW,
    version: "1.2.0",
  }, {
    display_name: "Shot rhythm",
    id: "skill.shot-rhythm",
    kind: "skill",
    origin: "packaged",
    revision: 0,
    schema_version: 1,
    scope: { kind: "global" },
    status: "active",
    skill_reference: { id: "shot-rhythm", version: "2.0.0" },
    updated_at: NOW,
    version: "2.0.0",
  }],
  schema_version: 1,
  total: 2,
};

afterEach(cleanup);

function renderPicker(
  list: OnePixApi["library"]["list"],
  initial: readonly AgentSkillReferenceV1[] = [],
) {
  const validity: boolean[] = [];
  function Host(): React.JSX.Element {
    const [selected, setSelected] = useState(initial);
    return (
      <AgentSkillPicker
        libraryApi={{ list }}
        onChange={setSelected}
        onValidityChange={(valid) => validity.push(valid)}
        selected={selected}
      />
    );
  }
  return { validity, ...render(<Host />) };
}

describe("AgentSkillPicker", () => {
  it("loads one active Skill page on demand and preserves exact multi-selection", async () => {
    const list = vi.fn<OnePixApi["library"]["list"]>(async () => ACTIVE_SKILLS);
    const user = userEvent.setup();
    const { container } = renderPicker(list);

    expect(list).not.toHaveBeenCalled();
    const toggle = screen.getByRole("button", { name: "Add Skill" });
    await user.click(toggle);
    await waitFor(() => expect(list).toHaveBeenCalledWith({
      kind: "skill",
      limit: 100,
      offset: 0,
      status: "active",
    }));
    const picker = await screen.findByRole("group", { name: "Skill picker" });
    await user.click(within(picker).getByRole("checkbox", { name: /Shot rhythm/ }));
    await user.click(within(picker).getByRole("checkbox", { name: /Brand tone/ }));

    expect([...container.querySelectorAll(".agent-skill-tag")].map((tag) => tag.textContent))
      .toEqual(["Shot rhythm · 2.0.0", "Brand tone · 1.2.0"]);
    await user.click(toggle);
    expect(screen.queryByRole("group", { name: "Skill picker" })).toBeNull();
    await user.click(toggle);
    expect(await screen.findByRole("checkbox", { name: /Shot rhythm/ }))
      .toHaveProperty("checked", true);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("shows a safe localized failure and retries without exposing exception text", async () => {
    const list = vi.fn<OnePixApi["library"]["list"]>()
      .mockRejectedValueOnce(new Error("Authorization: Bearer private-token"))
      .mockResolvedValueOnce(ACTIVE_SKILLS);
    const user = userEvent.setup();
    const { container } = renderPicker(list);

    await user.click(screen.getByRole("button", { name: "Add Skill" }));
    expect((await screen.findByRole("alert")).textContent)
      .toBe("Skill library could not be loaded");
    expect(container.textContent).not.toContain("private-token");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("checkbox", { name: /Brand tone/ })).toBeDefined();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("keeps an unavailable recovered reference removable and invalid until removed", async () => {
    const list = vi.fn<OnePixApi["library"]["list"]>(async () => ACTIVE_SKILLS);
    const user = userEvent.setup();
    const { validity } = renderPicker(list, [{ id: "retired-skill", version: "3.0.0" }]);

    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("retired-skill · 3.0.0 · Unavailable"))
      .toBeDefined();
    await waitFor(() => expect(validity.at(-1)).toBe(false));
    await user.click(screen.getByRole("button", { name: "Remove retired-skill" }));
    await waitFor(() => expect(validity.at(-1)).toBe(true));
  });

  it("shows the localized empty state for an empty active Skill library", async () => {
    const list = vi.fn<OnePixApi["library"]["list"]>(async () => ({
      items: [],
      schema_version: 1,
      total: 0,
    }));
    const user = userEvent.setup();
    renderPicker(list);

    await user.click(screen.getByRole("button", { name: "Add Skill" }));
    expect(await screen.findByText("No active Skills available")).toBeDefined();
  });

  it("ignores malformed or versionless summaries without failing the valid page", async () => {
    const list = vi.fn<OnePixApi["library"]["list"]>(async () => ({
      ...ACTIVE_SKILLS,
      items: [
        null,
        { ...ACTIVE_SKILLS.items[0], version: undefined },
        ACTIVE_SKILLS.items[1],
      ],
      total: 3,
    } as unknown as RendererLibraryPageV1));
    const user = userEvent.setup();
    renderPicker(list);

    await user.click(screen.getByRole("button", { name: "Add Skill" }));
    expect(await screen.findByRole("checkbox", { name: /Shot rhythm/ })).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /Brand tone/ })).toBeNull();
  });
});
