import { readFile, lstat } from "node:fs/promises";
import * as application from "@onepix/application";
import { expect, test } from "vitest";
import * as contracts from "@onepix/contracts";
import { ipcChannels, ipcContract, utilityCommandSchema } from "@onepix/contracts";
import { createOnePixApi } from "../src/preload/api.js";

test("the current preload and closed IPC contract expose shared resources without old writer surfaces", () => {
  let invocations = 0;
  const api = createOnePixApi({
    async invoke() {
      invocations += 1;
      throw Error("No effect expected while inspecting public surfaces");
    },
    subscribe: () => () => undefined,
  });
  expect(Object.hasOwn(api, "library")).toBe(false);
  expect(Object.hasOwn(api, "renderStyles")).toBe(false);
  expect(Object.hasOwn(api, "taskResources")).toBe(true);
  for (const channel of [
    "library:list", "library:get", "library:history", "library:pending",
    "library:mutate", "library:approve", "library:deny",
    "render-style:list", "render-style:create", "render-style:update",
    "render-style:remove", "render-style:agent-propose",
  ]) {
    expect(Object.values(ipcChannels)).not.toContain(channel);
    expect(Object.hasOwn(ipcContract, channel)).toBe(false);
  }
  expect(invocations).toBe(0);
});

test("Utility rejects retired configuration and library commands while admitting the existing shared route", () => {
  for (const type of [
    "configuration.render-style.list", "configuration.render-style.create",
    "configuration.render-style.update", "configuration.render-style.remove",
    "library.list", "library.get", "library.history", "library.pending",
    "library.mutate", "library.approve", "library.deny", "agent.render-style-propose",
  ]) {
    expect(utilityCommandSchema.options.some(option => option.shape.type.value === type)).toBe(false);
  }
  expect(utilityCommandSchema.safeParse({
    schema_version: 1,
    type: "task-resources.request",
    request_id: `task_resource_request_${"a".repeat(26)}`,
    operation_id: "resource_operation_current_resource_read",
    timestamp: "2026-10-01T00:00:00Z",
    scope: { kind: "global" },
    input: {
      kind: "list", resource_kind: "memory",
      target: { kind: "workspace" },
    },
  }).success).toBe(true);
});


test("discarded configuration and materialization modules cannot be selected as a live runtime", async () => {
  expect(Object.hasOwn(application, "RenderStyleService")).toBe(false);
  for (const path of [
    "apps/desktop/src/main/library-utility-client.ts",
    "apps/desktop/src/main/configuration-utility-client.ts",
    "apps/desktop/src/utility/agent/configuration-agent.ts",
    "apps/desktop/src/utility/agent/configuration-capabilities.ts",
    "apps/desktop/src/utility/agent/e2e-fixture-configuration-planning.ts",
    "apps/desktop/src/utility/agent/sedimentation.ts",
    "apps/desktop/src/utility/agent/sedimentation-store.ts",
    "apps/desktop/src/utility/agent/run-store.ts",
    "apps/desktop/src/utility/agent/render-style-planner.ts",
    "apps/desktop/src/utility/libraries/service.ts",
    "apps/desktop/src/utility/task-session/context.ts",
  ]) expect(await lstat(path).catch(() => null)).toBeNull();
  const source = await readFile("apps/desktop/src/utility/index.ts", "utf8");
  expect(source).not.toMatch(/materializeManagedRecords|activateMaterializedRecords|configurationCapabilities|LibraryManagementService|FileMemoryStore/);
});


test("the retained workbench surface cannot invoke the retired library hook", async () => {
  const source = await readFile("apps/desktop/src/renderer/src/features/libraries/LibraryWorkbench.tsx", "utf8");
  expect(source).not.toContain("export function useLibraryData");
  expect(source).not.toContain('OnePixApi["library"]');
  expect(source).toContain("export function LibraryWorkbench");
});


test("the package no longer exports the discarded Utility writer protocol", () => {
  for (const name of ["configurationUtilityCommandSchema", "configurationUtilityEventSchema", "libraryUtilityCommandSchema", "libraryUtilityEventSchema"]) {
    expect(Object.hasOwn(contracts, name)).toBe(false);
  }
});
