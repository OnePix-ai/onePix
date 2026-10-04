// @vitest-environment happy-dom
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, it, expect, vi } from "vitest";
import { ResourceSettingsEditor } from "../../src/renderer/src/features/libraries/ResourceSettingsEditor.js";
import { ResourceSettingsRecovery } from "../../src/renderer/src/features/libraries/ResourceSettingsRecovery.js";
import { renderSettings, settingsFixture } from "./settings-resource-fixture.js";
import type { SettingsResourceValue } from "@onepix/contracts";
afterEach(cleanup);
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return {
    promise,
    resolve
  };
};
it("saves metadata edited while the initial document section is pending with the original text", async () => {
  const f = settingsFixture("knowledge"),
    section = deferred<SettingsResourceValue>(),
    mutate = vi.fn(async () => true);
  f.settings.mockImplementation(async () => ({
    kind: "settings",
    value: await section.promise
  }));
  const record = {
    descriptor: f.descriptor,
    body: {
      schema_version: 1,
      subtype: "document",
      collection: f.descriptor.ref,
      source: {
        origin: {
          kind: "imported_file"
        },
        usage: {
          state: "unknown"
        }
      },
      sections: [{
        id: "text"
      }]
    }
  } as any;
  renderSettings(() => <ResourceSettingsEditor api={f.api} projects={[]} kind="document" record={record} scope={{
    kind: "global"
  }} collections={[]} busy={false} mutate={mutate} onSaved={() => {}} />, f.api);
  const user = userEvent.setup();
  const name = await screen.findByLabelText("名称");
  await user.clear(name);
  await user.type(name, "Renamed while loading");
  await act(async () => section.resolve({
    kind: "read_section",
    page: {
      text: "Original imported text",
      offset: 0,
      total_bytes: 22
    }
  }));
  await waitFor(() => expect((screen.getByLabelText("文档内容") as HTMLTextAreaElement).value).toBe("Original imported text"));
  await user.click(screen.getByRole("button", {
    name: "保存文档"
  }));
  expect(mutate).toHaveBeenCalledWith({
    kind: "global"
  }, expect.objectContaining({
    kind: "save_document",
    text: "Original imported text",
    fields: expect.objectContaining({
      name: "Renamed while loading"
    })
  }));
});
it("binds recovery readiness to the exact latest inspected source when A resolves after B", async () => {
  const f = settingsFixture("memory"),
    a = deferred<SettingsResourceValue>(),
    b = deferred<SettingsResourceValue>(),
    mutate = vi.fn(async () => true);
  const items = ["a", "b"].map(id => ({
    id,
    revision: 0,
    digest: id.repeat(64),
    scope: {
      kind: "global" as const
    },
    name: id,
    kind: "memory" as const,
    origin: "agent-created",
    status: "active"
  }));
  f.settings.mockImplementation(async ({
    action
  }) => ({
    kind: "settings",
    value: action.kind === "recovery_list" ? {
      kind: "recovery_list",
      items,
      offset: 0,
      total_count: 2
    } : await (action.kind === "recovery_read" && action.source_id === "a" ? a.promise : b.promise)
  }));
  renderSettings(() => <ResourceSettingsRecovery api={f.api} kind="memory" scope={{
    kind: "global"
  }} busy={false} mutate={mutate} />, f.api);
  const user = userEvent.setup();
  await user.click(screen.getByText("旧格式保留记录"));
  await user.click(await screen.findByRole("button", {
    name: /^a ·/
  }));
  await user.click(screen.getByRole("button", {
    name: /^b ·/
  }));
  expect(screen.getByRole("button", {
    name: "导入保留副本"
  }).hasAttribute("disabled")).toBe(true);
  await act(async () => b.resolve({
    kind: "recovery_read",
    page: {
      text: "SOURCE B",
      offset: 0,
      total_bytes: 8
    }
  }));
  await screen.findByText("SOURCE B");
  await act(async () => a.resolve({
    kind: "recovery_read",
    page: {
      text: "SOURCE A",
      offset: 0,
      total_bytes: 8
    }
  }));
  expect(screen.queryByText("SOURCE A")).toBeNull();
  await user.click(screen.getByRole("button", {
    name: "导入保留副本"
  }));
  expect(mutate).toHaveBeenCalledWith({
    kind: "global"
  }, expect.objectContaining({
    source_id: "b",
    source_digest: "b".repeat(64)
  }));
});
it("cannot clear B after the displayed default A was concurrently replaced", async () => {
  const f = settingsFixture("memory"),
    mutate = vi.fn(async () => true),
    displayed = {
      schema_version: 1 as const,
      scope: {
        kind: "global" as const
      },
      kind: "memory" as const,
      purpose: "creation",
      revision: 7,
      target: f.descriptor.ref,
      updated_at: "2026-09-12T00:00:00Z"
    };
  f.descriptor.default_bindings = [displayed];
  f.settings.mockImplementation(async () => ({
    kind: "settings",
    value: {
      kind: "get_default",
      binding: {
        ...displayed,
        revision: 8,
        target: {
          ...displayed.target,
          id: "memory.b"
        }
      }
    }
  }));
  renderSettings(() => <ResourceSettingsEditor api={f.api} projects={[]} kind="memory" record={{
    descriptor: f.descriptor,
    body: f.body as any
  }} scope={{
    kind: "global"
  }} collections={[]} busy={false} mutate={mutate} onSaved={() => {}} />, f.api);
  await userEvent.setup().click(screen.getByRole("button", {
    name: "清除创作默认"
  }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("revision_conflict"));
  expect(mutate).not.toHaveBeenCalled();
});
it("refreshes a selected global detail after paging to B without replacing its dirty draft", async () => {
  const {
    MemoryWorkbench
  } = await import("../../src/renderer/src/features/libraries/MemoryWorkbench.js");
  const f = settingsFixture("memory"),
    original = f.settings.getMockImplementation()!,
    project_id = `project_${"b".repeat(26)}`;
  let updated = false;
  f.settings.mockImplementation(async request => {
    const value = await original(request);
    if (request.action.kind === "list" && request.target.project_id && value.kind === "settings" && value.value.kind === "list") return {
      kind: "settings",
      value: {
        kind: "list",
        page: {
          ...value.value.page,
          scope: {
            kind: "project",
            project_id
          },
          items: [],
          total_count: 0
        }
      }
    };
    if (request.action.kind === "changes" && !request.target.project_id && value.kind === "settings" && value.value.kind === "changes" && updated) return {
      kind: "settings",
      value: {
        kind: "changes",
        page: {
          ...value.value.page,
          catalog_revision: 1,
          through_revision: 1
        }
      }
    };
    return value;
  });
  renderSettings(MemoryWorkbench, f.api, [{
    project_id,
    display_name: "B"
  }]);
  const user = userEvent.setup();
  const content = await screen.findByLabelText("内容");
  await user.clear(content);
  await user.type(content, "Retained draft");
  await user.click(screen.getByRole("button", {
    name: "下一页资源"
  }));
  await waitFor(() => expect(f.settings.mock.calls.some(([request]) => request.target.project_id === project_id && request.action.kind === "list")).toBe(true));
  f.records[0] = {
    ...f.descriptor,
    ref: {
      ...f.descriptor.ref,
      revision: 1,
      digest: "d".repeat(64)
    },
    state_revision: 3
  };
  updated = true;
  await screen.findByText("资源已有更新版本，请比较后再保存保留的草稿。", {}, {
    timeout: 4500
  });
  expect((screen.getByLabelText("内容") as HTMLTextAreaElement).value).toBe("Retained draft");
  expect(f.settings.mock.calls.some(([request]) => request.action.kind === "read" && request.action.page.ref.revision === 1)).toBe(true);
});
