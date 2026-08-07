// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LocaleProvider,
  useI18n,
} from "../src/renderer/src/localization/LocaleProvider.js";

afterEach(() => {
  cleanup();
  document.documentElement.lang = "";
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

type Settings = Record<string, boolean | number | string>;

function settingsHarness(initial: Settings | Promise<Settings> = {}) {
  return {
    get: vi.fn(() => Promise.resolve(initial)),
    update: vi.fn((settings: Settings) => Promise.resolve(settings)),
  };
}

function Probe(): React.JSX.Element {
  const context = useI18n();
  return (
    <div>
      <output data-testid="locale">{context.locale}</output>
      <output data-testid="preference">{context.preference}</output>
      <output data-testid="state">{context.settingsState}</output>
      <output data-testid="error">{context.settingsError ?? "none"}</output>
      <output data-testid="saving">{String(context.saving)}</output>
      <span>{context.t("nav.tasks")}</span>
      <button onClick={() => void context.setPreference("en-US")} type="button">
        choose English
      </button>
      <button onClick={() => void context.setPreference("zh-CN")} type="button">
        choose Chinese
      </button>
      <button onClick={context.retrySettings} type="button">retry settings</button>
    </div>
  );
}

describe("LocaleProvider", () => {
  it("starts from the system locale and restores a valid persisted preference", async () => {
    const load = deferred<Settings>();
    const settings = settingsHarness(load.promise);
    render(
      <LocaleProvider settings={settings} systemLanguages={["zh-Hans-CN"]}>
        <Probe />
      </LocaleProvider>,
    );

    expect(screen.getByTestId("locale").textContent).toBe("zh-CN");
    expect(screen.getByText("任务")).toBeTruthy();
    expect(document.documentElement.lang).toBe("zh-CN");

    load.resolve({ keep_me: 7, ui_language: "en-US" });
    await waitFor(() => {
      expect(screen.getByTestId("locale").textContent).toBe("en-US");
      expect(document.documentElement.lang).toBe("en-US");
    });
    expect(screen.getByTestId("preference").textContent).toBe("en-US");
    expect(screen.getByTestId("state").textContent).toBe("ready");
  });

  it("falls back to System for a malformed stored value without rewriting it", async () => {
    const settings = settingsHarness({ keep_me: 2, ui_language: "zh-TW" });
    render(
      <LocaleProvider settings={settings} systemLanguages={["en-GB"]}>
        <Probe />
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("state").textContent).toBe("ready");
    });
    expect(screen.getByTestId("preference").textContent).toBe("system");
    expect(screen.getByTestId("locale").textContent).toBe("en-US");
    expect(settings.update).not.toHaveBeenCalled();
  });

  it("optimistically saves language while preserving unrelated settings", async () => {
    const save = deferred<Settings>();
    const settings = settingsHarness({ keep_me: 7, ui_language: "system" });
    settings.update.mockReturnValueOnce(save.promise);
    render(
      <LocaleProvider settings={settings} systemLanguages={["en-US"]}>
        <Probe />
      </LocaleProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("ready"));

    await userEvent.click(screen.getByRole("button", { name: "choose Chinese" }));
    expect(screen.getByTestId("locale").textContent).toBe("zh-CN");
    expect(screen.getByTestId("saving").textContent).toBe("true");
    expect(settings.update).toHaveBeenCalledWith({
      keep_me: 7,
      ui_language: "zh-CN",
    });

    save.resolve({ keep_me: 7, ui_language: "zh-CN" });
    await waitFor(() => expect(screen.getByTestId("saving").textContent).toBe("false"));
    expect(screen.getByTestId("error").textContent).toBe("none");
  });

  it("serializes writes and prevents an older completion from replacing the latest choice", async () => {
    const first = deferred<Settings>();
    const second = deferred<Settings>();
    const settings = settingsHarness({ keep_me: 9, ui_language: "system" });
    settings.update
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(
      <LocaleProvider settings={settings} systemLanguages={["en-US"]}>
        <Probe />
      </LocaleProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("ready"));

    await userEvent.click(screen.getByRole("button", { name: "choose Chinese" }));
    await userEvent.click(screen.getByRole("button", { name: "choose English" }));
    expect(settings.update).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("locale").textContent).toBe("en-US");

    first.resolve({ keep_me: 9, ui_language: "zh-CN" });
    await waitFor(() => expect(settings.update).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("locale").textContent).toBe("en-US");
    second.resolve({ keep_me: 9, ui_language: "en-US" });
    await waitFor(() => expect(screen.getByTestId("saving").textContent).toBe("false"));
    expect(screen.getByTestId("preference").textContent).toBe("en-US");
  });

  it("rolls back a failed latest save and can retry a failed load", async () => {
    const settings = settingsHarness({ keep_me: 4, ui_language: "en-US" });
    settings.update.mockRejectedValueOnce(new Error("private settings path"));
    render(
      <LocaleProvider settings={settings} systemLanguages={["zh-CN"]}>
        <Probe />
      </LocaleProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("ready"));

    await userEvent.click(screen.getByRole("button", { name: "choose Chinese" }));
    await waitFor(() => expect(screen.getByTestId("error").textContent).toBe("save"));
    expect(screen.getByTestId("preference").textContent).toBe("en-US");
    expect(screen.getByTestId("locale").textContent).toBe("en-US");
    expect(document.body.textContent).not.toContain("private settings path");

    cleanup();
    const failedLoad = settingsHarness();
    failedLoad.get.mockRejectedValueOnce(new Error("secret"));
    failedLoad.get.mockResolvedValueOnce({ ui_language: "zh-CN" });
    render(
      <LocaleProvider settings={failedLoad} systemLanguages={["en-US"]}>
        <Probe />
      </LocaleProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("error").textContent).toBe("load"));
    await userEvent.click(screen.getByRole("button", { name: "retry settings" }));
    await waitFor(() => expect(screen.getByTestId("locale").textContent).toBe("zh-CN"));
    expect(failedLoad.get).toHaveBeenCalledTimes(2);
  });

  it("ignores read and write completions after unmount", async () => {
    const load = deferred<Settings>();
    const settings = settingsHarness(load.promise);
    const loading = render(
      <LocaleProvider settings={settings}><Probe /></LocaleProvider>,
    );
    loading.unmount();
    load.resolve({ ui_language: "zh-CN" });
    await load.promise;
    expect(document.body.textContent).toBe("");

    settings.get.mockResolvedValueOnce({ ui_language: "en-US" });
    const save = deferred<Settings>();
    settings.update.mockReturnValueOnce(save.promise);
    const saving = render(
      <LocaleProvider settings={settings}><Probe /></LocaleProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("ready"));
    await userEvent.click(screen.getByRole("button", { name: "choose Chinese" }));
    saving.unmount();
    save.resolve({ ui_language: "zh-CN" });
    await save.promise;
    expect(document.body.textContent).toBe("");
  });
});
