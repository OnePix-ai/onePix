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
    "apps/desktop/test/renderer-layout.electron.spec.ts",
    "tests/e2e/history-workbench.electron.spec.ts",
    "tests/fixtures/prompt.md",
    ".github/workflows/desktop-build.yml",
    "vitest.config.ts",
    "docs/quality/capability-inventory.json",
    "scripts/new-quality-tool.sh",
  ])("fails closed to Integration for unscoped executable, config, or test path %s", (path) => {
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

  it.each([
    "AGENTS.md",
    "packages/domain/AGENTS.md",
  ])("treats repository instruction file %s as operational", (path) => {
    const plan = planDevelopmentVerification({ changeSet: changeSet([path]), mode: "task" });
    expect(plan.escalation).toBe("INTEGRATION");
    expect(plan.scopes).toContain("repository-instructions");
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

  it.each([
    "README.md",
    "docs/development/verification.md",
    "docs/images/verification-flow.svg",
  ])("keeps ordinary documentation cheap for %s", (path) => {
    const plan = planDevelopmentVerification({ changeSet: changeSet([path]), mode: "task" });
    expect(plan.escalation).toBe("NONE");
    expect(plan.commands.map(({ id }: { id: string }) => id)).toEqual(["git-diff-check"]);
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
    ["scripts/run-agent-creation-gate.mjs", "pnpm agent-creation:gate"],
    ["scripts/quality/release-hardening/check.mjs", "pnpm release-hardening:gate"],
    ["scripts/run-release-hardening-gate.mjs", "pnpm release-hardening:gate"],
    ["scripts/run-release-hardening-production-scan.mjs", "pnpm release-hardening:gate"],
    ["scripts/run-release-hardening-production-scan.d.mts", "pnpm release-hardening:gate"],
    ["pnpm-lock.yaml", "pnpm supply-chain:check"],
    ["scripts/release/supply-chain.mjs", "pnpm supply-chain:check"],
    ["scripts/release/supply-chain-policy.mjs", "pnpm supply-chain:check"],
    ["scripts/verify-package.mjs", "pnpm package:current"],
    ["scripts/verify-package.runtime.mjs", "pnpm package:current"],
    ["scripts/release/package-policy.mjs", "pnpm package:current"],
    ["apps/desktop/build/after-pack.mjs", "pnpm package:current"],
    ["scripts/native-fs-guard/after-pack.mjs", "pnpm package:current"],
    ["electron-builder.release.yml", "pnpm package:current"],
    ["scripts/release/candidate.mjs", "pnpm release-hardening:gate"],
    ["scripts/release/version.mjs", "pnpm release-hardening:gate"],
  ])("maps %s to the exact explicit Candidate requirement", (path, requirement) => {
    const plan = planDevelopmentVerification({ changeSet: changeSet([path]), mode: "task" });
    expect(plan.candidate_requirements).toContain(requirement);
    expect(plan.commands.map(({ id }: { id: string }) => id)).not.toContain(requirement);
  });

  it("does not broaden the native after-pack Candidate rule to adjacent utilities", () => {
    const plan = planDevelopmentVerification({
      changeSet: changeSet(["scripts/native-fs-guard/verify.mjs"]),
      mode: "task",
    });
    expect(plan.escalation).toBe("INTEGRATION");
    expect(plan.candidate_requirements).toEqual([]);
  });

  it("rejects visual verification on unsupported platforms before returning a plan", () => {
    expect(() => planDevelopmentVerification({
      changeSet: changeSet(["resources/templates/video/basic.json"]),
      mode: "task",
      platform: "linux",
    })).toThrow(/visual-e2e.*linux|linux.*visual-e2e/iu);
  });

  it.each(["darwin", "win32"])("plans visual verification on supported platform %s", (platform) => {
    const plan = planDevelopmentVerification({
      changeSet: changeSet(["resources/templates/video/basic.json"]),
      mode: "task",
      platform,
    });
    expect(plan.commands.map(({ id }: { id: string }) => id)).toContain("visual-e2e");
    expect(DEVELOPMENT_COMMAND_CATALOG["visual-e2e"].supportedPlatforms).toEqual(["darwin", "win32"]);
    expect(Object.isFrozen(DEVELOPMENT_COMMAND_CATALOG["visual-e2e"].supportedPlatforms)).toBe(true);
  });

  it("sorts non-BMP paths by Unicode code point", () => {
    const privateUse = "docs/\uE000.md";
    const emoji = "docs/\u{1F600}.md";
    const plan = planDevelopmentVerification({
      changeSet: changeSet([emoji, privateUse]),
      mode: "task",
    });
    expect(plan.paths).toEqual([privateUse, emoji]);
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
    expect(plan.commands[0]).toMatchObject({
      args: [
        "scripts/quality/development-verification/check-diff.mjs",
        "--base",
        "origin/main",
      ],
      executable: "node",
      id: "git-diff-check",
    });
    expect(Object.isFrozen(plan.commands[0].args)).toBe(true);
    expect(Object.isFrozen(DEVELOPMENT_COMMAND_CATALOG)).toBe(true);
  });

  it.each(["-option", "base\nref", "x".repeat(1025)])(
    "rejects unsafe planned base %s",
    (base) => expect(() => planDevelopmentVerification({
      changeSet: { ...changeSet([]), base },
      mode: "task",
    })).toThrow(/base/u),
  );
});
