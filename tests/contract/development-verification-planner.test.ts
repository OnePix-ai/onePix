import { describe, expect, it } from "vitest";

// @ts-expect-error Executable quality module intentionally has no declaration file.
import { DEVELOPMENT_COMMAND_CATALOG } from "../../scripts/quality/development-verification/impact-map.mjs";
// @ts-expect-error Executable quality module intentionally has no declaration file.
import { planDevelopmentVerification } from "../../scripts/quality/development-verification/planner.mjs";

const changeSet = (paths: string[]) => ({
  base: "origin/main",
  dirty: true,
  head: "a".repeat(40),
  paths,
});

describe("development verification planner", () => {
  it.each([
    {
      path: "docs/development/verification.md",
      commands: ["git-diff-check"],
      scopes: ["documentation"],
    },
    {
      path: "packages/agent-planning/src/coordinator.ts",
      commands: ["git-diff-check", "agent-package-tests", "typecheck"],
      scopes: ["agent-packages"],
    },
    {
      path: "apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx",
      commands: ["git-diff-check", "agent-renderer-tests", "typecheck", "renderer-layout"],
      scopes: ["agent-renderer"],
    },
    {
      path: "apps/desktop/src/utility/agent/service.ts",
      commands: ["git-diff-check", "agent-desktop-tests", "typecheck", "desktop-build", "agent-planning-e2e"],
      scopes: ["agent-desktop"],
    },
    {
      path: "apps/desktop/src/main/provider-settings-service.ts",
      commands: ["git-diff-check", "provider-tests", "typecheck", "provider-settings-e2e"],
      scopes: ["provider-settings"],
    },
    {
      path: "resources/templates/video/basic.json",
      commands: ["git-diff-check", "templates-check", "visual-e2e"],
      scopes: ["visual-resources"],
    },
    {
      path: "packages/contracts/src/agent.ts",
      commands: ["git-diff-check", "deterministic-core-tests", "typecheck"],
      scopes: ["deterministic-core"],
    },
  ])("selects reviewed checks for $path", ({ path, commands, scopes }) => {
    const plan = planDevelopmentVerification({ changeSet: changeSet([path]), mode: "task" });
    expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual(commands);
    expect(plan.scopes).toEqual(scopes);
    expect(plan.commands.every(({ reasons }: { reasons: string[] }) => reasons.length > 0)).toBe(true);
  });

  it("deduplicates shared checks and keeps all reasons", () => {
    const plan = planDevelopmentVerification({
      changeSet: changeSet([
        "packages/agent-planning/src/coordinator.ts",
        "packages/agent-contracts/src/session.ts",
      ]),
      mode: "task",
    });
    expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual([
      "git-diff-check",
      "agent-package-tests",
      "typecheck",
    ]);
    expect(plan.commands.find(({ id }: { id: string }) => id === "typecheck")?.reasons).toHaveLength(2);
  });

  it("merges every matching impact instead of stopping at the first rule", () => {
    const plan = planDevelopmentVerification({
      changeSet: changeSet(["apps/desktop/src/utility/agent/provider-resolution.ts"]),
      mode: "task",
    });
    expect(plan.scopes).toEqual(["agent-desktop", "provider-settings"]);
    expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual([
      "git-diff-check", "agent-desktop-tests", "provider-tests", "typecheck",
      "desktop-build", "agent-planning-e2e", "provider-settings-e2e",
    ]);
  });

  it("escalates global Electron, selector, and unknown production changes", () => {
    for (const path of [
      "playwright.config.ts",
      "scripts/quality/development-verification/planner.mjs",
      "apps/desktop/src/new-unknown-boundary.ts",
    ]) {
      const plan = planDevelopmentVerification({ changeSet: changeSet([path]), mode: "task" });
      expect(plan.escalation).toBe("INTEGRATION");
      expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual([
        "git-diff-check",
        "agent-skills-check",
        "media-fixtures-check",
        "templates-check",
        "workflow-compile-check",
        "typecheck",
        "full-vitest",
        "self-contained-check",
        "desktop-build",
        "renderer-layout",
        "full-e2e",
      ]);
    }
  });

  it.each([
    "packages/agent-planning/package.json",
    "tests/e2e/fixtures/render-window-electron-main.ts",
    "tests/contract/development-verification-runner.test.ts",
  ])("escalates %s as a verification-wide change", (path) => {
    const plan = planDevelopmentVerification({ changeSet: changeSet([path]), mode: "task" });
    expect(plan.escalation).toBe("INTEGRATION");
    expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual([
      "git-diff-check",
      "agent-skills-check",
      "media-fixtures-check",
      "templates-check",
      "workflow-compile-check",
      "typecheck",
      "full-vitest",
      "self-contained-check",
      "desktop-build",
      "renderer-layout",
      "full-e2e",
    ]);
  });

  it("reports Candidate requirements without launching Candidate commands", () => {
    const plan = planDevelopmentVerification({
      changeSet: changeSet(["scripts/quality/release-hardening/check.mjs"]),
      mode: "task",
    });
    expect(plan.candidate_requirements).toEqual(["pnpm release-hardening:gate"]);
    expect(plan.commands.some(({ id }: { id: string }) => id.includes("release-hardening"))).toBe(false);
  });

  it.each([
    ["scripts/quality/agent-creation/check.mjs", "pnpm agent-creation:gate"],
    ["scripts/quality/release-hardening/check.mjs", "pnpm release-hardening:gate"],
    ["pnpm-lock.yaml", "pnpm supply-chain:check"],
  ])("maps %s to the exact explicit Candidate requirement", (path, requirement) => {
    const plan = planDevelopmentVerification({ changeSet: changeSet([path]), mode: "task" });
    expect(plan.candidate_requirements).toContain(requirement);
    expect(plan.commands.map(({ id }: { id: string }) => id)).not.toContain(requirement);
  });

  it("uses the exact Integration catalog for full mode", () => {
    const plan = planDevelopmentVerification({ changeSet: changeSet([]), mode: "full" });
    expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual([
      "git-diff-check",
      "agent-skills-check",
      "media-fixtures-check",
      "templates-check",
      "workflow-compile-check",
      "typecheck",
      "full-vitest",
      "self-contained-check",
      "desktop-build",
      "renderer-layout",
      "full-e2e",
    ]);
    expect(Object.isFrozen(DEVELOPMENT_COMMAND_CATALOG)).toBe(true);
  });
});
