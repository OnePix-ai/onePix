// @vitest-environment happy-dom
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ResourceCatalogCursor, ResourceScope } from "@onepix/domain";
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
  expect(fixture.settings.mock.calls.filter(([request]) => request.action.kind === "list").at(-1)?.[0].action)
    .toMatchObject({ kind: "list", cursor: fixture.continuation });
  act(() => result.current.previous!());
  await waitFor(() => expect(result.current.records[0]?.descriptor.ref.id).toBe("memory.first"));
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.previous).toBeUndefined();
});

it.each(["query", "lifecycle", "scope", "local-filter"] as const)("resets page history before sending a new %s request", async changed => {
  const fixture = pagedSettingsFixture();
  const initialProps = { query: "", lifecycle: "live" as "live" | "trashed", scope: "all" as SettingsScopeFilter, filter: "all" };
  const { result, rerender } = renderHook(({ query, lifecycle, scope, filter }) => useSettingsResources({ api: fixture.api, projects, utilityReady: true, onDetailChange: () => {} }, "memory", scope, query, lifecycle, filter), { initialProps });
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
  const pagination = await screen.findByRole("navigation", { name: "资源分页" });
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

it("resets Knowledge pagination when the selected collection filter is applied or cleared", async () => {
  const fixture = settingsFixture("knowledge"), original = fixture.settings.getMockImplementation()!;
  const second = resourceDescriptor("knowledge.second", "knowledge", "Second collection", 0);
  fixture.records.push(second);
  const cursor: ResourceCatalogCursor = { schema_version: 1, scope: globalScope, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: 1 };
  fixture.settings.mockImplementation(async request => {
    if (request.action.kind !== "list") return original(request);
    return { kind: "settings", value: { kind: "list", page: { schema_version: 1, scope: globalScope, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: request.action.cursor ? 1 : 0, total_count: 2, items: [request.action.cursor ? second : fixture.descriptor], ...(request.action.cursor ? {} : { next_cursor: cursor }) } } };
  });
  renderSettings(KnowledgeWorkbench, fixture.api);
  const pagination = await screen.findByRole("navigation", { name: "资源分页" });
  const next = within(pagination).getByRole("button", { name: "下一页" }) as HTMLButtonElement;
  await waitFor(() => expect(next.disabled).toBe(false));
  fireEvent.click(next);
  fireEvent.click(await screen.findByRole("button", { name: "选择Second collection" }));
  await waitFor(() => expect(within(pagination).getByText("第 1 页")).toBeDefined());
  expect(await screen.findByDisplayValue("Second collection")).toBeDefined();
  await waitFor(() => expect(next.disabled).toBe(false));
  fireEvent.click(next);
  await screen.findByRole("button", { name: "选择Second collection" });
  expect(within(pagination).getByText("第 2 页")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "本页全部文档" }));
  await waitFor(() => expect(within(pagination).getByText("第 1 页")).toBeDefined());
});
