// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { HistoryDetailV1, TaskSessionRunSummaryV1 } from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import {
  selectDefaultRun,
  TaskRunPanel,
} from "../../src/renderer/src/features/tasks/TaskRunPanel.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const older: TaskSessionRunSummaryV1 = {
  artifact_available: true,
  ordinal: 1,
  selected: false,
  status: "completed",
  task_id: "task_older",
  updated_at: "2026-09-02T00:00:00.000Z",
};
const newer: TaskSessionRunSummaryV1 = {
  artifact_available: false,
  ordinal: 2,
  selected: true,
  status: "failed",
  task_id: "task_newer",
  updated_at: "2026-09-02T00:01:00.000Z",
};

afterEach(() => cleanup());

describe("TaskRunPanel", () => {
  it("keeps the latest successful artifact selected and exposes save/export parity", async () => {
    expect(selectDefaultRun([older, newer])).toBe("task_older");
    const get = vi.fn(async (taskId: string) => ({
      export_eligible: taskId === "task_older",
      final_media: taskId === "task_older" ? {
        url: "onepix-media://history_media_aaaaaaaaaaaaaaaaaaaaaaaaaa/" +
          `${"a".repeat(64)}.mp4`,
      } : undefined,
      summary: { status: taskId === "task_older" ? "completed" : "failed", task_id: taskId },
    } as unknown as HistoryDetailV1));
    const saveVideo = vi.fn(async () => ({ schema_version: 1, status: "saved" as const }));
    const exportTask = vi.fn(async () => ({ schema_version: 1, status: "exported" as const }));
    const api = { history: { exportTask, get, saveVideo } } as unknown as OnePixApi;
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskRunPanel api={api} runs={[older, newer]} />
      </LocaleProvider>,
    );
    await waitFor(() => expect((screen.getByRole("combobox", {
      name: "选择生成版本",
    }) as HTMLSelectElement).value).toBe("task_older"));
    await userEvent.click(screen.getByRole("button", { name: "保存最终视频" }));
    await waitFor(() => expect(saveVideo).toHaveBeenCalledWith("task_older"));
    await userEvent.click(screen.getByRole("button", { name: "导出归档" }));
    await waitFor(() => expect(exportTask).toHaveBeenCalledWith("task_older"));
  });

  it("reloads a linked run when its outcome changes without changing task identity", async () => {
    const get = vi.fn(async (taskId: string) => ({
      export_eligible: true,
      ...(get.mock.calls.length > 1 ? {
        final_media: {
          url: "onepix-media://history_media_aaaaaaaaaaaaaaaaaaaaaaaaaa/" +
            `${"b".repeat(64)}.mp4`,
        },
      } : {}),
      summary: { status: get.mock.calls.length > 1 ? "completed" : "running", task_id: taskId },
    } as unknown as HistoryDetailV1));
    const api = { history: { get } } as unknown as OnePixApi;
    const running = { ...newer, status: "running" as const };
    const localized = (runs: readonly TaskSessionRunSummaryV1[]) => (
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskRunPanel api={api} runs={runs} />
      </LocaleProvider>
    );
    const rendered = render(localized([running]));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    rendered.rerender(localized([{
      ...running,
      artifact_available: true,
      status: "completed",
      updated_at: "2026-09-02T00:02:00.000Z",
    }]));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "保存最终视频" }))
      .not.toHaveProperty("disabled", true);
  });

  it("keeps available versions usable when one linked history entry is missing", async () => {
    const get = vi.fn(async (taskId: string) => {
      if (taskId === "task_newer") throw new Error("missing");
      return {
        export_eligible: true,
        final_media: {
          url: "onepix-media://history_media_aaaaaaaaaaaaaaaaaaaaaaaaaa/" +
            `${"c".repeat(64)}.mp4`,
        },
        summary: { status: "completed", task_id: taskId },
      } as unknown as HistoryDetailV1;
    });
    const api = { history: { get } } as unknown as OnePixApi;
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskRunPanel api={api} runs={[older, newer]} />
      </LocaleProvider>,
    );
    await waitFor(() => expect((screen.getByRole("combobox", {
      name: "选择生成版本",
    }) as HTMLSelectElement).value).toBe("task_older"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows safe run diagnostics and resumes an interrupted version", async () => {
    const interrupted = {
      ...newer,
      status: "failed" as const,
      task_id: "task_interrupted",
    };
    const get = vi.fn(async () => ({
      delete_eligible: false,
      export_eligible: true,
      facts: [],
      final_media: undefined,
      frames: [],
      summary: {
        resumable: false,
        status: "failed",
        task_id: interrupted.task_id,
      },
      terminal_diagnostic: {
        code: "TASK_INTERRUPTED",
        message: "The task stopped safely and can be resumed.",
        retryable: true,
      },
      warnings: ["Partial output was preserved."],
    } as unknown as HistoryDetailV1));
    const resume = vi.fn(async () => undefined);
    const api = {
      history: { get },
      task: { resume },
    } as unknown as OnePixApi;
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "en-US" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["en-US"]}
      >
        <TaskRunPanel api={api} runs={[interrupted]} />
      </LocaleProvider>,
    );

    expect(await screen.findByText("Partial output was preserved.")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toContain("TASK_INTERRUPTED");
    await userEvent.click(screen.getByRole("button", { name: "Resume task" }));
    await waitFor(() => expect(resume).toHaveBeenCalledWith("task_interrupted"));
  });
});
