import { it, expect, vi } from "vitest";
import { cliCapabilities } from "../src/cli-capabilities.js";
import { createCreatorResearchCommands } from "../src/internal/utility/task-session/creation-research-commands.js";
import { desktopSearchBridge, type DesktopSearchPort } from "../src/desktop-search.js";

it("reports desktop search independently of browser access and free-standing credentials", () => {
  const input = {schema_version: 1 as const, limit: 256};
  for (const search of [true, false]) {
    const { value } = cliCapabilities(input, { render:false, credentials: true, search, fetch: !search });
    expect(value.items).toContainEqual(expect.objectContaining({id:"host.external-search", availability: search ? "ready" : "unavailable"}));
    expect(value.items).toContainEqual(expect.objectContaining({id:"host.browser-research", availability:"unavailable"}));
    expect(value.items).toContainEqual(expect.objectContaining({id:"host.web-fetch", availability: search ? "unavailable" : "ready"}));
  }
});

it("limits desktop CLI registration to web reads and shares the fetch contract with the UI", async () => {
  const creator = vi.fn(async () => null);
  const port: DesktopSearchPort = { available: async () => true, fetchAvailable: async () => true, creator };
  const bridge = desktopSearchBridge(port);
  const commands = createCreatorResearchCommands({} as never, bridge, "web");
  expect(commands.map(command => command.id)).toEqual(["web.search", "web.fetch"]);
  const ui = createCreatorResearchCommands({} as never, bridge);
  const schema = commands[1]!.inputSchema;
  expect(schema).toBe(ui.find(command => command.id === "web.fetch")!.inputSchema);
  const input = {schema_version:1, url:"https://example.org/"};
  expect(schema.parse(input)).toEqual(input);
  for (const extra of [{method:"POST"}, {headers:{}}, {url:"https://user:pass@example.org/"}, {url:"http://example.org/"}]) {
    expect(schema.safeParse({...input,...extra}).success).toBe(false);
  }
  const signal = new AbortController().signal;
  const request = {command:{id:"web.search"}} as never;
  await bridge.creator(request, "lookup", signal);
  expect(creator).toHaveBeenCalledWith(request,"lookup",signal);
  await expect(bridge.creator({command:{id:"browser.open"}} as never, "dispatch", signal)).rejects.toThrow();
  await expect(bridge.creator(request,"dispatch",AbortSignal.abort())).rejects.toThrow();
  await bridge.creator({command:{id:"web.fetch"},input} as never, "dispatch", signal);
  expect(creator).toHaveBeenCalledTimes(2);
  expect(createCreatorResearchCommands({} as never, bridge).map(command => command.id)).toContain("browser.open");
});
