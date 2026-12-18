import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import {
  access,
  appendFile,
  chmod,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ArtifactStore } from "@onepix/application";
import {
  artifactRefSchema,
  type ArtifactRecord,
  type ArtifactRef,
  type ResourceRef,
  type TaskId,
} from "@onepix/domain";
import { mediaLimits, type MediaJob, type NormalizedProbe } from "@onepix/media";
import {
  DownloadRequestError,
  NodeDownloadHttpPort,
  TaskMediaWorkspace,
  VerifiedDownloadAdapter,
  type DownloadGrant,
  type DownloadHttpPort,
  type DownloadHttpResponse,
  type DownloadPolicyPort,
  type DownloadRequest,
  type MediaWorkspace,
} from "@onepix/media/node";
import { GenericDownloadPolicy } from "@onepix/resources";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it, vi } from "vitest";

const taskId = "task_01j00000000000000000000000";
const correlationId = "correlation_01j00000000000000000000000";
const outputId = "art_01j00000000000000000000000";
const publicAddress = "93.184.216.34";
const pngSource = new PNG({ height: 3, width: 2 });
pngSource.data.fill(0);
const png = PNG.sync.write(pngSource);
const jpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EH//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2Q==",
  "base64",
);
const webp = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v89",
  "base64",
);
const mp3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]);

const roots: string[] = [];
const httpServers: Server[] = [];

afterEach(async () => {
  await Promise.all([
    ...roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
    ...httpServers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
      server.close((error) => error === undefined ? resolve() : reject(error));
    })),
  ]);
});

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function resource(bytes: Uint8Array = png): ResourceRef {
  return {
    digest: digest(bytes),
    id: "res_01j00000000000000000000000",
    schema_version: 1,
    task_id: taskId,
  } as ResourceRef;
}

function job(
  bytes: Uint8Array = png,
  kind: "audio" | "image" | "video" = "image",
): Extract<MediaJob, { readonly kind: "download" }> {
  return {
    kind: "download",
    operation: "retrieve_granted_resource",
    output: { id: outputId, kind, schema_version: 1, task_id: taskId },
    resource: resource(bytes),
  };
}

function grant(
  overrides: Partial<DownloadGrant> = {},
  bytes: Uint8Array = png,
): DownloadGrant {
  return {
    expectedMime: "image/png",
    maxBytes: 1024,
    mediaKind: "image",
    requestHeaders: { authorization: "Bearer private-token" },
    resource: resource(bytes),
    source: "https://media.example.test/input.png",
    timeoutMs: 1_000,
    ...overrides,
  };
}

function stream(
  chunks: readonly Uint8Array[],
  onChunk?: (index: number) => void,
): AsyncIterable<Uint8Array> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const [index, chunk] of chunks.entries()) {
        onChunk?.(index);
        yield chunk;
      }
    },
  };
}

function response(
  body: readonly Uint8Array[] = [png],
  overrides: Partial<DownloadHttpResponse> = {},
): DownloadHttpResponse {
  return {
    body: stream(body),
    cancel: vi.fn(),
    connectedAddress: publicAddress,
    connectedFamily: "IPv4",
    rawHeaders: [
      ["content-length", String(body.reduce((total, chunk) => total + chunk.byteLength, 0))],
      ["content-type", "image/png"],
    ],
    status: 200,
    ...overrides,
  };
}

async function utilityRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-download-"));
  roots.push(root);
  await chmod(root, 0o700);
  return root;
}

function memoryArtifacts() {
  const puts: Array<Parameters<ArtifactStore["put"]>[0]> = [];
  const store: ArtifactStore = {
    async get() {
      return undefined;
    },
    async list() {
      return [];
    },
    async put(input) {
      puts.push(input);
      return {
        created_at: "2026-07-18T00:00:00.000Z",
        kind: input.kind,
        path: input.path,
        schema_version: 1,
        sha256: digest(input.bytes),
        size: input.bytes.byteLength,
        task_id: input.task_id,
      } as ArtifactRecord;
    },
  };
  return { puts, store };
}

interface FixtureOverrides {
  readonly artifactStore?: ArtifactStore;
  readonly contextTimeoutMs?: number;
  readonly grant?: DownloadGrant | undefined;
  readonly grantResolver?: {
    resolve(
      resource: ResourceRef,
      signal: AbortSignal,
    ): Promise<DownloadGrant | undefined>;
  };
  readonly http?: DownloadHttpPort;
  readonly policy?: DownloadPolicyPort;
  readonly imageDecoder?: {
    decodeComplete(
      path: string,
      context: {
        readonly candidatePath: string;
        readonly candidateRoot: string;
        readonly correlationId: string;
        readonly cwd: string;
        readonly expectedHeight: number;
        readonly expectedWidth: number;
        readonly mime: "image/jpeg" | "image/webp";
        readonly signal: AbortSignal;
      },
    ): Promise<{ readonly height: number; readonly width: number }>;
  };
  readonly probe?: {
    probe(
      path: string,
      context: {
        readonly candidatePath?: string;
        readonly candidateRoot?: string;
        readonly correlationId: string;
        readonly cwd: string;
        readonly signal: AbortSignal;
      },
    ): Promise<NormalizedProbe>;
  };
  readonly resolve?: (hostname: string) => Promise<readonly string[]>;
  readonly signal?: AbortSignal;
  readonly timer?: {
    start(
      timeoutMs: number,
      expire: () => void,
    ): { dispose(): void };
  };
  readonly workspaceFactory?: (
    utilityRoot: string,
    taskId: TaskId,
  ) => Promise<MediaWorkspace>;
}

async function fixture(overrides: FixtureOverrides = {}) {
  const requests: DownloadRequest[] = [];
  const artifacts = memoryArtifacts();
  const root = await utilityRoot();
  const http: DownloadHttpPort = overrides.http ?? {
    async request(request) {
      requests.push(request);
      return response();
    },
  };
  const adapter = new VerifiedDownloadAdapter({
    artifactStore: overrides.artifactStore ?? artifacts.store,
    context: {
      correlationId,
      signal: overrides.signal ?? new AbortController().signal,
      taskId,
      timeoutMs: overrides.contextTimeoutMs ?? 1_000,
    },
    grantResolver: overrides.grantResolver ?? {
      async resolve() {
        return overrides.grant === undefined ? grant() : overrides.grant;
      },
    },
    http,
    imageDecoder: overrides.imageDecoder ?? {
      async decodeComplete(path, context) {
        const bytes = await readFile(path);
        const expected =
          context.mime === "image/jpeg" ? jpeg : webp;
        if (!bytes.equals(expected)) {
          throw new Error("Deterministic fixture decode failed");
        }
        return { height: 1, width: 1 };
      },
    },
    policy: overrides.policy ?? new GenericDownloadPolicy(),
    probeAdapter: overrides.probe ?? {
      async probe() {
        throw new Error("Image download must not invoke ffprobe");
      },
    },
    resolver: {
      resolve: overrides.resolve ?? (async () => [publicAddress]),
    },
    timer: overrides.timer ?? {
      start() {
        return { dispose() {} };
      },
    },
    utilityRoot: root,
    ...(overrides.workspaceFactory === undefined
      ? {}
      : { workspaceFactory: overrides.workspaceFactory }),
  });
  return { adapter, artifacts, requests, root };
}

async function expectDiagnostic(
  promise: Promise<unknown>,
  code: string,
  forbidden: readonly string[] = [],
): Promise<void> {
  const error = await promise.catch((failure: unknown) => failure);
  expect(error).toMatchObject({
    diagnostic: {
      code,
      correlation_id: correlationId,
      retryable: false,
      stage: "download",
    },
  });
  const serialized = JSON.stringify(error);
  for (const secret of forbidden) {
    expect(serialized).not.toContain(secret);
  }
}

describe("video transfer resumption", () => {
  const video = {mediaKind: "video" as const, source: "https://media.example.test/result.mp4?sig=private"};
  const etag = '"object-1"';
  function segment(
    text: string,
    options: {
      interrupted?: boolean;
      length?: string;
      mime?: string;
      tag?: string;
      range?: string;
      extra?: [string, string][];
    } = {},
  ) {
    const bytes = Buffer.from(text);
    return response([bytes], {
      status: options.range ? 206 : 200,
      rawHeaders: [
        ["Content-Type", options.mime ?? "video/mp4"],
        ["Content-Length", options.length ?? String(bytes.length)],
        ["ETag", options.tag ?? etag],
        ...(options.range ? [["Content-Range", options.range] as const] : []),
        ...(options.extra ?? []),
      ],
      ...(options.interrupted ? {body: {
        async *[Symbol.asyncIterator]() {
          yield bytes;
          throw new DownloadRequestError("transport", "private");
        },
      }} : {}),
    });
  }
  const first = () => segment("abc", {length: "8", interrupted: true});
  async function scripted(responses: DownloadHttpResponse[], options: FixtureOverrides = {}) {
    const calls: DownloadRequest[] = [];
    const setup = await fixture({
      ...options,
      http: {async request(input) {
        calls.push(input);
        const next = responses.shift();
        if (!next) throw new Error("Unexpected retry");
        return next;
      }},
    });
    return {...setup, calls};
  }

  it("continues from each verified byte offset and keeps one deadline and workspace", async () => {
    const start = vi.fn(() => ({dispose: vi.fn()}));
    const setup = await scripted([
      first(),
      segment("de", {range: "bytes 3-7/8", length: "5", interrupted: true}),
      segment("fgh", {range: "bytes 5-7/8"}),
    ], {timer: {start}});
    const result = await setup.adapter.retrieveOutput(video);
    expect(Buffer.from(result.bytes).toString()).toBe("abcdefgh");
    expect(setup.calls.map(request => request.headers)).toEqual([
      {"accept-encoding": "identity"},
      {"accept-encoding": "identity", range: "bytes=3-", "if-range": etag},
      {"accept-encoding": "identity", range: "bytes=5-", "if-range": etag},
    ]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(setup.artifacts.puts).toEqual([]);
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("resumes a broken native socket with the exact Range and If-Range on the wire", async () => {
    const seen: Array<readonly [unknown, unknown]> = [];
    let interrupt: () => void;
    const server = createServer((request, reply) => {
      seen.push([request.headers.range, request.headers["if-range"]]);
      const headers = {"content-type": "video/mp4", etag};
      if (seen.length === 1) {
        reply.writeHead(200, {...headers, "content-length": "8"});
        interrupt = () => reply.destroy();
        reply.write("abc");
      } else {
        reply.writeHead(206, {...headers, "content-length": "5", "content-range": "bytes 3-7/8"});
        reply.end("defgh");
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    httpServers.push(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback server");
    const target = {
      protocol: "http:" as const, hostname: "127.0.0.1", port: address.port,
      hostHeader: `127.0.0.1:${address.port}`, origin: `http://127.0.0.1:${address.port}`,
      requestTarget: "/result.mp4", normalizedUrl: `http://127.0.0.1:${address.port}/result.mp4`,
      addresses: ["127.0.0.1"],
    };
    const native = new NodeDownloadHttpPort();
    const setup = await fixture({
      resolve: async () => target.addresses,
      policy: {
        canonicalize: () => target,
        reviewCanonical: () => target,
        acceptsConnectedAddress: (_target, ip) => ip === "127.0.0.1",
        canonicalizeRedirect() { throw new Error("No redirects"); },
        reviewRedirect() { throw new Error("No redirects"); },
      },
      http: {async request(input) {
        const result = await native.request(input);
        if (result.status !== 200) return result;
        return {...result, body: {
          async *[Symbol.asyncIterator]() {
            for await (const chunk of result.body) {
              yield chunk;
              interrupt();
            }
          },
        }};
      }},
    });
    const result = await setup.adapter.retrieveOutput({...video, source: target.normalizedUrl});
    expect(Buffer.from(result.bytes).toString()).toBe("abcdefgh");
    expect(seen).toEqual([[undefined, undefined], ["bytes=3-", etag]]);
  });

  it.each(["Range", "If-Range"])("keeps the %s header under adapter control for videos", async name => {
    const bytes = Buffer.from("abcdefgh");
    const setup = await fixture({
      grant: grant({mediaKind: "video", expectedMime: "video/mp4", requestHeaders: {[name]: "x"}}, bytes),
    });
    await expectDiagnostic(setup.adapter.download(job(bytes, "video")), "MEDIA_INPUT_INVALID");
    expect(setup.requests).toHaveLength(0);
  });

  it("discards the partial and its hash when the server returns a new complete representation", async () => {
    const setup = await scripted([first(), segment("XY", {tag: '"object-2"'})]);
    expect(Buffer.from((await setup.adapter.retrieveOutput(video)).bytes).toString()).toBe("XY");
    expect(setup.calls).toHaveLength(2);
  });

  it.each([
    {range: "bytes 2-7/8"}, {range: "bytes 3-6/8"}, {range: "bytes 3-7/9"},
    {range: "bytes 3-7/*"}, {range: "bytes 3-7/8", tag: '"changed"'},
    {range: "bytes 3-7/8", tag: 'W/"object-1"'}, {range: "bytes 3-7/8", length: "4"},
    {range: "bytes 3-7/8", mime: "video/webm"},
    {range: "bytes 3-7/8", extra: [["Content-Range", "bytes 3-7/8"] as [string, string]]},
  ])("does not splice mismatched partial response %j", async invalid => {
    const setup = await scripted([first(), segment("defgh", invalid)]);
    await expectDiagnostic(setup.adapter.retrieveOutput(video), "DOWNLOAD_INTEGRITY_FAILED", ["private", etag]);
    expect(setup.calls).toHaveLength(2);
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("rejects unsolicited partials and response overruns", async () => {
    for (const responses of [
      [segment("defgh", {range: "bytes 3-7/8"})],
      [first(), segment("defghi", {range: "bytes 3-7/8", length: "5"})],
      [first(), segment("defg", {range: "bytes 3-7/8", length: "5"})],
    ]) {
      const setup = await scripted(responses);
      await expectDiagnostic(setup.adapter.retrieveOutput(video), "DOWNLOAD_INTEGRITY_FAILED");
      expect(await readdir(setup.root)).toEqual([]);
    }
  });

  it("stops after two resumptions and never uses weak validators or audio ranges", async () => {
    const repeated = await scripted([first(), first(), first(), segment("full")]);
    await expectDiagnostic(repeated.adapter.retrieveOutput(video), "DOWNLOAD_UNAVAILABLE", ["private"]);
    expect(repeated.calls).toHaveLength(3);
    const weak = await scripted([segment("abc", {tag: 'W/"object-1"', interrupted: true, length: "8"})]);
    await expectDiagnostic(weak.adapter.retrieveOutput(video), "DOWNLOAD_UNAVAILABLE");
    expect(weak.calls).toHaveLength(1);
    const audio = await scripted([segment("abc", {mime: "audio/mpeg", interrupted: true, length: "8"})]);
    await expectDiagnostic(audio.adapter.retrieveOutput({...video, mediaKind: "audio"}), "DOWNLOAD_POLICY_DENIED");
    expect(audio.calls).toHaveLength(1);
  });

  it("reviews redirects again and never forwards a validator to a different URL", async () => {
    const redirect = () => response([], {status: 302, rawHeaders: [["location", "/new.mp4"]]});
    const setup = await scripted([first(), redirect(), segment("fresh")]);
    expect(Buffer.from((await setup.adapter.retrieveOutput(video)).bytes).toString()).toBe("fresh");
    expect(setup.calls[2]?.headers).toEqual({"accept-encoding": "identity"});
    const blocked = await scripted([first(), redirect()], {
      resolve: vi.fn().mockResolvedValueOnce([publicAddress]).mockResolvedValueOnce(["127.0.0.1"]),
    });
    await expectDiagnostic(blocked.adapter.retrieveOutput(video), "DOWNLOAD_POLICY_DENIED");
    expect(blocked.calls).toHaveLength(2);
    const unreviewed = await scripted([first(), {...segment("defgh", {range: "bytes 3-7/8"}), connectedAddress: "127.0.0.1"}]);
    await expectDiagnostic(unreviewed.adapter.retrieveOutput(video), "DOWNLOAD_POLICY_DENIED");
  });

  it.each(["cancel", "timeout"])("stops on %s during a resumed request and cleans the partial", async mode => {
    const controller = new AbortController();
    let expire: () => void;
    const resumed = segment("defgh", {range: "bytes 3-7/8"});
    const setup = await scripted([first(), {
      ...resumed,
      body: stream([Buffer.from("defgh")], () => mode === "cancel" ? controller.abort() : expire()),
    }], {
      signal: controller.signal, timer: {start(_duration, callback) { expire = callback; return {dispose() {}}; }},
    });
    await expectDiagnostic(setup.adapter.retrieveOutput(video), mode === "cancel" ? "MEDIA_CANCELLED" : "MEDIA_TIMEOUT");
    expect(setup.calls).toHaveLength(2);
    expect(await readdir(setup.root)).toEqual([]);
  });
});

describe("VerifiedDownloadAdapter policy and transport", () => {
  it("uses reviewed addresses directly and exposes exact connection evidence without redirects", async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? "");
      response.writeHead(302, [
        "content-type", "image/png",
        "location", "/redirected",
        "x-evidence", "first",
        "x-evidence", "second",
      ]);
      response.end(png);
    });
    httpServers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (address === null || typeof address === "string") throw new TypeError("Expected TCP server");

    const response = await new NodeDownloadHttpPort().request({
      addresses: ["127.0.0.1"],
      automaticRedirects: false,
      headers: { "accept-encoding": "identity" },
      hostHeader: `fixture.invalid:${address.port}`,
      hostname: "fixture.invalid",
      method: "GET",
      port: address.port,
      protocol: "http:",
      proxy: false,
      requestTarget: "/source.png",
      serverName: "fixture.invalid",
      signal: new AbortController().signal,
      timeoutMs: 1_000,
    });
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body) chunks.push(chunk);

    expect(response).toMatchObject({
      connectedAddress: "127.0.0.1",
      connectedFamily: "IPv4",
      status: 302,
    });
    expect(response.rawHeaders.filter(([name]) => name.toLowerCase() === "x-evidence"))
      .toEqual([["x-evidence", "first"], ["x-evidence", "second"]]);
    expect(Buffer.concat(chunks)).toEqual(png);
    expect(requests).toEqual(["/source.png"]);
  });

  it("materializes a digest-unknown provider output through the verified download pipeline", async () => {
    const setup = await fixture({
      grantResolver: {
        async resolve() {
          throw new Error("Provider output materialization must not resolve a ResourceRef grant");
        },
      },
    });

    const artifact = await setup.adapter.materializeOutput({
      expectedMime: "image/png",
      mediaKind: "image",
      output: job().output,
      source: "https://media.example.test/provider-output.png",
    });

    expect(artifactRefSchema.parse(artifact)).toEqual({
      digest: digest(png),
      id: outputId,
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    expect(setup.requests).toHaveLength(1);
    expect(setup.requests[0]).toMatchObject({
      automaticRedirects: false,
      headers: { "accept-encoding": "identity" },
      hostname: "media.example.test",
      requestTarget: "/provider-output.png",
    });
    expect(setup.requests[0]?.headers).not.toHaveProperty("authorization");
    expect(setup.artifacts.puts).toEqual([
      expect.objectContaining({
        bytes: png,
        kind: "image",
        path: `media/${outputId}.png`,
        task_id: taskId,
      }),
    ]);
  });

  it("keeps legacy provider-output MIME support narrow before transport", async () => {
    const setup = await fixture();

    await expectDiagnostic(setup.adapter.materializeOutput({
      expectedMime: "image/gif",
      mediaKind: "image",
      output: job().output,
      source: "https://media.example.test/provider-output.gif",
    }), "MEDIA_INPUT_INVALID");

    expect(setup.requests).toEqual([]);
    expect(setup.artifacts.puts).toEqual([]);
  });

  it("retrieves bounded provider output bytes without publishing an artifact", async () => {
    const setup = await fixture();

    const retrieved = await setup.adapter.retrieveOutput({
      mediaKind: "image",
      source: "https://media.example.test/provider-output.png?signature=private",
    });

    expect(retrieved).toMatchObject({ mimeType: "image/png" });
    expect(Buffer.from(retrieved.bytes)).toEqual(png);
    expect(Object.isFrozen(retrieved)).toBe(true);
    expect(setup.requests).toHaveLength(1);
    expect(setup.requests[0]).toMatchObject({
      automaticRedirects: false,
      requestTarget: "/provider-output.png?signature=private",
    });
    expect(setup.artifacts.puts).toEqual([]);
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("retrieves bounded provider audio bytes without publishing an artifact", async () => {
    const setup = await fixture({
      http: {
        async request() {
          return response([mp3], {
            rawHeaders: [
              ["content-length", String(mp3.byteLength)],
              ["content-type", "audio/mpeg"],
            ],
          });
        },
      },
    });

    const retrieved = await setup.adapter.retrieveOutput({
      mediaKind: "audio",
      source: "https://media.example.test/provider-output.mp3?signature=private",
    });

    expect(retrieved).toMatchObject({ mimeType: "audio/mpeg" });
    expect(Buffer.from(retrieved.bytes)).toEqual(mp3);
    expect(setup.artifacts.puts).toEqual([]);
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("rejects a retrieved MIME from another media kind before returning bytes", async () => {
    const setup = await fixture({
      http: {
        async request() {
          return response([png], {
            rawHeaders: [
              ["content-length", String(png.byteLength)],
              ["content-type", "video/mp4"],
            ],
          });
        },
      },
    });

    await expectDiagnostic(setup.adapter.retrieveOutput({
      mediaKind: "image",
      source: "https://media.example.test/provider-output.png?signature=private",
    }), "MEDIA_INPUT_INVALID", ["signature=private"]);
    expect(setup.artifacts.puts).toEqual([]);
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("rejects same-inode growth after a bounded provider output response", async () => {
    let candidatePath: string | undefined;
    const setup = await fixture({
      http: {
        async request() {
          return response([], {
            body: {
              async *[Symbol.asyncIterator]() {
                yield png;
                if (candidatePath === undefined) throw new Error("Expected candidate path");
                await appendFile(candidatePath, Uint8Array.of(0));
              },
            },
            rawHeaders: [
              ["content-type", "image/png"],
            ],
          });
        },
      },
      workspaceFactory: async (root, ownedTaskId) => {
        const workspace = await TaskMediaWorkspace.create(root, ownedTaskId);
        const createCandidate = workspace.createCandidate.bind(workspace);
        Object.defineProperty(workspace, "createCandidate", {
          configurable: true,
          value: async (extension: string) => {
            const candidate = await createCandidate(extension);
            candidatePath = candidate.path;
            return candidate;
          },
        });
        return workspace;
      },
    });

    await expectDiagnostic(setup.adapter.retrieveOutput({
      mediaKind: "image",
      source: "https://media.example.test/provider-output.png",
    }), "MEDIA_INPUT_INVALID");
    expect(setup.artifacts.puts).toEqual([]);
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("rejects provider output publication for another task before transport", async () => {
    const setup = await fixture();

    await expectDiagnostic(setup.adapter.materializeOutput({
      expectedMime: "image/png",
      mediaKind: "image",
      output: {
        ...job().output,
        task_id: "task_01j00000000000000000000001",
      },
      source: "https://media.example.test/provider-output.png",
    }), "MEDIA_INPUT_INVALID");

    expect(setup.requests).toEqual([]);
    expect(setup.artifacts.puts).toEqual([]);
  });

  it("snapshots every provider output materialization field once", async () => {
    const setup = await fixture();
    const reads = new Map<string, number>();
    const values = {
      expectedMime: "image/png",
      mediaKind: "image",
      output: job().output,
      source: "https://media.example.test/provider-output.png",
    } as const;
    const input = Object.create(null) as Record<string, unknown>;
    for (const [name, value] of Object.entries(values)) {
      Object.defineProperty(input, name, {
        enumerable: true,
        get() {
          reads.set(name, (reads.get(name) ?? 0) + 1);
          return value;
        },
      });
    }

    await setup.adapter.materializeOutput(
      input as unknown as Parameters<VerifiedDownloadAdapter["materializeOutput"]>[0],
    );

    expect(Object.fromEntries(reads)).toEqual({
      expectedMime: 1,
      mediaKind: 1,
      output: 1,
      source: 1,
    });
  });

  it("pins all reviewed addresses and publishes only verified opaque output", async () => {
    const setup = await fixture();

    const artifact = await setup.adapter.download(job());

    expect(artifactRefSchema.parse(artifact)).toEqual({
      digest: digest(png),
      id: outputId,
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    expect(setup.requests).toHaveLength(1);
    expect(setup.requests[0]).toMatchObject({
      addresses: [publicAddress],
      automaticRedirects: false,
      headers: {
        "accept-encoding": "identity",
        authorization: "Bearer private-token",
      },
      hostHeader: "media.example.test",
      hostname: "media.example.test",
      method: "GET",
      port: 443,
      protocol: "https:",
      proxy: false,
      requestTarget: "/input.png",
      serverName: "media.example.test",
      timeoutMs: 1_000,
    });
    expect(setup.requests[0]).not.toHaveProperty("path");
    expect(setup.artifacts.puts).toHaveLength(1);
    expect(setup.artifacts.puts[0]).toMatchObject({
      bytes: png,
      kind: "image",
      path: `media/${outputId}.png`,
      task_id: taskId,
    });
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("accepts only connected-address evidence from the reviewed set", async () => {
    const cancel = vi.fn();
    const setup = await fixture({
      http: {
        async request() {
          return response([png], {
            cancel,
            connectedAddress: "93.184.216.35",
          });
        },
      },
    });

    await expectDiagnostic(
      setup.adapter.download(job()),
      "DOWNLOAD_POLICY_DENIED",
      ["93.184.216.35", publicAddress],
    );
    expect(cancel).toHaveBeenCalledOnce();
    expect(setup.artifacts.puts).toHaveLength(0);
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("manually follows a same-origin redirect with the exact fresh DNS set", async () => {
    const redirectCancel = vi.fn();
    let calls = 0;
    const setup = await fixture({
      http: {
        async request(request) {
          calls += 1;
          if (calls === 1) {
            expect(request.requestTarget).toBe("/input.png");
            return response([], {
              cancel: redirectCancel,
              rawHeaders: [["location", "/final.png#discarded"]],
              status: 302,
            });
          }
          expect(request.requestTarget).toBe("/final.png");
          return response();
        },
      },
      resolve: async () =>
        calls === 0
          ? [publicAddress, "2606:2800:220:1:248:1893:25c8:1946"]
          : ["2606:2800:220:1:248:1893:25c8:1946", publicAddress],
    });

    await expect(setup.adapter.download(job())).resolves.toMatchObject({
      digest: digest(png),
    });
    expect(calls).toBe(2);
    expect(redirectCancel).toHaveBeenCalledOnce();
  });

  it("re-resolves every same-origin redirect and rejects DNS rebinding", async () => {
    let requests = 0;
    let resolutions = 0;
    const setup = await fixture({
      http: {
        async request() {
          requests += 1;
          return response([], {
            rawHeaders: [["location", "/final.png"]],
            status: 302,
          });
        },
      },
      resolve: async () => {
        resolutions += 1;
        return resolutions === 1 ? [publicAddress] : ["93.184.216.35"];
      },
    });

    await expectDiagnostic(
      setup.adapter.download(job()),
      "DOWNLOAD_POLICY_DENIED",
      ["media.example.test", publicAddress],
    );
    expect(requests).toBe(1);
    expect(resolutions).toBe(2);
    expect(setup.artifacts.puts).toHaveLength(0);
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("rejects redirect host changes before a second request", async () => {
    let requests = 0;
    const setup = await fixture({
      http: {
        async request() {
          requests += 1;
          return response([], {
            rawHeaders: [["location", "https://cdn.example.test/final.png"]],
            status: 302,
          });
        },
      },
    });

    await expectDiagnostic(
      setup.adapter.download(job()),
      "DOWNLOAD_POLICY_DENIED",
      ["cdn.example.test"],
    );
    expect(requests).toBe(1);
  });

  it("follows at most the media-resources redirect limit", async () => {
    let requests = 0;
    const setup = await fixture({
      http: {
        async request() {
          requests += 1;
          return response([], {
            rawHeaders: [["location", `/redirect-${requests}.png`]],
            status: 302,
          });
        },
      },
    });

    await expectDiagnostic(setup.adapter.download(job()), "DOWNLOAD_POLICY_DENIED");
    expect(requests).toBe(mediaLimits.downloadRedirects + 1);
  });

  it("rejects a private or mixed DNS answer before transport", async () => {
    const http = { request: vi.fn<DownloadHttpPort["request"]>() };
    const setup = await fixture({
      http,
      resolve: async () => [publicAddress, "127.0.0.1"],
    });

    await expectDiagnostic(
      setup.adapter.download(job()),
      "DOWNLOAD_POLICY_DENIED",
      ["127.0.0.1", "media.example.test"],
    );
    expect(http.request).not.toHaveBeenCalled();
  });

  it("rejects unbound grants and generic capability-shaped job fields before DNS", async () => {
    const http = { request: vi.fn<DownloadHttpPort["request"]>() };
    const setup = await fixture({
      grant: grant({ resource: resource(Buffer.from("other")) }),
      http,
    });
    await expectDiagnostic(setup.adapter.download(job()), "MEDIA_INPUT_INVALID");

    await expectDiagnostic(
      setup.adapter.download({
        ...job(),
        capability: { allowPrivate: true },
      } as never),
      "MEDIA_INPUT_INVALID",
    );
    expect(http.request).not.toHaveBeenCalled();
  });

  it("rejects structural workspace and candidate forgeries", async () => {
    const forgedWorkspace = await fixture({
      workspaceFactory: async (root, ownedTaskId) => {
        const workspace = await TaskMediaWorkspace.create(root, ownedTaskId);
        return {
          inputs: workspace.inputs,
          root: workspace.root,
          temporary: workspace.temporary,
          work: workspace.work,
          cleanup: () => workspace.cleanup(),
          createCandidate: (extension) => workspace.createCandidate(extension),
          preserveForDeferredRecovery: () =>
            workspace.preserveForDeferredRecovery(),
        };
      },
    });
    await expectDiagnostic(
      forgedWorkspace.adapter.download(job()),
      "MEDIA_INPUT_INVALID",
    );

    const forgedCandidate = await fixture({
      workspaceFactory: async (root, ownedTaskId) => {
        const workspace = await TaskMediaWorkspace.create(root, ownedTaskId);
        const createCandidate = workspace.createCandidate.bind(workspace);
        Object.defineProperty(workspace, "createCandidate", {
          value: async (extension: string) => ({
            ...(await createCandidate(extension)),
          }),
        });
        return workspace;
      },
    });
    await expectDiagnostic(
      forgedCandidate.adapter.download(job()),
      "MEDIA_INPUT_INVALID",
    );
    expect(forgedWorkspace.artifacts.puts).toHaveLength(0);
    expect(forgedCandidate.artifacts.puts).toHaveLength(0);
  });

  it("applies one injected whole-operation deadline", async () => {
    const dispose = vi.fn();
    const setup = await fixture({
      timer: {
        start(_timeoutMs, expire) {
          expire();
          return { dispose };
        },
      },
    });

    await expectDiagnostic(setup.adapter.download(job()), "MEDIA_TIMEOUT");
    expect(dispose).toHaveBeenCalledOnce();
    expect(setup.requests).toHaveLength(0);
  });

  it("starts the whole-operation deadline before grant resolution", async () => {
    let expire: (() => void) | undefined;
    const grantResolver = {
      resolve: vi.fn(
        async () =>
          new Promise<DownloadGrant | undefined>(() => {
            // The injected operation deadline must settle this hung resolver.
          }),
      ),
    };
    const setup = await fixture({
      grantResolver,
      timer: {
        start(_timeoutMs, onExpire) {
          expire = onExpire;
          return { dispose() {} };
        },
      },
    });

    const pending = setup.adapter.download(job());
    await vi.waitFor(() => {
      expect(grantResolver.resolve).toHaveBeenCalledOnce();
      expect(expire).toBeTypeOf("function");
    });
    expire!();

    await expectDiagnostic(pending, "MEDIA_TIMEOUT");
    expect(setup.requests).toHaveLength(0);
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("snapshots every grant field once before validation", async () => {
    const original = grant();
    const reads = Object.fromEntries(
      Object.keys(original).map((key) => [key, 0]),
    ) as Record<keyof DownloadGrant, number>;
    const accessorGrant = Object.create(null) as DownloadGrant;
    for (const key of Object.keys(original) as Array<keyof DownloadGrant>) {
      Object.defineProperty(accessorGrant, key, {
        enumerable: true,
        get() {
          reads[key] += 1;
          return original[key];
        },
      });
    }
    const setup = await fixture({ grant: accessorGrant });

    await expect(setup.adapter.download(job())).resolves.toMatchObject({
      digest: digest(png),
    });
    expect(reads).toEqual(
      Object.fromEntries(Object.keys(original).map((key) => [key, 1])),
    );
  });

  it("snapshots every transport response field once before use", async () => {
    const original = response();
    const reads = Object.fromEntries(
      Object.keys(original).map((key) => [key, 0]),
    ) as Record<keyof DownloadHttpResponse, number>;
    const accessorResponse = Object.create(null) as DownloadHttpResponse;
    for (const key of Object.keys(original) as Array<
      keyof DownloadHttpResponse
    >) {
      Object.defineProperty(accessorResponse, key, {
        enumerable: true,
        get() {
          reads[key] += 1;
          return original[key];
        },
      });
    }
    const setup = await fixture({
      http: {
        async request() {
          return accessorResponse;
        },
      },
    });

    await expect(setup.adapter.download(job())).resolves.toMatchObject({
      digest: digest(png),
    });
    expect(reads).toEqual(
      Object.fromEntries(Object.keys(original).map((key) => [key, 1])),
    );
  });

  it("rejects request metadata that can restore proxy semantics", async () => {
    const http = { request: vi.fn<DownloadHttpPort["request"]>() };
    const setup = await fixture({
      grant: grant({ requestHeaders: { "proxy-connection": "keep-alive" } }),
      http,
    });

    await expectDiagnostic(setup.adapter.download(job()), "MEDIA_INPUT_INVALID");
    expect(http.request).not.toHaveBeenCalled();
  });

  it("maps injected timeout and cancellation without leaking native details", async () => {
    for (const [kind, code] of [
      ["timeout", "MEDIA_TIMEOUT"],
      ["cancelled", "MEDIA_CANCELLED"],
    ] as const) {
      const setup = await fixture({
        http: {
          async request() {
            throw new DownloadRequestError(kind, "private native transport failure");
          },
        },
      });
      await expectDiagnostic(
        setup.adapter.download(job()),
        code,
        ["private native transport failure", "media.example.test"],
      );
    }
  });

  it("stops an injected response stream after cancellation and cleans the partial", async () => {
    const controller = new AbortController();
    let yielded = 0;
    const setup = await fixture({
      http: {
        async request() {
          return response([], {
            body: stream([png.subarray(0, 12), png.subarray(12)], (index) => {
              yielded += 1;
              if (index === 0) controller.abort();
            }),
            rawHeaders: [["content-type", "image/png"]],
          });
        },
      },
      signal: controller.signal,
    });

    await expectDiagnostic(setup.adapter.download(job()), "MEDIA_CANCELLED");
    expect(yielded).toBe(1);
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("does not await an untrusted iterator return while settling cancellation", async () => {
    const controller = new AbortController();
    let releaseReturn: (() => void) | undefined;
    let reportReturn: (() => void) | undefined;
    const returnStarted = new Promise<void>((resolve) => {
      reportReturn = resolve;
    });
    const heldReturn = new Promise<void>((resolve) => {
      releaseReturn = resolve;
    });
    const body: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            controller.abort();
            return { done: false as const, value: png };
          },
          async return() {
            reportReturn!();
            await heldReturn;
            return { done: true as const, value: undefined };
          },
        };
      },
    };
    const setup = await fixture({
      http: {
        async request() {
          return response([], {
            body,
            rawHeaders: [["content-type", "image/png"]],
          });
        },
      },
      signal: controller.signal,
    });
    let settled = false;
    const result = setup.adapter.download(job()).then(
      (value) => {
        settled = true;
        return value;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );

    await returnStarted;
    let settledBeforeIteratorReturn = false;
    try {
      await vi.waitFor(
        () => {
          expect(settled).toBe(true);
        },
        { interval: 10, timeout: 500 },
      );
      settledBeforeIteratorReturn = true;
    } finally {
      releaseReturn!();
    }
    const error = await result;

    expect(settledBeforeIteratorReturn).toBe(true);
    expect(error).toMatchObject({
      diagnostic: { code: "MEDIA_CANCELLED", stage: "download" },
    });
  });
});

describe("VerifiedDownloadAdapter media verification", () => {
  it.each([
    [
      "duplicate content lengths",
      [
        ["content-length", String(png.byteLength)],
        ["content-length", String(png.byteLength)],
        ["content-type", "image/png"],
      ],
    ],
    [
      "comma-joined content length",
      [
        ["content-length", `${png.byteLength}, ${png.byteLength}`],
        ["content-type", "image/png"],
      ],
    ],
    [
      "signed content length",
      [
        ["content-length", `+${png.byteLength}`],
        ["content-type", "image/png"],
      ],
    ],
    [
      "content length plus transfer encoding",
      [
        ["content-length", String(png.byteLength)],
        ["transfer-encoding", "chunked"],
        ["content-type", "image/png"],
      ],
    ],
    [
      "compressed content",
      [
        ["content-encoding", "gzip"],
        ["content-type", "image/png"],
      ],
    ],
  ] as const)("rejects ambiguous response framing: %s", async (_label, rawHeaders) => {
    let yielded = 0;
    const cancel = vi.fn();
    const setup = await fixture({
      http: {
        async request() {
          return response([], {
            body: stream([png], () => {
              yielded += 1;
            }),
            cancel,
            rawHeaders,
          });
        },
      },
    });

    await expectDiagnostic(setup.adapter.download(job()), "MEDIA_INPUT_INVALID");
    expect(yielded).toBe(0);
    expect(cancel).toHaveBeenCalledOnce();
    expect(setup.artifacts.puts).toHaveLength(0);
  });

  it("enforces declared and observed byte ceilings before publication", async () => {
    const declared = await fixture({
      grant: grant({ maxBytes: 8 }),
      http: {
        async request() {
          return response([png], {
            rawHeaders: [
              ["content-length", String(png.byteLength)],
              ["content-type", "image/png"],
            ],
          });
        },
      },
    });
    await expectDiagnostic(declared.adapter.download(job()), "DOWNLOAD_POLICY_DENIED");
    expect(declared.artifacts.puts).toHaveLength(0);

    const observed = await fixture({
      grant: grant({ maxBytes: png.byteLength - 1 }),
      http: {
        async request() {
          return response([], {
            body: stream([png.subarray(0, 12), png.subarray(12)]),
            rawHeaders: [["content-type", "image/png"]],
          });
        },
      },
    });
    await expectDiagnostic(observed.adapter.download(job()), "DOWNLOAD_POLICY_DENIED");
    expect(observed.artifacts.puts).toHaveLength(0);
    expect(await readdir(observed.root)).toEqual([]);
  });

  it("rejects grant byte limits above the hard ceiling", async () => {
    const http = { request: vi.fn<DownloadHttpPort["request"]>() };
    const setup = await fixture({
      grant: grant({ maxBytes: mediaLimits.downloadBytes + 1 }),
      http,
    });

    await expectDiagnostic(setup.adapter.download(job()), "DOWNLOAD_POLICY_DENIED");
    expect(http.request).not.toHaveBeenCalled();
  });

  it("rejects content-length disagreement and digest mismatch", async () => {
    const length = await fixture({
      http: {
        async request() {
          return response([png], {
            rawHeaders: [
              ["content-length", String(png.byteLength + 1)],
              ["content-type", "image/png"],
            ],
          });
        },
      },
    });
    await expectDiagnostic(length.adapter.download(job()), "MEDIA_INPUT_INVALID");

    const altered = Buffer.from(png);
    altered[altered.length - 1] = altered[altered.length - 1]! ^ 1;
    const integrity = await fixture({
      http: {
        async request() {
          return response([altered]);
        },
      },
    });
    await expectDiagnostic(
      integrity.adapter.download(job()),
      "DOWNLOAD_INTEGRITY_FAILED",
    );
    expect(integrity.artifacts.puts).toHaveLength(0);
  });

  it("rejects MIME, signature, dimensions, and output-role mismatches", async () => {
    const cases: Array<{
      readonly bytes?: Uint8Array;
      readonly grant: DownloadGrant;
      readonly rawHeaders?: DownloadHttpResponse["rawHeaders"];
      readonly ownedJob?: Extract<MediaJob, { readonly kind: "download" }>;
    }> = [
      {
        grant: grant(),
        rawHeaders: [
          ["content-length", String(png.byteLength)],
          ["content-type", "image/jpeg"],
        ],
      },
      {
        bytes: Buffer.from("not-an-image"),
        grant: grant(),
        ownedJob: job(Buffer.from("not-an-image")),
      },
      {
        bytes: Buffer.from(
          "89504e470d0a1a0a0000000d4948445200000781000007800806000000",
          "hex",
        ),
        grant: grant(),
        ownedJob: job(
          Buffer.from(
            "89504e470d0a1a0a0000000d4948445200000781000007800806000000",
            "hex",
          ),
        ),
      },
      {
        grant: grant({ mediaKind: "video" }),
      },
    ];

    for (const entry of cases) {
      const bytes = entry.bytes ?? png;
      const setup = await fixture({
        grant: {
          ...entry.grant,
          resource: resource(bytes),
        },
        http: {
          async request() {
            return response([bytes], {
              ...(entry.rawHeaders === undefined
                ? {}
                : { rawHeaders: entry.rawHeaders }),
            });
          },
        },
      });
      await expectDiagnostic(
        setup.adapter.download(entry.ownedJob ?? job(bytes)),
        "MEDIA_INPUT_INVALID",
      );
      expect(setup.artifacts.puts).toHaveLength(0);
    }
  });

  it.each([
    ["image/jpeg", "jpg", jpeg],
    ["image/webp", "webp", webp],
  ] as const)("validates complete %s image structure and dimensions", async (expectedMime, extension, bytes) => {
    const setup = await fixture({
      grant: grant({ expectedMime }, bytes),
      http: {
        async request() {
          return response([bytes], {
            rawHeaders: [
              ["content-length", String(bytes.byteLength)],
              ["content-type", `${expectedMime}; x-onepix=verified`],
            ],
          });
        },
      },
    });

    await expect(setup.adapter.download(job(bytes))).resolves.toMatchObject({
      digest: digest(bytes),
      kind: "image",
    });
    expect(setup.artifacts.puts[0]?.path).toBe(`media/${outputId}.${extension}`);
  });

  it.each([
    [
      "image/jpeg",
      Buffer.from(
        "ffd8ffc00008080001000100ffda000201ffd9",
        "hex",
      ),
    ],
    [
      "image/webp",
      Buffer.from(
        "524946461600000057454250565038580a00000000000000000000000000",
        "hex",
      ),
    ],
  ] as const)(
    "requires complete trusted decoding for structurally plausible %s",
    async (expectedMime, bytes) => {
      const setup = await fixture({
        grant: grant({ expectedMime }, bytes),
        http: {
          async request() {
            return response([bytes], {
              rawHeaders: [
                ["content-length", String(bytes.byteLength)],
                ["content-type", expectedMime],
              ],
            });
          },
        },
      });

      await expectDiagnostic(
        setup.adapter.download(job(bytes)),
        "MEDIA_INPUT_INVALID",
      );
      expect(setup.artifacts.puts).toHaveLength(0);
    },
  );

  it("rejects bytes trailing the declared WebP RIFF container", async () => {
    const bytes = Buffer.concat([webp, Buffer.from("polyglot")]);
    const setup = await fixture({
      grant: grant({ expectedMime: "image/webp" }, bytes),
      http: {
        async request() {
          return response([bytes], {
            rawHeaders: [
              ["content-length", String(bytes.byteLength)],
              ["content-type", "image/webp"],
            ],
          });
        },
      },
    });

    await expectDiagnostic(setup.adapter.download(job(bytes)), "MEDIA_INPUT_INVALID");
    expect(setup.artifacts.puts).toHaveLength(0);
  });

  it.each([
    ["audio", "audio/mpeg", [{ channels: 2, codec_name: "mp3", codec_type: "audio", sample_rate: 48_000 }]],
    ["video", "video/mp4", [{
      codec_name: "h264",
      codec_type: "video",
      height: 360,
      pixel_format: "yuv420p",
      r_frame_rate: "30/1",
      width: 640,
    }]],
  ] as const)("validates %s through ffprobe before publication", async (kind, expectedMime, streams) => {
    const bytes = Buffer.from(`${kind}-candidate`);
    const probe = vi.fn(async (path: string): Promise<NormalizedProbe> => {
      expect(path).not.toContain(outputId);
      return {
        format: { duration: 1, format_name: kind === "audio" ? "mp3" : "mp4" },
        streams: streams.map((stream) => ({ ...stream })),
      };
    });
    const setup = await fixture({
      grant: grant({
        expectedMime,
        maxBytes: 1024,
        mediaKind: kind,
      }, bytes),
      http: {
        async request() {
          return response([bytes], {
            rawHeaders: [
              ["content-length", String(bytes.byteLength)],
              ["content-type", expectedMime],
            ],
          });
        },
      },
      probe: { probe },
    });

    const artifact = await setup.adapter.download(job(bytes, kind));

    expect((artifact as ArtifactRef).kind).toBe(kind);
    expect(probe).toHaveBeenCalledOnce();
    expect(setup.artifacts.puts).toHaveLength(1);
  });

  it("rejects ffprobe role mismatch and preserves termination-failed workspaces", async () => {
    const bytes = Buffer.from("video-candidate");
    const mismatch = await fixture({
      grant: grant({ expectedMime: "video/mp4", mediaKind: "video" }, bytes),
      http: {
        async request() {
          return response([bytes], {
            rawHeaders: [
              ["content-length", String(bytes.byteLength)],
              ["content-type", "video/mp4"],
            ],
          });
        },
      },
      probe: {
        async probe() {
          return {
            format: { duration: 1, format_name: "mp4" },
            streams: [{
              channels: 2,
              codec_name: "aac",
              codec_type: "audio",
              sample_rate: 48_000,
            }],
          };
        },
      },
    });
    await expectDiagnostic(mismatch.adapter.download(job(bytes, "video")), "MEDIA_INPUT_INVALID");
    expect(await readdir(mismatch.root)).toEqual([]);

    const preserved = await fixture({
      grant: grant({ expectedMime: "video/mp4", mediaKind: "video" }, bytes),
      http: {
        async request() {
          return response([bytes], {
            rawHeaders: [
              ["content-length", String(bytes.byteLength)],
              ["content-type", "video/mp4"],
            ],
          });
        },
      },
      probe: {
        async probe() {
          throw Object.assign(new Error("stable"), {
            diagnostic: {
              code: "MEDIA_PROCESS_FAILED",
              correlation_id: correlationId,
              detail: "Media process termination failed",
              retryable: false,
              stage: "media",
            },
          });
        },
      },
    });
    await expectDiagnostic(
      preserved.adapter.download(job(bytes, "video")),
      "MEDIA_INPUT_INVALID",
    );
    const entries = await readdir(preserved.root);
    expect(entries).toHaveLength(1);
    await expect(access(join(preserved.root, entries[0]!))).resolves.toBeUndefined();
  });

  it("rejects candidate replacement between integrity verification and probe", async () => {
    const bytes = Buffer.from("video-candidate");
    const setup = await fixture({
      grant: grant({ expectedMime: "video/mp4", mediaKind: "video" }, bytes),
      http: {
        async request() {
          return response([bytes], {
            rawHeaders: [
              ["content-length", String(bytes.byteLength)],
              ["content-type", "video/mp4"],
            ],
          });
        },
      },
      probe: {
        async probe(path) {
          await writeFile(path, "different-probed-bytes");
          return {
            format: { duration: 1, format_name: "mp4" },
            streams: [{
              codec_name: "h264",
              codec_type: "video",
              height: 360,
              width: 640,
            }],
          };
        },
      },
    });

    await expectDiagnostic(
      setup.adapter.download(job(bytes, "video")),
      "DOWNLOAD_INTEGRITY_FAILED",
    );
    expect(setup.artifacts.puts).toHaveLength(0);
    expect(await readdir(setup.root)).toEqual([]);
  });

  it("linearizes cancellation around the single ArtifactStore commit point", async () => {
    const bytes = Buffer.from("video-commit");
    const beforePut = new AbortController();
    const beforePutStore = memoryArtifacts();
    const cancelled = await fixture({
      artifactStore: beforePutStore.store,
      grant: grant({ expectedMime: "video/mp4", mediaKind: "video" }, bytes),
      http: {
        async request() {
          return response([bytes], {
            rawHeaders: [
              ["content-length", String(bytes.byteLength)],
              ["content-type", "video/mp4"],
            ],
          });
        },
      },
      probe: {
        async probe() {
          beforePut.abort();
          return {
            format: { duration: 1, format_name: "mp4" },
            streams: [{
              codec_name: "h264",
              codec_type: "video",
              height: 360,
              width: 640,
            }],
          };
        },
      },
      signal: beforePut.signal,
    });
    await expectDiagnostic(cancelled.adapter.download(job(bytes, "video")), "MEDIA_CANCELLED");
    expect(beforePutStore.puts).toHaveLength(0);

    const duringPut = new AbortController();
    const put = vi.fn<ArtifactStore["put"]>(async (input) => {
      duringPut.abort();
      return {
        created_at: "2026-07-18T00:00:00.000Z",
        kind: input.kind,
        path: input.path,
        schema_version: 1,
        sha256: digest(input.bytes),
        size: input.bytes.byteLength,
        task_id: input.task_id,
      };
    });
    const committed = await fixture({
      artifactStore: {
        async get() {
          return undefined;
        },
        async list() {
          return [];
        },
        put,
      },
      signal: duringPut.signal,
    });
    await expect(committed.adapter.download(job())).resolves.toMatchObject({
      digest: digest(png),
    });
    expect(put).toHaveBeenCalledOnce();
  });

  it("verifies the store record and does not turn post-commit cleanup into cancellation", async () => {
    const mismatchPut = vi.fn<ArtifactStore["put"]>(async (input) => ({
      created_at: "2026-07-18T00:00:00.000Z",
      kind: input.kind,
      path: input.path,
      schema_version: 1,
      sha256: "0".repeat(64),
      size: input.bytes.byteLength,
      task_id: input.task_id,
    }));
    const mismatch = await fixture({
      artifactStore: {
        async get() {
          return undefined;
        },
        async list() {
          return [];
        },
        put: mismatchPut,
      },
    });
    await expectDiagnostic(mismatch.adapter.download(job()), "MEDIA_INPUT_INVALID");
    expect(mismatchPut).toHaveBeenCalledOnce();

    const cleanupFailure = await fixture({
      workspaceFactory: async (root, ownedTaskId) => {
        const workspace = await TaskMediaWorkspace.create(root, ownedTaskId);
        const cleanup = workspace.cleanup.bind(workspace);
        Object.defineProperty(workspace, "cleanup", {
          value: async () => {
            await cleanup();
            throw new Error("private cleanup failure");
          },
        });
        return workspace;
      },
    });
    await expect(cleanupFailure.adapter.download(job())).resolves.toMatchObject({
      digest: digest(png),
    });
  });
});
