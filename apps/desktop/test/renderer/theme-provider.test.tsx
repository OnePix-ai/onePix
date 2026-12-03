// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ThemePreference } from "../../src/renderer/src/features/settings/ThemePreference.js";
import { LanguagePreference } from "../../src/renderer/src/features/settings/LanguagePreference.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import { SettingsProvider } from "../../src/renderer/src/settings/SettingsProvider.js";
import {
  ThemeProvider,
  useTheme,
} from "../../src/renderer/src/theme/ThemeProvider.js";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const appCss = readFileSync(join(
  testDirectory,
  "../../src/renderer/src/app.css",
), "utf8");

class ControlledMediaQuery {
  matches = false;
  readonly media = "(prefers-color-scheme: dark)";
  readonly listeners = new Set<(event: MediaQueryListEvent) => void>();

  addEventListener(_type: "change", listener: (event: MediaQueryListEvent) => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: "change", listener: (event: MediaQueryListEvent) => void): void {
    this.listeners.delete(listener);
  }

  change(matches: boolean): void {
    this.matches = matches;
    for (const listener of this.listeners) {
      listener({ matches, media: this.media } as MediaQueryListEvent);
    }
  }
}

function ThemeProbe(): React.JSX.Element {
  const theme = useTheme();
  return (
    <div>
      <output data-testid="preference">{theme.preference}</output>
      <output data-testid="effective">{theme.theme}</output>
      <ThemePreference />
      <LanguagePreference />
    </div>
  );
}

function renderTheme(
  initial: Record<string, unknown>,
  update = async (candidate: Record<string, unknown>) => candidate,
) {
  return render(
    <SettingsProvider settings={{ get: async () => initial, update }}>
      <LocaleProvider systemLanguages={["zh-CN"]}>
        <ThemeProvider>
          <ThemeProbe />
        </ThemeProvider>
      </LocaleProvider>
    </SettingsProvider>,
  );
}

afterEach(() => {
  cleanup();
  document.documentElement.dataset.theme = "";
  vi.restoreAllMocks();
});

describe("ThemeProvider", () => {
  it("updates all theme labels when the interface language changes", async () => {
    renderTheme({ ui_theme: "light", ui_language: "en-US" });

    const english = within(await screen.findByRole("group", { name: "Interface theme" }));
    const themeLabel = screen.getByText("Theme");
    expect(themeLabel.previousElementSibling?.matches('svg[aria-hidden="true"][width="17"][height="17"]')).toBe(true);
    expect(english.getAllByRole("button").map(button => button.textContent)).toEqual(["System", "Light", "Dark"]);
    expect(english.getByRole("button", { name: "Light", pressed: true })).toBeTruthy();

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Interface language" }), "zh-CN");

    const chinese = within(await screen.findByRole("group", { name: "界面主题" }));
    expect(screen.getByText("主题")).toBeTruthy();
    expect(chinese.getAllByRole("button").map(button => button.textContent)).toEqual(["跟随系统", "浅色", "深色"]);
    expect(chinese.getByRole("button", { name: "浅色", pressed: true })).toBeTruthy();
  });

  it("uses the current OS value immediately when switching from fixed Light to System", async () => {
    const media = new ControlledMediaQuery();
    media.matches = true;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => media as unknown as MediaQueryList),
    });
    renderTheme({ ui_theme: "light" });
    await waitFor(() => expect(screen.getByTestId("preference").textContent).toBe("light"));

    await userEvent.click(screen.getByRole("button", { name: "跟随系统" }));
    expect(screen.getByTestId("preference").textContent).toBe("system");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("follows System dark/light changes, updates the root immediately, and cleans its listener", async () => {
    const media = new ControlledMediaQuery();
    const matchMedia = vi.fn(() => media as unknown as MediaQueryList);
    Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
    const rendered = renderTheme({ ui_theme: "system" });

    await waitFor(() => expect(media.listeners.size).toBe(1));
    expect(matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: dark)");
    expect(screen.getByTestId("effective").textContent).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");

    media.change(true);
    await waitFor(() => expect(screen.getByTestId("effective").textContent).toBe("dark"));
    expect(document.documentElement.dataset.theme).toBe("dark");
    media.change(false);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));

    await userEvent.click(screen.getByRole("button", { name: "深色" }));
    await waitFor(() => expect(media.listeners.size).toBe(0));
    media.change(false);
    expect(document.documentElement.dataset.theme).toBe("dark");

    rendered.unmount();
    expect(media.listeners.size).toBe(0);
  });

  it("uses fixed Light/Dark without subscribing and ignores later OS changes", async () => {
    const media = new ControlledMediaQuery();
    media.matches = true;
    const matchMedia = vi.fn(() => media as unknown as MediaQueryList);
    Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
    renderTheme({ ui_theme: "light" });

    await waitFor(() => expect(screen.getByTestId("preference").textContent).toBe("light"));
    expect(matchMedia).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.theme).toBe("light");
    media.change(true);
    expect(document.documentElement.dataset.theme).toBe("light");

    await userEvent.click(screen.getByRole("button", { name: "深色" }));
    expect(screen.getByTestId("preference").textContent).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(appCss).toMatch(
      /:root\[data-theme=["']dark["']\]\s*\{[^}]*--color-page:\s*#111514[^}]*--color-text:\s*#edf3f1/s,
    );
    media.change(false);
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("defaults an invalid preference to System and renders the exact 32px three-way control", async () => {
    const media = new ControlledMediaQuery();
    media.matches = true;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => media as unknown as MediaQueryList),
    });
    renderTheme({ ui_theme: "sepia" });

    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    expect(screen.getByTestId("preference").textContent).toBe("system");
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "跟随系统",
      "浅色",
      "深色",
    ]);
    for (const button of screen.getAllByRole("button")) {
      expect(button.getAttribute("data-height")).toBe("32");
    }
  });

  it("defines accessible semantic status colors for Dark UI without theming media canvases", () => {
    const dark = appCss.match(/:root\[data-theme=["']dark["']\]\s*\{([^}]*)\}/s)?.[1] ?? "";
    const token = (name: string): string =>
      dark.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1] ?? "";
    const contrast = (foreground: string, background: string): number => {
      const luminance = (hex: string): number => {
        const channels = [1, 3, 5].map((offset) =>
          Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
        ).map((channel) => channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4);
        return (0.2126 * (channels[0] ?? 0)) +
          (0.7152 * (channels[1] ?? 0)) +
          (0.0722 * (channels[2] ?? 0));
      };
      const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
      return ((values[0] ?? 0) + 0.05) / ((values[1] ?? 0) + 0.05);
    };
    const surface = token("--color-surface");
    for (const name of ["--color-success", "--color-warning", "--color-notice"] as const) {
      expect(contrast(token(name), surface)).toBeGreaterThanOrEqual(4.5);
    }
    expect(appCss).not.toMatch(
      /color:\s*#(?:157a43|9a5b13|795014|714d09|37614b|8a3b12|245541|76520b|8a5b00|9a6700|8a5a00|17613d)/i,
    );
    expect(appCss).toMatch(/\.result-video\s*\{[^}]*background:\s*#111719/s);
    expect(appCss).toMatch(/\.preview-stage\s*\{[^}]*background:\s*#edf1f2/s);
  });
});
