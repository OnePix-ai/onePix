import { describe, expect, it } from "vitest";

import { M9_GATE_COMMANDS } from "../../scripts/m9/check.mjs";

describe("M9 gate runner", () => {
  it("ends the gate with the audit command", () => {
    expect(M9_GATE_COMMANDS.at(-1)).toBe("node scripts/m9/audit.mjs");
  });

  it("includes typecheck, m8 gate, evaluation, scan, e2e, and supply chain", () => {
    expect(M9_GATE_COMMANDS).toContain("pnpm typecheck");
    expect(M9_GATE_COMMANDS).toContain("pnpm m8:gate");
    expect(M9_GATE_COMMANDS).toContain("pnpm m9:evaluate");
    expect(M9_GATE_COMMANDS).toContain("pnpm m9:scan");
    expect(M9_GATE_COMMANDS).toContain("pnpm package:current");
    expect(M9_GATE_COMMANDS).toContain("pnpm supply-chain:check");
  });
});
