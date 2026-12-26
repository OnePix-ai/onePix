// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { finishRegistration, packages } from "../src/client/registration.js";

const workspacePlugins = ["@deepseek-ai/dsh-client-shortcuts", ...[
  "conversation",
  "input-trigger",
  "layout",
  "primitives",
  "renderer",
  "secret-mask",
  "settings-general",
  "sidebar",
  "slots",
  "theme",
].map(name => "@deepseek-ai/dsh-client-ui-" + name)];

it("admits only the DSH client plugins used by the onePix workspace", () => {
  expect(Object.values(packages).sort()).toEqual(workspacePlugins);
});

it("rejects account, sign-in, remote access and plugin management before registration", async () => {
  const loader = Reflect.get(window, "__ModuleLoader__") as {
    load(plugin: { id: string; factory(): void }): void;
  };
  const factory = vi.fn();
  for (const id of [
    "@deepseek-ai/dsh-client-ui-shortcuts",
    "@deepseek-ai/dsh-client-ui-settings-account",
    "@deepseek-ai/dsh-client-ui-account-notifications",
    "@deepseek-ai/dsh-client-ui-connector-account",
    "@deepseek-ai/dsh-client-ui-plugin-manager",
    "@deepseek-ai/dsh-api-remote-access",
    "@deepseek-ai/dsh-deepseek-account",
  ]) {
    expect(() => loader.load({ id, factory }), id).toThrow("client_module_unavailable");
  }
  await import("../src/client/modules.js");
  expect(window).not.toHaveProperty("__ModuleLoader__");
  const registered = Array.from(finishRegistration().values(), entry => entry.id);
  expect([...new Set(registered)].sort()).toEqual(Object.values(packages).sort());
  expect(factory).not.toHaveBeenCalled();
});
