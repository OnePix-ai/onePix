import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  open as openFile,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mediaLimits } from "@onepix/media";

import {
  RenderGrantRegistry,
  createScopedProtocolHandlers,
  privilegedProtocolSchemes,
  registerScopedProtocolHandlers,
  type RenderGrantScope,
  type VerifiedContentPort,
} from "../src/main/protocols/index.js";
import {
  canonicalizeProtocolRoot,
  registerProtocolHandlers,
  type CanonicalRoot,
  type ProtocolHandler,
} from "../src/main/protocols.js";

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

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

  it("routes authorized media authorities through exact handlers without replacing media roots", async () => {
    const previewMediaHandler = vi.fn(async () =>
      new Response("verified-preview", {
        headers: { "Content-Type": "image/png" },
        status: 200,
      }),
    );
    const playbackMediaHandler = vi.fn(async () =>
      new Response("verified-playback", {
        headers: { "Content-Type": "video/mp4" },
        status: 200,
      }),
    );
    const historyMediaHandler = vi.fn(async () =>
      new Response("verified-history", {
        headers: { "Content-Type": "image/png" },
        status: 200,
      }),
    );
    install({ historyMediaHandler, playbackMediaHandler, previewMediaHandler });

    const preview = await request(
      "onepix-media",
      `onepix-media://preview_01j00000000000000000000000/${"a".repeat(64)}.png`,
    );
    const media = await request(
      "onepix-media",
      "onepix-media://media-root/clip.mp4",
    );
    const playback = await request(
      "onepix-media",
      `onepix-media://playback_01j00000000000000000000000/${"b".repeat(64)}.mp4`,
    );
    const history = await request(
      "onepix-media",
      `onepix-media://history_media_01j00000000000000000000000/${"c".repeat(64)}.png`,
    );

    expect(preview.status).toBe(200);
    expect(await preview.text()).toBe("verified-preview");
    expect(previewMediaHandler).toHaveBeenCalledTimes(1);
    expect(playback.status).toBe(200);
    expect(await playback.text()).toBe("verified-playback");
    expect(playbackMediaHandler).toHaveBeenCalledTimes(1);
    expect(history.status).toBe(200);
    expect(await history.text()).toBe("verified-history");
    expect(historyMediaHandler).toHaveBeenCalledTimes(1);
    expect(media.status).toBe(200);
    expect(await media.text()).toBe("0123456789");
  });

  it("allows the desktop canvas to read only authorized successful video responses", async () => {
    install({ projectPreviewHandler: async () => new Response("video", { headers: { "content-type": "video/mp4" } }) });
    const origin = "onepix://app";
    const media = "onepix-media://media-root/clip.mp4";
    const trusted = await request("onepix-media", media, { headers: new Headers({ origin, range: "bytes=2-5" }) });
    expect(trusted.status).toBe(206);
    expect(trusted.headers.get("access-control-allow-origin")).toBe(origin);
    expect(trusted.headers.get("vary")).toContain("Origin");
    expect(await trusted.text()).toBe("2345");
    const project = await request("onepix-project", "onepix-project://authorized/clip.mp4", { headers: new Headers({ origin }) });
    expect(project.headers.get("access-control-allow-origin")).toBe(origin);
    const foreign = await request("onepix-media", media, { headers: new Headers({ origin: "https://example.test" }) });
    expect(foreign.headers.get("access-control-allow-origin")).toBeNull();
    const missing = await request("onepix-media", "onepix-media://media-root/missing.mp4", { headers: new Headers({ origin }) });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("access-control-allow-origin")).toBeNull();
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
    expect(protocol.handlers.size).toBe(6);
    registration.dispose();
  });
});

describe("scoped render protocols", () => {
  const bundleDigest = "a".repeat(64);
  const resourceBytes = new TextEncoder().encode("resource-snapshot");
  const mediaBytes = new TextEncoder().encode("0123456789");
  const resourceDigest = sha256("resource-snapshot");
  const mediaDigest = sha256("0123456789");

  function grantScope(): RenderGrantScope {
    return {
      bundle: {
        digest: bundleDigest,
        id: "onepix.1080x1920.editorial",
        version: "1.0.0",
      },
      media: [
        {
          digest: mediaDigest,
          mediaType: "video/mp4",
          size: mediaBytes.byteLength,
          target: "media-target",
        },
      ],
      purpose: "preview",
      resources: [
        {
          digest: resourceDigest,
          mediaType: "image/png",
          size: resourceBytes.byteLength,
          target: "resource-target",
        },
      ],
      taskId: "task_01j00000000000000000000000",
    };
  }

  function setup(
    overrides: {
      clockNow?: number;
      content?: VerifiedContentPort;
      renderBootstrap?: {
        read(): Promise<{
          readonly bytes: Uint8Array;
          readonly mediaType: string;
        }>;
      };
      renderHost?: {
        read(path: "host.css" | "host.js" | "index.html"): Promise<{
          readonly bytes: Uint8Array;
          readonly mediaType: string;
        }>;
      };
      scope?: RenderGrantScope;
      templateLoader?: {
        load(bundleId: string, version: string, digest: string): Promise<{
          readonly files: readonly {
            readonly mediaType: string;
            readonly path: string;
            readBytes(): Uint8Array;
            readonly sha256: string;
            readonly size: number;
          }[];
          readonly manifest: {
            readonly digest: string;
            readonly id: string;
            readonly version: string;
          };
        }>;
      };
    } = {},
  ) {
    let now = overrides.clockNow ?? 1_000;
    const registry = new RenderGrantRegistry({
      clock: { now: () => now },
      randomBytes: () => new Uint8Array(32).fill(7),
    });
    const expected = overrides.scope ?? grantScope();
    const token = registry.issue(expected, 5_000);
    const grant = registry.consume(token, expected)!;
    let closes = 0;
    const content: VerifiedContentPort =
      overrides.content ??
      {
        async read(target) {
          const bytes =
            target === "resource-target" ? resourceBytes : mediaBytes;
          return {
            bytes,
            close: async () => {
              closes += 1;
            },
            mediaType:
              target === "resource-target" ? "image/png" : "video/mp4",
            sha256:
              target === "resource-target" ? resourceDigest : mediaDigest,
          };
        },
      };
    const handlers = createScopedProtocolHandlers({
      content,
      grant,
      registry,
      renderBootstrap:
        overrides.renderBootstrap ??
        {
          async read() {
            return {
              bytes: new TextEncoder().encode(
                '{"entry":"index.html","schemaVersion":1}',
              ),
              mediaType: "application/json",
            };
          },
        },
      renderHost:
        overrides.renderHost ??
        {
          async read(path) {
            return {
              bytes: new TextEncoder().encode(
                path === "index.html" ? "<!doctype html>" : path,
              ),
              mediaType:
                path === "index.html"
                  ? "text/html; charset=utf-8"
                  : path === "host.css"
                    ? "text/css"
                    : "text/javascript",
            };
          },
        },
      templateLoader:
        overrides.templateLoader ??
        {
          async load(bundleId, version, digest) {
            return {
              files: [
                {
                  mediaType: "text/html",
                  path: "index.html",
                  readBytes: () =>
                    new TextEncoder().encode("<main>verified</main>"),
                  sha256: sha256("<main>verified</main>"),
                  size: 21,
                },
              ],
              manifest: { digest, id: bundleId, version },
            };
          },
        },
    });
    return {
      closes: () => closes,
      grant,
      handlers,
      registry,
      setNow(value: number) {
        now = value;
      },
    };
  }

  async function requestScoped(
    handlers: ReturnType<typeof createScopedProtocolHandlers>,
    scheme: keyof ReturnType<typeof createScopedProtocolHandlers>,
    url: string,
    init: { headers?: Headers; method?: string } = {},
  ): Promise<Response> {
    return handlers[scheme]({ ...init, url });
  }

  it("binds a reusable active grant to one handler session without putting token in authority", async () => {
    const { handlers } = setup();

    const render = await requestScoped(
      handlers,
      "onepix-render",
      "onepix-render://host/index.html",
    );
    const firstTemplate = await requestScoped(
      handlers,
      "onepix-template",
      "onepix-template://bundle/index.html",
    );
    const secondTemplate = await requestScoped(
      handlers,
      "onepix-template",
      "onepix-template://bundle/index.html",
    );

    expect(render.status).toBe(200);
    expect(await render.text()).toBe("<!doctype html>");
    expect(await firstTemplate.text()).toBe("<main>verified</main>");
    expect(await secondTemplate.text()).toBe("<main>verified</main>");
    expect(firstTemplate.headers.get("cache-control")).toBe("no-store");
  });

  it("serves exact app-owned files and delegates the same-origin grant gateway to existing scoped handlers", async () => {
    const current = setup();

    const responses = await Promise.all([
      requestScoped(
        current.handlers,
        "onepix-render",
        "onepix-render://host/host.js",
      ),
      requestScoped(
        current.handlers,
        "onepix-render",
        "onepix-render://host/host.css",
      ),
      requestScoped(
        current.handlers,
        "onepix-render",
        "onepix-render://host/render/manifest.json",
      ),
      requestScoped(
        current.handlers,
        "onepix-render",
        "onepix-render://host/render/bundle/index.html",
      ),
      requestScoped(
        current.handlers,
        "onepix-render",
        `onepix-render://host/render/resource/${resourceDigest}`,
      ),
      requestScoped(
        current.handlers,
        "onepix-render",
        `onepix-render://host/render/media/${mediaDigest}`,
        { headers: new Headers({ range: "bytes=2-5" }) },
      ),
    ]);
    const bodies = await Promise.all(
      responses.map((response) => response.text()),
    );

    expect(bodies).toEqual([
      "host.js",
      "host.css",
      '{"entry":"index.html","schemaVersion":1}',
      "<main>verified</main>",
      "resource-snapshot",
      "2345",
    ]);
    expect(responses[0]!.headers.get("content-type")).toBe("text/javascript");
    expect(responses[5]!.status).toBe(206);
    expect(current.closes()).toBe(2);
    for (let index = 0; index < responses.length; index += 1) {
      expect(responses[index]!.headers.get("cache-control")).toBe("no-store");
      expect(bodies[index]).not.toContain("BwcHBw");
      expect(bodies[index]).not.toContain("resource-target");
      expect(bodies[index]).not.toContain("media-target");
    }
  });

  it.each([
    "onepix-render://host/render",
    "onepix-render://host/render/",
    "onepix-render://host/render/unknown",
    "onepix-render://host/render/manifest.json/extra",
    "onepix-render://host/render/bundle",
    "onepix-render://host/render/bundle/%2e%2e/host.js",
    "onepix-render://host/render/resource/not-a-digest",
    "onepix-render://host/render/media/not-a-digest",
    "onepix-render://host/assets/unreviewed.js",
    "onepix-render://other/render/manifest.json",
  ])("fails closed for a non-allowlisted render gateway URL: %s", async (url) => {
    const response = await requestScoped(
      setup().handlers,
      "onepix-render",
      url,
    );

    expect([400, 404]).toContain(response.status);
  });

  it("disables and revokes every gateway route before unhandling residual scoped handlers", async () => {
    const protocol = new FakeProtocol();
    const dependencies = setup();
    const registration = registerScopedProtocolHandlers(protocol, {
      grant: dependencies.grant,
      registry: dependencies.registry,
      renderBootstrap: {
        async read() {
          return {
            bytes: new TextEncoder().encode('{"schemaVersion":1}'),
            mediaType: "application/json",
          };
        },
      },
    });
    const residual = protocol.handlers.get("onepix-render");

    registration.disable();

    expect(protocol.handlers.size).toBe(4);
    expect(
      dependencies.registry.bundleFor(dependencies.grant),
    ).toBeUndefined();
    await expect(
      residual?.({ url: "onepix-render://host/render/manifest.json" }),
    ).resolves.toMatchObject({ status: 404 });

    registration.dispose();
    expect(protocol.handlers).toEqual(new Map());
  });

  it("loads templates only through the exact verified bundle identity and rechecks the manifest", async () => {
    const load = vi.fn(async (id: string, version: string, digest: string) => ({
      files: [
        {
          mediaType: "text/css",
          path: "styles/main.css",
          readBytes: () => new TextEncoder().encode("body{}"),
          sha256: sha256("body{}"),
          size: 6,
        },
      ],
      manifest: { digest, id, version },
    }));
    const { handlers } = setup({ templateLoader: { load } });

    const response = await requestScoped(
      handlers,
      "onepix-template",
      "onepix-template://bundle/styles/main.css",
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(await response.text()).toBe("body{}");
    expect(load).toHaveBeenCalledWith(
      "onepix.1080x1920.editorial",
      "1.0.0",
      bundleDigest,
    );

    const mismatch = setup({
      templateLoader: {
        async load(id, version) {
          return {
            files: [],
            manifest: { digest: "f".repeat(64), id, version },
          };
        },
      },
    });
    await expect(
      requestScoped(
        mismatch.handlers,
        "onepix-template",
        "onepix-template://bundle/index.html",
      ),
    ).resolves.toMatchObject({ status: 404 });
  });

  it("reloads the verified template bundle per active request and stops after revoke", async () => {
    const readBytes = vi.fn(() =>
      new TextEncoder().encode("<main>verified</main>"),
    );
    const load = vi.fn(async (id: string, version: string, digest: string) => ({
      files: [
        {
          mediaType: "text/html",
          path: "index.html",
          readBytes,
          sha256: sha256("<main>verified</main>"),
          size: 21,
        },
      ],
      manifest: { digest, id, version },
    }));
    const current = setup({ templateLoader: { load } });

    await expect(
      requestScoped(
        current.handlers,
        "onepix-template",
        "onepix-template://bundle/index.html",
      ).then((response) => response.text()),
    ).resolves.toBe("<main>verified</main>");
    await expect(
      requestScoped(
        current.handlers,
        "onepix-template",
        "onepix-template://bundle/index.html",
      ).then((response) => response.text()),
    ).resolves.toBe("<main>verified</main>");
    expect(load).toHaveBeenCalledTimes(2);
    expect(readBytes).toHaveBeenCalledTimes(2);

    current.registry.revoke(current.grant);
    await expect(
      requestScoped(
        current.handlers,
        "onepix-template",
        "onepix-template://bundle/index.html",
      ),
    ).resolves.toMatchObject({ status: 404 });
    expect(load).toHaveBeenCalledTimes(2);
    expect(readBytes).toHaveBeenCalledTimes(2);
  });

  it.each(["revoke", "expire"] as const)(
    "rechecks the exact active template identity after readBytes synchronously %ss it",
    async (transition) => {
      let deactivate: () => void = () => undefined;
      const current = setup({
        templateLoader: {
          async load(id, version, digest) {
            return {
              files: [
                {
                  mediaType: "text/html",
                  path: "index.html",
                  readBytes() {
                    deactivate();
                    return new TextEncoder().encode("<main>verified</main>");
                  },
                  sha256: sha256("<main>verified</main>"),
                  size: 21,
                },
              ],
              manifest: { digest, id, version },
            };
          },
        },
      });
      deactivate =
        transition === "revoke"
          ? () => current.registry.revoke(current.grant)
          : () => current.setNow(6_000);

      const response = await requestScoped(
        current.handlers,
        "onepix-template",
        "onepix-template://bundle/index.html",
      );

      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("verified");
    },
  );

  it("rejects a manifest accessor without executing its final-check revoke", async () => {
    let reads = 0;
    let revoke: () => void = () => undefined;
    const manifest = {
      digest: bundleDigest,
      id: "onepix.1080x1920.editorial",
      version: "1.0.0",
    };
    const bundle = {
      files: [
        {
          license: "Apache-2.0",
          mediaType: "text/html",
          path: "index.html",
          readBytes: () =>
            new TextEncoder().encode("<main>verified</main>"),
          sha256: sha256("<main>verified</main>"),
          size: 21,
        },
      ],
    } as Record<string, unknown>;
    Object.defineProperty(bundle, "manifest", {
      enumerable: true,
      get() {
        reads += 1;
        if (reads === 3) {
          revoke();
        }
        return manifest;
      },
    });
    const current = setup({
      templateLoader: {
        async load() {
          return bundle as never;
        },
      },
    });
    revoke = () => current.registry.revoke(current.grant);

    const response = await requestScoped(
      current.handlers,
      "onepix-template",
      "onepix-template://bundle/index.html",
    );

    expect(response.status).toBe(404);
    expect(reads).toBe(0);
  });

  it("rejects a file mediaType accessor without executing its final-stage clock advance", async () => {
    const mediaType = vi.fn(() => "text/html");
    let expire: () => void = () => undefined;
    const file = {
      license: "Apache-2.0",
      path: "index.html",
      readBytes: () => new TextEncoder().encode("<main>verified</main>"),
      sha256: sha256("<main>verified</main>"),
      size: 21,
    } as Record<string, unknown>;
    Object.defineProperty(file, "mediaType", {
      enumerable: true,
      get() {
        expire();
        return mediaType();
      },
    });
    const current = setup({
      templateLoader: {
        async load(id, version, digest) {
          return {
            dependencies: ["styles/main.css"],
            files: [file as never],
            manifest: { digest, id, version },
          };
        },
      },
    });
    expire = () => current.setNow(6_000);

    const response = await requestScoped(
      current.handlers,
      "onepix-template",
      "onepix-template://bundle/index.html",
    );

    expect(response.status).toBe(404);
    expect(mediaType).not.toHaveBeenCalled();
  });

  it("accepts immutable-loader extra own data without reading it", async () => {
    const dependencyAccessor = vi.fn(() => ["styles/main.css"]);
    const licenseAccessor = vi.fn(() => "Apache-2.0");
    const hidden = Symbol("hidden");
    const symbolAccessor = vi.fn(() => "forged");
    const valid = setup({
      templateLoader: {
        async load(id, version, digest) {
          return {
            dependencies: ["styles/main.css"],
            files: [
              {
                license: "Apache-2.0",
                mediaType: "text/html",
                path: "index.html",
                readBytes: () =>
                  new TextEncoder().encode("<main>verified</main>"),
                sha256: sha256("<main>verified</main>"),
                size: 21,
              },
            ],
            manifest: { digest, id, version, schemaVersion: 1 },
          };
        },
      },
    });
    await expect(
      requestScoped(
        valid.handlers,
        "onepix-template",
        "onepix-template://bundle/index.html",
      ).then((response) => response.text()),
    ).resolves.toBe("<main>verified</main>");

    for (const target of ["bundle", "file", "symbol"] as const) {
      const bundle: Record<PropertyKey, unknown> = {
        dependencies: ["styles/main.css"],
        files: [
          {
            license: "Apache-2.0",
            mediaType: "text/html",
            path: "index.html",
            readBytes: () =>
              new TextEncoder().encode("<main>verified</main>"),
            sha256: sha256("<main>verified</main>"),
            size: 21,
          },
        ],
        manifest: {
          digest: bundleDigest,
          id: "onepix.1080x1920.editorial",
          version: "1.0.0",
        },
      };
      const owner =
        target === "file"
          ? (bundle.files as Record<PropertyKey, unknown>[])[0]!
          : bundle;
      if (target === "bundle") {
        Object.defineProperty(owner, "dependencies", {
          enumerable: true,
          get: dependencyAccessor,
        });
      } else if (target === "file") {
        Object.defineProperty(owner, "license", {
          enumerable: true,
          get: licenseAccessor,
        });
      } else {
        Object.defineProperty(owner, hidden, { get: symbolAccessor });
      }
      const rejected = setup({
        templateLoader: {
          async load() {
            return bundle as never;
          },
        },
      });

      await expect(
        requestScoped(
          rejected.handlers,
          "onepix-template",
          "onepix-template://bundle/index.html",
        ),
      ).resolves.toMatchObject({ status: 404 });
    }
    expect(dependencyAccessor).not.toHaveBeenCalled();
    expect(licenseAccessor).not.toHaveBeenCalled();
    expect(symbolAccessor).not.toHaveBeenCalled();
  });

  it.each(["bytes", "mediaType"] as const)(
    "rejects a render-host %s accessor without executing its reentry",
    async (key) => {
      const reentry = vi.fn(() =>
        key === "bytes"
          ? new TextEncoder().encode("<!doctype html>")
          : "text/html",
      );
      const returned: Record<string, unknown> = {
        bytes: new TextEncoder().encode("<!doctype html>"),
        mediaType: "text/html",
      };
      Object.defineProperty(returned, key, {
        enumerable: true,
        get: reentry,
      });
      const { handlers } = setup({
        renderHost: {
          async read() {
            return returned as never;
          },
        },
      });

      const response = await requestScoped(
        handlers,
        "onepix-render",
        "onepix-render://host/index.html",
      );

      expect(response.status).toBe(404);
      expect(reentry).not.toHaveBeenCalled();
    },
  );

  it.each([
    "onepix-template://bundle/%2e%2e/index.html",
    "onepix-template://bundle/%252e%252e/index.html",
    "onepix-template://bundle/styles%2fmain.css",
    "onepix-template://bundle/styles%252fmain.css",
    "onepix-template://bundle/styles%5cmain.css",
    "onepix-template://bundle/styles%255cmain.css",
    "onepix-template://bundle/%25",
    "onepix-template://bundle/cafe%CC%81.html",
    "onepix-template://bundle/index.html?raw=1",
    "onepix-template://bundle/index.html#hash",
    "onepix-template://user:pass@bundle/index.html",
    "onepix-template://bundle:42/index.html",
  ])("rejects ambiguous template URL %s", async (url) => {
    const { handlers } = setup();
    await expect(
      requestScoped(handlers, "onepix-template", url),
    ).resolves.toMatchObject({ status: 400 });
  });

  it("accepts NFC logical paths but rejects their NFD spelling", async () => {
    const nfc = "caf\u00e9.html";
    const nfd = "cafe\u0301.html";
    const loader = {
      async load(id: string, version: string, digest: string) {
        return {
          files: [
            {
              mediaType: "text/html",
              path: nfc,
              readBytes: () => new TextEncoder().encode("nfc"),
              sha256: sha256("nfc"),
              size: 3,
            },
          ],
          manifest: { digest, id, version },
        };
      },
    };
    const { handlers } = setup({ templateLoader: loader });

    await expect(
      requestScoped(
        handlers,
        "onepix-template",
        `onepix-template://bundle/${encodeURIComponent(nfc)}`,
      ).then((response) => response.text()),
    ).resolves.toBe("nfc");
    await expect(
      requestScoped(
        handlers,
        "onepix-template",
        `onepix-template://bundle/${encodeURIComponent(nfd)}`,
      ),
    ).resolves.toMatchObject({ status: 400 });
  });

  it("serves only exact content digest grants and isolates protocol types", async () => {
    const { handlers } = setup();

    const resource = await requestScoped(
      handlers,
      "onepix-resource",
      `onepix-resource://resource/${resourceDigest}`,
    );
    const media = await requestScoped(
      handlers,
      "onepix-media",
      `onepix-media://media/${mediaDigest}`,
    );
    const replay = await requestScoped(
      handlers,
      "onepix-media",
      `onepix-media://media/${resourceDigest}`,
    );
    const wrongHost = await requestScoped(
      handlers,
      "onepix-resource",
      `onepix-resource://media/${resourceDigest}`,
    );

    expect(await resource.text()).toBe("resource-snapshot");
    expect(await media.text()).toBe("0123456789");
    expect(replay.status).toBe(404);
    expect(wrongHost.status).toBe(404);
    expect(resource.headers.get("cache-control")).toBe("no-store");
    expect(media.headers.get("cache-control")).toBe("no-store");
  });

  it("passes the active grant task owner into every ResourceRef content read", async () => {
    const read = vi.fn<VerifiedContentPort["read"]>(async () => ({
      bytes: resourceBytes,
      close: async () => undefined,
      mediaType: "image/png",
      sha256: resourceDigest,
    }));
    const { handlers } = setup({ content: { read } });

    const response = await requestScoped(
      handlers,
      "onepix-resource",
      `onepix-resource://resource/${resourceDigest}`,
    );

    expect(response.status).toBe(200);
    expect(read).toHaveBeenCalledWith(
      "resource-target",
      {
        maxBytes: mediaLimits.templateAssetBytes,
        sha256: resourceDigest,
        size: resourceBytes.byteLength,
      },
      "task_01j00000000000000000000000",
    );
  });

  it("isolates scoped handler closures across active grants in one registry", async () => {
    let seed = 1;
    const registry = new RenderGrantRegistry({
      clock: { now: () => 1_000 },
      randomBytes: () => new Uint8Array(32).fill(seed++),
    });
    const firstBytes = new TextEncoder().encode("first-resource");
    const secondBytes = new TextEncoder().encode("second-resource");
    const firstDigest = createHash("sha256")
      .update(firstBytes)
      .digest("hex");
    const secondDigest = createHash("sha256")
      .update(secondBytes)
      .digest("hex");
    const firstScope: RenderGrantScope = {
      ...grantScope(),
      resources: [
        {
          digest: firstDigest,
          mediaType: "image/png",
          size: firstBytes.byteLength,
          target: "first-target",
        },
      ],
    };
    const secondScope: RenderGrantScope = {
      ...grantScope(),
      resources: [
        {
          digest: secondDigest,
          mediaType: "image/png",
          size: secondBytes.byteLength,
          target: "second-target",
        },
      ],
      taskId: "task_second",
    };
    const firstGrant = registry.consume(
      registry.issue(firstScope, 5_000),
      firstScope,
    )!;
    const secondGrant = registry.consume(
      registry.issue(secondScope, 5_000),
      secondScope,
    )!;
    const content: VerifiedContentPort = {
      async read(target) {
        const bytes = target === "first-target" ? firstBytes : secondBytes;
        return {
          bytes,
          close: async () => undefined,
          mediaType: "image/png",
          sha256: target === "first-target" ? firstDigest : secondDigest,
        };
      },
    };
    const firstHandlers = createScopedProtocolHandlers({
      content,
      grant: firstGrant,
      registry,
    });
    const secondHandlers = createScopedProtocolHandlers({
      content,
      grant: secondGrant,
      registry,
    });

    await expect(
      requestScoped(
        firstHandlers,
        "onepix-resource",
        `onepix-resource://resource/${firstDigest}`,
      ).then((response) => response.text()),
    ).resolves.toBe("first-resource");
    await expect(
      requestScoped(
        secondHandlers,
        "onepix-resource",
        `onepix-resource://resource/${secondDigest}`,
      ).then((response) => response.text()),
    ).resolves.toBe("second-resource");
    await expect(
      requestScoped(
        firstHandlers,
        "onepix-resource",
        `onepix-resource://resource/${secondDigest}`,
      ),
    ).resolves.toMatchObject({ status: 404 });
    await expect(
      requestScoped(
        secondHandlers,
        "onepix-resource",
        `onepix-resource://resource/${firstDigest}`,
      ),
    ).resolves.toMatchObject({ status: 404 });
  });

  it("rechecks exact digest on an immutable byte snapshot before responding", async () => {
    let source = new TextEncoder().encode("resource-snapshot");
    let closes = 0;
    const mismatch = setup({
      content: {
        async read() {
          const returned = source;
          source = new TextEncoder().encode("changed-after-read");
          return {
            bytes: returned,
            close: async () => {
              closes += 1;
            },
            mediaType: "image/png",
            sha256: resourceDigest,
          };
        },
      },
    });
    const response = await requestScoped(
      mismatch.handlers,
      "onepix-resource",
      `onepix-resource://resource/${resourceDigest}`,
    );
    source.fill(88);
    expect(await response.text()).toBe("resource-snapshot");
    expect(closes).toBe(1);

    const forged = setup({
      content: {
        async read() {
          return {
            bytes: new TextEncoder().encode("forged"),
            close: async () => {
              closes += 1;
            },
            mediaType: "image/png",
            sha256: resourceDigest,
          };
        },
      },
    });
    const denied = await requestScoped(
      forged.handlers,
      "onepix-resource",
      `onepix-resource://resource/${resourceDigest}`,
    );
    expect(denied.status).toBe(404);
    expect(await denied.text()).not.toContain("forged");
  });

  it("passes frozen protocol-derived size limits to the verified content port", async () => {
    const expectedReads: unknown[] = [];
    const { handlers } = setup({
      content: {
        async read(target, expected) {
          expectedReads.push(expected);
          const bytes =
            target === "resource-target" ? resourceBytes : mediaBytes;
          return {
            bytes,
            close: async () => undefined,
            mediaType:
              target === "resource-target" ? "image/png" : "video/mp4",
            sha256:
              target === "resource-target" ? resourceDigest : mediaDigest,
          };
        },
      },
    });

    await requestScoped(
      handlers,
      "onepix-resource",
      `onepix-resource://resource/${resourceDigest}`,
    );
    await requestScoped(
      handlers,
      "onepix-media",
      `onepix-media://media/${mediaDigest}`,
    );

    expect(expectedReads).toEqual([
      {
        maxBytes: mediaLimits.templateAssetBytes,
        sha256: resourceDigest,
        size: resourceBytes.byteLength,
      },
      {
        maxBytes: mediaLimits.downloadBytes,
        sha256: mediaDigest,
        size: mediaBytes.byteLength,
      },
    ]);
    for (const expected of expectedReads) {
      expect(Object.isFrozen(expected)).toBe(true);
    }
  });

  it("rejects returned content size mismatch before serving bytes", async () => {
    let closes = 0;
    const { handlers } = setup({
      content: {
        async read() {
          return {
            bytes: new TextEncoder().encode("resource-snapshot-extra"),
            close: async () => {
              closes += 1;
            },
            mediaType: "image/png",
            sha256: resourceDigest,
          };
        },
      },
    });

    const response = await requestScoped(
      handlers,
      "onepix-resource",
      `onepix-resource://resource/${resourceDigest}`,
    );

    expect(response.status).toBe(404);
    expect(closes).toBe(1);
  });

  it.each([
    [
      "onepix-resource",
      `onepix-resource://resource/${resourceDigest}`,
    ],
    ["onepix-media", `onepix-media://media/${mediaDigest}`],
  ] as const)(
    "returns generic 404 and calls %s close exactly once when it rejects",
    async (scheme, url) => {
      const close = vi.fn<() => Promise<void>>().mockRejectedValue(
        new Error("close failed"),
      );
      const { handlers } = setup({
        content: {
          async read(target) {
            const bytes =
              target === "resource-target" ? resourceBytes : mediaBytes;
            return {
              bytes,
              close,
              mediaType:
                target === "resource-target" ? "image/png" : "video/mp4",
              sha256:
                target === "resource-target" ? resourceDigest : mediaDigest,
            };
          },
        },
      });

      const response = await requestScoped(handlers, scheme, url);

      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toBe("");
      expect(close).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects a switching bytes accessor without executing it", async () => {
    const bytesGetter = vi.fn(() => resourceBytes);
    const close = vi.fn<() => Promise<void>>(async () => undefined);
    const returned = {
      close,
      mediaType: "image/png",
      sha256: resourceDigest,
    } as Record<string, unknown>;
    Object.defineProperty(returned, "bytes", {
      enumerable: true,
      get: bytesGetter,
    });
    const { handlers } = setup({
      content: {
        async read() {
          return returned as never;
        },
      },
    });

    const response = await requestScoped(
      handlers,
      "onepix-resource",
      `onepix-resource://resource/${resourceDigest}`,
    );

    expect(response.status).toBe(404);
    expect(bytesGetter).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each(["close", "mediaType", "sha256"] as const)(
    "rejects a VerifiedContent %s accessor without executing it",
    async (key) => {
      const close = vi.fn<() => Promise<void>>(async () => undefined);
      const accessor = vi.fn(() =>
        key === "close"
          ? async () => undefined
          : key === "mediaType"
            ? "image/png"
            : resourceDigest,
      );
      const returned: Record<string, unknown> = {
        bytes: resourceBytes,
        close,
        mediaType: "image/png",
        sha256: resourceDigest,
      };
      Object.defineProperty(returned, key, {
        enumerable: true,
        get: accessor,
      });
      const { handlers } = setup({
        content: {
          async read() {
            return returned as never;
          },
        },
      });

      const response = await requestScoped(
        handlers,
        "onepix-resource",
        `onepix-resource://resource/${resourceDigest}`,
      );

      expect(response.status).toBe(404);
      expect(accessor).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(key === "close" ? 0 : 1);
    },
  );

  it("rejects Proxy and symbol-extended VerifiedContent without traps or accessors", async () => {
    const proxyReads: PropertyKey[] = [];
    const descriptorTrap = vi.fn();
    const proxyClose = vi.fn<() => Promise<void>>(async () => undefined);
    const proxied = new Proxy(
      {
        bytes: resourceBytes,
        close: proxyClose,
        mediaType: "image/png",
        sha256: resourceDigest,
      },
      {
        get(target, property, receiver) {
          proxyReads.push(property);
          return Reflect.get(target, property, receiver);
        },
        getOwnPropertyDescriptor() {
          descriptorTrap();
          throw new Error("descriptor trap must not run");
        },
      },
    );
    const hidden = Symbol("hidden");
    const symbolAccessor = vi.fn(() => "forged");
    const extendedClose = vi.fn<() => Promise<void>>(async () => undefined);
    const extended = {
      bytes: resourceBytes,
      close: extendedClose,
      mediaType: "image/png",
      sha256: resourceDigest,
    };
    Object.defineProperty(extended, hidden, { get: symbolAccessor });

    for (const returned of [proxied, extended]) {
      const { handlers } = setup({
        content: {
          async read() {
            return returned;
          },
        },
      });
      await expect(
        requestScoped(
          handlers,
          "onepix-resource",
          `onepix-resource://resource/${resourceDigest}`,
        ),
      ).resolves.toMatchObject({ status: 404 });
    }
    expect(proxyReads).toEqual(["then"]);
    expect(descriptorTrap).not.toHaveBeenCalled();
    expect(proxyClose).not.toHaveBeenCalled();
    expect(symbolAccessor).not.toHaveBeenCalled();
    expect(extendedClose).toHaveBeenCalledTimes(1);
  });

  it("rejects typed-array subclasses without invoking overridden byte methods", async () => {
    const subarray = vi.fn<() => Uint8Array<ArrayBuffer>>(() => {
      throw new Error("subarray must not run");
    });
    class ForgedBytes extends Uint8Array {
      override subarray(): Uint8Array<ArrayBuffer> {
        return subarray();
      }
    }
    const bytes = new ForgedBytes(resourceBytes);
    const close = vi.fn<() => Promise<void>>(async () => undefined);
    const { handlers } = setup({
      content: {
        async read() {
          return {
            bytes,
            close,
            mediaType: "image/png",
            sha256: resourceDigest,
          };
        },
      },
    });

    await expect(
      requestScoped(
        handlers,
        "onepix-resource",
        `onepix-resource://resource/${resourceDigest}`,
      ),
    ).resolves.toMatchObject({ status: 404 });
    expect(subarray).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("rejects bytes Proxy before getPrototypeOf reflection and closes once", async () => {
    const getPrototypeOf = vi.fn(() => {
      throw new Error("getPrototypeOf trap must not run");
    });
    const bytes = new Proxy(resourceBytes, { getPrototypeOf });
    const close = vi.fn<() => Promise<void>>(async () => undefined);
    const { handlers } = setup({
      content: {
        async read() {
          return {
            bytes,
            close,
            mediaType: "image/png",
            sha256: resourceDigest,
          };
        },
      },
    });

    await expect(
      requestScoped(
        handlers,
        "onepix-resource",
        `onepix-resource://resource/${resourceDigest}`,
      ),
    ).resolves.toMatchObject({ status: 404 });
    expect(getPrototypeOf).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "ArrayBuffer subclass backing",
      () => {
        class ForgedBuffer extends ArrayBuffer {}
        const buffer = new ForgedBuffer(resourceBytes.byteLength);
        const bytes = new Uint8Array(buffer);
        bytes.set(resourceBytes);
        return bytes;
      },
    ],
    [
      "non-zero byte offset",
      () => {
        const buffer = new ArrayBuffer(resourceBytes.byteLength + 1);
        const bytes = new Uint8Array(buffer, 1);
        bytes.set(resourceBytes);
        return bytes;
      },
    ],
    [
      "partial backing buffer",
      () => {
        const buffer = new ArrayBuffer(resourceBytes.byteLength + 1);
        const bytes = new Uint8Array(buffer, 0, resourceBytes.byteLength);
        bytes.set(resourceBytes);
        return bytes;
      },
    ],
  ] as const)("closes once after rejecting %s", async (_label, makeBytes) => {
    const close = vi.fn<() => Promise<void>>(async () => undefined);
    const { handlers } = setup({
      content: {
        async read() {
          return {
            bytes: makeBytes(),
            close,
            mediaType: "image/png",
            sha256: resourceDigest,
          };
        },
      },
    });

    await expect(
      requestScoped(
        handlers,
        "onepix-resource",
        `onepix-resource://resource/${resourceDigest}`,
      ),
    ).resolves.toMatchObject({ status: 404 });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("copies an exact Uint8Array without invoking instance slicing or iteration hooks", async () => {
    const bytes = new TextEncoder().encode("resource-snapshot");
    const reentry = vi.fn(() => {
      throw new Error("byte hook must not run");
    });
    Object.defineProperties(bytes, {
      [Symbol.iterator]: { value: reentry },
      slice: { value: reentry },
      subarray: { value: reentry },
    });
    const { handlers } = setup({
      content: {
        async read() {
          return {
            bytes,
            close: async () => undefined,
            mediaType: "image/png",
            sha256: resourceDigest,
          };
        },
      },
    });

    const response = await requestScoped(
      handlers,
      "onepix-resource",
      `onepix-resource://resource/${resourceDigest}`,
    );

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("resource-snapshot");
    expect(reentry).not.toHaveBeenCalled();
  });

  it("denies a saved response when revoked during delayed close", async () => {
    let closeStarted!: () => void;
    let releaseClose!: () => void;
    const closeStartedPromise = new Promise<void>((resolve) => {
      closeStarted = resolve;
    });
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    const current = setup({
      content: {
        async read() {
          return {
            bytes: resourceBytes,
            close: async () => {
              closeStarted();
              await closeGate;
            },
            mediaType: "image/png",
            sha256: resourceDigest,
          };
        },
      },
    });
    const pending = requestScoped(
      current.handlers,
      "onepix-resource",
      `onepix-resource://resource/${resourceDigest}`,
    );
    await closeStartedPromise;

    current.registry.revoke(current.grant);
    releaseClose();

    await expect(pending).resolves.toMatchObject({ status: 404 });
  });

  it("denies a saved response when the grant expires during delayed close", async () => {
    let closeStarted!: () => void;
    let releaseClose!: () => void;
    const closeStartedPromise = new Promise<void>((resolve) => {
      closeStarted = resolve;
    });
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    const current = setup({
      content: {
        async read() {
          return {
            bytes: mediaBytes,
            close: async () => {
              closeStarted();
              await closeGate;
            },
            mediaType: "video/mp4",
            sha256: mediaDigest,
          };
        },
      },
    });
    const pending = requestScoped(
      current.handlers,
      "onepix-media",
      `onepix-media://media/${mediaDigest}`,
    );
    await closeStartedPromise;

    current.setNow(6_000);
    releaseClose();

    await expect(pending).resolves.toMatchObject({ status: 404 });
  });

  it("rejects SharedArrayBuffer-backed verified content", async () => {
    const shared = new Uint8Array(
      new SharedArrayBuffer(resourceBytes.byteLength),
    );
    shared.set(resourceBytes);
    const close = vi.fn<() => Promise<void>>(async () => undefined);
    const { handlers } = setup({
      content: {
        async read() {
          return {
            bytes: shared,
            close,
            mediaType: "image/png",
            sha256: resourceDigest,
          };
        },
      },
    });

    await expect(
      requestScoped(
        handlers,
        "onepix-resource",
        `onepix-resource://resource/${resourceDigest}`,
      ),
    ).resolves.toMatchObject({ status: 404 });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("copies only the requested body from a large narrow-range object", async () => {
    const NativeUint8Array = globalThis.Uint8Array;
    const allocations: number[] = [];
    const TrackingUint8Array = new Proxy(NativeUint8Array, {
      construct(target, argumentsList, newTarget) {
        const value = Reflect.construct(
          target,
          argumentsList,
          newTarget,
        ) as Uint8Array;
        allocations.push(value.byteLength);
        return value;
      },
    });
    vi.stubGlobal("Uint8Array", TrackingUint8Array);
    try {
      const largeSize = 4 * 1_024 * 1_024;
      const largeBytes = new Uint8Array(largeSize).fill(65);
      const largeDigest = createHash("sha256").update(largeBytes).digest("hex");
      const largeScope: RenderGrantScope = {
        ...grantScope(),
        media: [
          {
            digest: largeDigest,
            mediaType: "video/mp4",
            size: largeSize,
            target: "large-media-target",
          },
        ],
      };
      const { handlers } = setup({
        content: {
          async read() {
            return {
              bytes: largeBytes,
              close: async () => undefined,
              mediaType: "video/mp4",
              sha256: largeDigest,
            };
          },
        },
        scope: largeScope,
      });
      allocations.length = 0;

      const response = await requestScoped(
        handlers,
        "onepix-media",
        `onepix-media://media/${largeDigest}`,
        { headers: new Headers({ range: "bytes=1024-1027" }) },
      );
      largeBytes.fill(0);

      expect(response.status).toBe(206);
      await expect(response.text()).resolves.toBe("AAAA");
      expect(allocations).not.toContain(largeSize);
      expect(allocations).toContain(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("supports HEAD plus one safe media range and rejects ambiguous or overflowing ranges", async () => {
    const { handlers } = setup();
    const ranged = await requestScoped(
      handlers,
      "onepix-media",
      `onepix-media://media/${mediaDigest}`,
      { headers: new Headers({ range: "bytes=2-5" }) },
    );
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await ranged.text()).toBe("2345");

    const head = await requestScoped(
      handlers,
      "onepix-media",
      `onepix-media://media/${mediaDigest}`,
      {
        headers: new Headers({ range: "bytes=2-5" }),
        method: "HEAD",
      },
    );
    expect(head.status).toBe(206);
    expect(head.headers.get("content-length")).toBe("4");
    expect(await head.text()).toBe("");

    for (const range of [
      "bytes=0-1,2-3",
      `bytes=${"9".repeat(2_000)}-`,
      "bytes=9007199254740992-9007199254740993",
    ]) {
      await expect(
        requestScoped(
          handlers,
          "onepix-media",
          `onepix-media://media/${mediaDigest}`,
          { headers: new Headers({ range }) },
        ),
      ).resolves.toMatchObject({ status: 416 });
    }
  });

  it("does not open verified content for non GET/HEAD methods", async () => {
    const read = vi.fn();
    const { handlers } = setup({
      content: {
        read: async (target) => {
          read(target);
          throw new Error("must not open");
        },
      },
    });

    await expect(
      requestScoped(
        handlers,
        "onepix-resource",
        `onepix-resource://resource/${resourceDigest}`,
        { method: "POST" },
      ),
    ).resolves.toMatchObject({ status: 405 });
    expect(read).not.toHaveBeenCalled();
  });

  it("fails closed after revoke or expiry and never leaks token or internal targets", async () => {
    const current = setup();
    current.registry.revoke(current.grant);

    for (const [scheme, url] of [
      ["onepix-template", "onepix-template://bundle/index.html"],
      [
        "onepix-resource",
        `onepix-resource://resource/${resourceDigest}`,
      ],
      ["onepix-media", `onepix-media://media/${mediaDigest}`],
    ] as const) {
      const response = await requestScoped(current.handlers, scheme, url);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("/internal/");
      expect(await response.text()).not.toContain("BwcHBw");
    }
  });

  it("expires a live scoped handler session at the real grant boundary", async () => {
    const current = setup();
    current.setNow(6_000);

    for (const [scheme, url] of [
      ["onepix-render", "onepix-render://host/index.html"],
      ["onepix-template", "onepix-template://bundle/index.html"],
      [
        "onepix-resource",
        `onepix-resource://resource/${resourceDigest}`,
      ],
      ["onepix-media", `onepix-media://media/${mediaDigest}`],
    ] as const) {
      await expect(
        requestScoped(current.handlers, scheme, url),
      ).resolves.toMatchObject({ status: 404 });
    }
  });

  it("rechecks an active grant after asynchronous content and render-host reads", async () => {
    let releaseContent!: () => void;
    let contentStarted!: () => void;
    const contentStartedPromise = new Promise<void>((resolve) => {
      contentStarted = resolve;
    });
    const contentGate = new Promise<void>((resolve) => {
      releaseContent = resolve;
    });
    const contentState = setup({
      content: {
        async read() {
          contentStarted();
          await contentGate;
          return {
            bytes: resourceBytes,
            close: async () => undefined,
            mediaType: "image/png",
            sha256: resourceDigest,
          };
        },
      },
    });
    const contentRequest = requestScoped(
      contentState.handlers,
      "onepix-resource",
      `onepix-resource://resource/${resourceDigest}`,
    );
    await contentStartedPromise;
    contentState.registry.revoke(contentState.grant);
    releaseContent();
    await expect(contentRequest).resolves.toMatchObject({ status: 404 });

    let releaseHost!: () => void;
    let hostStarted!: () => void;
    const hostStartedPromise = new Promise<void>((resolve) => {
      hostStarted = resolve;
    });
    const hostGate = new Promise<void>((resolve) => {
      releaseHost = resolve;
    });
    const hostState = setup({
      renderHost: {
        async read() {
          hostStarted();
          await hostGate;
          return {
            bytes: new TextEncoder().encode("<!doctype html>"),
            mediaType: "text/html",
          };
        },
      },
    });
    const hostRequest = requestScoped(
      hostState.handlers,
      "onepix-render",
      "onepix-render://host/index.html",
    );
    await hostStartedPromise;
    hostState.registry.revoke(hostState.grant);
    releaseHost();
    await expect(hostRequest).resolves.toMatchObject({ status: 404 });
  });

  it("rolls back scoped handler registration in reverse order", () => {
    const protocol = new FakeProtocol();
    protocol.failAt = "onepix-resource";
    const dependencies = setup();

    expect(() =>
      registerScopedProtocolHandlers(protocol, {
        content: {
          async read() {
            throw new Error("unused");
          },
        },
        grant: dependencies.grant,
        registry: dependencies.registry,
      }),
    ).toThrow("Protocol handler registration failed");
    expect(protocol.handlers).toEqual(new Map());
    expect(protocol.unhandled).toEqual(["onepix-template", "onepix-render"]);
  });

  it("revokes and disables a residual handler when scoped rollback cleanup fails", async () => {
    const protocol = new FakeProtocol();
    const dependencies = setup();
    protocol.failAt = "onepix-resource";
    protocol.unhandleFailures.set("onepix-template", 1);

    expect(() =>
      registerScopedProtocolHandlers(protocol, {
        grant: dependencies.grant,
        registry: dependencies.registry,
      }),
    ).toThrow("Protocol handler registration failed");
    const residual = protocol.handlers.get("onepix-template");
    expect(residual).toBeDefined();
    expect(
      dependencies.registry.bundleFor(dependencies.grant),
    ).toBeUndefined();
    await expect(
      residual!({ url: "onepix-template://bundle/index.html" }),
    ).resolves.toMatchObject({ status: 404 });
  });

  it("revokes before dispose cleanup, disables residual and in-flight handlers, and retries", async () => {
    let readStarted!: () => void;
    let releaseRead!: () => void;
    const started = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const dependencies = setup({
      content: {
        async read() {
          readStarted();
          await gate;
          return {
            bytes: mediaBytes,
            close: async () => undefined,
            mediaType: "video/mp4",
            sha256: mediaDigest,
          };
        },
      },
    });
    const protocol = new FakeProtocol();
    const registration = registerScopedProtocolHandlers(protocol, {
      content: {
        async read() {
          readStarted();
          await gate;
          return {
            bytes: mediaBytes,
            close: async () => undefined,
            mediaType: "video/mp4",
            sha256: mediaDigest,
          };
        },
      },
      grant: dependencies.grant,
      registry: dependencies.registry,
    });
    const residual = protocol.handlers.get("onepix-media")!;
    const pending = residual({
      url: `onepix-media://media/${mediaDigest}`,
    });
    await started;
    protocol.unhandleFailures.set("onepix-media", 1);

    expect(() => registration.dispose()).toThrow(
      "Protocol handler cleanup failed",
    );
    expect(
      dependencies.registry.bundleFor(dependencies.grant),
    ).toBeUndefined();
    await expect(
      residual({ url: `onepix-media://media/${mediaDigest}` }),
    ).resolves.toMatchObject({ status: 404 });
    releaseRead();
    await expect(pending).resolves.toMatchObject({ status: 404 });

    expect(() => registration.dispose()).not.toThrow();
    expect(protocol.handlers).toEqual(new Map());
    expect(() => registration.dispose()).not.toThrow();
  });

  it("normal scoped dispose revokes its grant idempotently", () => {
    const protocol = new FakeProtocol();
    const dependencies = setup();
    const registration = registerScopedProtocolHandlers(protocol, {
      grant: dependencies.grant,
      registry: dependencies.registry,
    });

    registration.dispose();
    registration.dispose();

    expect(
      dependencies.registry.bundleFor(dependencies.grant),
    ).toBeUndefined();
    expect(protocol.handlers).toEqual(new Map());
  });

  it("retries a real failed scoped cleanup before the next registration", () => {
    const protocol = new FakeProtocol();
    const dependencies = setup();
    protocol.failAt = "onepix-resource";
    protocol.unhandleFailures.set("onepix-template", 2);

    expect(() =>
      registerScopedProtocolHandlers(protocol, {
        grant: dependencies.grant,
        registry: dependencies.registry,
      }),
    ).toThrow("Protocol handler registration failed");
    expect(protocol.handlers.has("onepix-template")).toBe(true);

    protocol.failAt = undefined;
    expect(() =>
      registerScopedProtocolHandlers(protocol, {
        grant: dependencies.grant,
        registry: dependencies.registry,
      }),
    ).toThrow("Protocol cleanup pending");
    expect(protocol.handlers.has("onepix-template")).toBe(true);

    const registration = registerScopedProtocolHandlers(protocol, {
      grant: dependencies.grant,
      registry: dependencies.registry,
    });
    expect(protocol.handlers.size).toBe(4);
    registration.dispose();
  });
});

describe("privileged protocol schemes", () => {
  it("deep-freezes the Electron-consumable scheme configuration", () => {
    expect(Object.isFrozen(privilegedProtocolSchemes)).toBe(true);
    for (const entry of privilegedProtocolSchemes) {
      expect(Object.getPrototypeOf(entry)).toBe(Object.prototype);
      expect(Object.isFrozen(entry)).toBe(true);
      expect(Object.getPrototypeOf(entry.privileges)).toBe(Object.prototype);
      expect(Object.isFrozen(entry.privileges)).toBe(true);
    }
  });

  it("enables Fetch only for the render host and canvas CORS only for media schemes", async () => {
    expect(privilegedProtocolSchemes).toEqual([
      {
        privileges: { secure: true, standard: true },
        scheme: "onepix",
      },
      {
        privileges: {
          secure: true,
          standard: true,
          supportFetchAPI: true,
        },
        scheme: "onepix-render",
      },
      {
        privileges: { secure: true, standard: true },
        scheme: "onepix-template",
      },
      {
        privileges: { secure: true, standard: true },
        scheme: "onepix-resource",
      },
      {
        privileges: { secure: true, standard: true, stream: true, corsEnabled: true },
        scheme: "onepix-media",
      },
      {
        privileges: { secure: true, standard: true, stream: true, corsEnabled: true },
        scheme: "onepix-project",
      },
    ]);
    for (const entry of privilegedProtocolSchemes) {
      expect(entry.privileges).not.toHaveProperty("bypassCSP");
      expect(entry.privileges).not.toHaveProperty("allowServiceWorkers");
    }
    expect(
      privilegedProtocolSchemes.find(({ scheme }) => scheme === "onepix-render")
        ?.privileges,
    ).toHaveProperty("supportFetchAPI", true);
    for (const scheme of [
      "onepix",
      "onepix-template",
      "onepix-resource",
      "onepix-media",
      "onepix-project",
    ]) {
      expect(
        privilegedProtocolSchemes.find((entry) => entry.scheme === scheme)
          ?.privileges,
      ).not.toHaveProperty("supportFetchAPI");
    }

    const source = await readFile(
      new URL("../src/main/index.ts", import.meta.url),
      "utf8",
    );
    expect(source).toContain(
      "protocol.registerSchemesAsPrivileged(privilegedProtocolSchemes)",
    );
    expect(source.indexOf("protocol.registerSchemesAsPrivileged")).toBeLessThan(
      source.indexOf("app.whenReady()"),
    );
  });
});
