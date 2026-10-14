import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

// @ts-expect-error Executable CLI module intentionally has no declaration file.
import { parseDevelopmentVerificationArgs, renderDevelopmentVerificationPlan, runDevelopmentVerificationCli } from "../../scripts/run-development-verification.mjs";

const changeSet = Object.freeze({
  base: "feature-base",
  dirty: true,
  head: "a".repeat(40),
  paths: Object.freeze(["docs/development/verification.md"]),
});

const plan = Object.freeze({
  ...changeSet,
  candidate_requirements: Object.freeze(["pnpm release-hardening:gate"]),
  commands: Object.freeze([
    Object.freeze({
      args: Object.freeze([
        "scripts/quality/development-verification/check-diff.mjs",
        "--base",
        "feature-base",
      ]),
      executable: "node",
      id: "git-diff-check",
      reasons: Object.freeze(["documentation:docs/development/verification.md"]),
    }),
  ]),
  escalation: "NONE",
  mode: "task",
  runtime_change: false,
  scopes: Object.freeze(["documentation"]),
});

const repositoryRoot = resolve(import.meta.dirname, "../..");
const agentGuide = readFileSync(resolve(repositoryRoot, "AGENTS.md"), "utf8");
const verificationGuide = readFileSync(
  resolve(repositoryRoot, "docs/development/verification.md"),
  "utf8",
);
const readme = readFileSync(resolve(repositoryRoot, "README.md"), "utf8");

describe("development verification CLI", () => {
  it("publishes the development-only verification policy", () => {
    expect(agentGuide).toContain("pnpm verify:task");
    expect(agentGuide).toContain("smallest focused failing test");
    expect(agentGuide).toContain("Candidate");
    expect(agentGuide).toContain("Do not run full E2E");
    expect(verificationGuide).toContain("development-feedback-v1");
    expect(verificationGuide).toContain("pnpm verify:full");
    expect(verificationGuide.replace(/\s+/g, " ")).toContain(
      "not accepted as release, trusted, package, or supply-chain evidence",
    );
    expect(readme).toContain("pnpm verify:task");
  });

  it("parses an optional base and explain flag for changed modes", () => {
    expect(parseDevelopmentVerificationArgs(["task", "--base", "feature-base", "--explain"]))
      .toEqual({ base: "feature-base", explain: true, mode: "task" });
  });

  it("accepts pnpm's option separator before development verification flags", () => {
    expect(parseDevelopmentVerificationArgs(["task", "--", "--explain"]))
      .toEqual({ explain: true, mode: "task" });
  });

  it("parses a unique explicit report path and forwards it without changing the plan", async () => {
    expect(parseDevelopmentVerificationArgs(["task", "--", "--report-path", "test-results/new trial/report.json"]))
      .toEqual({ explain: false, mode: "task", reportPath: "test-results/new trial/report.json" });
    const runner=vi.fn(async()=>({local_status:"LOCAL_PASS"}));
    expect(await runDevelopmentVerificationCli(["task","--report-path","test-results/new trial/report.json"],{
      collector:async()=>changeSet,planner:()=>plan,runner,outputWriter:vi.fn(),repositoryRoot:"/repository",
    })).toBe(0);
    expect(runner).toHaveBeenCalledExactlyOnceWith(plan,{reportPath:"/repository/test-results/new trial/report.json",repositoryRoot:"/repository"});
    for(const args of [["task","--report-path"],["task","--report-path",""],["task","--report-path","--explain"],["task","--report-path","a","--report-path","b"],["task","--report-path","bad\0path"]]){
      expect(()=>parseDevelopmentVerificationArgs(args)).toThrow();
    }
  });

  it("rejects unsupported and invalid command-line arguments", () => {
    expect(() => parseDevelopmentVerificationArgs(["task", "--unknown"]))
      .toThrow("Unknown development verification option");
    expect(() => parseDevelopmentVerificationArgs(["full", "--base", "main"]))
      .toThrow("verify:full does not accept --base");
    expect(() => parseDevelopmentVerificationArgs(["task", "--base"]))
      .toThrow("Development verification base is required");
    expect(() => parseDevelopmentVerificationArgs(["task", "--explain", "--explain"]))
      .toThrow("Duplicate development verification option");
    expect(() => parseDevelopmentVerificationArgs(["unknown"]))
      .toThrow("Unknown development verification mode");
  });

  it("renders a stable escaped plan without executing or writing a report in explain mode", async () => {
    const collector = vi.fn(async () => changeSet);
    const planner = vi.fn(() => plan);
    const runner = vi.fn();
    const outputWriter = vi.fn();

    const exitCode = await runDevelopmentVerificationCli(["task", "--base", "feature-base", "--explain"], {
      collector,
      outputWriter,
      planner,
      repositoryRoot: "/repository",
      runner,
    });

    expect(exitCode).toBe(0);
    expect(collector).toHaveBeenCalledWith({ base: "feature-base", repositoryRoot: "/repository" });
    expect(planner).toHaveBeenCalledWith({ changeSet, mode: "task" });
    expect(runner).not.toHaveBeenCalled();
    expect(outputWriter).toHaveBeenCalledOnce();
    expect(outputWriter).toHaveBeenCalledWith([
      "DEVELOPMENT_VERIFICATION_PLAN mode=task escalation=NONE",
      `base=feature-base head=${"a".repeat(40)} dirty=true`,
      "paths=1 scopes=documentation",
      "path[1]=docs/development/verification.md",
      "candidate_requirements=pnpm release-hardening:gate",
      "command[1]=node scripts/quality/development-verification/check-diff.mjs --base feature-base",
      "reason[1]=documentation:docs/development/verification.md",
    ].join("\n") + "\n");
  });

  it("escapes control characters in changed paths and command reasons", () => {
    const escapedPlan = Object.freeze({
      ...plan,
      commands: Object.freeze([
        Object.freeze({ ...plan.commands[0], reasons: Object.freeze(["path:docs\r\nunsafe\tfile"]) }),
      ]),
      paths: Object.freeze(["docs/development/line\nbreak.md"]),
    });

    expect(renderDevelopmentVerificationPlan(escapedPlan)).toContain(
      "path[1]=docs/development/line\\nbreak.md",
    );
    expect(renderDevelopmentVerificationPlan(escapedPlan)).toContain(
      "reason[1]=path:docs\\r\\nunsafe\\tfile",
    );
  });

  it("maps runner statuses to shell exit codes after printing the plan", async () => {
    for (const [localStatus, expectedExitCode] of [
      ["LOCAL_PASS", 0],
      ["NO_RUNTIME_CHANGE", 0],
      ["LOCAL_FAIL", 1],
    ] as const) {
      const outputWriter = vi.fn();
      const runner = vi.fn(async () => ({ local_status: localStatus }));

      const exitCode = await runDevelopmentVerificationCli(["task"], {
        collector: async () => changeSet,
        outputWriter,
        planner: () => plan,
        repositoryRoot: "/repository",
        runner,
      });

      expect(exitCode).toBe(expectedExitCode);
      expect(runner).toHaveBeenCalledWith(plan, {
        reportPath: "/repository/test-results/development-verification/latest.json",
        repositoryRoot: "/repository",
      });
      expect(outputWriter).toHaveBeenCalledOnce();
    }
  });
});
