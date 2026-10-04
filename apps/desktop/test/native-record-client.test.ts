import { mkdtemp, mkdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { NativeAgentRecordLeasePort } from "../src/native-fs-guard/record-client.js";

it("joins the same original helper close for repeated record lease close calls", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const closing = Promise.withResolvers<{ code: number; signal: null }>();
  const acquired = "1-2-" + "a".repeat(32);
  input.on("data", bytes => {
    if (JSON.parse(String(bytes)).type === "acquire") {
      output.write(JSON.stringify({ schema_version: 1, type: "acquired", identity: acquired }) + "\n");
    }
  });
  const exited = Promise.withResolvers<{ code: number; signal: null }>();
  const port = new NativeAgentRecordLeasePort({
    resolveForClient: async () => ({}),
    launchForClient: async () => ({ input, output, stderr: new PassThrough(), kill: () => true,
      waitForExit: () => exited.promise, waitForClose: () => closing.promise }),
  });
  const root = await realpath(await mkdtemp(join(tmpdir(), "record-close-")));
  const path = join(root, "creation-journals-v1");
  await mkdir(path);
  const metadata = await stat(path);
  try {
    const guard = await port.acquire({ root, namespace: "creation-journals-v1",
      directory: { dev: metadata.dev, ino: metadata.ino, realPath: path } });
    let settled = false;
    const first = guard.close(), second = guard.close();
    expect(second).toBe(first);
    void first.then(() => { settled = true; });
    exited.resolve({ code: 0, signal: null });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(settled).toBe(false);
    closing.resolve({ code: 0, signal: null });
    await Promise.all([first, second]);
    expect(settled).toBe(true);
  } finally {
    closing.resolve({ code: 0, signal: null });
    await rm(root, { recursive: true, force: true });
  }
});

it("settles a native spawn failure without an unhandled exit rejection or a commit", async () => {
  const input = new PassThrough();
  const frames: string[] = [];
  input.on("data", bytes => frames.push(String(bytes)));
  const kill = vi.fn(() => true);
  const port = new NativeAgentRecordLeasePort({
    resolveForClient: async () => ({}),
    launchForClient: async () => ({ input, output: new PassThrough(), stderr: new PassThrough(), kill,
      waitForExit: () => Promise.reject(Error("spawn failed")),
      waitForClose: async () => ({ code: -1, signal: null }) }),
  });
  const root = await realpath(await mkdtemp(join(tmpdir(), "record-start-failure-")));
  const path = join(root, "creation-journals-v1");
  await mkdir(path);
  const metadata = await stat(path);
  try {
    await expect(port.acquire({ root, namespace: "creation-journals-v1",
      directory: { dev: metadata.dev, ino: metadata.ino, realPath: path } })).rejects.toThrow("record_helper_start_failed");
  } finally { await rm(root, { recursive: true, force: true }); }
  expect(frames.join("")).not.toContain('"type":"commit"');
  expect(kill).toHaveBeenCalled();
});
