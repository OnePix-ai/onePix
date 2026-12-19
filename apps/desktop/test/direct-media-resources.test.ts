import { createVerifiedMediaUploadResolver } from "../../../packages/node-engine/src/internal/utility/provider/happywan-resource.js";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { ArtifactPutRequest, ArtifactStore } from "@onepix/application";
import { DirectMediaMaterializationError } from "@onepix/provider-adapters";
import {
  createProviderMediaHttpBoundary,
} from "@onepix/provider-adapters/node/utility-media-http-boundary";
import { generationResourceRefSchema } from "@onepix/model-ports";
import type {
  DownloadHttpPort,
  MediaProcessResult,
  MediaProcessRunner,
  MediaWorkspace,
  VerifiedFfmpegRuntime,
} from "@onepix/media/node";
import { DownloadExecutionError, DownloadRequestError, TaskMediaWorkspace } from "@onepix/media/node";

import {
  createUtilityDirectMediaTaskResourceStoreAdapter,
  createUtilityDirectMediaResourceResolver,
  createUtilityDirectMediaResultMaterializer,
  createUtilityDirectSpeechAudioRetriever,
  selectUtilityDirectMediaResultMaterializerIds,
  type UtilityDirectMediaOutputRetriever,
  type UtilityDirectMediaTaskResourceStore,
} from "../src/utility/provider/direct-media-resources.js";
import {
  createVerifiedDirectMediaOutputRetriever,
} from "../src/utility/provider/workflow-resources.js";

const taskId = "task_01j00000000000000000000000";
const otherTaskId = "task_01j00000000000000000000001";
const resourceId = "res_01j00000000000000000000000";
const chunkSize = 64 * 1024;
const tinyPngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function directMediaMaterializerFor(options: {
  readonly artifactTaskId?: ArtifactPutRequest["task_id"];
  readonly probe?: () => unknown;
  readonly resolveRuntime?: () => Promise<VerifiedFfmpegRuntime>;
  readonly run?: (request: { readonly executable: string }) => Promise<MediaProcessResult>;
  readonly urlRetriever?: UtilityDirectMediaOutputRetriever;
  readonly workspaceFactory?: (utilityRoot: string, taskId: string) => Promise<MediaWorkspace>;
} = {}) {
  const utilityRoot = await mkdtemp(join(tmpdir(), "onepix-direct-media-"));
  const puts: ArtifactPutRequest[] = [];
  const executions: string[] = [];
  const artifactStore: Pick<ArtifactStore, "put"> = {
    put: vi.fn(async (input: ArtifactPutRequest) => {
      const stored = { ...input, bytes: new Uint8Array(input.bytes) };
      puts.push(stored);
      return {
        created_at: "2026-08-02T00:00:00.000Z",
        kind: stored.kind,
        path: stored.path,
        schema_version: 1 as const,
        sha256: digest(stored.bytes),
        size: stored.bytes.byteLength,
        task_id: options.artifactTaskId ?? stored.task_id,
      };
    }),
  };
  return {
    artifactStore,
    materializer: createUtilityDirectMediaResultMaterializer({
      artifactStore,
      ids: {
        nextArtifactId: () => "art_01j00000000000000000000000",
        nextCorrelationId: () => "correlation_01j00000000000000000000000",
      },
      resolveRuntime: options.resolveRuntime ?? (async () => ({} as VerifiedFfmpegRuntime)),
      supervisorFactory: (): MediaProcessRunner => ({
        run: vi.fn(async (request: Parameters<MediaProcessRunner["run"]>[0]): Promise<MediaProcessResult> => {
          executions.push(request.executable);
          if (options.run !== undefined) return options.run(request);
          if (request.executable === "ffmpeg") {
            return { exitCode: 0, ok: true, stderr: "", stdout: "" };
          }
          return {
            exitCode: 0,
            ok: true,
            stderr: "",
            stdout: JSON.stringify(options.probe?.() ?? {
              format: { duration: "1.000", format_name: "mov,mp4" },
              streams: [{
                codec_name: "h264",
                codec_type: "video",
                height: 360,
                index: 0,
                pix_fmt: "yuv420p",
                r_frame_rate: "30/1",
                width: 640,
              }],
            }),
          };
        }),
      }),
      utilityRoot,
      ...(options.urlRetriever === undefined ? {} : { urlRetriever: options.urlRetriever }),
      workspaceFactory: options.workspaceFactory ?? ((root, ownedTaskId) =>
        TaskMediaWorkspace.create(root, ownedTaskId)),
    }),
    cleanup: () => rm(utilityRoot, { force: true, recursive: true }),
    executions,
    puts,
    utilityRoot,
  };
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function resource(bytes: Uint8Array, overrides: Record<string, unknown> = {}) {
  return generationResourceRefSchema.parse({
    digest: digest(bytes),
    id: resourceId,
    schema_version: 1,
    task_id: taskId,
    ...overrides,
  });
}

function resolution(bytes: Uint8Array, overrides: Record<string, unknown> = {}) {
  return {
    bytes,
    displayName: "reference.png",
    mediaType: "image/png",
    reference: resource(bytes),
    size: bytes.byteLength,
    ...overrides,
  };
}

function resolverFor(
  resolve: UtilityDirectMediaTaskResourceStore["resolve"],
) {
  const boundary = createProviderMediaHttpBoundary();
  return {
    boundary,
    resolver: createUtilityDirectMediaResourceResolver({
      grantIssuer: boundary.grantIssuer,
      store: { resolve },
    }),
  };
}

async function readGrant(grant: { open(signal: AbortSignal): AsyncIterable<Uint8Array> }) {
  const chunks: Uint8Array[] = [];
  for await (const chunk of grant.open(new AbortController().signal)) chunks.push(chunk);
  return chunks;
}

describe("direct media task resources", () => {
  it("uses a digest-checked immutable stream for a 200 MiB HappyWan task reference", async () => {
    const block = new Uint8Array(1024*1024);
    const hash = createHash("sha256");
    for (let i=0; i<200; i++) hash.update(block);
    const ref = resource(block,{digest:hash.digest("hex")});
    const size = 200*block.length;
    const capture=vi.fn(async()=>({size,sha256:ref.digest,mediaType:"video/quicktime",displayName:"参考.mov",chunks:(async function*(){for(let i=0;i<200;i++) yield block;})()}));
    const resolve = createVerifiedMediaUploadResolver(capture, createProviderMediaHttpBoundary().grantIssuer);
    const grant = await resolve({expected_kind:"video",task_id:ref.task_id,resource:ref},new AbortController().signal);
    expect(grant).toMatchObject({size,content_type:"video/quicktime",filename:`video-${ref.digest}.mov`});
    let transferred = 0;
    for await (const chunk of grant.grant.open(new AbortController().signal)) transferred += chunk.byteLength;
    expect(transferred).toBe(size);
    expect(capture).toHaveBeenCalledTimes(2);
    await expect(resolve({expected_kind:"audio",task_id:ref.task_id,resource:ref},new AbortController().signal)).rejects.toThrow();
  });

  it("adapts a class-backed task resource store to an immutable plain boundary", async () => {
    const bytes = Uint8Array.of(1, 2, 3);
    class ClassBackedStore {
      calls = 0;

      async resolve() {
        this.calls += 1;
        return resolution(bytes);
      }
    }
    const source = new ClassBackedStore();
    const store = createUtilityDirectMediaTaskResourceStoreAdapter(source);

    expect(Object.isFrozen(store)).toBe(true);
    expect(Object.getPrototypeOf(store)).toBe(Object.prototype);
    await expect(store.resolve(resource(bytes), new AbortController().signal))
      .resolves.toEqual(resolution(bytes));
    expect(source.calls).toBe(1);
  });

  it("accepts bounded BMP resources at the provider input boundary", async () => {
    const bytes = Uint8Array.of(1, 2, 3);
    const ref = resource(bytes);
    const { resolver } = resolverFor(async () => resolution(bytes, {
      displayName: "reference.bmp",
      mediaType: "image/bmp",
      reference: ref,
    }));

    const resolved = await resolver.resolve({
      expected_kind: "image",
      resource: ref,
      task_id: taskId,
    }, new AbortController().signal);

    expect(resolved.content_type).toBe("image/bmp");
    expect(await readGrant(resolved.grant)).toEqual([bytes]);
  });

  it("rejects a forged issuer before consulting storage", () => {
    const resolve = vi.fn(async () => resolution(Uint8Array.of(1)));
    const forgedIssuer = {
      issue: vi.fn(),
    };

    expect(() => createUtilityDirectMediaResourceResolver({
      grantIssuer: forgedIssuer,
      store: { resolve },
    })).toThrow("Direct media resource resolver dependencies are invalid");
    expect(resolve).not.toHaveBeenCalled();
    expect(forgedIssuer.issue).not.toHaveBeenCalled();
  });

  it("captures the authentic store and issuer operations at construction", async () => {
    const bytes = Uint8Array.of(1, 2, 3);
    const boundary = createProviderMediaHttpBoundary();
    const originalResolve = vi.fn(async () => resolution(bytes));
    const store = { resolve: originalResolve };
    const resolver = createUtilityDirectMediaResourceResolver({
      grantIssuer: boundary.grantIssuer,
      store,
    });
    const issuerPrototype = Object.getPrototypeOf(boundary.grantIssuer) as {
      issue: (source: unknown) => unknown;
    };
    const originalIssue = issuerPrototype.issue;
    store.resolve = vi.fn(async () => {
      throw new Error("replacement store method");
    });
    issuerPrototype.issue = () => {
      throw new Error("replacement issuer method");
    };

    try {
      const resolved = await resolver.resolve({
        expected_kind: "image",
        resource: resource(bytes),
        task_id: taskId,
      }, new AbortController().signal);

      expect(originalResolve).toHaveBeenCalledTimes(1);
      expect(await readGrant(resolved.grant)).toEqual([bytes]);
    } finally {
      issuerPrototype.issue = originalIssue;
    }
  });

  it("rejects transparent proxies at every untrusted resource boundary", async () => {
    const bytes = Uint8Array.of(1, 2, 3);
    const boundary = createProviderMediaHttpBoundary();
    const store = { resolve: async () => resolution(bytes) };
    const request = {
      expected_kind: "image" as const,
      resource: resource(bytes),
      task_id: taskId,
    };

    expect(() => createUtilityDirectMediaResourceResolver(new Proxy({
      grantIssuer: boundary.grantIssuer,
      store,
    }, {}))).toThrow();
    expect(() => createUtilityDirectMediaResourceResolver({
      grantIssuer: boundary.grantIssuer,
      store: new Proxy(store, {}),
    })).toThrow();

    for (const output of [
      new Proxy(resolution(bytes), {}),
      resolution(bytes, { reference: new Proxy(resource(bytes), {}) }),
      resolution(bytes, { bytes: new Proxy(bytes, {}) }),
    ]) {
      const resolver = createUtilityDirectMediaResourceResolver({
        grantIssuer: boundary.grantIssuer,
        store: { resolve: async () => output },
      });
      await expect(resolver.resolve(request, new AbortController().signal)).rejects.toThrow(
        "Direct media resource resolution is invalid",
      );
    }
  });

  it("zeroes the private copy after an authentic post-copy digest failure", async () => {
    vi.resetModules();
    const originalFill = Uint8Array.prototype.fill;
    const filled: Uint8Array[] = [];
    Object.defineProperty(Uint8Array.prototype, "fill", {
      configurable: true,
      value: function (this: Uint8Array, value: number) {
        if (value === 0) filled.push(this);
        return Reflect.apply(originalFill, this, [value]);
      },
      writable: true,
    });

    try {
      const { createProviderMediaHttpBoundary: createBoundary } = await import(
        "@onepix/provider-adapters/node/utility-media-http-boundary"
      );
      const { createUtilityDirectMediaResourceResolver: createResolver } = await import(
        "../src/utility/provider/direct-media-resources.js"
      );
      const boundary = createBoundary();
      const expected = Uint8Array.of(1, 2, 3);
      const actual = Uint8Array.of(4, 5, 6);
      const resolver = createResolver({
        grantIssuer: boundary.grantIssuer,
        store: {
          resolve: async () => ({
            bytes: actual,
            displayName: "reference.png",
            mediaType: "image/png",
            reference: resource(expected),
            size: actual.byteLength,
          }),
        },
      });

      await expect(resolver.resolve({
        expected_kind: "image",
        resource: resource(expected),
        task_id: taskId,
      }, new AbortController().signal)).rejects.toThrow(
        "Direct media resource resolution is invalid",
      );
      expect(filled.some((value) => value.byteLength === actual.byteLength)).toBe(true);
      expect(filled.every((value) => [...value].every((byte) => byte === 0))).toBe(true);
    } finally {
      Object.defineProperty(Uint8Array.prototype, "fill", {
        configurable: true,
        value: originalFill,
        writable: true,
      });
    }
  });

  it("stops a repeatable grant after a mid-stream abort", async () => {
    const bytes = new Uint8Array(chunkSize + 1);
    bytes.fill(7);
    const { resolver } = resolverFor(async () => resolution(bytes));
    const resolved = await resolver.resolve({
      expected_kind: "image",
      resource: resource(bytes),
      task_id: taskId,
    }, new AbortController().signal);
    const controller = new AbortController();
    const iterator = resolved.grant.open(controller.signal)[Symbol.asyncIterator]();

    expect((await iterator.next()).value).toHaveLength(chunkSize);
    controller.abort(new DOMException("mid-stream", "AbortError"));
    await expect(iterator.next()).rejects.toThrow("mid-stream");
  });

  it("binds one snapshotted image request to its task and issues an authentic upload grant", async () => {
    const bytes = Uint8Array.of(1, 2, 3, 4);
    const ref = resource(bytes);
    const resolve = vi.fn(async (received, signal) => {
      expect(received).toEqual(ref);
      expect(signal).toBeInstanceOf(AbortSignal);
      return resolution(bytes);
    });
    const { resolver } = resolverFor(resolve);

    const resolved = await resolver.resolve({
      expected_kind: "image",
      resource: ref,
      task_id: taskId,
    }, new AbortController().signal);

    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolved).toMatchObject({
      content_type: "image/png",
      filename: "reference.png",
      size: 4,
    });
    expect(await readGrant(resolved.grant)).toEqual([Uint8Array.of(1, 2, 3, 4)]);
    expect(Object.isFrozen(resolved.grant)).toBe(true);
    expect(JSON.stringify(resolved)).not.toContain("1,2,3,4");
  });

  it.each([
    ["前赤壁赋-宽舟鸟瞰补镜-道具修正首帧.png", "image", "image/png", "png"],
    ["说话人 甲.录音", "audio", "audio/mpeg", "mp3"],
    ["百炼转写 样本.flac", "audio", "audio/flac", "flac"],
    ["百炼转写 样本.ogg", "audio", "audio/ogg", "ogg"],
    ["镜头二.素材", "video", "video/quicktime", "mov"],
  ] as const)("issues a transport filename for the local display name %s", async (displayName, kind, mediaType, extension) => {
    const bytes = Uint8Array.of(1, 2, 3, 4);
    const ref = resource(bytes);
    const source = Object.freeze(resolution(bytes, { displayName, mediaType }));
    const { resolver } = resolverFor(async () => source);

    const result = await resolver.resolve({
      expected_kind: kind,
      resource: ref,
      task_id: taskId,
    }, new AbortController().signal);

    const filename = `${kind}-${ref.digest}.${extension}`;
    expect(result.filename).toBe(filename);
    expect(result.grant.filename).toBe(filename);
    expect(await readGrant(result.grant)).toEqual([bytes]);
    expect(source.displayName).toBe(displayName);
  });

  it("rejects a wrong expected kind and resolves an exact audio resource", async () => {
    const bytes = Uint8Array.of(1, 2, 3, 4);
    const ref = resource(bytes);
    const { resolver } = resolverFor(async () => resolution(bytes, {
      displayName: "voice.wav",
      mediaType: "audio/wav",
    }));

    await expect(resolver.resolve({
      expected_kind: "video",
      resource: ref,
      task_id: taskId,
    }, new AbortController().signal)).rejects.toThrow(
      "Direct media resource resolution is invalid",
    );

    const resolved = await resolver.resolve({
      expected_kind: "audio",
      resource: ref,
      task_id: taskId,
    }, new AbortController().signal);
    expect(resolved).toMatchObject({
      content_type: "audio/wav",
      filename: "voice.wav",
      size: bytes.byteLength,
    });
    expect(await readGrant(resolved.grant)).toEqual([bytes]);
  });

  it("rejects a cross-task request before consulting storage", async () => {
    const bytes = Uint8Array.of(1);
    const resolve = vi.fn(async () => resolution(bytes));
    const { resolver } = resolverFor(resolve);

    await expect(resolver.resolve({
      expected_kind: "image",
      resource: resource(bytes),
      task_id: otherTaskId,
    }, new AbortController().signal)).rejects.toThrow("Direct media resource resolution is invalid");
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong returned task", (bytes: Uint8Array) => resolution(bytes, {
      reference: resource(bytes, { task_id: otherTaskId }),
    })],
    ["wrong returned id", (bytes: Uint8Array) => resolution(bytes, {
      reference: resource(bytes, { id: "res_01j00000000000000000000001" }),
    })],
    ["wrong returned schema", (bytes: Uint8Array) => resolution(bytes, {
      reference: resource(bytes, { schema_version: 2 }),
    })],
    ["wrong returned digest", (bytes: Uint8Array) => resolution(bytes, {
      reference: resource(bytes, { digest: "f".repeat(64) }),
    })],
    ["wrong byte digest", (bytes: Uint8Array) => resolution(Uint8Array.of(9, 9, 9), {
      reference: resource(bytes),
      size: 3,
    })],
    ["wrong declared size", (bytes: Uint8Array) => resolution(bytes, { size: bytes.byteLength + 1 })],
    ["empty bytes", (_bytes: Uint8Array) => resolution(new Uint8Array())],
    ["unsafe filename", (bytes: Uint8Array) => resolution(bytes, { displayName: "../secret.png" })],
    ["wrong MIME kind", (bytes: Uint8Array) => resolution(bytes, { mediaType: "video/mp4" })],
    ["MIME parameters", (bytes: Uint8Array) => resolution(bytes, { mediaType: "image/png; charset=utf-8" })],
    ["overlarge image", (_bytes: Uint8Array) => {
      const oversized = new Uint8Array(20 * 1024 * 1024 + 1);
      return resolution(oversized);
    }],
  ])("rejects %s without leaking resource details", async (_label, makeResolution) => {
    const bytes = Uint8Array.of(1, 2, 3);
    const { resolver } = resolverFor(async () => makeResolution(bytes));

    const error = await resolver.resolve({
      expected_kind: "image",
      resource: resource(bytes),
      task_id: taskId,
    }, new AbortController().signal).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(TypeError);
    expect(String(error)).toBe("TypeError: Direct media resource resolution is invalid");
    expect(JSON.stringify(error)).not.toContain("reference.png");
    expect(String(error)).not.toContain(digest(bytes));
  });

  it("rejects a video one byte over the provider limit when every other field is valid", async () => {
    const oversized = new Uint8Array(128 * 1024 * 1024 + 1);
    const ref = resource(oversized);
    const resolve = vi.fn(async (received, signal) => {
      expect(received).toEqual(ref);
      expect(signal).toBeInstanceOf(AbortSignal);
      return {
        bytes: oversized,
        displayName: "reference.mp4",
        mediaType: "video/mp4",
        reference: ref,
        size: oversized.byteLength,
      };
    });
    const { resolver } = resolverFor(resolve);

    await expect(resolver.resolve({
      expected_kind: "video",
      resource: ref,
      task_id: taskId,
    }, new AbortController().signal)).rejects.toThrow(
      "Direct media resource resolution is invalid",
    );
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["image", 16 * 1024 * 1024, "image/png", "reference.png"],
    ["video", 16 * 1024 * 1024, "video/mp4", "reference.mp4"],
  ] as const)("accepts the exact %s byte limit", async (kind, size, mediaType, displayName) => {
    const bytes = new Uint8Array(size);
    const ref = resource(bytes);
    const { resolver } = resolverFor(async () => ({
      bytes,
      displayName,
      mediaType,
      reference: ref,
      size,
    }));

    const resolved = await resolver.resolve({
      expected_kind: kind,
      resource: ref,
      task_id: taskId,
    }, new AbortController().signal);

    expect(resolved.size).toBe(size);
    expect(resolved.content_type).toBe(mediaType);
  });

  it("rejects accessors, hostile proxies, and non-plain store outputs", async () => {
    const bytes = Uint8Array.of(7, 8, 9);
    const accessor = resolution(bytes) as Record<string, unknown>;
    Object.defineProperty(accessor, "size", {
      enumerable: true,
      get() { return bytes.byteLength; },
    });
    const proxied = new Proxy(resolution(bytes), {
      getOwnPropertyDescriptor(target, key) {
        if (key === "bytes") throw new Error("proxy trap");
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    const inherited = Object.assign(Object.create({ inherited: true }), resolution(bytes));

    for (const output of [accessor, proxied, inherited]) {
      const { resolver } = resolverFor(async () => output as ReturnType<typeof resolution>);
      await expect(resolver.resolve({
        expected_kind: "image",
        resource: resource(bytes),
        task_id: taskId,
      }, new AbortController().signal)).rejects.toThrow("Direct media resource resolution is invalid");
    }
  });

  it("copies verified bytes so post-resolution mutation cannot change repeated grant opens", async () => {
    const bytes = new Uint8Array(chunkSize + 3);
    bytes.fill(11);
    const { resolver } = resolverFor(async () => resolution(bytes));
    const resolved = await resolver.resolve({
      expected_kind: "image",
      resource: resource(bytes),
      task_id: taskId,
    }, new AbortController().signal);
    bytes.fill(99);

    const first = await readGrant(resolved.grant);
    first[0]!.fill(55);
    const second = await readGrant(resolved.grant);

    expect(first.map((chunk) => chunk.byteLength)).toEqual([chunkSize, 3]);
    expect(second.map((chunk) => chunk.byteLength)).toEqual([chunkSize, 3]);
    expect(second[0]![0]).toBe(11);
    expect(second[1]![0]).toBe(11);
  });

  it("is abort-aware before storage, while storage is pending, and while opening a grant", async () => {
    const bytes = Uint8Array.of(1, 2, 3);
    const before = new AbortController();
    before.abort(new DOMException("stop", "AbortError"));
    const skipped = vi.fn(async () => resolution(bytes));
    const skippedResolver = resolverFor(skipped).resolver;
    await expect(skippedResolver.resolve({
      expected_kind: "image",
      resource: resource(bytes),
      task_id: taskId,
    }, before.signal)).rejects.toThrow("stop");
    expect(skipped).not.toHaveBeenCalled();

    let rejectLate!: (reason: unknown) => void;
    const pending = new Promise<ReturnType<typeof resolution>>((_resolve, reject) => {
      rejectLate = reject;
    });
    const during = new AbortController();
    const { resolver } = resolverFor(async () => pending);
    const resolving = resolver.resolve({
      expected_kind: "image",
      resource: resource(bytes),
      task_id: taskId,
    }, during.signal);
    during.abort(new DOMException("cancelled", "AbortError"));
    await expect(resolving).rejects.toThrow("cancelled");
    rejectLate(new Error("late storage failure"));
    await Promise.resolve();

    const resolved = await resolverFor(async () => resolution(bytes)).resolver.resolve({
      expected_kind: "image",
      resource: resource(bytes),
      task_id: taskId,
    }, new AbortController().signal);
    const opening = new AbortController();
    opening.abort(new DOMException("open cancelled", "AbortError"));
    const iterator = resolved.grant.open(opening.signal)[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toThrow("open cancelled");
  });
});

describe("direct media result materialization", () => {
  it("narrows a shared ID authority to the exact materializer capability", () => {
    const shared = {
      nextArtifactId: vi.fn(() => "art_01j00000000000000000000000"),
      nextCorrelationId: vi.fn(() => "correlation_01j00000000000000000000000"),
      nextExternalTaskRef: vi.fn(() => "external-private"),
      nextRenderRequestId: vi.fn(() => "render-private"),
    };

    const ids = selectUtilityDirectMediaResultMaterializerIds(shared);

    expect(Object.keys(ids)).toEqual(["nextArtifactId", "nextCorrelationId"]);
    expect(ids.nextArtifactId()).toBe("art_01j00000000000000000000000");
    expect(ids.nextCorrelationId()).toBe("correlation_01j00000000000000000000000");
    expect(shared.nextExternalTaskRef).not.toHaveBeenCalled();
    expect(shared.nextRenderRequestId).not.toHaveBeenCalled();
  });

  it("binds URL retrieval to the exact direct-media output policy", async () => {
    const utilityRoot = await mkdtemp(join(tmpdir(), "onepix-direct-output-retriever-"));
    const requests: Parameters<DownloadHttpPort["request"]>[0][] = [];
    const request = vi.fn<DownloadHttpPort["request"]>(async (input) => {
      requests.push(input);
      const audio = input.requestTarget.startsWith("/speech.mp3");
      return Object.freeze({
        body: Object.freeze({
          async *[Symbol.asyncIterator]() {
            yield audio
              ? Uint8Array.of(0x49, 0x44, 0x33, 0x04)
              : new Uint8Array(Buffer.from(tinyPngBase64, "base64"));
          },
        }),
        cancel: vi.fn(),
        connectedAddress: "93.184.216.34",
        connectedFamily: "IPv4" as const,
        rawHeaders: Object.freeze([
          Object.freeze(["content-type", audio ? "audio/mpeg" : "image/png"] as const),
        ]),
        status: 200,
      });
    });
    const retriever = createVerifiedDirectMediaOutputRetriever({
      http: { request },
      outputPolicy: {
        endpoint_origin: "https://media.example.test",
        policy_id: "same-origin",
        result_origins: [],
      },
      resolver: {
        async resolve() {
          return Object.freeze(["93.184.216.34"]);
        },
      },
      utilityRoot,
    });

    try {
      const retrieved = await retriever.retrieve({
        expected_kind: "image",
        source: "https://media.example.test/result.png?signature=private",
      }, {
        correlation_id: "correlation_01j00000000000000000000000",
        signal: new AbortController().signal,
        task_id: taskId,
      });

      expect(Buffer.from(retrieved.bytes).toString("base64")).toBe(tinyPngBase64);
      expect(retrieved.mime_type).toBe("image/png");
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        addresses: ["93.184.216.34"],
        automaticRedirects: false,
        hostname: "media.example.test",
        requestTarget: "/result.png?signature=private",
      });

      const speechRetriever = createUtilityDirectSpeechAudioRetriever(retriever);
      const speech = await speechRetriever.retrieve({
        correlation_id: "correlation_01j00000000000000000000000",
        source: "https://media.example.test/speech.mp3?signature=private",
        task_id: taskId,
      }, new AbortController().signal);
      expect(speech.mime_type).toBe("audio/mpeg");
      expect(speech.bytes).toEqual(Uint8Array.of(0x49, 0x44, 0x33, 0x04));
      speech.bytes.fill(0);

      await expect(retriever.retrieve({
        expected_kind: "image",
        source: "https://evil.example.test/result.png?signature=secret",
      }, {
        correlation_id: "correlation_01j00000000000000000000000",
        signal: new AbortController().signal,
        task_id: taskId,
      })).rejects.toMatchObject({
        diagnostic: { code: "DOWNLOAD_POLICY_DENIED" },
      });
      expect(request).toHaveBeenCalledTimes(2);
      retrieved.bytes.fill(0);
    } finally {
      await rm(utilityRoot, { force: true, recursive: true });
    }
  });

  it.each([
    ["transport", "download-unavailable"],
    ["stream", "download-unavailable"],
    [503, "download-unavailable"],
    [403, "download-policy-denied"],
    [200, "output-invalid"],
  ] as const)("distinguishes a video result transfer failure from unsafe or invalid data (%s)", async (status, kind) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-video-transfer-"));
    const retriever = createVerifiedDirectMediaOutputRetriever({
      http: {
        async request() {
          if (status === "transport") throw new DownloadRequestError("transport", "private");
          return {
            status: status === "stream" ? 200 : status,
            connectedAddress: "93.184.216.34",
            connectedFamily: "IPv4" as const,
            rawHeaders: [["content-type", status === "stream" ? "video/mp4" : "text/html"]] as const,
            body: {
              async *[Symbol.asyncIterator]() {
                yield new Uint8Array([1, 2]);
                if (status === "stream") throw new DownloadRequestError("transport", "private");
              },
            },
            cancel: vi.fn(),
          };
        },
      },
      outputPolicy: { endpoint_origin: "https://media.example.test", policy_id: "same-origin", result_origins: [] },
      resolver: { async resolve() { return ["93.184.216.34"]; } },
      utilityRoot: root,
    });
    const fixture = await directMediaMaterializerFor({ urlRetriever: retriever });
    try {
      await expect(fixture.materializer.materialize({
        expected_kind: "video", task_id: taskId,
        source: { kind: "url", url: "https://media.example.test/movie.mp4?signature=secret" },
      }, new AbortController().signal)).rejects.toMatchObject({ kind });
      expect(fixture.puts).toEqual([]);
      expect(fixture.executions).toEqual([]);
    } finally {
      await fixture.cleanup();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("materializes strict Base64 PNG output with trusted dimensions", async () => {
    const fixture = await directMediaMaterializerFor();
    try {
      const result = await fixture.materializer.materialize({
        expected_kind: "image",
        source: { data: tinyPngBase64, kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal);

      expect(result).toMatchObject({
        artifact: {
          id: "art_01j00000000000000000000000",
          kind: "image",
          task_id: taskId,
        },
        height: 1,
        kind: "image",
        mime_type: "image/png",
        task_id: taskId,
        width: 1,
      });
      expect(fixture.executions).toEqual(["ffmpeg"]);
      expect(fixture.puts).toHaveLength(1);
    } finally {
      await fixture.cleanup();
    }
  });

  it("materializes Base64 MP4 output with ffprobe-derived metadata", async () => {
    const fixture = await directMediaMaterializerFor();
    try {
      const source = await readFile(new URL("../../../tests/fixtures/media/input.mp4", import.meta.url));
      const result = await fixture.materializer.materialize({
        expected_kind: "video",
        source: { data: source.toString("base64"), kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal);

      expect(result).toMatchObject({
        height: 360,
        kind: "video",
        mime_type: "video/mp4",
        task_id: taskId,
        width: 640,
      });
      if (result.kind !== "video") throw new Error("Expected video materialization");
      expect(result.duration_seconds).toBe(1);
      expect(fixture.executions).toEqual(["ffprobe"]);
      expect(fixture.artifactStore.put).toHaveBeenCalledTimes(1);
    } finally {
      await fixture.cleanup();
    }
  });

  it("materializes a URL output only after bounded retrieval and local byte verification", async () => {
    const retrieve = vi.fn<UtilityDirectMediaOutputRetriever["retrieve"]>(async (request, context) => {
      expect(request).toEqual({
        expected_kind: "image",
        source: "https://media.example.test/signed.png?token=private",
      });
      expect(context).toMatchObject({ task_id: taskId });
      expect(context.correlation_id).toMatch(/^correlation_/u);
      expect(context.signal).toBeInstanceOf(AbortSignal);
      return Object.freeze({
        bytes: new Uint8Array(Buffer.from(tinyPngBase64, "base64")),
        mime_type: "image/png" as const,
      });
    });
    const fixture = await directMediaMaterializerFor({
      urlRetriever: Object.freeze({ retrieve }),
    });
    try {
      const result = await fixture.materializer.materialize({
        expected_kind: "image",
        source: {
          kind: "url",
          url: "https://media.example.test/signed.png?token=private",
        },
        task_id: taskId,
      }, new AbortController().signal);

      expect(result).toMatchObject({
        height: 1,
        kind: "image",
        mime_type: "image/png",
        task_id: taskId,
        width: 1,
      });
      expect(retrieve).toHaveBeenCalledTimes(1);
      expect(fixture.executions).toEqual(["ffmpeg"]);
      expect(fixture.puts).toHaveLength(1);
    } finally {
      await fixture.cleanup();
    }
  });

  it.each([
    ["DOWNLOAD_POLICY_DENIED", "download-policy-denied"],
    ["DOWNLOAD_INTEGRITY_FAILED", "download-integrity"],
    ["MEDIA_TIMEOUT", "download-timeout"],
    ["MEDIA_PROCESS_FAILED", "download-unavailable"],
  ] as const)("preserves safe URL retrieval failure class %s", async (code, kind) => {
    const fixture = await directMediaMaterializerFor({
      urlRetriever: Object.freeze({
        async retrieve() {
          throw new DownloadExecutionError({
            code,
            correlation_id: "correlation_01j00000000000000000000000",
            detail: "private retrieval detail",
            retryable: false,
            stage: "download",
          });
        },
      }),
    });
    try {
      const error = await fixture.materializer.materialize({
        expected_kind: "image",
        source: { kind: "url", url: "https://media.example.test/result.png?signature=private" },
        task_id: taskId,
      }, new AbortController().signal).catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(DirectMediaMaterializationError);
      expect(error).toMatchObject({ kind });
      expect(String(error)).not.toContain("private retrieval detail");
      expect(String(error)).not.toContain("signature=private");
      expect(fixture.executions).toEqual([]);
      expect(fixture.puts).toEqual([]);
    } finally {
      await fixture.cleanup();
    }
  });

  it("rejects URL response MIME disagreement before probing or publication", async () => {
    const sourceBytes = new Uint8Array(Buffer.from(tinyPngBase64, "base64"));
    const fixture = await directMediaMaterializerFor({
      urlRetriever: Object.freeze({
        async retrieve() {
          return Object.freeze({ bytes: sourceBytes, mime_type: "image/jpeg" as const });
        },
      }),
    });
    try {
      const error = await fixture.materializer.materialize({
        expected_kind: "image",
        source: {
          kind: "url",
          url: "https://media.example.test/result.png?signature=private",
        },
        task_id: taskId,
      }, new AbortController().signal).catch((reason: unknown) => reason);

      expect(String(error)).toBe("TypeError: Direct media result materialization is invalid");
      expect(String(error)).not.toContain("signature=private");
      expect(fixture.executions).toEqual([]);
      expect(fixture.puts).toEqual([]);
      expect([...sourceBytes]).toEqual(new Array(sourceBytes.byteLength).fill(0));
    } finally {
      await fixture.cleanup();
    }
  });

  it("preserves the safe local verification failure class", async () => {
    const fixture = await directMediaMaterializerFor({
      run: async () => ({
        diagnostic: {
          code: "MEDIA_PROCESS_FAILED",
          correlation_id: "correlation_01j00000000000000000000000",
          detail: "private ffmpeg output",
          retryable: false,
          stage: "media",
        },
        ok: false,
      }),
    });
    try {
      const error = await fixture.materializer.materialize({
        expected_kind: "image",
        source: { data: tinyPngBase64, kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal).catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(DirectMediaMaterializationError);
      expect(error).toMatchObject({ kind: "verification-decode-failed" });
      expect(String(error)).not.toContain("private ffmpeg output");
      expect(fixture.puts).toEqual([]);
    } finally {
      await fixture.cleanup();
    }
  });

  it("keeps BMP excluded from generated image output MIME validation", async () => {
    const sourceBytes = new Uint8Array(Buffer.from(tinyPngBase64, "base64"));
    const fixture = await directMediaMaterializerFor({
      urlRetriever: Object.freeze({
        async retrieve() {
          return Object.freeze({ bytes: sourceBytes, mime_type: "image/bmp" }) as never;
        },
      }),
    });
    try {
      await expect(fixture.materializer.materialize({
        expected_kind: "image",
        source: {
          kind: "url",
          url: "https://media.example.test/result.bmp?signature=private",
        },
        task_id: taskId,
      }, new AbortController().signal)).rejects.toThrow(
        "Direct media result materialization is invalid",
      );

      expect(fixture.executions).toEqual([]);
      expect(fixture.puts).toEqual([]);
      expect([...sourceBytes]).toEqual(new Array(sourceBytes.byteLength).fill(0));
    } finally {
      await fixture.cleanup();
    }
  });

  it("zeroes a URL retrieval that fulfills after cancellation", async () => {
    let resolveRetrieval!: (value: {
      readonly bytes: Uint8Array;
      readonly mime_type: "image/png";
    }) => void;
    const pending = new Promise<{
      readonly bytes: Uint8Array;
      readonly mime_type: "image/png";
    }>((resolve) => {
      resolveRetrieval = resolve;
    });
    let retrievalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      retrievalStarted = resolve;
    });
    const fixture = await directMediaMaterializerFor({
      urlRetriever: Object.freeze({
        retrieve() {
          retrievalStarted();
          return pending;
        },
      }),
    });
    const lateBytes = new Uint8Array(Buffer.from(tinyPngBase64, "base64"));
    const controller = new AbortController();
    try {
      const operation = fixture.materializer.materialize({
        expected_kind: "image",
        source: { kind: "url", url: "https://media.example.test/result.png" },
        task_id: taskId,
      }, controller.signal);
      await started;
      controller.abort(new DOMException("stop", "AbortError"));
      await expect(operation).rejects.toThrow("stop");
      resolveRetrieval({ bytes: lateBytes, mime_type: "image/png" });
      await Promise.resolve();
      await Promise.resolve();

      expect([...lateBytes]).toEqual(new Array(lateBytes.byteLength).fill(0));
      expect(fixture.executions).toEqual([]);
      expect(fixture.puts).toEqual([]);
    } finally {
      resolveRetrieval({ bytes: lateBytes, mime_type: "image/png" });
      await fixture.cleanup();
    }
  });

  it.each([
    ["a URL source without a retriever", { kind: "url", url: "https://media.example.test/signed?token=secret" }],
    ["a data URL", { data: `data:image/png;base64,${tinyPngBase64}`, kind: "base64" }],
    ["whitespace", { data: `${tinyPngBase64}\n`, kind: "base64" }],
    ["alternate Base64 pad bits", { data: "AR==", kind: "base64" }],
    ["empty Base64", { data: "", kind: "base64" }],
  ])("rejects %s without publishing or leaking source data", async (_label, source) => {
    const fixture = await directMediaMaterializerFor();
    try {
      const error = await fixture.materializer.materialize({
        expected_kind: "image",
        source,
        task_id: taskId,
      } as never, new AbortController().signal).catch((reason: unknown) => reason);

      expect(String(error)).toBe("TypeError: Direct media result materialization is invalid");
      expect(String(error)).not.toContain("token=secret");
      expect(String(error)).not.toContain(tinyPngBase64);
      expect(fixture.puts).toEqual([]);
      expect(fixture.executions).toEqual([]);
    } finally {
      await fixture.cleanup();
    }
  });

  it("bounds oversized Base64 before decoding or creating staging", async () => {
    const fixture = await directMediaMaterializerFor();
    const originalFill = Buffer.prototype.fill;
    let decodedBufferZeroes = 0;
    try {
      const oversized = Buffer.alloc(20 * 1024 * 1024 + 1).toString("base64");
      Object.defineProperty(Buffer.prototype, "fill", {
        configurable: true,
        value: function (
          this: Buffer,
          value: string | number | Uint8Array,
          ...args: unknown[]
        ): Buffer {
          if (value === 0) decodedBufferZeroes += 1;
          return Reflect.apply(originalFill, this, [value, ...args]) as Buffer;
        },
        writable: true,
      });
      await expect(fixture.materializer.materialize({
        expected_kind: "image",
        source: { data: oversized, kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal)).rejects.toThrow("Direct media result materialization is invalid");
      expect(fixture.executions).toEqual([]);
      expect(fixture.puts).toEqual([]);
      expect(await readdir(fixture.utilityRoot)).toEqual([]);
      expect(decodedBufferZeroes).toBe(0);
    } finally {
      Object.defineProperty(Buffer.prototype, "fill", {
        configurable: true,
        value: originalFill,
        writable: true,
      });
      await fixture.cleanup();
    }
  });

  it("decodes schema-canonical Base64 without re-encoding the full decoded buffer", async () => {
    const fixture = await directMediaMaterializerFor();
    const originalToString = Buffer.prototype.toString;
    let fullBase64Encodes = 0;
    Object.defineProperty(Buffer.prototype, "toString", {
      configurable: true,
      value: function (
        this: Buffer,
        encoding?: BufferEncoding,
        start?: number,
        end?: number,
      ): string {
        if (encoding === "base64") fullBase64Encodes += 1;
        return Reflect.apply(originalToString, this, [encoding, start, end]);
      },
      writable: true,
    });

    try {
      await fixture.materializer.materialize({
        expected_kind: "image",
        source: { data: tinyPngBase64, kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal);
      expect(fullBase64Encodes).toBe(0);
    } finally {
      Object.defineProperty(Buffer.prototype, "toString", {
        configurable: true,
        value: originalToString,
        writable: true,
      });
      await fixture.cleanup();
    }
  });

  it("derives exact decoded lengths from canonical Base64 padding before decoder allocation", async () => {
    type DecodedBase64Length = (value: string) => number;
    const module = await import("../src/utility/provider/direct-media-resources.js") as unknown as {
      readonly decodedBase64Length?: DecodedBase64Length;
    };
    const decodedBase64Length = module.decodedBase64Length;

    expect(decodedBase64Length).toBeTypeOf("function");
    if (decodedBase64Length === undefined) return;
    expect(decodedBase64Length("AQ==")).toBe(1);
    expect(decodedBase64Length("AQI=")).toBe(2);
    expect(decodedBase64Length("AQID")).toBe(3);
  });

  it("rejects wrong kinds, corrupt probes, hostile input, and cross-task publication", async () => {
    const pngAsVideo = await directMediaMaterializerFor();
    const badProbe = await directMediaMaterializerFor({
      probe: () => ({ format: { duration: "1", format_name: "mov,mp4" }, streams: [] }),
    });
    const crossTask = await directMediaMaterializerFor({ artifactTaskId: otherTaskId });
    try {
      await expect(pngAsVideo.materializer.materialize({
        expected_kind: "video",
        source: { data: tinyPngBase64, kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal)).rejects.toThrow("Direct media result materialization is invalid");
      expect(pngAsVideo.puts).toEqual([]);

      await expect(pngAsVideo.materializer.materialize({
        expected_kind: "image",
        source: { data: tinyPngBase64.slice(0, -4), kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal)).rejects.toThrow("Direct media result materialization is invalid");

      const source = await readFile(new URL("../../../tests/fixtures/media/input.mp4", import.meta.url));
      await expect(badProbe.materializer.materialize({
        expected_kind: "video",
        source: { data: source.subarray(0, 16).toString("base64"), kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal)).rejects.toThrow("Direct media result materialization is invalid");
      expect(badProbe.puts).toEqual([]);

      await expect(crossTask.materializer.materialize({
        expected_kind: "image",
        source: { data: tinyPngBase64, kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal)).rejects.toThrow("Direct media result materialization is invalid");
      expect(crossTask.puts).toHaveLength(1);

      const hostile = new Proxy({
        expected_kind: "image",
        source: { data: tinyPngBase64, kind: "base64" },
        task_id: taskId,
      }, {});
      await expect(pngAsVideo.materializer.materialize(hostile as never, new AbortController().signal))
        .rejects.toThrow("Direct media result materialization is invalid");

      const accessor = {
        expected_kind: "image",
        task_id: taskId,
      } as Record<string, unknown>;
      Object.defineProperty(accessor, "source", {
        enumerable: true,
        get: () => ({ data: tinyPngBase64, kind: "base64" }),
      });
      await expect(pngAsVideo.materializer.materialize(accessor as never, new AbortController().signal))
        .rejects.toThrow("Direct media result materialization is invalid");
    } finally {
      await Promise.all([pngAsVideo.cleanup(), badProbe.cleanup(), crossTask.cleanup()]);
    }
  });

  it("uses isolated staging and removes it after success, verification failure, and abort", async () => {
    let rejectRuntime!: (reason: unknown) => void;
    const pendingRuntime = new Promise<VerifiedFfmpegRuntime>((_resolve, reject) => { rejectRuntime = reject; });
    let runtimeStarted!: () => void;
    const runtimeStartedPromise = new Promise<void>((resolve) => { runtimeStarted = resolve; });
    const stagingRoots: string[] = [];
    const success = await directMediaMaterializerFor({
      workspaceFactory: async (utilityRoot, ownedTaskId) => {
        const workspace = await TaskMediaWorkspace.create(utilityRoot, ownedTaskId);
        stagingRoots.push(workspace.root);
        return workspace;
      },
    });
    const failure = await directMediaMaterializerFor({
      probe: () => ({ format: { duration: "0", format_name: "mov,mp4" }, streams: [] }),
    });
    const aborted = await directMediaMaterializerFor({
      resolveRuntime: () => {
        runtimeStarted();
        return pendingRuntime;
      },
    });
    try {
      await success.materializer.materialize({
        expected_kind: "image",
        source: { data: tinyPngBase64, kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal);
      await success.materializer.materialize({
        expected_kind: "image",
        source: { data: tinyPngBase64, kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal);
      expect(stagingRoots).toHaveLength(2);
      expect(new Set(stagingRoots).size).toBe(2);
      expect(await readdir(success.utilityRoot)).toEqual([]);

      const source = await readFile(new URL("../../../tests/fixtures/media/input.mp4", import.meta.url));
      await expect(failure.materializer.materialize({
        expected_kind: "video",
        source: { data: source.toString("base64"), kind: "base64" },
        task_id: taskId,
      }, new AbortController().signal)).rejects.toThrow("Direct media result materialization is invalid");
      expect(await readdir(failure.utilityRoot)).toEqual([]);

      const controller = new AbortController();
      const operation = aborted.materializer.materialize({
        expected_kind: "image",
        source: { data: tinyPngBase64, kind: "base64" },
        task_id: taskId,
      }, controller.signal);
      await runtimeStartedPromise;
      controller.abort(new DOMException("stop", "AbortError"));
      await expect(operation).rejects.toThrow("stop");
      rejectRuntime(new Error("late runtime failure"));
      await Promise.resolve();
      await Promise.resolve();
      expect(await readdir(aborted.utilityRoot)).toEqual([]);
    } finally {
      await Promise.all([success.cleanup(), failure.cleanup(), aborted.cleanup()]);
    }
  });
});

it.each(["image","audio"] as const)("accepts an exact owned %s artifact reference without discarding its kind",async kind=>{
 const bytes=Uint8Array.of(1,2,3),ref=resource(bytes,{id:"art_01j00000000000000000000000",kind});
 const value=resolution(bytes,{reference:ref,displayName:kind==="image"?"frame.png":"line.mp3",mediaType:kind==="image"?"image/png":"audio/mpeg"});
 const {resolver}=resolverFor(async()=>value);
 const result=await resolver.resolve({task_id:taskId,resource:ref,expected_kind:kind},new AbortController().signal);
 expect(result.size).toBe(bytes.length);expect(result.content_type).toBe(value.mediaType);
});

it.each(["string","symbol","accessor"])("rejects an unknown %s own key before reading an untagged reference",async kind=>{
 const bytes=Uint8Array.of(1,2,3),ref={...resource(bytes)},resolve=vi.fn(async()=>resolution(bytes));
 if(kind==="string")Object.assign(ref,{rogue:1});
 if(kind==="symbol")Object.defineProperty(ref,Symbol("rogue"),{value:1,enumerable:true});
 if(kind==="accessor")Object.defineProperty(ref,"rogue",{get(){throw Error("must not read");},enumerable:true});
 await expect(resolverFor(resolve).resolver.resolve({task_id:taskId,resource:ref,expected_kind:"image"},new AbortController().signal)).rejects.toThrow();expect(resolve).not.toHaveBeenCalled();
});
it("rejects conflicting requested and returned artifact kinds before granting bytes",async()=>{
 const bytes=Uint8Array.of(1,2,3),ref=resource(bytes,{id:"art_01j00000000000000000000000",kind:"image"});
 const wrong=resolverFor(async()=>resolution(bytes,{reference:{...ref,kind:"audio"}}));
 await expect(wrong.resolver.resolve({task_id:taskId,resource:ref,expected_kind:"image"},new AbortController().signal)).rejects.toThrow();
 const resolve=vi.fn(async()=>resolution(bytes,{reference:ref,mediaType:"audio/mpeg"}));
 await expect(resolverFor(resolve).resolver.resolve({task_id:taskId,resource:ref,expected_kind:"audio"},new AbortController().signal)).rejects.toThrow();expect(resolve).not.toHaveBeenCalled();
});
