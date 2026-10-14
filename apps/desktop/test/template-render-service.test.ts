import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

import type { RenderUseCaseRequest } from "@onepix/application";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import { mediaLimits, renderResultSchema } from "@onepix/media";
import { describe, expect, it, vi } from "vitest";

import {
  TemplateRenderService,
  prepareFrameRenderOperation,
  type TemplateRenderServiceDependencies,
} from "../src/utility/media/template-render-service.js";

const taskId = "task_01j00000000000000000000000";
const foreignTaskId = "task_02j00000000000000000000000";
const requestId = "render_01j00000000000000000000000";
const correlationId = "correlation_01j00000000000000000000000";
const bundleDigest = "a".repeat(64);

function png(width = 320, height = 180, alpha = 0): Uint8Array<ArrayBuffer> {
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
  for (let row = 0; row < height; row += 1) {
    const start = row * (width * 4 + 1) + 1;
    for (let column = 0; column < width; column += 1) {
      rows.set([20, 120, 220, alpha], start + column * 4);
    }
  }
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

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    agentMetadata: {
      compatibleInputs: [],
      summary: "Shared render fixture",
      tags: ["fixture"],
      visualTraits: ["deterministic"],
    },
    assets: [],
    capabilities: { inputs: [], media: [] },
    canvas: { dpr: 1, height: 180, width: 320 },
    category: "static",
    digest: bundleDigest,
    displayName: "Shared render fixture",
    entry: "index.html",
    files: [{
      license: "Apache-2.0",
      mediaType: "text/html",
      path: "index.html",
      sha256: "d".repeat(64),
      size: 1,
    }],
    fonts: [],
    hidden: false,
    id: "onepix.320x180.test-card",
    parameters: { title: { type: "string" } },
    schemaVersion: 1,
    version: "1.0.0",
    ...overrides,
  };
}

function input(overrides: Partial<RenderUseCaseRequest> = {}): RenderUseCaseRequest {
  return {
    budget: {
      max_bytes: mediaLimits.maxPngBytes,
      max_duration_ms: mediaLimits.renderTimeoutMs,
      timeout_ms: mediaLimits.renderTimeoutMs,
    },
    bundle: {
      digest: bundleDigest,
      id: "onepix.320x180.test-card",
      version: "1.0.0",
    } as RenderUseCaseRequest["bundle"],
    expected_canvas: { height: 180, width: 320 },
    parameters: { title: "Frame" },
    purpose: "frame",
    resource_grants: {},
    task_id: taskId,
    ...overrides,
  };
}

function result(bytes = png(), overrides: Record<string, unknown> = {}) {
  const copy = new Uint8Array(bytes);
  return renderResultSchema.parse({
    correlation_id: correlationId,
    diagnostics: [],
    has_alpha: true,
    height: 180,
    png: copy.buffer,
    png_sha256: createHash("sha256").update(copy).digest("hex"),
    render_duration_ms: 12,
    schema_version: 1,
    task_id: taskId,
    width: 320,
    ...overrides,
  });
}

function harness(overrides: Partial<TemplateRenderServiceDependencies> = {}) {
  const bytes = png();
  const bridge = vi.fn<TemplateRenderServiceDependencies["bridge"]["render"]>(
    async () => result(bytes),
  );
  const dependencies: TemplateRenderServiceDependencies = {
    artifactStore: {
      async list() {
        return [];
      },
    },
    bridge: { render: bridge },
    bundleLoader: {
      async load() {
        return { manifest: manifest() };
      },
    },
    ids: {
      nextCorrelationId: () => correlationId,
      nextRenderRequestId: () => requestId,
    },
    resourceResolver: {
      async resolve() {
        throw new Error("No ResourceRef expected");
      },
    },
    ...overrides,
  };
  return {
    bridge,
    bytes,
    service: new TemplateRenderService(dependencies),
  };
}

describe("TemplateRenderService", () => {
  it("admits the exact request before dispatch and records detached verified output before returning", async () => {
    const events: string[] = [];
    const state = harness({ bridge: { async render(payload) {
      events.push("render");
      expect(payload.request.parameters.title).toBe("Frame");
      expect(payload.request.request_id).toBe(requestId);
      return result();
    } } });
    const rendered = await state.service.execute(input(), new AbortController().signal, false, {
      async beforeDispatch(request) {
        events.push("admit");
        expect(request).toMatchObject({ request_id: requestId, correlation_id: correlationId, task_id: taskId, bundle: { digest: bundleDigest } });
        request.parameters.title = "cannot substitute the admitted input";
      },
      async afterVerified(request, verified) {
        events.push("record");
        expect(request.parameters.title).toBe("Frame");
        expect(createHash("sha256").update(verified.bytes).digest("hex")).toBe(verified.digest);
        verified.bytes[0] = 0;
      },
    });
    expect(events).toEqual(["admit", "render", "record"]);
    expect(rendered.bytes[0]).toBe(0x89);
    expect(createHash("sha256").update(rendered.bytes).digest("hex")).toBe(rendered.digest);
  });

  it("does not dispatch without durable admission or return success without terminal recording", async () => {
    const admissionFailure = harness();
    await expect(admissionFailure.service.execute(input(), new AbortController().signal, false, {
      async beforeDispatch() { throw new Error("admission unavailable"); },
      async afterVerified() { throw new Error("unreachable"); },
    })).rejects.toThrow("admission unavailable");
    expect(admissionFailure.bridge).not.toHaveBeenCalled();
    const terminalFailure = harness();
    await expect(terminalFailure.service.execute(input(), new AbortController().signal, false, {
      async beforeDispatch() {},
      async afterVerified() { throw new Error("terminal persistence unavailable"); },
    })).rejects.toThrow("terminal persistence unavailable");
    expect(terminalFailure.bridge).toHaveBeenCalledTimes(1);
    let recorded = false;
    const corrupted = harness({ bridge: { async render() { return result(png(), { png_sha256: "f".repeat(64) }); } } });
    await expect(corrupted.service.execute(input(), new AbortController().signal, false, {
      async beforeDispatch() {},
      async afterVerified() { recorded = true; },
    })).rejects.toThrow(/PNG/);
    expect(recorded).toBe(false);
  });

  it("returns measured text bound to the original PNG and request, rejecting missing or changed evidence", async () => {
    const measurement = {
      field: "title", content: "山河 · 2026",
      bounds: [{ x: 20.25, y: 30.5, width: 190.5, height: 25.25 }],
      box: { x: 20, y: 25, width: 280, height: 40 },
      font: { family: "onePixSansSC", size_px: 24, weight: "400", ready: true },
      visible: true, overflow: false,
    };
    for (const purpose of ["frame", "preview"] as const) {
      const state = harness({ bridge: { async render(payload) {
        expect(payload.request.measure_text).toEqual(["title"]);
        return result(png(), { text_measurements: [measurement] });
      } } });
      const verified = await state.service.execute(input({
        purpose, measure_text: ["title"], parameters: { title: "山河 · 2026" },
      }), new AbortController().signal);
      expect(verified.text_measurements).toEqual([measurement]);
      expect(verified.render_receipt).toMatchObject({
        request_id: requestId, correlation_id: correlationId, task_id: taskId,
        png_sha256: verified.digest, renderer_id: "onepix.render-window",
      });
    }
    for (const text_measurements of [undefined, [{ ...measurement, content: "Other" }]]) {
      const state = harness({ bridge: { async render() { return result(png(), { text_measurements }); } } });
      await expect(state.service.execute(input({
        measure_text: ["title"], parameters: { title: "山河 · 2026" },
      }), new AbortController().signal)).rejects.toThrow();
    }
  });
  it("returns copied verified PNG evidence and no publication policy", async () => {
    const state = harness();

    const verified = await state.service.execute(
      input(),
      new AbortController().signal,
    );

    expect(verified).toEqual({
      bytes: expect.any(Uint8Array),
      digest: createHash("sha256").update(state.bytes).digest("hex"),
      has_alpha: true,
      height: 180,
      width: 320,
    });
    expect(verified.bytes).not.toBe(state.bytes);
    expect(verified.bytes).toEqual(state.bytes);
  });

  it("resolves an ArtifactRef through one owned manifest record into media only", async () => {
    const bytes = png(1, 1);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const artifact = artifactRefSchema.parse({
      digest,
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const list = vi.fn(async () => [{
      created_at: "2026-07-24T00:00:00.000Z",
      kind: "image",
      path: "generated/source.png",
      schema_version: 1 as const,
      sha256: digest,
      size: bytes.byteLength,
      task_id: taskId,
    }]);
    const state = harness({ artifactStore: { list } });

    await state.service.execute(
      input({ resource_grants: { image: artifact } }),
      new AbortController().signal,
    );

    expect(list).toHaveBeenCalledWith(taskId);
    expect(state.bridge.mock.calls[0]?.[0]).toMatchObject({
      grant_scope: {
        media: [{
          digest,
          media_type: "image/png",
          size: bytes.byteLength,
          target: artifact.id,
        }],
        resources: [],
      },
      request: { resource_grants: { image: artifact } },
    });
  });

  it("keeps ResourceRef resolution on its declared protocol", async () => {
    const resource = resourceRefSchema.parse({
      digest: "e".repeat(64),
      id: "res_01j00000000000000000000000",
      schema_version: 1,
      task_id: taskId,
    });
    const resolve = vi.fn(async () => ({
      digest: resource.digest,
      mediaType: "image/png",
      protocol: "resource" as const,
      size: 67,
      target: resource.id,
    }));
    const state = harness({ resourceResolver: { resolve } });

    await state.service.execute(
      input({ resource_grants: { image: resource } }),
      new AbortController().signal,
    );

    expect(resolve).toHaveBeenCalledOnce();
    expect(state.bridge.mock.calls[0]?.[0]).toMatchObject({
      grant_scope: {
        media: [],
        resources: [{ digest: resource.digest, target: resource.id }],
      },
    });
  });

  it.each([
    ["artifact manifest", { artifactStore: undefined }, artifactRefSchema.parse({
      digest: "e".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    })],
    ["resource resolver", { resourceResolver: undefined }, resourceRefSchema.parse({
      digest: "e".repeat(64),
      id: "res_01j00000000000000000000000",
      schema_version: 1,
      task_id: taskId,
    })],
  ])("rejects a grant when the %s service is missing", async (_name, dependencies, grant) => {
    const state = harness(dependencies);
    await expect(
      state.service.execute(
        input({ resource_grants: { image: grant } }),
        new AbortController().signal,
      ),
    ).rejects.toThrow(/unavailable/iu);
    expect(state.bridge).not.toHaveBeenCalled();
  });

  it("rejects ambiguous or missing ArtifactRef manifest ownership", async () => {
    const artifact = artifactRefSchema.parse({
      digest: "e".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const record = {
      created_at: "2026-07-24T00:00:00.000Z",
      kind: "image",
      path: "generated/source.png",
      schema_version: 1 as const,
      sha256: artifact.digest,
      size: 67,
      task_id: taskId,
    };
    for (const records of [
      [{ ...record, task_id: foreignTaskId }],
      [record, { ...record, path: "generated/duplicate.png" }],
    ]) {
      const state = harness({ artifactStore: { list: async () => records } });
      await expect(
        state.service.execute(
          input({ resource_grants: { image: artifact } }),
          new AbortController().signal,
        ),
      ).rejects.toThrow(/resolution/iu);
      expect(state.bridge).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["bundle identity", () => harness({ bundleLoader: { load: async () => ({ manifest: manifest({ digest: "f".repeat(64) }) }) } }), () => input()],
    ["canvas", () => harness({ bundleLoader: { load: async () => ({ manifest: manifest({ canvas: { dpr: 1, height: 180, width: 321 } }) }) } }), () => input()],
    ["parameters", () => harness(), () => input({ parameters: { title: 42 } })],
    ["ambiguous binding", () => harness(), () => input({ resource_grants: { title: resourceRefSchema.parse({ digest: "e".repeat(64), id: "res_01j00000000000000000000000", schema_version: 1, task_id: taskId }) } })],
    ["resource ownership", () => harness(), () => input({ resource_grants: { image: resourceRefSchema.parse({ digest: "e".repeat(64), id: "res_01j00000000000000000000000", schema_version: 1, task_id: foreignTaskId }) } })],
    ["oversized PNG", () => harness(), () => input({ budget: { max_bytes: 1, max_duration_ms: 15_000, timeout_ms: 15_000 } })],
    ["incorrect hash", () => harness({ bridge: { render: async () => result(png(), { png_sha256: "f".repeat(64) }) } }), () => input()],
    ["RenderWindow failure", () => harness({ bridge: { render: async () => { throw new Error("Render bridge failed"); } } }), () => input()],
  ])("keeps %s as a verification failure", async (_name, create, createInput) => {
    await expect(
      create().service.execute(createInput(), new AbortController().signal),
    ).rejects.toThrow();
  });

  it("propagates cancellation and never returns verified evidence", async () => {
    const controller = new AbortController();
    const state = harness({
      bridge: {
        async render() {
          controller.abort(new DOMException("cancelled", "AbortError"));
          return result();
        },
      },
    });

    await expect(state.service.execute(input(), controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("snapshots the complete direct request before deferred work", async () => {
    let release!: () => void;
    const deferred = new Promise<void>((resolve) => { release = resolve; });
    const reference = resourceRefSchema.parse({
      digest: "e".repeat(64),
      id: "res_01j00000000000000000000000",
      schema_version: 1,
      task_id: taskId,
    });
    const state = harness({
      bundleLoader: {
        async load() {
          await deferred;
          return { manifest: manifest() };
        },
      },
      resourceResolver: {
        async resolve() {
          return {
            digest: reference.digest,
            mediaType: "image/png",
            protocol: "resource",
            size: 67,
            target: reference.id,
          };
        },
      },
    });
    const value = input({ resource_grants: { image: reference } });
    const rendering = state.service.execute(value, new AbortController().signal);
    const mutable = value as unknown as {
      budget: { max_bytes: number };
      expected_canvas: { width: number };
      parameters: Record<string, unknown>;
      purpose: string;
      resource_grants: Record<string, unknown>;
      task_id: string;
    };
    mutable.purpose = "preview";
    mutable.task_id = foreignTaskId;
    mutable.parameters.title = "mutated";
    mutable.expected_canvas.width = 1;
    mutable.budget.max_bytes = 1;
    mutable.resource_grants.image = {
      ...reference,
      digest: "f".repeat(64),
      id: "res_02j00000000000000000000000",
    };
    release();

    await expect(rendering).resolves.toBeDefined();
    expect(state.bridge.mock.calls[0]?.[0]).toMatchObject({
      request: {
        expected_canvas: { height: 180, width: 320 },
        parameters: { title: "Frame" },
        purpose: "frame",
        resource_grants: { image: reference },
        task_id: taskId,
      },
    });
  });

  it("rejects prepared-signal borrowing and snapshots the mismatched request", async () => {
    let releaseBundle!: () => void;
    const bundleReleased = new Promise<void>((resolve) => {
      releaseBundle = resolve;
    });
    const originalReference = resourceRefSchema.parse({
      digest: "e".repeat(64),
      id: "res_01j00000000000000000000000",
      schema_version: 1,
      task_id: taskId,
    });
    const mutatedReference = resourceRefSchema.parse({
      digest: "f".repeat(64),
      id: "res_02j00000000000000000000000",
      schema_version: 1,
      task_id: foreignTaskId,
    });
    const prepared = prepareFrameRenderOperation(
      input({
        budget: { ...input().budget, timeout_ms: 250 },
      }),
      new AbortController().signal,
    );
    const bridge = vi.fn<TemplateRenderServiceDependencies["bridge"]["render"]>(
      async (_payload, signal) =>
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
    );
    const state = harness({
      bridge: { render: bridge },
      bundleLoader: {
        async load() {
          await bundleReleased;
          return { manifest: manifest() };
        },
      },
      resourceResolver: {
        async resolve(reference) {
          return {
            digest: reference.digest,
            mediaType: "image/png",
            protocol: "resource",
            size: 67,
            target: reference.id,
          };
        },
      },
    });
    const value = input({
      budget: { ...input().budget, timeout_ms: 20 },
      resource_grants: { image: originalReference },
    });
    const startedAt = Date.now();
    const rendering = state.service.execute(value, prepared.signal, true);
    const mutable = value as unknown as {
      purpose: string;
      resource_grants: Record<string, unknown>;
      task_id: string;
    };
    mutable.purpose = "preview";
    mutable.task_id = foreignTaskId;
    mutable.resource_grants.image = mutatedReference;
    releaseBundle();

    await expect(rendering).rejects.toMatchObject({ name: "TimeoutError" });
    expect(Date.now() - startedAt).toBeLessThan(150);
    expect(bridge.mock.calls[0]?.[0]).toMatchObject({
      request: {
        purpose: "frame",
        resource_grants: { image: originalReference },
        task_id: taskId,
        timeout_ms: 20,
      },
    });
  });

  it("uses an exact prepared snapshot and signal pair without another deadline", async () => {
    const prepared = prepareFrameRenderOperation(
      input({ budget: { ...input().budget, timeout_ms: 250 } }),
      new AbortController().signal,
    );
    const load = vi.fn(async (
      _id: string,
      _version: string,
      _digest: string,
      signal?: AbortSignal,
    ) => {
      expect(signal).toBe(prepared.signal);
      return { manifest: manifest() };
    });
    const bridge = vi.fn<TemplateRenderServiceDependencies["bridge"]["render"]>(
      async (_payload, signal) => {
        expect(signal).toBe(prepared.signal);
        return result();
      },
    );
    const state = harness({
      bridge: { render: bridge },
      bundleLoader: { load },
    });

    await expect(
      state.service.execute(prepared.input, prepared.signal, true),
    ).resolves.toBeDefined();
    expect(load).toHaveBeenCalledOnce();
    expect(bridge).toHaveBeenCalledOnce();
  });

  it("rejects distinct tagged references that collide by digest before resolution", async () => {
    const artifact = artifactRefSchema.parse({
      digest: "e".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const collisions = [
      { ...artifact, id: "art_02j00000000000000000000000" },
      { ...artifact, kind: "video" as const },
      resourceRefSchema.parse({
        digest: artifact.digest,
        id: "res_01j00000000000000000000000",
        schema_version: 1,
        task_id: taskId,
      }),
    ];
    for (const collision of collisions) {
      const list = vi.fn(async () => []);
      const resolve = vi.fn(async () => {
        throw new Error("must not resolve");
      });
      const state = harness({
        artifactStore: { list },
        resourceResolver: { resolve },
      });
      await expect(state.service.execute(input({
        resource_grants: { background: artifact, image: collision },
      }), new AbortController().signal)).rejects.toThrow(
        "Render grant digest must identify one exact reference",
      );
      expect(list).not.toHaveBeenCalled();
      expect(resolve).not.toHaveBeenCalled();
      expect(state.bridge).not.toHaveBeenCalled();
    }
  });

  it.each(["abort", "timeout"] as const)(
    "bounds a never-settling ArtifactStore.list on %s",
    async (mode) => {
      const artifact = artifactRefSchema.parse({
        digest: "e".repeat(64),
        id: "art_01j00000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id: taskId,
      });
      const state = harness({ artifactStore: { list: async () => new Promise<never>(() => {}) } });
      const controller = new AbortController();
      const rendering = state.service.execute(
        input({
          budget: { ...input().budget, timeout_ms: mode === "timeout" ? 5 : 15_000 },
          resource_grants: { image: artifact },
        }),
        controller.signal,
      );
      if (mode === "abort") {
        controller.abort(new DOMException("cancelled", "AbortError"));
      }
      await expect(rendering).rejects.toMatchObject({
        name: mode === "abort" ? "AbortError" : "TimeoutError",
      });
      expect(state.bridge).not.toHaveBeenCalled();
    },
  );

  it("consumes a late ArtifactStore.list rejection after cancellation", async () => {
    let rejectList!: (error: Error) => void;
    const list = new Promise<never>((_resolve, reject) => { rejectList = reject; });
    const artifact = artifactRefSchema.parse({
      digest: "e".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const controller = new AbortController();
    const state = harness({ artifactStore: { list: async () => list } });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const rendering = state.service.execute(
        input({ resource_grants: { image: artifact } }),
        controller.signal,
      );
      await Promise.resolve();
      controller.abort(new DOMException("cancelled", "AbortError"));
      await expect(rendering).rejects.toMatchObject({ name: "AbortError" });
      rejectList(new Error("late list rejection"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
