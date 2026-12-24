// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { createWorkspace } from "../src/client/index.js";
import { getClient } from "../src/client/modules.js";

it("owns the conversation surface and assembles historical rows without relying on a caller-supplied panel", () => {
  const client = createWorkspace();
  expect(client.chat.Indicator).toBe(getClient().primitives.StateDot);
  expect(client.chat.Shell).toBeTypeOf("function");
  const rows = client.messages([{ id: "reply", index: 2 }, { id: "request", index: 1 }, { id: "reply", index: 2 }]);
  expect(rows.map(row => row.id)).toEqual(["request", "reply"]);
  client.dispose();
  expect(() => client.messages([])).toThrow("workspace_closed");
  expect(window).not.toHaveProperty("__ModuleLoader__");
});
