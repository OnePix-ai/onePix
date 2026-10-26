// @vitest-environment happy-dom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { ManualTaskEditor } from "../../src/renderer/src/features/tasks/ManualTaskEditor.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const detail = {
  agent_attempt_ids: [],
  conversation: [],
  created_at: "2026-09-02T00:00:00.000Z",
  display_title: "手动兔子短片",
  kind: "manual",
  manual_draft: { kind: "motion", prompt: "兔子跳舞" },
  output_policy: "global",
  phase: "idle",
  revision: 4,
  runs: [],
  schema_version: 1,
  task_session_id: `task_session_${"m".repeat(26)}`,
  updated_at: "2026-09-02T00:03:00.000Z",
} as TaskSessionDetailViewV1;

afterEach(() => cleanup());

describe("ManualTaskEditor", () => {
  it("shows run-only results without reporting an unavailable draft as a task failure", () => {
    const {manual_draft: _draft, ...runOnly} = detail;
    render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}>
      <ManualTaskEditor api={{taskSession:{}} as Pick<OnePixApi,"taskSession">} detail={{...runOnly,runs:[{task_id:"task_generated_child",ordinal:1,selected:true,status:"completed",artifact_available:true,updated_at:"2026-10-27T00:00:00.000Z"}]}} run={vi.fn()}/>
    </LocaleProvider>);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("此任务可在右侧预览或保存生成结果。")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  it.each(["saved", "failed"] as const)("saves the changed draft before opening the shared editor and only opens after a %s save", async outcome => {
    const current: TaskSessionDetailViewV1 = {...detail, revision: 6, creation: {
      schema_version: 2, task_session_id: detail.task_session_id, creation_id: "work_manual", aggregate_revision: 2, document_revision: 3,
      current_stage: "final", current_mode: "direct", phase: "completed", recoverable_status: {code: "completed", label: "Creation completed"},
      artifact_previews: {items: [], offset: 0, total_count: 0}, confirmations: {items: [], offset: 0, total_count: 0},
    }};
    const saved: TaskSessionDetailViewV1 = {...current, revision: 7, manual_draft: {kind: "motion", prompt: "保留修改后的草稿"}};
    let release!: () => void;
    const update = vi.fn<OnePixApi["taskSession"]["update"]>(async () => {
      await new Promise<void>(resolve => {release = resolve;});
      if (outcome === "failed") throw Error("conflict");
      return saved;
    });
    const onEditAndRerun = vi.fn();
    const run: React.ComponentProps<typeof ManualTaskEditor>["run"] = async (_operation, action) => {
      try {return await action(current);} catch {return undefined;}
    };
    render(<LocaleProvider settings={{get: async () => ({ui_language: "zh-CN"}), update: async value => value}} systemLanguages={["zh-CN"]}>
      <ManualTaskEditor api={{taskSession: {update}} as unknown as Pick<OnePixApi, "taskSession">} detail={{...current, revision: 4}} onEditAndRerun={onEditAndRerun} run={run}/>
    </LocaleProvider>);
    const input = screen.getByRole("textbox");
    await userEvent.clear(input);
    await userEvent.type(input, "保留修改后的草稿");
    await userEvent.click(screen.getByRole("button", {name: "编辑并再次生成"}));
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    expect(update.mock.calls[0]![0]).toMatchObject({schema_version: 1, task_session_id: current.task_session_id, expected_revision: 6, draft: {kind: "motion", prompt: "保留修改后的草稿"}});
    expect(onEditAndRerun).not.toHaveBeenCalled();
    await act(async () => {release();});
    if (outcome === "saved") await waitFor(() => expect(onEditAndRerun).toHaveBeenCalledWith(saved));
    else {expect(onEditAndRerun).not.toHaveBeenCalled(); expect((input as HTMLTextAreaElement).value).toBe("保留修改后的草稿");}
  });

  it("opens the complete manual form for another run of the same task", async () => {
    const onEditAndRerun = vi.fn();
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <ManualTaskEditor
          api={{ taskSession: {} } as Pick<OnePixApi, "taskSession">}
          detail={detail}
          onEditAndRerun={onEditAndRerun}
          run={vi.fn()}
        />
      </LocaleProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "编辑并再次生成" }));
    expect(onEditAndRerun).toHaveBeenCalledWith(detail);
  });
});
