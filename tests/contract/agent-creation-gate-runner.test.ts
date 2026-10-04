import { describe, expect, it } from "vitest";

import {
  AGENT_CREATION_GATE_COMMANDS,
  runAgentCreationGate,
} from "../../scripts/quality/agent-creation/check.mjs";

const expectedCommands = [
  "pnpm typecheck",
  "pnpm test:deterministic-core",
  "pnpm release-hardening:gate",
  "pnpm agent-skills:check",
  "pnpm agent-creation:evaluate",
  "pnpm agent-creation:scan",
  "pnpm exec playwright test tests/e2e/agent-planning.electron.spec.ts",
  "pnpm package:current && node scripts/quality/agent-creation/package-evidence.mjs",
  "pnpm supply-chain:check && node scripts/quality/agent-creation/supply-chain-evidence.mjs",
  "node scripts/quality/agent-creation/audit.mjs",
] as const;

describe("agent-creation gate runner", () => {
  it("runs the exact reviewed ten-phase sequence", () => {
    expect(AGENT_CREATION_GATE_COMMANDS).toEqual(expectedCommands);
  });

  it("stops at the first failed phase", async () => {
    const calls: string[] = [];
    const result = await runAgentCreationGate({
      run: async (command) => {
        calls.push(command);
        return command === expectedCommands[3] ? 7 : 0;
      },
    });

    expect(calls).toEqual(expectedCommands.slice(0, 4));
    expect(result).toEqual({
      local_status: "LOCAL_FAIL",
      phases: expectedCommands.slice(0, 4).map((command, index) => ({
        command,
        exitCode: index === 3 ? 7 : 0,
      })),
      schema_version: 1,
    });
  });
});
