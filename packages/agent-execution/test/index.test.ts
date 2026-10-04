import { expect, it } from "vitest";

import * as publicApi from "../src/index.js";

it("keeps terminal keyed-command classification outside the package boundary", () => {
  expect(publicApi).not.toHaveProperty("AgentTerminalCommandError");
  expect(publicApi).not.toHaveProperty("isTerminalAgentCommandError");
  expect(publicApi).not.toHaveProperty("terminalAgentCommandError");
});
