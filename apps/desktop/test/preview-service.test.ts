import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

import type { ArtifactPutRequest } from "@onepix/application";
import {
  previewCreateInputSchema,
  renderBridgeTerminalSchema,
  utilityCommandSchema,
  utilityEventSchema,
  type RenderGrantScope,
  type UtilityEvent,
} from "@onepix/contracts";
import {
  renderResultSchema,
  type RenderRequest,
  type RenderResult,
} from "@onepix/media";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import { describe, expect, it, vi } from "vitest";

import {
  PreviewService,
  UtilityRenderBridgeClient,
  type UtilityBridgeMessagePort,
  type UtilityRenderBridgePort,
  type UtilityRenderBridgeClientDependencies,
} from "../src/utility/media/preview-service.js";

const taskId = "task_01j00000000000000000000000";
const requestId = "render_01j00000000000000000000000";
const correlationId = "correlation_01j00000000000000000000000";
const previewId = "preview_01j00000000000000000000000";
const bundleDigest = "a".repeat(64);

function png(width = 320, height = 180, alpha = 0): Uint8Array {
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
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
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

function renderRequest(): RenderRequest {
  return {
    bundle: {
      digest: bundleDigest,
      id: "onepix.320x180.test-card",
      version: "1.0.0",
    } as RenderRequest["bundle"],
    correlation_id: correlationId,
    expected_canvas: { height: 180, width: 320 },
    max_png_bytes: 24 * 1024 * 1024,
    parameters: { title: "Preview" },
    purpose: "preview",
    request_id: requestId,
    resource_grants: {},
    schema_version: 1,
    task_id: taskId,
    timeout_ms: 15_000,
  };
}

function grantScope(): RenderGrantScope {
  return {
    bundle: renderRequest().bundle,
    media: [],
    purpose: "preview",
    resources: [],
    task_id: taskId,
  };
}

function renderResult(bytes = png()): RenderResult {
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
  });
}

type Listener = (...args: unknown[]) => void;

class FakePort implements UtilityBridgeMessagePort {
  readonly listeners = new Map<string, Set<Listener>>();
  closeCalls = 0;
  startCalls = 0;

  close(): void {
    this.closeCalls += 1;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener(...args);
    }
  }

  off(event: "close" | "message", listener: Listener): void {
    this.listeners.get(event)?.delete(listener);
  }

  on(event: "close" | "message", listener: Listener): void {
    const listeners = this.listeners.get(event) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(event, listeners);
  }

  start(): void {
    this.startCalls += 1;
  }
}

type BridgeTimer = UtilityRenderBridgeClientDependencies["timer"];

class FakeTimer implements BridgeTimer {
  readonly entries: Array<{
    callback: () => void;
    cleared: boolean;
    delayMs: number;
  }> = [];

  clearTimeout(handle: unknown): void {
    const entry = this.entries[Number(handle)];
    if (entry !== undefined) {
      entry.cleared = true;
    }
  }

  fire(index = 0): void {
    const entry = this.entries[index];
    if (entry === undefined || entry.cleared) {
      throw new Error("No active timer");
    }
    entry.callback();
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const index = this.entries.length;
    this.entries.push({ callback, cleared: false, delayMs });
    return index;
  }
}

function bridgeHarness() {
  const events: UtilityEvent[] = [];
  const timer = new FakeTimer();
  const client = new UtilityRenderBridgeClient({
    clock: { now: () => new Date("2026-07-18T00:00:00.000Z") },
    publish: (event) => events.push(utilityEventSchema.parse(event)),
    timer,
  });
  return { client, events, timer };
}

describe("UtilityRenderBridgeClient", () => {
  it.each([
    ["Missing glyph in the selected fonts. Choose another font or change the text.", "Missing glyph in the selected fonts. Choose another font or change the text."],
    ["Missing glyph in the selected fonts. SECRET", "Render bridge failed"],
  ])("reports only the fixed missing-glyph message for %s", async (message, expected) => {
    const { client } = bridgeHarness();
    const operation = client.render(
      { grant_scope: grantScope(), request: renderRequest() },
      new AbortController().signal,
    );
    const port = new FakePort();
    const owner = { correlation_id: correlationId, request_id: requestId, schema_version: 1, task_id: taskId };
    client.attach(utilityCommandSchema.parse({
      ...owner, timestamp: "2026-07-18T00:00:00.000Z", type: "render.bridge",
    }), port);
    port.emit("message", { data: renderBridgeTerminalSchema.parse({
      ...owner, error: { code: "RENDER_FAILED", message }, type: "render.failed",
    }) });
    await expect(operation).rejects.toMatchObject({ message: expected });
  });

  it("publishes JSON-safe metadata, accepts one matching port, and copies one terminal PNG", async () => {
    const { client, events } = bridgeHarness();
    const operation = client.render(
      { grant_scope: grantScope(), request: renderRequest() },
      new AbortController().signal,
    );
    const port = new FakePort();

    client.attach(
      utilityCommandSchema.parse({
        correlation_id: correlationId,
        request_id: requestId,
        schema_version: 1,
        task_id: taskId,
        timestamp: "2026-07-18T00:00:00.000Z",
        type: "render.bridge",
      }),
      port,
    );
    const expected = renderResult();
    port.emit("message", {
      data: renderBridgeTerminalSchema.parse({
        request_id: requestId,
        result: expected,
        schema_version: 1,
        type: "render.completed",
      }),
    });

    const completed = await operation;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      request_id: requestId,
      type: "render.requested",
    });
    expect(JSON.parse(JSON.stringify(events[0]))).toEqual(events[0]);
    expect(completed.png).not.toBe(expected.png);
    expect(new Uint8Array(completed.png)).toEqual(new Uint8Array(expected.png));
    expect(port.startCalls).toBe(1);
    expect(port.closeCalls).toBe(1);
  });

  it.each([
    ["wrong request", { request_id: "render_02j00000000000000000000000" }],
    ["wrong correlation", { correlation_id: "correlation_02j00000000000000000000000" }],
    ["wrong task", { task_id: "task_02j00000000000000000000000" }],
    ["wrong width", { width: 321 }],
    ["wrong height", { height: 181 }],
  ])("rejects a terminal with %s ownership", async (_name, resultOverride) => {
    const { client } = bridgeHarness();
    const operation = client.render(
      { grant_scope: grantScope(), request: renderRequest() },
      new AbortController().signal,
    );
    const port = new FakePort();
    client.attach(
      utilityCommandSchema.parse({
        correlation_id: correlationId,
        request_id: requestId,
        schema_version: 1,
        task_id: taskId,
        timestamp: "2026-07-18T00:00:00.000Z",
        type: "render.bridge",
      }),
      port,
    );
    const terminal = {
      request_id: requestId,
      result: { ...renderResult(), ...resultOverride },
      schema_version: 1,
      type: "render.completed",
    };
    port.emit("message", { data: terminal });

    await expect(operation).rejects.toThrow(/render bridge/iu);
  });

  it("rejects duplicate attachment, timeout, cancellation, close, and disposal without late settlement", async () => {
    const timeoutHarness = bridgeHarness();
    const timedOut = timeoutHarness.client.render(
      { grant_scope: grantScope(), request: renderRequest() },
      new AbortController().signal,
    );
    expect(timeoutHarness.timer.entries[0]?.delayMs).toBe(15_000);
    timeoutHarness.timer.fire();
    await expect(timedOut).rejects.toThrow(/timed out/iu);

    const cancelHarness = bridgeHarness();
    const controller = new AbortController();
    const cancelled = cancelHarness.client.render(
      { grant_scope: grantScope(), request: renderRequest() },
      controller.signal,
    );
    const cancelPort = new FakePort();
    cancelHarness.client.attach(
      utilityCommandSchema.parse({
        correlation_id: correlationId,
        request_id: requestId,
        schema_version: 1,
        task_id: taskId,
        timestamp: "2026-07-18T00:00:00.000Z",
        type: "render.bridge",
      }),
      cancelPort,
    );
    expect(() =>
      cancelHarness.client.attach(
        utilityCommandSchema.parse({
          correlation_id: correlationId,
          request_id: requestId,
          schema_version: 1,
          task_id: taskId,
          timestamp: "2026-07-18T00:00:00.000Z",
          type: "render.bridge",
        }),
        new FakePort(),
      ),
    ).toThrow(/duplicate/iu);
    controller.abort(new DOMException("cancelled", "AbortError"));
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelPort.closeCalls).toBe(1);

    const closeHarness = bridgeHarness();
    const closed = closeHarness.client.render(
      { grant_scope: grantScope(), request: renderRequest() },
      new AbortController().signal,
    );
    const closedPort = new FakePort();
    closeHarness.client.attach(
      utilityCommandSchema.parse({
        correlation_id: correlationId,
        request_id: requestId,
        schema_version: 1,
        task_id: taskId,
        timestamp: "2026-07-18T00:00:00.000Z",
        type: "render.bridge",
      }),
      closedPort,
    );
    closedPort.emit("close");
    await expect(closed).rejects.toThrow(/closed/iu);

    const disposeHarness = bridgeHarness();
    const disposed = disposeHarness.client.render(
      { grant_scope: grantScope(), request: renderRequest() },
      new AbortController().signal,
    );
    disposeHarness.client.dispose();
    await expect(disposed).rejects.toThrow(/disposed/iu);
    await expect(
      disposeHarness.client.render(
        { grant_scope: grantScope(), request: renderRequest() },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/disposed/iu);
  });
});

function previewInput() {
  return {
    budget: {
      max_bytes: 24 * 1024 * 1024,
      max_duration_ms: 15_000,
      timeout_ms: 15_000,
    },
    ...previewCreateInputSchema.parse({
      bundle: renderRequest().bundle,
      expected_canvas: { height: 180, width: 320 },
      parameters: { title: "Preview" },
      resource_grants: {},
      task_id: taskId,
    }),
    purpose: "preview" as const,
  };
}

function manifest() {
  return {
    agentMetadata: {
      compatibleInputs: [],
      summary: "Preview fixture",
      tags: ["fixture"],
      visualTraits: ["deterministic"],
    },
    assets: [],
    capabilities: { inputs: [], media: [] },
    canvas: { dpr: 1, height: 180, width: 320 },
    category: "static",
    digest: bundleDigest,
    displayName: "Preview fixture",
    entry: "index.html",
    files: [
      {
        license: "Apache-2.0",
        mediaType: "text/html",
        path: "index.html",
        sha256: "d".repeat(64),
        size: 1,
      },
    ],
    fonts: [],
    hidden: false,
    id: "onepix.320x180.test-card",
    parameters: { title: { type: "string" } },
    schemaVersion: 1,
    version: "1.0.0",
  };
}

function serviceHarness(overrides: Record<string, unknown> = {}) {
  const bytes = png();
  const digest = createHash("sha256").update(bytes).digest("hex");
  const puts: ArtifactPutRequest[] = [];
  const bridge = vi.fn<UtilityRenderBridgePort["render"]>(
    async () => renderResult(bytes),
  );
  const service = new PreviewService({
    artifactStore: {
      async put(input: ArtifactPutRequest, signal: AbortSignal) {
        if (signal.aborted) {
          throw signal.reason;
        }
        puts.push(input);
        return {
          created_at: "2026-07-18T00:00:00.000Z",
          kind: "preview",
          path: `previews/${digest}.png`,
          schema_version: 1,
          sha256: digest,
          size: bytes.byteLength,
          task_id: taskId,
        };
      },
    },
    bridge: { render: bridge },
    bundleLoader: {
      async load() {
        return { manifest: manifest() };
      },
    },
    clock: { now: () => new Date("2026-07-18T00:00:00.000Z") },
    ids: {
      nextCorrelationId: () => correlationId,
      nextPreviewId: () => previewId,
      nextRenderRequestId: () => requestId,
    },
    previewTtlMs: 300_000,
    resourceResolver: {
      async resolve() {
        throw new Error("No resource should be resolved");
      },
    },
    ...overrides,
  } as never);
  return { bridge, bytes, digest, puts, service };
}

describe("PreviewService", () => {
  it("publishes verified bytes supplied by the shared executor without rerunning the bridge", async () => {
    const state = serviceHarness({
      templateRenderer: {
        async execute() {
          const bytes = png();
          return {
            bytes,
            digest: createHash("sha256").update(bytes).digest("hex"),
            has_alpha: true,
            height: 180,
            width: 320,
          };
        },
      },
    });

    await expect(
      state.service.render(previewInput(), new AbortController().signal),
    ).resolves.toMatchObject({ digest: state.digest, task_id: taskId });
    expect(state.bridge).not.toHaveBeenCalled();
    expect(state.puts).toHaveLength(1);
  });

  it("keeps Preview ResourceRef-only before calling an injected shared executor", async () => {
    const execute = vi.fn(async () => {
      throw new Error("must not execute");
    });
    const state = serviceHarness({ templateRenderer: { execute } });
    const artifact = artifactRefSchema.parse({
      digest: "e".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });

    await expect(
      state.service.render(
        { ...previewInput(), resource_grants: { image: artifact } },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    expect(state.puts).toEqual([]);
  });

  it("preserves purpose, budget, then Preview intent validation order", async () => {
    const execute = vi.fn();
    const state = serviceHarness({ templateRenderer: { execute } });
    const artifact = artifactRefSchema.parse({
      digest: "e".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    await expect(state.service.render({
      ...previewInput(),
      budget: { ...previewInput().budget, max_bytes: 0 },
      resource_grants: { image: artifact },
    }, new AbortController().signal)).rejects.toThrow("Preview budget is invalid");
    expect(execute).not.toHaveBeenCalled();
  });

  it("snapshots the complete Preview request before deferred bundle loading", async () => {
    let release!: () => void;
    const deferred = new Promise<void>((resolve) => { release = resolve; });
    const reference = resourceRefSchema.parse({
      digest: "e".repeat(64),
      id: "res_01j00000000000000000000000",
      schema_version: 1,
      task_id: taskId,
    });
    const state = serviceHarness({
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
    const value = {
      ...previewInput(),
      resource_grants: { image: reference },
    };
    const rendering = state.service.render(value, new AbortController().signal);
    const mutable = value as unknown as {
      parameters: Record<string, unknown>;
      purpose: string;
      resource_grants: Record<string, unknown>;
      task_id: string;
    };
    mutable.purpose = "frame";
    mutable.task_id = "task_02j00000000000000000000000";
    mutable.parameters.title = "mutated";
    mutable.resource_grants.image = artifactRefSchema.parse({
      digest: "f".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    release();

    await expect(rendering).resolves.toMatchObject({ task_id: taskId });
    expect(state.bridge.mock.calls[0]?.[0]).toMatchObject({
      request: {
        parameters: { title: "Preview" },
        purpose: "preview",
        resource_grants: { image: reference },
        task_id: taskId,
      },
    });
    expect(state.puts[0]?.task_id).toBe(taskId);
  });

  it("validates, renders, decodes, hashes, stores content-addressed bytes, and returns an expiring ref", async () => {
    const { bridge, bytes, digest, puts, service } = serviceHarness();

    const preview = await service.render(
      previewInput(),
      new AbortController().signal,
    );

    expect(bridge).toHaveBeenCalledOnce();
    expect(bridge.mock.calls[0]?.[0]).toMatchObject({
      grant_scope: {
        bundle: renderRequest().bundle,
        purpose: "preview",
        task_id: taskId,
      },
      request: {
        correlation_id: correlationId,
        max_png_bytes: 24 * 1024 * 1024,
        request_id: requestId,
        timeout_ms: 15_000,
      },
    });
    expect(puts).toEqual([
      {
        bytes: expect.any(Uint8Array),
        kind: "preview",
        path: `previews/${digest}.png`,
        task_id: taskId,
      },
    ]);
    expect(puts[0]?.bytes).not.toBe(bytes);
    expect(Array.from(puts[0]?.bytes ?? [])).toEqual(Array.from(bytes));
    expect(preview).toEqual({
      digest,
      expires_at: "2026-07-18T00:05:00.000Z",
      id: previewId,
      schema_version: 1,
      task_id: taskId,
    });
  });

  it("enforces the admitted byte, duration, and timeout budget before publication", async () => {
    const byteLimited = serviceHarness();
    await expect(byteLimited.service.render(
      {
        ...previewInput(),
        budget: {
          max_bytes: byteLimited.bytes.byteLength - 1,
          max_duration_ms: 15_000,
          timeout_ms: 1_234,
        },
      },
      new AbortController().signal,
    )).rejects.toThrow("Preview render result is invalid");
    expect(byteLimited.bridge.mock.calls[0]?.[0]).toMatchObject({
      request: {
        max_png_bytes: byteLimited.bytes.byteLength - 1,
        timeout_ms: 1_234,
      },
    });
    expect(byteLimited.puts).toEqual([]);

    const durationLimited = serviceHarness();
    await expect(durationLimited.service.render(
      {
        ...previewInput(),
        budget: {
          max_bytes: 24 * 1024 * 1024,
          max_duration_ms: 1,
          timeout_ms: 15_000,
        },
      },
      new AbortController().signal,
    )).rejects.toThrow("Preview render result is invalid");
    expect(durationLimited.puts).toEqual([]);
  });

  it("applies the admitted timeout to bundle loading before the render bridge", async () => {
    const state = serviceHarness({
      bundleLoader: {
        async load() {
          await new Promise((resolve) => setTimeout(resolve, 25));
          return { manifest: manifest() };
        },
      },
    });

    await expect(state.service.render(
      {
        ...previewInput(),
        budget: { ...previewInput().budget, timeout_ms: 5 },
      },
      new AbortController().signal,
    )).rejects.toMatchObject({ name: "TimeoutError" });
    expect(state.bridge).not.toHaveBeenCalled();
    expect(state.puts).toEqual([]);
  });

  it("validates a reused resource target once and grants its digest once", async () => {
    const reference = resourceRefSchema.parse({
      digest: "e".repeat(64),
      id: "res_01j00000000000000000000000",
      schema_version: 1,
      task_id: taskId,
    });
    const resolve = vi.fn(async () => ({
      digest: reference.digest,
      mediaType: "image/png",
      protocol: "resource" as const,
      size: 67,
      target: reference.id,
    }));
    const { bridge, service } = serviceHarness({
      resourceResolver: { resolve },
    });

    await service.render(
      {
        ...previewInput(),
        resource_grants: {
          background: reference,
          image: reference,
        },
      },
      new AbortController().signal,
    );

    expect(resolve).toHaveBeenCalledOnce();
    expect(bridge.mock.calls[0]?.[0]).toMatchObject({
      grant_scope: {
        media: [],
        resources: [
          {
            digest: reference.digest,
            target: reference.id,
          },
        ],
      },
      request: {
        resource_grants: {
          background: reference,
          image: reference,
        },
      },
    });
  });

  it("uses the shared operation signal through ArtifactStore publication", async () => {
    const bytes = png();
    const digest = createHash("sha256").update(bytes).digest("hex");
    let releaseCommit!: () => void;
    let markStarted!: () => void;
    const commitStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const commitReleased = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });
    let executionSignal: AbortSignal | undefined;
    const { service } = serviceHarness({
      templateRenderer: {
        async execute(_input: unknown, signal: AbortSignal) {
          executionSignal = signal;
          return { bytes, digest, has_alpha: true, height: 180, width: 320 };
        },
      },
      artifactStore: {
        async put(_input: ArtifactPutRequest, signal: AbortSignal) {
          expect(signal).toBe(executionSignal);
          expect(signal.aborted).toBe(false);
          markStarted();
          await Promise.race([
            commitReleased,
            new Promise<never>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            }),
          ]);
          return {
            created_at: "2026-07-18T00:00:00.000Z",
            kind: "preview",
            path: `previews/${digest}.png`,
            schema_version: 1,
            sha256: digest,
            size: bytes.byteLength,
            task_id: taskId,
          };
        },
      },
    });
    const controller = new AbortController();
    const rendering = service.render(previewInput(), controller.signal);

    await commitStarted;
    controller.abort(new DOMException("cancelled", "AbortError"));
    await expect(rendering).rejects.toMatchObject({ name: "AbortError" });
    releaseCommit();
  });

  it("keeps the admitted timeout active through publication", async () => {
    const bytes = png();
    const digest = createHash("sha256").update(bytes).digest("hex");
    let executionSignal: AbortSignal | undefined;
    const { service } = serviceHarness({
      templateRenderer: {
        async execute(_input: unknown, signal: AbortSignal) {
          executionSignal = signal;
          return { bytes, digest, has_alpha: true, height: 180, width: 320 };
        },
      },
      artifactStore: {
        async put(_input: ArtifactPutRequest, signal: AbortSignal) {
          expect(signal).toBe(executionSignal);
          return new Promise<never>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        },
      },
    });

    await expect(service.render({
      ...previewInput(),
      budget: { ...previewInput().budget, timeout_ms: 5 },
    }, new AbortController().signal)).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("never stores an invalid or aborted PNG", async () => {
    const invalidCases = [
      renderResult(png(321, 180)),
      { ...renderResult(), has_alpha: false },
      { ...renderResult(), png_sha256: "f".repeat(64) },
      { ...renderResult(), task_id: "task_02j00000000000000000000000" },
    ];
    for (const candidate of invalidCases) {
      const puts: unknown[] = [];
      const { service } = serviceHarness({
        artifactStore: {
          async put(input: unknown) {
            puts.push(input);
            throw new Error("must not commit");
          },
        },
        bridge: { render: async () => candidate },
      });
      await expect(
        service.render(previewInput(), new AbortController().signal),
      ).rejects.toThrow();
      expect(puts).toEqual([]);
    }

    const controller = new AbortController();
    const puts: unknown[] = [];
    const { service } = serviceHarness({
      artifactStore: {
        async put(input: unknown) {
          puts.push(input);
          throw new Error("must not commit");
        },
      },
      bridge: {
        async render() {
          controller.abort(new DOMException("cancelled", "AbortError"));
          return renderResult();
        },
      },
    });
    await expect(service.render(previewInput(), controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(puts).toEqual([]);
  });
});
