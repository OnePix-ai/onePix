import { describe, expect, it } from "vitest";

import {
  DialogService,
  type DialogAdapter,
  type FileSystemAdapter,
} from "../src/main/dialog-service.js";

class FakeDialog implements DialogAdapter {
  result = { canceled: false, filePaths: ["/selection/alias.mov"] };
  throwOnOpen: Error | undefined;
  options: unknown;

  async showOpenDialog(options: unknown): Promise<{ canceled: boolean; filePaths: string[] }> {
    this.options = options;
    if (this.throwOnOpen !== undefined) {
      throw this.throwOnOpen;
    }
    return this.result;
  }
}

class FakeFileSystem implements FileSystemAdapter {
  readonly canonical = new Map<string, string>([["/selection/alias.mov", "/media/clip.mov"]]);
  readonly files = new Set(["/media/clip.mov"]);

  async canonicalize(path: string): Promise<string> {
    return this.canonical.get(path) ?? path;
  }

  async isFile(path: string): Promise<boolean> {
    return this.files.has(path);
  }
}

describe("DialogService", () => {
  it("returns only canonical selected file paths", async () => {
    const dialog = new FakeDialog();
    const service = new DialogService(dialog, new FakeFileSystem());

    await expect(service.selectFiles()).resolves.toEqual(["/media/clip.mov"]);
    expect(dialog.options).toEqual({ properties: ["openFile", "multiSelections"] });
  });

  it("returns no paths when selection is cancelled", async () => {
    const dialog = new FakeDialog();
    dialog.result = { canceled: true, filePaths: ["/selection/alias.mov"] };

    await expect(new DialogService(dialog, new FakeFileSystem()).selectFiles()).resolves.toEqual([]);
  });

  it("sanitizes dialog adapter failures", async () => {
    const dialog = new FakeDialog();
    dialog.throwOnOpen = new Error("/private/selection provider-secret");

    await expect(new DialogService(dialog, new FakeFileSystem()).selectFiles()).rejects.toMatchObject({
      code: "INVALID_FILE_SELECTION",
      message: "Invalid file selection",
    });
    await expect(new DialogService(dialog, new FakeFileSystem()).selectFiles()).rejects.not.toThrow(
      /private|provider-secret/,
    );
  });

  it("rejects traversal, duplicate canonical targets, and non-files", async () => {
    const dialog = new FakeDialog();
    dialog.result = { canceled: false, filePaths: ["/selection/../secret.mov"] };
    const service = new DialogService(dialog, new FakeFileSystem());
    await expect(service.selectFiles()).rejects.toMatchObject({
      code: "INVALID_FILE_SELECTION",
      message: "Invalid file selection",
    });

    dialog.result = {
      canceled: false,
      filePaths: ["/selection/alias.mov", "/selection/second-link.mov"],
    };
    const filesystem = new FakeFileSystem();
    filesystem.canonical.set("/selection/second-link.mov", "/media/clip.mov");
    await expect(new DialogService(dialog, filesystem).selectFiles()).rejects.toMatchObject({
      code: "INVALID_FILE_SELECTION",
    });

    dialog.result = { canceled: false, filePaths: ["/selection/alias.mov"] };
    filesystem.files.clear();
    await expect(new DialogService(dialog, filesystem).selectFiles()).rejects.toMatchObject({
      code: "INVALID_FILE_SELECTION",
    });
  });
});
