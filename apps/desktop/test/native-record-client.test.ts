import { mkdtemp, mkdir, realpath, rm, stat, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { NativeAgentRecordLeasePort } from "../src/native-fs-guard/record-client.js";

it.each(["acquire", "prepare", "commit"] as const)("attributes a native storage refusal to %s without retrying or hiding its code", async failingOperation => {
  const input = new PassThrough(), output = new PassThrough();
  const acquired = `nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"a".repeat(32)}`;
  const frames: string[] = [];
  input.on("data", bytes => {
    const operation = (JSON.parse(String(bytes)) as { type: string }).type;
    frames.push(operation);
    output.write(JSON.stringify(operation === failingOperation
      ? { schema_version: 2, type: "error", code: "record_storage_failed" }
      : { schema_version: 2, type: operation === "acquire" ? "acquired" : "prepared", identity: acquired }) + "\n");
  });
  const launch = vi.fn(async () => ({ input, output, stderr: new PassThrough(), kill: () => true,
    waitForExit: () => new Promise<{ code: number; signal: null }>(() => undefined),
    waitForClose: async () => ({ code: 0, signal: null }) }));
  const port = new NativeAgentRecordLeasePort({ resolveForClient: async () => ({}), launchForClient: launch });
  const root = await realpath(await mkdtemp(join(tmpdir(), "record-failure-phase-")));
  const path = join(root, "creation-journals-v1"); await mkdir(path);
  const metadata = await stat(path), originalHandle = await open(path);
  let guard: Awaited<ReturnType<typeof port.acquire>> | undefined;
  try {
    const operation = async () => {
      guard = await port.acquire({ root, namespace: "creation-journals-v1", originalHandle,
        directory: { dev: metadata.dev, ino: metadata.ino, realPath: path } });
      await guard.write({ name: `r${"a".repeat(58)}.json`, bytes: Buffer.from("{}"), createOnly: true });
    };
    const error = await operation().then(() => undefined, (failure: unknown) => failure);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ message: "record_storage_failed", cause: { operation: failingOperation } });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(frames).toEqual(failingOperation === "acquire" ? ["acquire"] : failingOperation === "prepare" ? ["acquire", "prepare"] : ["acquire", "prepare", "commit"]);
  } finally {
    await guard?.close(); await originalHandle.close(); await rm(root, { recursive: true, force: true });
  }
});

it("joins the same original helper close for repeated record lease close calls", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const closing = Promise.withResolvers<{ code: number; signal: null }>();
  const acquired = `nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"a".repeat(32)}`;
  input.on("data", bytes => {
    if (JSON.parse(String(bytes)).type === "acquire") {
      output.write(JSON.stringify({ schema_version: 2, type: "acquired", identity: acquired }) + "\n");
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
  const originalHandle = await open(path);
  try {
    const guard = await port.acquire({ root, namespace: "creation-journals-v1", originalHandle,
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
    await originalHandle.close();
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
  const originalHandle = await open(path);
  try {
    await expect(port.acquire({ root, namespace: "creation-journals-v1", originalHandle,
      directory: { dev: metadata.dev, ino: metadata.ino, realPath: path } })).rejects.toThrow("record_helper_start_failed");
  } finally { await originalHandle.close();
    await rm(root, { recursive: true, force: true }); }
  expect(frames.join("")).not.toContain('"type":"commit"');
  expect(kill).toHaveBeenCalled();
});
