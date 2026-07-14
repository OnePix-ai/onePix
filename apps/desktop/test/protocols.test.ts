import {
  mkdir,
  mkdtemp,
  open as openFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  canonicalizeProtocolRoot,
  registerProtocolHandlers,
  type CanonicalRoot,
  type ProtocolHandler,
} from "../src/main/protocols.js";

class FakeProtocol {
  readonly handlers = new Map<string, ProtocolHandler>();
  readonly unhandled: string[] = [];
  failAt: string | undefined;
  readonly unhandleFailures = new Map<string, number>();

  handle(scheme: string, handler: ProtocolHandler): void {
    if (scheme === this.failAt) {
      throw new Error("handler registration failed");
    }
    if (this.handlers.has(scheme)) {
      throw new Error("duplicate handler");
    }
    this.handlers.set(scheme, handler);
  }

  unhandle(scheme: string): void {
    this.unhandled.push(scheme);
    const failures = this.unhandleFailures.get(scheme) ?? 0;
    if (failures > 0) {
      this.unhandleFailures.set(scheme, failures - 1);
      throw new Error("handler cleanup failed");
    }
    this.handlers.delete(scheme);
  }
}

describe("registerProtocolHandlers", () => {
  let temporaryRoot = "";
  let rendererRoot: CanonicalRoot;
  let mediaRoot: CanonicalRoot;
  let resourceRoot: CanonicalRoot;
  let protocol: FakeProtocol;

  beforeEach(async () => {
    temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-protocols-"));
    const renderer = join(temporaryRoot, "renderer");
    const media = join(temporaryRoot, "media");
    const resources = join(temporaryRoot, "resources");
    await mkdir(join(renderer, "assets"), { recursive: true });
    await mkdir(media);
    await mkdir(resources);
    await writeFile(join(renderer, "index.html"), "<!doctype html>");
    await writeFile(join(renderer, "assets", "bundle.js"), "export {}");
    await writeFile(join(renderer, "package.json"), "{}");
    await writeFile(join(media, "clip.mp4"), "0123456789");
    await writeFile(join(resources, "poster.png"), "resource");
    rendererRoot = await canonicalizeProtocolRoot(renderer);
    mediaRoot = await canonicalizeProtocolRoot(media);
    resourceRoot = await canonicalizeProtocolRoot(resources);
    protocol = new FakeProtocol();
  });

  afterEach(async () => {
    await rm(temporaryRoot, { force: true, recursive: true });
  });

  function install(
    overrides: Partial<Parameters<typeof registerProtocolHandlers>[0]> = {},
  ) {
    return registerProtocolHandlers({
      protocol,
      roots: {
        mediaRoots: new Map([["media-root", mediaRoot]]),
        rendererRoot,
        resourceRoots: new Map([["resource-root", resourceRoot]]),
      },
      ...overrides,
    });
  }

  async function request(
    scheme: string,
    url: string,
    init: { headers?: Headers; method?: string } = {},
  ): Promise<Response> {
    const handler = protocol.handlers.get(scheme);
    if (handler === undefined) {
      throw new Error(`Missing protocol handler: ${scheme}`);
    }
    return handler({ ...init, url } as Parameters<ProtocolHandler>[0]);
  }

  it("serves only canonical bundled application files", async () => {
    install();

    const index = await request("onepix", "onepix://app/index.html");
    const bundle = await request("onepix", "onepix://app/assets/bundle.js");
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toBe("text/html; charset=utf-8");
    await expect(index.text()).resolves.toBe("<!doctype html>");
    expect(bundle.status).toBe(200);
    expect(bundle.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    await expect(bundle.text()).resolves.toBe("export {}");
    await expect(request("onepix", "onepix://app/package.json")).resolves.toMatchObject({
      status: 404,
    });
  });

  it.each([
    "onepix://other/index.html",
    "onepix://app:123/index.html",
    "onepix://user:password@app/index.html",
    "onepix://app/index.html?debug=1",
    "onepix://app/index.html?",
    "onepix://app//index.html",
    "onepix://app/./index.html",
    "onepix://app/../index.html",
    "onepix://app/%2e%2e/index.html",
    "onepix://app/assets%2fbundle.js",
    "onepix://app/assets/%5cbundle.js",
    "onepix://app/assets/%00.js",
    "onepix://app/assets/%GG.js",
    "onepix://app/assets\\bundle.js",
  ])("rejects malformed or ambiguous application URL %s", async (url) => {
    install();

    await expect(request("onepix", url)).resolves.toMatchObject({ status: 400 });
  });

  it("rejects missing files, directories, and symlink escapes without path disclosure", async () => {
    const outside = join(temporaryRoot, "outside.js");
    await writeFile(outside, "outside");
    await symlink(outside, join(rendererRoot, "assets", "escape.js"));
    install();

    const missing = await request("onepix", "onepix://app/assets/missing.js");
    const directory = await request("onepix", "onepix://app/assets");
    const escape = await request("onepix", "onepix://app/assets/escape.js");

    expect(missing.status).toBe(404);
    expect(directory.status).toBe(404);
    expect(escape.status).toBe(403);
    expect(await missing.text()).not.toContain(rendererRoot);
    expect(await escape.text()).not.toContain(await realpath(outside));
  });

  it("does not serve an outside file swapped in after canonical validation", async () => {
    const target = join(rendererRoot, "assets", "race.js");
    const original = join(rendererRoot, "assets", "race-original.js");
    const outside = join(temporaryRoot, "outside-race.js");
    await writeFile(target, "inside-bytes");
    await writeFile(outside, "outside-secret-bytes");
    let swapped = false;

    install({
      filesystem: {
        open: (path: string, flags: number) => openFile(path, flags),
        realpath: async (path: string) => {
          const resolved = await realpath(path);
          if (path === target && !swapped) {
            swapped = true;
            await rename(target, original);
            await symlink(outside, target);
          }
          return resolved;
        },
        stat,
      },
    });

    const response = await request("onepix", "onepix://app/assets/race.js");
    expect([403, 404]).toContain(response.status);
    expect(await response.text()).not.toContain("outside-secret-bytes");
  });

  it("streams single media ranges from the opened file", async () => {
    install();

    const response = await request(
      "onepix-media",
      "onepix-media://media-root/clip.mp4",
      { headers: new Headers({ range: "bytes=2-5" }) },
    );

    expect(response.status).toBe(206);
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(response.headers.get("content-length")).toBe("4");
    expect(await response.text()).toBe("2345");
  });

  it("closes the opened handle after completion, cancellation, and read failure", async () => {
    const largePath = join(mediaRoot, "large.mp4");
    await writeFile(largePath, new Uint8Array(200_000).fill(65));
    let closes = 0;
    let failReads = false;
    const filesystem = {
      open: async (path: string, flags: number) => {
        const handle = await openFile(path, flags);
        return {
          close: async () => {
            closes += 1;
            await handle.close();
          },
          read: async (
            buffer: Uint8Array,
            offset: number,
            length: number,
            position: number,
          ) => {
            if (failReads) {
              throw new Error("read failed");
            }
            const result = await handle.read(buffer, offset, length, position);
            return { bytesRead: result.bytesRead };
          },
          stat: () => handle.stat(),
        };
      },
      realpath,
      stat,
    };
    install({
      filesystem,
    });

    const complete = await request(
      "onepix-media",
      "onepix-media://media-root/clip.mp4",
    );
    await expect(complete.text()).resolves.toBe("0123456789");
    expect(closes).toBe(1);

    const cancelled = await request(
      "onepix-media",
      "onepix-media://media-root/large.mp4",
    );
    const reader = cancelled.body?.getReader();
    await reader?.read();
    await reader?.cancel();
    expect(closes).toBe(2);

    failReads = true;
    const failed = await request(
      "onepix-media",
      "onepix-media://media-root/clip.mp4",
    );
    await expect(failed.text()).rejects.toThrow();
    expect(closes).toBe(3);
  });

  it("rejects an opened object that is not a regular file and closes it", async () => {
    let closes = 0;
    install({
      filesystem: {
        open: async () => ({
          close: async () => {
            closes += 1;
          },
          read: async () => ({ bytesRead: 0 }),
          stat: async () => ({
            dev: 1,
            ino: 1,
            isDirectory: () => true,
            isFile: () => false,
            size: 0,
          }),
        }),
        realpath: async (path: string) => path,
        stat: async () => ({
          dev: 1,
          ino: 1,
          isDirectory: () => false,
          isFile: () => true,
          size: 10,
        }),
      },
    });

    await expect(
      request("onepix-media", "onepix-media://media-root/clip.mp4"),
    ).resolves.toMatchObject({ status: 404 });
    expect(closes).toBe(1);
  });

  it("keeps media and resource capabilities isolated by strict root ID", async () => {
    install();

    await expect(
      request("onepix-media", "onepix-media://media-root/clip.mp4"),
    ).resolves.toMatchObject({ status: 200 });
    await expect(
      request("onepix-resource", "onepix-resource://resource-root/poster.png"),
    ).resolves.toMatchObject({ status: 200 });
    await expect(
      request("onepix-resource", "onepix-resource://media-root/clip.mp4"),
    ).resolves.toMatchObject({ status: 404 });
    await expect(
      request("onepix-media", "onepix-media://media-root/clip.mp4?raw=1"),
    ).resolves.toMatchObject({ status: 400 });
  });

  it("rolls back installed schemes and disposes each handler idempotently", () => {
    protocol.failAt = "onepix-media";
    expect(() => install()).toThrow("Protocol handler registration failed");
    expect(protocol.handlers).toEqual(new Map());
    expect(protocol.unhandled).toEqual(["onepix"]);

    protocol.failAt = undefined;
    const registration = install();
    registration.dispose();
    registration.dispose();
    expect(protocol.handlers).toEqual(new Map());
    expect(protocol.unhandled.slice(-3)).toEqual([
      "onepix-resource",
      "onepix-media",
      "onepix",
    ]);
  });

  it("retains failed rollback ownership and blocks registration until cleanup succeeds", () => {
    protocol.failAt = "onepix-media";
    protocol.unhandleFailures.set("onepix", 2);

    expect(() => install()).toThrow("Protocol handler registration failed");
    expect(protocol.handlers.has("onepix")).toBe(true);

    protocol.failAt = undefined;
    expect(() => install()).toThrow("Protocol cleanup pending");
    expect(protocol.handlers.has("onepix")).toBe(true);

    protocol.unhandleFailures.set("onepix", 0);
    const registration = install();
    expect(protocol.handlers.size).toBe(3);
    registration.dispose();
  });
});
