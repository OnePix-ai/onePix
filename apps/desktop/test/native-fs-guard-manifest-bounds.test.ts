import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH, type NativeFsGuardRuntimeTarget } from
  "../src/native-fs-guard/manifest.js";

const boundedReadControl = vi.hoisted(() => ({
  growAfterFirstStat: false,
  manifestPath: "",
  maximumReadRequest: 0,
  unboundedReadCalled: false,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    async open(path: Parameters<typeof actual.open>[0], flags: Parameters<typeof actual.open>[1]) {
      const handle = await actual.open(path, flags);
      if (String(path) !== boundedReadControl.manifestPath) return handle;
      let statCalls = 0;
      return new Proxy(handle, {
        get(target, property) {
          if (property === "stat") {
            return async (...args: Parameters<typeof target.stat>) => {
              const result = await target.stat(...args);
              if (statCalls++ === 0 && boundedReadControl.growAfterFirstStat) {
                await actual.appendFile(path, Buffer.alloc(2 * 1024 * 1024, 0x20));
              }
              return result;
            };
          }
          if (property === "readFile") {
            return async () => {
              boundedReadControl.unboundedReadCalled = true;
              return target.readFile();
            };
          }
          if (property === "read") {
            return async (
              buffer: Buffer,
              offset: number,
              length: number,
              position: number | null,
            ) => {
              const requestedBytes = length;
              boundedReadControl.maximumReadRequest = Math.max(
                boundedReadControl.maximumReadRequest,
                requestedBytes,
              );
              return target.read(buffer, offset, length, position);
            };
          }
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
});

const roots: string[] = [];

afterEach(async () => {
  boundedReadControl.manifestPath = "";
  boundedReadControl.growAfterFirstStat = false;
  boundedReadControl.maximumReadRequest = 0;
  boundedReadControl.unboundedReadCalled = false;
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

it("rejects same-inode manifest growth without a grow-to-EOF allocation", async () => {
  const { NativeFsGuardResolver } = await import("../src/native-fs-guard/resolver.js");
  const root = await mkdtemp(join(tmpdir(), "onepix-native-bounded-manifest-"));
  roots.push(root);
  const manifestPath = join(root, NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH);
  const helperRelativePath = "native/onepix-fs-guard/onepix-fs-guard";
  const helperPath = join(root, helperRelativePath);
  const helper = Buffer.from("bounded helper");
  const target = hostTarget();
  await mkdir(dirname(manifestPath), { recursive: true });
  await writeFile(helperPath, helper, { mode: 0o500 });
  await writeFile(manifestPath, JSON.stringify({
    schema_version: 1,
    targets: [{
      binary_version: "0.1.0",
      byte_size: helper.byteLength,
      path: helperRelativePath,
      protocol_version: "1.0",
      sha256: createHash("sha256").update(helper).digest("hex"),
      target,
    }],
  }));
  boundedReadControl.manifestPath = join(
    await realpath(root),
    NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH,
  );
  boundedReadControl.growAfterFirstStat = true;

  await expect(new NativeFsGuardResolver({
    platform: process.platform,
    resourcesRoot: root,
    target,
  }).resolveForClient({})).rejects.toThrowError("Native filesystem guard unavailable");
  expect(boundedReadControl.unboundedReadCalled).toBe(false);
  expect(boundedReadControl.maximumReadRequest).toBeLessThanOrEqual(1024 * 1024);
});

function hostTarget(): NativeFsGuardRuntimeTarget {
  const target = `${process.platform}-${process.arch}`;
  if (
    target !== "darwin-x64" && target !== "darwin-arm64" &&
    target !== "win32-x64" && target !== "linux-x64"
  ) throw new Error("unsupported native guard test host");
  return target;
}
