// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { RendererProjectSummaryV1 } from "@onepix/contracts";
import type { ResourceDescriptor } from "@onepix/domain";
import type { OnePixApi } from "../../src/preload/api.js";
import { SkillWorkbench } from "../../src/renderer/src/features/libraries/SkillWorkbench.js";
import { resourceDescriptor, taskResourceApi } from "../task-resource-fixtures.js";
import { renderSettings } from "./settings-resource-fixture.js";

afterEach(cleanup);

const project: RendererProjectSummaryV1 = {
  schema_version: 1,
  project_id: `project_${"a".repeat(26)}`,
  display_name: "项目一",
  availability: "available",
  revision: 0,
};

function skillArchiveFixture() {
  const base = resourceDescriptor("ffmpeg", "skill", "FFmpeg", 3);
  const builtin = { ...base, system_protected: true, origin: "system" as const };
  const records: ResourceDescriptor[] = [builtin];
  const settings = vi.fn<OnePixApi["taskResources"]["settings"]>(async ({ target, action }) => {
    const scope = target.kind === "workspace" && target.project_id
      ? { kind: "project" as const, project_id: target.project_id }
      : { kind: "global" as const };
    const position = { schema_version: 1 as const, scope, system_inventory_digest: "b".repeat(64), catalog_revision: 0 };
    if (action.kind === "list") {
      const items = records.filter(record => JSON.stringify(record.ref.scope) === JSON.stringify(scope));
      return { kind: "settings", value: { kind: "list", page: { ...position, query_digest: "a".repeat(64), offset: 0, total_count: items.length, items } } };
    }
    if (action.kind === "changes") return { kind: "settings", value: { kind: "changes", page: { ...position, after_revision: 0, through_revision: 0, items: [] } } };
    if (action.kind === "pending") return { kind: "settings", value: { kind: "pending", action: null, running: false } };
    if (action.kind === "effect_for_resource") return { kind: "settings", value: { kind: "effect_absent" } };
    if (action.kind === "get") {
      const descriptor = records.find(record => record.ref.id === action.identity.id) ?? null;
      return { kind: "settings", value: { kind: "get", descriptor, body_summary: { subtype: "skill" } } };
    }
    if (action.kind === "read") {
      const descriptor = records.find(record => record.ref.id === action.page.ref.id)!;
      const text = JSON.stringify({
        schema_version: 1,
        manifest: {
          schema_version: 2,
          id: descriptor.ref.id,
          version: "1.0.0",
          description: "Review video",
          capabilities: ["text"],
          dependencies: { commands: [], skills: [] },
          permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] },
          execution: { worker_role: "reviewer", max_turns: 1, max_retries: 0, completion_artifact_kinds: ["text"] },
        },
        markdown: `---\nname: ${descriptor.ref.id}\ndescription: Review video\n---\nReview the requested source.`,
        files: [],
        resource_dependencies: [],
        examples: [{ id: "example", input: "Review the video", execution: { kind: "text" }, criteria: [{ id: "source", instruction: "Use the requested source" }] }],
      });
      const recorded_state = { ref: descriptor.ref, state_revision: descriptor.state_revision, status: descriptor.status };
      return { kind: "settings", value: { kind: "read", page: { format: "json", ref: descriptor.ref, metadata: descriptor, recorded_state, current_state: null, text, offset: 0, total_bytes: text.length } } };
    }
    throw Error(`Unexpected ${action.kind}`);
  });
  const importSkill = vi.fn<OnePixApi["taskResources"]["importSkill"]>();
  const exportSkill = vi.fn<OnePixApi["taskResources"]["exportSkill"]>();
  return {
    records, builtin, importSkill, exportSkill, settings,
    api: { ...taskResourceApi(records), settings, importSkill, exportSkill },
  };
}

it("imports a skill into the selected project and opens its catalog record", async () => {
  const { api, importSkill, records, settings } = skillArchiveFixture();
  const base = resourceDescriptor("portable-review", "skill", "便携审片", 0);
  const ref = { ...base.ref, scope: { kind: "project" as const, project_id: project.project_id } };
  const imported = { ...base, ref, status: { ...base.status, effective_ref: null, requested_enabled: false } };
  importSkill.mockImplementationOnce(async () => {
    records.push(imported);
    return { kind: "import", descriptor: imported };
  });
  renderSettings(SkillWorkbench, api, [project]);
  await screen.findByRole("button", { name: "选择FFmpeg" });
  fireEvent.change(screen.getByRole("combobox", { name: "范围" }), { target: { value: `project:${project.project_id}` } });
  await userEvent.click(screen.getByRole("button", { name: "导入技能包" }));
  expect(importSkill).toHaveBeenCalledWith({ target: { kind: "workspace", project_id: project.project_id } });
  const row = await screen.findByRole("button", { name: "选择便携审片" });
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(await screen.findByDisplayValue("便携审片")).toBeDefined();
  expect(settings.mock.calls.some(([request]) => request.action.kind === "save_skill")).toBe(false);
});

it("exports the selected built-in skill at its exact revision", async () => {
  const { api, builtin, exportSkill } = skillArchiveFixture();
  exportSkill.mockResolvedValueOnce({ kind: "export" });
  renderSettings(SkillWorkbench, api);
  await userEvent.click(await screen.findByRole("button", { name: "导出技能包" }));
  expect(exportSkill).toHaveBeenCalledExactlyOnceWith({ ref: builtin.ref });
  expect(await screen.findByText("技能包已导出")).toBeDefined();
});

it("treats cancellation as an unchanged catalog and reports a name conflict", async () => {
  const { api, importSkill, settings } = skillArchiveFixture();
  importSkill.mockResolvedValueOnce({ kind: "cancelled" }).mockResolvedValueOnce({ kind: "error", code: "name_conflict" });
  renderSettings(SkillWorkbench, api);
  await screen.findByRole("button", { name: "选择FFmpeg" });
  const lists = () => settings.mock.calls.filter(([request]) => request.action.kind === "list");
  const initialLoads = lists().length;
  const getImport = () => screen.getByRole<HTMLButtonElement>("button", { name: "导入技能包" });
  await userEvent.click(getImport());
  await waitFor(() => expect(getImport().disabled).toBe(false));
  expect(lists()).toHaveLength(initialLoads);
  await userEvent.click(getImport());
  expect((await screen.findByRole("alert")).textContent).toContain("当前范围已有同名技能");
});
