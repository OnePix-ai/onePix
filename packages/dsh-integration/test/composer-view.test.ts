// @vitest-environment happy-dom
import { createElement } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConversationComposer } from "../src/client/composer.js";
import { getClient } from "../src/client/modules.js";
import { createChat } from "../src/client/chat.js";
import { createConversationSlots, disposeConversationSlots } from "../src/client/composer-slots.js";

beforeEach(async () => {
  vi.stubGlobal("localStorage", window.localStorage);
  await createConversationSlots(getClient()).ready;
});
afterEach(() => { cleanup(); disposeConversationSlots(getClient()); vi.unstubAllGlobals(); });

const draft = {
  id: "draft", value: "分镜", label: "消息", placeholder: "输入文字", actionLabel: "发送",
  canSend: true, onSend: vi.fn(), onChange: vi.fn(), disabled: false,
};

it("masks recognized credentials in sent text, and reveals only the selected occurrence", () => {
  const Chat = createChat(getClient());
  const token = "sk-" + "abc123".repeat(6);
  const view = render(createElement(Chat.Shell, {
    sessionId: "masked", transcript: createElement(Chat.User, {text: "Hello " + token + " / " + token}),
    children: createElement(ConversationComposer, draft),
  }));
  expect(view.container.textContent).not.toContain(token);
  const buttons = view.container.querySelectorAll("[data-secret] button");
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[0]!);
  expect(view.container.textContent?.split(token)).toHaveLength(2);
  fireEvent.click(buttons[0]!);
  expect(view.container.textContent).not.toContain(token);
});

it("uses the DSH renderer to compose the transcript, draft, attachments and video controls", () => {
  const Chat = createChat(getClient());
  const controls = {
    ...draft,
    attachments: createElement("span", null, "剧本.md"),
    children: createElement("button", null, "选择素材"),
  };
  const input = createElement(ConversationComposer, controls);
  render(createElement(Chat.Shell, {
    sessionId: "task-1", transcript: createElement(Chat.User, { text: "镜头 1" }), children: input,
  }));
  const message = screen.getByText("镜头 1");
  expect(message.closest("[data-slot-factory='conversation.content']")).toBeTruthy();
  expect(message.closest("[data-slot-factory='conversation.user.text']")).toBeTruthy();
  expect(screen.getByRole("textbox").closest("[data-slot='conversation.composer.bar']")).toBeTruthy();
  expect(screen.getByText("剧本.md").closest("[data-slot='onepix.composer.attachments']")).toBeTruthy();
  expect(screen.getByText("选择素材").closest("[data-slot='onepix.composer.left']")).toBeTruthy();
  expect(screen.getByRole("button", { name: "发送" }).closest("[data-slot='onepix.composer.right']")).toBeTruthy();
});

it("keeps IME and shortcut routing scoped to the editor and preserves its identity on lock and retry", () => {
  const onSend = vi.fn(), onStop = vi.fn(), onChange = vi.fn(), onPaste = vi.fn();
  const editorRef = { current: null };
  const props = { ...draft, editorRef, onSend, onChange, onPaste, describedBy: "warning" };
  const view = render(createElement(ConversationComposer, props));
  const input = screen.getByRole("textbox", { name: "消息" });
  expect(editorRef.current).toBe(input);
  expect(input.getAttribute("aria-describedby")).toBe("warning");
  fireEvent.compositionStart(input);
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.compositionEnd(input);
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  fireEvent.keyDown(input, { key: "Enter", repeat: true });
  expect(onSend).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onSend).toHaveBeenCalledTimes(1);
  view.rerender(createElement(ConversationComposer, { ...props, readOnly: true }));
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.paste(input, { clipboardData: new DataTransfer() });
  expect(onPaste).not.toHaveBeenCalled();
  expect(onSend).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  expect(onSend).toHaveBeenCalledTimes(2);
  view.rerender(createElement(ConversationComposer, { ...props, disabled: true, running: true, actionLabel: "停止", onStop }));
  fireEvent.click(screen.getByRole("button", { name: "停止" }));
  expect(onStop).toHaveBeenCalledTimes(1);
  view.rerender(createElement(ConversationComposer, { ...props, value: "恢复的内容", hideAction: true }));
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByRole("textbox")).toBe(input);
  expect(input.textContent).toContain("恢复的内容");
  expect(onChange).not.toHaveBeenCalled();
  view.unmount();
  expect(editorRef.current).toBeNull();
});

it("renders the plugin's Lexical editor and sends once through the authorized host", () => {
  const onSend = vi.fn();
  const props = {
    id:"test-input", value:"我看看", label:"创作目标", placeholder:"输入文字", actionLabel:"发送",
    canSend:true, onSend, onChange:vi.fn(), disabled:false,
  };
  const view = render(createElement(ConversationComposer, props));
  const input = screen.getByRole("textbox", { name:"创作目标" });
  expect(input.hasAttribute("data-composer-input")).toBe(true);
  expect(input.hasAttribute("data-lexical-editor")).toBe(true);
  expect(input.closest("[data-composer-card]")).not.toBeNull();
  expect(input.textContent).toContain(props.value);
  fireEvent.click(screen.getByRole("button", { name:"发送" }));
  expect(onSend).toHaveBeenCalledTimes(1);
  view.rerender(createElement(ConversationComposer, {...props, canSend:false}));
  expect((screen.getByRole("button", {name:"发送"}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(input, { key:"Enter" });
  expect(onSend).toHaveBeenCalledTimes(1);
});

it("commits plain text pasted into the DSH editor", async () => {
  const onChange = vi.fn(), onFiles = vi.fn();
  render(createElement(ConversationComposer, {
    id:"paste-test",value:"",label:"消息",placeholder:"输入文字",actionLabel:"发送",
    canSend:false,disabled:false,onSend:vi.fn(),onChange,onFiles,
  }));
  const input = screen.getByRole("textbox", { name:"消息" });
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "木木和琪琪");
  fireEvent.paste(input, {clipboardData});
  await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith("木木和琪琪"));
  expect(input.textContent).toContain("木木和琪琪");
  expect(onFiles).not.toHaveBeenCalled();
});

function fileTransfer() {
  const folder = new File([], "素材");
  const files = [
    new File(["one"], "剧本.md", { type: "text/markdown" }),
    folder,
    new File(["frame"], "定妆.png", { type: "image/png" }),
    new File(["two"], "剧本.md", { type: "text/markdown" }),
  ];
  return {
    folder,
    files,
    items: [
      { kind: "string", type: "text/plain" },
      ...files.map(file => ({
        kind: "file", getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: file === folder }),
      })),
    ],
    types: ["Files", "text/plain"],
    getData: () => "/host/private/剧本.md",
    dropEffect: "none",
  };
}

// Testing Library copies transfer fields into read-only properties, while
// dragover needs a writable dropEffect on the original transfer.
function dispatchDrag(node: HTMLElement, type: string, dataTransfer: object, relatedTarget?: HTMLElement) {
  return fireEvent(node, Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer, relatedTarget }));
}

it("hands one ordered file paste to the focused editor without inserting a path or invoking the image handler", () => {
  const onFiles = vi.fn(), onPaste = vi.fn(), onChange = vi.fn();
  render(createElement(ConversationComposer, { ...draft, onFiles, onPaste, onChange }));
  const clipboardData = fileTransfer();
  const input = screen.getByRole("textbox");
  fireEvent.paste(document.body, { clipboardData });
  expect(onFiles).not.toHaveBeenCalled();
  expect(fireEvent.paste(input, { clipboardData })).toBe(false);
  expect(onFiles).toHaveBeenCalledTimes(1);
  expect(onFiles).toHaveBeenCalledWith(clipboardData.files, new Set([clipboardData.folder]), "paste");
  expect(onFiles.mock.calls[0]![0][3]).toBe(clipboardData.files[3]);
  expect(onPaste).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
  expect(input.textContent).toBe(draft.value);
});

it("takes file drops on the entire card and cancels navigation without duplicating file lists", () => {
  const onFiles = vi.fn();
  render(createElement(ConversationComposer, { ...draft, onFiles, header: createElement("span", null, "剧本") }));
  const dataTransfer = fileTransfer();
  const input = screen.getByRole("textbox");
  const header = screen.getByText("剧本");
  const card = input.closest("[data-composer-card]")!;
  expect(card.getAttribute("data-onepix-file-target")).toBe("true");
  expect(fireEvent.dragOver(header, { dataTransfer: { types: ["text/plain"] } })).toBe(true);
  expect(card.hasAttribute("data-file-drag")).toBe(false);
  expect(dispatchDrag(header, "dragover", dataTransfer)).toBe(false);
  expect(card.getAttribute("data-file-drag")).toBe("true");
  expect(dataTransfer.dropEffect).toBe("copy");
  dispatchDrag(header, "dragleave", dataTransfer, input);
  expect(card.hasAttribute("data-file-drag")).toBe(true);
  expect(fireEvent.drop(header, { dataTransfer })).toBe(false);
  expect(card.hasAttribute("data-file-drag")).toBe(false);
  expect(onFiles).toHaveBeenCalledTimes(1);
  expect(onFiles).toHaveBeenCalledWith(dataTransfer.files, new Set([dataTransfer.folder]), "drop");
  dispatchDrag(input, "dragenter", dataTransfer);
  expect(card.hasAttribute("data-file-drag")).toBe(true);
  fireEvent.dragLeave(input, { dataTransfer });
  expect(card.hasAttribute("data-file-drag")).toBe(false);
  expect(fireEvent.drop(input, { dataTransfer: { files: [dataTransfer.files[0]] } })).toBe(false);
  expect(onFiles).toHaveBeenLastCalledWith([dataTransfer.files[0]], new Set(), "drop");
});

it("suppresses file navigation and attachment intake when the editor is locked", () => {
  const onFiles = vi.fn(), onPaste = vi.fn();
  const props = { ...draft, onFiles, onPaste };
  const view = render(createElement(ConversationComposer, props));
  const input = screen.getByRole("textbox");
  const card = input.closest("[data-composer-card]")!;
  const dataTransfer = fileTransfer();
  dispatchDrag(input, "dragenter", dataTransfer);
  for (const lock of [{ disabled: true }, { readOnly: true }, { running: true }]) {
    view.rerender(createElement(ConversationComposer, { ...props, ...lock }));
    expect(card.hasAttribute("data-onepix-file-target")).toBe(false);
    expect(dispatchDrag(input, "dragover", dataTransfer)).toBe(false);
    expect(dataTransfer.dropEffect).toBe("none");
    expect(card.hasAttribute("data-file-drag")).toBe(false);
    expect(fireEvent.drop(input, { dataTransfer })).toBe(false);
    expect(fireEvent.paste(input, { clipboardData: dataTransfer })).toBe(false);
  }
  expect(onFiles).not.toHaveBeenCalled();
  expect(onPaste).not.toHaveBeenCalled();
});

it("ignores drops in a portalled attachment dialog outside the actual card", () => {
  const onFiles = vi.fn();
  const attachments = createPortal(createElement("div", null, "文件预览"), document.body);
  render(createElement(ConversationComposer, { ...draft, onFiles, attachments }));
  const preview = screen.getByText("文件预览");
  const data = fileTransfer();
  dispatchDrag(preview, "dragover", data);
  expect(screen.getByRole("textbox").closest("[data-file-drag]")).toBeNull();
  fireEvent.drop(preview, { dataTransfer: data });
  expect(onFiles).not.toHaveBeenCalled();
});

it("does not borrow the next file when the browser omits an inaccessible item from its file list", () => {
  const onFiles = vi.fn();
  render(createElement(ConversationComposer, { ...draft, onFiles }));
  const file = new File(["frame"], "定妆.png");
  const data = {
    files: [file],
    items: [
      { kind: "file", getAsFile: () => null, webkitGetAsEntry: () => ({ isDirectory: true }) },
      { kind: "file", getAsFile: () => file },
    ],
  };
  fireEvent.paste(screen.getByRole("textbox"), { clipboardData: data });
  expect(onFiles).toHaveBeenCalledWith([file], new Set(), "paste");
});

it("keeps legacy image paste available without a file intake callback", () => {
  const onPaste = vi.fn();
  render(createElement(ConversationComposer, { ...draft, onPaste }));
  const input = screen.getByRole("textbox");
  expect(input.closest("[data-composer-card]")!.hasAttribute("data-onepix-file-target")).toBe(false);
  fireEvent.paste(input, { clipboardData: fileTransfer() });
  expect(onPaste).toHaveBeenCalledTimes(1);
});

it("does not take focus from an existing field when an editor mounts or unlocks", () => {
  const name = document.createElement("input");
  document.body.appendChild(name);
  try {
    name.focus();
    const view = render(createElement(ConversationComposer, draft));
    expect(document.activeElement).toBe(name);
    view.rerender(createElement(ConversationComposer, { ...draft, disabled: true }));
    view.rerender(createElement(ConversationComposer, { ...draft, value: "恢复上一次创作" }));
    expect(document.activeElement).toBe(name);
    expect(screen.getByRole("textbox", { name: draft.label }).textContent).toContain("恢复上一次创作");
  } finally { name.remove(); }
});
