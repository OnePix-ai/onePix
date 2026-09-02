// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { TaskSessionRoute } from "../../src/renderer/src/features/tasks/TaskSessionRoute.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const ID = `task_session_${"a".repeat(26)}` as const;

function detail(revision = 1): TaskSessionDetailViewV1 {
  return {
    agent_attempt_ids: [],
    conversation: [
      {
        event_id: `task_session_event_${"b".repeat(26)}`,
        payload: { message: "做一条兔子视频", type: "user.message" },
        schema_version: 1,
        sequence: 0,
        task_session_id: ID,
        timestamp: "2026-09-02T00:00:00.000Z",
      },
      {
        event_id: `task_session_event_${"c".repeat(26)}`,
        payload: {
          item_count: 2,
          kind: "memory",
          status: "completed",
          type: "process.activity",
        },
        schema_version: 1,
        sequence: 1,
        task_session_id: ID,
        timestamp: "2026-09-02T00:00:01.000Z",
      },
      {
        event_id: `task_session_event_${"d".repeat(26)}`,
        payload: {
          decision: "continue",
          message: "你希望画风偏卡通还是写实？",
          rolling_summary: "用户想制作兔子视频。",
          rolling_summary_revision: 1,
          type: "assistant.reply",
        },
        schema_version: 1,
        sequence: 2,
        task_session_id: ID,
        timestamp: "2026-09-02T00:00:02.000Z",
      },
    ],
    created_at: "2026-09-02T00:00:00.000Z",
    display_title: "兔子短片",
    kind: "agent",
    output_policy: "global",
    phase: "conversing",
    revision,
    runs: [],
    schema_version: 1,
    task_session_id: ID,
    updated_at: "2026-09-02T00:00:02.000Z",
  };
}

function renderRoute(onChanged = vi.fn()) {
  let current = detail();
  const send = vi.fn(async () => {
    current = detail(current.revision + 1);
    return current;
  });
  const generate = vi.fn(async () => current);
  const api = {
    taskSession: {
      generate,
      get: vi.fn(async () => current),
      send,
      subscribe: vi.fn(() => () => undefined),
    },
  } as unknown as OnePixApi;
  render(
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}
      systemLanguages={["zh-CN"]}
    >
      <TaskSessionRoute
        api={api}
        onChanged={onChanged}
        taskSessionId={ID}
        utilityReady
      />
    </LocaleProvider>,
  );
  return { api, generate, onChanged, send };
}

afterEach(() => cleanup());

describe("TaskSessionRoute", () => {
  it("restores persisted conversation, folds safe process details, and keeps Send separate from Generate", async () => {
    const { generate, onChanged, send } = renderRoute();
    expect(await screen.findByText("你希望画风偏卡通还是写实？")).toBeDefined();
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(1));
    const process = screen.getByText("任务过程 · 1 步").closest("details");
    expect(process?.hasAttribute("open")).toBe(false);
    await userEvent.click(screen.getByText("任务过程 · 1 步"));
    expect(within(process!).getByText("已加载记忆")).toBeDefined();
    expect(within(process!).getByText("2")).toBeDefined();

    const composer = screen.getByRole("textbox", { name: "对话消息" });
    await userEvent.type(composer, "卡通风格");
    await userEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({
      message: "卡通风格",
      task_session_id: ID,
    })));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(2));
    expect(generate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "生成方案" }));
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
  });

  it("restores every persisted conversation page", async () => {
    const events = Array.from({ length: 101 }, (_, sequence) => ({
      event_id: `task_session_event_${sequence.toString(36).padStart(26, "0")}`,
      payload: { message: `消息 ${sequence}`, type: "user.message" as const },
      schema_version: 1 as const,
      sequence,
      task_session_id: ID,
      timestamp: "2026-09-02T00:00:00.000Z",
    }));
    const get = vi.fn<OnePixApi["taskSession"]["get"]>(async (request) => ({
      ...detail(),
      conversation: request.conversation_after_sequence === undefined
        ? events.slice(0, 100)
        : events.slice(100),
      ...(request.conversation_after_sequence === undefined
        ? { conversation_next_cursor: 99 }
        : {}),
    }));
    const api = {
      history: {},
      taskSession: {
        get,
        subscribe: vi.fn(() => () => undefined),
      },
    } as unknown as OnePixApi;
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskSessionRoute api={api} taskSessionId={ID} utilityReady />
      </LocaleProvider>,
    );
    expect(await screen.findByText("消息 100")).toBeDefined();
    expect(get).toHaveBeenCalledWith(expect.objectContaining({
      conversation_after_sequence: 99,
    }));
  });
});
