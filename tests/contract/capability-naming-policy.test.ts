import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  findActiveMilestoneReferences,
  isApprovedOpaqueMilestoneMatch,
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

  it("rejects milestone camel case, Pascal case, embedded callables, and standalone prose", () => {
    const milestoneThree = ["m", "3"].join("");
    const milestoneFive = ["M", "5"].join("");
    const milestoneEight = ["M", "8"].join("");
    const findings = findActiveMilestoneReferences([
      { path: "limits.ts", text: `${milestoneThree}Limits` },
      { path: "diagnostic.ts", text: `${milestoneThree}DiagnosticSchema` },
      { path: "diagnostic-types.ts", text: `${milestoneThree.toUpperCase()}Diagnostic` },
      { path: "runner.ts", text: `run${milestoneEight}Gate` },
      { path: "README.md", text: `The ${milestoneThree.toUpperCase()} contract is active.` },
      { path: "README.md", text: `${milestoneFive} remains incomplete.` },
    ]);

    expect(findings.map(({ path }) => path)).toEqual([
      "limits.ts",
      "diagnostic.ts",
      "diagnostic-types.ts",
      "runner.ts",
      "README.md",
      "README.md",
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

  it("excludes only the exact reviewed opaque frozen identifiers", () => {
    const lockMatch = ["m", "6F1R3z8jjlf2imQHS2Qez5sjKWQzbuuhuJ"].join("");
    const fixtureMatch = ["m", "0eTP"].join("");

    expect(isApprovedOpaqueMilestoneMatch("pnpm-lock.yaml", lockMatch)).toBe(true);
    expect(isApprovedOpaqueMilestoneMatch(
      "tests/fixtures/compatibility/templates/projection-cases.json",
      fixtureMatch,
    )).toBe(true);
    expect(isApprovedOpaqueMilestoneMatch("package.json", lockMatch)).toBe(false);
    expect(isApprovedOpaqueMilestoneMatch("pnpm-lock.yaml", `${lockMatch}x`)).toBe(false);
    expect(isApprovedOpaqueMilestoneMatch(
      "tests/fixtures/compatibility/templates/other.json",
      fixtureMatch,
    )).toBe(false);

    const forbiddenMilestone = ["M", "5"].join("");
    expect(findActiveMilestoneReferences([{
      path: "pnpm-lock.yaml",
      text: `${lockMatch} ${forbiddenMilestone}`,
    }])).toEqual([{ match: ` ${forbiddenMilestone}`, path: "pnpm-lock.yaml" }]);
  });

  it("keeps genuine milestone names visible in files with an approved format or fixture", () => {
    const milestone = ["M", "5"].join("");
    const guide = "docs/user-guide/onePix-User-Guide-EN.md";
    const fixture = "packages/provider-adapters/test/http-transport.test.ts";
    expect(findActiveMilestoneReferences([
      { path: guide, text: `MP3, WAV, and ${["M", "4A"].join("")}; ${milestone}` },
      { path: fixture, text: `${["m", "2BKK"].join("")} ${milestone}` },
    ])).toEqual([
      { path: guide, match: ` ${milestone}` },
      { path: fixture, match: ` ${milestone}` },
    ]);
  });

  it("distinguishes approved model IDs and audio format notes from milestone names in the same text", () => {
    const suffix = ["-M", "4"].join("");
    const model = "MiniMax" + suffix;
    const audio = [" M", "4A"].join("");
    const path = "packages/provider-adapters/src/llm/catalog.ts";
    const guide = "skills/onepix-cli-dev/references/requests.md";
    expect(findActiveMilestoneReferences([
      { path, text: `"MiniMax/${model}"` },
      { path: guide, text: `WAV/MP3/${audio.trim()} files. Qwen3-ASR excludes${audio}.` },
    ])).toEqual([]);
    expect(findActiveMilestoneReferences([
      { path, text: `"${model}", "deploy${suffix}"` },
      { path, text: `"unreviewed${model}"` },
      { path, text: `"${model}-phase"` },
      { path: guide, text: `Qwen3-ASR excludes${audio}. See${audio}` },
      { path: guide, text: `directory/${audio.trim()} files` },
    ])).toEqual([
      { path, match: suffix }, { path, match: suffix }, { path, match: suffix },
      { path: guide, match: audio },
      { path: guide, match: "/" + audio.trim() },
    ]);
  });

  it("contains no active milestone or migration entrypoint names", async () => {
    const repositoryRoot = resolve(import.meta.dirname, "../..");

    await expect(scanActiveCapabilityNames(repositoryRoot)).resolves.toEqual([]);
  }, 60_000);

  it.each([
    ["7kYdkHLChibeZaMIf97emtcgcM", "5XbSeUpk2KMRsdCBJWB0NU074gSENezczWIRQ2cYBzaNnfEUwtJGXiVnjKqQ=="],
    ["XpwB8W0w/MHqNGL30BEoqzaGRA0wYiVl+F+pVcEH2EvIy2sAfe46kw66vRA/m", "7JtYuYGtdrvXRUz91FbVJ08Xw=="],
    ["4LT7Hgx42F+5ZTJwf3wHASX/W/i75ZRwpKLi22Ebs8TFqM", "7Z7xSv/mePAWIJAffbNqQ7qsOYpcCB8rEJWhKe3A=="],
    ["azSNOM5duU5c1ZiwHRr18a5i9dPMUaRbTiYnQB/kUn19uz6JjyLoKHG2gIcbzoHcE+X7gM", "9W+/V4bzH4jYzTMA=="],
  ])("allows the reviewed native or agent digest %s only in an exact lockfile integrity field", (start, end) => {
    const path = "pnpm-lock.yaml";
    const digest = start + end;
    const text = `    resolution: {integrity: sha512-${digest}}`;
    expect(findActiveMilestoneReferences([{ path, text }])).toEqual([]);
    expect(findActiveMilestoneReferences([
      { path: "other.yaml", text },
      { path, text: `    name: ${digest}` },
      { path, text: text.replace(start, "Z" + start.slice(1)) },
      { path, text: `${text}\n    name: ${["M", "5"].join("")}` },
    ])).toHaveLength(4);
  });

  it.each([
    ["sM", "0S7B7XLXjKGzXxMDVFg7uEn706niAtyYovKbyq1oT9YwDcly721"].join(""),
    ["kM", "2Iry0G9hpr7"].join(""),
    ["bM", "8VfEQdmSMqcImWeeRbHwZjBjIFki"].join(""),
    ["yM", "4KPDFBwas08BgEob6Jw"].join(""),
    ["gM", "6FBxavitj7KaDq"].join(""),
    ["qM", "9BbEyacZcqIkP"].join(""),
    ["gM", "3WhchDElcfyo1x53pAeiSYzGgjzfiXiCtkuQ"].join(""),
    ["/M", "4YEgaLQTrkUw5H5r17Qni4bUVTlz8s"].join(""),
  ])("recognizes only the exact reviewed package-integrity substring %s", integrityMatch => {
    expect(isApprovedOpaqueMilestoneMatch("pnpm-lock.yaml", integrityMatch)).toBe(true);
    expect(isApprovedOpaqueMilestoneMatch("package.json", integrityMatch)).toBe(false);
    expect(isApprovedOpaqueMilestoneMatch("pnpm-lock.yaml", `${integrityMatch}x`)).toBe(false);
    const semanticName = ["M", "5"].join("");
    expect(findActiveMilestoneReferences([{
      path: "pnpm-lock.yaml", text: `${integrityMatch} ${semanticName}`,
    }])).toEqual([{ path: "pnpm-lock.yaml", match: ` ${semanticName}` }]);
  });
});
