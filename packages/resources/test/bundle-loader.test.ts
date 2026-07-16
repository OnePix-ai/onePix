import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { computeTemplateBundleDigest } from "@onepix/resources";
import {
  ContentAddressedBlobStore,
  ImmutableTemplateBundleLoader,
} from "@onepix/resources/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { minimalBundleManifest } from "./fixtures/minimal-bundle.js";

const fsAudit = vi.hoisted(() => ({
  abortAfterReadPath: undefined as string | undefined,
  abortController: undefined as AbortController | undefined,
  afterRead: undefined as ((path: string) => Promise<void>) | undefined,
  afterReadPath: undefined as string | undefined,
  beforeOpen: undefined as ((path: string) => Promise<void>) | undefined,
  beforeOpenPath: undefined as string | undefined,
  operations: [] as Array<{ flags?: number; kind: "close" | "open"; path: string }>,
  readCalls: 0,
  readFileCalls: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      if (fsAudit.beforeOpen !== undefined && fsAudit.beforeOpenPath === path) {
        const callback = fsAudit.beforeOpen;
        fsAudit.beforeOpen = undefined;
        fsAudit.beforeOpenPath = undefined;
        await callback(path);
      }
      const handle = await actual.open(...args);
      fsAudit.operations.push({ flags: Number(args[1]), kind: "open", path });
      const originalClose = handle.close.bind(handle);
      const originalRead = handle.read.bind(handle);
      const originalReadFile = handle.readFile.bind(handle);
      Object.defineProperties(handle, {
        close: {
          configurable: true,
          value: async () => {
            try {
              await originalClose();
            } finally {
              fsAudit.operations.push({ kind: "close", path });
            }
          },
        },
        read: {
          configurable: true,
          value: async (
            buffer: Uint8Array,
            offset: number,
            length: number,
            position: number,
          ) => {
            fsAudit.readCalls += 1;
            const result = await originalRead(buffer, offset, length, position);
            if (fsAudit.afterRead !== undefined && fsAudit.afterReadPath === path) {
              const callback = fsAudit.afterRead;
              fsAudit.afterRead = undefined;
              fsAudit.afterReadPath = undefined;
              await callback(path);
            }
            if (fsAudit.abortAfterReadPath === path) {
              fsAudit.abortAfterReadPath = undefined;
              fsAudit.abortController?.abort();
            }
            return result;
          },
        },
        readFile: {
          configurable: true,
          value: async (...args: Parameters<typeof handle.readFile>) => {
            fsAudit.readFileCalls += 1;
            return originalReadFile(...args);
          },
        },
      });
      return handle;
    },
  };
});

const BUNDLE_ID = "onepix.1080x1920.image-default";
const VERSION = "1.0.0";

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function blobPath(root: string, digest: string): string {
  return join(root, "templates", "blobs", "sha256", digest.slice(0, 2), digest);
}

async function put(path: string, bytes: Uint8Array | string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
}

async function writeBundle(root: string, overrides: Record<string, unknown> = {}) {
  const contents = new Map<string, Uint8Array>([
    [
      "index.html",
      Buffer.from(
        "<!doctype html><link rel='stylesheet' href='styles/base.css'><main data-onepix-field='title'><img src='assets/cover.png'></main>",
      ),
    ],
    ["styles/base.css", Buffer.from("@font-face{font-family:Local;src:url(../fonts/local.woff2)}")],
    ["assets/cover.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    ["fonts/local.woff2", Buffer.from("wOF2fixture")],
    ["unused.webp", Buffer.from("RIFFxxxxWEBP")],
  ]);
  const mediaTypes = new Map<string, "font/woff2" | "image/png" | "image/webp" | "text/css" | "text/html">([
    ["index.html", "text/html"],
    ["styles/base.css", "text/css"],
    ["assets/cover.png", "image/png"],
    ["fonts/local.woff2", "font/woff2"],
    ["unused.webp", "image/webp"],
  ] as const);
  const files = [...contents].map(([path, bytes]) => ({
    license: "Apache-2.0",
    mediaType: mediaTypes.get(path)!,
    path,
    sha256: sha256(bytes),
    size: bytes.byteLength,
  }));
  const base = minimalBundleManifest({
    assets: [{ path: "assets/cover.png", role: "decoration" }],
    files,
    fonts: [{ family: "Local", path: "fonts/local.woff2", style: "normal", weight: 400 }],
  });
  const candidate = { ...base, ...overrides, digest: undefined };
  const digest = await computeTemplateBundleDigest(candidate);
  const manifest = { ...candidate, digest };

  for (const record of files) {
    await put(blobPath(root, record.sha256), contents.get(record.path)!);
  }
  const manifestPath = join(
    root,
    "templates",
    "builtin",
    BUNDLE_ID,
    VERSION,
    digest,
    "manifest.json",
  );
  await put(manifestPath, `${JSON.stringify(manifest)}\n`);
  return { contents, digest, files, manifest, manifestPath };
}

function expectAllOpenedHandlesClosed(): void {
  const opens = fsAudit.operations.filter(({ kind }) => kind === "open").length;
  const closes = fsAudit.operations.filter(({ kind }) => kind === "close").length;
  expect(closes).toBe(opens);
}

describe("immutable template bundle loading", () => {
  let root = "";

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "onepix-bundles-")));
    fsAudit.abortAfterReadPath = undefined;
    fsAudit.abortController = undefined;
    fsAudit.afterRead = undefined;
    fsAudit.afterReadPath = undefined;
    fsAudit.beforeOpen = undefined;
    fsAudit.beforeOpenPath = undefined;
    fsAudit.operations.length = 0;
    fsAudit.readCalls = 0;
    fsAudit.readFileCalls = 0;
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  it("opens the exact content-addressed path with bounded reads and explicit close", async () => {
    const bytes = Buffer.from("verified blob");
    const digest = sha256(bytes);
    const path = blobPath(root, digest);
    await put(path, bytes);
    const store = new ContentAddressedBlobStore(root);

    const verified = await store.openVerified(digest, bytes.byteLength);

    expect(Buffer.from(verified.bytes).toString()).toBe("verified blob");
    expect(fsAudit.operations.some((operation) => operation.kind === "open" && operation.path === path)).toBe(true);
    expect(fsAudit.readCalls).toBeGreaterThan(0);
    expect(fsAudit.readFileCalls).toBe(0);
    await verified.close();
    expectAllOpenedHandlesClosed();
  });

  it.each(["uppercase", "short", "traversal"])("validates the %s digest before path construction", async (kind) => {
    const invalid = kind === "uppercase" ? "A".repeat(64) : kind === "short" ? "a" : `../${"a".repeat(64)}`;
    const store = new ContentAddressedBlobStore(root);

    await expect(store.openVerified(invalid, 1)).rejects.toThrow();
    expect(fsAudit.operations).toEqual([]);
  });

  it("rejects symlinks and hard links without returning bytes", async () => {
    const outside = join(root, "outside");
    const bytes = Buffer.from("outside secret");
    const digest = sha256(bytes);
    await put(outside, bytes);
    const target = blobPath(root, digest);
    await mkdir(dirname(target), { recursive: true });
    await symlink(outside, target, "file");
    const store = new ContentAddressedBlobStore(root);

    await expect(store.openVerified(digest, bytes.byteLength)).rejects.toThrow();

    await rm(target);
    await link(outside, target);
    await expect(store.openVerified(digest, bytes.byteLength)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it("fails closed when the blob is replaced immediately before open", async () => {
    const bytes = Buffer.from("trusted bytes");
    const digest = sha256(bytes);
    const target = blobPath(root, digest);
    const original = `${target}.original`;
    const outside = join(root, "outside-secret");
    await put(target, bytes);
    await put(outside, "outside secret bytes");
    fsAudit.beforeOpenPath = target;
    fsAudit.beforeOpen = async () => {
      await rename(target, original);
      await symlink(outside, target, "file");
    };

    await expect(new ContentAddressedBlobStore(root).openVerified(digest, bytes.byteLength)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it("fails closed when the blob path is replaced after bytes are read", async () => {
    const bytes = Buffer.from("trusted bytes");
    const digest = sha256(bytes);
    const target = blobPath(root, digest);
    await put(target, bytes);
    fsAudit.afterReadPath = target;
    fsAudit.afterRead = async () => {
      await rename(target, `${target}.original`);
      await writeFile(target, bytes);
    };

    await expect(new ContentAddressedBlobStore(root).openVerified(digest, bytes.byteLength)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it("loads, verifies, and deeply freezes every manifest record without exposing real paths", async () => {
    const fixture = await writeBundle(root);
    const loader = new ImmutableTemplateBundleLoader(root);

    const bundle = await loader.load(BUNDLE_ID, VERSION, fixture.digest);

    expect(bundle.manifest.id).toBe(BUNDLE_ID);
    expect(bundle.files.map(({ path }) => path)).toEqual(fixture.files.map(({ path }) => path));
    expect(bundle.dependencies).toEqual([
      "styles/base.css",
      "assets/cover.png",
      "fonts/local.woff2",
    ]);
    expect(Object.isFrozen(bundle)).toBe(true);
    expect(Object.isFrozen(bundle.files)).toBe(true);
    expect(Object.isFrozen(bundle.files[0])).toBe(true);
    expect(JSON.stringify(bundle)).not.toContain(root);
    expect(fsAudit.readFileCalls).toBe(0);
    expectAllOpenedHandlesClosed();
  });

  it("requires exact manifest identity and canonical digest before opening blobs", async () => {
    const fixture = await writeBundle(root);
    const wrongIdentity = { ...fixture.manifest, id: "onepix.1080x1920.image-other" };
    await writeFile(fixture.manifestPath, JSON.stringify(wrongIdentity));

    await expect(
      new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, fixture.digest),
    ).rejects.toThrow();
    expect(fsAudit.operations.some(({ path }) => path.includes(join("blobs", "sha256")))).toBe(false);
    expectAllOpenedHandlesClosed();
  });

  it("closes every handle when blob verification fails", async () => {
    const fixture = await writeBundle(root);
    const record = fixture.files[1]!;
    await writeFile(blobPath(root, record.sha256), "same-size-bad-content".slice(0, record.size));

    await expect(
      new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, fixture.digest),
    ).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it("closes every handle when cancellation arrives during a bounded blob read", async () => {
    const fixture = await writeBundle(root);
    const controller = new AbortController();
    const firstBlob = blobPath(root, fixture.files[0]!.sha256);
    fsAudit.abortController = controller;
    fsAudit.abortAfterReadPath = firstBlob;

    await expect(
      new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, fixture.digest, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expectAllOpenedHandlesClosed();
  });

  it("rejects unsafe lookup identifiers before filesystem access", async () => {
    const loader = new ImmutableTemplateBundleLoader(root);
    await expect(loader.load("../bundle", VERSION, "a".repeat(64))).rejects.toThrow();
    await expect(loader.load(BUNDLE_ID, "../1.0.0", "a".repeat(64))).rejects.toThrow();
    await expect(loader.load(BUNDLE_ID, VERSION, "A".repeat(64))).rejects.toThrow();
    expect(fsAudit.operations).toEqual([]);
  });

  it("uses no-follow opens where the platform supports them", async () => {
    const bytes = Buffer.from("verified blob");
    const digest = sha256(bytes);
    await put(blobPath(root, digest), bytes);
    await new ContentAddressedBlobStore(root).openVerified(digest, bytes.byteLength).then((value) => value.close());

    if (process.platform !== "win32" && typeof constants.O_NOFOLLOW === "number") {
      const targetOpen = fsAudit.operations.find(({ kind, path }) => kind === "open" && path === blobPath(root, digest));
      expect(targetOpen).toBeDefined();
      expect(targetOpen!.flags! & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
    }
    expectAllOpenedHandlesClosed();
  });
});
