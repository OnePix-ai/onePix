// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { UpdateStatusV1 } from "@onepix/contracts";

import type { UpdatesApi } from "../src/preload/update-api.js";
import { UpdateReminder, UpdateStatus as UpdateStatusPanel } from "../src/renderer/src/features/settings/UpdateStatus.js";
import { useUpdateStatus } from "../src/renderer/src/features/settings/useUpdateStatus.js";
import { LocaleProvider } from "../src/renderer/src/localization/LocaleProvider.js";

const CURRENT = "0.1.0";

function UpdateStatus({ api, showReminder = false }: {
  readonly api: UpdatesApi;
  readonly showReminder?: boolean;
}): React.JSX.Element {
  const updates = useUpdateStatus(api);
  return <>
    <UpdateStatusPanel updates={updates} />
    {showReminder ? <UpdateReminder updates={updates} /> : null}
  </>;
}

it("shows release date and notes as plain text beside the candidate action", async () => {
  const h = updateHarness({ schema_version: 1, current_version: CURRENT, state: "available", version: "0.2.0",
    release: { published_at: "2026-10-29T00:00:00.000Z", notes: "Export improvements <img src=x onerror=alert(1)>" } });
  const { container, unmount } = render(<UpdateStatus api={h.api} />);
  expect(await screen.findByText(/Export improvements/)).toBeTruthy();
  expect(screen.getByText(/Released/).textContent).toContain("2026");
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByRole("button", { name: "Download update" })).toBeTruthy();
  unmount();
});

function updateHarness(initial: UpdateStatusV1) {
  const listeners = new Set<(status: UpdateStatusV1) => void>();
  const api: UpdatesApi = {
    check: vi.fn(async () => initial),
    dismissReminder: vi.fn(async () => initial),
    download: vi.fn(async () => initial),
    get: vi.fn(async () => initial),
    restartAndInstall: vi.fn(async () => initial),
    subscribe: vi.fn((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  return {
    api,
    emit(status: UpdateStatusV1) {
      for (const listener of [...listeners]) listener(status);
    },
    listeners,
  };
}

const states: ReadonlyArray<{
  readonly action?: string;
  readonly sentence: RegExp;
  readonly status: UpdateStatusV1;
}> = [
  {
    action: "Check for updates",
    sentence: /ready to check/iu,
    status: { current_version: CURRENT, schema_version: 1, state: "idle" },
  },
  {
    sentence: /checking for updates/iu,
    status: { current_version: CURRENT, schema_version: 1, state: "checking" },
  },
  {
    action: "Check again",
    sentence: /up to date/iu,
    status: { current_version: CURRENT, schema_version: 1, state: "not_available" },
  },
  {
    action: "Download update",
    sentence: /version 0\.2\.0 is available/iu,
    status: {
      current_version: CURRENT,
      schema_version: 1,
      state: "available",
      version: "0.2.0",
    },
  },
  {
    sentence: /downloading version 0\.2\.0/iu,
    status: {
      current_version: CURRENT,
      percent: 42.25,
      schema_version: 1,
      state: "downloading",
      version: "0.2.0",
    },
  },
  {
    action: "Restart and install",
    sentence: /version 0\.2\.0 is ready/iu,
    status: {
      current_version: CURRENT,
      schema_version: 1,
      state: "ready",
      version: "0.2.0",
    },
  },
  {
    action: "Restart and install",
    sentence: /active tasks finish/iu,
    status: {
      current_version: CURRENT,
      reason: "active_tasks",
      schema_version: 1,
      state: "deferred",
      version: "0.2.0",
    },
  },
  {
    action: "Retry",
    sentence: /network/iu,
    status: {
      code: "NETWORK",
      current_version: CURRENT,
      retryable: true,
      schema_version: 1,
      state: "error",
    },
  },
];

afterEach(() => cleanup());

describe("UpdateStatus", () => {
  it.each([
    { label: "Restart and install", release: { automatic_download: true }, state: "ready" },
    { label: "Restart and install", release: { automatic_download: true }, state: "deferred", reason: "active_tasks" },
    { label: "Install update", release: { automatic_download: true, manual_install: true }, state: "ready" },
  ] as const)("shows $label in Settings and the reminder for $state", async ({ label, ...status }) => {
    const fixture = updateHarness({
      ...status,
      schema_version: 1,
      current_version: CURRENT,
      reminder: true,
      version: "0.2.0",
    });
    render(<UpdateStatus api={fixture.api} showReminder />);
    const reminder = await screen.findByRole("complementary", { name: "Update reminder" });
    const settings = screen.getByRole("region", { name: "Updates" });
    expect(within(reminder).getByRole("button", { name: label })).toBeTruthy();
    expect(within(settings).getByRole("button", { name: label })).toBeTruthy();
  });

  it("shows only Install update once the background installer download has been verified", async () => {
    const release = { automatic_download: true, manual_install: true } as const;
    const available = { current_version: CURRENT, state: "available", schema_version: 1,
      version: "0.2.0", release } as const;
    const fixture = updateHarness(available);
    render(<UpdateStatus api={fixture.api} />);
    await screen.findByText("Version 0.2.0 is available.");
    expect(screen.queryByRole("button", { name: "Download update" })).toBeNull();
    fixture.emit({ ...available, state: "downloading", percent: 50 });
    await screen.findByRole("progressbar");
    expect(screen.queryByRole("button", { name: "Install update" })).toBeNull();
    fixture.emit({ ...available, state: "ready" });
    await userEvent.click(await screen.findByRole("button", { name: "Install update" }));
    expect(fixture.api.restartAndInstall).toHaveBeenCalledOnce();
    expect(fixture.api.download).not.toHaveBeenCalled();
  });

  it.each(states)("renders the $status.state state with at most one action", async ({
    action,
    sentence,
    status,
  }) => {
    const fixture = updateHarness(status);
    render(<UpdateStatus api={fixture.api} />);

    expect(await screen.findByRole("heading", { name: "Updates" })).toBeDefined();
    expect(screen.getByText(`Current version ${CURRENT}`)).toBeDefined();
    expect(screen.getByText(sentence)).toBeDefined();
    const buttons = screen.queryAllByRole("button");
    expect(buttons).toHaveLength(action === undefined ? 0 : 1);
    if (action !== undefined) {
      expect(screen.getByRole("button", { name: action }).getAttribute("title"))
        .toBe(action);
    }
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("clamps progress for both the meter and visible percentage", async () => {
    const fixture = updateHarness({
      current_version: CURRENT,
      percent: 142,
      schema_version: 1,
      state: "downloading",
      version: "0.2.0",
    } as UpdateStatusV1);
    render(<UpdateStatus api={fixture.api} />);

    const progress = await screen.findByRole("progressbar", {
      name: "Update download progress",
    });
    expect(progress.getAttribute("value")).toBe("100");
    expect(screen.getByText(/100%/u)).toBeDefined();

    fixture.emit({
      current_version: CURRENT,
      percent: -8,
      schema_version: 1,
      state: "downloading",
      version: "0.2.0",
    } as UpdateStatusV1);
    await waitFor(() => {
      expect(progress.getAttribute("value")).toBe("0");
      expect(screen.getByText(/0%/u)).toBeDefined();
    });
  });

  it.each([
    [
      { current_version: CURRENT, schema_version: 1, state: "idle" },
      "Check for updates",
      "check",
    ],
    [
      {
        current_version: CURRENT,
        schema_version: 1,
        state: "available",
        version: "0.2.0",
      },
      "Download update",
      "download",
    ],
    [
      {
        current_version: CURRENT,
        reason: "active_tasks",
        schema_version: 1,
        state: "deferred",
        version: "0.2.0",
      },
      "Restart and install",
      "restartAndInstall",
    ],
    [
      {
        code: "NETWORK",
        current_version: CURRENT,
        retryable: true,
        schema_version: 1,
        state: "error",
      },
      "Retry",
      "check",
    ],
  ] as const)("dispatches only the state-owned action", async (status, label, method) => {
    const fixture = updateHarness(status as UpdateStatusV1);
    render(<UpdateStatus api={fixture.api} />);

    await userEvent.click(await screen.findByRole("button", { name: label }));
    expect(fixture.api[method]).toHaveBeenCalledTimes(1);
    for (const name of ["check", "download", "restartAndInstall"] as const) {
      if (name !== method) expect(fixture.api[name]).not.toHaveBeenCalled();
    }
  });

  it("keeps a newer subscription event over a late initial read and cleans up", async () => {
    let resolveGet!: (status: UpdateStatusV1) => void;
    const fixture = updateHarness({
      current_version: CURRENT,
      schema_version: 1,
      state: "idle",
    });
    fixture.api.get = vi.fn(() => new Promise<UpdateStatusV1>((resolve) => {
      resolveGet = resolve;
    }));
    const view = render(<UpdateStatus api={fixture.api} />);
    expect(fixture.listeners.size).toBe(1);

    fixture.emit({
      current_version: CURRENT,
      schema_version: 1,
      state: "checking",
    });
    expect(await screen.findByText(/checking for updates/iu)).toBeDefined();
    resolveGet({ current_version: CURRENT, schema_version: 1, state: "idle" });
    await waitFor(() => {
      expect(screen.queryByText(/ready to check/iu)).toBeNull();
    });

    view.unmount();
    expect(fixture.listeners.size).toBe(0);
    fixture.emit({
      current_version: CURRENT,
      schema_version: 1,
      state: "not_available",
    });
  });

  it("renders the same update workflow in Simplified Chinese", async () => {
    const fixture = updateHarness({
      current_version: CURRENT,
      schema_version: 1,
      state: "available",
      version: "0.2.0",
    });
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
      >
        <UpdateStatus api={fixture.api} />
      </LocaleProvider>,
    );

    expect(await screen.findByRole("heading", { name: "更新" })).toBeDefined();
    expect(screen.getByText(`当前版本 ${CURRENT}`)).toBeDefined();
    expect(screen.getByText("发现新版本 0.2.0。")).toBeDefined();
    expect(screen.getByRole("button", { name: "下载更新" })).toBeDefined();
  });

  it("shows unavailable builds honestly without a retry action", async () => {
    const fixture = updateHarness({
      code: "UNAVAILABLE",
      current_version: CURRENT,
      retryable: false,
      schema_version: 1,
      state: "error",
    });
    render(<UpdateStatus api={fixture.api} />);

    expect(await screen.findByText(/unavailable in this build/iu)).toBeDefined();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("fails closed when status events cannot be subscribed", async () => {
    const fixture = updateHarness({
      current_version: CURRENT,
      schema_version: 1,
      state: "idle",
    });
    fixture.api.subscribe = vi.fn(() => {
      throw new Error("subscription unavailable");
    });
    render(<UpdateStatus api={fixture.api} />);

    expect(await screen.findByText(/update status is unavailable/iu)).toBeDefined();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
