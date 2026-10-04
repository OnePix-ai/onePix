import { createHash } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open as openFile,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  previewRefSchema,
  type PreviewRef,
} from "@onepix/domain";

import {
  createPreviewAccessRegistry,
  createPreviewProtocolHandler,
  type ActivePreviewAccess,
} from "../src/main/protocols/preview-protocol.js";

const taskId = "task_01j00000000000000000000000";
const otherTaskId = "task_01j11111111111111111111111";
const previewId = "preview_01j00000000000000000000000";
const otherPreviewId = "preview_01j11111111111111111111111";
const png = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
);
const digest = createHash("sha256").update(png).digest("hex");

function preview(
  overrides: Partial<{
    digest: string;
    expires_at: string;
    id: string;
    task_id: string;
  }> = {},
): PreviewRef {
  return previewRefSchema.parse({
    digest,
    expires_at: "2026-07-19T00:05:00.000Z",
    id: previewId,
    schema_version: 1,
    task_id: taskId,
    ...overrides,
  });
}

describe("Renderer preview protocol", () => {
  let temporaryRoot = "";
  let tasksRoot = "";
  let now = Date.parse("2026-07-19T00:00:00.000Z");

  beforeEach(async () => {
    temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-preview-protocol-"));
    tasksRoot = await realpath(temporaryRoot);
    now = Date.parse("2026-07-19T00:00:00.000Z");
    await mkdir(join(tasksRoot, taskId, "previews"), { recursive: true });
    await writeFile(join(tasksRoot, taskId, "previews", `${digest}.png`), png);
  });

  afterEach(async () => {
    await rm(temporaryRoot, { force: true, recursive: true });
  });

  it("registers exact video bytes with bounded range playback and rejects an altered immutable source", async () => {
    const bytes=Buffer.from([0,0,0,24,102,116,121,112,105,115,111,109,0,0,0,0,109,112,52,50,0,0,0,0]);
    const sha=createHash("sha256").update(bytes).digest("hex");
    await writeFile(join(tasksRoot,taskId,"previews",`${sha}.mp4`),bytes);
    const ref=previewRefSchema.parse({...preview(),digest:sha,media_type:"video/mp4"});
    const registry=await createPreviewAccessRegistry(tasksRoot,{clock:{now:()=>new Date(now)}});
    const access=await registry.authorize(ref,taskId),url=registry.urlFor(access);
    expect(url).toBe(`onepix-media://${ref.id}/${sha}.mp4`);
    const response=await registry.respond({url,method:"GET",headers:new Headers({Range:"bytes=0-7"})});
    expect(response.status).toBe(206);expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(bytes.subarray(0,8)));
    await writeFile(join(tasksRoot,taskId,"previews",`${sha}.mp4`),Buffer.alloc(bytes.length));
    expect((await registry.respond({url,method:"GET"})).status).toBe(404);
  });

  async function setup(reference = preview(), ownerTaskId = taskId) {
    const registry = await createPreviewAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
    });
    const access = await registry.authorize(reference, ownerTaskId);
    const handler = createPreviewProtocolHandler({ registry });
    return { access, handler, registry };
  }

  function url(reference = preview()): string {
    return `onepix-media://${reference.id}/${reference.digest}.png`;
  }

  it("serves only the authorized PNG through an opaque access handle", async () => {
    const current = await setup();

    expect(Object.keys(current.access)).toEqual([]);
    expect(JSON.stringify(current.access)).toBe("{}");
    expect(current.registry.urlFor(current.access)).toBe(url());

    const response = await current.handler({ url: url() });
    const head = await current.handler({ method: "HEAD", url: url() });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(png.byteLength));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  it("binds authorization to the PreviewRef task owner and absolute expiry", async () => {
    const registry = await createPreviewAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
    });

    await expect(registry.authorize(preview(), otherTaskId)).rejects.toThrow(
      "Preview access denied",
    );
    await expect(
      registry.authorize(
        preview({ expires_at: "2026-07-19T00:05:00.001Z" }),
        taskId,
      ),
    ).rejects.toThrow("Preview access denied");
    now = Date.parse("2026-07-19T00:05:00.000Z");
    await expect(registry.authorize(preview(), taskId)).rejects.toThrow(
      "Preview access denied",
    );

    now = Date.parse("2026-07-19T00:00:00.000Z");
    const activeRegistry = await createPreviewAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
    });
    const access = await activeRegistry.authorize(preview(), taskId);
    const handler = createPreviewProtocolHandler({ registry: activeRegistry });
    now = Date.parse("2026-07-19T00:04:59.999Z");
    await expect(handler({ url: url() })).resolves.toMatchObject({
      status: 200,
    });
    now = Date.parse("2020-01-01T00:00:00.000Z");
    await expect(handler({ url: url() })).resolves.toMatchObject({
      status: 200,
    });
    now = Date.parse("2026-07-19T00:05:00.000Z");
    await expect(handler({ url: url() })).resolves.toMatchObject({
      status: 404,
    });
    expect(() => activeRegistry.urlFor(access)).toThrow(
      "Preview access denied",
    );
  });

  it.each(["expire", "revoke"] as const)(
    "rechecks %s after an in-flight file read",
    async (transition) => {
      let pauseReads = false;
      let signalReadStarted: () => void = () => undefined;
      let releaseRead: () => void = () => undefined;
      const readStarted = new Promise<void>((resolve) => {
        signalReadStarted = resolve;
      });
      const readReleased = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      const registry = await createPreviewAccessRegistry(tasksRoot, {
        clock: { now: () => new Date(now) },
        filesystem: {
          lstat,
          async open(path, flags) {
            const handle = await openFile(path, flags);
            return {
              close: () => handle.close(),
              read: async (
                buffer: Uint8Array,
                offset: number,
                length: number,
                position: number,
              ) => {
                if (pauseReads) {
                  signalReadStarted();
                  await readReleased;
                }
                const result = await handle.read(
                  buffer,
                  offset,
                  length,
                  position,
                );
                return { bytesRead: result.bytesRead };
              },
              stat: () => handle.stat(),
            };
          },
          realpath,
        },
      });
      const access = await registry.authorize(preview(), taskId);
      const handler = createPreviewProtocolHandler({ registry });
      pauseReads = true;

      const pending = handler({ url: url() });
      await readStarted;
      if (transition === "revoke") {
        registry.revoke(access);
        registry.revoke(access);
      } else {
        now = Date.parse("2026-07-19T00:05:00.000Z");
      }
      releaseRead();

      const response = await pending;
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
    },
  );

  it("turns an invalid request-time clock into a closed protocol response", async () => {
    let validClock = true;
    const registry = await createPreviewAccessRegistry(tasksRoot, {
      clock: {
        now: () =>
          validClock
            ? new Date(now)
            : new Date(Number.NaN),
      },
    });
    await registry.authorize(preview(), taskId);
    const handler = createPreviewProtocolHandler({ registry });
    validClock = false;

    const response = await handler({ url: url() });

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
  });

  it.each([
    `onepix-media://${previewId}/${"f".repeat(64)}.png`,
    `onepix-media://${otherPreviewId}/${digest}.png`,
    `onepix-media://${previewId}/${digest}`,
    `onepix-media://${previewId}/${digest}.jpg`,
    `onepix-media://${previewId}/${digest}.png/extra`,
    `onepix-media://${previewId}/${digest}.png?raw=1`,
    `onepix-media://${previewId}/${digest}.png#fragment`,
    `onepix-media://${previewId}/../${digest}.png`,
    `onepix-media://${previewId}/%2e%2e/${digest}.png`,
    `onepix-media://${previewId}/%252e%252e/${digest}.png`,
    `onepix-media://${previewId}/%2f${digest}.png`,
    `onepix-media://${previewId}/%${digest.charCodeAt(0).toString(16)}${digest.slice(1)}.png`,
    `onepix-media://${previewId}//${digest}.png`,
    `onepix-media://user@${previewId}/${digest}.png`,
    `onepix-media://${previewId}:123/${digest}.png`,
    `onepix-media://preview-01j00000000000000000000000/${digest}.png`,
  ])("fails closed for a non-exact preview URL: %s", async (candidate) => {
    const { handler } = await setup();

    const response = await handler({ url: candidate });

    expect([400, 404]).toContain(response.status);
    expect(await response.text()).toBe("");
  });

  it("does not grant a second PNG under the same task or preview authority", async () => {
    const otherPng = Uint8Array.from(png, (value, index) =>
      index === png.length - 1 ? value ^ 1 : value,
    );
    const otherDigest = createHash("sha256").update(otherPng).digest("hex");
    await writeFile(
      join(tasksRoot, taskId, "previews", `${otherDigest}.png`),
      otherPng,
    );
    const current = await setup();

    const response = await current.handler({
      url: `onepix-media://${previewId}/${otherDigest}.png`,
    });

    expect(response.status).toBe(404);
  });

  it("rejects symlink and hard-link preview targets without leaking paths", async () => {
    const target = join(tasksRoot, taskId, "previews", `${digest}.png`);
    const original = join(tasksRoot, taskId, "previews", "original.png");
    await rename(target, original);
    await symlink(original, target);
    const registry = await createPreviewAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
    });

    const symlinkError = await registry
      .authorize(preview(), taskId)
      .catch((error: unknown) => error);
    expect(symlinkError).toBeInstanceOf(Error);
    expect((symlinkError as Error).message).toBe("Preview access denied");
    expect((symlinkError as Error).message).not.toContain(tasksRoot);

    await rm(target);
    await link(original, target);
    await expect(registry.authorize(preview(), taskId)).rejects.toThrow(
      "Preview access denied",
    );
  });

  it("rejects in-place content changes and byte-identical file replacement", async () => {
    const target = join(tasksRoot, taskId, "previews", `${digest}.png`);
    const current = await setup();
    const changed = new Uint8Array(await readFile(target));
    changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
    await writeFile(target, changed);

    await expect(current.handler({ url: url() })).resolves.toMatchObject({
      status: 404,
    });

    await writeFile(target, png);
    const replacement = join(tasksRoot, taskId, "previews", "replacement.png");
    await writeFile(replacement, png);
    await rm(target);
    await rename(replacement, target);
    await expect(current.handler({ url: url() })).resolves.toMatchObject({
      status: 404,
    });
  });

  it("keeps identical digest files isolated by task and preview identity", async () => {
    await mkdir(join(tasksRoot, otherTaskId, "previews"), { recursive: true });
    await writeFile(
      join(tasksRoot, otherTaskId, "previews", `${digest}.png`),
      png,
    );
    const registry = await createPreviewAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
    });
    const first = await registry.authorize(preview(), taskId);
    const secondRef = preview({ id: otherPreviewId, task_id: otherTaskId });
    const second = await registry.authorize(secondRef, otherTaskId);
    const handler = createPreviewProtocolHandler({ registry });

    expect(registry.urlFor(first)).toBe(url());
    expect(registry.urlFor(second)).toBe(url(secondRef));
    await expect(handler({ url: url() })).resolves.toMatchObject({
      status: 200,
    });
    await expect(handler({ url: url(secondRef) })).resolves.toMatchObject({
      status: 200,
    });
    await expect(
      registry.authorize(secondRef, taskId),
    ).rejects.toThrow("Preview access denied");
  });

  it("rejects non-read methods before touching an access grant", async () => {
    const current = await setup();

    const response = await current.handler({ method: "POST", url: url() });

    expect(response.status).toBe(405);
    expect(current.registry.urlFor(current.access)).toBe(url());
  });

  it("does not accept forged opaque handles", async () => {
    const current = await setup();
    const forged = Object.freeze({}) as ActivePreviewAccess;

    expect(() => current.registry.urlFor(forged)).toThrow(
      "Preview access denied",
    );
    current.registry.revoke(forged);
    await expect(current.handler({ url: url() })).resolves.toMatchObject({
      status: 200,
    });
  });
});
