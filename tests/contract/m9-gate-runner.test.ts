import { describe, expect, it } from "vitest";

import { M9_GATE_COMMANDS, runM9Gate } from "../../scripts/m9/check.mjs";

const expectedCommands = [
  "pnpm typecheck",
  "pnpm test:deterministic-core",
  "pnpm release-hardening:gate",
  "pnpm agent-skills:check",
  "pnpm m9:evaluate",
  "pnpm m9:scan",
  "pnpm test:e2e -- agent-planning.electron.spec.ts",
  "pnpm package:current && node scripts/m9/package-evidence.mjs",
  "pnpm supply-chain:check && node scripts/m9/supply-chain-evidence.mjs",
  "node scripts/m9/audit.mjs",
] as const;

describe("M9 gate runner", () => {
  it("runs the exact reviewed ten-phase sequence", () => {
    expect(M9_GATE_COMMANDS).toEqual(expectedCommands);
  });

  it("stops at the first failed phase", async () => {
    const calls: string[] = [];
    const result = await runM9Gate({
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
