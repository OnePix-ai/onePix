import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

import type { ArtifactPutRequest, RenderUseCaseRequest } from "@onepix/application";
import { previewCreateInputSchema } from "@onepix/contracts";
import { type ArtifactRecord } from "@onepix/domain";
import { intendedArtifactSchema, renderResultSchema } from "@onepix/media";
import { describe, expect, it, vi } from "vitest";

import { FrameRenderService } from "../src/utility/media/frame-render-service.js";
import { PreviewService } from "../src/utility/media/preview-service.js";
import {
  TemplateRenderService,
  type VerifiedTemplateRender,
} from "../src/utility/media/template-render-service.js";

const taskId = "task_01j00000000000000000000000";
const requestId = "render_01j00000000000000000000000";
const correlationId = "correlation_01j00000000000000000000000";
const previewId = "preview_01j00000000000000000000000";
const bundleDigest = "a".repeat(64);

function png(): Uint8Array<ArrayBuffer> {
  const width = 320;
  const height = 180;
  const chunk = (type: string, payload: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), payload]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(payload.byteLength);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (width * 4 + 1));
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]));
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffff_ffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb8_8320 : 0);
    }
  }
  return (crc ^ 0xffff_ffff) >>> 0;
}

function manifest() {
  return {
    agentMetadata: { compatibleInputs: [], summary: "Parity", tags: ["fixture"], visualTraits: ["deterministic"] },
    assets: [],
    capabilities: { inputs: [], media: [] },
    canvas: { dpr: 1, height: 180, width: 320 },
    category: "static",
    digest: bundleDigest,
    displayName: "Parity",
    entry: "index.html",
    files: [{ license: "Apache-2.0", mediaType: "text/html", path: "index.html", sha256: "d".repeat(64), size: 1 }],
    fonts: [],
    hidden: false,
    id: "onepix.320x180.test-card",
    parameters: { title: { type: "string" } },
    schemaVersion: 1,
    version: "1.0.0",
  };
}

function request(purpose: "frame" | "preview"): RenderUseCaseRequest {
  return {
    budget: { max_bytes: 24 * 1024 * 1024, max_duration_ms: 15_000, timeout_ms: 15_000 },
    ...previewCreateInputSchema.parse({
      bundle: { digest: bundleDigest, id: "onepix.320x180.test-card", version: "1.0.0" },
      expected_canvas: { height: 180, width: 320 },
      parameters: { title: "Parity" },
      resource_grants: {},
      task_id: taskId,
    }),
    purpose,
  };
}

function parityHarness() {
  const bytes = png();
  const digest = createHash("sha256").update(bytes).digest("hex");
  const puts: ArtifactPutRequest[] = [];
  const records: ArtifactRecord[] = [];
  const artifactStore = {
    async put(input: ArtifactPutRequest) {
      puts.push(input);
      const record = {
        created_at: "2026-07-24T00:00:00.000Z",
        kind: input.kind,
        path: input.path,
        schema_version: 1 as const,
        sha256: digest,
        size: bytes.byteLength,
        task_id: input.task_id,
      };
      records.push(record);
      return record;
    },
    async list() {
      return records;
    },
  };
  const renderer = new TemplateRenderService({
    artifactStore,
    bridge: {
      async render() {
        const copy = new Uint8Array(bytes);
        return renderResultSchema.parse({
          correlation_id: correlationId,
          diagnostics: [],
          has_alpha: true,
          height: 180,
          png: copy.buffer,
          png_sha256: digest,
          render_duration_ms: 12,
          schema_version: 1,
          task_id: taskId,
          width: 320,
        });
      },
    },
    bundleLoader: { load: async () => ({ manifest: manifest() }) },
    ids: { nextCorrelationId: () => correlationId, nextRenderRequestId: () => requestId },
    resourceResolver: undefined,
  });
  const evidence: VerifiedTemplateRender[] = [];
  const templateRenderer = {
    async execute(input: RenderUseCaseRequest, signal: AbortSignal) {
      const verified = await renderer.execute(input, signal);
      evidence.push(verified);
      return verified;
    },
  };
  const preview = new PreviewService({
    artifactStore,
    bridge: { render: async () => { throw new Error("shared executor was bypassed"); } },
    bundleLoader: { load: async () => ({ manifest: manifest() }) },
    clock: { now: () => new Date("2026-07-24T00:00:00.000Z") },
    ids: {
      nextCorrelationId: () => correlationId,
      nextPreviewId: () => previewId,
      nextRenderRequestId: () => requestId,
    },
    previewTtlMs: 300_000,
    resourceResolver: { resolve: async () => { throw new Error("not used"); } },
    templateRenderer,
  });
  const frame = new FrameRenderService({ artifactStore, templateRenderer });
  return { bytes, digest, evidence, frame, preview, puts };
}

describe("FrameRenderService", () => {
  it("keeps Preview and frame verification identical while splitting publication ownership", async () => {
    const state = parityHarness();
    const intended = intendedArtifactSchema.parse({
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });

    const preview = await state.preview.render(request("preview"), new AbortController().signal);
    const frame = await state.frame.render(
      request("frame"),
      intended,
      7,
      new AbortController().signal,
    );

    expect(state.evidence).toHaveLength(2);
    expect(state.evidence.map(({ digest, has_alpha, height, width }) => ({ digest, has_alpha, height, width }))).toEqual([
      { digest: state.digest, has_alpha: true, height: 180, width: 320 },
      { digest: state.digest, has_alpha: true, height: 180, width: 320 },
    ]);
    expect(state.puts.map(({ kind, path, task_id }) => ({ kind, path, task_id }))).toEqual([
      { kind: "preview", path: `previews/${state.digest}.png`, task_id: taskId },
      { kind: "image", path: `frames/7/composed-${state.digest}.png`, task_id: taskId },
    ]);
    expect(preview).toMatchObject({ digest: state.digest, task_id: taskId });
    expect(frame).toEqual({ digest: state.digest, ...intended });
  });

  it.each([
    ["purpose", request("preview"), intendedArtifactSchema.parse({ id: "art_01j00000000000000000000000", kind: "image", schema_version: 1, task_id: taskId }), 0],
    ["owner", request("frame"), intendedArtifactSchema.parse({ id: "art_01j00000000000000000000000", kind: "image", schema_version: 1, task_id: "task_02j00000000000000000000000" }), 0],
    ["kind", request("frame"), intendedArtifactSchema.parse({ id: "art_01j00000000000000000000000", kind: "video", schema_version: 1, task_id: taskId }), 0],
    ["frame index", request("frame"), intendedArtifactSchema.parse({ id: "art_01j00000000000000000000000", kind: "image", schema_version: 1, task_id: taskId }), -1],
  ])("rejects invalid %s before shared execution", async (_name, value, intended, frameIndex) => {
    const execute = vi.fn<() => Promise<VerifiedTemplateRender>>();
    const service = new FrameRenderService({
      artifactStore: { put: vi.fn() },
      templateRenderer: { execute },
    });

    await expect(service.render(value, intended, frameIndex, new AbortController().signal)).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });

  it("validates every returned Artifact record field", async () => {
    const bytes = png();
    const digest = createHash("sha256").update(bytes).digest("hex");
    const verified = { bytes, digest, has_alpha: true, height: 180, width: 320 };
    const intended = intendedArtifactSchema.parse({
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const path = `frames/0/composed-${digest}.png`;
    const valid = {
      created_at: "2026-07-24T00:00:00.000Z",
      kind: "image",
      path,
      schema_version: 1 as const,
      sha256: digest,
      size: bytes.byteLength,
      task_id: taskId,
    };
    for (const invalid of [
      { ...valid, kind: "video" },
      { ...valid, path: "frames/0/other.png" },
      { ...valid, sha256: "f".repeat(64) },
      { ...valid, size: bytes.byteLength + 1 },
      { ...valid, task_id: "task_02j00000000000000000000000" },
    ]) {
      const service = new FrameRenderService({
        artifactStore: { put: async () => invalid },
        templateRenderer: { execute: async () => verified },
      });
      await expect(
        service.render(request("frame"), intended, 0, new AbortController().signal),
      ).rejects.toThrow("Frame artifact publication is invalid");
    }
  });

  it("reuses caller identity and deterministic path across retries", async () => {
    const state = parityHarness();
    const intended = intendedArtifactSchema.parse({
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });

    const first = await state.frame.render(request("frame"), intended, 3, new AbortController().signal);
    const second = await state.frame.render(request("frame"), intended, 3, new AbortController().signal);

    expect(second).toEqual(first);
    expect(state.puts.map(({ path }) => path)).toEqual([
      `frames/3/composed-${state.digest}.png`,
      `frames/3/composed-${state.digest}.png`,
    ]);
  });

  it("snapshots request and intended identity before shared execution", async () => {
    const bytes = png();
    const digest = createHash("sha256").update(bytes).digest("hex");
    let release!: () => void;
    const deferred = new Promise<void>((resolve) => { release = resolve; });
    const execute = vi.fn(async (
      _input: RenderUseCaseRequest,
      _signal: AbortSignal,
    ) => {
      await deferred;
      return { bytes, digest, has_alpha: true, height: 180, width: 320 };
    });
    const puts: ArtifactPutRequest[] = [];
    const service = new FrameRenderService({
      artifactStore: {
        async put(value) {
          puts.push(value);
          return {
            created_at: "2026-07-24T00:00:00.000Z",
            kind: "image",
            path: `frames/4/composed-${digest}.png`,
            schema_version: 1,
            sha256: digest,
            size: bytes.byteLength,
            task_id: taskId,
          };
        },
      },
      templateRenderer: { execute },
    });
    const value = request("frame");
    const intended = {
      id: "art_01j00000000000000000000000",
      kind: "image" as const,
      schema_version: 1 as const,
      task_id: taskId,
    };
    const rendering = service.render(value, intended, 4, new AbortController().signal);
    const mutable = value as unknown as {
      parameters: Record<string, unknown>;
      purpose: string;
      resource_grants: Record<string, unknown>;
      task_id: string;
    };
    mutable.purpose = "preview";
    mutable.task_id = "task_02j00000000000000000000000";
    mutable.parameters.title = "mutated";
    mutable.resource_grants.image = {
      digest: "e".repeat(64),
      id: "res_01j00000000000000000000000",
      schema_version: 1,
      task_id: taskId,
    };
    intended.id = "art_02j00000000000000000000000";
    release();

    await expect(rendering).resolves.toMatchObject({
      id: "art_01j00000000000000000000000",
      task_id: taskId,
    });
    expect(puts[0]?.task_id).toBe(taskId);
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      parameters: { title: "Parity" },
      purpose: "frame",
      resource_grants: {},
      task_id: taskId,
    });
  });

  it("uses one operation signal through frame publication cancellation", async () => {
    const bytes = png();
    const digest = createHash("sha256").update(bytes).digest("hex");
    let executionSignal: AbortSignal | undefined;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const service = new FrameRenderService({
      artifactStore: {
        async put(_input, signal) {
          expect(signal).toBe(executionSignal);
          markStarted();
          return new Promise<never>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        },
      },
      templateRenderer: {
        async execute(_input, signal) {
          executionSignal = signal;
          return { bytes, digest, has_alpha: true, height: 180, width: 320 };
        },
      },
    });
    const controller = new AbortController();
    const rendering = service.render(
      request("frame"),
      intendedArtifactSchema.parse({
        id: "art_01j00000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id: taskId,
      }),
      0,
      controller.signal,
    );
    await started;
    controller.abort(new DOMException("cancelled", "AbortError"));

    await expect(rendering).rejects.toMatchObject({ name: "AbortError" });
  });
});
