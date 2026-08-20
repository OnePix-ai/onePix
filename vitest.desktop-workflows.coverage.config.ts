import { defineConfig } from "vitest/config";

export const DESKTOP_WORKFLOWS_COVERAGE_INCLUDE = Object.freeze([
  "apps/desktop/src/renderer/src/**/*.ts",
  "apps/desktop/src/renderer/src/**/*.tsx",
]);

export const DESKTOP_WORKFLOWS_COVERAGE_EXCLUDE = Object.freeze([
  "**/*.d.ts",
]);

export const DESKTOP_WORKFLOWS_COVERAGE_THRESHOLDS = Object.freeze({
  branches: 60,
  lines: 70,
});

export const DESKTOP_WORKFLOWS_COVERAGE_TESTS = Object.freeze([
  "apps/desktop/test/action-transfer-request.test.ts",
  "apps/desktop/test/asset-create-request.test.ts",
  "apps/desktop/test/batch-create-request.test.ts",
  "apps/desktop/test/cache-settings.test.tsx",
  "apps/desktop/test/capability-profile-select.test.tsx",
  "apps/desktop/test/digital-human-request.test.ts",
  "apps/desktop/test/history-controller.test.ts",
  "apps/desktop/test/history-workbench.test.tsx",
  "apps/desktop/test/image-to-video-request.test.ts",
  "apps/desktop/test/locale-provider.test.tsx",
  "apps/desktop/test/localization.test.ts",
  "apps/desktop/test/provider-settings.test.tsx",
  "apps/desktop/test/renderer-app.test.tsx",
  "apps/desktop/test/renderer-localization.test.tsx",
  "apps/desktop/test/renderer/agent-planning-workspace.test.tsx",
  "apps/desktop/test/renderer/focus-drawer.test.tsx",
  "apps/desktop/test/renderer/knowledge-workbench.test.tsx",
  "apps/desktop/test/renderer/library-workbench.test.tsx",
  "apps/desktop/test/renderer/memory-workbench.test.tsx",
  "apps/desktop/test/renderer/new-task-workspace.test.tsx",
  "apps/desktop/test/renderer/project-action-menu.test.tsx",
  "apps/desktop/test/renderer/project-file-tree.test.tsx",
  "apps/desktop/test/renderer/project-sidebar.test.tsx",
  "apps/desktop/test/renderer/settings-provider.test.tsx",
  "apps/desktop/test/renderer/skill-workbench.test.tsx",
  "apps/desktop/test/renderer/task-resource-status.test.tsx",
  "apps/desktop/test/renderer/theme-provider.test.tsx",
  "apps/desktop/test/renderer/workspace-context-panel.test.tsx",
  "apps/desktop/test/renderer/workspace-navigation.test.tsx",
  "apps/desktop/test/renderer/workspace-shell.test.tsx",
  "apps/desktop/test/renderer/workspace-state.test.ts",
  "apps/desktop/test/template-entry.test.tsx",
  "apps/desktop/test/update-status.test.tsx",
  "apps/desktop/test/voice-select.test.tsx",
]);

export default defineConfig({
  server: { host: "127.0.0.1" },
  test: {
    coverage: {
      enabled: true,
      exclude: [...DESKTOP_WORKFLOWS_COVERAGE_EXCLUDE],
      include: [...DESKTOP_WORKFLOWS_COVERAGE_INCLUDE],
      provider: "v8",
      reporter: ["text", "json", "json-summary"],
      reportsDirectory: "coverage/desktop-workflows",
      thresholds: DESKTOP_WORKFLOWS_COVERAGE_THRESHOLDS,
    },
    include: [...DESKTOP_WORKFLOWS_COVERAGE_TESTS],
    passWithNoTests: false,
    testTimeout: 20_000,
  },
});
