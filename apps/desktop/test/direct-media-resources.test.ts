import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  createProviderMediaHttpBoundary,
} from "@onepix/provider-adapters/node/utility-media-http-boundary";
import { generationResourceRefSchema } from "@onepix/model-ports";

import {
  createUtilityDirectMediaResourceResolver,
  type UtilityDirectMediaTaskResourceStore,
} from "../src/utility/provider/direct-media-resources.js";

const taskId = "task_01j00000000000000000000000";
const otherTaskId = "task_01j00000000000000000000001";
const resourceId = "res_01j00000000000000000000000";
const chunkSize = 64 * 1024;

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
    ["image", 20 * 1024 * 1024, "image/png", "reference.png"],
    ["video", 128 * 1024 * 1024, "video/mp4", "reference.mp4"],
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
