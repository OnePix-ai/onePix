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
  BundleStorageError,
  ContentAddressedBlobStore,
  ImmutableTemplateBundleLoader,
} from "@onepix/resources/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TemplateFileRecord } from "../src/template-bundle/schema.js";
import { minimalBundleManifest } from "./fixtures/minimal-bundle.js";

const fsAudit = vi.hoisted(() => ({
  abortAfterReadPath: undefined as string | undefined,
  abortController: undefined as AbortController | undefined,
  afterRead: undefined as ((path: string) => Promise<void>) | undefined,
  afterReadPath: undefined as string | undefined,
  beforeOpen: undefined as ((path: string) => Promise<void>) | undefined,
  beforeOpenPath: undefined as string | undefined,
  closeAttempts: [] as string[],
  closeFailures: new Map<string, number>(),
  forceCloses: new Map<string, () => Promise<void>>(),
  operations: [] as Array<{ flags?: number; kind: "close" | "open"; path: string }>,
  persistentCloseFailures: new Set<string>(),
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
      const forceClose = async () => {
        await originalClose();
        fsAudit.operations.push({ kind: "close", path });
        fsAudit.forceCloses.delete(path);
      };
      fsAudit.forceCloses.set(path, forceClose);
      Object.defineProperties(handle, {
        close: {
          configurable: true,
          value: async () => {
            fsAudit.closeAttempts.push(path);
            const failuresRemaining = fsAudit.closeFailures.get(path) ?? 0;
            if (failuresRemaining > 0) {
              fsAudit.closeFailures.set(path, failuresRemaining - 1);
              throw new Error("Injected first close failure");
            }
            if (fsAudit.persistentCloseFailures.has(path)) {
              throw new Error("Injected persistent close failure");
            }
            await forceClose();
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

function minimalIsoBmff(majorBrand: string): Uint8Array {
  return Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x14]),
    Buffer.from("ftyp"),
    Buffer.from(majorBrand),
    Buffer.alloc(4),
    Buffer.from(majorBrand),
  ]);
}

async function writeMediaBundle(
  root: string,
  path: string,
  mediaType: TemplateFileRecord["mediaType"],
  mediaBytes: Uint8Array,
): Promise<string> {
  const contents = new Map<string, Uint8Array>([
    ["index.html", Buffer.from("<!doctype html><main></main>")],
    [path, mediaBytes],
  ]);
  const files: TemplateFileRecord[] = [...contents].map(([logicalPath, bytes]) => ({
    license: "Apache-2.0",
    mediaType: logicalPath === "index.html" ? "text/html" : mediaType,
    path: logicalPath as TemplateFileRecord["path"],
    sha256: sha256(bytes),
    size: bytes.byteLength,
  }));
  const base = minimalBundleManifest({ assets: [], files, fonts: [] });
  const candidate = { ...base, digest: undefined };
  const digest = await computeTemplateBundleDigest(candidate);
  const manifest = { ...candidate, digest };
  for (const record of files) {
    await put(blobPath(root, record.sha256), contents.get(record.path)!);
  }
  await put(
    join(root, "templates", "builtin", BUNDLE_ID, VERSION, digest, "manifest.json"),
    `${JSON.stringify(manifest)}\n`,
  );
  return digest;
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
    fsAudit.closeAttempts.length = 0;
    fsAudit.closeFailures.clear();
    fsAudit.operations.length = 0;
    fsAudit.persistentCloseFailures.clear();
    fsAudit.readCalls = 0;
    fsAudit.readFileCalls = 0;
  });

  afterEach(async () => {
    fsAudit.persistentCloseFailures.clear();
    await Promise.allSettled([...fsAudit.forceCloses.values()].map((close) => close()));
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

  it("exposes immutable file readers without a writable byte view", async () => {
    const fixture = await writeBundle(root);
    const bundle = await new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, fixture.digest);
    const file = bundle.files.find(({ path }) => path === "assets/cover.png")!;

    expect("bytes" in file).toBe(false);
    expect("buffer" in file).toBe(false);
    const firstRead = file.readBytes();
    firstRead.fill(0);
    const secondRead = file.readBytes();

    expect([...secondRead]).toEqual([...(fixture.contents.get("assets/cover.png") ?? [])]);
    expect(sha256(secondRead)).toBe(file.sha256);
    expect(bundle.manifest.files.find(({ path }) => path === file.path)?.sha256).toBe(file.sha256);
    expect(firstRead).not.toBe(secondRead);
    expect(Object.isFrozen(file)).toBe(true);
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
    fsAudit.closeFailures.set(firstBlob, 1);

    await expect(
      new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, fixture.digest, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fsAudit.closeAttempts.filter((path) => path === firstBlob)).toHaveLength(2);
    expectAllOpenedHandlesClosed();
  });

  it("retries a transient close failure without double-closing successful handles", async () => {
    const bytes = Buffer.from("verified blob");
    const digest = sha256(bytes);
    const path = blobPath(root, digest);
    await put(path, bytes);
    const verified = await new ContentAddressedBlobStore(root).openVerified(digest, bytes.byteLength);
    fsAudit.closeFailures.set(path, 1);

    await verified.close();

    expect(fsAudit.closeAttempts.filter((attemptPath) => attemptPath === path)).toHaveLength(2);
    for (const openedPath of new Set(fsAudit.operations.filter(({ kind }) => kind === "open").map(({ path }) => path))) {
      if (openedPath !== path) {
        expect(fsAudit.closeAttempts.filter((attemptPath) => attemptPath === openedPath)).toHaveLength(1);
      }
    }
    expectAllOpenedHandlesClosed();
  });

  it("keeps persistent close failures retryable and surfaces stable storage errors", async () => {
    const bytes = Buffer.from("verified blob");
    const digest = sha256(bytes);
    const path = blobPath(root, digest);
    await put(path, bytes);
    const verified = await new ContentAddressedBlobStore(root).openVerified(digest, bytes.byteLength);
    fsAudit.persistentCloseFailures.add(path);

    await expect(verified.close()).rejects.toBeInstanceOf(BundleStorageError);
    await expect(verified.close()).rejects.toBeInstanceOf(BundleStorageError);
    expect(fsAudit.closeAttempts.filter((attemptPath) => attemptPath === path)).toHaveLength(4);

    fsAudit.persistentCloseFailures.delete(path);
    await verified.close();
    expectAllOpenedHandlesClosed();
  });

  it("replaces AbortError with BundleStorageError when bounded cleanup cannot close", async () => {
    const fixture = await writeBundle(root);
    const controller = new AbortController();
    const firstBlob = blobPath(root, fixture.files[0]!.sha256);
    fsAudit.abortController = controller;
    fsAudit.abortAfterReadPath = firstBlob;
    fsAudit.persistentCloseFailures.add(firstBlob);

    await expect(
      new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, fixture.digest, controller.signal),
    ).rejects.toBeInstanceOf(BundleStorageError);
    expect(fsAudit.closeAttempts.filter((path) => path === firstBlob)).toHaveLength(2);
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

  it.each([
    ["AVIF", "media/sample.avif", "image/avif", minimalIsoBmff("avif")],
    ["MP4", "media/sample.mp4", "video/mp4", minimalIsoBmff("isom")],
    ["WebM", "media/sample.webm", "video/webm", Buffer.from([0x1a, 0x45, 0xdf, 0xa3])],
    ["MP3 ID3", "media/sample.mp3", "audio/mpeg", Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0, 0, 0, 0])],
    ["Ogg", "media/sample.ogg", "audio/ogg", Buffer.from([0x4f, 0x67, 0x67, 0x53, 0x00])],
    ["WAV", "media/sample.wav", "audio/wav", Buffer.from([0x52, 0x49, 0x46, 0x46, 0x04, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])],
  ] as const)("accepts a bounded minimal %s signature", async (_label, path, mediaType, bytes) => {
    const digest = await writeMediaBundle(root, path, mediaType, bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).resolves.toBeDefined();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["AVIF", "media/sample.avif", "image/avif"],
    ["MP4", "media/sample.mp4", "video/mp4"],
    ["WebM", "media/sample.webm", "video/webm"],
    ["MP3", "media/sample.mp3", "audio/mpeg"],
    ["Ogg", "media/sample.ogg", "audio/ogg"],
    ["WAV", "media/sample.wav", "audio/wav"],
  ] as const)("rejects arbitrary bytes mislabeled as %s", async (label, path, mediaType) => {
    const digest = await writeMediaBundle(root, path, mediaType, Buffer.from(`not a ${label} file`));

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });
});
