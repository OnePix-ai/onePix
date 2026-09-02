// @vitest-environment happy-dom

import { cleanup, render, screen } from "@testing-library/react";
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
