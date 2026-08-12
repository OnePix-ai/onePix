import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProjectRepository, StoredProjectV1 } from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProjectPreviewProtocol } from "../src/main/project-preview-protocol.js";
import { privilegedProtocolSchemes } from "../src/main/protocols/index.js";

const PROJECT_ID = "project_01k00000000000000000000000";
const PREVIEW_ID = "project_preview_01k00000000000000000000000";
const PNG = Uint8Array.from(Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
));
const DIGEST = createHash("sha256").update(PNG).digest("hex");

describe("ProjectPreviewProtocol", () => {
  let temporaryRoot = "";
  let projectRoot = "";
  let target = "";
  let revision = 0;
  let now = Date.parse("2026-08-13T00:00:00.000Z");

  beforeEach(async () => {
    temporaryRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-project-preview-")));
    projectRoot = join(temporaryRoot, "project");
    await mkdir(projectRoot);
    target = join(projectRoot, "frame.png");
    await writeFile(target, PNG);
    revision = 0;
    now = Date.parse("2026-08-13T00:00:00.000Z");
  });

  afterEach(async () => {
    await rm(temporaryRoot, { force: true, recursive: true });
  });

  function project(): StoredProjectV1 {
    return Object.freeze({
      created_at: "2026-08-13T00:00:00.000Z",
      display_name: "Launch",
      project_id: PROJECT_ID,
      revision,
      root_path: projectRoot,
      schema_version: 1,
      updated_at: "2026-08-13T00:00:00.000Z",
    });
  }

  function protocol() {
    const projects: ProjectRepository = {
      create: vi.fn(),
      get: vi.fn(async () => project()),
      list: vi.fn(),
      relocate: vi.fn(),
      remove: vi.fn(),
      rename: vi.fn(),
    };
    return new ProjectPreviewProtocol({
      clock: { now: () => new Date(now) },
      globalWorkspaceRoot: join(temporaryRoot, "global"),
      nextPreviewId: () => PREVIEW_ID,
      projects,
    });
  }

  async function grant(current = protocol()) {
    const metadata = await import("node:fs/promises").then(({ lstat }) => lstat(target));
    const reference = await current.grant({
      digest: DIGEST,
      identity: { dev: metadata.dev, ino: metadata.ino, nlink: metadata.nlink, size: metadata.size },
      media_type: "image/png",
      node_id: "project_node_01k00000000000000000000000",
      relative_path: "frame.png",
      scope: { kind: "project", project_id: PROJECT_ID },
      scope_revision: 0,
      size: PNG.byteLength,
    });
    return { current, reference };
  }

  it("serves exact granted bytes with bounded media headers and no path", async () => {
    const { current, reference } = await grant();

    const response = await current.handle({ url: reference.url });
    const head = await current.handle({ method: "HEAD", url: reference.url });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
    expect(head.status).toBe(200);
    expect((await head.arrayBuffer()).byteLength).toBe(0);
    expect(JSON.stringify(reference)).not.toContain(projectRoot);
  });

  it("fails closed for wrong digest, malformed URLs, unsupported methods, and expiry", async () => {
    const { current, reference } = await grant();
    const wrongDigest = reference.url.replace(DIGEST, "f".repeat(64));

    await expect(current.handle({ url: wrongDigest })).resolves.toMatchObject({ status: 404 });
    await expect(current.handle({ url: `${reference.url}?raw=1` })).resolves.toMatchObject({ status: 400 });
    await expect(current.handle({ method: "POST", url: reference.url })).resolves.toMatchObject({ status: 405 });
    now += 5 * 60_000;
    const expired = await current.handle({ url: reference.url });
    expect(expired.status).toBe(404);
    expect(await expired.text()).toBe("");
  });

  it("revalidates project revision and byte-identical file identity replacement", async () => {
    const first = await grant();
    revision = 1;
    await expect(first.current.handle({ url: first.reference.url }))
      .resolves.toMatchObject({ status: 404 });

    revision = 0;
    const second = await grant();
    const replacement = join(projectRoot, "replacement.png");
    await writeFile(replacement, PNG);
    await rm(target);
    await rename(replacement, target);
    await expect(second.current.handle({ url: second.reference.url }))
      .resolves.toMatchObject({ status: 404 });
  });

  it("registers onepix-project as a non-navigable secure streaming scheme", () => {
    expect(ProjectPreviewProtocol.privilegedScheme).toEqual({
      privileges: { secure: true, standard: true, stream: true },
      scheme: "onepix-project",
    });
    expect(privilegedProtocolSchemes).toContainEqual(
      ProjectPreviewProtocol.privilegedScheme,
    );
  });

  it("never reuses an expired preview ID", async () => {
    const first = await grant();
    now += 5 * 60_000;
    await first.current.handle({ url: first.reference.url });
    const metadata = await import("node:fs/promises").then(({ lstat }) => lstat(target));

    await expect(first.current.grant({
      digest: DIGEST,
      identity: { dev: metadata.dev, ino: metadata.ino, nlink: metadata.nlink, size: metadata.size },
      media_type: "image/png",
      node_id: "project_node_01k00000000000000000000000",
      relative_path: "frame.png",
      scope: { kind: "project", project_id: PROJECT_ID },
      scope_revision: 0,
      size: PNG.byteLength,
    })).rejects.toThrow("Project preview unavailable");
  });

  it("rejects a granted media type that does not match the file extension", async () => {
    const mismatched = join(projectRoot, "frame.mp4");
    await writeFile(mismatched, PNG);
    const metadata = await import("node:fs/promises").then(({ lstat }) => lstat(mismatched));
    const current = protocol();

    await expect(current.grant({
      digest: DIGEST,
      identity: { dev: metadata.dev, ino: metadata.ino, nlink: metadata.nlink, size: metadata.size },
      media_type: "image/png",
      node_id: "project_node_01k00000000000000000000000",
      relative_path: "frame.mp4",
      scope: { kind: "project", project_id: PROJECT_ID },
      scope_revision: 0,
      size: PNG.byteLength,
    })).rejects.toThrow("Project preview unavailable");
  });
});
