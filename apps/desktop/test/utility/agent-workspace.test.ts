import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { NodeAgentWorkspace } from "../../src/utility/agent/workspace.js";

const roots: string[] = [];

async function temporaryRoot(label: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `onepix-agent-${label}-`));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("Node Agent run workspace", () => {
  it("atomically writes, reads, and lists bounded UTF-8 files below its root", async () => {
    const root = await temporaryRoot("workspace");
    const workspace = new NodeAgentWorkspace(root);
    const signal = new AbortController().signal;

    const written = await workspace.writeText("drafts/script.md", "你好 onePix", signal);
    const read = await workspace.readText("drafts/script.md", 64, signal);
    const listed = await workspace.list("drafts", signal);

    expect(written).toEqual({
      bytes: 13,
      digest: "404922381ce4ce88e1e20ca00a5188c671b2d4a2b67fd12ceb440da23e1c1286",
      path: "drafts/script.md",
    });
    expect(read).toEqual({
      bytes: 13,
      content: "你好 onePix",
      digest: written.digest,
      truncated: false,
    });
    expect(listed).toEqual([{ kind: "file", path: "drafts/script.md", size_bytes: 13 }]);
    expect(await readFile(join(root, "drafts/script.md"), "utf8")).toBe("你好 onePix");
    expect((await readdir(join(root, "drafts"))).some((name) => name.endsWith(".tmp"))).toBe(false);
  });

  it("rejects absolute paths, traversal, and symlink escapes", async () => {
    const root = await temporaryRoot("confined");
    const outside = await temporaryRoot("outside");
    await writeFile(join(outside, "secret.md"), "outside", "utf8");
    await symlink(outside, join(root, "escape"));
    const workspace = new NodeAgentWorkspace(root);
    const signal = new AbortController().signal;

    await expect(workspace.readText("../outside/secret.md", 64, signal)).rejects.toThrow("path");
    await expect(workspace.readText(join(outside, "secret.md"), 64, signal)).rejects.toThrow("path");
    await expect(workspace.readText("escape/secret.md", 64, signal)).rejects.toThrow("symlink");
    await expect(workspace.writeText("escape/new.md", "blocked", signal)).rejects.toThrow("symlink");
    await expect(workspace.writeText("escape/created/new.md", "blocked", signal)).rejects.toThrow("symlink");
    expect(await readdir(outside)).toEqual(["secret.md"]);
  });

  it("returns a valid UTF-8 prefix when a read limit cuts a multibyte code point", async () => {
    const root = await temporaryRoot("truncate");
    await mkdir(join(root, "context"));
    await writeFile(join(root, "context/brief.md"), "A界B", "utf8");
    const workspace = new NodeAgentWorkspace(root);

    const read = await workspace.readText(
      "context/brief.md",
      3,
      new AbortController().signal,
    );

    expect(read.content).toBe("A");
    expect(read.bytes).toBe(5);
    expect(read.truncated).toBe(true);
  });

  it("rejects invalid UTF-8 even when the invalid bytes are beyond the returned prefix", async () => {
    const root = await temporaryRoot("binary");
    await writeFile(join(root, "binary.txt"), Buffer.from([0x41, 0x42, 0xff, 0xfe]));
    const workspace = new NodeAgentWorkspace(root);

    await expect(workspace.readText(
      "binary.txt",
      2,
      new AbortController().signal,
    )).rejects.toThrow("UTF-8");
  });

  it("rejects oversized writes and observes cancellation before touching disk", async () => {
    const root = await temporaryRoot("limits");
    const workspace = new NodeAgentWorkspace(root);
    const controller = new AbortController();
    controller.abort();

    await expect(workspace.writeText("cancelled.md", "content", controller.signal)).rejects.toThrow();
    await expect(workspace.writeText(
      "oversized.md",
      "界".repeat(90_000),
      new AbortController().signal,
    )).rejects.toThrow("byte limit");
    expect(await readdir(root)).toEqual([]);
  });

  it("creates, moves, and removes files or directory trees below its root", async () => {
    const root = await temporaryRoot("mutations");
    const workspace = new NodeAgentWorkspace(root);
    const signal = new AbortController().signal;

    await expect(workspace.createDirectory("drafts/scenes", signal)).resolves.toEqual({
      created: true,
      path: "drafts/scenes",
    });
    await workspace.writeText("drafts/scenes/one.md", "Scene one", signal);
    await expect(workspace.move(
      "drafts/scenes/one.md",
      "archive/one.md",
      signal,
    )).resolves.toEqual({
      from: "drafts/scenes/one.md",
      moved: true,
      to: "archive/one.md",
    });
    expect(await readFile(join(root, "archive/one.md"), "utf8")).toBe("Scene one");
    await expect(workspace.remove("archive/one.md", false, signal)).resolves.toEqual({
      removed: true,
    });
    await expect(workspace.remove("drafts", true, signal)).resolves.toEqual({
      removed: true,
    });
    expect(await readdir(root)).toEqual(["archive"]);
  });

  it("rejects mutation traversal, symlink trees, and non-recursive non-empty deletion", async () => {
    const root = await temporaryRoot("mutation-safety");
    const outside = await temporaryRoot("mutation-outside");
    await mkdir(join(root, "drafts"));
    await writeFile(join(root, "drafts/script.md"), "script", "utf8");
    await symlink(outside, join(root, "drafts/escape"));
    const workspace = new NodeAgentWorkspace(root);
    const signal = new AbortController().signal;

    await expect(workspace.remove("../outside", true, signal)).rejects.toThrow("path");
    await expect(workspace.remove("drafts", true, signal)).rejects.toThrow("symlink");
    await expect(workspace.move("drafts", "archive", signal)).rejects.toThrow("symlink");
    await expect(workspace.remove("drafts", false, signal)).rejects.toThrow();
    expect(await readFile(join(root, "drafts/script.md"), "utf8")).toBe("script");
  });
});
