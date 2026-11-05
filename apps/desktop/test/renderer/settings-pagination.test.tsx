// @vitest-environment happy-dom
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ResourceCatalogCursor, ResourceDescriptor, ResourceScope } from "@onepix/domain";
import type { RendererProjectSummaryV1 } from "@onepix/contracts";
import { MemoryWorkbench } from "../../src/renderer/src/features/libraries/MemoryWorkbench.js";
import { KnowledgeWorkbench } from "../../src/renderer/src/features/libraries/KnowledgeWorkbench.js";
import { useSettingsResources, type SettingsScopeFilter } from "../../src/renderer/src/features/libraries/ResourceSettingsData.js";
import { resourceDescriptor } from "../task-resource-fixtures.js";
import { renderSettings, settingsFixture } from "./settings-resource-fixture.js";

afterEach(cleanup);

const projectId = `project_${"a".repeat(26)}`;
const projects: readonly RendererProjectSummaryV1[] = [{ schema_version: 1, project_id: projectId, display_name: "Project", availability: "available", revision: 0 }];
const globalScope = { kind: "global" } as const;
const projectScope = { kind: "project", project_id: projectId } as const;

function pagedSettingsFixture(kind: "memory" | "knowledge" = "memory") {
  const fixture = settingsFixture(kind);
  const original = fixture.settings.getMockImplementation()!;
  const second = resourceDescriptor(`${kind}.second`, kind, "Second page", 0);
  const project = resourceDescriptor(`${kind}.project`, kind, "Project page", 0);
  const projectRecord = { ...project, ref: { ...project.ref, scope: projectScope } };
  fixture.records.push(second, projectRecord);
  const continuation: ResourceCatalogCursor = {
    schema_version: 1, scope: globalScope, query_digest: "a".repeat(64),
    system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: 1,
  };
  fixture.settings.mockImplementation(async request => {
    if (request.action.kind !== "list") return original(request);
    const scope: ResourceScope = request.target.kind === "workspace" && request.target.project_id
      ? { kind: "project", project_id: request.target.project_id } : globalScope;
    if (kind === "knowledge" && request.action.knowledge_subtype === "document") return { kind: "settings", value: { kind: "list", page: { schema_version: 1, scope, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: 0, total_count: 0, items: [] } } };
    const offset = request.action.cursor?.offset ?? 0;
    return { kind: "settings", value: { kind: "list", page: {
      schema_version: 1, scope, query_digest: "a".repeat(64),
      system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset,
      total_count: scope.kind === "global" ? 2 : 1,
      items: [scope.kind === "project" ? projectRecord : offset === 0 ? fixture.descriptor : second],
      ...(scope.kind === "global" && offset === 0 ? { next_cursor: continuation } : {}),
    } } };
  });
  return { ...fixture, continuation };
}

function sparseSettingsFixture(kind: "memory" | "knowledge" = "memory") {
  const fixture = settingsFixture(kind), original = fixture.settings.getMockImplementation()!;
  const sparseProjects: readonly RendererProjectSummaryV1[] = ["a", "b", "c"].map((letter, index) => ({
    schema_version: 1, project_id: `project_${letter.repeat(26)}`, display_name: `Project ${index + 1}`, availability: "available", revision: 0,
  }));
  const middleScope = { kind: "project", project_id: sparseProjects[1]!.project_id } as const;
  const project = resourceDescriptor(`${kind}.sparse`, kind, "Sparse project", 0);
  const projectRecord = { ...project, ref: { ...project.ref, scope: middleScope } };
  fixture.records.push(projectRecord);
  // Project catalogs include inherited global resources; those must not become duplicate pages.
  const catalogs = new Map<string, ResourceDescriptor[]>([
    ["global", [fixture.descriptor]],
    ...sparseProjects.map((project): [string, ResourceDescriptor[]] => [project.project_id, [fixture.descriptor]]),
  ]);
  fixture.settings.mockImplementation(async request => {
    if (request.action.kind !== "list") return original(request);
    const scope: ResourceScope = request.target.project_id ? { kind: "project", project_id: request.target.project_id } : globalScope;
    const items = catalogs.get(request.target.project_id ?? "global") ?? [];
    const offset = request.action.cursor?.offset ?? 0;
    return { kind: "settings", value: { kind: "list", page: {
      schema_version: 1, scope, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0,
      offset, total_count: items.length, items: items.slice(offset, offset + 1),
      ...(offset + 1 < items.length ? { next_cursor: { schema_version: 1, scope, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: offset + 1 } } : {}),
    } } };
  });
  return { ...fixture, projects: sparseProjects, middleScope, projectRecord, catalogs };
}

it.each(["memory", "knowledge"] as const)("does not enable Next for inherited-global-only %s project catalogs", async kind => {
  const fixture = sparseSettingsFixture(kind);
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects: fixture.projects, utilityReady: true, onDetailChange: () => {} }, kind, "all", "", "live"));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.records.map(row => row.descriptor.ref.id)).toEqual([`${kind}.first`]);
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.previous).toBeUndefined();
  expect(result.current.next).toBeUndefined();
  expect(fixture.settings.mock.calls.filter(([request]) => request.target.project_id).every(([request]) => request.action.kind === "list")).toBe(true);
});

it("skips inherited pages and empty scopes while retaining exact Previous history", async () => {
  const fixture = sparseSettingsFixture();
  fixture.catalogs.set(fixture.middleScope.project_id, [fixture.descriptor, fixture.projectRecord]);
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects: fixture.projects, utilityReady: true, onDetailChange: () => {} }, "memory", "all", "", "live"));
  await waitFor(() => expect(result.current.next).toBeTypeOf("function"));
  const selected = result.current.selected;
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.sparse"));
  expect(result.current.pageNumber).toBe(2);
  expect(result.current.next).toBeUndefined();
  expect(result.current.selected).toBe(selected);
  act(() => result.current.previous!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.first"));
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.previous).toBeUndefined();
});

it("starts at the first nonempty scope without counting leading empty catalogs", async () => {
  const fixture = sparseSettingsFixture();
  for (const scope of fixture.catalogs.keys()) fixture.catalogs.set(scope, []);
  fixture.catalogs.set(fixture.middleScope.project_id, [fixture.projectRecord]);
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects: fixture.projects, utilityReady: true, onDetailChange: () => {} }, "memory", "all", "", "live"));
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.sparse"));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.previous).toBeUndefined();
  expect(result.current.next).toBeUndefined();
});

it("keeps completely empty catalogs on page one with both directions disabled", async () => {
  const fixture = sparseSettingsFixture();
  for (const scope of fixture.catalogs.keys()) fixture.catalogs.set(scope, []);
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects: fixture.projects, utilityReady: true, onDetailChange: () => {} }, "memory", "all", "", "live"));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.records).toEqual([]);
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.previous).toBeUndefined();
  expect(result.current.next).toBeUndefined();
});

it.each([false, true])("removes a probed page from history if its resources disappear before Next (cursor: %s)", async withCursor => {
  const fixture = sparseSettingsFixture();
  fixture.catalogs.set(fixture.middleScope.project_id, withCursor ? [fixture.descriptor, fixture.projectRecord] : [fixture.projectRecord]);
  const original = fixture.settings.getMockImplementation()!;
  fixture.settings.mockImplementation(async request => request.action.kind === "list" && request.action.cursor && fixture.catalogs.get(fixture.middleScope.project_id)?.length === 0 ? { kind: "error", code: "cursor_invalid" } : original(request));
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects: fixture.projects, utilityReady: true, onDetailChange: () => {} }, "memory", "all", "", "live"));
  await waitFor(() => expect(result.current.next).toBeTypeOf("function"));
  fixture.catalogs.set(fixture.middleScope.project_id, []);
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.first");
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.previous).toBeUndefined();
  expect(result.current.next).toBeUndefined();
  expect(result.current.error).toBeUndefined();
});

it("rejects an invalid continuation encountered while probing inherited project pages", async () => {
  const fixture = sparseSettingsFixture(), original = fixture.settings.getMockImplementation()!;
  fixture.catalogs.set(fixture.middleScope.project_id, [fixture.descriptor, fixture.projectRecord]);
  fixture.settings.mockImplementation(async request => {
    const response = await original(request);
    if (request.target.project_id !== fixture.middleScope.project_id || response.kind !== "settings" || response.value.kind !== "list" || !response.value.page.next_cursor) return response;
    return { ...response, value: { ...response.value, page: { ...response.value.page, next_cursor: { ...response.value.page.next_cursor, offset: 0 } } } };
  });
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects: fixture.projects, utilityReady: true, onDetailChange: () => {} }, "memory", "all", "", "live"));
  await waitFor(() => expect(result.current.error).toContain("cursor_invalid"));
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.next).toBeUndefined();
});

it("does not discard a valid current cursor when a later scope probe has an invalid cursor", async () => {
  const fixture = pagedSettingsFixture(), original = fixture.settings.getMockImplementation()!;
  fixture.settings.mockImplementation(async request => {
    const response = await original(request);
    if (!request.target.project_id || response.kind !== "settings" || response.value.kind !== "list") return response;
    return { ...response, value: { ...response.value, page: { ...response.value.page, next_cursor: { ...fixture.continuation, scope: projectScope, offset: 0 } } } };
  });
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects, utilityReady: true, onDetailChange: () => {} }, "memory", "all", "", "live"));
  await waitFor(() => expect(result.current.next).toBeTypeOf("function"));
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.error).toContain("cursor_invalid");
  expect(result.current.pageNumber).toBe(2);
  expect(result.current.next).toBeUndefined();
});

it("returns to the exact cursor page when Previous crosses a resource scope", async () => {
  const fixture = pagedSettingsFixture();
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects, utilityReady: true, onDetailChange: () => {} }, "memory", "all", "", "live"));
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.first"));
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.previous).toBeUndefined();
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.second"));
  expect(result.current.pageNumber).toBe(2);
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.project"));
  expect(result.current.pageNumber).toBe(3);
  expect(result.current.next).toBeUndefined();
  act(() => result.current.previous!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.second"));
  expect(result.current.pageNumber).toBe(2);
  expect(fixture.settings.mock.calls.filter(([request]) => request.action.kind === "list" && !request.target.project_id).at(-1)?.[0].action)
    .toMatchObject({ kind: "list", cursor: fixture.continuation });
  act(() => result.current.previous!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.first"));
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.previous).toBeUndefined();
});

it.each(["query", "lifecycle", "scope", "local-filter"] as const)("resets page history before sending a new %s request", async changed => {
  const fixture = pagedSettingsFixture();
  const initialProps = { query: "", lifecycle: "live" as "live" | "trashed", scope: "all" as SettingsScopeFilter, filter: "all" };
  const { result, rerender } = renderHook(({ query, lifecycle, scope, filter }) => useSettingsResources({ api: fixture.api, projects, utilityReady: true, onDetailChange: () => {} }, "memory", scope, query, lifecycle, filter === "all" ? {} : { origin: "user" }), { initialProps });
  await waitFor(() => expect(result.current.loading).toBe(false));
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.second"));
  fixture.settings.mockClear();
  rerender({ ...initialProps, ...(changed === "query" ? { query: "new" } : changed === "lifecycle" ? { lifecycle: "trashed" as const } : changed === "scope" ? { scope: `project:${projectId}` as const } : { filter: "user" }) });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.previous).toBeUndefined();
  const requests = fixture.settings.mock.calls.map(([request]) => request.action).filter(action => action.kind === "list");
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(action => action.cursor === undefined)).toBe(true);
});

it.each(["offset", "scope", "inventory", "revision"] as const)("rejects a continuation with mismatched %s instead of allowing Next", async malformed => {
  const fixture = pagedSettingsFixture();
  const original = fixture.settings.getMockImplementation()!;
  fixture.settings.mockImplementation(async request => {
    const response = await original(request);
    if (response.kind !== "settings" || response.value.kind !== "list" || !response.value.page.next_cursor) return response;
    const cursor = response.value.page.next_cursor;
    return { ...response, value: { ...response.value, page: { ...response.value.page, next_cursor: {
      ...cursor, ...(malformed === "offset" ? { offset: 0 } : malformed === "scope" ? { scope: projectScope } : malformed === "inventory" ? { system_inventory_digest: "c".repeat(64) } : { catalog_revision: 1 }),
    } } } };
  });
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects: [], utilityReady: true, onDetailChange: () => {} }, "memory", "global", "", "live"));
  await waitFor(() => expect(result.current.error).toMatch(/cursor_invalid/u));
  expect(result.current.next).toBeUndefined();
});

it("discards the old API's cursor history before loading a replacement API", async () => {
  const fixture = pagedSettingsFixture(), replacement = pagedSettingsFixture();
  const { result, rerender } = renderHook(({ api }) => useSettingsResources({ api, projects, utilityReady: true, onDetailChange: () => {} }, "memory", "global", "", "live"), { initialProps: { api: fixture.api } });
  await waitFor(() => expect(result.current.loading).toBe(false));
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.second"));
  rerender({ api: replacement.api });
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.first"));
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.previous).toBeUndefined();
  const requests = replacement.settings.mock.calls.map(([request]) => request.action).filter(action => action.kind === "list");
  expect(requests.every(action => action.cursor === undefined)).toBe(true);
});

it("recovers an expired Previous cursor at the scope's first page while retaining selection", async () => {
  const fixture = pagedSettingsFixture(), original = fixture.settings.getMockImplementation()!;
  let expired = false;
  fixture.settings.mockImplementation(async request => request.action.kind === "list" && request.action.cursor && expired ? { kind: "error", code: "cursor_expired" } : original(request));
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects, utilityReady: true, onDetailChange: () => {} }, "memory", "all", "", "live"));
  await waitFor(() => expect(result.current.loading).toBe(false));
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.second"));
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.project"));
  const selection = JSON.stringify(["memory", projectScope, "memory.project"]);
  act(() => result.current.select(selection));
  await waitFor(() => expect(result.current.detail?.descriptor.ref.id).toBe("memory.project"));
  expired = true;
  act(() => result.current.previous!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.first"));
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.previous).toBeUndefined();
  expect(result.current.selected).toBe(selection);
  expect(result.current.detail?.descriptor.ref.id).toBe("memory.project");
});

it.each(["memory", "knowledge"] as const)("restores the %s list after backward cursor recovery resolves its catalog error", async kind => {
  const fixture = pagedSettingsFixture(kind), original = fixture.settings.getMockImplementation()!;
  let expired = false, releaseRecovery: (() => void) | undefined;
  fixture.settings.mockImplementation(async request => {
    if (request.action.kind === "list" && expired) {
      if (request.action.cursor) return { kind: "error", code: "cursor_expired" };
      if (!request.target.project_id) await new Promise<void>(resolve => { releaseRecovery = resolve; });
    }
    return original(request);
  });
  renderSettings(kind === "memory" ? MemoryWorkbench : KnowledgeWorkbench, fixture.api, projects);
  const pagination = kind === "knowledge" ? within(await screen.findByRole("region", { name: "知识集合" })).getByRole("navigation", { name: "资源分页" }) : await screen.findByRole("navigation", { name: "资源分页" });
  const next = within(pagination).getByRole("button", { name: "下一页" }) as HTMLButtonElement;
  await waitFor(() => expect(next.disabled).toBe(false));
  fireEvent.click(next);
  await screen.findByRole("button", { name: "选择Second page" });
  fireEvent.click(next);
  await screen.findByRole("button", { name: "选择Project page" });
  expired = true;
  fireEvent.click(within(pagination).getByRole("button", { name: "上一页" }));
  expect((await screen.findByRole("alert")).textContent).toContain("cursor_expired");
  await waitFor(() => expect(releaseRecovery).toBeDefined());
  await act(async () => releaseRecovery!());
  await screen.findByRole("button", { name: kind === "memory" ? "选择语言偏好" : "选择资料集合" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(within(pagination).getByText("第 1 页")).toBeDefined();
});

it("retains a mutation failure while a separate expired catalog cursor recovers", async () => {
  const fixture = pagedSettingsFixture(), original = fixture.settings.getMockImplementation()!;
  let expired = false;
  fixture.settings.mockImplementation(async request => {
    if (request.action.kind === "lifecycle") return { kind: "error", code: "revision_conflict" };
    if (request.action.kind === "list" && request.action.cursor && expired) return { kind: "error", code: "cursor_expired" };
    return original(request);
  });
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects, utilityReady: true, onDetailChange: () => {} }, "memory", "all", "", "live"));
  await waitFor(() => expect(result.current.loading).toBe(false));
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.second"));
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.project"));
  await act(async () => expect(await result.current.mutate(projectScope, { kind: "lifecycle", resource_kind: "memory", action: "validate", id: "memory.project", expected_revision: 0, expected_state_revision: 0 })).toBe(false));
  expect(result.current.error).toContain("revision_conflict");
  expired = true;
  act(() => result.current.previous!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.first"));
  expect(result.current.error).toContain("revision_conflict");
});

it("shows compact accessible Previous, current page, and Next on the existing Memory surface", async () => {
  const fixture = pagedSettingsFixture();
  renderSettings(MemoryWorkbench, fixture.api);
  const pagination = await screen.findByRole("navigation", { name: "资源分页" });
  const previous = within(pagination).getByRole("button", { name: "上一页" }) as HTMLButtonElement;
  const next = within(pagination).getByRole("button", { name: "下一页" }) as HTMLButtonElement;
  expect(previous.disabled).toBe(true);
  expect(within(pagination).getByText("第 1 页")).toBeDefined();
  await waitFor(() => expect(next.disabled).toBe(false));
  fireEvent.click(next);
  await screen.findByRole("button", { name: "选择Second page" });
  expect(within(pagination).getByText("第 2 页")).toBeDefined();
  expect(next.disabled).toBe(true);
  expect(previous.disabled).toBe(false);
  fireEvent.click(previous);
  await screen.findByRole("button", { name: "选择语言偏好" });
  expect(within(pagination).getByText("第 1 页")).toBeDefined();
});

it("keeps pagination visible and disables both directions while the next page is loading", async () => {
  const fixture = pagedSettingsFixture(), original = fixture.settings.getMockImplementation()!;
  let release: (() => void) | undefined;
  fixture.settings.mockImplementation(async request => {
    if (request.action.kind === "list" && request.action.cursor) await new Promise<void>(resolve => { release = resolve; });
    return original(request);
  });
  renderSettings(MemoryWorkbench, fixture.api);
  const pagination = await screen.findByRole("navigation", { name: "资源分页" });
  const next = within(pagination).getByRole("button", { name: "下一页" }) as HTMLButtonElement;
  await waitFor(() => expect(next.disabled).toBe(false));
  fireEvent.click(next);
  expect(screen.getByRole("navigation", { name: "资源分页" })).toBe(pagination);
  expect(within(pagination).getByText("第 2 页")).toBeDefined();
  expect((within(pagination).getByRole("button", { name: "上一页" }) as HTMLButtonElement).disabled).toBe(true);
  expect(next.disabled).toBe(true);
  fireEvent.click(next);
  await waitFor(() => expect(release).toBeDefined());
  await act(async () => release!());
  await screen.findByRole("button", { name: "选择Second page" });
  expect(fixture.settings.mock.calls.filter(([request]) => request.action.kind === "list" && request.action.cursor)).toHaveLength(1);
});

it("keeps collection navigation and filters mounted while only the selected collection documents restart", async () => {
  const fixture = settingsFixture("knowledge"), original = fixture.settings.getMockImplementation()!;
  const second = resourceDescriptor("knowledge.second", "knowledge", "Second collection", 0);
  const documentA = resourceDescriptor("knowledge.document-a", "knowledge", "Document A", 0);
  const documentB = resourceDescriptor("knowledge.document-b", "knowledge", "Document B", 0);
  fixture.records.push(second, documentA, documentB);
  let releaseDocuments: (() => void) | undefined;
  let pauseDocuments = false;
  fixture.settings.mockImplementation(async request => {
    const action = request.action;
    if (action.kind !== "list") return original(request);
    const isDocuments = action.knowledge_subtype === "document";
    if (isDocuments && pauseDocuments) await new Promise<void>(resolve => { releaseDocuments = resolve; });
    const offset = action.cursor?.offset ?? 0;
    const items = isDocuments ? [documentA, documentB] : [fixture.descriptor, second];
    return { kind: "settings", value: { kind: "list", page: { schema_version: 1, scope: globalScope, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset, total_count: 2, items: [items[offset]!], ...(offset ? {} : { next_cursor: { schema_version: 1, scope: globalScope, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: 1 } }) } } };
  });
  renderSettings(KnowledgeWorkbench, fixture.api);
  const collectionPane = await screen.findByRole("region", { name: "知识集合" });
  const documentPane = screen.getByRole("region", { name: "集合文档" });
  const collectionPagination = within(collectionPane).getByRole("navigation", { name: "资源分页" });
  const documentPagination = within(documentPane).getByRole("navigation", { name: "资源分页" });
  await waitFor(() => expect((within(collectionPagination).getByRole("button", { name: "下一页" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(within(collectionPagination).getByRole("button", { name: "下一页" }));
  const collectionButton = await screen.findByRole("button", { name: "选择Second collection" });
  await screen.findByRole("button", { name: "选择Document A" });
  fireEvent.click(within(documentPagination).getByRole("button", { name: "下一页" }));
  await screen.findByRole("button", { name: "选择Document B" });
  collectionPane.scrollTop = 137;
  const collectionCalls = fixture.settings.mock.calls.filter(([request]) => request.action.kind === "list" && request.action.knowledge_subtype === "collection").length;
  pauseDocuments = true;
  fireEvent.click(collectionButton);
  await waitFor(() => expect(releaseDocuments).toBeDefined());
  expect(screen.getByRole("region", { name: "知识集合" })).toBe(collectionPane);
  expect(collectionPane.scrollTop).toBe(137);
  expect(within(collectionPagination).getByText("第 2 页")).toBeDefined();
  expect(within(documentPagination).getByText("第 1 页")).toBeDefined();
  expect(within(documentPane).getByRole("status")).toBeDefined();
  expect(screen.getByRole("combobox", { name: "范围" })).toHaveProperty("value", "all");
  expect(fixture.settings.mock.calls.filter(([request]) => request.action.kind === "list" && request.action.knowledge_subtype === "collection")).toHaveLength(collectionCalls);
  expect(fixture.settings.mock.calls.some(([request]) => request.action.kind === "list" && request.action.knowledge_collection?.id === "knowledge.second" && request.action.cursor === undefined)).toBe(true);
  pauseDocuments = false;
  await act(async () => releaseDocuments!());
  await screen.findByRole("button", { name: "选择Document A" });
  fireEvent.click(within(documentPagination).getByRole("button", { name: "下一页" }));
  await screen.findByRole("button", { name: "选择Document B" });
  fireEvent.click(collectionButton);
  expect(within(documentPagination).getByText("第 2 页")).toBeDefined();
  fireEvent.click(within(collectionPane).getByRole("button", { name: "全部文档" }));
  await screen.findByRole("button", { name: "选择Document A" });
  expect(within(documentPagination).getByText("第 1 页")).toBeDefined();
  expect(within(collectionPagination).getByText("第 2 页")).toBeDefined();
  expect(screen.getByRole("region", { name: "知识集合" })).toBe(collectionPane);
  expect(collectionPane.scrollTop).toBe(137);
  fixture.settings.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "刷新资源" }));
  await waitFor(() => expect(fixture.settings.mock.calls.some(([request]) => request.action.kind === "list" && request.action.knowledge_subtype === "document")).toBe(true));
  expect(fixture.settings.mock.calls.some(([request]) => request.action.kind === "list" && request.action.knowledge_subtype === "collection")).toBe(true);
  await screen.findByRole("button", { name: "选择Second collection" });
  expect(within(collectionPagination).getByText("第 2 页")).toBeDefined();
});

it("rebases a knowledge collection cursor after catalog changes without discarding its current navigation page", async () => {
  const fixture = pagedSettingsFixture("knowledge"), original = fixture.settings.getMockImplementation()!;
  let revision = 0;
  fixture.settings.mockImplementation(async request => {
    if (request.action.kind === "list" && request.action.cursor && request.action.cursor.catalog_revision !== revision) return { kind: "error", code: "cursor_invalid" };
    const response = await original(request);
    if (response.kind !== "settings" || response.value.kind !== "list") return response;
    return { ...response, value: { ...response.value, page: { ...response.value.page, catalog_revision: revision, ...(response.value.page.next_cursor ? { next_cursor: { ...response.value.page.next_cursor, catalog_revision: revision } } : {}) } } };
  });
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects: [], utilityReady: true, onDetailChange: () => {} }, "knowledge", "global", "", "live", { knowledge_subtype: "collection" }));
  await waitFor(() => expect(result.current.next).toBeTypeOf("function"));
  act(() => result.current.next!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("knowledge.second"));
  revision = 1;
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.pageNumber).toBe(2);
  expect(result.current.records[0]?.descriptor.ref.id).toBe("knowledge.second");
  expect(result.current.error).toBeUndefined();
  act(() => result.current.previous!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("knowledge.first"));
  expect(result.current.pageNumber).toBe(1);
});
