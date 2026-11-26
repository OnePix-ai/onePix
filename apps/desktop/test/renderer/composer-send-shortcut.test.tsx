// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { SettingsPanel } from "../../src/renderer/src/features/settings/SettingsPanel.js";
import { useComposerSendShortcut } from "../../src/renderer/src/features/tasks/use-composer-send-shortcut.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import type { SettingsPort } from "../../src/renderer/src/settings/SettingsProvider.js";
import { ThemeProvider } from "../../src/renderer/src/theme/ThemeProvider.js";

afterEach(cleanup);

function Composer({ send, enabled = true }: { send: (message: string) => void; enabled?: boolean }) {
  const [message, setMessage] = useState("");
  const shortcut = useComposerSendShortcut(() => send(message), enabled && message.trim().length > 0);
  return <>
    <textarea aria-label="Message" value={message} onChange={event => setMessage(event.currentTarget.value)} {...shortcut} />
    <button type="button" disabled={!enabled} onClick={() => send(message)}>Send</button>
  </>;
}

function setup(initial: Record<string, unknown> = {}, enabled = true) {
  let saved = { ui_language: "en-US", ui_theme: "dark", ...initial };
  const update = vi.fn<SettingsPort["update"]>(async value => { saved = { ...value } as typeof saved; return saved; });
  const settings: SettingsPort = { get: async () => saved, update };
  const api={providers:{settings:async()=>({profiles:[]}),templates:async()=>[]}} as unknown as OnePixApi;
  const send = vi.fn();
  const mount = () => render(<LocaleProvider settings={settings}><ThemeProvider>
    <SettingsPanel api={api} onWorkflowCatalogChanged={vi.fn()} />
    <Composer send={send} enabled={enabled} />
  </ThemeProvider></LocaleProvider>);
  return { send, update, mount, settings, view: mount() };
}

async function settingsShortcut() {
  const settings = await screen.findByRole("region", {name:"Settings"});
  return within(settings).findByRole("combobox", {name:"Send shortcut"});
}

describe("composer send shortcut", () => {
  it("puts the default shortcut directly below interface language and keeps Shift+Enter to send", async () => {
    const { send } = setup();
    const choice = await settingsShortcut();
    await waitFor(() => expect(choice).toHaveProperty("disabled", false));
    expect(choice).toHaveProperty("value", "shift-enter");
    const languageRow = screen.getByRole("combobox", {name:"Interface language"}).closest(".language-preference")!;
    expect(languageRow.nextElementSibling?.contains(choice)).toBe(true);
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox"), "First{Enter}Second");
    expect(screen.getByRole("textbox")).toHaveProperty("value", "First\nSecond");
    expect(send).not.toHaveBeenCalled();
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(send).toHaveBeenCalledExactlyOnceWith("First\nSecond");
  });

  it("switches to Enter to send and Shift+Enter to add a newline, then remembers the choice", async () => {
    const h = setup();
    const user = userEvent.setup();
    const choice = await settingsShortcut();
    await waitFor(() => expect(choice).toHaveProperty("disabled", false));
    await user.selectOptions(choice, "enter");
    await waitFor(() => expect(h.update).toHaveBeenCalledWith({ ui_language: "en-US", ui_theme: "dark", chat_send_shortcut: "enter" }));
    await user.type(screen.getByRole("textbox"), "First");
    await user.keyboard("{Shift>}{Enter}{/Shift}Second");
    expect(h.send).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toHaveProperty("value", "First\nSecond");
    await user.keyboard("{Enter}");
    expect(h.send).toHaveBeenCalledExactlyOnceWith("First\nSecond");
    h.view.unmount();
    h.mount();
    const restoredChoice = await settingsShortcut();
    await waitFor(() => expect(restoredChoice).toHaveProperty("value", "enter"));
    await user.type(screen.getByRole("textbox"), "After restart{Enter}");
    expect(h.send).toHaveBeenLastCalledWith("After restart");
  });

  it.each(["shift-enter", "enter"])("does not send during IME composition or modified/repeated Enter in %s mode", async mode => {
    const { send } = setup({ chat_send_shortcut: mode });
    const choice = await settingsShortcut();
    await waitFor(() => expect(choice).toHaveProperty("disabled", false));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "中文内容" } });
    const key = { key: "Enter", shiftKey: mode === "shift-enter" };
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, key);
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { ...key, isComposing: true });
    fireEvent.keyDown(input, { ...key, keyCode: 229 });
    for (const modifier of ["ctrlKey", "metaKey", "altKey"]) fireEvent.keyDown(input, { ...key, [modifier]: true });
    fireEvent.keyDown(input, { ...key, repeat: true });
    expect(send).not.toHaveBeenCalled();
    fireEvent.keyDown(input, key);
    expect(send).toHaveBeenCalledExactlyOnceWith("中文内容");
  });

  it("does not bypass empty or unavailable send controls", async () => {
    const h = setup({}, false);
    const choice = await settingsShortcut();
    await waitFor(() => expect(choice).toHaveProperty("disabled", false));
    const input = screen.getByRole("textbox");
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.change(input, { target: { value: "Cannot send yet" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(h.send).not.toHaveBeenCalled();
  });
});
