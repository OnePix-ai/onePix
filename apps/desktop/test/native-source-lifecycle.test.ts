import { mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { NativeSourceClient } from "../../../packages/node-engine/src/internal/native-fs-guard/source-client.js";
import { testRecordLeaseResolver } from "../../../tests/support/configure-record-lease.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function directory() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-source-lifecycle-")));
  roots.push(root);
  return root;
}

it("drains an unresolved source acquisition without launching after disposal", async () => {
  const root = await directory();
  let resolved!: () => void;
  let entered!: () => void;
  const resolving = new Promise<void>(done => { entered = done; });
  const blocked = new Promise<void>(done => { resolved = done; });
  const launch = vi.fn(testRecordLeaseResolver.launchForClient.bind(testRecordLeaseResolver));
  const client = new NativeSourceClient({
    resolveForClient: async () => { entered(); await blocked; return {}; },
    launchForClient: launch,
  });
  const acquisition = client.root(root).then(() => undefined, error => error as Error);
  await resolving;
  try {
    const closing = client.dispose();
    let finished = false;
    void closing.then(() => { finished = true; });
    await Promise.resolve();
    expect(finished).toBe(false);
    resolved();
    await closing;
    expect((await acquisition)?.message).toMatch(/source_(?:closed|cancelled)/u);
    expect(launch).not.toHaveBeenCalled();
  } finally { resolved(); await acquisition.catch(() => undefined); }
});

it("joins an open source reader while preserving its caller-owned file handle", async () => {
  const root = await directory();
  const path = join(root, "source.txt");
  await writeFile(path, "Original user source");
  const closes: Array<ReturnType<typeof vi.fn>> = [];
  const client = new NativeSourceClient({
    resolveForClient: testRecordLeaseResolver.resolveForClient.bind(testRecordLeaseResolver),
    launchForClient: async (...args) => {
      const child = await testRecordLeaseResolver.launchForClient(...args);
      const close = vi.fn(() => child.waitForClose());
      closes.push(close);
      return { ...child, waitForClose: close };
    },
  });
  const identity = await client.root(root);
  const original = await open(path, "r");
  let reader: Awaited<ReturnType<NativeSourceClient["openFile"]>> | undefined;
  try {
    reader = await client.openFile({ root, rootIdentity: identity, relativePath: "source.txt", original, maxBytes: 1024 });
    const childClose = closes.at(-1)!;
    expect(childClose).not.toHaveBeenCalled();
    await client.dispose();
    expect(childClose).toHaveBeenCalledTimes(1);
    await expect(reader.verify()).rejects.toThrow();
    expect((await original.stat()).isFile()).toBe(true);
    await reader.close();
    await client.dispose();
    expect(childClose).toHaveBeenCalledTimes(1);
  } finally { await reader?.close(); await original.close(); }
});

it("rejects later acquisitions without resolving or launching a helper", async () => {
  const root = await directory();
  const resolve = vi.fn(testRecordLeaseResolver.resolveForClient.bind(testRecordLeaseResolver));
  const launch = vi.fn(testRecordLeaseResolver.launchForClient.bind(testRecordLeaseResolver));
  const client = new NativeSourceClient({ resolveForClient: resolve, launchForClient: launch });
  await client.dispose();
  await expect(client.root(root)).rejects.toThrow(/source_(?:closed|cancelled)/u);
  expect(resolve).not.toHaveBeenCalled();
  expect(launch).not.toHaveBeenCalled();
});
