// @vitest-environment happy-dom

import { cloudFixture } from "./cloud-task-fixture.js";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  historyPageSchema,
  historyTaskSummarySchema,
  historyDetailSchema,
  historyMediaRefSchema,
  type HistoryDetailV1,
  type HistoryListQueryV1,
  type HistoryPageV1,
  type HistoryTaskSummaryV1,
  type TaskCreationPresetV1,
} from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";

import { HistoryList } from
  "../src/renderer/src/features/history/HistoryList.js";
import { HistoryDetail } from
  "../src/renderer/src/features/history/HistoryDetail.js";
import { HistoryPreviewPanel } from
  "../src/renderer/src/features/history/HistoryPreviewPanel.js";
import { HistoryToolbar } from
  "../src/renderer/src/features/history/HistoryToolbar.js";
import { HistoryWorkbench } from
  "../src/renderer/src/features/history/HistoryWorkbench.js";
import { DEFAULT_HISTORY_QUERY } from
  "../src/renderer/src/features/history/history-controller.js";
import type { OnePixApi } from "../src/preload/api.js";

const LONG_TITLE =
  "Launch reel with a deliberately long title that must wrap without moving row controls";
const MEDIA_DIGEST = "d".repeat(64);
const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
const ignoreDetail = (): void => undefined;

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  reject(reason: unknown): void;
  resolve(value: Value): void;
}

interface HistoryApiHarness {
  readonly api: OnePixApi["history"];
  readonly deleteTask: ReturnType<typeof vi.fn<OnePixApi["history"]["deleteTask"]>>;
  readonly exportTask: ReturnType<typeof vi.fn<OnePixApi["history"]["exportTask"]>>;
  readonly get: ReturnType<typeof vi.fn<OnePixApi["history"]["get"]>>;
  readonly list: ReturnType<typeof vi.fn<OnePixApi["history"]["list"]>>;
  readonly saveVideo: ReturnType<typeof vi.fn<OnePixApi["history"]["saveVideo"]>>;
}

function deferred<Value>(): Deferred<Value> {
  let reject!: (reason: unknown) => void;
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

function summary(
  overrides: Partial<HistoryTaskSummaryV1> = {},
): HistoryTaskSummaryV1 {
  return historyTaskSummarySchema.parse({
    completed_at: "2026-08-04T10:02:00.000Z",
    created_at: "2026-08-04T10:00:00.000Z",
    diagnostic_code: null,
    duration_seconds: 65,
    export_available: true,
    frame_count: 18,
    has_final_video: true,
    persistence_warning: false,
    pipeline_id: "standard",
    resumable: false,
    schema_version: 1,
    status: "completed",
    task_id: "task_history_launch",
    title: "Launch reel",
    updated_at: "2026-08-04T10:02:00.000Z",
    ...overrides,
  });
}

function creationPreset(): TaskCreationPresetV1 {
  const selection = {
    model_id: "fixture-model",
    profile_id: "provider_profile_01j00000000000000000000001",
    provider_id: "fixture-provider",
  } as const;
  return {
    configuration: {
      kind: "motion",
      parameters: {},
      selection,
    },
    draft: { kind: "motion", prompt: "缓慢推进" },
    kind: "motion",
    schema_version: 1,
    source_task_id: "task_history_launch",
    source_display_title: "Launch reel",
    warnings: ["images_omitted"],
  };
}

function page(
  items: readonly HistoryTaskSummaryV1[] = [
    summary(),
    summary({
      completed_at: null,
      duration_seconds: null,
      export_available: false,
      frame_count: 0,
      has_final_video: false,
      pipeline_id: "custom.pipeline",
      resumable: true,
      status: "failed",
      task_id: "task_history_custom",
      title: LONG_TITLE,
    }),
  ],
  overrides: Partial<HistoryPageV1> = {},
): HistoryPageV1 {
  return historyPageSchema.parse({
    items,
    page: 1,
    page_size: 20,
    schema_version: 1,
    stats: {
      cancelled: 1,
      completed: 12,
      failed: 4,
      interrupted: 2,
      pending: 1,
      running: 4,
      schema_version: 1,
      total: 24,
    },
    total: items.length,
    total_pages: items.length === 0 ? 0 : 1,
    ...overrides,
  });
}

function media(
  sequence: number,
  mediaType: "image/png" | "image/jpeg" | "video/mp4",
  purpose: "final_playback" | "frame_preview",
) {
  const id = `history_media_${sequence.toString(36).padStart(26, "0")}`;
  const extension = mediaType === "video/mp4" ? "mp4" : mediaType === "image/jpeg" ? "jpg" : "png";
  return historyMediaRefSchema.parse({
    digest: MEDIA_DIGEST,
    expires_at: "2026-08-04T11:00:00.000Z",
    id,
    media_type: mediaType,
    purpose,
    schema_version: 1,
    size: 512,
    task_id: "task_history_launch",
    url: `onepix-media://${id}/${MEDIA_DIGEST}.${extension}`,
  });
}

function detail(overrides: Partial<HistoryDetailV1> = {}): HistoryDetailV1 {
  return historyDetailSchema.parse({
    delete_eligible: true,
    export_eligible: true,
    facts: [
      { key: "format", label: "Format", value: { z: 1, a: "MP4" } },
      { key: "source", label: "Source", value: "generated" },
    ],
    final_media: media(100, "video/mp4", "final_playback"),
    frames: Array.from({ length: 50 }, (_, index) => ({
      duration_seconds: 2.5,
      index,
      ...(index === 2
        ? { media_kind: null }
        : index === 1
        ? {
            media: media(index + 1, "video/mp4", "frame_preview"),
            media_kind: "video" as const,
          }
        : {
            media: media(index + 1, "image/png", "frame_preview"),
            media_kind: "image" as const,
          }),
      narration: `Safe narration ${String(index + 1)}`,
      schema_version: 1,
    })),
    schema_version: 1,
    summary: summary({ frame_count: 50 }),
    terminal_diagnostic: {
      code: "WORKFLOW_FAILED",
      message: "A provider operation failed safely",
      retryable: false,
    },
    warnings: ["One preview is unavailable"],
    ...overrides,
  });
}

function createHistoryApiHarness(): HistoryApiHarness {
  const deleteTask = vi.fn<OnePixApi["history"]["deleteTask"]>()
    .mockImplementation(async (taskId) => ({
      schema_version: 1,
      status: "deleted",
      task_id: taskId,
    }));
  const exportTask = vi.fn<OnePixApi["history"]["exportTask"]>()
    .mockResolvedValue({
      display_name: "launch-reel.zip",
      schema_version: 1,
      status: "exported",
    });
  const get = vi.fn<OnePixApi["history"]["get"]>().mockResolvedValue(detail());
  const list = vi.fn<OnePixApi["history"]["list"]>().mockResolvedValue(page());
  const resourceUsage = vi.fn<OnePixApi["history"]["resourceUsage"]>()
    .mockResolvedValue({
      active_execution_ms: 0,
      cache_eligible_lookups: null,
      cache_hits: null,
      first_response_ms: null,
      generation_requests: 0,
      input_tokens: null,
      output_tokens: null,
      schema_version: 1,
      token_reporting: "not_applicable",
    });
  const saveVideo = vi.fn<OnePixApi["history"]["saveVideo"]>()
    .mockResolvedValue({
      display_name: "launch-reel.mp4",
      schema_version: 1,
      status: "saved",
    });
  return {
    api: { deleteTask, exportTask, get, list, recoverDownload: vi.fn(), resourceUsage, saveVideo },
    deleteTask,
    exportTask,
    get,
    list,
    saveVideo,
  };
}

function installMatchMedia(initialMatches: boolean): {
  readonly add: ReturnType<typeof vi.fn>;
  readonly remove: ReturnType<typeof vi.fn>;
  setMatches(matches: boolean): void;
} {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  let matches = initialMatches;
  const add = vi.fn((_type: string, listener: EventListenerOrEventListenerObject) => {
    listeners.add(listener as (event: MediaQueryListEvent) => void);
  });
  const remove = vi.fn((_type: string, listener: EventListenerOrEventListenerObject) => {
    listeners.delete(listener as (event: MediaQueryListEvent) => void);
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((media: string): MediaQueryList => ({
      addEventListener: add,
      addListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
      get matches() {
        return matches;
      },
      media,
      onchange: null,
      removeEventListener: remove,
      removeListener: vi.fn(),
    })),
  });
  return {
    add,
    remove,
    setMatches(nextMatches) {
      matches = nextMatches;
      const event = { matches, media: "(max-width: 859px)" } as MediaQueryListEvent;
      for (const listener of listeners) listener(event);
    },
  };
}

function ControlledHistoryWorkbench({
  api,
  group = { kind: "other" },
  onCreateSimilar,
  utilityReady,
}: {
  readonly api: OnePixApi["history"];
  readonly group?: NonNullable<HistoryListQueryV1["group"]>;
  readonly onCreateSimilar?: (preset: TaskCreationPresetV1) => boolean;
  readonly utilityReady: boolean;
}): React.JSX.Element {
  const [selectedTaskId, setSelectedTaskId] = useState<
    HistoryTaskSummaryV1["task_id"] | undefined
  >();
  return (
    <HistoryWorkbench
      api={api}
      group={group}
      onDetailChange={ignoreDetail}
      {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
      onTaskSelected={setSelectedTaskId}
      selectedTaskId={selectedTaskId}
      utilityReady={utilityReady}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (originalMatchMedia === undefined) {
    Reflect.deleteProperty(window, "matchMedia");
  } else {
    Object.defineProperty(window, "matchMedia", originalMatchMedia);
  }
});

describe("HistoryToolbar", () => {
  it("shows global statistics and emits every normalized query control", async () => {
    const onQueryChange = vi.fn();
    const onRefresh = vi.fn();
    const onSearchDraftChange = vi.fn();
    const query: HistoryListQueryV1 = {
      page: 3,
      page_size: 50,
      pipeline_id: "standard",
      schema_version: 1,
      search: "launch",
      sort: "updated_asc",
      status: "failed",
    };
    render(<HistoryToolbar
      disabled={false}
      onQueryChange={onQueryChange}
      onRefresh={onRefresh}
      onSearchDraftChange={onSearchDraftChange}
      page={page()}
      query={query}
      searchDraft="launch"
    />);

    expect(screen.getByText("24 tasks").isConnected).toBe(true);
    expect(screen.getByText("12 completed").isConnected).toBe(true);
    expect(screen.getByText("4 failed").isConnected).toBe(true);
    expect(screen.getByText("4 running").isConnected).toBe(true);
    expect((screen.getByLabelText("Search history") as HTMLInputElement).value)
      .toBe("launch");
    expect((screen.getByLabelText("Filter by status") as HTMLSelectElement).value)
      .toBe("failed");
    expect((screen.getByLabelText("Filter by pipeline") as HTMLSelectElement).value)
      .toBe("standard");
    expect((screen.getByLabelText("Sort history") as HTMLSelectElement).value)
      .toBe("updated_asc");
    expect((screen.getByLabelText("History page size") as HTMLSelectElement).value)
      .toBe("50");

    fireEvent.change(screen.getByLabelText("Search history"), {
      target: { value: "launch now" },
    });
    expect(onSearchDraftChange).toHaveBeenLastCalledWith("launch now");
    await userEvent.selectOptions(
      screen.getByLabelText("Filter by status"),
      "completed",
    );
    expect(onQueryChange).toHaveBeenLastCalledWith(expect.objectContaining({
      page: 1,
      status: "completed",
    }));
    await userEvent.selectOptions(
      screen.getByLabelText("Filter by pipeline"),
      "custom.pipeline",
    );
    expect(onQueryChange).toHaveBeenLastCalledWith(expect.objectContaining({
      page: 1,
      pipeline_id: "custom.pipeline",
    }));
    await userEvent.selectOptions(screen.getByLabelText("Sort history"), "created_asc");
    expect(onQueryChange).toHaveBeenLastCalledWith(expect.objectContaining({
      page: 1,
      sort: "created_asc",
    }));
    await userEvent.selectOptions(screen.getByLabelText("History page size"), "100");
    expect(onQueryChange).toHaveBeenLastCalledWith(expect.objectContaining({
      page: 1,
      page_size: 100,
    }));

    await userEvent.click(screen.getByRole("button", { name: "Clear history search" }));
    expect(onSearchDraftChange).toHaveBeenLastCalledWith("");
    expect(onQueryChange).toHaveBeenLastCalledWith(expect.not.objectContaining({
      search: expect.anything(),
    }));
    await userEvent.click(screen.getByRole("button", { name: "Reset history filters" }));
    expect(onSearchDraftChange).toHaveBeenLastCalledWith("");
    expect(onQueryChange).toHaveBeenLastCalledWith(DEFAULT_HISTORY_QUERY);
    await userEvent.click(screen.getByRole("button", { name: "Refresh history" }));
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Import legacy history" })).toBeNull();
  });

  it("disables every command and query control while unavailable", () => {
    render(<HistoryToolbar
      disabled
      onQueryChange={vi.fn()}
      onRefresh={vi.fn()}
      onSearchDraftChange={vi.fn()}
      page={undefined}
      query={DEFAULT_HISTORY_QUERY}
      searchDraft=""
    />);

    const controls = [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("combobox"),
      screen.getByRole("searchbox"),
    ];
    for (const control of controls) {
      expect((control as HTMLButtonElement | HTMLInputElement | HTMLSelectElement).disabled)
        .toBe(true);
    }
  });
});

describe("HistoryList", () => {
  it("offers a separate similar-task action only for reusable rows", async () => {
    const onCreateSimilar = vi.fn(() => true);
    render(<HistoryList
      error={undefined}
      loading={false}
      onCreateSimilar={onCreateSimilar}
      onQueryChange={vi.fn()}
      onRetry={vi.fn()}
      onSelect={vi.fn()}
      page={page([
        summary({ similar_task_available: true }),
        summary({
          similar_task_available: false,
          task_id: "task_history_legacy",
          title: "Legacy task",
        }),
      ])}
      query={DEFAULT_HISTORY_QUERY}
      selectedTaskId={undefined}
    />);

    await userEvent.click(screen.getByRole("button", {
      name: "Create a similar task from Launch reel",
    }));
    expect(onCreateSimilar).toHaveBeenCalledWith("task_history_launch");
    expect(screen.queryByRole("button", {
      name: "Create a similar task from Legacy task",
    })).toBeNull();
  });

  it("renders accessible summary rows and controlled pagination only", async () => {
    const onQueryChange = vi.fn();
    const onSelect = vi.fn();
    const currentPage = page(undefined, {
      page_size: 2,
      total: 4,
      total_pages: 2,
    });
    render(<HistoryList
      error={undefined}
      loading={false}
      onQueryChange={onQueryChange}
      onRetry={vi.fn()}
      onSelect={onSelect}
      page={currentPage}
      query={{ ...DEFAULT_HISTORY_QUERY, page_size: 2 }}
      selectedTaskId="task_history_launch"
    />);

    const selected = screen.getByRole("button", { name: "Open Launch reel" });
    expect(selected.getAttribute("aria-current")).toBe("true");
    expect(screen.getByText("Completed").isConnected).toBe(true);
    expect(screen.getByText("custom.pipeline").isConnected).toBe(true);
    expect(screen.getByText(LONG_TITLE).isConnected).toBe(true);
    expect(screen.queryByRole("button", { name: /delete|export|save/iu })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: `Open ${LONG_TITLE}` }));
    expect(onSelect).toHaveBeenCalledWith("task_history_custom");
    expect((screen.getByRole("button", {
      name: "Previous page",
    }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(onQueryChange).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }));
  });

  it("retains prior rows while loading and disables pagination", () => {
    render(<HistoryList
      error={undefined}
      loading
      onQueryChange={vi.fn()}
      onRetry={vi.fn()}
      onSelect={vi.fn()}
      page={page(undefined, { page_size: 2, total: 4, total_pages: 2 })}
      query={{ ...DEFAULT_HISTORY_QUERY, page_size: 2 }}
      selectedTaskId={undefined}
    />);

    expect(screen.getByRole("status").textContent).toContain("Refreshing history");
    expect(screen.getByRole("button", { name: "Open Launch reel" }).isConnected)
      .toBe(true);
    expect((screen.getByRole("button", {
      name: "Next page",
    }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("does not offer source-product import in the first-use empty state", () => {
    render(<HistoryList
      error={undefined}
      loading={false}
      onQueryChange={vi.fn()}
      onRetry={vi.fn()}
      onSelect={vi.fn()}
      page={page([], {
        stats: {
          cancelled: 0,
          completed: 0,
          failed: 0,
          interrupted: 0,
          pending: 0,
          running: 0,
          schema_version: 1,
          total: 0,
        },
        total: 0,
        total_pages: 0,
      })}
      query={DEFAULT_HISTORY_QUERY}
      selectedTaskId={undefined}
    />);

    expect(screen.getByText("No history yet").isConnected).toBe(true);
    expect(screen.queryByRole("button", { name: "Import legacy history" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset history filters" })).toBeNull();
  });

  it("offers reset for filtered empty results", async () => {
    const onQueryChange = vi.fn();
    render(<HistoryList
      error={undefined}
      loading={false}
      onQueryChange={onQueryChange}
      onRetry={vi.fn()}
      onSelect={vi.fn()}
      page={page([], { total: 0, total_pages: 0 })}
      query={{ ...DEFAULT_HISTORY_QUERY, status: "failed" }}
      selectedTaskId={undefined}
    />);

    expect(screen.getByText("No matching history").isConnected).toBe(true);
    await userEvent.click(screen.getByRole("button", {
      name: "Reset history filters",
    }));
    expect(onQueryChange).toHaveBeenCalledWith(DEFAULT_HISTORY_QUERY);
    expect(screen.queryByRole("button", { name: "Import legacy history" })).toBeNull();
  });

  it("keeps errors scoped and exposes a retry command", async () => {
    const onRetry = vi.fn();
    render(<HistoryList
      error="History is temporarily unavailable."
      loading={false}
      onQueryChange={vi.fn()}
      onRetry={onRetry}
      onSelect={vi.fn()}
      page={undefined}
      query={DEFAULT_HISTORY_QUERY}
      selectedTaskId={undefined}
    />);

    expect(screen.getByRole("alert").textContent).toContain(
      "History is temporarily unavailable.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry history" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("HistoryDetail", () => {
  it("previews the saved last frame independently of storyboard frames", () => {
    const frame = media(102, "image/jpeg", "frame_preview");
    const onMediaFailure = vi.fn();
    const view = render(<HistoryPreviewPanel detail={{ ...detail(), last_frame: frame }} onMediaFailure={onMediaFailure} />);
    const image = screen.getByRole("img", { name: "Last frame" });
    expect(image.getAttribute("src")).toBe(frame.url);
    fireEvent.error(image);
    expect(onMediaFailure).toHaveBeenCalledOnce();
    view.rerender(<HistoryPreviewPanel detail={detail()} onMediaFailure={onMediaFailure} />);
    expect(screen.queryByRole("img", { name: "Last frame" })).toBeNull();
  });

  it("renders one vertical safe detail flow with bounded frame batches", async () => {
    const onBack = vi.fn();
    const onDelete = vi.fn();
    const onExport = vi.fn();
    const onSaveVideo = vi.fn();
    const value = detail();
    render(<HistoryDetail
      compact
      detail={value}
      error={undefined}
      loading={false}
      mutation={undefined}
      onBack={onBack}
      onDelete={onDelete}
      onExport={onExport}
      onMediaFailure={vi.fn()}
      onRetry={vi.fn()}
      onSaveVideo={onSaveVideo}
    />);

    expect(screen.getByRole("heading", { name: "Launch reel" }).isConnected)
      .toBe(true);
    const finalVideo = screen.getByLabelText("Final video", {
      selector: "video",
    }) as HTMLVideoElement;
    expect(finalVideo.getAttribute("src")).toBe(value.final_media!.url);
    expect(finalVideo.getAttribute("preload")).toBe("metadata");
    expect(finalVideo.autoplay).toBe(false);
    expect(finalVideo.controls).toBe(false);
    const videoRegion = within(screen.getByRole("region", { name: "Final video" }));
    const videoControls = within(videoRegion.getByRole("group", { name: "Video controls" }));
    const play = vi.spyOn(finalVideo, "play").mockImplementation(async () => { fireEvent.play(finalVideo); });
    try {
      await userEvent.click(videoControls.getByRole("button", { name: "Play" }));
      expect(play).toHaveBeenCalledOnce();
      expect(videoControls.getByRole("button", { name: "Pause" })).toBeDefined();
    } finally {
      play.mockRestore();
    }
    expect(screen.getByText('{"a":"MP4","z":1}').isConnected).toBe(true);
    expect(screen.getByText("One preview is unavailable").isConnected).toBe(true);
    expect(screen.getByText("A provider operation failed safely").isConnected)
      .toBe(true);
    expect(screen.getAllByRole("article", { name: /Frame /u })).toHaveLength(24);
    const firstImage = screen.getByAltText("Frame 1 preview") as HTMLImageElement;
    expect(firstImage.getAttribute("loading")).toBe("lazy");
    const secondVideo = screen.getByLabelText("Frame 2 preview", {
      selector: "video",
    });
    expect(secondVideo.getAttribute("preload")).toBe("metadata");
    expect(screen.getByText("Preview unavailable").isConnected).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: "Show more frames" }));
    expect(screen.getAllByRole("article", { name: /Frame /u })).toHaveLength(48);
    await userEvent.click(screen.getByRole("button", { name: "Show more frames" }));
    expect(screen.getAllByRole("article", { name: /Frame /u })).toHaveLength(50);
    expect(screen.queryByRole("button", { name: "Show more frames" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Save final video" }));
    await userEvent.click(screen.getByRole("button", { name: "Export archive" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete task" }));
    await userEvent.click(screen.getByRole("button", { name: "Back to history" }));
    expect(onSaveVideo).toHaveBeenCalledOnce();
    await userEvent.click(videoControls.getByRole("button", { name: "Download video" }));
    expect(onSaveVideo).toHaveBeenCalledTimes(2);
    expect(onExport).toHaveBeenCalledOnce();
    expect(onDelete).toHaveBeenCalledOnce();
    expect(onBack).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toMatch(
      /\/Users\/example|provider-secret|destination_path/iu,
    );
  });

  it("automatically refreshes media once and permits an explicit second retry", async () => {
    const onMediaFailure = vi.fn();
    render(<HistoryDetail
      compact={false}
      detail={detail()}
      error={undefined}
      loading={false}
      mutation={undefined}
      onBack={vi.fn()}
      onDelete={vi.fn()}
      onExport={vi.fn()}
      onMediaFailure={onMediaFailure}
      onRetry={vi.fn()}
      onSaveVideo={vi.fn()}
    />);

    fireEvent.error(screen.getByLabelText("Final video", { selector: "video" }));
    fireEvent.error(screen.getByAltText("Frame 1 preview"));
    expect(onMediaFailure).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("button", { name: "Refresh media" }));
    expect(onMediaFailure).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Back to history" })).toBeNull();
  });

  it("keeps loading and failure states local to the detail surface", async () => {
    const onRetry = vi.fn();
    const { rerender } = render(<HistoryDetail
      compact={false}
      detail={undefined}
      error={undefined}
      loading
      mutation={undefined}
      onBack={vi.fn()}
      onDelete={vi.fn()}
      onExport={vi.fn()}
      onMediaFailure={vi.fn()}
      onRetry={onRetry}
      onSaveVideo={vi.fn()}
    />);
    expect(screen.getByRole("status").textContent).toContain("Loading history detail");

    rerender(<HistoryDetail
      compact={false}
      detail={undefined}
      error="History detail is temporarily unavailable."
      loading={false}
      mutation={undefined}
      onBack={vi.fn()}
      onDelete={vi.fn()}
      onExport={vi.fn()}
      onMediaFailure={vi.fn()}
      onRetry={onRetry}
      onSaveVideo={vi.fn()}
    />);
    expect(screen.getByRole("alert").textContent).toContain(
      "History detail is temporarily unavailable.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry detail" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("retains detail while loading and disables ineligible or busy actions", () => {
    const value = detail({
      delete_eligible: false,
      export_eligible: false,
      final_media: undefined,
      summary: summary({ has_final_video: false }),
    });
    const { rerender } = render(<HistoryDetail
      compact={false}
      detail={value}
      error={undefined}
      loading={false}
      mutation={undefined}
      onBack={vi.fn()}
      onDelete={vi.fn()}
      onExport={vi.fn()}
      onMediaFailure={vi.fn()}
      onRetry={vi.fn()}
      onSaveVideo={vi.fn()}
    />);
    for (const name of ["Save final video", "Export archive", "Delete task"]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled)
        .toBe(true);
    }

    rerender(<HistoryDetail
      compact={false}
      detail={detail()}
      error={undefined}
      loading
      mutation="export"
      onBack={vi.fn()}
      onDelete={vi.fn()}
      onExport={vi.fn()}
      onMediaFailure={vi.fn()}
      onRetry={vi.fn()}
      onSaveVideo={vi.fn()}
    />);
    expect(screen.getByRole("status").textContent).toContain("Refreshing detail");
    for (const name of [
      "Refresh media",
      "Save final video",
      "Export archive",
      "Delete task",
    ]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled)
        .toBe(true);
    }

    rerender(<HistoryDetail
      compact={false}
      detail={detail()}
      error="History detail is temporarily unavailable."
      loading={false}
      mutation={undefined}
      onBack={vi.fn()}
      onDelete={vi.fn()}
      onExport={vi.fn()}
      onMediaFailure={vi.fn()}
      onRetry={vi.fn()}
      onSaveVideo={vi.fn()}
    />);
    for (const name of [
      "Refresh media",
      "Save final video",
      "Export archive",
      "Delete task",
    ]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled)
        .toBe(true);
    }
  });
});

describe("HistoryPreviewPanel", () => {
  it("bounds a 10,000-frame context preview to 24 nodes and reveals fixed batches", async () => {
    const base = detail();
    const value: HistoryDetailV1 = {
      ...base,
      frames: Array.from({ length: 10_000 }, (_, index) => ({
        ...base.frames[index % base.frames.length]!,
        index,
      })),
      summary: { ...base.summary, frame_count: 10_000 },
    };
    render(<HistoryPreviewPanel detail={value} onMediaFailure={vi.fn()} />);

    expect(document.querySelectorAll(".history-preview-frames > *")).toHaveLength(24);
    await userEvent.click(screen.getByRole("button", { name: "Show more frames" }));
    expect(document.querySelectorAll(".history-preview-frames > *")).toHaveLength(48);
  });
});

describe("HistoryWorkbench", () => {
  it("offers bounded background download only for an eligible saved cloud receipt",async()=>{
    const harness = createHistoryApiHarness();
    const {input,failed,result,downloaded}=cloudFixture("task_history_launch");
    const record={summary:summary({status:"failed"})};
    const accepted={...failed,status:"accepted" as const,next_action:"refresh_cloud_status" as const};
    harness.get.mockResolvedValueOnce(detail({...record,cloud_tasks:[accepted]}))
      .mockResolvedValue(detail({...record,cloud_tasks:[downloaded]}));
    vi.mocked(harness.api.recoverDownload).mockResolvedValue(result);
    render(<ControlledHistoryWorkbench api={harness.api} utilityReady />);
    await userEvent.click(await screen.findByText("Launch reel"));
    await userEvent.click(await screen.findByRole("button",{name:"Wait up to 5 minutes and download"}));
    await screen.findByText(/Saved to this task/);
    expect(harness.api.recoverDownload).toHaveBeenCalledWith({...input,follow_until_ready:true});
    expect(screen.queryByRole("button",{name:"Wait up to 5 minutes and download"})).toBeNull();
  });
  it("only refreshes an accepted job from history and shows the remote state", async () => {
    const harness = createHistoryApiHarness();
    const { input, failed } = cloudFixture("task_history_launch");
    const record = { summary: summary({ status: "failed" }) };
    const accepted={...failed,status:"accepted" as const,next_action:"refresh_cloud_status" as const};
    const running={...accepted,remote_status:"running" as const,next_action:"wait" as const,issue:"check_unavailable" as const};
    harness.get.mockResolvedValueOnce(detail({ ...record, cloud_tasks:[accepted] }))
      .mockResolvedValue(detail({ ...record, cloud_tasks:[running] }));
    vi.mocked(harness.api.recoverDownload).mockResolvedValue({...input,cloud_task:running});
    render(<ControlledHistoryWorkbench api={harness.api} utilityReady />);
    await userEvent.click(await screen.findByText("Launch reel"));
    await userEvent.click(await screen.findByRole("button",{name:"Check cloud status"}));
    expect(harness.api.recoverDownload).toHaveBeenCalledWith({...input,refresh_only:true});
    await screen.findByText("Generating in the cloud");
    expect(screen.getByText(/Could not refresh/)).toBeTruthy();
    expect(screen.queryByText(/Saved to this task/)).toBeNull();
  });

  it("shows a cloud task and recovers a single download from history", async () => {
    const harness = createHistoryApiHarness();
    const { input, result, failed, downloaded } = cloudFixture("task_history_launch");
    const record = { summary: summary({ status: "failed" }) };
    harness.get.mockResolvedValueOnce(detail({ ...record, cloud_tasks: [failed] }))
      .mockResolvedValue(detail({ ...record, cloud_tasks: [downloaded] }));
    vi.mocked(harness.api.recoverDownload).mockResolvedValue(result);
    render(<ControlledHistoryWorkbench api={harness.api} utilityReady />);
    await userEvent.click(await screen.findByText("Launch reel"));
    await screen.findByText(failed.cloud_task_id);
    await userEvent.click(screen.getByRole("button", { name: "Recover download only" }));
    await screen.findByText(/Saved to this task/);
    expect(harness.api.recoverDownload).toHaveBeenCalledWith(input);
    expect(harness.saveVideo).not.toHaveBeenCalled();
  });

  it("loads the exact reusable preset before starting a similar task", async () => {
    const harness = createHistoryApiHarness();
    const preset = creationPreset();
    harness.list.mockResolvedValue(page([
      summary({ similar_task_available: true }),
    ]));
    harness.get.mockResolvedValue(detail({ creation_preset: preset }));
    const onCreateSimilar = vi.fn(() => true);
    render(<ControlledHistoryWorkbench
      api={harness.api}
      onCreateSimilar={onCreateSimilar}
      utilityReady
    />);

    await userEvent.click(await screen.findByRole("button", {
      name: "Create a similar task from Launch reel",
    }));
    await waitFor(() => expect(onCreateSimilar).toHaveBeenCalledWith(preset));
    expect(harness.get).toHaveBeenCalledWith("task_history_launch");
  });

  it("controls project/Other grouping, resets the page, and never exposes source-product import", async () => {
    const harness = createHistoryApiHarness();
    const projectId = `project_${"a".repeat(26)}`;
    const { rerender } = render(
      <ControlledHistoryWorkbench
        api={harness.api}
        group={{ kind: "project", project_id: projectId }}
        utilityReady
      />,
    );
    await waitFor(() => expect(harness.list).toHaveBeenCalledWith(expect.objectContaining({
      group: { kind: "project", project_id: projectId },
      page: 1,
    })));
    expect(screen.queryByRole("button", { name: "Import legacy history" })).toBeNull();

    rerender(
      <ControlledHistoryWorkbench
        api={harness.api}
        group={{ kind: "other" }}
        utilityReady
      />,
    );
    await waitFor(() => expect(harness.list).toHaveBeenLastCalledWith(expect.objectContaining({
      group: { kind: "other" },
      page: 1,
    })));
    expect(screen.queryByRole("button", { name: "Import legacy history" })).toBeNull();
  });

  it("waits for utility readiness and commits search after 250ms", async () => {
    vi.useFakeTimers();
    const harness = createHistoryApiHarness();
    const { rerender } = render(<ControlledHistoryWorkbench
      api={harness.api}
      utilityReady={false}
    />);
    expect(harness.list).not.toHaveBeenCalled();

    rerender(<ControlledHistoryWorkbench api={harness.api} utilityReady />);
    await act(async () => Promise.resolve());
    expect(harness.list).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByLabelText("Search history"), {
      target: { value: "launch" },
    });
    act(() => vi.advanceTimersByTime(249));
    expect(harness.list).toHaveBeenCalledOnce();
    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(harness.list).toHaveBeenCalledTimes(2);
    expect(harness.list).toHaveBeenLastCalledWith(expect.objectContaining({
      page: 1,
      search: "launch",
    }));
  });

  it("suppresses stale list completions", async () => {
    const firstList = deferred<HistoryPageV1>();
    const filteredList = deferred<HistoryPageV1>();
    const harness = createHistoryApiHarness();
    harness.list.mockReset();
    harness.list
      .mockReturnValueOnce(firstList.promise)
      .mockReturnValueOnce(filteredList.promise);
    render(<ControlledHistoryWorkbench api={harness.api} utilityReady />);

    await userEvent.selectOptions(screen.getByLabelText("Filter by status"), "failed");
    expect(harness.list).toHaveBeenCalledTimes(2);
    await act(async () => filteredList.resolve(page([
      summary({
        pipeline_id: "custom.pipeline",
        status: "failed",
        task_id: "task_history_custom",
        title: LONG_TITLE,
      }),
    ])));
    expect(await screen.findByRole("button", { name: `Open ${LONG_TITLE}` }))
      .toBeTruthy();
    await act(async () => firstList.resolve(page([summary()])));
    expect(screen.queryByRole("button", { name: "Open Launch reel" })).toBeNull();
  });

  it("suppresses stale detail completions independently", async () => {
    const launchDetail = deferred<HistoryDetailV1>();
    const customDetail = deferred<HistoryDetailV1>();
    const harness = createHistoryApiHarness();
    harness.get.mockReset();
    harness.get
      .mockReturnValueOnce(launchDetail.promise)
      .mockReturnValueOnce(customDetail.promise);
    render(<ControlledHistoryWorkbench api={harness.api} utilityReady />);
    await screen.findByRole("button", { name: "Open Launch reel" });

    fireEvent.click(screen.getByRole("button", { name: "Open Launch reel" }));
    fireEvent.click(screen.getByRole("button", { name: `Open ${LONG_TITLE}` }));
    expect(harness.get).toHaveBeenCalledTimes(2);
    await act(async () => customDetail.resolve(detail({
      final_media: undefined,
      frames: [],
      summary: summary({
        frame_count: 0,
        has_final_video: false,
        pipeline_id: "custom.pipeline",
        status: "failed",
        task_id: "task_history_custom",
        title: LONG_TITLE,
      }),
    })));
    expect(await screen.findByRole("heading", { name: LONG_TITLE })).toBeTruthy();
    await act(async () => launchDetail.resolve(detail()));
    expect(screen.getByRole("heading", { name: LONG_TITLE })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Launch reel" })).toBeNull();
  });

  it("reports save and export outcomes without exposing destinations", async () => {
    const harness = createHistoryApiHarness();
    render(<ControlledHistoryWorkbench api={harness.api} utilityReady />);
    await userEvent.click(await screen.findByRole("button", { name: "Open Launch reel" }));
    await screen.findByRole("heading", { name: "Launch reel" });

    await userEvent.click(screen.getByRole("button", { name: "Save final video" }));
    expect(await screen.findByText("Saved launch-reel.mp4")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Export archive" }));
    expect(await screen.findByText("Exported launch-reel.zip")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/destination|\/Users|file:/iu);
  });

  it("moves to the preceding page after deleting its only row", async () => {
    const firstPageItems = Array.from({ length: 20 }, (_, index) => summary({
      task_id: `task_history_page_${String(index)}`,
      title: `Page task ${String(index + 1)}`,
    }));
    const harness = createHistoryApiHarness();
    harness.list.mockImplementation(async (query) => query.page === 2
      ? page([summary()], {
          page: 2,
          page_size: 20,
          total: 21,
          total_pages: 2,
        })
      : page(firstPageItems, {
          page: 1,
          page_size: 20,
          total: 21,
          total_pages: 2,
        }));
    render(<ControlledHistoryWorkbench api={harness.api} utilityReady />);
    await screen.findByRole("button", { name: "Open Page task 1" });
    await userEvent.click(screen.getByRole("button", { name: "Next page" }));
    await userEvent.click(await screen.findByRole("button", { name: "Open Launch reel" }));
    await screen.findByRole("heading", { name: "Launch reel" });
    await userEvent.click(screen.getByRole("button", { name: "Delete task" }));

    await waitFor(() => expect(harness.list).toHaveBeenCalledTimes(3));
    expect(harness.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }));
    expect(await screen.findByText("Deleted Launch reel")).toBeTruthy();
  });

  it("focuses the compact detail, restores its row, and cleans up matchMedia", async () => {
    const media = installMatchMedia(true);
    const harness = createHistoryApiHarness();
    const workbench = render(<ControlledHistoryWorkbench api={harness.api} utilityReady />);
    const row = await screen.findByRole("button", { name: "Open Launch reel" });
    await userEvent.click(row);
    const heading = await screen.findByRole("heading", { name: "Launch reel" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.queryByRole("button", { name: "Open Launch reel" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Back to history" }));
    const restoredRow = await screen.findByRole("button", { name: "Open Launch reel" });
    await waitFor(() => expect(document.activeElement).toBe(restoredRow));
    expect(media.add).toHaveBeenCalledWith("change", expect.any(Function));
    workbench.unmount();
    expect(media.remove).toHaveBeenCalledWith("change", expect.any(Function));
  });

  it("serializes mutations and ignores their completion after unmount", async () => {
    const saveResult = deferred<Awaited<ReturnType<OnePixApi["history"]["saveVideo"]>>>();
    const harness = createHistoryApiHarness();
    harness.saveVideo.mockReset();
    harness.saveVideo.mockReturnValue(saveResult.promise);
    const workbench = render(<ControlledHistoryWorkbench api={harness.api} utilityReady />);
    await userEvent.click(await screen.findByRole("button", { name: "Open Launch reel" }));
    const saveButton = await screen.findByRole("button", { name: "Save final video" });
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    expect(harness.saveVideo).toHaveBeenCalledOnce();

    workbench.unmount();
    await act(async () => saveResult.resolve({
      schema_version: 1,
      status: "cancelled",
    }));
    expect(document.querySelector(".history-notice")).toBeNull();
  });
});
