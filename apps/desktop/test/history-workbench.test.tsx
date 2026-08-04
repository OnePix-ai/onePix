// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  historyPageSchema,
  historyTaskSummarySchema,
  type HistoryListQueryV1,
  type HistoryPageV1,
  type HistoryTaskSummaryV1,
} from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HistoryList } from
  "../src/renderer/src/features/history/HistoryList.js";
import { HistoryToolbar } from
  "../src/renderer/src/features/history/HistoryToolbar.js";
import { DEFAULT_HISTORY_QUERY } from
  "../src/renderer/src/features/history/history-controller.js";

const LONG_TITLE =
  "Launch reel with a deliberately long title that must wrap without moving row controls";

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

afterEach(cleanup);

describe("HistoryToolbar", () => {
  it("shows global statistics and emits every normalized query control", async () => {
    const onImport = vi.fn();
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
      onImport={onImport}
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
    await userEvent.click(screen.getByRole("button", { name: "Import history" }));
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(onImport).toHaveBeenCalledOnce();
  });

  it("disables every command and query control while unavailable", () => {
    render(<HistoryToolbar
      disabled
      onImport={vi.fn()}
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
      onImport={vi.fn()}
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
      onImport={vi.fn()}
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

  it("offers import only for the first-use empty state", async () => {
    const onImport = vi.fn();
    render(<HistoryList
      error={undefined}
      loading={false}
      onImport={onImport}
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
    await userEvent.click(screen.getByRole("button", { name: "Import history" }));
    expect(onImport).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Reset history filters" })).toBeNull();
  });

  it("offers reset for filtered empty results", async () => {
    const onQueryChange = vi.fn();
    render(<HistoryList
      error={undefined}
      loading={false}
      onImport={vi.fn()}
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
    expect(screen.queryByRole("button", { name: "Import history" })).toBeNull();
  });

  it("keeps errors scoped and exposes a retry command", async () => {
    const onRetry = vi.fn();
    render(<HistoryList
      error="History is temporarily unavailable."
      loading={false}
      onImport={vi.fn()}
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
