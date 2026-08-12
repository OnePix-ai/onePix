import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  findActiveMilestoneReferences,
  isHistoricalNamingPath,
  scanActiveCapabilityNames,
} from "../../scripts/quality/repository/active-naming-policy.mjs";

describe("active capability naming policy", () => {
  it("rejects milestone paths, commands, configs, constants, and migration entrypoints", () => {
    const milestoneFiveA = ["m", "5a"].join("");
    const milestoneFour = ["m", "4"].join("");
    const milestoneTwo = ["m", "2"].join("");
    const milestoneSix = ["m", "6"].join("");
    const migrationScan = ["migration", "scan"].join(":");
    const findings = findActiveMilestoneReferences([
      {
        path: `vitest.${milestoneFiveA}-coverage.config.ts`,
        text: `export const ${milestoneFiveA.toUpperCase()}_COVERAGE_INCLUDE = [];`,
      },
      { path: "package.json", text: `"test:${milestoneTwo}": "vitest run"` },
      { path: `scripts/${milestoneFour}/check.mjs`, text: "export function runGate() {}" },
      { path: "schema.json", text: `{"${milestoneSix}_sha256":"${"a".repeat(64)}"}` },
      {
        path: "package.json",
        text: `"${migrationScan}": "node scripts/${"migration"}/self-contained-policy.mjs"`,
      },
    ]);

    expect(findings.map(({ path }) => path)).toEqual([
      `vitest.${milestoneFiveA}-coverage.config.ts`,
      "package.json",
      `scripts/${milestoneFour}/check.mjs`,
      "schema.json",
      "package.json",
    ]);
  });

  it("excludes only approved historical documentation", () => {
    const milestoneTwo = ["m", "2"].join("");
    const milestoneSeven = ["m", "7"].join("");
    expect(isHistoricalNamingPath(`docs/superpowers/plans/2026-07-13-${milestoneTwo}-plan.md`)).toBe(true);
    expect(isHistoricalNamingPath("docs/superpowers/specs/2026-08-12-capability-semantic-naming-design.md")).toBe(true);
    expect(isHistoricalNamingPath(`docs/migration/${milestoneSeven}-completion-audit.md`)).toBe(true);
    expect(isHistoricalNamingPath("docs/migration/migration-completion-cleanup-audit.md")).toBe(true);
    expect(isHistoricalNamingPath("docs/development/standard-pipeline-verification.md")).toBe(false);
  });

  it("contains no active milestone or migration entrypoint names", async () => {
    const repositoryRoot = resolve(import.meta.dirname, "../..");

    await expect(scanActiveCapabilityNames(repositoryRoot)).resolves.toEqual([]);
  }, 60_000);
});
