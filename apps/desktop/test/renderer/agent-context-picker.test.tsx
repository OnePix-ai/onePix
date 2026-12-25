// @vitest-environment happy-dom
import type { WorkspaceGrantViewV1 } from "@onepix/contracts";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { AgentContextPicker } from "../../src/renderer/src/features/tasks/AgentContextPicker.js";

afterEach(cleanup);

const taskId = `task_${"a".repeat(26)}` as WorkspaceGrantViewV1["task_id"];
const grant: WorkspaceGrantViewV1 = {
  schema_version: 1, root_id: "root_global", task_id: taskId,
  output_prefix: `onepix-output/${taskId}`, writable_prefixes: [], revoked: false, revision: 0,
};

function fixture() {
  const getWorkspaceGrant = vi.fn<NonNullable<OnePixApi["project"]["getWorkspaceGrant"]>>();
  const api: Partial<OnePixApi["project"]> = {
    getWorkspaceGrant,
    captureFileForCreation: vi.fn(),
    listFiles: async scope => ({
      schema_version: 1, scope, scope_revision: 0, cursor: null,
      items: [{
        schema_version: 1, node_id: `project_node_${"a".repeat(26)}`, kind: "file",
        relative_path: "brief.md", label: "brief.md", expandable: false, size: 64,
      }],
    }),
  };
  const picker = (disabled = false, taskSessionId = "task_session_first") => (
    <AgentContextPicker
      context={{ api: api as OnePixApi["project"], scope: { kind: "global" }, taskSessionId, references: [], onAdd: vi.fn() }}
      disabled={disabled} importDisabled={false} onImport={vi.fn()}
    />
  );
  const user = userEvent.setup();
  const open = () => user.click(screen.getByRole("button", { name: "Add context" }));
  const select = async () => user.click(await screen.findByRole("button", { name: "brief.md" }));
  const reference = () => screen.getByRole("button", { name: "Reference in current task" });
  return { getWorkspaceGrant, open, picker, reference, select, user };
}

it("requests a grant only on open and never reuses an earlier permission after a failed read", async () => {
  const { getWorkspaceGrant, open, picker, reference, select, user } = fixture();
  getWorkspaceGrant.mockResolvedValueOnce(grant).mockRejectedValue(Error("unavailable"));
  const view = render(picker());
  view.rerender(picker(true));
  view.rerender(picker());
  expect(getWorkspaceGrant).not.toHaveBeenCalled();
  await open();
  await select();
  expect(getWorkspaceGrant).toHaveBeenCalledExactlyOnceWith("task_session_first");
  expect(reference()).toHaveProperty("disabled", false);
  await user.keyboard("{Escape}");
  await open();
  await select();
  expect(getWorkspaceGrant).toHaveBeenCalledTimes(2);
  expect(reference()).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "Import external file" })).toHaveProperty("disabled", false);
});

it.each(["close", "disable", "switch task"])("ignores an earlier grant after %s", async change => {
  const { getWorkspaceGrant, open, picker, reference, select, user } = fixture();
  const pending = Promise.withResolvers<WorkspaceGrantViewV1>();
  getWorkspaceGrant.mockReturnValueOnce(pending.promise).mockResolvedValue({ ...grant, revoked: true });
  const view = render(picker());
  await open();
  if (change === "switch task") {
    view.rerender(picker(false, "task_session_next"));
    expect(getWorkspaceGrant).toHaveBeenLastCalledWith("task_session_next");
  } else {
    if (change === "close") await user.keyboard("{Escape}");
    else {
      view.rerender(picker(true));
      view.rerender(picker());
    }
    expect(getWorkspaceGrant).toHaveBeenCalledOnce();
    await open();
  }
  await select();
  expect(reference()).toHaveProperty("disabled", true);
  await act(async () => pending.resolve(grant));
  expect(getWorkspaceGrant).toHaveBeenCalledTimes(2);
  expect(reference()).toHaveProperty("disabled", true);
});
