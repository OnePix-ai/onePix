// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SettingsProvider,
  useSettings,
} from "../../src/renderer/src/settings/SettingsProvider.js";
import {
  LocaleProvider,
  useI18n,
} from "../../src/renderer/src/localization/LocaleProvider.js";
import {
  ThemeProvider,
  useTheme,
} from "../../src/renderer/src/theme/ThemeProvider.js";

afterEach(() => {
  cleanup();
  document.documentElement.dataset.theme = "";
});

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

type Settings = Record<string, unknown>;

function Probe(): React.JSX.Element {
  const settings = useSettings();
  const locale = useI18n();
  const theme = useTheme();
  return (
    <div>
      <output data-testid="snapshot">{JSON.stringify(settings.snapshot)}</output>
      <output data-testid="state">{settings.state}</output>
      <output data-testid="error">{settings.error ?? "none"}</output>
      <output data-testid="saving">{String(settings.saving)}</output>
      <output data-testid="locale-preference">{locale.preference}</output>
      <output data-testid="theme-preference">{theme.preference}</output>
      <button onClick={() => void locale.setPreference("zh-CN")} type="button">
        language zh
      </button>
      <button onClick={() => void locale.setPreference("en-US")} type="button">
        language en
      </button>
      <button onClick={() => void theme.setPreference("dark")} type="button">
        theme dark
      </button>
      <button
        onClick={() => void settings.patch({
          workspace_context_width: 310,
          workspace_sidebar_width: 280,
        })}
        type="button"
      >
        resize panels
      </button>
      <button onClick={settings.retry} type="button">retry load</button>
    </div>
  );
}

function renderSharedSettings(settings: {
  get(): Promise<Settings>;
  update(value: Settings): Promise<Settings>;
}) {
  return render(
    <SettingsProvider settings={settings}>
      <LocaleProvider systemLanguages={["en-US"]}>
        <ThemeProvider>
          <Probe />
        </ThemeProvider>
      </LocaleProvider>
    </SettingsProvider>,
  );
}

describe("SettingsProvider", () => {
  it("reuses one initial settings read when StrictMode replays effects", async () => {
    const load = deferred<Settings>();
    const settings = {
      get: vi.fn(() => load.promise),
      update: vi.fn(async (candidate: Settings) => candidate),
    };
    render(
      <StrictMode>
        <SettingsProvider settings={settings}>
          <output>settings child</output>
        </SettingsProvider>
      </StrictMode>,
    );

    expect(settings.get).toHaveBeenCalledTimes(1);
    load.resolve({ ordinary: true });
    await load.promise;
    expect(settings.get).toHaveBeenCalledTimes(1);
  });

  it("loads once and serializes language, theme, and width patches without clobbering ordinary settings", async () => {
    const firstSave = deferred<Settings>();
    const writes: Settings[] = [];
    const settings = {
      get: vi.fn(async () => ({
        ordinary: true,
        provider_display: { selected: "default" },
        ui_language: "zh-CN",
        ui_theme: "system",
        workspace_context_width: 260,
        workspace_sidebar_width: 220,
      })),
      update: vi.fn((candidate: Settings) => {
        writes.push({ ...candidate });
        return writes.length === 1
          ? firstSave.promise
          : Promise.resolve({ ...candidate });
      }),
    };
    renderSharedSettings(settings);

    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("ready"));
    expect(settings.get).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "language en" }));
    await waitFor(() => expect(settings.update).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("button", { name: "theme dark" }));
    await userEvent.click(screen.getByRole("button", { name: "resize panels" }));

    expect(JSON.parse(screen.getByTestId("snapshot").textContent ?? "{}")).toEqual({
      ordinary: true,
      provider_display: { selected: "default" },
      ui_language: "en-US",
      ui_theme: "dark",
      workspace_context_width: 310,
      workspace_sidebar_width: 280,
    });
    expect(settings.update).toHaveBeenCalledTimes(1);

    firstSave.resolve(writes[0] ?? {});
    await waitFor(() => expect(screen.getByTestId("saving").textContent).toBe("false"));

    expect(writes).toHaveLength(3);
    expect(writes.at(-1)).toEqual({
      ordinary: true,
      provider_display: { selected: "default" },
      ui_language: "en-US",
      ui_theme: "dark",
      workspace_context_width: 310,
      workspace_sidebar_width: 280,
    });
    expect(screen.getByTestId("error").textContent).toBe("none");
  });

  it("rolls a failed patch back to the last saved snapshot and keeps the write queue reusable", async () => {
    const initial = {
      ordinary: true,
      ui_language: "en-US",
      ui_theme: "system",
      workspace_context_width: 260,
      workspace_sidebar_width: 220,
    };
    const settings = {
      get: vi.fn(async () => initial),
      update: vi.fn()
        .mockRejectedValueOnce(new Error("private settings path"))
        .mockImplementation(async (candidate: Settings) => ({ ...candidate })),
    };
    renderSharedSettings(settings);
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("ready"));

    await userEvent.click(screen.getByRole("button", { name: "theme dark" }));
    await waitFor(() => expect(screen.getByTestId("error").textContent).toBe("save"));
    expect(JSON.parse(screen.getByTestId("snapshot").textContent ?? "{}")).toEqual(initial);
    expect(screen.getByTestId("theme-preference").textContent).toBe("system");
    expect(document.body.textContent).not.toContain("private settings path");

    await userEvent.click(screen.getByRole("button", { name: "resize panels" }));
    await waitFor(() => expect(screen.getByTestId("saving").textContent).toBe("false"));
    expect(screen.getByTestId("error").textContent).toBe("none");
    expect(JSON.parse(screen.getByTestId("snapshot").textContent ?? "{}")).toEqual({
      ...initial,
      workspace_context_width: 310,
      workspace_sidebar_width: 280,
    });
  });

  it("exposes a generic load error and retries without leaking the underlying failure", async () => {
    const settings = {
      get: vi.fn()
        .mockRejectedValueOnce(new Error("/private/settings secret"))
        .mockResolvedValueOnce({ ui_language: "zh-CN" }),
      update: vi.fn(async (candidate: Settings) => candidate),
    };
    renderSharedSettings(settings);

    await waitFor(() => expect(screen.getByTestId("error").textContent).toBe("load"));
    expect(document.body.textContent).not.toContain("/private/settings secret");
    await userEvent.click(screen.getByRole("button", { name: "theme dark" }));
    expect(settings.update).not.toHaveBeenCalled();
    expect(screen.getByTestId("error").textContent).toBe("load");
    await userEvent.click(screen.getByRole("button", { name: "retry load" }));
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("ready"));
    expect(settings.get).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("locale-preference").textContent).toBe("zh-CN");
  });

  it("fences an old port write from a replacement port snapshot", async () => {
    const oldSave = deferred<Settings>();
    const oldPort = {
      get: vi.fn(async () => ({ ordinary_a: true, ui_theme: "system" })),
      update: vi.fn(() => oldSave.promise),
    };
    const newPort = {
      get: vi.fn(async () => ({ ordinary_b: true, ui_theme: "light" })),
      update: vi.fn(async (candidate: Settings) => candidate),
    };
    const tree = (settings: typeof oldPort | typeof newPort) => (
      <SettingsProvider settings={settings}>
        <LocaleProvider systemLanguages={["en-US"]}>
          <ThemeProvider>
            <Probe />
          </ThemeProvider>
        </LocaleProvider>
      </SettingsProvider>
    );
    const rendered = render(tree(oldPort));
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("ready"));
    await userEvent.click(screen.getByRole("button", { name: "theme dark" }));
    await waitFor(() => expect(oldPort.update).toHaveBeenCalledTimes(1));

    rendered.rerender(tree(newPort));
    await waitFor(() => expect(JSON.parse(
      screen.getByTestId("snapshot").textContent ?? "{}",
    )).toEqual({ ordinary_b: true, ui_theme: "light" }));
    oldSave.resolve({ ordinary_a: true, ui_theme: "dark" });
    await oldSave.promise;

    await userEvent.click(screen.getByRole("button", { name: "resize panels" }));
    await waitFor(() => expect(newPort.update).toHaveBeenCalledTimes(1));
    expect(newPort.update).toHaveBeenCalledWith({
      ordinary_b: true,
      ui_theme: "light",
      workspace_context_width: 310,
      workspace_sidebar_width: 280,
    });
  });
});
