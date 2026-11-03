// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  historyDetailSchema,
  historyMediaRefSchema,
  historyTaskSummarySchema,
} from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HistoryPreviewPanel } from
  "../../src/renderer/src/features/history/HistoryPreviewPanel.js";
import { LocaleProvider } from
  "../../src/renderer/src/localization/LocaleProvider.js";

const TASK_ID = "task_navigation_preview";
const DIGEST = "d".repeat(64);

function media(sequence: number, type: "image/png" | "video/mp4", purpose: "final_playback" | "frame_preview") {
  const id = `history_media_${sequence.toString(36).padStart(26, "0")}`;
  const extension = type === "video/mp4" ? "mp4" : "png";
  return historyMediaRefSchema.parse({
    digest: DIGEST,
    expires_at: "2099-01-01T00:00:00.000Z",
    id,
    media_type: type,
    purpose,
    schema_version: 1,
    size: 128,
    task_id: TASK_ID,
    url: `onepix-media://${id}/${DIGEST}.${extension}`,
  });
}

function detail() {
  return historyDetailSchema.parse({
    delete_eligible: true,
    export_eligible: true,
    facts: [],
    final_media: media(1, "video/mp4", "final_playback"),
    frames: [{
      duration_seconds: 2,
      index: 0,
      media: media(2, "image/png", "frame_preview"),
      media_kind: "image",
      narration: "安全分镜",
      schema_version: 1,
    }],
    schema_version: 1,
    summary: historyTaskSummarySchema.parse({
      completed_at: "2026-08-15T00:01:00.000Z",
      created_at: "2026-08-15T00:00:00.000Z",
      diagnostic_code: null,
      duration_seconds: 60,
      export_available: true,
      frame_count: 1,
      has_final_video: true,
      persistence_warning: false,
      pipeline_id: "standard",
      resumable: false,
      schema_version: 1,
      status: "completed",
      task_id: TASK_ID,
      title: "品牌短片",
      updated_at: "2026-08-15T00:01:00.000Z",
    }),
    terminal_diagnostic: null,
    warnings: [],
  });
}

function localized(element: React.ReactNode): React.JSX.Element {
  return (
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}
      systemLanguages={["zh-CN"]}
    >
      {element}
    </LocaleProvider>
  );
}

afterEach(() => cleanup());

describe("workspace central/context navigation", () => {
  it("projects only final media and frame previews into the History context panel", () => {
    const onMediaFailure = vi.fn();
    render(localized(
      <HistoryPreviewPanel detail={detail()} onMediaFailure={onMediaFailure} />,
    ));

    expect(screen.getByRole("heading", { name: "任务预览" })).toBeDefined();
    expect(screen.getByLabelText("最终视频")).toBeDefined();
    expect(screen.getByLabelText("最终视频").hasAttribute("disablepictureinpicture")).toBe(true);
    expect(screen.getByRole("img", { name: "分镜 1 预览" })).toBeDefined();
    expect(screen.queryByText("任务信息")).toBeNull();
    expect(document.body.textContent).not.toMatch(/file:|\/Users|root_path/iu);
  });

  it("coalesces concurrent media failures into one bounded refresh per task", () => {
    const onMediaFailure = vi.fn();
    render(localized(
      <HistoryPreviewPanel detail={detail()} onMediaFailure={onMediaFailure} />,
    ));

    fireEvent.error(screen.getByLabelText("最终视频"));
    fireEvent.error(screen.getByRole("img", { name: "分镜 1 预览" }));

    expect(onMediaFailure).toHaveBeenCalledTimes(1);
  });
});
