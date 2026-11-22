import {open} from "node:fs/promises";
import {NativeSourceClient} from "../../../packages/node-engine/src/internal/native-fs-guard/source-client.js";
import {testRecordLeaseResolver} from "../../../tests/support/configure-record-lease.js";
const nativeSource=new NativeSourceClient(testRecordLeaseResolver);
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
  let rootIdentity="",globalRootIdentity="";
  let now = Date.parse("2026-08-13T00:00:00.000Z");

  beforeEach(async () => {
    temporaryRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-project-preview-")));
    projectRoot = join(temporaryRoot, "project");
    await mkdir(projectRoot);
    target = join(projectRoot, "frame.png");
    await writeFile(target, PNG);
    await mkdir(join(temporaryRoot,"global"));
    rootIdentity=await nativeSource.root(projectRoot);globalRootIdentity=await nativeSource.root(join(temporaryRoot,"global"));
    revision = 0;
    now = Date.parse("2026-08-13T00:00:00.000Z");
  });

  afterEach(async () => {
    // Preserve this unit's original fixtures.
  });

  function project(): StoredProjectV1 {
    return Object.freeze({
      created_at: "2026-08-13T00:00:00.000Z",
      display_name: "Launch",
      project_id: PROJECT_ID,
      revision,
      root_path: projectRoot,root_identity:rootIdentity,
      schema_version: 1,
      updated_at: "2026-08-13T00:00:00.000Z",
    });
  }

  function protocol(overrides: Partial<ConstructorParameters<typeof ProjectPreviewProtocol>[0]> = {}) {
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
      globalWorkspaceRoot: join(temporaryRoot, "global"),nativeSource,globalRootIdentity,
      nextPreviewId: () => PREVIEW_ID,
      projects,
      ...overrides,
    });
  }

  async function nativeIdentity(){const original=await open(target,"r");try{return await nativeSource.inspect({root:projectRoot,rootIdentity,relativePath:"frame.png",kind:"file",original});}finally{await original.close();}}
  async function grant(current = protocol()) {
    const metadata = await import("node:fs/promises").then(({ lstat }) => lstat(target));
    const reference = await current.grant({
      digest: DIGEST,
      identity: { dev: metadata.dev, ino: metadata.ino, nlink: metadata.nlink, size: metadata.size },
      native_identity:await nativeIdentity(),
      media_type: "image/png",
      node_id: "project_node_01k00000000000000000000000",
      relative_path: "frame.png",
      scope: { kind: "project", project_id: PROJECT_ID },
      scope_revision: 0,
      size: PNG.byteLength,
    });
    return { current, reference };
  }

  it("resolves managed material previews independently of the project folder and rechecks their publication", async () => {
    const managedRoot = join(temporaryRoot, "tasks");
    await mkdir(join(managedRoot,"publication"), { recursive: true });
    const entry = "publication/reference.png";
    const path = join(managedRoot,entry);
    await writeFile(path, PNG);
    await rm(projectRoot, { recursive: true });
    const managedIdentity = await nativeSource.root(managedRoot);
    let available = true;
    const current = protocol();
    const material = await open(path, "r");
    try {
      const metadata = await material.stat();
      const preview = await current.grantMaterial({
        digest: DIGEST,
        identity: metadata,
        native_identity: await nativeSource.inspect({root:managedRoot,rootIdentity:managedIdentity,relativePath:entry,kind:"file",original:material}),
        media_type: "image/png",
        node_id: "project_node_01k00000000000000000000000",
        scope: {kind:"project",project_id:PROJECT_ID},
        size: PNG.length,
      }, async () => {
        if (!available) throw Error("asset_publication_missing");
        return {path:managedRoot,identity:managedIdentity,revision:0,relativePath:entry};
      });
      current.invalidateScope({kind:"project",project_id:PROJECT_ID});
      expect(await current.handle({url:preview.url}).then(response=>response.status)).toBe(200);
      available = false;
      expect(await current.handle({url:preview.url}).then(response=>response.status)).toBe(404);
    } finally {
      await material.close();
    }
  });

  it("serves bounded audio material grants with exact MIME and byte ranges",async()=>{
    const bytes=Buffer.from("RIFF0000WAVEfmt "+"x".repeat(64));const audio=join(projectRoot,"sound.wav");await writeFile(audio,bytes);const file=await open(audio,"r");
    try{const identity=await nativeSource.inspect({root:projectRoot,rootIdentity,relativePath:"sound.wav",kind:"file",original:file}),metadata=await file.stat(),current=protocol();
      const ref=await current.grant({digest:createHash("sha256").update(bytes).digest("hex"),identity:metadata,native_identity:identity,media_type:"audio/wav",node_id:"project_node_01k00000000000000000000000",relative_path:"sound.wav",scope:{kind:"project",project_id:PROJECT_ID},scope_revision:0,size:bytes.length});
      const response=await current.handle({url:ref.url});expect(response.status).toBe(200);expect(response.headers.get("content-type")).toBe("audio/wav");expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    }finally{await file.close();}
  });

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
      privileges: { secure: true, standard: true, stream: true, corsEnabled: true },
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
      native_identity:await nativeIdentity(),
      media_type: "image/png",
      node_id: "project_node_01k00000000000000000000000",
      relative_path: "frame.png",
      scope: { kind: "project", project_id: PROJECT_ID },
      scope_revision: 0,
      size: PNG.byteLength,
    })).rejects.toThrow("Project preview unavailable");
  });

  it("sweeps expired grants, enforces active caps, and rotates the recent-ID quarantine", async () => {
    const ids = [
      `project_preview_${"a".repeat(26)}`,
      `project_preview_${"b".repeat(26)}`,
      `project_preview_${"c".repeat(26)}`,
      `project_preview_${"a".repeat(26)}`,
    ];
    const current = protocol({
      maxActiveGrantsGlobal: 2,
      maxActiveGrantsPerScope: 1,
      maxRecentIds: 64,
      nextPreviewId: () => ids.shift()!,
    });
    const first = await grant(current);
    await expect(grant(current)).rejects.toThrow("Project preview unavailable");

    now += 5 * 60_000;
    const second = await grant(current);
    now += 5 * 60_000;
    const third = await grant(current);
    expect(second.reference.preview_id).toMatch(/_b{26}$/u);
    expect(third.reference.preview_id).toMatch(/_c{26}$/u);
    now += 5 * 60_000;
    const reused = await grant(current);
    expect(reused.reference.preview_id).toMatch(/_a{26}$/u);
    expect(first.reference.preview_id).toMatch(/_a{26}$/u);
  });

  it("retries duplicate live IDs but stops after a bounded number of attempts", async () => {
    const a = `project_preview_${"a".repeat(26)}`;
    const b = `project_preview_${"b".repeat(26)}`;
    const candidates = [a, a, b, ...Array.from({ length: 16 }, () => a)];
    const nextPreviewId = vi.fn(() => candidates.shift()!);
    const current = protocol({
      maxActiveGrantsPerScope: 3,
      nextPreviewId,
    });

    await grant(current);
    expect((await grant(current)).reference.preview_id).toBe(b);
    await expect(grant(current)).rejects.toThrow("Project preview unavailable");
    expect(nextPreviewId).toHaveBeenCalledTimes(19);
  });

  it("keeps issuing across substantially more than 1,024 expired ID epochs", async () => {
    let sequence = 0;
    // This stress case targets ID quarantine capacity. Native admission/replacement
    // is exercised by the other tests; avoid 2,600 redundant native processes.
    const capturedIdentity=await nativeIdentity();
    const current = protocol({
      nativeSource:{root:async()=>rootIdentity,openFile:async()=>({identity:capturedIdentity,rootIdentity,size:PNG.byteLength,sha256:DIGEST,stat:async()=>({identity:capturedIdentity,nlink:1 as const,size:PNG.byteLength,isFile:()=>true as const}),read:async(buffer,offset,length,position)=>{const bytes=PNG.subarray(position,position+length);buffer.set(bytes,offset);return{bytesRead:bytes.length};},verify:async()=>{},close:async()=>{}})},
      maxRecentIds: 8,
      nextPreviewId: () => `project_preview_${(sequence++).toString(36).padStart(26, "0")}`,
    });

    const metadata=await import("node:fs/promises").then(({lstat})=>lstat(target));
    for (let index = 0; index < 1_300; index += 1) {
      await current.grant({digest:DIGEST,identity:{dev:metadata.dev,ino:metadata.ino,nlink:metadata.nlink,size:metadata.size},native_identity:capturedIdentity,media_type:"image/png",node_id:"project_node_01k00000000000000000000000",relative_path:"frame.png",scope:{kind:"project",project_id:PROJECT_ID},scope_revision:0,size:PNG.byteLength});
      now += 5 * 60_000;
    }
    expect(sequence).toBeLessThanOrEqual(1_300 * 2);
  }, 30_000);

  it("reserves global capacity across concurrent grants", async () => {
    const ids = [
      `project_preview_${"d".repeat(26)}`,
      `project_preview_${"e".repeat(26)}`,
    ];
    const current = protocol({
      maxActiveGrantsGlobal: 1,
      maxActiveGrantsPerScope: 2,
      nextPreviewId: () => ids.shift()!,
    });

    const settled = await Promise.allSettled([grant(current), grant(current)]);
    expect(settled.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(settled.filter(({ status }) => status === "rejected")).toHaveLength(1);
  });

  it("serves valid ranges, rejects invalid ranges, and returns 404 for a stale grant with an invalid range", async () => {
    const { current, reference } = await grant();
    const partial = await current.handle({
      headers: new Headers({ range: "bytes=0-7" }),
      url: reference.url,
    });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe(`bytes 0-7/${PNG.byteLength}`);
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(PNG.subarray(0, 8));

    await expect(current.handle({
      headers: new Headers({ range: `bytes=${PNG.byteLength}-` }),
      url: reference.url,
    })).resolves.toMatchObject({ status: 416 });

    revision = 1;
    await expect(current.handle({
      headers: new Headers({ range: `bytes=${PNG.byteLength}-` }),
      url: reference.url,
    })).resolves.toMatchObject({ status: 404 });

    revision = 0;
    const fresh = await grant();
    const replacement = join(projectRoot, "range-replacement.png");
    await writeFile(replacement, PNG);
    await rm(target);
    await rename(replacement, target);
    await expect(fresh.current.handle({
      headers: new Headers({ range: `bytes=${PNG.byteLength}-` }),
      url: fresh.reference.url,
    })).resolves.toMatchObject({ status: 404 });
  });

  it("rejects a granted media type that does not match the file extension", async () => {
    const mismatched = join(projectRoot, "frame.mp4");
    await writeFile(mismatched, PNG);
    const metadata = await import("node:fs/promises").then(({ lstat }) => lstat(mismatched));
    const current = protocol();

    await expect(current.grant({
      digest: DIGEST,
      identity: { dev: metadata.dev, ino: metadata.ino, nlink: metadata.nlink, size: metadata.size },
      native_identity:await nativeIdentity(),
      media_type: "image/png",
      node_id: "project_node_01k00000000000000000000000",
      relative_path: "frame.mp4",
      scope: { kind: "project", project_id: PROJECT_ID },
      scope_revision: 0,
      size: PNG.byteLength,
    })).rejects.toThrow("Project preview unavailable");
  });
});
