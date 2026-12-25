// @vitest-environment happy-dom
import { pasteDraft } from "./composer-input.js";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TaskComposer } from "../../src/renderer/src/features/tasks/TaskComposer.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import type { SettingsPort } from "../../src/renderer/src/settings/SettingsProvider.js";

afterEach(cleanup);

function Composer({ send, enabled = true }: { send: (message: string) => void; enabled?: boolean }) {
  const [message, setMessage] = useState("");
  return <TaskComposer id="send-test" label="Message" placeholder="Type" value={message} onChange={setMessage}
    canSend={enabled && message.trim().length > 0} disabled={false} actionLabel="Send" onSend={() => send(message)}/>;
}

function setup(enabled = true) {
  const settings: SettingsPort = {
    get: async () => ({ ui_language: "en-US", chat_send_shortcut: "shift-enter" }),
    update: vi.fn(),
  };
  const send = vi.fn();
  render(<LocaleProvider settings={settings}><Composer send={send} enabled={enabled} /></LocaleProvider>);
  return send;
}

describe("composer send shortcut", () => {
  it("uses DSH Enter to send and Shift+Enter to break a line even with an old preference", async () => {
    const send = setup();
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox");
    await pasteDraft(input, "First");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    await pasteDraft(input, "Second");
    expect(send).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(send).toHaveBeenCalledExactlyOnceWith("First\nSecond");
  });

  it("does not send during IME composition or modified/repeated Enter", async () => {
    const send = setup();
    const input = await screen.findByRole("textbox");
    await pasteDraft(input, "中文内容");
    const key = { key: "Enter" };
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
    const send = setup(false);
    const input = await screen.findByRole("textbox");
    fireEvent.keyDown(input, { key: "Enter" });
    await pasteDraft(input, "Cannot send yet");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(send).not.toHaveBeenCalled();
  });
});

it("applies the current modifier shortcut and hides the mic when the plugin is off", async () => {
  const send = vi.fn();
  const settings: SettingsPort = {
    get: async () => ({ ui_language: "en-US", conversation: { sendKey:"mod-enter",voiceInput:false } }),
    update: vi.fn(),
  };
  render(<LocaleProvider settings={settings}><Composer send={send}/></LocaleProvider>);
  const input = await screen.findByRole("textbox");
  await pasteDraft(input, "first");
  fireEvent.keyDown(input,{key:"Enter"});
  expect(send).not.toHaveBeenCalled();
  expect(screen.queryByRole("button",{name:"Voice input"})).toBeNull();
  fireEvent.keyDown(input,{key:"Enter",metaKey:true});
  expect(send).toHaveBeenCalledOnce();
});
