// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentComposerAttachments, type AgentComposerAttachment } from "../../src/renderer/src/features/tasks/AgentComposerAttachments.js";
import { DraftImageTray } from "../../src/renderer/src/features/tasks/MessageImages.js";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const text = { id: "a", kind: "file", fileKind: "text", label: "剧本.md" } as const;

it("previews a draft thumbnail and discards it on same-name replacement", async () => {
  const first = new File(["first"], "卡片.png", { type: "image/png" });
  const second = new File(["second"], first.name, { type: "image/png" });
  const tray = (file: File) => <DraftImageTray items={[{ file }]} disabled={false} onRemove={vi.fn()} />;
  const { rerender } = render(tray(first));
  const preview = () => screen.getByRole("button", { name: "Preview 卡片.png" });
  const thumbnail = await within(preview()).findByRole("img", { hidden: true });
  const firstSrc = thumbnail.getAttribute("src");
  expect(firstSrc).toMatch(/^data:image\/png;base64,/u);
  fireEvent.click(preview());
  expect((await within(screen.getByRole("dialog")).findByRole("img")).getAttribute("src")).toBe(firstSrc);
  rerender(tray(second));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((await within(preview()).findByRole("img", { hidden: true })).getAttribute("src")).not.toBe(firstSrc);
});

it("does not create preview URLs for HTML or a mismatched media type", () => {
  const create = vi.spyOn(URL, "createObjectURL");
  const file = new File(["<script>bad()</script>"], "资产.html", { type: "text/html" });
  const items = [{ ...text, label: file.name }, { ...text, id: "b", label: file.name, fileKind: "audio" as const }];
  render(<AgentComposerAttachments items={items} previewFiles={new Map([[text.id, file], ["b", file]])} onRemove={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Preview 资产.html" })).toBeNull();
  expect(create).not.toHaveBeenCalled();
});

it("does not retain a full-size data URL for every large attachment while composing", async () => {
  const file = new File([new Uint8Array(1024 * 1024)], "分镜.png", { type: "image/png" });
  const read = vi.spyOn(FileReader.prototype, "readAsDataURL");
  vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(Error("thumbnail unavailable")));
  render(<DraftImageTray items={[{ file }]} disabled={false} onRemove={vi.fn()} />);
  const open = screen.getByRole("button", { name: "Preview 分镜.png" });
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(open);
  expect(read).toHaveBeenCalledExactlyOnceWith(file);
  expect((await within(screen.getByRole("dialog")).findByRole("img")).getAttribute("src")?.startsWith("data:image/png;")).toBe(true);
});

it("keeps same-name references distinct and renders selected text as bounded plain text", async () => {
  const onRemove = vi.fn();
  const items: AgentComposerAttachment[] = [text, { ...text, id: "b" }, { ...text, id: "c", isDirectory: true, fileKind: "directory", label: "目录" }];
  const literal = "<b>剧本</b>";
  const file = new File([literal, "x".repeat(262144), "not shown"], text.label);
  const previewFiles = new Map([["b", file]]);
  const { rerender } = render(<AgentComposerAttachments {...{ items, previewFiles, onRemove }} />);
  const open = screen.getByRole("button", { name: "Preview 剧本.md" });
  expect(screen.queryByRole("button", { name: "Preview 目录" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "Remove reference 剧本.md" })).toHaveLength(2);
  fireEvent.click(open);
  const dialog = screen.getByRole("dialog", { name: text.label });
  expect(await within(dialog).findByText(/Preview truncated/)).toBeDefined();
  expect(dialog.querySelector("pre")?.textContent).toContain(literal);
  expect(dialog.querySelector("b")).toBeNull();
  expect(dialog.textContent).not.toContain("not shown");
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onRemove).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole("button", { name: "Remove reference 剧本.md" })[1]!);
  expect(onRemove).toHaveBeenCalledWith(["b"]);
  rerender(<AgentComposerAttachments items={items} onRemove={onRemove} />);
  expect(screen.queryByRole("button", { name: "Preview 剧本.md" })).toBeNull();
});

it.each(["audio", "video"] as const)("opens local %s only on request and releases its URL on dismissal or removal", async fileKind => {
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:onepix://app/preview");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const label = fileKind === "audio" ? "音乐.wav" : "镜头.mp4";
  const file = new File(["media"], label, { type: fileKind === "audio" ? "audio/wav" : "video/mp4" });
  const items = [{ ...text, fileKind, label }];
  const { rerender } = render(<AgentComposerAttachments items={items} previewFiles={new Map([[text.id, file]])} onRemove={vi.fn()} />);
  expect(create).not.toHaveBeenCalled();
  const open = screen.getByRole("button", { name: "Preview " + label });
  fireEvent.click(open);
  expect(create).toHaveBeenCalledWith(file);
  const dialog = screen.getByRole("dialog", { name: label });
  const media = dialog.querySelector(fileKind)!;
  expect(media.getAttribute("src")).toBe("blob:onepix://app/preview");
  expect(media.hasAttribute("autoplay")).toBe(false);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(revoke).toHaveBeenCalledWith("blob:onepix://app/preview");
  fireEvent.click(open);
  rerender(<AgentComposerAttachments items={[]} onRemove={vi.fn()} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(revoke).toHaveBeenCalledTimes(2);
});

it("shows a thumbnail and opens an image without exposing a native file path", async () => {
  const file = new File(["image"], "图.png", { type: "image/png" });
  const items = [{ ...text, label: file.name, fileKind: "image" as const }];
  render(<AgentComposerAttachments items={items} previewFiles={new Map([[text.id, file]])} onRemove={vi.fn()} />);
  const open = screen.getByRole("button", { name: "Preview 图.png" });
  const thumbnail = await within(open).findByRole("img", { hidden: true });
  expect(thumbnail.getAttribute("src")).toMatch(/^data:image\/png;base64,/u);
  fireEvent.click(open);
  const dialog = screen.getByRole("dialog", { name: file.name });
  expect((await within(dialog).findByRole("img")).getAttribute("src")).toBe(thumbnail.getAttribute("src"));
  fireEvent.error(within(dialog).getByRole("img"));
  expect(within(dialog).getByRole("status").textContent).toContain("File preview failed");
});
