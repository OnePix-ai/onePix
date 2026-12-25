import { createHash } from "node:crypto";
import {
  mediaLimits,
  type RenderRequest,
} from "@onepix/media";
import { resourceRefSchema } from "@onepix/domain";
import { describe, expect, it, vi } from "vitest";

import {
  RenderGrantRegistry,
  type ActiveRenderGrant,
  type RenderGrantScope,
} from "../src/main/protocols/index.js";
import {
  createVerifiedRenderBootstrapFactory,
} from "../src/main/render-window/bootstrap.js";
import {
  RenderWindowPool,
  type RenderWindowExecutor,
} from "../src/main/render-window/pool.js";

const bundleDigest = "a".repeat(64);
const resourceDigest = "b".repeat(64);
const taskId = "task_01j00000000000000000000000";
function request(overrides: Partial<RenderRequest> = {}): RenderRequest {
  return {
    bundle: {
      digest: bundleDigest,
      id: "onepix.320x180.test-card",
      version: "1.0.0",
    },
    correlation_id: "correlation_01j00000000000000000000000",
    expected_canvas: { height: 180, width: 320 },
    max_png_bytes: mediaLimits.maxPngBytes,
    parameters: { enabled: true, title: "Hello" },
    purpose: "preview",
    request_id: "render_01j00000000000000000000000",
    resource_grants: {},
    schema_version: 1,
    task_id: taskId,
    timeout_ms: mediaLimits.renderTimeoutMs,
    ...overrides,
  } as RenderRequest;
}

function grantScope(
  overrides: Partial<RenderGrantScope> = {},
): RenderGrantScope {
  return {
    bundle: {
      digest: bundleDigest,
      id: "onepix.320x180.test-card",
      version: "1.0.0",
    },
    media: [],
    purpose: "preview",
    resources: [],
    taskId,
    ...overrides,
  };
}

function activeGrant(
  registry: RenderGrantRegistry,
  scope = grantScope(),
): ActiveRenderGrant {
  const token = registry.issue(scope, mediaLimits.renderTimeoutMs);
  const grant = registry.consume(token, scope);
  if (grant === undefined) {
    throw new Error("Test grant was not consumed");
  }
  return grant;
}

function descriptorManifest() {
  return {
    agentMetadata: {
      compatibleInputs: [],
      summary: "RenderWindow fixture",
      tags: ["fixture"],
      visualTraits: ["deterministic"],
    },
    assets: [],
    capabilities: { inputs: [], media: [] },
    canvas: { dpr: 1, height: 180, width: 320 },
    category: "static",
    digest: bundleDigest,
    displayName: "RenderWindow fixture",
    entry: "index.html",
    files: [
      {
        license: "Apache-2.0",
        mediaType: "text/html",
        path: "index.html",
        sha256: "d".repeat(64),
        size: 1,
      },
      {
        license: "Apache-2.0",
        mediaType: "font/woff2",
        path: "fonts/fixture.woff2",
        sha256: "e".repeat(64),
        size: 1,
      },
    ],
    fonts: [
      {
        family: "Fixture Sans",
        path: "fonts/fixture.woff2",
        style: "normal",
        weight: 400,
      },
    ],
    hidden: false,
    id: "onepix.320x180.test-card",
    parameters: {
      enabled: { type: "boolean" },
      title: { type: "string" },
    },
    schemaVersion: 1,
    version: "1.0.0",
  };
}

function resourceRequest(
  field = "image",
  overrides: Partial<RenderRequest> = {},
): RenderRequest {
  return request({
    resource_grants: {
      [field]: resourceRefSchema.parse({
        digest: resourceDigest,
        id: "res_01j00000000000000000000000",
        schema_version: 1,
        task_id: taskId,
      }),
    },
    ...overrides,
  });
}

function resourceScope(): RenderGrantScope {
  return grantScope({
    resources: [
      {
        digest: resourceDigest,
        mediaType: "image/png",
        size: 17,
        target: "fixture-image",
      },
    ],
  });
}

describe("verified native render bootstrap", () => {
  it("projects only explicitly requested declared string fields for measurement", async () => {
    const registry = new RenderGrantRegistry();
    const grant = activeGrant(registry);
    const bootstrap = createVerifiedRenderBootstrapFactory({
      loader: { async load() { return { manifest: descriptorManifest() }; } },
      registry,
    });
    const prepared = await bootstrap(request({ measure_text: ["title"] }), grant);
    const descriptor = JSON.parse(new TextDecoder().decode((await prepared.read()).bytes));
    expect(descriptor.measureText).toEqual(["title"]);
    await expect(bootstrap(request({ measure_text: ["enabled"] }), grant)).rejects.toThrow();
  });
  it("projects each request resource through its exact active protocol scope", async () => {
    const registry = new RenderGrantRegistry();
    const scope = resourceScope();
    const grant = activeGrant(registry, scope);
    const createBootstrap = createVerifiedRenderBootstrapFactory({
      loader: {
        async load() {
          return { manifest: descriptorManifest() };
        },
      },
      registry,
    });

    const bootstrap = await createBootstrap(resourceRequest(), grant);
    const content = await bootstrap.read();
    const descriptor = JSON.parse(
      new TextDecoder().decode(content.bytes),
    ) as Record<string, unknown>;

    expect(content.mediaType).toBe("application/json");
    expect(descriptor).toMatchObject({
      allowVisualFallback: true,
      canvas: { height: 180, width: 320 },
      entry: "index.html",
      fonts: [
        {
          family: "Fixture Sans",
          path: "fonts/fixture.woff2",
          style: "normal",
          weight: 400,
        },
      ],
      parameters: { enabled: true, title: "Hello" },
      requestId: request().request_id,
      resourceGrants: {
        image: { digest: resourceDigest, protocol: "resource" },
      },
      schemaVersion: 1,
    });
  });

  it("rejects task, purpose, bundle-content, and scalar/resource overlap mismatches", async () => {
    const cases: RenderRequest[] = [
      resourceRequest("image", { purpose: "frame" }),
      resourceRequest("image", {
        resource_grants: {
          image: resourceRefSchema.parse({
            digest: resourceDigest,
            id: "res_01j00000000000000000000000",
            schema_version: 1,
            task_id: "task_01j11111111111111111111111",
          }),
        },
        task_id: "task_01j11111111111111111111111",
      }),
      request(),
      resourceRequest("title"),
    ];

    for (const candidate of cases) {
      const registry = new RenderGrantRegistry();
      const grant = activeGrant(registry, resourceScope());
      const createBootstrap = createVerifiedRenderBootstrapFactory({
        loader: {
          async load() {
            return { manifest: descriptorManifest() };
          },
        },
        registry,
      });

      await expect(createBootstrap(candidate, grant)).rejects.toThrow(
        /grant|field/iu,
      );
    }
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, reject, resolve };
}

function executorResult(input: RenderRequest, value = 1) {
  const png = Uint8Array.of(137, 80, 78, value).buffer;
  return {
    hasAlpha: value < 255,
    height: input.expected_canvas.height,
    png,
    width: input.expected_canvas.width,
  };
}

describe("RenderWindowPool", () => {
  it("re-parses and snapshots requests, caps active renders at the media-resources limit, and returns exact independent ArrayBuffers", async () => {
    const calls: Array<{
      gate: ReturnType<typeof deferred<ReturnType<typeof executorResult>>>;
      input: RenderRequest;
    }> = [];
    let active = 0;
    let maximumActive = 0;
    const executor: RenderWindowExecutor = {
      execute(input) {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        const gate = deferred<ReturnType<typeof executorResult>>();
        calls.push({ gate, input });
        return gate.promise.finally(() => {
          active -= 1;
        });
      },
      revoke() {},
    };
    const pool = new RenderWindowPool(executor);
    const registry = new RenderGrantRegistry();
    const source = request();
    const grants = Array.from(
      { length: mediaLimits.maxRenderConcurrency + 1 },
      () => activeGrant(registry),
    );

    const pending = grants.map((grant) =>
      pool.render(source, grant, new AbortController().signal),
    );
    source.parameters.title = "mutated";
    await vi.waitFor(() => {
      expect(calls).toHaveLength(mediaLimits.maxRenderConcurrency);
    });
    expect(maximumActive).toBe(mediaLimits.maxRenderConcurrency);
    expect(calls[0]?.input.parameters).toEqual({
      enabled: true,
      title: "Hello",
    });

    const firstBytes = executorResult(calls[0]!.input, 10);
    calls[0]!.gate.resolve(firstBytes);
    await vi.waitFor(() => {
      expect(calls).toHaveLength(mediaLimits.maxRenderConcurrency + 1);
    });
    for (let index = 1; index < calls.length; index += 1) {
      calls[index]!.gate.resolve(executorResult(calls[index]!.input, index + 10));
    }
    const results = await Promise.all(pending);

    expect(results[0]).toMatchObject({
      correlation_id: source.correlation_id,
      diagnostics: [],
      has_alpha: true,
      height: 180,
      png_sha256: createHash("sha256")
        .update(new Uint8Array([137, 80, 78, 10]))
        .digest("hex"),
      schema_version: 1,
      task_id: taskId,
      width: 320,
    });
    expect(results[0]!.png).not.toBe(firstBytes.png);
    new Uint8Array(firstBytes.png).fill(0);
    expect(new Uint8Array(results[0]!.png)).toEqual(
      new Uint8Array([137, 80, 78, 10]),
    );
  });

  it("starts the timeout at render() so queued work can expire without acquiring a slot", async () => {
    vi.useFakeTimers();
    try {
      const gates = Array.from(
        { length: mediaLimits.maxRenderConcurrency },
        () => deferred<ReturnType<typeof executorResult>>(),
      );
      let starts = 0;
      const revoke = vi.fn<RenderWindowExecutor["revoke"]>();
      const executor: RenderWindowExecutor = {
        execute(input) {
          const gate = gates[starts];
          starts += 1;
          return gate?.promise ?? Promise.resolve(executorResult(input));
        },
        revoke,
      };
      const pool = new RenderWindowPool(executor);
      const registry = new RenderGrantRegistry();
      const active = gates.map(() =>
        pool.render(request(), activeGrant(registry), new AbortController().signal),
      );
      const queuedGrant = activeGrant(registry);
      const queued = pool.render(
        request({ timeout_ms: 10 }),
        queuedGrant,
        new AbortController().signal,
      );
      const queuedTimeout = expect(queued).rejects.toMatchObject({
        name: "TimeoutError",
      });

      await vi.advanceTimersByTimeAsync(11);
      await queuedTimeout;
      expect(starts).toBe(mediaLimits.maxRenderConcurrency);
      expect(revoke).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledWith(queuedGrant);

      gates.forEach((gate) => gate.resolve(executorResult(request())));
      await Promise.all(active);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels queued and active work with one terminal winner while the permit covers executor cleanup", async () => {
    const permitsFilled = deferred<void>();
    const cleanups = Array.from(
      { length: mediaLimits.maxRenderConcurrency + 1 },
      () => deferred<void>(),
    );
    const activeSignals: AbortSignal[] = [];
    let starts = 0;
    const revoke = vi.fn<RenderWindowExecutor["revoke"]>();
    const executor: RenderWindowExecutor = {
      async execute(_input, _grant, signal) {
        const index = starts;
        starts += 1;
        activeSignals.push(signal);
        if (starts === mediaLimits.maxRenderConcurrency) {
          permitsFilled.resolve();
        }
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(signal.reason),
            { once: true },
          );
        }).catch(() => undefined);
        await cleanups[index]!.promise;
        throw signal.reason;
      },
      revoke,
    };
    const pool = new RenderWindowPool(executor);
    const registry = new RenderGrantRegistry();
    const activeAborts = Array.from(
      { length: mediaLimits.maxRenderConcurrency },
      () => new AbortController(),
    );
    const active = activeAborts.map((controller) =>
      pool.render(
        request(),
        activeGrant(registry),
        controller.signal,
      ),
    );
    await permitsFilled.promise;
    expect(starts).toBe(mediaLimits.maxRenderConcurrency);

    const queuedAbort = new AbortController();
    const queuedGrant = activeGrant(registry);
    const queued = pool.render(
      request(),
      queuedGrant,
      queuedAbort.signal,
    );
    queuedAbort.abort(new DOMException("queued cancelled", "AbortError"));
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(starts).toBe(mediaLimits.maxRenderConcurrency);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(queuedGrant);

    activeAborts[0]!.abort(
      new DOMException("active cancelled", "AbortError"),
    );
    await expect(active[0]).rejects.toMatchObject({ name: "AbortError" });
    expect(activeSignals[0]?.aborted).toBe(true);

    const nextAbort = new AbortController();
    const next = pool.render(
      request(),
      activeGrant(registry),
      nextAbort.signal,
    );
    await Promise.resolve();
    expect(starts).toBe(mediaLimits.maxRenderConcurrency);

    cleanups[0]!.resolve();
    await vi.waitFor(() =>
      expect(starts).toBe(mediaLimits.maxRenderConcurrency + 1),
    );

    activeAborts[1]!.abort(
      new DOMException("second active cancelled", "AbortError"),
    );
    nextAbort.abort(new DOMException("next cancelled", "AbortError"));
    await expect(active[1]).rejects.toMatchObject({ name: "AbortError" });
    await expect(next).rejects.toMatchObject({ name: "AbortError" });
    cleanups[1]!.resolve();
    cleanups[2]!.resolve();
  });

  it("rejects invalid public input before queueing", async () => {
    const execute = vi.fn<RenderWindowExecutor["execute"]>();
    const revoke = vi.fn<RenderWindowExecutor["revoke"]>();
    const registry = new RenderGrantRegistry();
    const pool = new RenderWindowPool({ execute, revoke });
    const invalidGrant = activeGrant(registry);

    await expect(
      pool.render(
        { ...request(), timeout_ms: mediaLimits.maxRenderTimeoutMs + 1 },
        invalidGrant,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(revoke).toHaveBeenCalledWith(invalidGrant);

    const aborted = new AbortController();
    aborted.abort(new DOMException("already cancelled", "AbortError"));
    const abortedGrant = activeGrant(registry);
    await expect(
      pool.render(request(), abortedGrant, aborted.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(revoke).toHaveBeenCalledWith(abortedGrant);

    const invalidSignalGrant = activeGrant(registry);
    await expect(
      pool.render(
        request(),
        invalidSignalGrant,
        undefined as unknown as AbortSignal,
      ),
    ).rejects.toThrow(/AbortSignal/iu);
    expect(revoke).toHaveBeenCalledWith(invalidSignalGrant);
    expect(revoke).toHaveBeenCalledTimes(3);
    expect(execute).not.toHaveBeenCalled();
  });

  it("requires an executor-owned revoke operation", () => {
    expect(
      () =>
        new RenderWindowPool({
          execute: vi.fn(),
        } as unknown as RenderWindowExecutor),
    ).toThrow("Invalid RenderWindow executor");
  });
});
