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

import { artifactRefSchema, playbackRefSchema } from "@onepix/domain";
import { MAX_ARTIFACT_BYTES } from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createPlaybackAccessRegistry,
  createPlaybackProtocolHandler,
  type ActivePlaybackAccess,
} from "../src/main/protocols/playback-protocol.js";

const taskId = "task_01j00000000000000000000000";
const otherTaskId = "task_01j11111111111111111111111";
const playbackId = "playback_01j00000000000000000000000";
const artifactId = "art_01j00000000000000000000000";
const artifactPath = "final/video.mp4";
const mp4 = Uint8Array.of(
  0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109,
  0, 0, 0, 0, 105, 115, 111, 109, 109, 112, 52, 50,
);
const digest = createHash("sha256").update(mp4).digest("hex");
const artifact = artifactRefSchema.parse({
  digest,
  id: artifactId,
  kind: "video",
  schema_version: 1,
  task_id: taskId,
});

describe("Renderer playback protocol", () => {
  let temporaryRoot = "";
  let tasksRoot = "";
  let now = Date.parse("2026-07-27T00:00:00.000Z");

  beforeEach(async () => {
    temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-playback-protocol-"));
    tasksRoot = await realpath(temporaryRoot);
    now = Date.parse("2026-07-27T00:00:00.000Z");
    await writeArtifact();
  });

  afterEach(async () => {
    await rm(temporaryRoot, { force: true, recursive: true });
  });

  async function writeArtifact(
    bytes: Uint8Array = mp4,
    recordOverrides: Record<string, unknown> = {},
  ): Promise<void> {
    await mkdir(join(tasksRoot, taskId, "final"), { recursive: true });
    await writeFile(join(tasksRoot, taskId, artifactPath), bytes);
    await writeFile(
      join(tasksRoot, taskId, "artifacts.json"),
      JSON.stringify({
        artifacts: [{
          created_at: "2026-07-27T00:00:00.000Z",
          kind: "video",
          path: artifactPath,
          schema_version: 1,
          sha256: digest,
          size: mp4.byteLength,
          task_id: taskId,
          ...recordOverrides,
        }],
        schema_version: 1,
      }),
    );
  }

  async function setup() {
    const registry = await createPlaybackAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
      nextPlaybackId: () => playbackId,
    });
    const authorized = await registry.authorize(
      artifact,
      artifactPath,
      mp4.byteLength,
      taskId,
    );
    const handler = createPlaybackProtocolHandler({ registry });
    return { ...authorized, handler, registry };
  }

  const url = `onepix-media://${playbackId}/${digest}.mp4`;

  it("streams a MOV as QuickTime and binds its URL suffix to the verified container", async () => {
    const bytes = Buffer.from("0000001466747970717420200000000071742020", "hex");
    const path = "final/video.mov";
    const movDigest = createHash("sha256").update(bytes).digest("hex");
    await writeArtifact(bytes, { path, sha256: movDigest, size: bytes.length });
    await writeFile(join(tasksRoot, taskId, path), bytes);
    const registry = await createPlaybackAccessRegistry(tasksRoot);
    const { playback } = await registry.authorize({ ...artifact, digest: movDigest }, path, bytes.length, taskId);
    const handler = createPlaybackProtocolHandler({ registry });
    expect(playback.media_type).toBe("video/quicktime");
    const result = await handler({ method: "GET", url: playback.url });
    expect(result.headers.get("content-type")).toBe("video/quicktime");
    expect(Buffer.from(await result.arrayBuffer())).toEqual(bytes);
    expect((await handler({ method: "GET", url: playback.url.replace(/\.mov$/u, ".mp4") })).status).toBe(404);
  });

  it("returns an opaque access and exact short-lived MP4 PlaybackRef", async () => {
    const current = await setup();

    expect(Object.keys(current.access)).toEqual([]);
    expect(JSON.stringify(current.access)).toBe("{}");
    expect(current.registry.urlFor(current.access)).toBe(url);
    expect(playbackRefSchema.parse(current.playback)).toEqual({
      digest,
      expires_at: "2026-07-27T00:30:00.000Z",
      id: playbackId,
      media_type: "video/mp4",
      schema_version: 1,
      task_id: taskId,
      url,
    });
    expect(Date.parse(current.playback.expires_at) - now).toBeLessThanOrEqual(30 * 60_000);
  });

  it("serves GET, HEAD, and one bounded byte range", async () => {
    const { handler } = await setup();
    const get = await handler({ method: "GET", url });
    const head = await handler({ method: "HEAD", url });
    const range = await handler({
      headers: new Headers({ range: "bytes=4-11" }),
      method: "GET",
      url,
    });

    expect(get.status).toBe(200);
    expect(get.headers.get("content-type")).toBe("video/mp4");
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(mp4);
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(mp4.byteLength));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe(`bytes 4-11/${mp4.byteLength}`);
    expect(new Uint8Array(await range.arrayBuffer())).toEqual(mp4.slice(4, 12));
  });

  it.each([
    ["suffix", "bytes=-4", mp4.byteLength - 4, mp4.byteLength - 1],
    ["open", "bytes=4-", 4, mp4.byteLength - 1],
  ] as const)("serves one %s range", async (_name, header, start, end) => {
    const { handler } = await setup();

    const response = await handler({
      headers: new Headers({ range: header }),
      method: "GET",
      url,
    });

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range"))
      .toBe(`bytes ${start}-${end}/${mp4.byteLength}`);
    expect(response.headers.get("content-length")).toBe(String(end - start + 1));
    expect(new Uint8Array(await response.arrayBuffer()))
      .toEqual(mp4.slice(start, end + 1));
  });

  it("serves ranged HEAD metadata with an empty body", async () => {
    const { handler } = await setup();

    const response = await handler({
      headers: new Headers({ range: "bytes=4-11" }),
      method: "HEAD",
      url,
    });

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range"))
      .toBe(`bytes 4-11/${mp4.byteLength}`);
    expect(response.headers.get("content-length")).toBe("8");
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  });

  it.each([
    "bytes=999-",
    "bytes=8-2",
    "bytes=wat",
    "bytes=0-1,4-5",
    "items=0-1",
  ])("returns an exact 416 for an invalid range: %s", async (range) => {
    const { handler } = await setup();

    const response = await handler({
      headers: new Headers({ range }),
      url,
    });

    expect(response.status).toBe(416);
    expect(response.headers.get("content-range"))
      .toBe(`bytes */${mp4.byteLength}`);
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  });

  it("binds authorization and served totals to the exact expected final size", async () => {
    const registry = await createPlaybackAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
      nextPlaybackId: () => playbackId,
    });

    for (const wrongSize of [0, mp4.byteLength - 1, MAX_ARTIFACT_BYTES + 1]) {
      await expect(
        registry.authorize(artifact, artifactPath, wrongSize, taskId),
      ).rejects.toThrow("Playback access denied");
    }

    await writeArtifact(mp4, { size: mp4.byteLength - 1 });
    await expect(
      registry.authorize(artifact, artifactPath, mp4.byteLength, taskId),
    ).rejects.toThrow("Playback access denied");
  });

  it.each([
    ["owner task", artifact, artifactPath, otherTaskId],
    ["artifact task", { ...artifact, task_id: otherTaskId }, artifactPath, taskId],
    ["artifact digest", { ...artifact, digest: "f".repeat(64) }, artifactPath, taskId],
    ["artifact kind", { ...artifact, kind: "image" }, artifactPath, taskId],
    ["manifest path", artifact, "final/other.mp4", taskId],
  ])("rejects a mismatched %s", async (_name, candidate, path, owner) => {
    const registry = await createPlaybackAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
      nextPlaybackId: () => playbackId,
    });

    await expect(registry.authorize(candidate as never, path, mp4.byteLength, owner))
      .rejects.toThrow("Playback access denied");
  });

  it("rejects malformed, multi-range, tampered, expired, and revoked requests", async () => {
    const current = await setup();
    const malformed = await current.handler({
      url: `onepix-media://${playbackId}/${digest}.mp4?raw=1`,
    });
    const multiRange = await current.handler({
      headers: new Headers({ range: "bytes=0-1,4-5" }),
      url,
    });
    expect([400, 404]).toContain(malformed.status);
    expect(multiRange.status).toBe(416);

    const target = join(tasksRoot, taskId, artifactPath);
    const tampered = new Uint8Array(await readFile(target));
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
    await writeFile(target, tampered);
    await expect(current.handler({ url })).resolves.toMatchObject({ status: 404 });

    await writeFile(target, mp4);
    current.registry.revoke(current.access);
    current.registry.revoke(current.access);
    await expect(current.handler({ url })).resolves.toMatchObject({ status: 404 });

    const expiring = await setup();
    now = Date.parse("2026-07-27T00:30:00.000Z");
    await expect(expiring.handler({ url })).resolves.toMatchObject({ status: 404 });
  });

  it("rejects manifest tampering and byte-identical file replacement", async () => {
    const current = await setup();
    await writeArtifact(mp4, { kind: "image" });
    await expect(current.handler({ url })).resolves.toMatchObject({ status: 404 });

    await writeArtifact();
    const replacement = join(tasksRoot, taskId, "final", "replacement.mp4");
    await writeFile(replacement, mp4);
    await rm(join(tasksRoot, taskId, artifactPath));
    await rename(replacement, join(tasksRoot, taskId, artifactPath));
    await expect(current.handler({ url })).resolves.toMatchObject({ status: 404 });
  });

  it.each(["symlink", "hardlink", "replacement"] as const)(
    "rejects an artifacts manifest %s after authorization",
    async (transition) => {
      const current = await setup();
      const manifest = join(tasksRoot, taskId, "artifacts.json");
      const original = join(tasksRoot, taskId, "artifacts-original.json");
      const bytes = await readFile(manifest);
      await rename(manifest, original);
      if (transition === "symlink") {
        await symlink(original, manifest);
      } else if (transition === "hardlink") {
        await link(original, manifest);
      } else {
        await writeFile(manifest, bytes);
      }

      const response = await current.handler({ url });

      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
    },
  );

  it.each(["symlink", "replacement"] as const)(
    "rejects a task directory %s after authorization",
    async (transition) => {
      const current = await setup();
      const taskPath = join(tasksRoot, taskId);
      const original = join(tasksRoot, `${taskId}_original`);
      await rename(taskPath, original);
      if (transition === "symlink") {
        await symlink(original, taskPath);
      } else {
        await mkdir(join(taskPath, "final"), { recursive: true });
        await writeFile(join(taskPath, artifactPath), mp4);
        await writeFile(
          join(taskPath, "artifacts.json"),
          await readFile(join(original, "artifacts.json")),
        );
      }

      const response = await current.handler({ url });

      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
    },
  );

  it.each(["symlink", "replacement"] as const)(
    "rejects a Tasks root %s after authorization",
    async (transition) => {
      const current = await setup();
      const original = `${tasksRoot}-original`;
      await rename(tasksRoot, original);
      try {
        if (transition === "symlink") {
          await symlink(original, tasksRoot);
        } else {
          await mkdir(tasksRoot);
        }

        const response = await current.handler({ url });

        expect(response.status).toBe(404);
        expect(await response.text()).toBe("");
      } finally {
        await rm(tasksRoot, { force: true, recursive: true });
        await rename(original, tasksRoot);
      }
    },
  );

  it("rejects symlink and hard-link artifacts", async () => {
    const target = join(tasksRoot, taskId, artifactPath);
    const original = join(tasksRoot, taskId, "final", "original.mp4");
    await rename(target, original);
    await symlink(original, target);
    const registry = await createPlaybackAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
      nextPlaybackId: () => playbackId,
    });
    await expect(registry.authorize(artifact, artifactPath, mp4.byteLength, taskId))
      .rejects.toThrow("Playback access denied");

    await rm(target);
    await link(original, target);
    await expect(registry.authorize(artifact, artifactPath, mp4.byteLength, taskId))
      .rejects.toThrow("Playback access denied");
  });

  it("rejects non-read methods and forged opaque handles", async () => {
    const current = await setup();
    const forged = Object.freeze({}) as ActivePlaybackAccess;

    await expect(current.handler({ method: "POST", url })).resolves.toMatchObject({
      status: 405,
    });
    expect(() => current.registry.urlFor(forged)).toThrow("Playback access denied");
    current.registry.revoke(forged);
    await expect(current.handler({ url })).resolves.toMatchObject({ status: 200 });
  });

  it("hashes a large artifact in bounded chunks and retains only a small range", async () => {
    const largeMp4 = new Uint8Array(256 * 1_024);
    largeMp4.set(mp4);
    for (let index = mp4.byteLength; index < largeMp4.byteLength; index += 1) {
      largeMp4[index] = index % 251;
    }
    const largeDigest = createHash("sha256").update(largeMp4).digest("hex");
    const largeArtifact = artifactRefSchema.parse({
      ...artifact,
      digest: largeDigest,
    });
    await writeArtifact(largeMp4, {
      sha256: largeDigest,
      size: largeMp4.byteLength,
    });
    let maximumReadBuffer = 0;
    const registry = await createPlaybackAccessRegistry(tasksRoot, {
      clock: { now: () => new Date(now) },
      filesystem: {
        lstat,
        async open(path, flags) {
          const handle = await openFile(path, flags);
          return {
            close: () => handle.close(),
            read: async (buffer, offset, length, position) => {
              maximumReadBuffer = Math.max(maximumReadBuffer, buffer.byteLength);
              if (buffer.byteLength > 64 * 1_024 || length > 64 * 1_024) {
                throw new Error("oversized verification read");
              }
              const result = await handle.read(buffer, offset, length, position);
              return { bytesRead: result.bytesRead };
            },
            stat: () => handle.stat(),
          };
        },
        realpath,
      },
      nextPlaybackId: () => playbackId,
    });
    const authorized = await registry.authorize(
      largeArtifact,
      artifactPath,
      largeMp4.byteLength,
      taskId,
    );
    const handler = createPlaybackProtocolHandler({ registry });
    const largeUrl = registry.urlFor(authorized.access);

    const range = await handler({
      headers: new Headers({ range: "bytes=100000-100015" }),
      url: largeUrl,
    });

    expect(range.status).toBe(206);
    expect(new Uint8Array(await range.arrayBuffer()))
      .toEqual(largeMp4.slice(100000, 100016));
    expect(maximumReadBuffer).toBeLessThanOrEqual(64 * 1_024);
  });
});
