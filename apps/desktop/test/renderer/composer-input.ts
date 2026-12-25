import { act, fireEvent } from "@testing-library/react";

// happy-dom cannot perform native contenteditable editing. Exercise DSH's
// real clipboard/keymap and the controlled input subscription instead.
export async function pasteDraft(node: HTMLElement, text: string) {
  if (!node.hasAttribute("data-lexical-editor")) throw Error("DSH editor expected");
  node.focus();
  for (const part of text.split(/(\{Enter\})/u)) {
    if (!part) continue;
    await act(async () => {
      if (part === "{Enter}") fireEvent.keyDown(node, {key:"Enter"});
      else {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", part);
        fireEvent.paste(node, { clipboardData });
      }
    });
  }
}

/** Select the existing draft in the browser before pasting its replacement. */
export async function replaceDraft(node: HTMLElement, text: string) {
  if (node.textContent) {
    await act(async () => {
      node.focus();
      const selection = node.ownerDocument.getSelection();
      if (!selection) throw Error("Editor selection unavailable");
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
      fireEvent(node.ownerDocument, new Event("selectionchange"));
    });
  }
  await pasteDraft(node, text);
}
