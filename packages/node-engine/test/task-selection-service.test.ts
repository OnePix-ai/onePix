import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ResourceOwnerError, selectMaterialPage } from "@onepix/application";
import type { TaskResourceInput, UtilityEvent } from "@onepix/contracts";
import type { ResourceScope } from "@onepix/domain";
import { SkillResourceOwner, StyleResourceOwner } from "@onepix/library-management";
import { ToolRegistry } from "@onepix/tools";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDesktopCreationResourceSources } from "../src/internal/utility/resources/sources.js";
import { DesktopTaskResourceService } from "../src/internal/utility/resources/task-selection-service.js";
import { writeSkillArchive } from "../src/internal/utility/resources/skill-archive.js";

const project = { kind: "project", project_id: `project_${"p".repeat(26)}` } as const;
const target = { kind: "workspace", project_id: project.project_id } as const;
const operationId = "resource_operation_local-library";
const list = {
  kind: "settings", target,
  action: { kind: "material", action: { kind: "list", filter: { query: "", kind: "all", source: "all", page_size: 20 } } },
} as const satisfies TaskResourceInput;
const noLibrary = async () => { throw Error("Material lists do not require library owners"); };

it("returns a direct material result under the resolved user scope without emitting a utility event", async ({ signal }) => {
  const events: UtilityEvent[] = [];
  let authority: unknown;
  const service = new DesktopTaskResourceService({
    resolve: async () => ({ kind: "global" }),
    resolveMaterial: async () => project,
    sources: noLibrary,
    emit: event => events.push(event),
    materials: async (action, context, _signal, check) => {
      authority = context;
      await check();
      if (action.kind !== "list") throw Error("Expected a list");
      return selectMaterialPage(context.task_scope, 1, [], action.filter);
    },
  });
  expect(await service.invoke(list, operationId, signal)).toMatchObject({
    kind: "settings", value: { kind: "material", value: { kind: "page", scope: project, total_count: 0 } },
  });
  expect(authority).toEqual({ actor: "user", task_scope: project, operation_id: operationId, timestamp: expect.stringMatching(/^\d{4}-.*Z$/u) });
  expect(events).toEqual([]);
});

it("rejects invalid operation and authority fields before resolving a workspace", async ({ signal }) => {
  const service = new DesktopTaskResourceService({ resolve: noLibrary, sources: noLibrary, emit: () => {} });
  const forged = { ...list, actor: "system", scope: { kind: "global" } };
  const invalid = { kind: "error", code: "validation_failed" };
  expect(await service.invoke(forged, operationId, signal)).toEqual(invalid);
  expect(await service.invoke(list, "malformed", signal)).toEqual(invalid);
});

it.each([
  ["material_operation_conflict", "operation_conflict"],
  ["material_catalog_head_conflict", "revision_conflict"],
  ["material_scope_denied", "scope_denied"],
  ["task_resource_project_missing", "scope_denied"],
  ["scope_denied", "scope_denied"],
  ["material_operation_conflict: extra private text", "recovery_required"],
])("maps %s without exposing native errors", async (message, code) => {
  const service = new DesktopTaskResourceService({
    resolve: async () => project, sources: noLibrary, emit: () => {},
    materials: async () => { throw Error(message); },
  });
  expect(await service.invoke(list, operationId, new AbortController().signal)).toEqual({ kind: "error", code });
});

it("reports uncertain completion to the desktop client when publishing a result fails", async () => {
  const events: UtilityEvent[] = [];
  const service = new DesktopTaskResourceService({
    resolve: async () => project, sources: noLibrary,
    materials: async () => selectMaterialPage(project, 1, [], list.action.action.filter),
    emit: event => {
      if (event.type === "task-resources.result") throw Error("Transport unavailable");
      events.push(event);
    },
  });
  await service.handle({
    type: "task-resources.request", schema_version: 1, request_id: `task_resource_request_${"b".repeat(26)}`,
    operation_id: operationId, scope: project, timestamp: "2026-11-24T00:00:00.000Z", input: list,
  });
  expect(events).toMatchObject([{ type: "task-resources.failed", code: "recovery_required" }]);
});

it("rechecks a changing workspace and forwards cancellation to a live material request", async ({ signal }) => {
  let scope: ResourceScope = project;
  const controller = new AbortController();
  let cancelled = false;
  const service = new DesktopTaskResourceService({
    resolve: async () => scope, sources: noLibrary, emit: () => {},
    materials: async (_action, context, active) => {
      if (context.operation_id === operationId) scope = { kind: "global" };
      else {
        controller.abort();
        cancelled = active.aborted;
      }
      return selectMaterialPage(context.task_scope, 1, [], list.action.action.filter);
    },
  });
  expect(await service.invoke(list, operationId, signal)).toEqual({ kind: "error", code: "scope_denied" });
  scope = project;
  expect(await service.invoke(list, "resource_operation_abort", controller.signal)).toEqual({ kind: "error", code: "recovery_required" });
  expect(cancelled).toBe(true);
});

describe("direct library operations", () => {
  const workspace = { kind: "workspace" } as const;
  let root: string;
  let host: Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "onepix-resource-invoke-"));
    const signal = new AbortController().signal;
    host = await createDesktopCreationResourceSources({
      root, resourcesRoot: resolve("resources"), now: () => "2026-11-24T00:00:00Z", signal, deferredKnowledgeSignal: signal,
      policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) },
    });
  }, 90_000);
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("routes asset detail and library operations separately and preserves import and export results", async ({ signal }) => {
    const service = new DesktopTaskResourceService({
      resolve: async () => ({ kind: "global" }), resolveMaterial: async () => project,
      sources: async () => host, emit: () => {},
      readAsset: async () => { throw new ResourceOwnerError("not_found", "Unknown asset"); },
    });
    const version = { scope: project, asset_id: "missing", revision: 1, digest: "a".repeat(64) };
    expect(await service.invoke({ kind: "settings", target, action: { kind: "read_asset", version } }, operationId, signal))
      .toEqual({ kind: "error", code: "not_found" });
    const source = { display_name: "empty.md", base64: "IA==" };
    expect(await service.invoke({ kind: "import", target: workspace, source }, "resource_operation_invalid_text", signal))
      .toEqual({ kind: "error", code: "import_source_invalid" });
    expect(await service.invoke({ kind: "import_skill", target: workspace, base64: "YWJj" }, "resource_operation_invalid_zip", signal))
      .toEqual({ kind: "error", code: "invalid_archive" });
    const zip = await writeSkillArchive("---\nname: brief-guide\ndescription: Keep it short\n---\nUse concise sentences.", []);
    const input = { kind: "import_skill", target: workspace, base64: Buffer.from(zip).toString("base64") } as const;
    const imported = await service.invoke(input, "resource_operation_archive", signal);
    expect(imported).toMatchObject({ kind: "import_skill", descriptor: { ref: { scope: { kind: "global" } } } });
    if (imported.kind !== "import_skill") throw Error("Expected imported skill");
    expect(await service.invoke(input, "resource_operation_duplicate", signal)).toEqual({ kind: "error", code: "name_conflict" });
    const ref = { ...imported.descriptor.ref, kind: "skill" } as const;
    expect(await service.invoke({ kind: "export_skill", target: workspace, ref }, "resource_operation_export", signal))
      .toMatchObject({ kind: "export_skill", name: "brief-guide", base64: expect.any(String) });
  });

  it("resumes an admitted validation with the same evaluator authority after a service restart", async ({ signal }) => {
    const events: UtilityEvent[] = [];
    const open = () => new DesktopTaskResourceService({
      resolve: async () => ({ kind: "global" }), sources: async () => host, emit: event => events.push(event),
      settingsOwners: async (sources, original) => {
        const { files, bytesDigest, ownerDependencies } = sources;
        const skill = new SkillResourceOwner({
          ...ownerDependencies.skill, files, bytesDigest,
          runtime: { snapshot: async () => ({
            tools: new ToolRegistry(), commands: [], skills: [], capabilities: ["text"],
            permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] },
          }) },
          evaluation: { reconcile: async (context, request) => {
            if (context.timestamp !== original.timestamp) throw Error("Original evaluator authority changed");
            return { status: "ok", value: { ...request.binding, state: "pending", progress: "running", issues: ["Running"] } };
          } },
        });
        const style = new StyleResourceOwner({ ...ownerDependencies.style, files, bytesDigest, validation: { validate: noLibrary } });
        return { skill, style };
      },
    });
    const service = open();
    const bytes = await writeSkillArchive("---\nname: pending-guide\ndescription: Keep it short\n---\nBe brief.", []);
    const archive = { kind: "import_skill", target: workspace, base64: Buffer.from(bytes).toString("base64") } as const;
    expect(await service.invoke(archive, "resource_operation_seed", signal)).toMatchObject({ kind: "import_skill" });
    const input = {
      kind: "settings", target: workspace,
      action: { kind: "lifecycle", resource_kind: "skill", action: "validate", id: "pending-guide", expected_revision: 0, expected_state_revision: 0 },
    } as const;
    const pending = { kind: "settings", value: { kind: "mutation", outcome: { settlement: "pending" } } };
    await service.handle({
      type: "task-resources.request", schema_version: 1, request_id: `task_resource_request_${"a".repeat(26)}`,
      operation_id: operationId, scope: { kind: "global" }, timestamp: "2026-11-24T00:00:00.000Z", input,
    });
    expect(events).toMatchObject([{ type: "task-resources.result", result: pending }]);
    service.dispose();
    expect(await open().invoke(input, operationId, signal)).toMatchObject(pending);
    expect(events).toHaveLength(1);
  });
});
