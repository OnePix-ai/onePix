const ALL_SUPPORTED_PLATFORMS = Object.freeze(["darwin", "linux", "win32"]);
const VISUAL_SUPPORTED_PLATFORMS = Object.freeze(["darwin", "win32"]);

const command = (id, executable, args, supportedPlatforms = ALL_SUPPORTED_PLATFORMS) => Object.freeze({
  args: Object.freeze(args),
  executable,
  id,
  supportedPlatforms,
});

export const DEVELOPMENT_COMMAND_CATALOG = Object.freeze({
  "git-diff-check": command("git-diff-check", "node", [
    "scripts/quality/development-verification/check-diff.mjs",
  ]),
  "agent-skills-check": command("agent-skills-check", "pnpm", ["agent-skills:check"]),
  "media-fixtures-check": command("media-fixtures-check", "pnpm", ["media:fixtures:check"]),
  "templates-check": command("templates-check", "pnpm", ["templates:check"]),
  "workflow-compile-check": command("workflow-compile-check", "pnpm", ["workflow:compile:check"]),
  "agent-package-tests": command("agent-package-tests", "pnpm", [
    "vitest", "run", "packages/agent-contracts/test", "packages/agent-planning/test",
    "packages/agent-execution/test", "packages/agent-runtime/test",
  ]),
  "agent-renderer-tests": command("agent-renderer-tests", "pnpm", [
    "vitest", "run",
    "apps/desktop/test/renderer/agent-model-settings.test.tsx",
    "apps/desktop/test/renderer/agent-planning-connected.integration.test.tsx",
    "apps/desktop/test/renderer/agent-planning-workspace.test.tsx",
  ]),
  "agent-desktop-tests": command("agent-desktop-tests", "pnpm", [
    "vitest", "run", "apps/desktop/test/main/agent-ipc-handlers.test.ts",
    "apps/desktop/test/preload/agent-api.test.ts",
    "apps/desktop/test/utility/agent-service.test.ts",
    "apps/desktop/test/utility/agent-execution-start-port.test.ts",
    "apps/desktop/test/utility/agent-recovery.test.ts",
  ]),
  "provider-tests": command("provider-tests", "pnpm", [
    "vitest", "run", "packages/provider-adapters/test/registry.test.ts",
    "apps/desktop/test/provider-settings.test.tsx",
    "apps/desktop/test/provider-settings-service.test.ts",
    "apps/desktop/test/provider-configuration-coordinator.test.ts",
  ]),
  "deterministic-core-tests": command("deterministic-core-tests", "pnpm", ["test:deterministic-core"]),
  "typecheck": command("typecheck", "pnpm", ["typecheck"]),
  "self-contained-check": command("self-contained-check", "pnpm", ["quality:self-contained"]),
  "desktop-build": command("desktop-build", "pnpm", ["build"]),
  "renderer-layout": command("renderer-layout", "pnpm", ["test:renderer-layout"]),
  "agent-planning-e2e": command("agent-planning-e2e", "pnpm", [
    "exec", "playwright", "test", "tests/e2e/agent-planning.electron.spec.ts",
  ]),
  "provider-settings-e2e": command("provider-settings-e2e", "pnpm", [
    "exec", "playwright", "test", "tests/e2e/provider-settings.electron.spec.ts",
  ]),
  "visual-e2e": command("visual-e2e", "pnpm", ["test:visual"], VISUAL_SUPPORTED_PLATFORMS),
  "full-vitest": command("full-vitest", "pnpm", ["test"]),
  "full-e2e": command("full-e2e", "pnpm", ["test:e2e"]),
});

export const FULL_VERIFICATION_COMMAND_IDS = Object.freeze([
  "git-diff-check", "agent-skills-check", "media-fixtures-check",
  "templates-check", "workflow-compile-check", "typecheck", "full-vitest",
  "self-contained-check", "desktop-build", "renderer-layout", "full-e2e",
]);

const CANDIDATE_REQUIREMENTS = Object.freeze({
  "agent-creation-quality": "pnpm agent-creation:gate",
  "package-implementation": "pnpm package:current",
  "release-hardening": "pnpm release-hardening:gate",
  "release-implementation": "pnpm release-hardening:gate",
  "supply-chain-input": "pnpm supply-chain:check",
});

const taskCommands = Object.freeze({
  "agent-packages": ["git-diff-check", "agent-package-tests", "typecheck"],
  "agent-renderer": ["git-diff-check", "agent-renderer-tests", "typecheck", "renderer-layout"],
  "agent-desktop": ["git-diff-check", "agent-desktop-tests", "typecheck", "desktop-build", "agent-planning-e2e"],
  "provider-settings": ["git-diff-check", "provider-tests", "typecheck", "provider-settings-e2e"],
  "visual-resources": ["git-diff-check", "templates-check", "visual-e2e"],
  "deterministic-core": ["git-diff-check", "deterministic-core-tests", "typecheck"],
});

function fail(message) {
  throw new TypeError(`Development verification path ${message}`);
}

function validPath(path) {
  if (
    typeof path !== "string" || path.length === 0 || path.includes("\0") ||
    path.startsWith("/") || path.includes("\\") || path.endsWith("/") ||
    path.split("/").some((part) => part.length === 0 || part === "." || part === "..")
  ) {
    fail("must be a normalized repository-relative string");
  }
  return path;
}

function hasExtension(path, extensions) {
  return extensions.some((extension) => path.endsWith(extension));
}

function impact(rule, path, options = {}) {
  const commandIds = options.commandIds ?? ["git-diff-check"];
  return Object.freeze({
    candidateRequirements: Object.freeze(options.candidateRequirement ? [options.candidateRequirement] : []),
    commandIds: Object.freeze(commandIds),
    escalation: options.escalation ?? "NONE",
    reasons: Object.freeze(commandIds.map((id) => Object.freeze({ id, reason: `${rule}: ${path}` }))),
    runtimeChange: options.runtimeChange ?? false,
    scope: options.scope ?? rule,
  });
}

const RULES = Object.freeze([
  Object.freeze({
    id: "development-verifier",
    matches: (path) => path.startsWith("scripts/quality/development-verification/") ||
      /^tests\/contract\/development-verification-.*\.test\.ts$/u.test(path),
    options: { escalation: "INTEGRATION" },
  }),
  Object.freeze({
    id: "release-hardening",
    matches: (path) => path === "scripts/run-release-hardening-gate.mjs" ||
      /^scripts\/run-release-hardening-production-scan(?:\.d\.mts|\.mjs)$/u.test(path) ||
      path.startsWith("scripts/quality/release-hardening/"),
    options: { candidateRequirement: CANDIDATE_REQUIREMENTS["release-hardening"], escalation: "INTEGRATION" },
  }),
  Object.freeze({
    id: "agent-creation-quality",
    matches: (path) => path === "scripts/run-agent-creation-gate.mjs" ||
      path.startsWith("scripts/quality/agent-creation/"),
    options: { candidateRequirement: CANDIDATE_REQUIREMENTS["agent-creation-quality"], escalation: "INTEGRATION" },
  }),
  Object.freeze({
    id: "supply-chain-input",
    matches: (path) => path === "pnpm-lock.yaml" ||
      /^scripts\/release\/supply-chain(?:-policy)?(?:\.d\.mts|\.mjs)$/u.test(path),
    options: { candidateRequirement: CANDIDATE_REQUIREMENTS["supply-chain-input"], escalation: "INTEGRATION" },
  }),
  Object.freeze({
    id: "package-implementation",
    matches: (path) => /^scripts\/verify-package(?:\.runtime)?\.mjs$/u.test(path) ||
      /^scripts\/release\/package-policy(?:\.d\.mts|\.mjs)$/u.test(path) ||
      path === "scripts/native-fs-guard/after-pack.mjs" ||
      path.startsWith("apps/desktop/build/") || path === "apps/desktop/package.json" ||
      /^electron-builder(?:\.release)?\.yml$/u.test(path),
    options: { candidateRequirement: CANDIDATE_REQUIREMENTS["package-implementation"], escalation: "INTEGRATION" },
  }),
  Object.freeze({
    id: "release-implementation",
    matches: (path) => (path.startsWith("scripts/release/") &&
      !/^scripts\/release\/(?:supply-chain(?:-policy)?|package-policy)(?:\.d\.mts|\.mjs)$/u.test(path)) ||
      path.startsWith("packages/release/"),
    options: { candidateRequirement: CANDIDATE_REQUIREMENTS["release-implementation"], escalation: "INTEGRATION" },
  }),
  Object.freeze({
    id: "repository-instructions",
    matches: (path) => /(?:^|\/)AGENTS\.md$/u.test(path),
    options: { escalation: "INTEGRATION" },
  }),
  Object.freeze({
    id: "global-electron",
    matches: (path) => path === "playwright.config.ts" || path === "package.json" ||
      path.endsWith("/package.json") || path === "pnpm-workspace.yaml" ||
      path.startsWith("tsconfig") || path.includes("electron-builder") ||
      path.startsWith("tests/e2e/fixtures/"),
    options: { escalation: "INTEGRATION", runtimeChange: true },
  }),
  Object.freeze({
    id: "visual-resources",
    matches: (path) => path.startsWith("resources/templates/") || path.startsWith("resources/fonts/") || path.includes("visual-fixtures") || path.includes("visual-baseline"),
    options: { commandIds: taskCommands["visual-resources"], runtimeChange: true },
  }),
  Object.freeze({
    id: "provider-settings",
    matches: (path) => path.startsWith("packages/provider-adapters/") || path.includes("provider-settings") || path.includes("provider-resolution") || path.includes("provider-configuration"),
    options: { commandIds: taskCommands["provider-settings"], runtimeChange: true },
  }),
  Object.freeze({
    id: "agent-desktop",
    matches: (path) => path.startsWith("apps/desktop/src/utility/agent/") ||
      (/^apps\/desktop\/src\/(main|preload)\//u.test(path) && /agent|ipc/iu.test(path)) ||
      /\/ipc[^/]*\.[cm]?[jt]sx?$/u.test(path) ||
      path === "tests/e2e/agent-planning.electron.spec.ts",
    options: { commandIds: taskCommands["agent-desktop"], runtimeChange: true },
  }),
  Object.freeze({
    id: "agent-renderer",
    matches: (path) => (path.startsWith("apps/desktop/src/renderer/") ||
      path.startsWith("apps/desktop/test/renderer/")) &&
      (path.toLowerCase().includes("agent") || path.includes("locales/") || path.includes("i18n")),
    options: { commandIds: taskCommands["agent-renderer"], runtimeChange: true },
  }),
  Object.freeze({
    id: "agent-packages",
    matches: (path) => /^(packages\/(agent-contracts|agent-planning|agent-execution|agent-runtime)\/)/u.test(path),
    options: { commandIds: taskCommands["agent-packages"], runtimeChange: true },
  }),
  Object.freeze({
    id: "deterministic-core",
    matches: (path) => /^(packages\/(application|contracts|domain|model-ports|persistence|pipelines)\/)/u.test(path),
    options: { commandIds: taskCommands["deterministic-core"], runtimeChange: true },
  }),
  Object.freeze({
    id: "tests",
    matches: (path) => /(^|\/)(test|tests)\//u.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/u.test(path),
    options: {},
  }),
  Object.freeze({
    id: "documentation",
    matches: (path) => path.endsWith(".md") ||
      (path.startsWith("docs/") && hasExtension(path, [
        ".avif", ".gif", ".jpeg", ".jpg", ".pdf", ".png", ".svg", ".txt", ".webp",
      ])),
    options: {},
  }),
]);

export function classifyDevelopmentPath(path) {
  const validatedPath = validPath(path);
  const matches = RULES.filter((rule) => rule.matches(validatedPath));
  const specificMatch = matches.some((rule) => !["tests", "documentation"].includes(rule.id));
  const ordinaryDocumentation = matches.some((rule) => rule.id === "documentation") &&
    !matches.some((rule) => rule.id === "tests");
  if (!specificMatch && !ordinaryDocumentation) {
    matches.push(Object.freeze({
      id: "unknown-production",
      options: { escalation: "INTEGRATION", runtimeChange: true },
    }));
  }
  const impacts = matches.map((rule) => impact(rule.id, validatedPath, rule.options));
  return Object.freeze({
    candidateRequirements: Object.freeze(impacts.flatMap(({ candidateRequirements }) => candidateRequirements)),
    commandIds: Object.freeze(impacts.flatMap(({ commandIds }) => commandIds)),
    escalation: impacts.some(({ escalation }) => escalation === "INTEGRATION") ? "INTEGRATION" : "NONE",
    reasons: Object.freeze(impacts.flatMap(({ reasons }) => reasons)),
    runtimeChange: impacts.some(({ runtimeChange }) => runtimeChange),
    scope: Object.freeze(impacts.map(({ scope }) => scope)),
  });
}
