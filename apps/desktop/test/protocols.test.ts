import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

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
    this.handlers.delete(scheme);
  }
}

describe("registerProtocolHandlers", () => {
  let temporaryRoot = "";
  let rendererRoot: CanonicalRoot;
  let mediaRoot: CanonicalRoot;
  let resourceRoot: CanonicalRoot;
  let protocol: FakeProtocol;
  let servedUrls: string[];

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
    await writeFile(join(media, "clip.mp4"), "media");
    await writeFile(join(resources, "poster.png"), "resource");
    rendererRoot = await canonicalizeProtocolRoot(renderer);
    mediaRoot = await canonicalizeProtocolRoot(media);
    resourceRoot = await canonicalizeProtocolRoot(resources);
    protocol = new FakeProtocol();
    servedUrls = [];
  });

  afterEach(async () => {
    await rm(temporaryRoot, { force: true, recursive: true });
  });

  function install() {
    return registerProtocolHandlers({
      fetchFile: async (url) => {
        servedUrls.push(url);
        return new Response("served", { status: 200 });
      },
      protocol,
      roots: {
        mediaRoots: new Map([["media-root", mediaRoot]]),
        rendererRoot,
        resourceRoots: new Map([["resource-root", resourceRoot]]),
      },
    });
  }

  async function request(scheme: string, url: string): Promise<Response> {
    const handler = protocol.handlers.get(scheme);
    if (handler === undefined) {
      throw new Error(`Missing protocol handler: ${scheme}`);
    }
    return handler({ url });
  }

  it("serves only canonical bundled application files", async () => {
    install();

    await expect(request("onepix", "onepix://app/index.html")).resolves.toMatchObject({
      status: 200,
    });
    await expect(
      request("onepix", "onepix://app/assets/bundle.js"),
    ).resolves.toMatchObject({ status: 200 });
    await expect(request("onepix", "onepix://app/package.json")).resolves.toMatchObject({
      status: 404,
    });

    expect(servedUrls).toEqual([
      pathToFileURL(join(rendererRoot, "index.html")).href,
      pathToFileURL(join(rendererRoot, "assets", "bundle.js")).href,
    ]);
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
    expect(servedUrls).toEqual([]);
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
    expect(servedUrls).toEqual([]);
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
});
