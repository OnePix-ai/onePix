import { it, expect, vi } from "vitest";
import { cliCapabilities } from "../src/cli-capabilities.js";
import { createCreatorResearchCommands } from "../src/internal/utility/task-session/creation-research-commands.js";
import { desktopSearchBridge, type DesktopSearchPort } from "../src/desktop-search.js";

it("reports desktop search independently of browser access and free-standing credentials", () => {
  const input = {schema_version: 1 as const, limit: 256};
  for (const search of [true, false]) {
    const { value } = cliCapabilities(input, { render:false, credentials: true, search });
    expect(value.items).toContainEqual(expect.objectContaining({id:"host.external-search", availability: search ? "ready" : "unavailable"}));
    expect(value.items).toContainEqual(expect.objectContaining({id:"host.browser-research", availability:"unavailable"}));
  }
});

it("limits command registration and invocation to authorized web.search operations", async () => {
  const creator = vi.fn(async () => null);
  const port: DesktopSearchPort = { available: async () => true, creator };
  const bridge = desktopSearchBridge(port);
  const commands = createCreatorResearchCommands({} as never, bridge, "web.search");
  expect(commands.map(command => command.id)).toEqual(["web.search"]);
  const signal = new AbortController().signal;
  const request = {command:{id:"web.search"}} as never;
  await bridge.creator(request, "lookup", signal);
  expect(creator).toHaveBeenCalledWith(request,"lookup",signal);
  await expect(bridge.creator({command:{id:"browser.open"}} as never, "dispatch", signal)).rejects.toThrow();
  await expect(bridge.creator(request,"dispatch",AbortSignal.abort())).rejects.toThrow();
  expect(creator).toHaveBeenCalledTimes(1);
  expect(createCreatorResearchCommands({} as never, bridge).map(command => command.id)).toContain("browser.open");
});
