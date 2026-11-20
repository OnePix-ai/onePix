// @vitest-environment happy-dom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import type { CliSkillStatus } from "@onepix/contracts";

import { CliSkillSettings } from "../../src/renderer/src/features/settings/CliSkillSettings.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

type CliSkillApi = NonNullable<Window["onePix"]["cliSkill"]>;
const doubao = { id: "doubao", label: "豆包", installed: false, can_install: false } as const;

afterEach(cleanup);

function renderCliSkill(agents: CliSkillStatus["agents"]) {
  const install = vi.fn<CliSkillApi["install"]>().mockResolvedValue({ installed: ["codex"] });
  const download = vi.fn<CliSkillApi["download"]>().mockResolvedValue({ saved: true });
  const api: CliSkillApi = { status: async () => ({ mode: "packaged", agents }), install, download };
  render(
    <LocaleProvider settings={{ get: async () => ({}), update: async value => value }} systemLanguages={["en-US"]}>
      <CliSkillSettings api={api} />
    </LocaleProvider>,
  );
  return { download, install, user: userEvent.setup() };
}

it("lists only one-click targets and installs the selected Agent", async () => {
  const { install, user } = renderCliSkill([doubao, { id: "codex", label: "Codex", installed: false }]);
  await user.click(screen.getByRole("button", { name: "Install" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Install CLI Skill" }));
  const codex = await dialog.findByRole("checkbox", { name: "Codex" });
  expect(dialog.queryByText("豆包")).toBeNull();

  await user.click(codex);
  await user.click(dialog.getByRole("button", { name: "Install for selected agents" }));
  expect(install).toHaveBeenCalledExactlyOnceWith(["codex"]);
  expect(await screen.findByText("CLI Skill installed.")).toBeTruthy();
});

it("shows the empty state for manual-import Agents and keeps ZIP download available", async () => {
  const { download, install, user } = renderCliSkill([doubao]);
  await user.click(screen.getByRole("button", { name: "Install" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Install CLI Skill" }));
  expect(await dialog.findByText("No supported agents were detected. Download the Skill to install it manually.")).toBeTruthy();
  expect(dialog.queryByRole("checkbox")).toBeNull();
  expect(dialog.queryByRole("button", { name: "Install for selected agents" })).toBeNull();
  expect(install).not.toHaveBeenCalled();

  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "Download" }));
  expect(download).toHaveBeenCalledOnce();
  expect(await screen.findByText("CLI Skill package saved.")).toBeTruthy();
});
