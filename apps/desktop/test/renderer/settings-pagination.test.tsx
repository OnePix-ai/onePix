// @vitest-environment happy-dom
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResourceCatalogCursor, ResourceDescriptor, ResourceScope } from "@onepix/domain";
import type { RendererProjectSummaryV1 } from "@onepix/contracts";
import { KnowledgeWorkbench } from "../../src/renderer/src/features/libraries/KnowledgeWorkbench.js";
import { useSettingsResources, type SettingsScopeFilter } from "../../src/renderer/src/features/libraries/ResourceSettingsData.js";
import { resourceDescriptor } from "../task-resource-fixtures.js";
import { knowledgeDocumentRead, renderSettings, settingsFixture } from "./settings-resource-fixture.js";

import { mockSettingsScroll } from "./settings-scroll-fixture.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const projectId = `project_${"a".repeat(26)}`;
const projects: readonly RendererProjectSummaryV1[] = [{ schema_version: 1, project_id: projectId, display_name: "Project", availability: "available", revision: 0 }];
const globalScope = { kind: "global" } as const;
const projectScope = { kind: "project", project_id: projectId } as const;

function pagedSettingsFixture() {
  const fixture = settingsFixture();
  const original = fixture.settings.getMockImplementation()!;
  const second = resourceDescriptor("knowledge.second", "knowledge", "Second page", 0);
  const project = resourceDescriptor("knowledge.project", "knowledge", "Project page", 0);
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
    if (request.action.knowledge_subtype === "document") return { kind: "settings", value: { kind: "list", page: { schema_version: 1, scope, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: 0, total_count: 0, items: [] } } };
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

function sparseSettingsFixture() {
  const fixture = settingsFixture(), original = fixture.settings.getMockImplementation()!;
  const sparseProjects: readonly RendererProjectSummaryV1[] = ["a", "b", "c"].map((letter, index) => ({
    schema_version: 1, project_id: `project_${letter.repeat(26)}`, display_name: `Project ${index + 1}`, availability: "available", revision: 0,
  }));
  const middleScope = { kind: "project", project_id: sparseProjects[1]!.project_id } as const;
  const project = resourceDescriptor("knowledge.sparse", "knowledge", "Sparse project", 0);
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

it("keeps rows mounted and makes one request when the bottom remains visible during loading", async () => {
  const scroll = mockSettingsScroll();
  const fixture = pagedSettingsFixture();
  const original = fixture.settings.getMockImplementation()!;
  let release: (() => void) | undefined;
  fixture.settings.mockImplementation(async request => {
    if (request.action.kind === "list" && request.action.cursor) await new Promise<void>(resolve => { release = resolve; });
    return original(request);
  });
  renderSettings(KnowledgeWorkbench, fixture.api);
  const collections = screen.getByRole("region", { name: "知识集合" });
  const first = await screen.findByRole("button", { name: "选择资料集合" });
  expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
  expect(screen.queryByRole("button", { name: "上一页" })).toBeNull();
  expect(release).toBeUndefined();

  await waitFor(() => expect(scroll.isObserving(collections)).toBe(true));
  act(() => {
    scroll.reveal(collections);
    scroll.reveal(collections);
  });
  await waitFor(() => expect(release).toBeDefined());
  expect(screen.getByRole("button", { name: "选择资料集合" })).toBe(first);
  expect(within(collections).getByRole("status")).toBeDefined();
  await act(async () => release!());
  await screen.findByRole("button", { name: "选择Second page" });
  act(() => scroll.reveal(collections));
  expect(screen.getByRole("button", { name: "选择资料集合" })).toBe(first);
  expect(fixture.settings.mock.calls.filter(([request]) => request.action.kind === "list" && request.action.cursor)).toHaveLength(1);
});

it("rearms the visible bottom after each immediately available batch", async () => {
  const scroll = mockSettingsScroll();
  const fixture = pagedSettingsFixture();
  renderSettings(KnowledgeWorkbench, fixture.api, projects);
  const collections = screen.getByRole("region", { name: "知识集合" });
  await screen.findByRole("button", { name: "选择资料集合" });

  await waitFor(() => expect(scroll.isObserving(collections)).toBe(true));
  await act(async () => scroll.reveal(collections));
  await screen.findByRole("button", { name: "选择Second page" });
  expect(screen.queryByRole("button", { name: "选择Project page" })).toBeNull();

  await waitFor(() => expect(scroll.isObserving(collections)).toBe(true));
  await act(async () => scroll.reveal(collections));
  await screen.findByRole("button", { name: "选择Project page" });
  expect(screen.getByRole("button", { name: "选择资料集合" })).toBeDefined();
  expect(screen.getByRole("button", { name: "选择Second page" })).toBeDefined();
});

it("stops automatic loading on an append failure and retains the first page for retry", async () => {
  const scroll = mockSettingsScroll();
  const fixture = pagedSettingsFixture();
  const original = fixture.settings.getMockImplementation()!;
  let fail = true;
  fixture.settings.mockImplementation(async request => {
    if (fail && request.action.kind === "list" && request.action.cursor) return { kind: "error", code: "recovery_required" };
    return original(request);
  });
  renderSettings(KnowledgeWorkbench, fixture.api);
  const collections = screen.getByRole("region", { name: "知识集合" });
  const first = await screen.findByRole("button", { name: "选择资料集合" });
  await waitFor(() => expect(scroll.isObserving(collections)).toBe(true));
  act(() => scroll.reveal(collections));
  const retry = await screen.findByRole("button", { name: "重试" });
  act(() => scroll.reveal(collections));
  expect(fixture.settings.mock.calls.filter(([request]) => request.action.kind === "list" && request.action.cursor)).toHaveLength(1);
  expect(screen.getByRole("button", { name: "选择资料集合" })).toBe(first);

  fail = false;
  fireEvent.click(retry);
  await screen.findByRole("button", { name: "选择Second page" });
  expect(screen.getByRole("button", { name: "选择资料集合" })).toBe(first);
});

it("fills short knowledge panes independently and restarts only documents when a collection is selected", async () => {
  const scroll = mockSettingsScroll();
  const fixture = pagedSettingsFixture();
  const original = fixture.settings.getMockImplementation()!;
  const documentA = resourceDescriptor("knowledge.document-a", "knowledge", "Document A", 0);
  const documentB = resourceDescriptor("knowledge.document-b", "knowledge", "Document B", 0);
  const documentC = resourceDescriptor("knowledge.document-c", "knowledge", "Document C", 0);
  fixture.records.push(documentA, documentB, documentC);
  fixture.settings.mockImplementation(async request => {
    const action = request.action;
    if (action.kind === "read") {
      const document = [documentA, documentB, documentC].find(item => item.ref.id === action.page.ref.id);
      const collection = fixture.records.find(item => item.ref.id === (document === documentC ? "knowledge.second" : fixture.descriptor.ref.id));
      if (document && collection) return { kind: "settings", value: knowledgeDocumentRead(document, collection.ref) };
    }
    const response = await original(request);
    if (action.kind !== "list" || action.knowledge_subtype !== "document" || response.kind !== "settings" || response.value.kind !== "list") return response;
    const offset = action.cursor?.offset ?? 0;
    const collection = action.knowledge_collection?.id;
    const items = collection === fixture.descriptor.ref.id ? [documentA, documentB] : collection === "knowledge.second" ? [documentC] : [];
    return { kind: "settings", value: { kind: "list", page: {
      ...response.value.page, total_count: items.length, offset, items: items.slice(offset, offset + 1),
      ...(offset + 1 < items.length ? { next_cursor: fixture.continuation } : {}),
    } } };
  });
  renderSettings(KnowledgeWorkbench, fixture.api);
  const collections = screen.getByRole("region", { name: "知识集合" });
  const documents = screen.getByRole("region", { name: "集合文档" });
  const firstCollection = await within(collections).findByRole("button", { name: "选择资料集合" });
  const firstDocument = await within(documents).findByRole("button", { name: "选择Document A" });
  await waitFor(() => expect(scroll.isObserving(collections)).toBe(true));
  act(() => scroll.reveal(collections));
  const collection = await within(collections).findByRole("button", { name: "选择Second page" });
  expect(within(collections).getByRole("button", { name: "选择资料集合" })).toBe(firstCollection);
  expect(within(documents).queryByRole("button", { name: "选择Document B" })).toBeNull();

  await waitFor(() => expect(scroll.isObserving(documents)).toBe(true));
  act(() => scroll.reveal(documents));
  await within(documents).findByRole("button", { name: "选择Document B" });
  expect(within(documents).getByRole("button", { name: "选择Document A" })).toBe(firstDocument);

  collections.scrollTop = 137;
  documents.scrollTop = 200;
  fixture.settings.mockClear();
  fireEvent.click(collection);
  await waitFor(() => expect(within(documents).queryByRole("button", { name: "选择Document A" })).toBeNull());
  await within(documents).findByRole("button", { name: "选择Document C" });
  expect(collections.scrollTop).toBe(137);
  expect(documents.scrollTop).toBe(0);
  expect(within(collections).getByRole("button", { name: "选择Second page" })).toBe(collection);
  expect(fixture.settings.mock.calls.some(([request]) => request.action.kind === "list" && request.action.knowledge_subtype === "collection")).toBe(false);
  expect(fixture.settings.mock.calls.some(([request]) => request.action.kind === "list" && request.action.knowledge_collection?.id === "knowledge.second" && request.action.cursor === undefined)).toBe(true);
});

it.each([false, true])("walks inherited-only project pages and empty scopes on demand (visible project resource: %s)", async includeProject => {
  const fixture = sparseSettingsFixture();
  if (includeProject) fixture.catalogs.set(fixture.middleScope.project_id, [fixture.descriptor, fixture.projectRecord]);
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects: fixture.projects, utilityReady: true, onDetailChange: () => {} }, "knowledge", "all", "", "live"));
  await waitFor(() => expect(result.current.loadMore).toBeTypeOf("function"));
  expect(fixture.settings.mock.calls.some(([request]) => request.action.kind === "list" && request.target.project_id)).toBe(false);
  act(() => result.current.loadMore!());
  await waitFor(() => expect(result.current.loadingMore).toBe(false));
  expect(result.current.records.map(row => row.descriptor.ref.id)).toEqual(includeProject ? ["knowledge.first", "knowledge.sparse"] : ["knowledge.first"]);
  if (includeProject) {
    act(() => result.current.loadMore!());
    await waitFor(() => expect(result.current.loadingMore).toBe(false));
  }
  expect(result.current.loadMore).toBeUndefined();
  expect(result.current.loadMoreError).toBeUndefined();
});

it.each(["offset", "scope", "inventory", "revision"] as const)("rejects a continuation with mismatched %s", async malformed => {
  const fixture = pagedSettingsFixture(), original = fixture.settings.getMockImplementation()!;
  fixture.settings.mockImplementation(async request => {
    const response = await original(request);
    if (response.kind !== "settings" || response.value.kind !== "list" || !response.value.page.next_cursor) return response;
    const cursor = response.value.page.next_cursor;
    return { ...response, value: { ...response.value, page: { ...response.value.page, next_cursor: {
      ...cursor, ...(malformed === "offset" ? { offset: 0 } : malformed === "scope" ? { scope: projectScope } : malformed === "inventory" ? { system_inventory_digest: "c".repeat(64) } : { catalog_revision: 1 }),
    } } } };
  });
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects: [], utilityReady: true, onDetailChange: () => {} }, "knowledge", "global", "", "live"));
  await waitFor(() => expect(result.current.error).toMatch(/cursor_invalid/u));
  expect(result.current.loadMore).toBeUndefined();
});

it("keeps previously appended rows when a later scope returns an invalid cursor", async () => {
  const fixture = pagedSettingsFixture(), original = fixture.settings.getMockImplementation()!;
  fixture.settings.mockImplementation(async request => {
    const response = await original(request);
    if (!request.target.project_id || response.kind !== "settings" || response.value.kind !== "list") return response;
    return { ...response, value: { ...response.value, page: { ...response.value.page, next_cursor: { ...fixture.continuation, scope: projectScope, offset: 0 } } } };
  });
  const { result } = renderHook(() => useSettingsResources({ api: fixture.api, projects, utilityReady: true, onDetailChange: () => {} }, "knowledge", "all", "", "live"));
  await waitFor(() => expect(result.current.loadMore).toBeTypeOf("function"));
  act(() => result.current.loadMore!());
  await waitFor(() => expect(result.current.records).toHaveLength(2));
  act(() => result.current.loadMore!());
  await waitFor(() => expect(result.current.loadMoreError).toContain("cursor_invalid"));
  expect(result.current.records.map(row => row.descriptor.ref.id)).toEqual(["knowledge.first", "knowledge.second"]);
  expect(result.current.error).toBeUndefined();
});

it.each(["query", "lifecycle", "scope", "origin", "api"] as const)("discards the appended cursor when %s changes", async changed => {
  const fixture = pagedSettingsFixture(), replacement = pagedSettingsFixture();
  const initialProps = { api: fixture.api, query: "", lifecycle: "live" as "live" | "trashed", scope: "all" as SettingsScopeFilter, origin: "all" };
  const { result, rerender } = renderHook(({ api, query, lifecycle, scope, origin }) => useSettingsResources({ api, projects, utilityReady: true, onDetailChange: () => {} }, "knowledge", scope, query, lifecycle, origin === "all" ? {} : { origin: "user" }), { initialProps });
  await waitFor(() => expect(result.current.loadMore).toBeTypeOf("function"));
  act(() => result.current.loadMore!());
  await waitFor(() => expect(result.current.records).toHaveLength(2));
  fixture.settings.mockClear();
  rerender({
    ...initialProps,
    ...(changed === "query" ? { query: "new" } : changed === "lifecycle" ? { lifecycle: "trashed" as const } : changed === "scope" ? { scope: `project:${projectId}` as const } : changed === "origin" ? { origin: "user" } : { api: replacement.api }),
  });
  await waitFor(() => expect(result.current.records).toHaveLength(1));
  const settings = changed === "api" ? replacement.settings : fixture.settings;
  const requests = settings.mock.calls.map(([request]) => request.action).filter(action => action.kind === "list");
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(action => action.cursor === undefined)).toBe(true);
});
