import { describe, expect, it } from "vitest";

import {
  findActiveMilestoneReferences,
  isHistoricalNamingPath,
} from "../../scripts/quality/repository/active-naming-policy.mjs";

describe("active capability naming policy", () => {
  it("rejects milestone paths, commands, configs, constants, and migration entrypoints", () => {
    const findings = findActiveMilestoneReferences([
      { path: "vitest.m5a-coverage.config.ts", text: "export const M5A_COVERAGE_INCLUDE = [];" },
      { path: "package.json", text: '"test:m2": "vitest run"' },
      { path: "scripts/m4/check.mjs", text: "export function runM4Gate() {}" },
      { path: "package.json", text: '"migration:scan": "node scripts/migration/self-contained-policy.mjs"' },
    ]);

    expect(findings.map(({ path }) => path)).toEqual([
      "vitest.m5a-coverage.config.ts",
      "package.json",
      "scripts/m4/check.mjs",
      "package.json",
    ]);
  });

  it("excludes only approved historical documentation", () => {
    expect(isHistoricalNamingPath("docs/superpowers/plans/2026-07-13-m2-plan.md")).toBe(true);
    expect(isHistoricalNamingPath("docs/superpowers/specs/2026-08-12-capability-semantic-naming-design.md")).toBe(true);
    expect(isHistoricalNamingPath("docs/migration/m7-completion-audit.md")).toBe(true);
    expect(isHistoricalNamingPath("docs/development/standard-pipeline-verification.md")).toBe(false);
  });
});
