import { createHash } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  historyMediaDescriptorSchema,
  historyMediaRefSchema,
  type HistoryMediaDescriptorV1,
} from "@onepix/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createHistoryMediaAccessRegistry,
  createHistoryMediaProtocolHandler,
  type ActiveHistoryMediaAccess,
} from "../src/main/protocols/history-media-protocol.js";

const TASK_ID = "task_history_media";
const OTHER_TASK_ID = "task_history_media_other";
const HISTORY_ID = "history_media_01j00000000000000000000000";
const MP4 = Uint8Array.of(
  0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109,
  0, 0, 0, 0, 105, 115, 111, 109, 109, 112, 52, 50,
);
const PNG = Uint8Array.of(
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
);
const JPEG = Uint8Array.of(255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 255, 217);
const WEBP = Uint8Array.of(
  82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 32,
);

function descriptor(
  path: string,
  mediaType: HistoryMediaDescriptorV1["media_type"],
  bytes: Uint8Array,
  overrides: Partial<HistoryMediaDescriptorV1> = {},
): HistoryMediaDescriptorV1 {
  return historyMediaDescriptorSchema.parse({
    digest: createHash("sha256").update(bytes).digest("hex"),
    media_type: mediaType,
    path,
    purpose: mediaType.startsWith("video/") ? "final_playback" : "frame_preview",
    schema_version: 1,
    size: bytes.byteLength,
    task_id: TASK_ID,
    ...overrides,
  });
}

describe("History media protocol", () => {
  let temporaryRoot = "";
  let tasksRoot = "";
  let now = Date.parse("2026-08-04T10:00:00.000Z");

  beforeEach(async () => {
    temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-history-media-"));
    tasksRoot = await realpath(temporaryRoot);
    now = Date.parse("2026-08-04T10:00:00.000Z");
  });

  afterEach(async () => {
    await rm(temporaryRoot, { force: true, recursive: true });
  });

  async function writeArtifact(
    value: HistoryMediaDescriptorV1,
    bytes: Uint8Array,
    recordOverrides: Record<string, unknown> = {},
  ): Promise<void> {
    const target = join(tasksRoot, value.task_id, ...value.path.split("/"));
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, bytes);
    await writeFile(
      join(tasksRoot, value.task_id, "artifacts.json"),
      JSON.stringify({
        artifacts: [{
          created_at: "2026-08-04T10:00:00.000Z",
          kind: value.media_type.startsWith("video/") ? "video" : "image",
          path: value.path,
          schema_version: 1,
          sha256: value.digest,
          size: value.size,
          task_id: value.task_id,
          ...recordOverrides,
        }],
        schema_version: 1,
      }),
    );
  }

  async function setup(value: HistoryMediaDescriptorV1, bytes: Uint8Array) {
    await writeArtifact(value, bytes);
    const registry = await createHistoryMediaAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
      nextHistoryMediaId: () => HISTORY_ID,
    });
    const authorized = await registry.authorize(value);
    return {
      ...authorized,
      handler: createHistoryMediaProtocolHandler({ registry }),
      registry,
    };
  }

  it.each([
    ["video/mp4", "final/video.mp4", MP4, "mp4"],
    ["video/quicktime", "video/final.mov", Buffer.from("0000001866747970717420200000000071742020", "hex"), "mov"],
    ["image/png", "frames/000/frame.png", PNG, "png"],
    ["image/jpeg", "frames/000/frame.jpg", JPEG, "jpg"],
    ["image/webp", "frames/000/frame.webp", WEBP, "webp"],
  ] as const)(
    "issues one opaque five-minute %s reference",
    async (mediaType, path, bytes, extension) => {
      const value = descriptor(path, mediaType, bytes);
      const current = await setup(value, bytes);
      const url = `onepix-media://${HISTORY_ID}/${value.digest}.${extension}`;

      expect(Object.keys(current.access)).toEqual([]);
      expect(current.registry.urlFor(current.access)).toBe(url);
      expect(historyMediaRefSchema.parse(current.reference)).toEqual({
        digest: value.digest,
        expires_at: "2026-08-04T10:05:00.000Z",
        id: HISTORY_ID,
        media_type: mediaType,
        purpose: value.purpose,
        schema_version: 1,
        size: bytes.byteLength,
        task_id: TASK_ID,
        url,
      });
    },
  );

  it("serves exact MIME, HEAD, and bounded byte ranges", async () => {
    const value = descriptor("final/video.mp4", "video/mp4", MP4);
    const { handler, reference } = await setup(value, MP4);
    const get = await handler({ method: "GET", url: reference.url });
    const head = await handler({ method: "HEAD", url: reference.url });
    const range = await handler({
      headers: new Headers({ range: "bytes=4-11" }),
      method: "GET",
      url: reference.url,
    });

    expect(get.status).toBe(200);
    expect(get.headers.get("content-type")).toBe("video/mp4");
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(MP4);
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(MP4.byteLength));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe(`bytes 4-11/${MP4.byteLength}`);
    expect(new Uint8Array(await range.arrayBuffer())).toEqual(MP4.slice(4, 12));
  });

  it("verifies task, path, digest, size, media kind, and manifest ownership", async () => {
    const value = descriptor("frames/000/frame.png", "image/png", PNG);
    await writeArtifact(value, PNG);
    const registry = await createHistoryMediaAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
      nextHistoryMediaId: () => HISTORY_ID,
    });

    for (const candidate of [
      { ...value, task_id: OTHER_TASK_ID },
      { ...value, path: "frames/000/other.png" },
      { ...value, digest: "f".repeat(64) },
      { ...value, size: value.size - 1 },
    ]) {
      await expect(registry.authorize(candidate as HistoryMediaDescriptorV1))
        .rejects.toThrow("History media access denied");
    }
    await writeArtifact(value, PNG, { kind: "video" });
    await expect(registry.authorize(value)).rejects.toThrow(
      "History media access denied",
    );
  });

  it("rejects tampering, byte-identical replacement, symlinks, and hard links", async () => {
    const value = descriptor("frames/000/frame.png", "image/png", PNG);
    const current = await setup(value, PNG);
    const target = join(tasksRoot, TASK_ID, value.path);
    const tampered = new Uint8Array(await readFile(target));
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
    await writeFile(target, tampered);
    await expect(current.handler({ url: current.reference.url })).resolves
      .toMatchObject({ status: 404 });

    await writeFile(target, PNG);
    const replacement = join(tasksRoot, TASK_ID, "frames/000/replacement.png");
    await writeFile(replacement, PNG);
    await rm(target);
    await rename(replacement, target);
    await expect(current.handler({ url: current.reference.url })).resolves
      .toMatchObject({ status: 404 });

    const original = join(tasksRoot, TASK_ID, "frames/000/original.png");
    await rename(target, original);
    await symlink(original, target);
    const registry = await createHistoryMediaAccessRegistry(tasksRoot, {
      nextHistoryMediaId: () => HISTORY_ID,
    });
    await expect(registry.authorize(value)).rejects.toThrow(
      "History media access denied",
    );
    await rm(target);
    await link(original, target);
    await expect(registry.authorize(value)).rejects.toThrow(
      "History media access denied",
    );
  });

  it("expires, revokes one access, and revokes all accesses for a task", async () => {
    const value = descriptor("final/video.mp4", "video/mp4", MP4);
    const current = await setup(value, MP4);
    current.registry.revoke(current.access);
    current.registry.revoke(current.access);
    await expect(current.handler({ url: current.reference.url })).resolves
      .toMatchObject({ status: 404 });

    const taskScoped = await setup(value, MP4);
    taskScoped.registry.revokeTask(TASK_ID);
    await expect(taskScoped.handler({ url: taskScoped.reference.url })).resolves
      .toMatchObject({ status: 404 });

    const expiring = await setup(value, MP4);
    now += 5 * 60_000;
    await expect(expiring.handler({ url: expiring.reference.url })).resolves
      .toMatchObject({ status: 404 });
  });

  it("rejects malformed URLs, invalid ranges, writes, and forged handles", async () => {
    const value = descriptor("final/video.mp4", "video/mp4", MP4);
    const current = await setup(value, MP4);
    const forged = Object.freeze({}) as ActiveHistoryMediaAccess;

    await expect(current.handler({
      method: "POST",
      url: current.reference.url,
    })).resolves.toMatchObject({ status: 405 });
    await expect(current.handler({
      headers: new Headers({ range: "bytes=0-1,4-5" }),
      url: current.reference.url,
    })).resolves.toMatchObject({ status: 416 });
    await expect(current.handler({
      url: `${current.reference.url}?raw=1`,
    })).resolves.toMatchObject({ status: 400 });
    expect(() => current.registry.urlFor(forged)).toThrow(
      "History media access denied",
    );
    current.registry.revoke(forged);
    await expect(current.handler({ url: current.reference.url })).resolves
      .toMatchObject({ status: 200 });
  });
});
