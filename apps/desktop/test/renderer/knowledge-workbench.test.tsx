// @vitest-environment happy-dom

import type {
  RendererLibraryDetailV1,
  RendererLibraryPageV1,
} from "@onepix/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { KnowledgeWorkbench } from "../../src/renderer/src/features/libraries/KnowledgeWorkbench.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const UPDATED = "2026-08-15T10:00:00.000Z";
const COLLECTION = {
  created_at: UPDATED,
  description: "审核过的创作简报方法",
  display_name: "创作简报",
  id: "knowledge.creative-briefing",
  kind: "knowledge-collection" as const,
  origin: "packaged" as const,
  revision: 0,
  schema_version: 1 as const,
  scope: { kind: "global" as const },
  status: "active" as const,
  updated_at: UPDATED,
  version: "1.0.0" as const,
};
const DOCUMENT = {
  collection_id: COLLECTION.id,
  content: "先明确受众、目标和行动号召。",
  created_at: UPDATED,
  display_name: "简报核对表",
  id: "knowledge.creative-briefing.document",
  kind: "knowledge-document" as const,
  origin: "packaged" as const,
  revision: 0,
  schema_version: 1 as const,
  scope: { kind: "global" as const },
  status: "active" as const,
  updated_at: UPDATED,
};

function page(status: "active" | "disabled" = "active"): RendererLibraryPageV1 {
  return {
    items: [
      {
        display_name: COLLECTION.display_name,
        id: COLLECTION.id,
        kind: COLLECTION.kind,
        origin: "packaged",
        revision: status === "active" ? 0 : 1,
        schema_version: 1,
        scope: COLLECTION.scope,
        status,
        updated_at: UPDATED,
        version: COLLECTION.version,
      },
      {
        display_name: DOCUMENT.display_name,
        id: DOCUMENT.id,
        kind: DOCUMENT.kind,
        origin: "packaged",
        revision: 0,
        schema_version: 1,
        scope: DOCUMENT.scope,
        status: "active",
        updated_at: UPDATED,
      },
    ],
    schema_version: 1,
    total: 2,
  };
}

function harness(status: "active" | "disabled" = "active") {
  const library = {
    approve: vi.fn<OnePixApi["library"]["approve"]>(),
    deny: vi.fn<OnePixApi["library"]["deny"]>(),
    get: vi.fn<OnePixApi["library"]["get"]>(async (id) => ({
      audit: [],
      record: id === DOCUMENT.id ? DOCUMENT : {
        ...COLLECTION,
        ...(status === "disabled" ? {
          origin: "human-created" as const,
          packaged_ref: { id: COLLECTION.id, version: COLLECTION.version },
          revision: 1,
          status,
        } : {}),
      },
      schema_version: 1,
    } as RendererLibraryDetailV1)),
    history: vi.fn<OnePixApi["library"]["history"]>(async () => []),
    list: vi.fn<OnePixApi["library"]["list"]>(async () => page(status)),
    pending: vi.fn<OnePixApi["library"]["pending"]>(async () => []),
    mutate: vi.fn<OnePixApi["library"]["mutate"]>(async () => ({
      record: COLLECTION,
      schema_version: 1,
      status: "applied",
    })),
  } satisfies OnePixApi["library"];
  return library;
}

function renderWorkbench(api: OnePixApi["library"]) {
  const onDetailChange = vi.fn<(detail: React.ReactNode | undefined) => void>();
  function KnowledgeHost(): React.JSX.Element {
    const [publishedDetail, setPublishedDetail] = useState<React.ReactNode>();
    const publishDetail = useCallback((next: React.ReactNode | undefined) => {
      setPublishedDetail(next);
      onDetailChange(next);
    }, []);
    return (
      <>
        <KnowledgeWorkbench api={api} onDetailChange={publishDetail} projects={[]} utilityReady />
        <aside data-testid="knowledge-detail-host">{publishedDetail}</aside>
      </>
    );
  }
  render(
    <LocaleProvider
      settings={{ get: async () => ({ ui_language: "zh-CN" }), update: async (value) => value }}
      systemLanguages={["zh-CN"]}
    >
      <KnowledgeHost />
    </LocaleProvider>,
  );
  return onDetailChange;
}

afterEach(() => cleanup());

describe("KnowledgeWorkbench", () => {
  it("explains that knowledge is retrieved and cited on demand", async () => {
    renderWorkbench(harness());

    const surface = screen.getByTestId("library-workbench");
    expect(await within(surface).findByText("按需检索")).toBeDefined();
    expect(within(surface).getByText(
      "保存规范和参考资料；onePix 会在相关任务中检索并引用。",
    )).toBeDefined();
  });

  it("uses Knowledge consistently for the page heading", async () => {
    renderWorkbench(harness());

    const surface = screen.getByTestId("library-workbench");
    expect(await within(surface).findByRole("heading", { name: "知识" })).toBeDefined();
    expect(within(surface).queryByRole("heading", { name: "知识库" })).toBeNull();
  });

  it("lists collections before selected documents with packaged, scope, version, and citation status", async () => {
    const api = harness();
    renderWorkbench(api);
    const collections = await screen.findByRole("list", { name: "知识集合" });
    expect(within(collections).getByText("创作简报")).toBeDefined();
    expect(within(collections).getByText("内置默认")).toBeDefined();
    expect(within(collections).getByText("全局")).toBeDefined();
    expect(within(collections).getByText("1.0.0")).toBeDefined();
    const documents = screen.getByRole("list", { name: "集合文档" });
    expect(within(documents).getByText("简报核对表")).toBeDefined();

    await userEvent.click(within(documents).getByRole("button", { name: "选择简报核对表" }));
    expect(await screen.findByText("可检索")).toBeDefined();
    expect(screen.getByText("受管引用可用")).toBeDefined();
    expect(screen.getByText("先明确受众、目标和行动号召。")).toBeDefined();
    expect(document.body.textContent).not.toMatch(/\/Users\/|[A-Z]:\\/u);
  });

  it("marks documents under a disabled collection as unavailable for retrieval", async () => {
    const api = harness("disabled");
    renderWorkbench(api);
    const documents = await screen.findByRole("list", { name: "集合文档" });
    await userEvent.click(within(documents).getByRole("button", { name: "选择简报核对表" }));
    expect(await screen.findByText("不可检索")).toBeDefined();
    expect(screen.queryByText("可检索")).toBeNull();
  });

  it("shows only documents belonging to the selected collection", async () => {
    const api = harness();
    const secondCollection = {
      ...COLLECTION,
      display_name: "品牌语调",
      id: "knowledge.brand-voice",
    };
    const secondDocument = {
      ...DOCUMENT,
      collection_id: secondCollection.id,
      display_name: "语调指南",
      id: "knowledge.brand-voice.guide",
    };
    vi.mocked(api.list).mockResolvedValue({
      items: [
        ...page().items,
        {
          display_name: secondCollection.display_name,
          id: secondCollection.id,
          kind: secondCollection.kind,
          origin: secondCollection.origin,
          revision: secondCollection.revision,
          schema_version: 1,
          scope: secondCollection.scope,
          status: secondCollection.status,
          updated_at: secondCollection.updated_at,
          version: secondCollection.version,
        },
        {
          display_name: secondDocument.display_name,
          id: secondDocument.id,
          kind: secondDocument.kind,
          origin: secondDocument.origin,
          revision: secondDocument.revision,
          schema_version: 1,
          scope: secondDocument.scope,
          status: secondDocument.status,
          updated_at: secondDocument.updated_at,
        },
      ],
      schema_version: 1,
      total: 4,
    });
    vi.mocked(api.get).mockImplementation(async (id) => ({
      audit: [],
      record: id === DOCUMENT.id
        ? DOCUMENT
        : id === secondDocument.id
        ? secondDocument
        : id === secondCollection.id
        ? secondCollection
        : COLLECTION,
      schema_version: 1,
    } as RendererLibraryDetailV1));
    renderWorkbench(api);

    const documents = await screen.findByRole("list", { name: "集合文档" });
    expect(within(documents).getByText("简报核对表")).toBeDefined();
    expect(within(documents).queryByText("语调指南")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "选择品牌语调" }));
    expect(await within(documents).findByText("语调指南")).toBeDefined();
    expect(within(documents).queryByText("简报核对表")).toBeNull();
  });

  it("bounds detail enrichment below the library transport limit", async () => {
    const api = harness();
    const documents = Array.from({ length: 70 }, (_, index) => ({
      ...DOCUMENT,
      display_name: `文档 ${index}`,
      id: `knowledge.creative-briefing.document-${index}`,
    }));
    vi.mocked(api.list).mockResolvedValue({
      items: [
        page().items[0]!,
        ...documents.map((document) => ({
          display_name: document.display_name,
          id: document.id,
          kind: document.kind,
          origin: document.origin,
          revision: document.revision,
          schema_version: 1 as const,
          scope: document.scope,
          status: document.status,
          updated_at: document.updated_at,
        })),
      ],
      schema_version: 1,
      total: 71,
    });
    let active = 0;
    let maximum = 0;
    vi.mocked(api.get).mockImplementation(async (id) => {
      active += 1;
      maximum = Math.max(maximum, active);
      if (active > 32) throw new Error("transport saturated");
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return {
        audit: [],
        record: id === COLLECTION.id
          ? COLLECTION
          : documents.find((document) => document.id === id)!,
        schema_version: 1,
      } as RendererLibraryDetailV1;
    });
    renderWorkbench(api);

    const list = await screen.findByRole("list", { name: "集合文档" });
    expect(await within(list).findByText("文档 69")).toBeDefined();
    expect(maximum).toBeLessThanOrEqual(8);
  });

  it("makes packaged editing an explicit local override and labels Trash2 as disable projection", async () => {
    const api = harness();
    renderWorkbench(api);
    const collections = await screen.findByRole("list", { name: "知识集合" });
    const edit = within(collections).getByRole("button", { name: "编辑创作简报" });
    const disable = within(collections).getByRole("button", { name: "停用本地投影：创作简报" });
    expect(edit.textContent).toBe("");
    expect(disable.textContent).toBe("");
    expect(disable.getAttribute("title")).toBe("停用本地投影");

    await userEvent.click(edit);
    expect(await screen.findByText("编辑内置内容会创建本地覆盖")).toBeDefined();
    expect(screen.getByRole("button", { name: "创建本地覆盖" })).toBeDefined();

    await userEvent.click(disable);
    await userEvent.click(screen.getByRole("button", { name: "确认停用" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({
      expected_revision: 0,
      operation: "disable",
      record_id: COLLECTION.id,
      schema_version: 1,
    }));
  });

  it("deletes a local-only collection instead of applying packaged projection controls", async () => {
    const api = harness();
    const localCollection = {
      ...COLLECTION,
      display_name: "本地知识",
      id: "knowledge.local",
      origin: "human-created" as const,
    };
    vi.mocked(api.list).mockResolvedValue({
      items: [{
        display_name: localCollection.display_name,
        id: localCollection.id,
        kind: localCollection.kind,
        origin: localCollection.origin,
        revision: localCollection.revision,
        schema_version: 1,
        scope: localCollection.scope,
        status: localCollection.status,
        updated_at: localCollection.updated_at,
        version: localCollection.version,
      }],
      schema_version: 1,
      total: 1,
    });
    vi.mocked(api.get).mockResolvedValue({ audit: [], record: localCollection, schema_version: 1 });
    renderWorkbench(api);
    const list = await screen.findByRole("list", { name: "知识集合" });
    expect(within(list).queryByText("内置默认")).toBeNull();
    const remove = within(list).getByRole("button", { name: "删除本地知识" });
    await userEvent.click(remove);
    await userEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({
      expected_revision: 0,
      operation: "delete",
      record_id: localCollection.id,
      schema_version: 1,
    }));
  });

  it("restores a disabled packaged projection instead of deleting packaged content", async () => {
    const api = harness("disabled");
    renderWorkbench(api);
    const collections = await screen.findByRole("list", { name: "知识集合" });
    expect(within(collections).getByText("已停用默认")).toBeDefined();
    await userEvent.click(within(collections).getByRole("button", { name: "恢复创作简报" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({
      expected_revision: 1,
      operation: "restore",
      record_id: COLLECTION.id,
      schema_version: 1,
    }));
  });

  it("keeps collection fields through a revision conflict until an explicit retry choice", async () => {
    const api = harness();
    vi.mocked(api.mutate).mockResolvedValueOnce({
      current: { ...COLLECTION, description: "服务端说明", revision: 2 },
      schema_version: 1,
      status: "conflict",
    });
    renderWorkbench(api);
    const collections = await screen.findByRole("list", { name: "知识集合" });
    await userEvent.click(within(collections).getByRole("button", { name: "编辑创作简报" }));
    const description = await screen.findByLabelText("说明");
    await userEvent.clear(description);
    await userEvent.type(description, "保留我的知识草稿");
    await userEvent.click(screen.getByRole("button", { name: "创建本地覆盖" }));

    expect(await screen.findByText("记录已更新，当前修订 2")).toBeDefined();
    expect((description as HTMLTextAreaElement).value).toBe("保留我的知识草稿");
    expect(screen.getByRole("button", { name: "重试保存" })).toHaveProperty("disabled", true);
    await userEvent.click(screen.getByRole("button", { name: "保留草稿值" }));
    await userEvent.click(screen.getByRole("button", { name: "重试保存" }));
    expect(api.mutate).toHaveBeenLastCalledWith(expect.objectContaining({
      expected_revision: 2,
      record: expect.objectContaining({ description: "保留我的知识草稿" }),
    }));
  });

  it("creates and deletes a local document inside the selected collection", async () => {
    const api = harness();
    const localCollection = {
      ...COLLECTION,
      display_name: "本地知识",
      id: "knowledge.local",
      origin: "human-created" as const,
    };
    const localDocument = {
      ...DOCUMENT,
      collection_id: localCollection.id,
      display_name: "本地文档",
      id: "knowledge.local.document",
      origin: "human-created" as const,
    };
    vi.mocked(api.list).mockResolvedValue({
      items: [
        {
          display_name: localCollection.display_name,
          id: localCollection.id,
          kind: localCollection.kind,
          origin: localCollection.origin,
          revision: localCollection.revision,
          schema_version: 1,
          scope: localCollection.scope,
          status: localCollection.status,
          updated_at: localCollection.updated_at,
          version: localCollection.version,
        },
        {
          display_name: localDocument.display_name,
          id: localDocument.id,
          kind: localDocument.kind,
          origin: localDocument.origin,
          revision: localDocument.revision,
          schema_version: 1,
          scope: localDocument.scope,
          status: localDocument.status,
          updated_at: localDocument.updated_at,
        },
      ],
      schema_version: 1,
      total: 2,
    });
    vi.mocked(api.get).mockImplementation(async (id) => ({
      audit: [],
      record: id === localCollection.id ? localCollection : localDocument,
      schema_version: 1,
    }));
    renderWorkbench(api);

    await userEvent.click(await screen.findByRole("button", { name: "新建文档" }));
    const editor = await screen.findByRole("form", { name: "知识文档详情" });
    await userEvent.clear(within(editor).getByLabelText("知识文档 ID"));
    await userEvent.type(within(editor).getByLabelText("知识文档 ID"), "knowledge.local.new");
    await userEvent.type(within(editor).getByLabelText("文档名称"), "新文档");
    await userEvent.type(within(editor).getByLabelText("文档内容"), "本地内容");
    expect(within(editor).queryByRole("combobox")).toBeNull();
    await userEvent.click(within(editor).getByRole("button", { name: "保存文档" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith(expect.objectContaining({
      expected_revision: null,
      operation: "upsert",
      record: expect.objectContaining({
        collection_id: localCollection.id,
        content: "本地内容",
        display_name: "新文档",
        kind: "knowledge-document",
        scope: localCollection.scope,
      }),
      record_id: "knowledge.local.new",
    })));

    const documents = await screen.findByRole("list", { name: "集合文档" });
    const remove = within(documents).getByRole("button", { name: "删除本地文档" });
    await userEvent.click(remove);
    const dialog = screen.getByRole("dialog", { name: "删除本地文档" });
    const cancel = within(dialog).getByRole("button", { name: "取消" });
    expect(document.activeElement).toBe(cancel);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "删除本地文档" })).toBeNull();
    expect(document.activeElement).toBe(remove);
    await userEvent.click(remove);
    await userEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({
      expected_revision: 0,
      operation: "delete",
      record_id: localDocument.id,
      schema_version: 1,
    }));
  });

  it("keeps local document fields through a revision conflict until explicit retry", async () => {
    const api = harness();
    const localDocument = {
      ...DOCUMENT,
      display_name: "本地文档",
      id: "knowledge.creative-briefing.local",
      origin: "human-created" as const,
    };
    vi.mocked(api.list).mockResolvedValue({
      items: [
        page().items[0]!,
        {
          display_name: localDocument.display_name,
          id: localDocument.id,
          kind: localDocument.kind,
          origin: localDocument.origin,
          revision: localDocument.revision,
          schema_version: 1,
          scope: localDocument.scope,
          status: localDocument.status,
          updated_at: localDocument.updated_at,
        },
      ],
      schema_version: 1,
      total: 2,
    });
    vi.mocked(api.get).mockImplementation(async (id) => ({
      audit: [],
      record: id === COLLECTION.id ? COLLECTION : localDocument,
      schema_version: 1,
    }));
    vi.mocked(api.mutate).mockResolvedValueOnce({
      current: { ...localDocument, content: "服务端文档", revision: 2 },
      schema_version: 1,
      status: "conflict",
    });
    renderWorkbench(api);

    const documents = await screen.findByRole("list", { name: "集合文档" });
    await userEvent.click(within(documents).getByRole("button", { name: "编辑本地文档" }));
    const editor = await screen.findByRole("form", { name: "知识文档详情" });
    const content = within(editor).getByLabelText("文档内容");
    await userEvent.clear(content);
    await userEvent.type(content, "保留我的文档草稿");
    await userEvent.click(within(editor).getByRole("button", { name: "保存文档" }));

    expect(await within(editor).findByText("记录已更新，当前修订 2")).toBeDefined();
    expect((content as HTMLTextAreaElement).value).toBe("保留我的文档草稿");
    await userEvent.click(within(editor).getByRole("button", { name: "保留草稿值" }));
    await userEvent.click(within(editor).getByRole("button", { name: "重试保存" }));
    expect(api.mutate).toHaveBeenLastCalledWith(expect.objectContaining({
      expected_revision: 2,
      record: expect.objectContaining({ content: "保留我的文档草稿" }),
    }));
  });
});
